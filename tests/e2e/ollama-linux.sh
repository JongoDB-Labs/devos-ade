#!/usr/bin/env bash
# Opt-in end-to-end check of Ollama as a runtime DevOS ADE installs on Linux (JON-859 item 8; run by hand on a Linux host,
# not part of tests/run.sh, CI or tests/e2e/run.sh). This checkout's own lib/runtimes.sh and lib/local_models.sh, on a
# scratch .env and state dir as Compose project bne2e-ollama (never an installed stack), install Ollama's REAL image
# (pinned by digest) with its gate, and download a REAL GGUF model from Hugging Face through it
# (bartowski/SmolLM2-360M-Instruct-GGUF, Q8_0, about 390 MB). One throwaway LiteLLM container (compose.yaml's image, no
# database; named bne2e-ollama-litellm, labelled io.devos-ade.e2e=ollama) joins Ollama's internal network and serves this
# checkout's rendered config. Checks:
#   1  install: Ollama and its gate run, and Ollama answers with its pinned version on 127.0.0.1:11434, through the gate
#   2  the containers: Ollama publishes nothing, drops every capability, has no-new-privileges, and is on its internal
#      network and the gate's; the gate publishes 127.0.0.1:11434 alone, read-only, as nobody
#   3  the gate lets only a request named for loopback through: 127.0.0.1 and localhost answer, another name is 403 (DNS
#      rebinding)
#   4  Home's row: the portal's file (status/runtimes.json) says Ollama runs, is DevOS ADE's, its version and address, and
#      no restart yet; Activity has its install
#   5  a download paused part-way keeps what arrived (paused, Ollama's unfinished part on its disk); Resume continues from
#      it (its first figure is not below where it paused) and finishes; Ollama lists the model, LOCAL_MODELS has it
#   6  a chat completion through LiteLLM (the gateway's entry: http://ollama:11434)
#   7  a crash (Ollama's process ended from inside its container with SIGQUIT: a Go program's crash, exit code 2) is
#      restarted by Docker; Home's and Settings' row counts it (status/runtimes.json), Activity has Docker's restart of
#      the ollama container (lib/health.sh, container-health.json), and the model is still there
#   8  Stop, then Start: stopped and its port closed, then running and answering again; Activity says both
#   9  a second download cancelled part-way: cancelled, saying what arrived was deleted; 5 s later Ollama has no unfinished
#      part left (JON-1848) and every whole blob it had before is still there; the model not listed, LOCAL_MODELS unchanged
#  10  Remove deletes the model: Ollama no longer lists it, LOCAL_MODELS is empty
#  11  Uninstall deletes the containers, the models' volume and its folder (Ollama's image stays, as Uninstall leaves it)
# What the host needs: Linux, Docker with Compose, about 9 GB of disk for Ollama's image (none when it is there already)
# and 1 GB for the models, 2 GB of free memory, nothing on 127.0.0.1:11434, outbound access to Docker Hub and
# huggingface.co. No AWS, no Claude model, nothing on Opus. It makes Docker networks: never run it while another
# end-to-end run uses this Docker (a browser check fails on a network change).
#   --repo ORG/NAME   another small GGUF repo (default bartowski/SmolLM2-360M-Instruct-GGUF)
#   --quant Q         its quantization (default Q8_0)
#   --out DIR         results (default tests/e2e/out, gitignored): ollama-linux.json
# Downloads, Pause, Resume and Cancel run under errexit, as ./stack (set -euo pipefail) runs them.
# Docker runs it: on a machine that shares a heavy-job lock, run the whole script inside that lock.
set -uo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
REPO=bartowski/SmolLM2-360M-Instruct-GGUF; QUANT=Q8_0; OUT="$ROOT/tests/e2e/out"
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:?--repo ORG/NAME}"; shift 2 ;;
    --quant) QUANT="${2:?--quant Q}"; shift 2 ;;
    --out) OUT="${2:?--out DIR}"; shift 2 ;;
    -h | --help) sed -n '2,35p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (tests/e2e/ollama-linux.sh --help)" >&2; exit 2 ;;
  esac
done
say() { printf '==> %s\n' "$*" >&2; }
FAILS=0; CHECKS=()
fail() { printf 'FAIL  %s\n' "$*" >&2; FAILS=$((FAILS + 1)); CHECKS+=("FAIL	$*"); }
ok() { printf 'ok    %s\n' "$*" >&2; CHECKS+=("ok	$*"); }
[ "$(uname -s)" = Linux ] || { echo "Ollama runs as a container of the stack on Linux: run this on a Linux host" >&2; exit 2; }
command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 || { echo "needs docker with compose" >&2; exit 2; }
P=bne2e-ollama; NET="${P}_ollama"; LL="$P-litellm"; LABEL=io.devos-ade.e2e=ollama; MB=1048576
WORK="$ROOT/tests/e2e/work/$P"
for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do
  echo "Compose project $P already has containers (an earlier run's?): docker compose -p $P down, then run this again" >&2; exit 2
done
if docker container inspect "$LL" >/dev/null 2>&1 && [ "$(docker container inspect -f '{{index .Config.Labels "io.devos-ade.e2e"}}' "$LL")" != ollama ]; then echo "a container named $LL exists and is not this check's" >&2; exit 2; fi
if (exec 3<>/dev/tcp/127.0.0.1/11434) 2>/dev/null; then echo "something answers on 127.0.0.1:11434 already: the gate publishes that port" >&2; exit 2; fi
cleanup() {
  local rc=$? c v
  [ "$(docker container inspect -f '{{index .Config.Labels "io.devos-ade.e2e"}}' "$LL" 2>/dev/null)" != ollama ] || docker rm -f "$LL" >/dev/null 2>&1
  for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do docker rm -f "$c" >/dev/null 2>&1; done
  for v in $(docker volume ls -q --filter "label=com.docker.compose.project=$P"); do docker volume rm "$v" >/dev/null 2>&1; done
  for v in $(docker network ls -q --filter "label=com.docker.compose.project=$P"); do docker network rm "$v" >/dev/null 2>&1; done
  { [ "$rc" = 0 ] && [ "$FAILS" = 0 ]; } || for f in install pull resume cancel rm uninstall; do [ ! -f "$WORK/$f.log" ] || { mkdir -p "$OUT" && cp "$WORK/$f.log" "$OUT/ollama-linux-$f.log"; }; done 2>/dev/null
  rm -rf "$WORK"
  mkdir -p "$OUT" 2>/dev/null && printf '%s\n' ${CHECKS[@]+"${CHECKS[@]}"} | python3 -I -c 'import json, sys
print(json.dumps({"failures": int(sys.argv[1]), "checks": [dict(zip(("status", "check"), l.rstrip("\n").split("\t", 1))) for l in sys.stdin if "\t" in l]}, indent=1))' "$FAILS" > "$OUT/ollama-linux.json"
}
trap cleanup EXIT; trap 'exit 130' INT TERM
rm -rf "$WORK"; mkdir -p "$WORK/state" "$WORK/litellm" "$OUT"
LIMG="$(sed -n 's/^ *image: \(ghcr.io\/berriai\/litellm:[^ ]*\)$/\1/p' "$ROOT/compose.yaml" | head -n 1)"
[ -n "$LIMG" ] || { echo "no LiteLLM image in compose.yaml" >&2; exit 2; }

# --- this checkout's code, on a scratch .env and state dir ---
STACK_DIR="$ROOT"; ENV_FILE="$WORK/.env"; STATE_DIR="$WORK/state"
printf 'COMPOSE_PROJECT_NAME=%s\nLOCAL_RUNTIME=ollama\nPOSTGRES_PASSWORD=p\nRUSTFS_ACCESS_KEY=a\nRUSTFS_SECRET_KEY=s\nLITELLM_MASTER_KEY=m\nLITELLM_SALT_KEY=s\nLITELLM_UI_PASSWORD=u\nWEBUI_SECRET_KEY=w\nOPENWEBUI_ADMIN_EMAIL=a@b.c\nOPENWEBUI_ADMIN_PASSWORD=p\nSHARED_MCP_TOKEN=t\nLOCALGIT=off\nWEBSEARCH_SEARXNG_BUILTIN=off\n' "$P" > "$ENV_FILE"
export STACK_DIR ENV_FILE STATE_DIR ASSUME_YES=1
# shellcheck source=/dev/null
. "$ROOT/lib/common.sh"; . "$ROOT/lib/ports.sh"; . "$ROOT/lib/portal.sh"; . "$ROOT/lib/models.sh"; . "$ROOT/lib/commands.sh"
# a real config apply saves .env, then reloads LiteLLM live; here it saves .env only, and the one container is started on
# the rendered config instead
config_apply() { _cfg_write; CFG_ORDER=''; }
get_env() { K="$1" awk 'index($0, ENVIRON["K"] "=") == 1 { v = substr($0, length(ENVIRON["K"]) + 2) } END { printf "%s", v }' "$ENV_FILE"; }
WHY="$(rt_why_not ollama)"; [ -z "$WHY" ] || { echo "Ollama does not run here: $WHY" >&2; exit 2; }
oc() { _RT_PROFILE=ollama dc ps -q ollama 2>/dev/null; }
# ask HOST PATH -> the HTTP status of GET 127.0.0.1:11434PATH named HOST (the gate's way in), then its body
ask() {
  python3 -I -c '
import sys, urllib.request, urllib.error
r = urllib.request.Request("http://127.0.0.1:11434" + sys.argv[2], headers={"Host": sys.argv[1]})
o = urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    with o.open(r, timeout=20) as f:
        print(f.status); print(f.read(20000).decode("utf-8", "replace"))
except urllib.error.HTTPError as e:
    print(e.code)
except Exception as e:
    print("none %s" % type(e).__name__)' "$1" "$2" 2>&1
}
# tags -> the models Ollama lists, one name a line
tags() { ask 127.0.0.1 /api/tags | sed -n '2,$p' | python3 -I -c 'import json, sys
try:
    print("\n".join(m.get("name", "") for m in json.load(sys.stdin).get("models") or []))
except ValueError:
    pass'; }
job() { python3 -I -c 'import json, sys; j = json.load(open(sys.argv[1])); print(j.get(sys.argv[2], ""))' "$(local_job_file)" "$1" 2>/dev/null; }
# up SECONDS -> 0 once Ollama answers through the gate (within SECONDS)
up() { for _ in $(seq 1 "$1"); do [ "$(ask 127.0.0.1 /api/version | head -n 1)" = 200 ] && return 0; sleep 1; done; return 1; }
ev() { cut -f2,3 "$(rt_events_file)" 2>/dev/null | grep -c "^ollama	$1$" || true; }
row() { rt_status_write >/dev/null 2>&1; python3 -I -c 'import json, sys
r = [x for x in json.load(open(sys.argv[1])).get("runtimes") or [] if x.get("id") == "ollama"]
r = r[0] if r else {}
print(*(r.get(k) for k in ("state", "managed", "version", "address", "restarts")), sep="\t")' "$(rt_status_file)" 2>/dev/null; }
# hevents -> how many restarts of the ollama container Activity's container record has (lib/health.sh)
hevents() { python3 -I -c 'import json, sys
try:
    e = json.load(open(sys.argv[1])).get("events") or []
except (OSError, ValueError):
    e = []
print(sum(1 for x in e if x.get("service") == "ollama" and x.get("kind") == "restart"))' "$(health_json_file)"; }
REF="hf.co/$REPO:$QUANT"

# --- 1. Install ---
PIN="$(rt_pinned_version ollama)"
say "installing Ollama $PIN"
( rt_install ollama ) > "$WORK/install.log" 2>&1 || { fail "1 install failed: $(tail -n 3 "$WORK/install.log" | tr '\n' ' ')"; exit 1; }
up 120 || true
V="$(ask 127.0.0.1 /api/version | sed -n '2p' | python3 -I -c 'import json, sys
try:
    print(json.load(sys.stdin).get("version", ""))
except ValueError:
    pass')"
C="$(oc)"; G="$(_RT_PROFILE=ollama dc ps -q ollama-gate 2>/dev/null)"
IMG="$(docker inspect -f '{{.Image}}' "$C" 2>/dev/null)"; WANT_IMG="$(_RT_PROFILE=ollama dc config --images ollama 2>/dev/null | head -n 1)"
DIG="$(docker image inspect -f '{{join .RepoDigests " "}}' "$IMG" 2>/dev/null)"
if [ "$(rt_state ollama)" = running ] && [ -n "$C" ] && [ -n "$G" ] && [ "$V" = "${PIN#v}" ] && [ -n "$WANT_IMG" ] && printf '%s' " $DIG" | grep -F "@${WANT_IMG##*@}" >/dev/null; then
  ok "1 installed Ollama $V, its pinned image (${WANT_IMG##*@}), answering on 127.0.0.1:11434 through its gate"
else fail "1 after install: state $(rt_state ollama), containers '$C' '$G', version '$V' (pinned $PIN), image digests '$DIG' (wanted ${WANT_IMG##*@})"; fi

# --- 2. The containers ---
INS="$(docker inspect "$C" "$G" | python3 -I -c '
import json, sys
for c in json.load(sys.stdin):
    h, n = c["HostConfig"], c["NetworkSettings"]
    pub = sorted("%s:%s" % (b.get("HostIp"), b.get("HostPort")) for v in (n.get("Ports") or {}).values() for b in (v or []))
    print("ports=%s ro=%s capdrop=%s nnp=%s user=%s nets=%s" % (",".join(pub) or "none", h.get("ReadonlyRootfs"), ",".join(h.get("CapDrop") or []),
          any("no-new-privileges" in o for o in h.get("SecurityOpt") or []), c["Config"].get("User") or "-", ",".join(sorted(n["Networks"]))))')"
WANT="ports=none ro=False capdrop=ALL nnp=True user=- nets=$NET,${P}_ollama-out
ports=127.0.0.1:11434 ro=True capdrop=ALL nnp=True user=65534:65534 nets=${P}_ollama-out"
if [ "$INS" = "$WANT" ] && [ "$(docker network inspect -f '{{.Internal}}' "$NET")" = true ]; then ok "2 its containers: $(printf '%s' "$INS" | tr '\n' ';' ); $NET internal"
else fail "2 its containers: $(printf '%s' "$INS" | tr '\n' ';') (wanted $(printf '%s' "$WANT" | tr '\n' ';'); $NET internal: $(docker network inspect -f '{{.Internal}}' "$NET" 2>&1))"; fi

# --- 3. The gate (DNS rebinding) ---
H1="$(ask 127.0.0.1 /api/version | head -n 1)"; H2="$(ask localhost /api/version | head -n 1)"
H3="$(ask rebind.example /api/version | head -n 1)"; H4="$(ask 127.0.0.1.nip.io /api/tags | head -n 1)"
if [ "$H1" = 200 ] && [ "$H2" = 200 ] && [ "$H3" = 403 ] && [ "$H4" = 403 ]; then ok "3 the gate: 127.0.0.1 and localhost answer, rebind.example and 127.0.0.1.nip.io get 403"
else fail "3 the gate: 127.0.0.1 $H1, localhost $H2, rebind.example $H3, 127.0.0.1.nip.io $H4 (wanted 200 200 403 403)"; fi

# --- 4. Home's row, Activity ---
R="$(row)"
if [ "$R" = "running	True	${PIN#v}	127.0.0.1:11434	0" ] && [ "$(ev installed)" -ge 1 ]; then
  ok "4 Home's row: $(printf '%s' "$R" | tr '\t' ' ') (state, DevOS ADE's, version, address, restarts); Activity: installed"
else fail "4 Home's row: '$(printf '%s' "$R" | tr '\t' ' ')', Activity installed $(ev installed) time(s)"; fi

# --- 5. A download paused part-way, then resumed ---
say "downloading $REF, pausing it part-way"
( set -e; LOCAL_POLL_S=0.2 local_pull "$REPO" "$QUANT" --tools no --params-m 362 --context 8192 --license apache-2.0 ) > "$WORK/pull.log" 2>&1 &
PULL=$!
PAT=0
for _ in $(seq 1 1500); do
  kill -0 "$PULL" 2>/dev/null || break
  d="$(job done_bytes)"; case "$d" in '' | *[!0-9]*) d=0 ;; esac
  [ "$(job state)" = pulling ] && [ "$d" -ge $((8 * MB)) ] && { PAT="$d"; break; }
  sleep 0.1
done
if [ "$PAT" -gt 0 ]; then ( set -e; local_stop pause ) >> "$WORK/pull.log" 2>&1; fi
wait "$PULL" 2>/dev/null || true
PST="$(job state)"; PDONE="$(job done_bytes)"; PTOT="$(job total_bytes)"
# (Ollama's unfinished blob: NAME-partial, sized whole at its start, and NAME-partial-N, what each part has)
PART="$(docker exec "$(oc)" sh -c 'ls /root/.ollama/models/blobs' 2>/dev/null | grep -c -- '-partial' || true)"
if [ "$PAT" -gt 0 ] && [ "$PST" = paused ] && [ "${PART:-0}" -gt 0 ] && [ "${PDONE:-0}" -lt "${PTOT:-0}" ] && ! tags | grep -Fi "$REF" >/dev/null; then
  ok "5a paused at $((PDONE / MB)) of $((PTOT / MB)) MB: Ollama's unfinished part kept ($PART file(s)), the model not listed"
else fail "5a pause: asked at $((PAT / MB)) MB, state '$PST' at $((${PDONE:-0} / MB)) of $((${PTOT:-0} / MB)) MB, unfinished part files: ${PART:-none} ($(tail -n 2 "$WORK/pull.log" | tr '\n' ' '))"; fi
say "resuming it"
T0="$(date +%s)"
( set -e; LOCAL_POLL_S=0.2 local_resume ) > "$WORK/resume.log" 2>&1; RRC=$?
# (the resumed pull's first figure for its biggest layer: what Ollama found on its disk)
FIRST="$(tr '\r' '\n' < "$(local_dir)/pull.log" | grep -o '"total":[0-9]*,"completed":[0-9]*' | awk -F'[:,]' -v t="${PTOT:-0}" '$2 + 0 == t + 0 { print $4; exit }')"
ID="$(printf '%s' "$REF" | tr 'A-Z' 'a-z')"
if [ "$RRC" = 0 ] && [ "$(job state)" = "done" ] && [ "${FIRST:-0}" -ge $((PDONE / 2)) ] && tags | grep -Fix "$ID" >/dev/null && [ "$(get_env LOCAL_MODELS | tr 'A-Z' 'a-z')" = "ollama:$ID" ]; then
  ok "5b Resume continued from $((FIRST / MB)) MB (paused at $((PDONE / MB))) and finished in $(($(date +%s) - T0)) s; Ollama lists $ID, LOCAL_MODELS has it"
else fail "5b Resume: exit $RRC, state '$(job state)', its first figure ${FIRST:-none} (paused at $PDONE), Ollama lists '$(tags | tr '\n' ' ')', LOCAL_MODELS '$(get_env LOCAL_MODELS)' ($(tail -n 2 "$WORK/resume.log" | tr '\n' ' '))"; fi

# --- 6. Through LiteLLM, on this checkout's rendered config, on Ollama's network ---
NAME="$(local_model_name "$(get_env LOCAL_MODELS)")"
{ printf 'model_list:\n'; local_models_yaml; printf 'litellm_settings:\n  drop_params: true\n'; } > "$WORK/litellm/config.yaml"
grep -F 'api_base: "http://ollama:11434"' "$WORK/litellm/config.yaml" >/dev/null || fail "6 the rendered entry has no Ollama address: $(cat "$WORK/litellm/config.yaml")"
chmod 755 "$WORK" "$WORK/litellm"; chmod 644 "$WORK/litellm/config.yaml"
MK="sk-e2e-$(python3 -I -c 'import secrets; print(secrets.token_hex(16))')"
LITELLM_MASTER_KEY="$MK" docker run -d --name "$LL" -e LITELLM_MASTER_KEY -e LITELLM_LOCAL_MODEL_COST_MAP=True --label "$LABEL" --network "$NET" \
  -v "$WORK/litellm/config.yaml:/app/config.yaml:ro" "$LIMG" --config /app/config.yaml --port 4000 >/dev/null || { fail "6 LiteLLM did not start"; exit 1; }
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
if ANS="$(ask_litellm)" && [ -n "$ANS" ]; then ok "6 a chat completion through LiteLLM on $NAME: $(printf '%s' "$ANS" | tr '\n' ' ' | cut -c1-80)"
else fail "6 through LiteLLM: $(printf '%s' "$ANS" | tr '\n' ' ' | cut -c1-300)"; fi
docker rm -f "$LL" >/dev/null 2>&1

# --- 7. A crash, and Docker's restart ---
health_record_write >/dev/null 2>&1   # (what the update helper's loop compares with next: Activity's container record)
C="$(oc)"; RC0="$(docker inspect -f '{{.RestartCount}}' "$C")"
H0="$(hevents)"
say "ending Ollama's process from inside its container (SIGQUIT)"
docker exec "$C" sh -c 'kill -QUIT 1' >/dev/null 2>&1
RC1="$RC0"; for _ in $(seq 1 60); do RC1="$(docker inspect -f '{{.RestartCount}}' "$C" 2>/dev/null)"; [ "${RC1:-0}" -gt "$RC0" ] && break; sleep 1; done
up 90; UP=$?
health_record_write >/dev/null 2>&1
R="$(row)"; H1="$(hevents)"
if [ "${RC1:-0}" -gt "$RC0" ] && [ "$UP" = 0 ] && [ "$(printf '%s' "$R" | cut -f1,5)" = "running	$RC1" ] && [ "$H1" -gt "$H0" ] && tags | grep -Fix "$ID" >/dev/null; then
  ok "7 Docker started it again ($RC1 restart(s)) and it answers; Home's and Settings' row count $(printf '%s' "$R" | cut -f5); Activity has Docker's restart of ollama ($H0 -> $H1); $ID still there"
else fail "7 after a crash: Docker's restarts $RC0 -> ${RC1:-?}, answers $([ "$UP" = 0 ] && echo yes || echo no), the row '$(printf '%s' "$R" | tr '\t' ' ')', Activity's ollama restarts $H0 -> $H1, Ollama lists '$(tags | tr '\n' ' ')'"; fi

# --- 8. Stop, Start ---
( rt_stop ollama ) > "$WORK/stop.log" 2>&1; S1="$(rt_state ollama)"; A1="$(ask 127.0.0.1 /api/version | head -n 1)"
( rt_start ollama ) > "$WORK/start.log" 2>&1; up 90; UP=$?
if [ "$S1" = stopped ] && [ "$A1" != 200 ] && [ "$UP" = 0 ] && [ "$(rt_state ollama)" = running ] && [ "$(ev stopped)" -ge 1 ] && [ "$(ev started)" -ge 1 ]; then
  ok "8 Stop: stopped, nothing answers on 127.0.0.1:11434 ($A1); Start: running and answering; Activity: stopped, started"
else fail "8 Stop: state $S1, port $A1; Start: state $(rt_state ollama), answers $([ "$UP" = 0 ] && echo yes || echo no); Activity stopped $(ev stopped), started $(ev started) ($(tail -n 2 "$WORK/start.log" | tr '\n' ' '))"; fi

# --- 9. Cancel part-way ---
say "downloading $REPO's Q4_K_M and cancelling it part-way"
M0="$(get_env LOCAL_MODELS)"
# blobs -> Ollama's blob files, one a line; WHOLE0: the whole ones before (a cancel deletes unfinished parts only)
blobs() { docker exec "$(oc)" sh -c 'ls /root/.ollama/models/blobs' 2>/dev/null; }
WHOLE0="$(blobs | grep -v -- '-partial' | sort)"
( set -e; LOCAL_POLL_S=0.2 local_pull "$REPO" Q4_K_M --tools no ) > "$WORK/cancel.log" 2>&1 &
PULL=$!; CAT=0
for _ in $(seq 1 1500); do
  kill -0 "$PULL" 2>/dev/null || break
  d="$(job done_bytes)"; case "$d" in '' | *[!0-9]*) d=0 ;; esac
  [ "$(job state)" = pulling ] && [ "$d" -ge $((4 * MB)) ] && { CAT="$d"; break; }
  sleep 0.1
done
if [ "$CAT" -gt 0 ]; then ( set -e; local_stop cancel ) >> "$WORK/cancel.log" 2>&1; fi
wait "$PULL" 2>/dev/null || true
CID="$(printf 'hf.co/%s:Q4_K_M' "$REPO" | tr 'A-Z' 'a-z')"
sleep 5   # (an Ollama still stopping its download would write its part records again by now)
PARTS="$(blobs | grep -c -- '-partial' || true)"
LOST="$(printf '%s\n' "$WHOLE0" | grep -vxF -f <(blobs) | grep -c . || true)"
if [ "$CAT" -gt 0 ] && [ "$(job state)" = cancelled ] && [ "$(job message)" = "Cancelled: what had arrived was deleted." ] && [ "${PARTS:-1}" = 0 ] \
   && [ "${LOST:-1}" = 0 ] && [ -n "$WHOLE0" ] && ! tags | grep -Fix "$CID" >/dev/null && tags | grep -Fix "$ID" >/dev/null && [ "$(get_env LOCAL_MODELS)" = "$M0" ]; then
  ok "9 cancelled at $((CAT / MB)) MB: '$(job message)'; 5 s later no unfinished part left and all $(printf '%s\n' "$WHOLE0" | grep -c .) whole blobs still there; $CID not listed, $ID still is; LOCAL_MODELS unchanged"
else fail "9 cancel: asked at $((CAT / MB)) MB, state '$(job state)', '$(job message)', unfinished part files left: ${PARTS:-?}, whole blobs lost: ${LOST:-?}, listed: $(tags | tr '\n' ' '), LOCAL_MODELS '$(get_env LOCAL_MODELS)' (was '$M0')"; fi

# --- 10. Remove, 11. Uninstall ---
( local_rm "$REPO" "$QUANT" ) > "$WORK/rm.log" 2>&1 || fail "10 Remove: $(tail -n 3 "$WORK/rm.log" | tr '\n' ' ')"
if ! tags | grep -Fix "$ID" >/dev/null && [ -z "$(get_env LOCAL_MODELS)" ]; then ok "10 Remove deleted $ID: Ollama no longer lists it, LOCAL_MODELS is empty"
else fail "10 after Remove: Ollama lists '$(tags | tr '\n' ' ')', LOCAL_MODELS '$(get_env LOCAL_MODELS)'"; fi
D="$(rt_dir ollama)"
( rt_uninstall ollama ) > "$WORK/uninstall.log" 2>&1 || fail "11 Uninstall: $(tail -n 3 "$WORK/uninstall.log" | tr '\n' ' ')"
VOLS="$(docker volume ls -q --filter "label=com.docker.compose.project=$P" | tr '\n' ' ')"
CTRS="$(docker ps -aq --filter "label=com.docker.compose.project=$P" | tr '\n' ' ')"
if [ -z "$CTRS" ] && [ -z "$VOLS" ] && [ ! -e "$D" ] && [ "$(rt_state ollama)" = not-installed ] && docker image inspect "$WANT_IMG" >/dev/null 2>&1; then
  ok "11 Uninstall deleted its containers, the models' volume and its folder (Ollama's image stays)"
else fail "11 after Uninstall: containers '$CTRS', volumes '$VOLS', folder $([ -e "$D" ] && echo left || echo gone), state $(rt_state ollama)"; fi
[ "$FAILS" -eq 0 ] && { echo "Ollama: all checks passed" >&2; exit 0; } || exit 1
