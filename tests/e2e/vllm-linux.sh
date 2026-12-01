#!/usr/bin/env bash
# Opt-in end-to-end check of vLLM as a runtime DevOS ADE installs (JON-829; run by hand on a Linux host, not part of
# tests/run.sh, CI or tests/e2e/run.sh). This checkout's own lib/runtimes.sh and lib/local_models.sh, on a scratch .env and
# state dir as Compose project bne2e-vllm (never an installed stack), install vLLM's REAL image (the CPU build on x86-64
# with AVX2, or the CUDA one when Docker has the NVIDIA runtime) and serve a REAL safetensors model from Hugging Face
# (SmolLM2-135M-Instruct, about 270 MB). One throwaway LiteLLM container (compose.yaml's image, no database; named
# bne2e-vllm-litellm, labelled io.devos-ade.e2e=vllm) joins vLLM's internal network and serves this checkout's rendered
# config. Checks:
#   1  install pulls the image and waits for a model, with no container
#   2  the download is served: vLLM loads it and answers its health check
#   2b a model that asks to run code of its own (Hugging Face's custom_code tag) is refused before any file of it is
#      downloaded, and the model served and its container stay as they are
#   3  its container: no published port, a read-only root, every capability dropped, no-new-privileges, run as you, on
#      bne2e-vllm_vllm alone, which is internal
#   4  its API wants its key: 401 without it and with a wrong one, the model listed with it (asked from inside)
#   5  a chat completion through LiteLLM (the gateway's entry: http://vllm:8000/v1, with the key)
#   6  the log Settings shows, the portal's copy and a failed start's hint never have the key, a line with it written to
#      its log too (and whether vLLM's own log printed it)
#   7  it reaches nothing outside its network (huggingface.co, from inside its container)
#   7b another download switches it, in a new container; the model before stays downloaded, not served
#   7c Serve on that one switches back without fetching its files again
#   7d a model it cannot load (an image classifier) fails to start, saying why, and stays downloaded; it serves the one
#      before again
#   7e Remove of the two it does not serve deletes their files; it goes on serving the first, in the same container
#   8  Remove stops it and deletes the model's files: it waits for a model again
#   9  Uninstall deletes its folder and its image
# What the host needs: Linux, Docker with Compose, x86-64 with AVX2 (or Docker's NVIDIA runtime), about 2 GB of disk for
# the CPU image (9 GB for the CUDA one) and 600 MB for the models, 6 GB of free memory (vLLM keeps 4 GB for its cache on a
# CPU), outbound access to Docker Hub and huggingface.co. No AWS, no Claude model, nothing on Opus. It makes a Docker
# network: never run it while another end-to-end run uses this Docker (a browser check fails on a network change).
#   --repo ORG/NAME   another small safetensors model (default HuggingFaceTB/SmolLM2-135M-Instruct)
#   --keep-image      leave vLLM's image (Uninstall deletes it; the next run would download it again)
#   --out DIR         results (default tests/e2e/out, gitignored): vllm-linux.json
# Docker runs it: on a machine that shares a heavy-job lock, run the whole script inside that lock.
set -uo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
REPO=HuggingFaceTB/SmolLM2-135M-Instruct; OUT="$ROOT/tests/e2e/out"; KEEP_IMAGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:?--repo ORG/NAME}"; shift 2 ;;
    --keep-image) KEEP_IMAGE=1; shift ;;
    --out) OUT="${2:?--out DIR}"; shift 2 ;;
    -h | --help) sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (tests/e2e/vllm-linux.sh --help)" >&2; exit 2 ;;
  esac
done
say() { printf '==> %s\n' "$*" >&2; }
FAILS=0; CHECKS=()
fail() { printf 'FAIL  %s\n' "$*" >&2; FAILS=$((FAILS + 1)); CHECKS+=("FAIL	$*"); }
ok() { printf 'ok    %s\n' "$*" >&2; CHECKS+=("ok	$*"); }
[ "$(uname -s)" = Linux ] || { echo "vLLM runs on Linux: run this on a Linux host" >&2; exit 2; }
command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 || { echo "needs docker with compose" >&2; exit 2; }
P=bne2e-vllm; NET="${P}_vllm"; LL="$P-litellm"; LABEL=io.devos-ade.e2e=vllm
WORK="$ROOT/tests/e2e/work/$P"
for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do
  echo "Compose project $P already has containers (an earlier run's?): docker compose -p $P down, then run this again" >&2; exit 2
done
if docker container inspect "$LL" >/dev/null 2>&1 && [ "$(docker container inspect -f '{{index .Config.Labels "io.devos-ade.e2e"}}' "$LL")" != vllm ]; then echo "a container named $LL exists and is not this check's: not touching it" >&2; exit 2; fi
cleanup() {
  local rc=$? c
  [ "$(docker container inspect -f '{{index .Config.Labels "io.devos-ade.e2e"}}' "$LL" 2>/dev/null)" != vllm ] || docker rm -f "$LL" >/dev/null 2>&1
  for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do docker rm -f "$c" >/dev/null 2>&1; done
  docker network rm "$NET" >/dev/null 2>&1 || true
  { [ "$rc" = 0 ] && [ "$FAILS" = 0 ]; } || for f in install pull rm uninstall failed up; do [ ! -f "$WORK/$f.log" ] || { mkdir -p "$OUT" && cp "$WORK/$f.log" "$OUT/vllm-linux-$f.log"; }; done 2>/dev/null
  rm -rf "$WORK"
  mkdir -p "$OUT" 2>/dev/null && printf '%s\n' ${CHECKS[@]+"${CHECKS[@]}"} | python3 -I -c 'import json, sys
print(json.dumps({"failures": int(sys.argv[1]), "checks": [dict(zip(("status", "check"), l.rstrip("\n").split("\t", 1))) for l in sys.stdin if "\t" in l]}, indent=1))' "$FAILS" > "$OUT/vllm-linux.json" 2>/dev/null
}
trap cleanup EXIT; trap 'exit 130' INT TERM
rm -rf "$WORK"; mkdir -p "$WORK/state" "$WORK/litellm" "$OUT"
LIMG="$(sed -n 's/^ *image: \(ghcr.io\/berriai\/litellm:[^ ]*\)$/\1/p' "$ROOT/compose.yaml" | head -n 1)"
[ -n "$LIMG" ] || { echo "no LiteLLM image in compose.yaml" >&2; exit 2; }

# --- this checkout's code, on a scratch .env and state dir ---
STACK_DIR="$ROOT"; ENV_FILE="$WORK/.env"; STATE_DIR="$WORK/state"
printf 'COMPOSE_PROJECT_NAME=%s\nLOCAL_RUNTIME=vllm\nPOSTGRES_PASSWORD=p\nRUSTFS_ACCESS_KEY=a\nRUSTFS_SECRET_KEY=s\nLITELLM_MASTER_KEY=m\nLITELLM_SALT_KEY=s\nLITELLM_UI_PASSWORD=u\nWEBUI_SECRET_KEY=w\nOPENWEBUI_ADMIN_EMAIL=a@b.c\nOPENWEBUI_ADMIN_PASSWORD=p\nSHARED_MCP_TOKEN=t\nLOCALGIT=off\nWEBSEARCH_SEARXNG_BUILTIN=off\n' "$P" > "$ENV_FILE"
export STACK_DIR ENV_FILE STATE_DIR ASSUME_YES=1
# shellcheck source=/dev/null
. "$ROOT/lib/common.sh"; . "$ROOT/lib/ports.sh"; . "$ROOT/lib/portal.sh"; . "$ROOT/lib/models.sh"; . "$ROOT/lib/commands.sh"
# a real config apply saves .env, then reloads LiteLLM live; here it saves .env only, and the one container is started on
# the rendered config instead
config_apply() { _cfg_write; CFG_ORDER=''; }
get_env() { K="$1" awk 'index($0, ENVIRON["K"] "=") == 1 { v = substr($0, length(ENVIRON["K"]) + 2) } END { printf "%s", v }' "$ENV_FILE"; }
WHY="$(rt_why_not vllm)"; [ -z "$WHY" ] || { echo "vLLM does not run here: $WHY" >&2; exit 2; }
D="$(rt_dir vllm)"
# vllm_ask PATH [KEY] -> the HTTP status of GET 127.0.0.1:8000PATH from inside its container, then its body (the key on
# stdin, never an argument)
vllm_ask() {
  printf '%s' "${2:-}" | docker exec -i "$(_RT_PROFILE=vllm dc ps -q vllm)" python3 -I -c '
import sys, urllib.request, urllib.error
k = sys.stdin.read().strip()
r = urllib.request.Request("http://127.0.0.1:8000" + sys.argv[1], headers={"Authorization": "Bearer " + k} if k else {})
try:
    with urllib.request.urlopen(r, timeout=30) as f:
        print(f.status); print(f.read(4000).decode("utf-8", "replace"))
except urllib.error.HTTPError as e:
    print(e.code)' "$1" 2>&1
}

say "installing vLLM $(rt_pinned_version vllm) ($(rt_size vllm))"
( rt_install vllm ) > "$WORK/install.log" 2>&1 || { fail "1 install failed: $(tail -n 3 "$WORK/install.log" | tr '\n' ' ')"; exit 1; }
if [ "$(rt_state vllm)" = waiting ] && [ -z "$(_RT_PROFILE=vllm dc ps -aq vllm 2>/dev/null)" ]; then ok "1 installed $(rt_installed_version vllm)$([ -f "$D/gpu" ] && echo ' (NVIDIA GPUs)' || echo ' (CPU)'): it waits for a model, with no container"
else fail "1 after install: state $(rt_state vllm), containers '$(_RT_PROFILE=vllm dc ps -aq vllm 2>/dev/null)'"; fi

say "downloading $REPO and serving it (its first start can take minutes)"
T0="$(date +%s)"
# (under errexit, as ./stack (set -euo pipefail) runs it: JON-1852, JON-1854)
( set -e; LOCAL_POLL_S=2 local_pull "$REPO" safetensors --tools no --params-m 135 --context 8192 --license apache-2.0 ) > "$WORK/pull.log" 2>&1; PRC=$?
[ "$PRC" = 0 ] || { fail "2 the download or its start failed: $(tail -n 3 "$WORK/pull.log" | tr '\n' ' ')"
       if [ -s "$D/failed.log" ]; then say "the log of that start:"; tail -n 60 "$D/failed.log" >&2; cp "$D/failed.log" "$WORK/failed.log"; fi
       [ ! -s "$D/up.log" ] || cp "$D/up.log" "$WORK/up.log"; exit 1; }
if [ "$(rt_vllm_serving)" = "$REPO" ] && [ "$(rt_state vllm)" = running ] && [ -n "$(_rt_version vllm)" ]; then
  ok "2 served $REPO after $(($(date +%s) - T0)) s: $(grep -E '^(max-model-len|tool-call-parser):' "$D/etc/serve.yaml" | tr '\n' ' ')"
else fail "2 serving '$(rt_vllm_serving)', state $(rt_state vllm)"; fi
C="$(_RT_PROFILE=vllm dc ps -q vllm)"

# --- a model that asks to run code of its own (0.44.0, JON-859): refused before any file of it is downloaded, while the
# model served and its container stay as they are. Hugging Face's own test repo for custom code: tagged custom_code, it
# ships .py files and safetensors weights.
CC=hf-internal-testing/test_dynamic_model
MODELS0="$(get_env LOCAL_MODELS)"
( set -e; local_pull "$CC" safetensors ) > "$WORK/custom.log" 2>&1; CRC=$?
CMSG="$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("message", ""))' "$(local_job_file)" 2>/dev/null || true)"
CDIR="$D/hub/models--${CC//\//--}"
if [ "$CRC" != 0 ] && printf '%s' "$CMSG" | grep -F "Not downloaded: it asks to run code of its own (custom_code)" >/dev/null \
   && [ ! -e "$CDIR" ] && [ "$(get_env LOCAL_MODELS)" = "$MODELS0" ] && [ "$(rt_vllm_serving)" = "$REPO" ] \
   && [ "$(_RT_PROFILE=vllm dc ps -q vllm)" = "$C" ] && [ "$(rt_state vllm)" = running ]; then
  ok "2b $CC refused before any download ($CMSG); $REPO still served, by the same container"
else fail "2b $CC: exit $CRC, '$CMSG', its folder $([ -e "$CDIR" ] && echo exists || echo absent), LOCAL_MODELS '$(get_env LOCAL_MODELS)', serving '$(rt_vllm_serving)', state $(rt_state vllm)"; fi

# --- the container ---
INS="$(docker inspect "$C" | python3 -I -c '
import json, sys
c = json.load(sys.stdin)[0]; h = c["HostConfig"]
print("ports=%s ro=%s capdrop=%s nnp=%s user=%s nets=%s" % (
    bool(h.get("PortBindings")) or any(v for v in (c["NetworkSettings"].get("Ports") or {}).values()),
    h.get("ReadonlyRootfs"), ",".join(h.get("CapDrop") or []), any("no-new-privileges" in o for o in h.get("SecurityOpt") or []),
    c["Config"].get("User"), ",".join(sorted(c["NetworkSettings"]["Networks"]))))')"
WANT="ports=False ro=True capdrop=ALL nnp=True user=$(cat "$D/user") nets=$NET"
if [ "$INS" = "$WANT" ] && [ "$(docker network inspect -f '{{.Internal}}' "$NET")" = true ]; then ok "3 its container: $INS, an internal network"
else fail "3 its container: $INS (wanted $WANT; internal: $(docker network inspect -f '{{.Internal}}' "$NET" 2>&1))"; fi

# --- its key ---
K="$(rt_api_key vllm)"
A1="$(vllm_ask /v1/models | head -n 1)"; A2="$(vllm_ask /v1/models "$(printf '0%.0s' $(seq 64))" | head -n 1)"; A3="$(vllm_ask /v1/models "$K")"
if [ "$A1" = 401 ] && [ "$A2" = 401 ] && [ "$(printf '%s\n' "$A3" | head -n 1)" = 200 ] && printf '%s' "$A3" | grep -F "\"$REPO\"" >/dev/null; then ok "4 its API: 401 without its key and with a wrong one; with it, $REPO listed"
else fail "4 its API: no key $A1, a wrong key $A2, its key $(printf '%s' "$A3" | head -c 200 | tr '\n' ' ')"; fi

# --- LiteLLM on this checkout's rendered config, on vLLM's network ---
NAME="$(local_model_name "$(get_env LOCAL_MODELS)")"
{ printf 'model_list:\n'; local_models_yaml; printf 'litellm_settings:\n  drop_params: true\n'; } > "$WORK/litellm/config.yaml"
grep -F 'api_base: "http://vllm:8000/v1"' "$WORK/litellm/config.yaml" >/dev/null || fail "5 the rendered entry has no vLLM address: $(grep -v api_key "$WORK/litellm/config.yaml")"
chmod 755 "$WORK" "$WORK/litellm"; chmod 644 "$WORK/litellm/config.yaml"   # (its key is this run's, deleted with it)
MK="sk-e2e-$(python3 -I -c 'import secrets; print(secrets.token_hex(16))')"
LITELLM_MASTER_KEY="$MK" docker run -d --name "$LL" -e LITELLM_MASTER_KEY -e LITELLM_LOCAL_MODEL_COST_MAP=True --label "$LABEL" --network "$NET" \
  -v "$WORK/litellm/config.yaml:/app/config.yaml:ro" "$LIMG" --config /app/config.yaml --port 4000 >/dev/null || { fail "5 LiteLLM did not start"; exit 1; }
ask_litellm() {   # ask_litellm -> the answer's text (the master key and the request on stdin)
  python3 -I -c 'import json, sys; print(json.dumps({"key": sys.argv[1], "body": {"model": sys.argv[2], "max_tokens": 24, "messages": [{"role": "user", "content": "Say hello in three words."}]}}))' "$MK" "$NAME" \
  | docker exec -i "$LL" python3 -I -c '
import json, sys, time, urllib.request, urllib.error
q = json.load(sys.stdin)
for _ in range(90):
    try:
        urllib.request.urlopen("http://127.0.0.1:4000/health/liveliness", timeout=3); break
    except Exception:
        time.sleep(2)
r = urllib.request.Request("http://127.0.0.1:4000/v1/chat/completions", json.dumps(q["body"]).encode(),
                           {"Authorization": "Bearer " + q["key"], "Content-Type": "application/json"})
try:
    with urllib.request.urlopen(r, timeout=300) as f:
        print(json.load(f)["choices"][0]["message"]["content"].strip()[:200])
except urllib.error.HTTPError as e:
    print("HTTP %d: %s" % (e.code, e.read(300).decode("utf-8", "replace"))); sys.exit(1)' 2>&1
}
if ANS="$(ask_litellm)" && [ -n "$ANS" ]; then ok "5 a chat completion through LiteLLM on $NAME: $(printf '%s' "$ANS" | tr '\n' ' ' | cut -c1-80)"
else fail "5 no answer through LiteLLM: $ANS $(docker logs --tail 5 "$LL" 2>&1 | rt_key_redact | tr '\n' ' ' | cut -c1-300)"; fi

# --- its log ---
# Lines with its key go into its own log too, as a runtime that prints its key would (vLLM itself may not, JON-859):
# the log Settings shows, the portal's copy of it, and the hint a failed start puts in Activity must have the key's mark
# where its log has the key (rt_key_redact). The key goes in on stdin, never as an argument. Three lines: the hint is the
# last three lines, at most their last 200 characters, so it shows the mark when those three are these (vLLM wrote
# nothing after them).
RAW="$(docker logs "$C" 2>&1 | grep -cF "$K" || true)"
printf '%s' "$K" | docker exec -i "$C" python3 -I -c '
import sys
k = sys.stdin.read().strip()
with open("/proc/1/fd/1", "w") as f:
    f.write(("e2e: a runtime that prints its key: " + k + "\n") * 3)' > "$WORK/key-line.log" 2>&1
for _ in $(seq 1 10); do [ "$(docker logs "$C" 2>&1 | grep -cF "$K" || true)" -gt "$RAW" ] && break; sleep 1; done
SEEN="$(docker logs "$C" 2>&1 | grep -cF "$K" || true)"
TAIL3="$(docker logs --tail 3 "$C" 2>&1 | grep -cF "$K" || true)"
MARK='e2e: a runtime that prints its key: [its API key]'
LOG6="$(rt_logs_text vllm 2000)"; rt_logs_write vllm; COPY6="$(cat "$(status_dir)/runtime-logs/vllm.txt" 2>/dev/null || true)"
HINT6="$(_rt_log_hint vllm)"
BAD6=''
for w in "the log Settings shows:$LOG6" "the portal's copy:$COPY6" "a failed start's hint:$HINT6"; do
  if printf '%s' "${w#*:}" | grep -F "$K" >/dev/null; then BAD6="$BAD6; ${w%%:*} has its key"
  elif ! printf '%s' "${w#*:}" | grep -F "$MARK" >/dev/null && { [ "${w%%:*}" != "a failed start's hint" ] || [ "$TAIL3" -eq 3 ]; }; then
    BAD6="$BAD6; ${w%%:*} lacks the mark"
  fi
done
if [ "$SEEN" -le "$RAW" ]; then fail "6 the line with its key did not reach vLLM's own log: $(head -c 200 "$WORK/key-line.log" | tr '\n' ' ')"
elif [ -n "$BAD6" ]; then fail "6 ${BAD6#; }"
else ok "6 its key, printed in its log, is '[its API key]' in the log Settings shows, the portal's copy$([ "$TAIL3" -eq 3 ] && echo " and a failed start's hint" || echo "; the hint has no key (vLLM wrote after the lines)") (vLLM itself printed it $RAW time(s))"; fi

# --- nothing outside ---
OUTSIDE="$(docker exec "$C" python3 -I -c '
import socket
try:
    socket.create_connection(("huggingface.co", 443), timeout=10); print("reached")
except OSError as e:
    print("refused: %s" % e.__class__.__name__)' 2>&1)"
case "$OUTSIDE" in refused:*) ok "7 from its container huggingface.co is not reachable ($OUTSIDE)" ;; *) fail "7 from its container: $OUTSIDE" ;; esac

# --- another model, Serve, and one vLLM cannot load (0.44.0, JON-859) ---
# Another download switches vLLM to it, the model before staying downloaded; Serve on that one (Settings' Serve is that
# download again) switches back without fetching its files again; a model vLLM cannot load (an image classifier: it has
# a config.json and safetensors weights, so the check before the download takes it) fails to start, stays downloaded for
# Remove, and vLLM serves the one before again. Then the two are removed: vLLM goes on serving the first, untouched.
REPO2=HuggingFaceTB/SmolLM2-135M; REPO3=microsoft/resnet-18
SNAP1="$D/hub/models--${REPO//\//--}"; SNAP2="$D/hub/models--${REPO2//\//--}"; SNAP3="$D/hub/models--${REPO3//\//--}"
SHA1="$(cut -f3 "$D/serving" 2>/dev/null)"
job_msg() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("message", ""))' "$(local_job_file)" 2>/dev/null || true; }
lists() { local a; a="$(vllm_ask /v1/models "$K")"; [ "$(printf '%s\n' "$a" | head -n 1)" = 200 ] && printf '%s' "$a" | grep -F "\"$1\"" >/dev/null; }
say "downloading $REPO2: vLLM switches to it"
T0="$(date +%s)"
( set -e; LOCAL_POLL_S=2 local_pull "$REPO2" safetensors --tools no --params-m 135 --context 8192 --license apache-2.0 ) > "$WORK/pull2.log" 2>&1; R=$?
C2="$(_RT_PROFILE=vllm dc ps -q vllm)"; M="$(job_msg)"
if [ "$R" = 0 ] && [ "$(rt_vllm_serving)" = "$REPO2" ] && [ -n "$C2" ] && [ "$C2" != "$C" ] && lists "$REPO2" \
   && [ -n "$SHA1" ] && [ -f "$SNAP1/snapshots/$SHA1/config.json" ] && [ "$(get_env LOCAL_MODELS)" = "vllm:$REPO2" ] \
   && printf '%s' "$M" | grep -F "$REPO stays downloaded, not served (Serve switches back)" >/dev/null; then
  ok "7b another download switched vLLM to $REPO2 in $(($(date +%s) - T0)) s, a new container; $REPO stays downloaded, not served"
else fail "7b after downloading $REPO2: exit $R, serving '$(rt_vllm_serving)', container $([ "$C2" != "$C" ] && echo new || echo same), $REPO's files $([ -f "$SNAP1/snapshots/$SHA1/config.json" ] && echo kept || echo gone), LOCAL_MODELS '$(get_env LOCAL_MODELS)', '$M' $(tail -n 2 "$WORK/pull2.log" | tr '\n' ' ')"; fi
B1="$(find "$SNAP1/blobs" -type f -printf '%i %s %T@ %f\n' 2>/dev/null | sort)"
say "Serve $REPO: back to it, its files not fetched again"
T0="$(date +%s)"
( set -e; LOCAL_POLL_S=2 local_pull "$REPO" safetensors --tools no --params-m 135 --context 8192 --license apache-2.0 ) > "$WORK/serve.log" 2>&1; R=$?
B2="$(find "$SNAP1/blobs" -type f -printf '%i %s %T@ %f\n' 2>/dev/null | sort)"
if [ "$R" = 0 ] && [ "$(rt_vllm_serving)" = "$REPO" ] && lists "$REPO" && [ -n "$B1" ] && [ "$B1" = "$B2" ] \
   && [ -f "$SNAP2/snapshots/$(ls "$SNAP2/snapshots" 2>/dev/null | head -n 1)/config.json" ] && [ "$(get_env LOCAL_MODELS)" = "vllm:$REPO" ]; then
  ok "7c Serve switched back to $REPO in $(($(date +%s) - T0)) s without fetching it again (its $(printf '%s\n' "$B1" | wc -l) files untouched); $REPO2 stays downloaded"
else fail "7c after Serve on $REPO: exit $R, serving '$(rt_vllm_serving)', its files $([ "$B1" = "$B2" ] && echo untouched || echo 'written again'), $REPO2's files $([ -d "$SNAP2" ] && echo kept || echo gone), LOCAL_MODELS '$(get_env LOCAL_MODELS)' $(tail -n 2 "$WORK/serve.log" | tr '\n' ' ')"; fi
say "downloading $REPO3, which vLLM cannot load"
( set -e; LOCAL_POLL_S=2 local_pull "$REPO3" safetensors --tools no --license apache-2.0 ) > "$WORK/pull3.log" 2>&1; R=$?
M="$(job_msg)"
for _ in $(seq 1 360); do lists "$REPO" && break; sleep 5; done   # (the one before loads again in the background: up to
# 30 min, as a first start may take: RT_VLLM_WAIT)
if [ "$R" != 0 ] && printf '%s' "$M" | grep -F "Downloaded, but vLLM could not serve it (" >/dev/null \
   && printf '%s' "$M" | grep -F "It stays downloaded (Remove deletes it); vLLM serves $REPO again." >/dev/null \
   && [ -d "$SNAP3" ] && [ "$(rt_vllm_serving)" = "$REPO" ] && lists "$REPO" && [ "$(get_env LOCAL_MODELS)" = "vllm:$REPO" ]; then
  ok "7d $REPO3 (an image classifier) did not start, saying why ($(printf '%s' "$M" | sed 's/^Downloaded, but vLLM could not serve it (//' | cut -c1-120)…); it stays downloaded, and vLLM serves $REPO again"
else fail "7d after downloading $REPO3: exit $R, '$M', its files $([ -d "$SNAP3" ] && echo kept || echo gone), serving '$(rt_vllm_serving)', LOCAL_MODELS '$(get_env LOCAL_MODELS)' $(tail -n 2 "$WORK/pull3.log" | tr '\n' ' ')"; fi
C4="$(_RT_PROFILE=vllm dc ps -q vllm)"
( local_rm "$REPO2" safetensors && local_rm "$REPO3" safetensors ) > "$WORK/rm23.log" 2>&1; R=$?
if [ "$R" = 0 ] && [ ! -e "$SNAP2" ] && [ ! -e "$SNAP3" ] && [ -d "$SNAP1" ] && [ "$(rt_vllm_serving)" = "$REPO" ] && [ -n "$C4" ] \
   && [ "$(_RT_PROFILE=vllm dc ps -q vllm)" = "$C4" ] && lists "$REPO"; then
  ok "7e Remove deleted $REPO2 and $REPO3, not served; vLLM goes on serving $REPO in the same container"
else fail "7e after removing $REPO2 and $REPO3: exit $R, their files $([ -e "$SNAP2" ] || [ -e "$SNAP3" ] && echo left || echo gone), serving '$(rt_vllm_serving)', container $([ "$(_RT_PROFILE=vllm dc ps -q vllm)" = "$C4" ] && echo same || echo changed) $(tail -n 2 "$WORK/rm23.log" | tr '\n' ' ')"; fi

# --- Remove, Uninstall ---
say "removing it"
SNAP="$D/hub/models--${REPO//\//--}"
( local_rm "$REPO" safetensors ) > "$WORK/rm.log" 2>&1 || fail "8 Remove: $(tail -n 3 "$WORK/rm.log" | tr '\n' ' ')"
if [ "$(rt_state vllm)" = waiting ] && [ -z "$(_RT_PROFILE=vllm dc ps -aq vllm 2>/dev/null)" ] && [ ! -e "$SNAP" ] && [ -z "$(get_env LOCAL_MODELS)" ]; then ok "8 Remove stopped it and deleted $REPO: it waits for a model again"
else fail "8 after Remove: state $(rt_state vllm), files $([ -e "$SNAP" ] && echo left || echo gone), LOCAL_MODELS '$(get_env LOCAL_MODELS)'"; fi
IMG="$(_RT_PROFILE=vllm dc config --images vllm 2>/dev/null)"
( if [ "$KEEP_IMAGE" = 1 ]; then docker() { [ "${1:-} ${2:-}" != "image rm" ] || return 0; command docker "$@"; }; fi   # (--keep-image: all of Uninstall but that)
  rt_uninstall vllm ) > "$WORK/uninstall.log" 2>&1 || fail "9 Uninstall: $(tail -n 3 "$WORK/uninstall.log" | tr '\n' ' ')"
if docker image inspect "$IMG" >/dev/null 2>&1; then LEFT=1; else LEFT=0; fi
if [ -n "$IMG" ] && [ ! -e "$D" ] && [ "$(rt_state vllm)" = not-installed ] && [ "$LEFT" = "$KEEP_IMAGE" ]; then ok "9 Uninstall deleted its folder$([ "$KEEP_IMAGE" = 1 ] && echo " (its image kept: --keep-image)" || echo " and its image ($IMG)")"
else fail "9 after Uninstall: folder $([ -e "$D" ] && echo left || echo gone), image '$IMG' $([ "$LEFT" = 1 ] && echo left || echo gone)"; fi
[ "$FAILS" -eq 0 ] && { echo "vLLM: all checks passed" >&2; exit 0; } || exit 1
