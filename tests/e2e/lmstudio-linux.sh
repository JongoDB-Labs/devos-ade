#!/usr/bin/env bash
# Opt-in end-to-end check of LM Studio as a runtime DevOS ADE installs on Linux (JON-971; run by hand on a Linux host, not
# part of tests/run.sh, CI or tests/e2e/run.sh). This checkout's own lib/runtimes.sh, on a scratch .env and state dir as
# Compose project bne2e-lmstudio (never an installed stack): the llmster archive catalog/runtimes.pins names for this
# processor is downloaded from lmstudio.ai (about 1 GB; --archive-dir serves one you already have), checked against its
# pinned SHA-512, the image that runs it is built, LM Studio's own installer runs in it with no network, and the service
# starts. One throwaway LiteLLM container (compose.yaml's image, no database; named bne2e-lmstudio-litellm, labelled
# io.devos-ade.e2e=lmstudio) joins its internal network. LM Studio's bundled embedding model serves checks 4 and 5. LM Studio is not open source: running this accepts its terms (lmstudio.ai/app-terms), so it asks for
# --accept-terms. Checks:
#   1  install builds the image, runs the installer, starts the container: running, the version pinned, healthy
#   2  its container: no published port, a read-only root, every capability dropped, no-new-privileges, run as you, on
#      bne2e-lmstudio_lmstudio alone, which is internal; hub/ and etc/ mounted read-only, home/ read-write
#   3  its gate (asked from LiteLLM's container, on its network): 401 without the key and with a wrong one, 403 for a Host
#      that is not lmstudio, the key accepted, and nothing of LM Studio's own API (a model download) let through
#   4  an embedding with the bundled model through the gate (768 numbers)
#   5  the same through LiteLLM, on a config of the shape lib/local_models.sh writes for it
#   6  the log Settings shows never has the key
#   7  it reaches nothing outside its network (a name, an address, from inside its container)
#   8  a model (bartowski/SmolLM2-135M-Instruct-GGUF Q4_K_M, about 100 MB), downloaded the way Settings does (unless --no-model):
#      LM Studio gave it a key; in its container its models folder holds the .gguf as a link, not a copy, resolving into
#      /lmstudio/hub (read-only: if `lms import --symbolic-link` needed to write there, this check says so); LOCAL_MODELS has
#      it; the gateway's entry names it by that key, with the gate's key and api_base http://lmstudio:8080/v1; a chat
#      completion (max_tokens 4) through the gate and through LiteLLM (restarted on a config with that entry); it is listed
#      as loaded; Remove deletes its files, LM Studio no longer lists it, models.tsv is empty
#   9  Stop: no running container; Start: it answers through the gate again, with no new install
#   10 Uninstall deletes its folder and the image built for it
# What the host needs: Linux, Docker with Compose 2.24.4 or newer, x86-64 with AVX2 or arm64, about 5 GB of disk (the
# archive 1 GB, unpacked 2 GB, installed 3 GB: the archive and the unpacked copy go before the end), 2 GB of free memory,
# outbound access to lmstudio.ai, Docker Hub (the base image and LiteLLM's) and huggingface.co (check 8, about 100 MB). No AWS, no Claude model, nothing on
# Opus. It makes a Docker network: never run it while another end-to-end run uses this Docker (a browser check fails on a
# network change).
#   --accept-terms    required: LM Studio's terms (lmstudio.ai/app-terms) apply to what this downloads
#   --archive-dir DIR a folder holding <version>-linux-x64.full.tar.gz (or -linux-arm64) already downloaded from
#                     https://llmster.lmstudio.ai/download/: served to the install from 127.0.0.1 (still checked against the
#                     pinned SHA-512), so a rerun does not download 1 GB again
#   --keep-image      leave LM Studio's image (Uninstall deletes it)
#   --no-model        skip check 8 (no download from huggingface.co)
#   --out DIR         results (default tests/e2e/out, gitignored): lmstudio-linux.json
# Docker runs it: on a machine that shares a heavy-job lock, run the whole script inside that lock.
set -uo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$ROOT/tests/e2e/out"; KEEP_IMAGE=0; TERMS=0; ARCHIVES=''; MODEL=1
REPO=bartowski/SmolLM2-135M-Instruct-GGUF; QUANT=Q4_K_M
while [ $# -gt 0 ]; do
  case "$1" in
    --accept-terms) TERMS=1; shift ;;
    --archive-dir) ARCHIVES="${2:?--archive-dir DIR}"; shift 2 ;;
    --keep-image) KEEP_IMAGE=1; shift ;;
    --no-model) MODEL=0; shift ;;
    --out) OUT="${2:?--out DIR}"; shift 2 ;;
    -h | --help) sed -n '2,50p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (tests/e2e/lmstudio-linux.sh --help)" >&2; exit 2 ;;
  esac
done
say() { printf '==> %s\n' "$*" >&2; }
FAILS=0; CHECKS=()
fail() { printf 'FAIL  %s\n' "$*" >&2; FAILS=$((FAILS + 1)); CHECKS+=("FAIL	$*"); }
ok() { printf 'ok    %s\n' "$*" >&2; CHECKS+=("ok	$*"); }
[ "$(uname -s)" = Linux ] || { echo "this check is for a Linux host (on a Mac, tests/e2e/lmstudio-mac.sh)" >&2; exit 2; }
command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 || { echo "needs docker with compose" >&2; exit 2; }
[ "$TERMS" = 1 ] || { echo "LM Studio is not open source: this downloads it, which accepts its terms (lmstudio.ai/app-terms). Run again with --accept-terms." >&2; exit 2; }
[ -z "$ARCHIVES" ] || [ -d "$ARCHIVES" ] || { echo "--archive-dir: no folder $ARCHIVES" >&2; exit 2; }
P=bne2e-lmstudio; NET="${P}_lmstudio"; LL="$P-litellm"; LABEL=io.devos-ade.e2e=lmstudio
WORK="$ROOT/tests/e2e/work/$P"; SRV_PID=''
for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do
  echo "Compose project $P already has containers (an earlier run's?): docker compose -p $P down, then run this again" >&2; exit 2
done
if docker container inspect "$LL" >/dev/null 2>&1 && [ "$(docker container inspect -f '{{index .Config.Labels "io.devos-ade.e2e"}}' "$LL")" != lmstudio ]; then echo "a container named $LL exists and is not this check's: not touching it" >&2; exit 2; fi
cleanup() {
  local rc=$? c f
  [ -z "$SRV_PID" ] || kill "$SRV_PID" >/dev/null 2>&1
  [ "$(docker container inspect -f '{{index .Config.Labels "io.devos-ade.e2e"}}' "$LL" 2>/dev/null)" != lmstudio ] || docker rm -f "$LL" >/dev/null 2>&1
  for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do docker rm -f "$c" >/dev/null 2>&1; done
  docker network rm "$NET" >/dev/null 2>&1 || true
  # (what explains a failure: the install's and the build's words)
  { [ "$rc" = 0 ] && [ "$FAILS" = 0 ]; } || for f in install uninstall; do [ ! -f "$WORK/$f.log" ] || { mkdir -p "$OUT" && cp "$WORK/$f.log" "$OUT/lmstudio-linux-$f.log"; }; done 2>/dev/null
  [ "$KEEP_IMAGE" = 1 ] || docker image rm "$P/lmstudio:local" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  mkdir -p "$OUT" 2>/dev/null && printf '%s\n' ${CHECKS[@]+"${CHECKS[@]}"} | python3 -I -c 'import json, sys
print(json.dumps({"failures": int(sys.argv[1]), "checks": [dict(zip(("status", "check"), l.rstrip("\n").split("\t", 1))) for l in sys.stdin if "\t" in l]}, indent=1))' "$FAILS" > "$OUT/lmstudio-linux.json" 2>/dev/null
}
trap cleanup EXIT; trap 'exit 130' INT TERM
rm -rf "$WORK"; mkdir -p "$WORK/state" "$WORK/litellm" "$WORK/bin" "$OUT"
LIMG="$(sed -n 's/^ *image: \(ghcr.io\/berriai\/litellm:[^ ]*\)$/\1/p' "$ROOT/compose.yaml" | head -n 1)"
[ -n "$LIMG" ] || { echo "no LiteLLM image in compose.yaml" >&2; exit 2; }

# --- this checkout's code, on a scratch .env and state dir ---
STACK_DIR="$ROOT"; ENV_FILE="$WORK/.env"; STATE_DIR="$WORK/state"
printf 'COMPOSE_PROJECT_NAME=%s\nLOCAL_RUNTIME=lmstudio\nPOSTGRES_PASSWORD=p\nRUSTFS_ACCESS_KEY=a\nRUSTFS_SECRET_KEY=s\nLITELLM_MASTER_KEY=m\nLITELLM_SALT_KEY=s\nLITELLM_UI_PASSWORD=u\nWEBUI_SECRET_KEY=w\nOPENWEBUI_ADMIN_EMAIL=a@b.c\nOPENWEBUI_ADMIN_PASSWORD=p\nSHARED_MCP_TOKEN=t\nLOCALGIT=off\nWEBSEARCH_SEARXNG_BUILTIN=off\n' "$P" > "$ENV_FILE"
export STACK_DIR ENV_FILE STATE_DIR ASSUME_YES=1
# shellcheck source=/dev/null
. "$ROOT/lib/common.sh"; . "$ROOT/lib/ports.sh"; . "$ROOT/lib/portal.sh"; . "$ROOT/lib/models.sh"; . "$ROOT/lib/commands.sh"
# a real config apply saves .env, then reloads LiteLLM live; here it saves .env only
config_apply() { _cfg_write; CFG_ORDER=''; }
get_env() { K="$1" awk 'index($0, ENVIRON["K"] "=") == 1 { v = substr($0, length(ENVIRON["K"]) + 2) } END { printf "%s", v }' "$ENV_FILE"; }
WHY="$(rt_why_not lmstudio)"; [ -z "$WHY" ] || { echo "LM Studio does not run here: $WHY" >&2; exit 2; }
D="$(rt_dir lmstudio)"; VER="$(rt_pin LMSTUDIO_VERSION)"
case "$(_rt_lmstudio_arch)" in x64) ARCH=x64 ;; *) ARCH=arm64 ;; esac

# --archive-dir: the archive from a server on 127.0.0.1, in place of lmstudio.ai. The install fetches with --proto =https
# (right for lmstudio.ai); a curl of this run's own, first in PATH, drops that one option for the stand-in server only
if [ -n "$ARCHIVES" ]; then
  [ -f "$ARCHIVES/$VER-linux-$ARCH.full.tar.gz" ] || { echo "--archive-dir: no $VER-linux-$ARCH.full.tar.gz in $ARCHIVES (https://llmster.lmstudio.ai/download/$VER-linux-$ARCH.full.tar.gz)" >&2; exit 2; }
  SPORT="$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
  python3 -I -m http.server "$SPORT" --bind 127.0.0.1 --directory "$ARCHIVES" </dev/null >/dev/null 2>&1 &
  SRV_PID=$!
  REAL_CURL="$(command -v curl)"
  cat > "$WORK/bin/curl" <<SH
#!/bin/sh
n=\$#
while [ "\$n" -gt 0 ]; do
  a="\$1"; shift; n=\$((n - 1))
  case "\$a" in --proto | --proto-redir) [ "\$n" -eq 0 ] || { shift; n=\$((n - 1)); } ;; *) set -- "\$@" "\$a" ;; esac
done
exec "$REAL_CURL" "\$@"
SH
  chmod +x "$WORK/bin/curl"
  export PATH="$WORK/bin:$PATH" RUNTIMES_LMSTUDIO_URL="http://127.0.0.1:$SPORT"
  say "serving $ARCHIVES to the install on 127.0.0.1:$SPORT"
fi

# gate_ask HOST AUTH PATH [BODY] -> the HTTP status, then the whole body (HOST: the Host header, empty: the default; AUTH:
# the key, or empty for none; the key goes in on stdin, never an argument)
gate_ask() {
  printf '%s' "$2" | docker exec -i "$LL" python3 -I -c '
import http.client, sys
host, path, body = sys.argv[1], sys.argv[2], sys.argv[3]
k = sys.stdin.read().strip()
h = {"Content-Type": "application/json"}
if k:
    h["Authorization"] = "Bearer " + k
if host:
    h["Host"] = host
c = http.client.HTTPConnection("lmstudio", 8080, timeout=300)
c.request("POST" if body else "GET", path, body or None, h)
r = c.getresponse()
print(r.status); print(r.read().decode("utf-8", "replace"))' "$1" "$3" "${4:-}" 2>&1
}

say "installing LM Studio $VER ($(rt_size lmstudio))"
( rt_install lmstudio ) > "$WORK/install.log" 2>&1 || { fail "1 install failed: $(tail -n 3 "$WORK/install.log" | tr '\n' ' ')"; exit 1; }
C="$(_RT_PROFILE=lmstudio dc ps -q lmstudio)"
if [ "$(rt_state lmstudio)" = running ] && [ "$(rt_installed_version lmstudio)" = "$VER" ] && [ -n "$C" ] && [ -n "$(_rt_version lmstudio)" ] \
   && [ ! -e "$D/pkg" ] && [ -z "$(find "$D" -maxdepth 1 -name '*.part')" ]; then ok "1 installed $VER ($ARCH): running, healthy, the archive and its unpacked copy deleted, $(du -sk "$D/home" | cut -f1) KB of home"
else fail "1 after install: state $(rt_state lmstudio), version '$(rt_installed_version lmstudio)', container '$C', leftovers: $(find "$D" -maxdepth 1 | tr '\n' ' ')"; fi

# --- the container ---
INS="$(docker inspect "$C" | python3 -I -c '
import json, sys
c = json.load(sys.stdin)[0]; h = c["HostConfig"]
m = {x["Destination"]: x["RW"] for x in c["Mounts"] if x["Type"] == "bind"}
print("ports=%s ro=%s capdrop=%s nnp=%s user=%s nets=%s hub_rw=%s etc_rw=%s home_rw=%s" % (
    bool(h.get("PortBindings")) or any(v for v in (c["NetworkSettings"].get("Ports") or {}).values()),
    h.get("ReadonlyRootfs"), ",".join(h.get("CapDrop") or []), any("no-new-privileges" in o for o in h.get("SecurityOpt") or []),
    c["Config"].get("User"), ",".join(sorted(c["NetworkSettings"]["Networks"])),
    m.get("/lmstudio/hub"), m.get("/etc/lmstudio"), m.get("/lmstudio/home")))')"
WANT="ports=False ro=True capdrop=ALL nnp=True user=$(cat "$D/user") nets=$NET hub_rw=False etc_rw=False home_rw=True"
if [ "$INS" = "$WANT" ] && [ "$(docker network inspect -f '{{.Internal}}' "$NET")" = true ]; then ok "2 its container: $INS, an internal network"
else fail "2 its container: $INS (wanted $WANT; internal: $(docker network inspect -f '{{.Internal}}' "$NET" 2>&1))"; fi

# --- LiteLLM on LM Studio's network, with a config of the shape lib/local_models.sh writes for it ---
K="$(rt_api_key lmstudio)"
EMB="$(_rt_lms ls --json 2>/dev/null | python3 -I -c '
import json, re, sys
try:
    d = json.load(sys.stdin)
except Exception:
    d = []
keys = []
def walk(x):
    if isinstance(x, dict):
        k = x.get("modelKey")
        if isinstance(k, str) and "embed" in k:
            keys.append(k)
        for v in x.values():
            walk(v)
    elif isinstance(x, list):
        for v in x:
            walk(v)
walk(d)
print(re.sub(r"[^A-Za-z0-9._:/@+-]", "", keys[0]) if keys else "")')"
[ -n "$EMB" ] || { EMB="text-embedding-nomic-embed-text-v1.5"; say "lms ls named no embedding model: using $EMB"; }
printf 'model_list:\n  - model_name: "lmstudio-embed"\n    litellm_params:\n      model: "openai/%s"\n      api_base: "%s"\n      api_key: "%s"\n      timeout: 900\n    model_info:\n      mode: "embedding"\nlitellm_settings:\n  drop_params: true\n' \
  "$EMB" "$(local_lmstudio_base)" "$K" > "$WORK/litellm/config.yaml"
chmod 755 "$WORK" "$WORK/litellm"; chmod 644 "$WORK/litellm/config.yaml"   # (its key is this run's, deleted with it)
MK="sk-e2e-$(python3 -I -c 'import secrets; print(secrets.token_hex(16))')"
LITELLM_MASTER_KEY="$MK" docker run -d --name "$LL" -e LITELLM_MASTER_KEY -e LITELLM_LOCAL_MODEL_COST_MAP=True --label "$LABEL" --network "$NET" \
  -v "$WORK/litellm/config.yaml:/app/config.yaml:ro" "$LIMG" --config /app/config.yaml --port 4000 >/dev/null || { fail "3 LiteLLM did not start"; exit 1; }

# --- its gate ---
A1="$(gate_ask '' '' /v1/models | head -n 1)"
A2="$(gate_ask '' "$(printf '0%.0s' $(seq 64))" /v1/models | head -n 1)"
A3="$(gate_ask rebind.example:8080 "$K" /v1/models | head -n 1)"
A4="$(gate_ask '' "$K" /v1/models)"
A5="$(gate_ask '' "$K" /api/v1/models/download '{"model":"x"}' | head -n 1)"
if [ "$A1" = 401 ] && [ "$A2" = 401 ] && [ "$A3" = 403 ] && [ "$(printf '%s\n' "$A4" | head -n 1)" = 200 ] && [ "$A5" = 403 ]; then ok "3 its gate: 401 without its key and with a wrong one, 403 for another Host, 403 for LM Studio's own API, 200 with the key"
else fail "3 its gate: no key $A1, a wrong key $A2, another Host $A3, its key $(printf '%s' "$A4" | head -c 120 | tr '\n' ' '), model download $A5"; fi

# --- an embedding with the bundled model ---
EQ="$(printf '{"model":"%s","input":"hello"}' "$EMB")"
E1="$(gate_ask '' "$K" /v1/embeddings "$EQ")"
# (its body is LM Studio's, pretty-printed over many lines: read whole, as JSON)
N1="$(printf '%s\n' "$E1" | sed 1d | python3 -I -c 'import json, sys
try:
    print(len(json.load(sys.stdin)["data"][0]["embedding"]))
except Exception:
    print(0)' 2>/dev/null)"
if [ "$(printf '%s\n' "$E1" | head -n 1)" = 200 ] && [ "${N1:-0}" -gt 0 ]; then ok "4 an embedding with $EMB through the gate: $N1 numbers"
else fail "4 embedding through the gate: $(printf '%s' "$E1" | head -c 300 | tr '\n' ' ')"; fi
ask_litellm() {   # ask_litellm ENDPOINT BODY_JSON -> LiteLLM's answer, whole (the master key and the request on stdin)
  python3 -I -c 'import json, sys; print(json.dumps({"key": sys.argv[1], "path": sys.argv[2], "body": json.loads(sys.argv[3])}))' "$MK" "$1" "$2" \
  | docker exec -i "$LL" python3 -I -c '
import json, sys, time, urllib.request, urllib.error
q = json.load(sys.stdin)
for _ in range(90):
    try:
        urllib.request.urlopen("http://127.0.0.1:4000/health/liveliness", timeout=3); break
    except Exception:
        time.sleep(2)
r = urllib.request.Request("http://127.0.0.1:4000" + q["path"], json.dumps(q["body"]).encode(),
                           {"Authorization": "Bearer " + q["key"], "Content-Type": "application/json"})
try:
    with urllib.request.urlopen(r, timeout=300) as f:
        print(f.read().decode("utf-8", "replace"))
except urllib.error.HTTPError as e:
    print("HTTP %d: %s" % (e.code, e.read(300).decode("utf-8", "replace"))); sys.exit(1)' 2>&1
}
# json_len < JSON -> how many numbers the first embedding has (0: not one)
json_len() { python3 -I -c 'import json, sys
try:
    print(len(json.load(sys.stdin)["data"][0]["embedding"]))
except Exception:
    print(0)'; }
# json_chat < JSON -> the first message's content, or "-" when there is a message with none; nothing: not a completion
json_chat() { python3 -I -c 'import json, sys
try:
    print(json.load(sys.stdin)["choices"][0]["message"].get("content") or "-")
except Exception:
    pass'; }
if ANS="$(ask_litellm /v1/embeddings '{"model":"lmstudio-embed","input":"hello"}')" && N5="$(printf '%s' "$ANS" | json_len)" && [ "${N5:-0}" -gt 100 ]; then ok "5 an embedding through LiteLLM (api_base $(local_lmstudio_base)): $N5 numbers"
else fail "5 no embedding through LiteLLM: $(printf '%s' "$ANS" | head -c 300 | tr '\n' ' ') $(docker logs --tail 5 "$LL" 2>&1 | rt_key_redact | tr '\n' ' ' | cut -c1-300)"; fi

# --- its log ---
RAW="$(docker logs "$C" 2>&1 | grep -cF "$K" || true)"
if rt_logs_text lmstudio 2000 | grep -F "$K" >/dev/null; then fail "6 the log Settings shows has its key"
else ok "6 the log Settings shows has no key (LM Studio's own log printed it $RAW time(s))"; fi

# --- nothing outside ---
OUTSIDE="$(docker exec "$C" python3 -I -c '
import socket
for target in (("one.one.one.one", 443), ("1.1.1.1", 443)):
    try:
        socket.create_connection(target, timeout=10); print("reached " + target[0]); break
    except OSError as e:
        print("refused %s: %s" % (target[0], e.__class__.__name__))' 2>&1)"
case "$OUTSIDE" in *reached*) fail "7 from its container: $OUTSIDE" ;; *refused*) ok "7 from its container nothing outside is reachable ($(printf '%s' "$OUTSIDE" | tr '\n' ' '))" ;; *) fail "7 from its container: $OUTSIDE" ;; esac

# --- a model, downloaded the way Settings does it ---
if [ "$MODEL" = 1 ]; then
  say "downloading $REPO $QUANT (about 100 MB) the way Settings does"
  ID="$REPO:$QUANT"
  # (under errexit, as ./stack (set -euo pipefail) runs it: JON-1852, JON-1854)
  ( set -e; local_pull "$REPO" "$QUANT" --context 8192 --tools no ) > "$WORK/pull.log" 2>&1; PRC=$?
  if [ "$PRC" = 0 ]; then
    ok "8 the download finished and LM Studio took it"
    KEY="$(rt_lmstudio_key "$ID")"
    if [ -n "$KEY" ]; then ok "8 LM Studio gave it a key ($KEY)"; else fail "8 LM Studio gave it no key (models.tsv: $(cat "$(rt_lmstudio_models)" 2>/dev/null | cut -c1-200))"; fi
    MD=/lmstudio/home/.lmstudio/models
    LINKS="$(docker exec "$C" find "$MD" -type l -name '*.gguf' 2>/dev/null)"
    FILES="$(docker exec "$C" find "$MD" -type f -name '*.gguf' 2>/dev/null)"
    GOOD="$(docker exec "$C" find "$MD" -type l -xtype f -name '*.gguf' -lname '/lmstudio/hub/*' 2>/dev/null)"
    if [ -n "$LINKS" ] && [ -z "$FILES" ] && [ -n "$GOOD" ]; then ok "8 in its container the .gguf is a link, not a copy, and resolves into /lmstudio/hub: $(printf '%s' "$GOOD" | head -n 1 | cut -c1-100)"
    else fail "8 its models folder in the container: links '$LINKS', copies '$FILES', links that resolve into /lmstudio/hub '$GOOD'"; fi
    if docker exec "$C" touch /lmstudio/hub/.write-test >/dev/null 2>&1; then fail "8 hub/ is writable in its container"; docker exec "$C" rm -f /lmstudio/hub/.write-test >/dev/null 2>&1
    else ok "8 hub/ stays read-only in its container (the link needed no write access to it)"; fi
    if grep -F "lmstudio:$ID" "$ENV_FILE" >/dev/null; then ok "8 LOCAL_MODELS has it"; else fail "8 LOCAL_MODELS: '$(get_env LOCAL_MODELS)'"; fi
    GY="$(local_models_yaml)"
    if printf '%s' "$GY" | grep -F "model: \"openai/$KEY\"" >/dev/null && printf '%s' "$GY" | grep -F "api_key: \"$K\"" >/dev/null \
       && printf '%s' "$GY" | grep -F 'api_base: "http://lmstudio:8080/v1"' >/dev/null; then ok "8 the gateway's entry names it by its key, carries the gate's key, and its api_base is http://lmstudio:8080/v1"
    else fail "8 the gateway's entry: $(printf '%s' "$GY" | grep -v api_key | tr '\n' ' ' | cut -c1-300)"; fi
    CQ="$(printf '{"model":"%s","messages":[{"role":"user","content":"Hi"}],"max_tokens":4}' "$KEY")"
    G1="$(gate_ask '' "$K" /v1/chat/completions "$CQ")"; G1C="$(printf '%s\n' "$G1" | sed 1d | json_chat)"
    if [ "$(printf '%s\n' "$G1" | head -n 1)" = 200 ] && [ -n "$G1C" ]; then ok "8 a chat completion through the gate (loaded on its first request): '$(printf '%s' "$G1C" | cut -c1-40)'"
    else fail "8 chat through the gate: $(printf '%s' "$G1" | head -c 300 | tr '\n' ' ')"; fi
    # (LiteLLM reads its config at its start: restarted on one with the model's entry beside the embedding's)
    { sed '/^litellm_settings:/,$d' "$WORK/litellm/config.yaml"; printf '%s\n' "$GY"; printf 'litellm_settings:\n  drop_params: true\n'; } > "$WORK/litellm/config.new" \
      && cat "$WORK/litellm/config.new" > "$WORK/litellm/config.yaml" && rm -f "$WORK/litellm/config.new" && docker restart "$LL" >/dev/null
    MN="$(local_model_name "lmstudio:$ID")"
    if ANS="$(ask_litellm /v1/chat/completions "$(printf '{"model":"%s","messages":[{"role":"user","content":"Hi"}],"max_tokens":4}' "$MN")")" && [ -n "$(printf '%s' "$ANS" | json_chat)" ]; then
      ok "8 a chat completion through LiteLLM on $MN: '$(printf '%s' "$ANS" | json_chat | cut -c1-40)'"
    else fail "8 chat through LiteLLM on $MN: $(printf '%s' "$ANS" | head -c 300 | tr '\n' ' ') $(docker logs --tail 5 "$LL" 2>&1 | rt_key_redact | tr '\n' ' ' | cut -c1-300)"; fi
    if _rt_ps lmstudio | grep -F "$KEY" >/dev/null && cmd_runtimes status 2>&1 | grep -F "loaded: $KEY" >/dev/null; then ok "8 it is listed as loaded (./stack runtimes status)"
    else fail "8 not listed as loaded: $(_rt_ps lmstudio | tr '\n' ' ')"; fi
    ( local_rm "$REPO" "$QUANT" ) > "$WORK/rm.log" 2>&1 || fail "8 Remove: $(tail -n 3 "$WORK/rm.log" | tr '\n' ' ')"
    if [ -z "$(find "$D/hub" -mindepth 1 2>/dev/null)" ] && ! _rt_lms ls --json 2>/dev/null | grep -F "\"$KEY\"" >/dev/null && [ ! -s "$(rt_lmstudio_models)" ]; then ok "8 Remove: its files are gone from hub/, LM Studio no longer lists it, models.tsv is empty"
    else fail "8 after Remove: hub/ holds '$(find "$D/hub" -mindepth 1 2>/dev/null | head -n 3 | tr '\n' ' ')', models.tsv '$(cat "$(rt_lmstudio_models)" 2>/dev/null | cut -c1-100)'"; fi
  else
    WHYP="$(tail -n 3 "$WORK/pull.log" | tr '\n' ' ')"
    case "$WHYP" in
      *"did not take it"*) fail "8 LM Studio did not take the download (lms import --symbolic-link): if it needs write access to the source, hub/ must not be mounted read-only. $WHYP | its log: $(rt_logs_text lmstudio 8 | tr '\n' ' ' | cut -c1-400)" ;;
      *) fail "8 the download: $WHYP" ;;
    esac
  fi
fi

# --- Stop, Start ---
say "stopping and starting it"
REC1="$(cksum < "$D/home/.lmstudio/.internal/llmster-install-location.json")"
( rt_stop lmstudio ) > "$WORK/stop.log" 2>&1 || fail "9 Stop: $(tail -n 3 "$WORK/stop.log" | tr '\n' ' ')"
S1="$(rt_state lmstudio)"; R1="$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)"
( rt_start lmstudio ) > "$WORK/start.log" 2>&1 || fail "9 Start: $(tail -n 3 "$WORK/start.log" | tr '\n' ' ')"
S2="$(rt_state lmstudio)"; A6="$(gate_ask '' "$K" /v1/models | head -n 1)"
if [ "$S1" = stopped ] && [ "$R1" = false ] && [ "$S2" = running ] && [ "$A6" = 200 ] && [ "$(cksum < "$D/home/.lmstudio/.internal/llmster-install-location.json")" = "$REC1" ] && [ ! -e "$D/pkg" ]; then
  ok "9 Stop: $S1, the container not running; Start: $S2, the gate answers 200 again, nothing installed again"
else fail "9 stop/start: after Stop state $S1 (running: $R1); after Start state $S2, gate $A6"; fi

# --- Uninstall ---
say "uninstalling it"
IMG="$(_rt_lmstudio_image)"
( if [ "$KEEP_IMAGE" = 1 ]; then docker() { [ "${1:-} ${2:-}" != "image rm" ] || return 0; command docker "$@"; }; fi   # (--keep-image: all of Uninstall but that)
  rt_uninstall lmstudio ) > "$WORK/uninstall.log" 2>&1 || fail "10 Uninstall: $(tail -n 3 "$WORK/uninstall.log" | tr '\n' ' ')"
if docker image inspect "$IMG" >/dev/null 2>&1; then LEFT=1; else LEFT=0; fi
if [ ! -e "$D" ] && [ "$(rt_state lmstudio)" = not-installed ] && [ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$P")" ] && [ "$LEFT" = "$KEEP_IMAGE" ]; then
  ok "10 Uninstall deleted its folder and its container$([ "$KEEP_IMAGE" = 1 ] && echo " (its image kept: --keep-image)" || echo " and its image ($IMG)")"
else fail "10 after Uninstall: folder $([ -e "$D" ] && echo left || echo gone), state $(rt_state lmstudio), image '$IMG' $([ "$LEFT" = 1 ] && echo left || echo gone)"; fi
[ "$FAILS" -eq 0 ] && { echo "LM Studio: all checks passed" >&2; exit 0; } || exit 1
