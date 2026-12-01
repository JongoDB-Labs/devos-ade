#!/usr/bin/env bash
# Opt-in end-to-end check of the upgrade to this checkout (v0.25.0: bedrock-now becomes DevOS ADE) from an install on
# an earlier release, on a THROWAWAY stack, the way such an install gets it: the portal's Update now (a request the
# update helper picks up), never a direct ./stack update. Run by hand (not part of tests/run.sh); Docker and a real
# AWS key; costs about a cent on Bedrock (setup's probe and smoke test twice, one Haiku answer).
#
#   tests/e2e/upgrade.sh --aws-env FILE [--project bne2e-rebrand-up] [--from v0.24.0] [--keep] [--real-github]
#   tests/e2e/upgrade.sh --teardown [--project bne2e-rebrand-up]
#
#   --from TAG       the release the throwaway starts on (default v0.24.0)
#   --real-github    origin is the project's GitHub address under its OLD name (https://github.com/JongoDB-Labs/
#                    bedrock-now.git, read only): the update fetches through GitHub's redirect and goes to the newest
#                    release there — so only after v0.25.0 is published — and origin must then point at the new name;
#                    the portal's update check is asked once too (api.github.com, the new name). Default: origin is
#                    this checkout, and the release to update to is a local tag on its HEAD plus its working tree (as
#                    run.sh stages it), in the throwaway only: v0.25.0, or, once that release exists, the patch after
#                    the newest release here (a tag the update's fetch never meets).
#   --no-fast-check  skip the fast-apply block at the end (JON-972; see below; UPGRADE_PROFILE=0: without its profiled apply)
#   --profile-update the Update now's own setup profiled too (lib/steps.sh upd_shprof_begin: profile-update.tsv). Its time
#                    checks still run, with the profile's cost in them: for finding where an update's time goes, never a
#                    release's run.
#   --no-prepare-check  do not prepare TO ahead of the Update now request, and keep the cold bound only (JON-972 phase B; below)
#   --settled        apply FROM once more after its first setup (./stack setup --update-mode), before the Update now: an
#                    install that has been set up before, as an owner's is. The first setup turns the Code page on in its
#                    late "Code page default" step, after the steps before it noted their inputs, so an update straight
#                    after it runs every step that reads .env again; after the second apply those steps are skipped unless
#                    something they read changed. For measuring an owner's kind of update (JON-972); never a release's run,
#                    which keeps the update that runs every step. Needs a FROM with ./stack setup --update-mode (v0.49.0 and
#                    later); refused before the first setup otherwise.
#   --setup-stopped TAG [--resume to | plain]
#                    the way out of an update that stopped in its setup (2026-11-01: an owner's 0.45.1 -> 0.47.0 update,
#                    whose smoke test timed out on a loaded Mac): from --from, ./stack update --to TAG in a terminal, killed
#                    as its smoke test starts — the update record left "running", the code at TAG. Then --resume to (the
#                    default): ./stack update --to <this checkout's release> finishes it there, with the first update's
#                    backup and rollback point; --resume plain: ./stack update --yes, as Home's Update now runs it,
#                    finishes it with TAG's code (and no fast-apply block: TAG's setup has no --update-mode).
#   --keep           leave the throwaway running (tests/e2e/upgrade.sh --teardown --project NAME removes it)
#
# 1. stage: a clone of this checkout in tests/e2e/work/PROJECT at --from; .env seeded with the project, free ports
#    (never 80, 443, 3000, 3009, 4000, 8080, 8081, 8090, 8765, 8800), small budgets, the Code page's workspace next to
#    the checkout; ./stack setup there.
# 2. seed: an Open WebUI chat (its API, no model call), one Haiku answer through LiteLLM (spend rows), a file in the
#    shared bucket and one in the workspace, a Code page project whose own settings are trusted (code-state), a file
#    in the sandbox's home (terminal-home), a portal session (its cookie kept).
# 3. record: the project's containers, volumes and their mount points; the keys of Open WebUI's chats, users and
#    files and of LiteLLM's keys and spend rows; .env; the ports; the manifest's id and link scheme.
# 4. update: the throwaway's own update helper (its bin/bedrock-now-helper, in the foreground as tests/e2e/lib.sh runs
#    it) picks up an Update now request (.state/requests/req-<nonce>.json, as the portal writes it).
# 5. check: the release updated to; every step the update's log says is done on Home's card (the helper's status), in
#    order with its time; the folder where it was; no container lost (one the new release adds is said), every old
#    volume kept at its mount point (one the new release adds is said); every key recorded still there; .env with nothing removed or changed; the same ports;
#    the session from before still signed in; the chat, the shared file, the workspace file and the sandbox's home file there, by content; the Code page
#    project's record and its trust (state, hash, when) as before; the login page, Home and the manifest say DevOS ADE
#    and have no bedrock-now outside the internal names (tests/brand_check.py --stdin); the manifest's id and link
#    scheme as before (the same installed app); ./stack test passes; with --real-github, origin moved to the new name
#    and the update check answering.
# 6. fast apply (JON-972; not with --migrate): right after that update, on the idle Linux test host —
#    - the Update now job's wall-clock time is bounded (UPGRADE_COLD_MAX_S, default 1500 s: the first update to this code
#      has no earlier setup to compare with, so it runs every step and rebuilds the images), and each step's time is printed;
#    - ./stack setup --yes --update-mode with nothing changed (what an update's setup is, minus the backup, the checkout and
#      the images' pulls) is bounded (UPGRADE_APPLY_MAX_S, default 150 s: AWS key check ~5 s, six cached image builds ~20 s,
#      one compose up with nothing to recreate ~10 s, the Terminal and Code page hooks ~40 s, the rest skipped) and must say
#      "not run" for the prices, keys, sign-in, syncs and smoke test, with each step's time printed;
#    - ./stack backup takes seconds through docker exec (UPGRADE_BACKUP_MAX_S, default 60 s), with the same files;
#    - ./stack rollback right after still restores the code (the version before), the data (the seeded chat; a chat written
#      after the update is gone) and the images (the portal image is the one from before the update, by ID).
# 7. prepared ahead (JON-972 phase B; not with --migrate; only when the release updated FROM already has lib/prepare.sh — an
#    older one cannot prepare, and then this block says so and the cold bound above is all there is): before the Update now
#    request, latest.txt names TO and the throwaway's helper (started first) prepares it on its own, and the run waits for
#    that (UPGRADE_PREPARE_WAIT_S, default 1800 s). Checked: the preparation finished; the <project>/portal:local image is the
#    one it was (nothing the running stack uses moved); the images are there under <project>-prep. Then the request is
#    sent, and after the update: the job's log says the release was prepared ahead and has no "Prepare:" step of its own, the
#    prepared names and the record are gone, and the whole Update now is within UPGRADE_PREPARED_MAX_S (default 90 s: the
#    builds are cache hits, the downloads done, setup runs in update mode — the ticket's target is about 30 s on an idle host).
# Results: tests/e2e/out/upgrade/results.tsv (and logs/). The throwaway is removed at the end unless --keep.
#
# THE MOVE FROM bedrock-now TO devos-ade (JON-807, lib/migrate.sh): the same run, but from an install whose project is the
# OLD name, in a folder named like the old one, up to this checkout — and the checks are those of the move:
#
#   tests/e2e/upgrade.sh --migrate --aws-env FILE [--from v0.44.4 | v0.38.0] [--then rollback | next-update] [--keep]
#       the real names: project bedrock-now, host bedrock-now.localhost, then devos-ade. REFUSES on a host where a live
#       bedrock-now or devos-ade install exists (containers, volumes, ~/bedrock-now, ~/devos-ade): run it on the Linux test host.
#   tests/e2e/upgrade.sh --migrate-pair NEWPROJECT --project OLDPROJECT --aws-env FILE ...
#       the test-only name pair (bne2e-…; default bne2e-mig-old -> bne2e-mig-new): lib/migrate.sh takes the pair from
#       MG_TEST_OLD_PROJECT / MG_TEST_NEW_PROJECT with the testing switch on, so it runs beside a live install. The old
#       HOST names (the not-forwarded checks) are the real ones either way: Caddy answers them for any Host header.
#   Run it for --from v0.44.4 AND --from v0.38.0 (the owner's version); a hand-built layout like the owner's is added to the
#   seeded install either way: a partial MLX download (blobs + relative links), LM Studio's records, an `lms import` link,
#   a Code page session record. Asserted: the seeded data; the new hostname answering and the old one NOT forwarded (no 308 for GET, HEAD,
#   POST, PUT, DELETE; no cookie; no socket upgrade); the old origin refused as an Origin on the new
#   host; the seeded Open WebUI chat still the user's (same email, no second user); the old volumes and image tags removed by the update once its checks passed;
#   .env.pre-devos-ade; the folder moved by rename (same inode under .state/mlx/hf), the old name a link; relative links
#   unchanged, absolute ones rewritten, no old path left; byte-identical sample files; ports unchanged. --then rollback runs
#   ./stack migrate --rollback and starts the old project from the old code; --then next-update runs ./stack update --yes again and asserts the leftovers (.env.pre-devos-ade, the link) are removed.
#   --stuck-on TAG [--resume to | by-hand]: the way out for an install that TAG's update stopped (JON-945: v0.45.0, on a
#       default install, stopped at the move's first check on its own owner marker). From --from, ./stack update --to TAG in
#       a terminal, as the owner ran it, must stop there (the update record left unfinished, the old stack still up), and a
#       plain ./stack update must stop the same way: it finishes that update with TAG's code and fetches nothing. Then
#       --resume to (the default): ./stack update --to <this checkout's release>; --resume by-hand: the marker removed,
#       ./stack migrate --now, ./stack update --force in the new folder (TAG's code: the checks after expect TAG).
set -uo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck disable=SC2034  # AVOID_PORTS: read by lib.sh's pick_port
AVOID_PORTS=" 80 443 3000 3009 4000 8080 8081 8090 8765 8800 "
BUDGETS="BUDGET_CLAUDE_CODE=0.04 BUDGET_OPENWEBUI=0.04 BUDGET_SETUP=0.02"
NOTTY="$HERE/notty"
OLD_URL="https://github.com/JongoDB-Labs/bedrock-now.git"
NEW_URL="https://github.com/JongoDB-Labs/devos-ade.git"
PROJECT=bne2e-rebrand-up; FROM=v0.24.0; AWS_ENV_FILE=''; KEEP=0; REAL_GITHUB=0; TEARDOWN_ONLY=0; FAST_CHECK=1; PREPARE_CHECK=1; SETTLED=0
UPGRADE_PREPARED_MAX_S="${UPGRADE_PREPARED_MAX_S:-90}"; UPGRADE_PREPARE_WAIT_S="${UPGRADE_PREPARE_WAIT_S:-1800}"
UPGRADE_COLD_MAX_S="${UPGRADE_COLD_MAX_S:-1500}"; UPGRADE_APPLY_MAX_S="${UPGRADE_APPLY_MAX_S:-150}"; UPGRADE_BACKUP_MAX_S="${UPGRADE_BACKUP_MAX_S:-60}"
MIGRATE=0; NEWP=''; THEN=''; FROM_SET=0; PROJECT_SET=0; INTERRUPT=0; ROLLED_BACK=0; STUCK_ON=''; RESUME=to; SETUP_STOPPED=''
while [ $# -gt 0 ]; do
  case "$1" in
    --aws-env) AWS_ENV_FILE="${2:?}"; shift 2 ;;
    --project) PROJECT="${2:?}"; PROJECT_SET=1; shift 2 ;;
    --from) FROM="${2:?}"; FROM_SET=1; shift 2 ;;
    --migrate) MIGRATE=default; shift ;;
    --interrupt) INTERRUPT=1; shift ;;
    --stuck-on) STUCK_ON="${2:?}"; shift 2 ;;
    --setup-stopped) SETUP_STOPPED="${2:?}"; shift 2 ;;
    --resume) RESUME="${2:?}"; case "$RESUME" in to | by-hand | plain) ;; *) echo "--resume takes to, by-hand or plain" >&2; exit 2 ;; esac; shift 2 ;;
    --migrate-pair) MIGRATE=pair; NEWP="${2:?}"; shift 2 ;;
    --then) THEN="${2:?}"; case "$THEN" in rollback | next-update) ;; *) echo "--then takes rollback or next-update" >&2; exit 2 ;; esac; shift 2 ;;
    --no-fast-check) FAST_CHECK=0; shift ;;
    --profile-update) PROFILE_UPDATE=1; shift ;;
    --no-prepare-check) PREPARE_CHECK=0; shift ;;
    --settled) SETTLED=1; shift ;;
    --keep) KEEP=1; shift ;;
    --real-github) REAL_GITHUB=1; shift ;;
    --teardown) TEARDOWN_ONLY=1; shift ;;
    -h | --help) sed -n '2,/^set -uo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (--help)" >&2; exit 2 ;;
  esac
done

. "$HERE/lib.sh"
. "$ROOT/lib/ports.sh"   # port_in_use
OLDHOST_LEGACY=bedrock-now.localhost   # the old default host: what lib/migrate.sh moves away from
if [ "$MIGRATE" != 0 ]; then
  [ "$FROM_SET" = 1 ] || FROM=v0.44.4
  if [ "$MIGRATE" = default ]; then
    PROJECT=bedrock-now; NEWP=devos-ade; HOST="$OLDHOST_LEGACY"; NEWHOST=devos-ade.localhost
    valid_project() { [ "$1" = bedrock-now ]; }   # (this mode alone may name the real project)
  else
    [ "$PROJECT_SET" = 1 ] || PROJECT=bne2e-mig-old
    [ -n "$NEWP" ] && [ "$NEWP" != "$PROJECT" ] && valid_project "$NEWP" || die "--migrate-pair NEW: bne2e-<letters, digits, -> and not the old project (never a real install's)"
    HOST="$PROJECT.localhost"; NEWHOST="$NEWP.localhost"
    HELPER_KNOBS="$HELPER_KNOBS DEVOS_ADE_TESTING=1 BEDROCK_NOW_TESTING=1 MG_TEST_OLD_PROJECT=$PROJECT MG_TEST_NEW_PROJECT=$NEWP"
    MIG_ENV="DEVOS_ADE_TESTING=1 BEDROCK_NOW_TESTING=1 MG_TEST_OLD_PROJECT=$PROJECT MG_TEST_NEW_PROJECT=$NEWP"
  fi
fi
valid_project "$PROJECT" || die "--project must be bne2e or bne2e-<letters, digits, ->: $PROJECT (never a real install's)"
OUT="$ROOT/tests/e2e/out/upgrade"; LOGS="$OUT/logs"; RESULTS="$OUT/results.tsv"
WORK="$ROOT/tests/e2e/work/$PROJECT"
[ "$MIGRATE" = 0 ] || WORK="$ROOT/tests/e2e/work/$PROJECT-mig/bedrock-now"   # (the folder is named like an old install's: the move renames it)
mkdir -p "$(dirname "$WORK")" "$LOGS"
STACK="$(cd "$(dirname "$WORK")" && pwd -P)/$(basename "$WORK")"
[ "$MIGRATE" != 0 ] || HOST="$PROJECT.localhost"
command -v docker >/dev/null && docker info >/dev/null 2>&1 || die "Docker is required, and its daemon running"
if [ "$TEARDOWN_ONLY" = 1 ]; then teardown_only; exit 0; fi
[ -n "$AWS_ENV_FILE" ] || die "--aws-env FILE is required (only its AWS_* lines are read)"
load_aws_file "$AWS_ENV_FILE"
[ -n "${AWS_ACCESS_KEY_ID:-}" ] && [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] || die "no AWS key in $AWS_ENV_FILE"
git -C "$ROOT" rev-parse -q --verify "refs/tags/$FROM" >/dev/null || die "no tag $FROM in this checkout"
if [ -n "$STUCK_ON" ]; then
  [ "$MIGRATE" != 0 ] && [ "$INTERRUPT" = 0 ] || die "--stuck-on goes with --migrate or --migrate-pair, not --interrupt"
  git -C "$ROOT" rev-parse -q --verify "refs/tags/$STUCK_ON" >/dev/null || die "no tag $STUCK_ON in this checkout"
fi
if [ -n "$SETUP_STOPPED" ]; then
  [ "$MIGRATE" = 0 ] && [ "$INTERRUPT" = 0 ] && [ -z "$STUCK_ON" ] || die "--setup-stopped goes without --migrate, --interrupt and --stuck-on"
  git -C "$ROOT" rev-parse -q --verify "refs/tags/$SETUP_STOPPED" >/dev/null || die "no tag $SETUP_STOPPED in this checkout"
  case "$RESUME" in to) ;; plain) FAST_CHECK=0 ;; *) die "--setup-stopped resumes with --resume to or plain" ;; esac
elif [ "$RESUME" = plain ]; then die "--resume plain goes with --setup-stopped"
fi
: > "$RESULTS"; START_TS="$(now)"; HELPER_PID=''

st() { # st [--aws] ARGS... — the throwaway's ./stack, clean environment, no terminal
  [ "$MIGRATE" != 0 ] || [ "$(get_env COMPOSE_PROJECT_NAME)" = "$PROJECT" ] || { echo "xx  throwaway .env does not name project $PROJECT" >&2; return 99; }
  if [ "${1:-}" = --aws ]; then
    shift
    # (the real names: no project in the shell either, as a default install was set up — a name from the shell is
    # written to .env by the first setup, and such an install never meets the new default name's claim: JON-945)
    ( export AWS_REGION_NAME="${AWS_REGION_NAME:-us-east-1}" COMPOSE_PROJECT_NAME="$PROJECT"
      [ "$MIGRATE" != default ] || unset COMPOSE_PROJECT_NAME
      clean_env AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_REGION_NAME COMPOSE_PROJECT_NAME
      cd "$STACK" && exec "$NOTTY" "$STACK/stack" "$@" </dev/null )
  else ( clean_env ${MIG_ENV:+$(printf '%s\n' $MIG_ENV | sed 's/=.*//')}; [ -z "${MIG_ENV:-}" ] || export $MIG_ENV
         cd "$STACK" && exec "$NOTTY" "$STACK/stack" "$@" </dev/null ); fi
}
# _migrate_teardown_project P — the volumes, images and networks of the move's project P
_migrate_teardown_project() {
  docker volume ls -q | grep -E "^${1}_" | xargs -r docker volume rm >/dev/null 2>&1 || true
  docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "^${1}/" | xargs -r docker image rm >/dev/null 2>&1 || true
  docker network ls --format '{{.Name}}' | grep -E "^${1}_" | xargs -r docker network rm >/dev/null 2>&1 || true
}
# migrate_teardown — what the move made: the new project (containers, volumes, images, networks), its folder, the old folder's link
migrate_teardown() {
  local nstack="$STACK" nproj="$PROJECT" img o
  if [ "$ROLLED_BACK" = 1 ]; then   # (rolled back: this suite's install is the old project again; the move's project kept its volumes, unused)
    [ -f "$STACK/.devos-ade-e2e" ] || return 0
    say "teardown: project $NEWP (the move's, unused since the rollback)"; _migrate_teardown_project "$NEWP"
    # the old code's owner marker, which the ordinary teardown (the new name only) does not know: only when it names this folder
    o="$(docker volume inspect --format '{{index .Labels "io.bedrock-now.dir"}}' "${PROJECT}_bedrock-now-owner" 2>/dev/null || true)"
    [ -z "$o" ] || [ "$(real_dir "$o")" != "$(real_dir "$STACK")" ] || docker volume rm "${PROJECT}_bedrock-now-owner" >/dev/null 2>&1 || true
    return 0
  fi
  [ "$nproj" = "$NEWP" ] && [ -f "$nstack/.devos-ade-e2e" ] || return 0
  say "teardown: project $nproj (the move's)"
  ( cd "$nstack" && docker compose -p "$nproj" down -v --remove-orphans >/dev/null 2>&1 ) || true
  _migrate_teardown_project "$nproj"
  [ ! -L "$OLD_STACK" ] || rm -f "$OLD_STACK"
  chmod -R u+rwX "$nstack" 2>/dev/null; rm -rf "$nstack"
  STACK="$OLD_STACK"; PROJECT="$OLD_PROJECT"   # (the ordinary teardown now removes the backup volumes of the old project)
}
check() { # check ID OK MESSAGE — records PASS when OK is 0
  if [ "$2" = 0 ]; then record upgrade "$1" PASS "$(( $(now) - START_TS ))" "$3"; else record upgrade "$1" FAIL "$(( $(now) - START_TS ))" "$3"; fi
}
# profile_summaries CALLS PREFIX — where a setup's time went, from the stack's profile (lib/steps.sh upd_prof_begin; JON-972):
#   PREFIX-summary.tsv  its docker, curl and sleep calls summed by command and callers (ms, count, what, callers)
#   PREFIX-steps.tsv    each step's time outside those calls (ms, step ms, step)
#   PREFIX-digests.tsv  the digests of the steps' inputs, summed by step (ms, count, slowest ms, step<role); a digest's own
#                       docker calls are in its time and in the summary's
#   PREFIX-gaps.tsv     the time between steps, when none runs (ms, of it in digests, the step before, the step after)
profile_summaries() {
  local in="$1" pre="$2"
  awk -F '\t' '$2 != "step" && $2 != "digest" { k = $2 "\t" $3; ms[k] += $1; n[k]++; all += $1; c++ }
    END { for (k in ms) printf "%d\t%d\t%s\n", ms[k], n[k], k; printf "%d\t%d\tall\n", all, c }' "$in" | sort -rn > "$pre-summary.tsv"
  # (each step's time outside docker, curl and sleep: its end less its start less its calls' — where to look next)
  awk -F '\t' '$2 == "step" { split($3, w, " "); l = substr($3, length(w[1]) + 2); if (w[1] == "begin") { at[l] = $4; open[l] = 1; spent[l] = 0 } else if (open[l]) { printf "%d\t%d\t%s\n", $4 - at[l] - spent[l], $4 - at[l], l; open[l] = 0 }; next }
    $2 == "digest" { next }
    { for (l in open) if (open[l]) spent[l] += $1 }' "$in" | sort -rn > "$pre-steps.tsv"
  awk -F '\t' '$2 == "digest" { ms[$3] += $1; n[$3]++; if ($1 > mx[$3]) mx[$3] = $1; all += $1; c++ }
    END { for (k in ms) printf "%d\t%d\t%d\t%s\n", ms[k], n[k], mx[k], k; printf "%d\t%d\t-\tall\n", all, c }' "$in" | sort -rn > "$pre-digests.tsv"
  # (a digest's line comes after its calls, with its start: placed by its start, as the steps are)
  sort -t "$(printf '\t')" -k4,4n -s "$in" | awk -F '\t' 'BEGIN { last = "(the start)"; gat = 0 }
    $2 == "step" { split($3, w, " "); l = substr($3, length(w[1]) + 2)
      if (w[1] == "begin") { if (nopen == 0 && $4 > gat) { printf "%d\t%d\t%s\t%s\n", $4 - gat, gd, last, l; all += $4 - gat; alld += gd }; if (!open[l]) { open[l] = 1; nopen++ } }
      else if (open[l]) { open[l] = 0; nopen--; if (nopen == 0) { gat = $4; last = l; gd = 0 } }
      next }
    $2 == "digest" && nopen == 0 { gd += $1 }
    END { printf "%d\t%d\tall\t-\n", all, alld }' | sort -rn > "$pre-gaps.tsv"
}
finish() {
  local rc=$?
  trap - EXIT INT TERM HUP
  [ -z "$HELPER_PID" ] || e2e_helper_stop
  if [ "$KEEP" = 0 ] && [ "$MIGRATE" != 0 ] && [ -n "${OLD_STACK:-}" ]; then migrate_teardown; fi
  if [ "$KEEP" = 0 ]; then teardown; else say "kept: tests/e2e/upgrade.sh --teardown --project $PROJECT removes it"; fi
  awk -F'\t' '$3 == "FAIL" { f++ } END { printf "%d checks, %d failed (%s)\n", NR, f + 0, FILENAME }' "$RESULTS" >&2
  exit "$rc"
}
trap finish EXIT
trap 'warn "interrupted"; exit 130' INT TERM HUP

# portal URL and curl with the session kept in $OUT/jar
pp() { get_env PORTAL_PORT; }
pcurl() { curl -sS -m 30 --resolve "$HOST:$(pp):127.0.0.1" -b "$OUT/jar" -c "$OUT/jar" "$@"; }
purl() { printf 'http://%s:%s%s\n' "$HOST" "$(pp)" "$1"; }
# owui PY — Python in the throwaway's Open WebUI container, signed in as its admin the way Caddy signs the portal's
# session in (the trusted header with the admin's email; Open WebUI ignores the password then): TOKEN and
# api(method, path, body, token) are defined for PY
owui() {
  ( E2E_OWUI_EMAIL="$(get_env OPENWEBUI_ADMIN_EMAIL)"; export E2E_OWUI_EMAIL
    cd "$STACK" && docker compose -p "$PROJECT" exec -T -e E2E_OWUI_EMAIL open-webui python3 -c "
import json, os, urllib.request
def api(method, path, body=None, token=None, extra=None):
    req = urllib.request.Request('http://127.0.0.1:8080' + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json', **(extra or {}), **({'Authorization': 'Bearer ' + token} if token else {})})
    return json.load(urllib.request.urlopen(req, timeout=30))
TOKEN = api('POST', '/api/v1/auths/signin', {'email': '', 'password': ''}, extra={'X-Portal-User': os.environ['E2E_OWUI_EMAIL']})['token']
$1" ) </dev/null
}
# cexec SERVICE ARGS... — docker exec in the throwaway's container of SERVICE (an overlay's service too)
cexec() {
  local s="$1" id; shift
  id="$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.oneoff=False --filter "label=com.docker.compose.service=$s" | head -n 1)"
  [ -n "$id" ] || { echo "no $s container in project $PROJECT" >&2; return 1; }
  docker exec -i "$id" "$@"
}
# codeapi METHOD PATH [JSON] — the Code page's own API, asked in its container as the main Caddy asks it (its secret
# header, its own origin); prints the answer, fails on an HTTP error
codeapi() {
  cexec code node -e '
const http = require("http"); const [m, p, b] = process.argv.slice(1); const port = Number(process.env.CODE_PORT || 8095);
const req = http.request({ host: "127.0.0.1", port, method: m, path: p, headers: { "X-Bn-Code-Proxy": process.env.CODE_PROXY_SECRET,
  Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" } }, (res) => {
  let d = ""; res.on("data", (c) => { d += c; }); res.on("end", () => { process.stdout.write(d); process.exitCode = res.statusCode < 300 ? 0 : 1; });
});
req.on("error", (e) => { console.error(e.message); process.exitCode = 2; });
if (b) req.write(b);
req.end();' "$@" </dev/null
}
# code_project ID -> the project's record and its settings' trust (state, hash, when), as the Code page shows them
code_project() {
  { codeapi GET /api/projects && echo && codeapi GET "/api/projects/$1/settings"; } | python3 -c '
import json, sys
lines = [l for l in sys.stdin.read().splitlines() if l.strip()]
projects, settings = json.loads(lines[0]), json.loads(lines[1])
rec = [p for p in projects["projects"] if p.get("id") == sys.argv[1]]
print(json.dumps({"project": {k: rec[0].get(k) for k in ("id", "name", "root")} if rec else None,
                  "trust": {k: settings.get(k) for k in ("state", "hash", "trustedAt")}}, sort_keys=True))' "$1"
}
# psql_keys DB TABLE COLUMN -> the column's values, sorted (the database's own rows, read in the postgres container)
psql_keys() {
  ( cd "$STACK" && docker compose -p "$PROJECT" exec -T postgres psql -U postgres -d "$1" -Atc "SELECT \"$3\" FROM \"$2\" ORDER BY 1" ) </dev/null 2>/dev/null
}
# psql_sql DB SQL -> what the query prints (-At), read in the postgres container; nothing (and no error text) when it fails
# psql_sql DB SQL -> the query's rows; at most 60 s where timeout(1) exists (the test host), so a stuck query never holds the
# e2e lock
psql_sql() {
  local t=(); command -v timeout >/dev/null 2>&1 && t=(timeout 60)
  ( cd "$STACK" && "${t[@]}" docker compose -p "$PROJECT" exec -T postgres psql -U postgres -d "$1" -Atc "$2" ) </dev/null 2>/dev/null
}
KEYS="openwebui:chat:id openwebui:user:id openwebui:function:id litellm:LiteLLM_VerificationToken:token litellm:LiteLLM_SpendLogs:request_id"
snapshot() { # snapshot DIR — what must survive the update
  local d="$1" k; mkdir -p "$d"
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Label "com.docker.compose.service"}}' | sort > "$d/services"
  docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | sort > "$d/volumes"
  docker volume ls -q | grep -xF "${PROJECT}_bedrock-now-owner" >> "$d/volumes" || true
  while read -r k; do docker volume inspect --format '{{.Name}} {{.Mountpoint}}' "$k"; done < "$d/volumes" > "$d/mounts"
  for k in $KEYS; do psql_keys "${k%%:*}" "$(printf '%s' "$k" | cut -d: -f2)" "${k##*:}" > "$d/keys-${k//:/-}"; done
  sort "$STACK/.env" > "$d/env"
  for k in PORTAL_PORT LITELLM_PORT SHARED_MCP_PORT PORTAL_HOST COMPOSE_PROJECT_NAME TERMINAL_WORKSPACE; do printf '%s=%s\n' "$k" "$(get_env "$k")"; done > "$d/addresses"
  pcurl "$(purl /manifest.webmanifest)" > "$d/manifest.json" || true
  git -C "$STACK" describe --tags --always > "$d/version" 2>/dev/null || true
}


# old_req METHOD HOST PATH [HEADER...] -> "CODE LOCATION SETCOOKIE-COUNT" of the throwaway's Caddy asked for HOST (any Host header
# is answered by the same listener; the body is sent as it would be, nothing is followed)
old_req() {
  local m="$1" h="$2" path="$3" hdr="$OUT/old-req.hdr" code; shift 3
  local args=(); [ "$m" != HEAD ] || args=(-I)
  [ "$m" = HEAD ] || args+=(-X "$m")
  case "$m" in POST | PUT | DELETE) args+=(--data 'k=v') ;; esac
  code="$(curl -sS -m 20 -o /dev/null -D "$hdr" -w '%{http_code}' --resolve "$h:$(pp):127.0.0.1" "${args[@]}" "$@" "http://$h:$(pp)$path" 2>/dev/null || echo 000)"
  printf '%s %s %s\n' "$code" "$(tr -d '\r' < "$hdr" | sed -n 's/^[Ll]ocation: //p' | head -1)" "$(grep -ci '^set-cookie:' "$hdr" || true)"
}
migrate_checks() {
  local m r want h sub vol n k ok left l t a b
  # --- the old hostname is not forwarded (JON-865): it is an unknown host to Caddy (caddy/Caddyfile, the catch-all site importing unknown_host):
  #     GET and HEAD get the portal's unknown-host page, 404 (also 404 "unknown host" while the portal is down); every other method 405.
  #     Never a 308, never a Location, never a cookie, never an upgrade.
  for m in GET HEAD POST PUT DELETE; do
    want=405; case "$m" in GET | HEAD) want=404 ;; esac
    r="$(old_req "$m" "$OLDHOST_LEGACY" "/some/path?a=1&b=two")"
    check "old-host-$m" "$([ "$r" = "$want  0" ] && echo 0 || echo 1)" "$m $OLDHOST_LEGACY -> '$r' (want $want, no Location, no cookie)"
  done
  for sub in chat admin files code terminal git; do
    r="$(old_req GET "$sub.$OLDHOST_LEGACY" "/x?y=1")"
    check "old-host-$sub" "$([ "$r" = "404  0" ] && echo 0 || echo 1)" "$sub.$OLDHOST_LEGACY -> '$r' (want 404, no Location, no cookie)"
  done
  for sub in terminal code; do
    r="$(old_req GET "$sub.$OLDHOST_LEGACY" "/ws" -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==')"
    check "old-host-websocket-$sub" "$([ "$r" = "404  0" ] && ! grep -qi '^sec-websocket-accept' "$OUT/old-req.hdr" && echo 0 || echo 1)" "$sub upgrade on the old host: $r (want 404, never 101)"
  done
  # --- the old origin is never an acceptable Origin on the new host (a state-changing request)
  for m in POST PUT DELETE; do
    code="$(curl -sS -m 20 -o /dev/null -w '%{http_code}' --resolve "$HOST:$(pp):127.0.0.1" -X "$m" -H "Origin: http://$OLDHOST_LEGACY:$(pp)" \
      -H 'X-Requested-With: devos-ade' -b "$OUT/jar" --data '{}' "http://$HOST:$(pp)/api/update/check" 2>/dev/null || echo 000)"
    # (no route of the portal takes PUT or DELETE: those are refused before any handler, 405 — no state can change either way)
    rc=1; case "$m:$code" in *:400 | *:403 | PUT:405 | DELETE:405) rc=0 ;; esac
    check "old-origin-refused-$m" "$rc" "$m on the new host with Origin http://$OLDHOST_LEGACY: $code (want 400 or 403; 405 for a method no route takes)"
  done
  # --- the seeded Open WebUI chat is still the user's: the same email signs in, sees it, and no second account came
  got="$(owui "print([u.get('email') for u in api('GET', '/api/v1/users/all', None, TOKEN).get('users', [])])" 2>/dev/null)"
  rc=1
  if [[ "$got" == *admin@devos-ade.local* ]]; then rc=1; elif [[ "$got" == *admin@bedrock-now.local* ]]; then rc=0; fi
  check no-second-user "$rc" "Open WebUI users: $got"
  # --- the old copy: removed by the update itself after its checks passed (volumes and image tags), and the marker says so
  : > "$OUT/old-volumes-left"
  while read -r vol; do
    [ -n "$vol" ] || continue
    docker volume inspect "$vol" >/dev/null 2>&1 && echo "$vol" >> "$OUT/old-volumes-left"
  done < "$OUT/before/volumes"
  check old-copy-removed "$([ ! -s "$OUT/old-volumes-left" ] && echo 0 || echo 1)" "old volumes still there: $(tr '\n' ' ' < "$OUT/old-volumes-left")"
  check old-images-removed "$([ -z "$(docker image ls -q "$OLD_PROJECT/portal:local")" ] && [ -n "$(docker image ls -q "$PROJECT/portal:local")" ] && echo 0 || echo 1)" "the old image tags are gone, the new ones are there"
  check old-copy-marker "$(grep -qx 'old_copy=removed' "$STACK/.state/migrate/marker" && echo 0 || echo 1)" "$(grep -E '^(old_copy|freed_kb|verify_failed)=' "$STACK/.state/migrate/marker" | tr '\n' ' ')"
  check backup-env "$([ -f "$STACK/.env.pre-devos-ade" ] && echo 0 || echo 1)" ".env.pre-devos-ade"
  st migrate > "$LOGS/migrate-status.log" 2>&1
  check migrate-status-said "$(grep -q "old copy was removed" "$LOGS/migrate-status.log" && grep -q "moved to" "$LOGS/migrate-status.log" && echo 0 || echo 1)" "$(tr '\n' ' ' < "$LOGS/migrate-status.log" | cut -c1-200)"
  check marker-complete "$(grep -qx 'status=complete' "$STACK/.state/migrate/marker" && echo 0 || echo 1)" "$(tr '\n' ' ' < "$STACK/.state/migrate/marker" 2>/dev/null | cut -c1-160)"
  # --- the layout like the owner's: moved by rename, byte-identical, relative links as they were, absolute ones rewritten
  ST="$STACK/.state"
  check mlx-moved-not-copied "$([ "$(ls -di "$ST/mlx/hf" | cut -d' ' -f1)" = "$(cat "$OUT/inode-before")" ] && echo 0 || echo 1)" "inode of .state/mlx/hf: before $(cat "$OUT/inode-before"), after $(ls -di "$ST/mlx/hf" | cut -d' ' -f1)"
  ( cd "$ST" && find mlx/hf -type f -exec cksum {} + | LC_ALL=C sort -k3 ) > "$OUT/layout-after.cksum"
  check sample-files-identical "$(cmp -s "$OUT/layout-before.cksum" "$OUT/layout-after.cksum" && echo 0 || echo 1)" "$(wc -l < "$OUT/layout-after.cksum" | tr -d ' ') files under .state/mlx/hf"
  ( cd "$ST/mlx/hf/hub/models--e2e--partial/snapshots/rev1" && readlink config.json model.safetensors ) > "$OUT/links-after"
  check relative-links-unchanged "$(cmp -s "$OUT/links-before" "$OUT/links-after" && echo 0 || echo 1)" "$(tr '\n' ' ' < "$OUT/links-after")"
  t="$(readlink "$ST/runtimes/lmstudio/home/.lmstudio/models/e2e/m.gguf")"
  check absolute-link-rewritten "$([ "$t" = "$ST/mlx/hf/hub/models--e2e--partial/blobs/bbbb2222" ] && [ -e "$ST/runtimes/lmstudio/home/.lmstudio/models/e2e/m.gguf" ] && echo 0 || echo 1)" "lms import link -> $t"
  check lmstudio-records "$(grep -q "^$STACK/.state/runtimes/lmstudio/home/.lmstudio/llmster/" "$ST/runtimes/lmstudio/llmster.run" && grep -q "$STACK/.state/runtimes/lmstudio/home\"" "$ST/runtimes/lmstudio/home/.lmstudio/.internal/llmster-install-location.json" && [ "$(cat "$ST/runtimes/lmstudio/home/.lmstudio-home-pointer")" = "$STACK/.state/runtimes/lmstudio/home/.lmstudio" ] && echo 0 || echo 1)" "llmster.run, install-location.json and the home pointer name $STACK"
  check session-record "$(grep -q "$STACK/.state/sessions/e2e" "$ST/sessions/e2e.json" && echo 0 || echo 1)" "$(cat "$ST/sessions/e2e.json")"
  # (the old folder as a whole path: the Code page's workspace beside it keeps its name, <old folder>-workspace)
  left="$(grep -rIlE --exclude-dir=.git --exclude-dir=backups --exclude-dir=migrate --exclude=.env.pre-devos-ade \
    -- "$(printf '%s' "$OLD_STACK" | sed 's/[][\.*^$+?(){}|]/\\&/g')([^A-Za-z0-9._-]|\$)" "$STACK" 2>/dev/null | head -5 | tr '\n' ' ')"
  while IFS= read -r l; do t="$(readlink "$l")"; case "$t" in "$OLD_STACK" | "$OLD_STACK"/*) left="$left link:$l" ;; esac; done <<EOF
$(find "$STACK" -path "$STACK/.git" -prune -o -type l -print 2>/dev/null)
EOF
  check no-old-path-left "$([ -z "$left" ] && echo 0 || echo 1)" "files or links still naming $OLD_STACK: ${left:-none}"
  # --- then: the way back, or the end of the backup
  case "$THEN" in
    next-update)
      # (no newer release exists here: --force runs every step an update to the next release runs, the move's cleanup too)
      st update --force --yes > "$LOGS/next-update.log" 2>&1; n=$?
      check next-update-ran "$n" "the next ./stack update: exit $n"
      check leftovers-removed "$([ ! -f "$STACK/.env.pre-devos-ade" ] && [ ! -L "$OLD_STACK" ] && echo 0 || echo 1)" ".env.pre-devos-ade and the old folder link are gone" ;;
    rollback)
      # data written after the move must come back with the rollback (the old volumes were removed: they are made again from the new ones)
      AFTER_CHAT="$(owui "print(api('POST', '/api/v1/chats/new', {'chat': {'title': 'e2e-after-move', 'messages': []}}, TOKEN)['id'])" 2>/dev/null)"
      check chat-after-move-made "$([ -n "$AFTER_CHAT" ] && echo 0 || echo 1)" "a chat written on the new project: ${AFTER_CHAT:-not made}"
      st migrate --rollback --yes > "$LOGS/rollback.log" 2>&1; n=$?
      check rollback-ran "$n" "./stack migrate --rollback: exit $n"
      check rollback-folder "$([ -f "$OLD_STACK/.env" ] && [ ! -L "$OLD_STACK" ] && [ ! -e "$STACK" ] && echo 0 || echo 1)" "the install is back at $OLD_STACK"
      STACK="$OLD_STACK"; PROJECT="$OLD_PROJECT"; HOST="$OLD_HOST"; ROLLED_BACK=1
      # (a normal checkout's permissions, umask 022, as the clone's: containers read some of these files as other users)
      ( umask 022; git -C "$STACK" -c advice.detachedHead=false checkout -q "$FROM" 2>/dev/null ); st up --yes > "$LOGS/rollback-up.log" 2>&1; n=$?
      if [ "$n" != 0 ]; then   # what the old code's start left, for the report
        { docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}} {{.Status}}'
          c="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" --filter health=unhealthy | head -n 1)"
          [ -z "$c" ] || { docker inspect --format '{{json .State.Health}}' "$c"; docker logs --tail 60 "$c" 2>&1; }
          ls -la "$STACK/caddy" | head -n 20; } > "$LOGS/rollback-diag.txt" 2>&1; redact "$LOGS/rollback-diag.txt"
      fi
      check rollback-old-project-runs "$n" "the old code starts the old project again: exit $n"
      # every volume of the old project is there again: those with data copied back by the rollback, the socket folders
      # and the owner volume (never copied: empty by design) made by the old code's start
      gone="$(comm -23 <(sort "$OUT/before/volumes") <(docker volume ls -q | sort) | tr '\n' ' ')"
      check rollback-volumes "$([ -z "$gone" ] && echo 0 || echo 1)" "every volume of the old project is there after its start${gone:+; missing: $gone}"
      got="$(owui "print(api('GET', '/api/v1/chats/$CHAT_ID', None, TOKEN)['title'])" 2>/dev/null)"
      check rollback-chat-kept "$([ "$got" = e2e-upgrade ] && echo 0 || echo 1)" "the chat on the old project: ${got:-gone}"
      got="$(owui "print(api('GET', '/api/v1/chats/$AFTER_CHAT', None, TOKEN)['title'])" 2>/dev/null)"
      check rollback-keeps-data-written-since "$([ "$got" = e2e-after-move ] && echo 0 || echo 1)" "the chat written after the move, on the old project: ${got:-gone}" ;;
  esac
}

# --- 1. stage and set up the release before ---
if [ "$MIGRATE" = default ]; then   # the real names: never beside a live install of either
  live="$( { docker ps -aq --filter label=com.docker.compose.project=bedrock-now; docker ps -aq --filter label=com.docker.compose.project=devos-ade
             docker volume ls -q | grep -E '^(bedrock-now|devos-ade)_' || true
             ls -d "$HOME/bedrock-now" "$HOME/devos-ade" 2>/dev/null || true; } | tr '\n' ' ')"
  [ -z "$live" ] || die "--migrate refuses: a live install of bedrock-now or devos-ade is here ($live). Run it on a host without one (the Linux test host), or use --migrate-pair for the test-only name pair. Nothing was changed."
fi
claim_project
# shellcheck disable=SC2034  # (OWNED: read by teardown)
[ "$OWN_STATE" != ours ] || { warn "project $PROJECT: $OWN_WHY — removing those leftovers first"; teardown; OWNED=1; }
if [ -e "$STACK" ]; then
  [ -f "$STACK/.devos-ade-e2e" ] || die "$STACK exists and was not created by this suite — nothing was changed"
  chmod -R u+rwX "$STACK"; rm -rf "$STACK"
fi
say "staging $FROM in $STACK"
if [ "$REAL_GITHUB" = 1 ]; then
  ( umask 022; git clone --quiet "$OLD_URL" "$STACK" ) || die "git clone of $OLD_URL failed"
  TO="$(git -C "$STACK" -c versionsort.suffix=- tag -l 'v[0-9]*' --sort=-v:refname | grep -v -- - | sed -n 1p)"
else
  ( umask 022; git clone --quiet --no-hardlinks "$ROOT" "$STACK" ) || die "git clone failed"
  # the release to update to: this checkout's HEAD and working tree, tagged v0.25.0 in the throwaway only
  git -C "$STACK" checkout -q -b e2e-next
  if ! (cd "$ROOT" && git diff --quiet HEAD); then
    ( cd "$ROOT" && git diff HEAD --binary ) | ( umask 022; git -C "$STACK" apply --whitespace=nowarn ) || die "the working tree's changes do not apply"
  fi
  ( cd "$ROOT" && git ls-files --others --exclude-standard -z ) | while IFS= read -r -d '' f; do
    case "$f" in tests/e2e/out/* | tests/e2e/work/*) continue ;; esac
    ( umask 022; mkdir -p "$STACK/$(dirname "$f")" && cp -p "$ROOT/$f" "$STACK/$f" ) || exit 1
  done || die "could not copy the untracked files"
  git -C "$STACK" add -A
  git -C "$STACK" -c user.name=e2e -c user.email=e2e@example.invalid commit -q --allow-empty -m "e2e: the release to update to"
  # (a number no tag of this checkout has, nor ever fetches: v0.25.0 until that release exists, then the patch
  # after the newest release here — origin's tags never collide with it)
  TO="$(git -C "$ROOT" -c versionsort.suffix=- tag -l 'v[0-9]*' --sort=-v:refname | grep -v -- - | sed -n 1p)"
  case "$TO" in v0.[0-9].* | v0.1[0-9].* | v0.2[0-4].* | '') TO=v0.25.0 ;; *) TO="${TO%.*}.$(( ${TO##*.} + 1 ))" ;; esac
  git -C "$STACK" -c user.name=e2e -c user.email=e2e@example.invalid tag -a "$TO" -m "$TO (e2e)" e2e-next
fi
[ -n "$TO" ] || die "no release to update to"
git -C "$STACK" -c advice.detachedHead=false checkout -q "$FROM" || die "cannot check out $FROM"
[ "$SETTLED" = 0 ] || grep -q -- '--update-mode) UPD_MODE=1' "$STACK/lib/commands.sh" 2>/dev/null ||
  die "--settled needs a FROM with ./stack setup --update-mode (v0.49.0 and later): $FROM has none"
: > "$STACK/.devos-ade-e2e"; printf '/.devos-ade-e2e\n' >> "$STACK/.git/info/exclude"   # (the marker lib.sh's teardown reads)
cp "$STACK/.env.example" "$STACK/.env"; chmod 600 "$STACK/.env"
pick_port P 18580; pick_port L 14580; pick_port M 18965
if [ "$MIGRATE" = default ]; then : ; else set_env COMPOSE_PROJECT_NAME "$PROJECT"; set_env PORTAL_HOST "$HOST"; fi   # (the old default: neither is in .env)
set_env PORTAL_PORT "$P"
set_env LITELLM_PORT "$L"; set_env SHARED_MCP_PORT "$M"
# the email: the owner's own default in the move (every store is keyed by it); an address of the suite otherwise
if [ "$MIGRATE" != 0 ]; then set_env OPENWEBUI_ADMIN_EMAIL "admin@bedrock-now.local"; else set_env OPENWEBUI_ADMIN_EMAIL "e2e-admin@example.com"; fi
for kv in $BUDGETS; do set_env "${kv%%=*}" "${kv#*=}"; done
set_env PORTAL_PASSWORD "$(openssl rand -hex 10)"
seed_cheap_default   # (new sessions on Haiku: no flow falls back to a dearer model — the no-opus-spend check)
WS="$(terminal_workspace_dir)"; ( umask 077; mkdir -p "$WS" ) && : > "$WS/.devos-ade-e2e"; set_env TERMINAL_WORKSPACE "$WS"
( umask 022; mkdir -p "$STACK/.state/update-check" ); chmod 700 "$STACK/.state"; : > "$STACK/.state/portal-password-shown"
# no GitHub call from the portal before the update (its check counts as done; --real-github asks for one at the end)
printf '{"checked_at": "%s", "error": null}\n' "$(date -u +%Y-%m-%dT%H:%M:%S+00:00)" > "$STACK/.state/update-check/latest.json"
chmod 644 "$STACK/.state/update-check/latest.json"
# (each setup keeps its steps' inputs, values as checksums, from this first one on: the update and the fast apply below then
# say what made each of their steps run — lib/steps.sh upd_trace_on)
[ "$FAST_CHECK" != 1 ] || { mkdir -p "$STACK/.state/update" && : > "$STACK/.state/update/trace-on"; }
say "setup at $FROM (log: $LOGS/setup.log)"
st --aws setup --yes > "$LOGS/setup.log" 2>&1; rc=$?; redact "$LOGS/setup.log"
check setup-before "$rc" "./stack setup at $FROM: exit $rc"
[ "$rc" = 0 ] || die "setup failed — see $LOGS/setup.log"
if [ "$SETTLED" = 1 ]; then
  say "settled: setup at $FROM once more, in update mode (log: $LOGS/settled-apply.log)"
  T0="$(now)"; st setup --yes --update-mode > "$LOGS/settled-apply.log" 2>&1; rc=$?; T1="$(now)"; redact "$LOGS/settled-apply.log"
  check settled-apply "$rc" "./stack setup --update-mode at $FROM once more: exit $rc, $((T1 - T0)) s"
  [ "$rc" = 0 ] || die "the second apply failed — see $LOGS/settled-apply.log"
fi
if [ "$MIGRATE" = default ]; then   # the owner's kind of install: its .env names no project (JON-945)
  check env-names-no-project "$([ -z "$(get_env COMPOSE_PROJECT_NAME)" ] && echo 0 || echo 1)" ".env after setup: COMPOSE_PROJECT_NAME='$(get_env COMPOSE_PROJECT_NAME)'"
fi

# --- 2. seed ---
get_env PORTAL_PASSWORD > "$OUT/pw"   # (from a file: never on a command line)
pcurl -o /dev/null -w '%{http_code}' -H "Origin: $(purl '')" --data-urlencode "password@$OUT/pw" "$(purl /login)" > "$OUT/login.code"
rm -f "$OUT/pw"
check signed-in "$([ "$(cat "$OUT/login.code")" = 303 ] && echo 0 || echo 1)" "the portal's sign-in: $(cat "$OUT/login.code")"
CHAT_ID="$(owui "print(api('POST', '/api/v1/chats/new', {'chat': {'title': 'e2e-upgrade', 'messages': []}}, TOKEN)['id'])" 2> "$LOGS/owui-seed.log")"
check chat-made "$([ -n "$CHAT_ID" ] && echo 0 || echo 1)" "Open WebUI chat ${CHAT_ID:-not made (log $LOGS/owui-seed.log)}"
# One Bedrock model hidden from Chat's picker before the update (set before the snapshot), so the update keeps it hidden:
#  - a release that marks it the current way (meta.devos_ade_hidden, v0.85.0 and later): as Settings hides it, through
#    ./stack config apply, applied live. JON-1884: no step of the update runs again for it (setting-saved-ran-no-step,
#    when the release updated from notes what config apply applied), so the update timed below is the update's own; it
#    was MODELS_HIDDEN written into .env, which ran 12 steps again on every release's test (about 20 s). JON-1907: nor for
#    any other .env key the save itself changed (the checksum of each key's lines before and after it, never a value; a
#    release that still removes .env.example's empty STT_API_KEY= line under Bedrock is said, not counted);
#  - an older one (meta.bedrock_now_hidden, up to v0.84.0; JON-848): marked the way it wrote it (hidden, is_active false) in
#    Open WebUI's database, and MODELS_HIDDEN written into .env, so the sync after the update moves the mark to the new name.
HIDE_HOW=none; FROM_NOTES_APPLIED=0; FROM_KEEPS_EMPTY_STT=0; SAVED_KEYS=''; SAVED_READ=0
grep -q '^upd_env_applied()' "$STACK/lib/steps.sh" 2>/dev/null && FROM_NOTES_APPLIED=1
# (a release tag: v0.88.13 and later keep the empty STT_API_KEY= line, JON-1907; anything else: the line that keeps it)
case "$FROM" in
  v[0-9]*.[0-9]*.[0-9]*) [ "$(printf '%s\n' v0.88.13 "${FROM%%-*}" | sort -V | head -n 1)" != v0.88.13 ] || FROM_KEEPS_EMPTY_STT=1 ;;
  *) grep -qF '|| [ -z "$(get_env STT_API_KEY)" ] || args+=(-STT_API_KEY' "$STACK/lib/settings.sh" 2>/dev/null && FROM_KEEPS_EMPTY_STT=1 ;;
esac
# env_key_sums FILE -> "KEY<TAB>checksum" for each KEY=VALUE line, sorted: what changed, never a value
env_key_sums() {
  local l k
  while IFS= read -r l || [ -n "$l" ]; do
    case "$l" in [A-Za-z_]*=*) ;; *) continue ;; esac
    k="${l%%=*}"; case "$k" in *[!A-Za-z0-9_]*) continue ;; esac
    printf '%s\t%s\n' "$k" "$(printf '%s' "$l" | cksum | cut -d' ' -f1)"
  done < "$1" | LC_ALL=C sort
}
OLD_HIDE_ID="$(psql_sql openwebui "SELECT id FROM model WHERE meta::text LIKE '%AWS Bedrock%' AND meta::text NOT LIKE '%alias of%' AND meta::text NOT LIKE '%\"hidden\": true%' AND meta::text NOT LIKE '%\"hidden\":true%' ORDER BY id LIMIT 1")"
case "$OLD_HIDE_ID" in '' | *[!A-Za-z0-9._:/-]*) OLD_HIDE_ID='' ;; esac
# (Settings takes only a chat model the stack serves: the first such of Open WebUI's Bedrock models, when there is one)
CHAT_HIDE_ID=''
if [ -n "$OLD_HIDE_ID" ] && grep -q devos_ade_hidden "$STACK/lib/owui.sh" 2>/dev/null; then
  psql_sql openwebui "SELECT id FROM model WHERE meta::text LIKE '%AWS Bedrock%' AND meta::text NOT LIKE '%alias of%' AND meta::text NOT LIKE '%\"hidden\": true%' AND meta::text NOT LIKE '%\"hidden\":true%' ORDER BY id" > "$OUT/owui-bedrock-ids" 2>/dev/null || true
  CHAT_HIDE_ID="$(awk -F'\t' -v W="$OUT/owui-bedrock-ids" -v EN="$STACK/litellm/enabled-models.txt" '
      BEGIN { while ((getline l < EN) > 0) { e[l] = 1; n++ }; while ((getline l < W) > 0) want[++w] = l }
      $2 == "chat" && (n == 0 || ($1 in e)) { chat[$1] = 1 }
      END { for (i = 1; i <= w; i++) if (want[i] in chat) { print want[i]; exit } }' "$STACK/catalog/models.tsv" 2>/dev/null)"
  case "$CHAT_HIDE_ID" in *[!A-Za-z0-9._:/-]*) CHAT_HIDE_ID='' ;; esac
  [ -n "$CHAT_HIDE_ID" ] || say "no Open WebUI Bedrock model is a chat model Settings takes: hidden the old way instead"
fi
if [ -n "$CHAT_HIDE_ID" ]; then
  HIDE_HOW=settings; OLD_HIDE_ID="$CHAT_HIDE_ID"
  printf 'set MODELS_HIDDEN %s\n' "$(printf '%s' "$OLD_HIDE_ID" | openssl base64 -A)" > "$LOGS/hide.in"
  sums_before="$(env_key_sums "$STACK/.env")"
  ( clean_env; cd "$STACK" && "$NOTTY" "$STACK/stack" config apply --stdin < "$LOGS/hide.in" ) > "$LOGS/hide.log" 2>&1; rc=$?
  redact "$LOGS/hide.log"
  sums_after="$(env_key_sums "$STACK/.env")"
  # (kept in memory only: no file of checksums is left in the logs)
  if [ -n "$sums_before" ] && [ -n "$sums_after" ]; then
    SAVED_READ=1
    SAVED_KEYS="$(LC_ALL=C comm -3 <(printf '%s\n' "$sums_before") <(printf '%s\n' "$sums_after") | awk -F'\t' '{ print ($1 == "" ? $2 : $1) }' | LC_ALL=C sort -u | tr '\n' ' ' | sed 's/ $//')"
    say "the .env keys the save changed: ${SAVED_KEYS:-none}"
  else
    say "the .env keys around the save could not be read"
  fi
  unset sums_before sums_after
  check old-hidden-model-seeded "$([ "$rc" = 0 ] && [ "$(get_env MODELS_HIDDEN)" = "$OLD_HIDE_ID" ] && [ "$(psql_sql openwebui "SELECT count(*) FROM model WHERE id = '$OLD_HIDE_ID' AND meta::text LIKE '%devos_ade_hidden%'")" = 1 ] && echo 0 || echo 1)" "model $OLD_HIDE_ID hidden as Settings hides it (./stack config apply: exit $rc, log $LOGS/hide.log)"
elif [ -n "$OLD_HIDE_ID" ]; then
  HIDE_HOW=old
  meta_type="$(psql_sql openwebui "SELECT data_type FROM information_schema.columns WHERE table_name = 'model' AND column_name = 'meta'")"
  case "$meta_type" in json) cast='::json' ;; jsonb) cast='' ;; *) cast='::text' ;; esac
  psql_sql openwebui "UPDATE model SET is_active = false, meta = ((meta::text)::jsonb || '{\"hidden\": true, \"bedrock_now_hidden\": true}'::jsonb)$cast WHERE id = '$OLD_HIDE_ID'" > /dev/null
  set_env MODELS_HIDDEN "$OLD_HIDE_ID"
  check old-hidden-model-seeded "$([ "$(psql_sql openwebui "SELECT count(*) FROM model WHERE id = '$OLD_HIDE_ID' AND NOT is_active AND meta::text LIKE '%bedrock_now_hidden%'")" = 1 ] && echo 0 || echo 1)" "model $OLD_HIDE_ID marked hidden the old way (meta column: ${meta_type:-unknown})"
else
  OLD_HIDE_ID=''
  check old-hidden-model-seeded 0 "no Bedrock model row in Open WebUI's database on this stack: nothing to mark (hidden-kept is skipped)"
fi
code="$(curl -sS -m 60 -o "$LOGS/haiku.json" -w '%{http_code}' "http://127.0.0.1:$L/v1/chat/completions" \
  -H "Authorization: Bearer $(get_env LITELLM_KEY_CLAUDE_CODE)" -H 'Content-Type: application/json' \
  -d "{\"model\":\"$(get_env CLAUDE_BEDROCK_HAIKU_MODEL)\",\"max_tokens\":5,\"messages\":[{\"role\":\"user\",\"content\":\"Say ok\"}]}" || true)"
check haiku-answer "$([ "$code" = 200 ] && echo 0 || echo 1)" "a Haiku answer through LiteLLM: HTTP $code"
CANARY="shared/e2e-upgrade/canary.txt"; CANARY_V="kept-$(openssl rand -hex 4)"
( clean_env E2E_CANARY; export E2E_CANARY="$CANARY_V"; cd "$STACK" &&
  docker compose -p "$PROJECT" -f compose.yaml run --rm --no-deps -T -e E2E_CANARY --entrypoint /bin/sh rustfs-init -c \
    'printf %s "$E2E_CANARY" > /tmp/c && aws --endpoint-url http://rustfs:9000 s3 cp --only-show-errors /tmp/c s3://'"$CANARY" ) </dev/null > "$LOGS/canary.log" 2>&1
printf 'kept\n' > "$WS/e2e-upgrade.txt"
# a Code page project (a folder of the workspace) whose own settings are trusted — the record and the trust in the
# code container's code-state volume — and a file in the sandbox's home (the terminal-home volume)
PROJECT_ID="$(codeapi POST /api/projects '{"kind": "new", "folder": "e2e-upgrade-project"}' 2> "$LOGS/code-seed.log" |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["project"]["id"])' 2>> "$LOGS/code-seed.log")"
if [ -n "$PROJECT_ID" ]; then
  mkdir -p "$WS/e2e-upgrade-project/.claude"
  printf '{"permissions": {"allow": ["Bash(ls:*)"]}}\n' > "$WS/e2e-upgrade-project/.claude/settings.json"
  hash="$(codeapi GET "/api/projects/$PROJECT_ID/settings" 2>> "$LOGS/code-seed.log" | python3 -c 'import json, sys; print(json.load(sys.stdin).get("hash") or "")')"
  codeapi POST "/api/projects/$PROJECT_ID/trust" "{\"hash\": \"$hash\"}" > "$LOGS/code-trust.json" 2>> "$LOGS/code-seed.log"
fi
code_project "${PROJECT_ID:-none}" > "$OUT/code-project-before.json" 2>> "$LOGS/code-seed.log"
check code-project-made "$(grep -q '"state": "trusted"' "$OUT/code-project-before.json" && echo 0 || echo 1)" "$(cat "$OUT/code-project-before.json" 2>/dev/null)"
HOME_V="kept-$(openssl rand -hex 4)"
cexec terminal sh -c 'printf %s "$1" > "$HOME/.e2e-upgrade-home"' sh "$HOME_V" 2>> "$LOGS/code-seed.log"
check home-file-made "$([ "$(cexec terminal cat /home/claude/.e2e-upgrade-home 2>/dev/null)" = "$HOME_V" ] && echo 0 || echo 1)" "a file in the sandbox's home"
if [ "$INTERRUPT" = 1 ]; then
  cexec terminal sh -c 'head -c 400000000 /dev/urandom > "$HOME/.e2e-big" && sha256sum "$HOME/.e2e-big"' > "$OUT/big-before.sum" 2>> "$LOGS/code-seed.log"
  check big-file-made "$([ -s "$OUT/big-before.sum" ] && echo 0 || echo 1)" "400 MB in terminal-home: $(cut -c1-16 "$OUT/big-before.sum")"
fi
# the owner's kind of layout (the move only): a partial MLX download with relative links, LM Studio's records, an `lms import`
# link, a Code page session record — all under .state, with absolute paths into this folder where the real ones have them
if [ "$MIGRATE" != 0 ]; then
  ST="$STACK/.state"; HF="$ST/mlx/hf/hub/models--e2e--partial"
  mkdir -p "$HF/blobs" "$HF/snapshots/rev1" "$ST/runtimes/lmstudio/home/.lmstudio/.internal" "$ST/runtimes/lmstudio/home/.lmstudio/models/e2e" "$ST/sessions"
  head -c 300000 /dev/urandom > "$HF/blobs/aaaa1111.incomplete"; head -c 5000 /dev/urandom > "$HF/blobs/bbbb2222"
  ln -s ../../blobs/bbbb2222 "$HF/snapshots/rev1/config.json"; ln -s ../../blobs/aaaa1111.incomplete "$HF/snapshots/rev1/model.safetensors"
  printf '%s/.state/runtimes/lmstudio/home/.lmstudio/llmster/0.0.25-1/bin/llmster\t%s/.state/runtimes/lmstudio/home\t.\n' "$STACK" "$STACK" > "$ST/runtimes/lmstudio/llmster.run"
  printf '{"path":"%s/.state/runtimes/lmstudio/home/.lmstudio/llmster/0.0.25-1/bin/llmster","cwd":"%s/.state/runtimes/lmstudio/home"}\n' "$STACK" "$STACK" > "$ST/runtimes/lmstudio/home/.lmstudio/.internal/llmster-install-location.json"
  printf '%s/.state/runtimes/lmstudio/home/.lmstudio\n' "$STACK" > "$ST/runtimes/lmstudio/home/.lmstudio-home-pointer"
  ln -s "$HF/blobs/bbbb2222" "$ST/runtimes/lmstudio/home/.lmstudio/models/e2e/m.gguf"
  printf '{"cwd":"%s/.state/sessions/e2e","project":"e2e-upgrade-project"}\n' "$STACK" > "$ST/sessions/e2e.json"
  ( cd "$ST" && find mlx/hf -type f -exec cksum {} + | LC_ALL=C sort -k3 ) > "$OUT/layout-before.cksum"
  ( cd "$ST/mlx/hf/hub/models--e2e--partial/snapshots/rev1" && readlink config.json model.safetensors ) > "$OUT/links-before"
  ls -di "$ST/mlx/hf" | cut -d' ' -f1 > "$OUT/inode-before"
  for k in postgres; do :; done
fi
sleep 15   # (LiteLLM writes spend rows in batches)
snapshot "$OUT/before"

if [ "$INTERRUPT" = 1 ]; then
  # --interrupt: ./stack migrate --now killed while terminal-home is being copied, then resumed; the update goes on from the new folder
  git -C "$STACK" -c advice.detachedHead=false checkout -q "$TO" || die "cannot check out $TO"
  NSTACK="$(dirname "$STACK")/devos-ade"; MK="$STACK/.state/migrate/marker"
  say "interrupt: ./stack migrate --now, killed while vol.terminal-home=copying"
  st migrate --now --yes > "$LOGS/migrate-run1.log" 2>&1 &
  RUN1=$!
  for _ in $(seq 1 3000); do grep -qx 'vol.terminal-home=copying' "$MK" 2>/dev/null && break; sleep 0.1; done
  grep -qx 'vol.terminal-home=copying' "$MK" 2>/dev/null; caught=$?
  pkill -KILL -f "$STACK/stack migrate" 2>/dev/null
  kill -KILL "$RUN1" 2>/dev/null
  docker ps -q --filter "volume=${NEWP}_terminal-home" | xargs -r docker kill >/dev/null 2>&1
  wait "$RUN1" 2>/dev/null
  cp "$MK" "$LOGS/marker-after-kill" 2>/dev/null
  check interrupted-mid-copy "$caught" "killed with the marker at: $(grep -E '^(status|vol\.terminal-home|step\.[a-z]+)=' "$MK" 2>/dev/null | tr '\n' ' ')"
  mst="$(grep -E '^status=' "$MK" | tail -n 1)"
  check status-unfinished "$([ "$mst" = status=running ] && echo 0 || echo 1)" "marker $mst"
  out="$(st up --yes 2>&1)"; n=$?
  printf '%s\n' "$out" > "$LOGS/up-while-half-done.log"
  refused=1; if [ "$n" != 0 ]; then case "$out" in *'not finished'*) refused=0 ;; esac; fi
  check up-refused-half-done "$refused" "./stack up: exit $n; $(printf '%s' "$out" | tail -n 1 | cut -c1-160)"
  st migrate --now --yes > "$LOGS/migrate-run2.log" 2>&1; n=$?
  check resume-ran "$n" "./stack migrate --now again: exit $n"
  NMK="$NSTACK/.state/migrate/marker"
  check resume-copy-verified "$(grep -qx 'vol.terminal-home=verified' "$NMK" 2>/dev/null && grep -qx 'status=moved' "$NMK" 2>/dev/null && echo 0 || echo 1)" "$(grep -E '^(status|vol\.terminal-home)=' "$NMK" 2>/dev/null | tr '\n' ' ')"
  ( STACK="$NSTACK"; PROJECT="$NEWP"; HOST="$NEWHOST"; st update --force --yes > "$LOGS/update-after-resume.log" 2>&1 ); n=$?
  check update-after-resume "$n" "./stack update --force --yes in the new folder: exit $n"
  after="$( ( PROJECT="$NEWP"; cexec terminal sha256sum /home/claude/.e2e-big ) 2>/dev/null)"
  check big-file-identical "$([ -n "$after" ] && [ "$after" = "$(cat "$OUT/big-before.sum")" ] && echo 0 || echo 1)" "terminal-home 400 MB file after: $(printf '%s' "$after" | cut -c1-16)"
elif [ -n "$STUCK_ON" ]; then
  # --stuck-on: the update to STUCK_ON stops at the move's first check; the way out (JON-945)
  NSTACK="$(dirname "$STACK")/devos-ade"; MK="$STACK/.state/migrate/marker"
  say "stuck: ./stack update --to $STUCK_ON in a terminal (must stop at the move's first check)"
  st update --to "$STUCK_ON" --yes > "$LOGS/update-stuck.log" 2>&1; n=$?
  stopped=1
  if [ "$n" != 0 ] && grep -q 'already has volumes' "$LOGS/update-stuck.log" && grep -qx 'status=failed' "$MK" 2>/dev/null &&
    grep -qx 'failed_step=preflight' "$MK" 2>/dev/null && grep -qx 'result=running' "$STACK/.state/update/last.env" 2>/dev/null; then stopped=0; fi
  check stuck-at-first-check "$stopped" "./stack update --to $STUCK_ON: exit $n; $(grep -o 'failed at .preflight.*already has volumes ([^)]*)' "$LOGS/update-stuck.log" | head -n 1 | cut -c1-160)"
  check stuck-old-stack-up "$([ -n "$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter status=running -q)" ] && echo 0 || echo 1)" "the old project's containers still running"
  st update --yes > "$LOGS/update-plain.log" 2>&1; n=$?
  check plain-update-still-stuck "$([ "$n" != 0 ] && grep -q 'already has volumes' "$LOGS/update-plain.log" && echo 0 || echo 1)" "a plain ./stack update finishes the unfinished one with $STUCK_ON's code: exit $n"
  if [ "$RESUME" = to ]; then
    say "the way out: ./stack update --to $TO"
    st update --to "$TO" --yes > "$LOGS/update-way-out.log" 2>&1; n=$?
    check way-out-update-to "$n" "./stack update --to $TO: exit $n"
  else
    say "the way out by hand: the marker removed, ./stack migrate --now, ./stack update --force in the new folder"
    docker volume rm "${NEWP}_${NEWP}-owner" > "$LOGS/way-out-marker.log" 2>&1; n=$?
    check way-out-marker-removed "$n" "docker volume rm ${NEWP}_${NEWP}-owner: exit $n"
    st migrate --now --yes > "$LOGS/way-out-migrate.log" 2>&1; n=$?
    check way-out-migrate "$n" "./stack migrate --now: exit $n"
    ( STACK="$NSTACK"; PROJECT="$NEWP"; HOST="$NEWHOST"; st update --force --yes > "$LOGS/way-out-update.log" 2>&1 ); n=$?
    check way-out-update-force "$n" "./stack update --force --yes in the new folder: exit $n"
    TO="$STUCK_ON"   # (the checks after: the move done by STUCK_ON's code)
  fi
elif [ -n "$SETUP_STOPPED" ]; then
  # --setup-stopped: the update to SETUP_STOPPED killed as its setup's smoke test starts (its first check's line), as an
  # owner's stopped there (its checks timed out on a loaded Mac): the record stays "running"; then the way out
  docker image inspect --format '{{.Id}}' "$PROJECT/portal:local" > "$OUT/portal-id-before" 2>/dev/null || : > "$OUT/portal-id-before"
  REC="$STACK/.state/update/last.env"
  say "stopped: ./stack update --to $SETUP_STOPPED in a terminal, killed as its smoke test starts"
  st update --to "$SETUP_STOPPED" --yes > "$LOGS/update-stopped.log" 2>&1 &
  RUN1=$!
  for _ in $(seq 1 2400); do   # (from --from to the smoke test: images, setup; at most 40 minutes)
    grep -qE '^  (ok|FAIL) +litellm alive' "$LOGS/update-stopped.log" 2>/dev/null && break
    kill -0 "$RUN1" 2>/dev/null || break
    sleep 1
  done
  grep -qE '^  (ok|FAIL) +litellm alive' "$LOGS/update-stopped.log" 2>/dev/null; caught=$?
  pkill -KILL -f "$STACK/stack" 2>/dev/null
  kill -KILL "$RUN1" 2>/dev/null; wait "$RUN1" 2>/dev/null
  redact "$LOGS/update-stopped.log"; cp "$REC" "$LOGS/record-after-stop" 2>/dev/null
  check stopped-at-smoke-test "$caught" "./stack update --to $SETUP_STOPPED killed at: $(grep -E '^  (ok|FAIL) +litellm alive|==> .* ready' "$LOGS/update-stopped.log" | tail -n 2 | tr '\n' ' ' | cut -c1-200)"
  check stopped-record-running "$(grep -qx 'result=running' "$REC" 2>/dev/null && grep -qx "from_version=$FROM" "$REC" 2>/dev/null && echo 0 || echo 1)" "the record: $(grep -E '^(result|from_version)=' "$REC" 2>/dev/null | tr '\n' ' ')"
  check stopped-code-at-tag "$([ "$(git -C "$STACK" describe --tags --always 2>/dev/null)" = "$SETUP_STOPPED" ] && echo 0 || echo 1)" "the code at $(git -C "$STACK" describe --tags --always 2>/dev/null)"
  BK1="$(sed -n 's/^backup=//p' "$REC" 2>/dev/null)"
  if [ "$RESUME" = plain ]; then
    say "the way out as Home's Update now: ./stack update --yes finishes it with $SETUP_STOPPED's code"
    T0="$(now)"; st update --yes > "$LOGS/update-way-out.log" 2>&1; n=$?; T1="$(now)"
    TO="$SETUP_STOPPED"   # (the checks after: the update finished by SETUP_STOPPED's code)
  else
    say "the way out: ./stack update --to $TO"
    T0="$(now)"; st update --to "$TO" --yes > "$LOGS/update-way-out.log" 2>&1; n=$?; T1="$(now)"
  fi
  redact "$LOGS/update-way-out.log"
  check way-out-update "$n" "./stack update$([ "$RESUME" = plain ] || printf ' --to %s' "$TO"): exit $n after $((T1 - T0))s"
  grep -E '^==> .* ready \(' "$LOGS/update-way-out.log" | sed 's/^==> //' | while IFS= read -r l; do say "way-out step: $l"; done
  check way-out-said-finishing "$(grep -q 'did not finish — finishing it' "$LOGS/update-way-out.log" && echo 0 || echo 1)" "it said it finishes the unfinished update (no new backup)"
  check way-out-done "$(grep -qx 'result=done' "$REC" 2>/dev/null && echo 0 || echo 1)" "the record: $(grep -E '^(result|to_version)=' "$REC" 2>/dev/null | tr '\n' ' ')"
  check way-out-first-backup "$([ -n "$BK1" ] && grep -qx "backup=$BK1" "$REC" 2>/dev/null && grep -qx "from_version=$FROM" "$REC" 2>/dev/null && echo 0 || echo 1)" "./stack rollback still goes back to $FROM with ${BK1:-no backup}"
  check way-out-time-bound "$([ $((T1 - T0)) -le "$UPGRADE_COLD_MAX_S" ] && echo 0 || echo 1)" "the way out took $((T1 - T0))s (bound ${UPGRADE_COLD_MAX_S}s)"
else
# --- 3. Update now: a request for the throwaway's own update helper ---
docker image inspect --format '{{.Id}}' "$PROJECT/portal:local" > "$OUT/portal-id-before" 2>/dev/null || : > "$OUT/portal-id-before"
# (the update's setup keeps each step's inputs, values as checksums, as the setups before did: it and the fast apply below say
# what made a step run)
[ "$FAST_CHECK" != 1 ] || { mkdir -p "$STACK/.state/update" && : > "$STACK/.state/update/trace-on"; }
# (--profile-update: the update's setup profiles its shell too — it needs the trace, and uses the switch up)
[ "${PROFILE_UPDATE:-0}" != 1 ] || [ "$FAST_CHECK" != 1 ] || : > "$STACK/.state/update/profile-on"
PREPARED=0
if [ "$MIGRATE" = 0 ] && [ "$PREPARE_CHECK" = 1 ] && [ -f "$STACK/lib/prepare.sh" ]; then
  # the release updated FROM prepares ahead (JON-972 phase B): the portal's check names TO, and the helper, started first,
  # prepares it before any click; the request comes after that
  say "prepare ahead: $TO named in latest.txt; the helper prepares it before the request (waits up to ${UPGRADE_PREPARE_WAIT_S}s)"
  printf 'latest=%s\nchecked_at=%s\n' "$TO" "$(date +%s)" > "$STACK/.state/update-check/latest.txt"; chmod 644 "$STACK/.state/update-check/latest.txt"
  e2e_helper_start 2> "$LOGS/helper-start.log" || { check helper-started 1 "$(tail -n 2 "$LOGS/helper-start.log" | tr '\n' ' ')"; exit 1; }
  PREP_T0="$(now)"; PST=''
  for _ in $(seq 1 "$UPGRADE_PREPARE_WAIT_S"); do
    PST="$(sed -n 's/^state=//p' "$STACK/.state/update/prepare/state" 2>/dev/null)"
    case "$PST" in ready | failed) break ;; esac
    sleep 1
  done
  cp "$STACK/.state/helper/prepare.log" "$LOGS/prepare.log" 2>/dev/null; redact "$LOGS/prepare.log"
  # (before v0.67.1 the release updated FROM took the first image `config --images` lists for each service, which can be a
  # dependency's: its prepare fails, and the update does every step itself, as without a prepare. A known issue of FROM,
  # fixed in v0.67.1: XFAIL when FROM has that code and the prepare failed for that reason)
  if [ "$PST" != ready ] && grep -qF '_prep_image() { dc config --images "$1" 2>/dev/null | head -n 1; }' "$STACK/lib/prepare.sh" &&
    grep -q '^reason=the build of .* left no image' "$STACK/.state/update/prepare/state" 2>/dev/null; then
    record upgrade prepared-ahead XFAIL "$(( $(now) - START_TS ))" "known issue of $FROM (fixed in v0.67.1: its prepare takes a dependency's image): prepared $TO in $(( $(now) - PREP_T0 ))s: state ${PST:-none} $(sed -n 's/^reason=//p' "$STACK/.state/update/prepare/state" 2>/dev/null)"
  else
    check prepared-ahead "$([ "$PST" = ready ] && echo 0 || echo 1)" "prepared $TO in $(( $(now) - PREP_T0 ))s: state ${PST:-none} $(sed -n 's/^reason=//p' "$STACK/.state/update/prepare/state" 2>/dev/null)"
  fi
  grep -E '^==> .* ready \(' "$LOGS/prepare.log" | sed 's/^==> //' | while IFS= read -r l; do say "prepare step: $l"; done
  check prepare-left-stack-alone "$([ -n "$(cat "$OUT/portal-id-before")" ] && [ "$(docker image inspect --format '{{.Id}}' "$PROJECT/portal:local" 2>/dev/null)" = "$(cat "$OUT/portal-id-before")" ] && [ "$(git -C "$STACK" describe --tags --always 2>/dev/null)" = "$FROM" ] && echo 0 || echo 1)" "the portal image and the code are still $FROM's; ${PROJECT}-prep names: $(docker image ls --format '{{.Repository}}' "${PROJECT}-prep/*" 2>/dev/null | tr '\n' ' ')"
  check prepare-built-under-its-own-name "$(docker image inspect "${PROJECT}-prep/portal:local" >/dev/null 2>&1 && echo 0 || echo 1)" "${PROJECT}-prep/portal:local exists"
  [ "$PST" != ready ] || PREPARED=1
elif [ "$MIGRATE" = 0 ] && [ "$PREPARE_CHECK" = 1 ]; then
  say "prepare ahead: skipped — $FROM has no lib/prepare.sh, so its helper cannot prepare (the cold bound is all there is)"
fi
# (Docker's own events for the stack while it updates — each container made, started, healthy, ended — watched as they
# happen: Docker replays only its last 256 events to a later --since. events-update.tsv, and a line a service: where the
# steps that start containers spend their time)
EV_T0="$(python3 -c 'import time; print(time.time_ns() // 1000000)')"
docker events --filter "label=com.docker.compose.project=$PROJECT" --filter type=container \
  --filter event=create --filter event=start --filter event=die --filter event=destroy --filter event=health_status \
  --format '{{.TimeNano}}|{{index .Actor.Attributes "com.docker.compose.service"}}|{{.Action}}' > "$LOGS/update-events.log" 2>&1 &
EV_PID=$!
# (the model check's fingerprint before the update: what its answers depend on — lib/commands.sh probe_fingerprint; compared, never printed)
PROBE_FP_BEFORE="$(sed -n 's/^fingerprint=//p' "$STACK/.state/models/probe.mark" 2>/dev/null)"
UPD_T0="$(now)"
nonce="$(openssl rand -hex 16)"
mkdir -p "$STACK/.state/requests"
printf '{"action":"update","requested_at":%s,"nonce":"%s"}\n' "$(date +%s)" "$nonce" > "$STACK/.state/requests/req-$nonce.json"
say "Update now ($FROM -> $TO) through the update helper (log: $LOGS/helper.log)"
if [ "$PREPARED" = 0 ]; then
  e2e_helper_start 2> "$LOGS/helper-start.log" || { check helper-started 1 "$(tail -n 2 "$LOGS/helper-start.log" | tr '\n' ' ')"; exit 1; }
fi
for _ in $(seq 1 1800); do   # an update takes minutes (images are rebuilt); at most 30
  s="$(cat "$STACK/.state/status/helper-status.json" 2>/dev/null)"
  case "$s" in *'"action": "update"'*'"finished_at": '[0-9]*) break ;; esac
  sleep 1
done
e2e_helper_stop
UPD_T1="$(now)"
sleep 1; kill "$EV_PID" 2>/dev/null; wait "$EV_PID" 2>/dev/null || true
# (ms since the request, the service, what happened; then a service a line: each of its events, in seconds)
awk -F '|' -v t0="$EV_T0" 'NF >= 3 && $1 ~ /^[0-9]+$/ { printf "%d\t%s\t%s\n", int($1 / 1000000) - t0, $2, $3 }' "$LOGS/update-events.log" > "$OUT/events-update.tsv"
awk -F '\t' '{ a = $3; sub(/^health_status: /, "", a); if (!($2 in line)) { order[++n] = $2; line[$2] = "" }
    line[$2] = line[$2] sprintf(" %s %.1f", a, $1 / 1000) }
  END { for (i = 1; i <= n; i++) print order[i] ":" line[order[i]] }' "$OUT/events-update.tsv" |
  while IFS= read -r l; do say "update containers (s since the request): $l"; done
cp "$STACK/.state/status/helper-status.json" "$LOGS/helper-status.json" 2>/dev/null || true
s="$(cat "$LOGS/helper-status.json" 2>/dev/null)"
case "$s" in *'"phase": "done"'*) check update-now 0 "the helper's update finished: $(printf '%s' "$s" | sed -n 's/.*"message": "\([^"]*\)".*/\1/p')" ;;
  *) check update-now 1 "the helper's update did not finish well: $s" ;; esac
# (the buckets' one-shot, rustfs-init, runs once in an update: the data phase's. Setup's front names what it depends on
# rather than having compose start it again, 2-3 s, JON-972; an update that starts no service at all starts it none.)
n="$(awk -F '\t' '$2 == "rustfs-init" && $3 == "start"' "$OUT/events-update.tsv" | wc -l | tr -d ' ')"
if [ "$n" -le 1 ]; then check update-buckets-once 0 "rustfs-init started $n time(s) in the update"
else check update-buckets-once 1 "rustfs-init started $n times in the update (once is the data phase's: the front started it again)"; fi
# (where the update's setup spent its time: its profile, as the fast apply's below — the steps, their digests, the time between)
if [ -f "$STACK/.state/update/trace/calls.tsv" ]; then
  cp "$STACK/.state/update/trace/calls.tsv" "$OUT/calls-update.tsv"
  if [ -s "$STACK/.state/update/trace/profile.tsv" ]; then
    cp "$STACK/.state/update/trace/profile.tsv" "$OUT/profile-update.tsv"
    awk -F '\t' '$3 == 0 { s += $1; n++ } END { printf "%d ms in %d lines of its own shell\n", s, n }' "$OUT/profile-update.tsv" | while IFS= read -r l; do say "profiled update: $l"; done
    head -n 25 "$OUT/profile-update.tsv" | while IFS= read -r l; do say "profiled update (ms, count, depth, function@file:line): $l"; done
  fi
  profile_summaries "$OUT/calls-update.tsv" "$OUT/calls-update"
  # (./stack update's own steps — the backup, the clean-up — in its own process: each step's time and its slowest calls;
  # before the re-exec only when FROM has the trace there too)
  for f in "$STACK"/.state/update/job-trace/calls-*.tsv; do
    [ -s "$f" ] || continue
    n="${f##*/calls-}"; n="${n%.tsv}"; cp "$f" "$OUT/calls-job-$n.tsv"
    python3 - "$f" <<'PY' | while IFS= read -r l; do say "update's own step ($n; ms, slowest calls: ms what caller): $l"; done
import sys
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1])]
rows = [r for r in rows if len(r) == 4 and r[0].isdigit() and r[3].isdigit()]
calls = [(int(r[0]), r[1], r[2].split("<")[0], int(r[3])) for r in rows if r[1] not in ("step", "digest")]
begins = {}
for r in rows:
    if r[1] != "step":
        continue
    w, _, label = r[2].partition(" ")
    if w == "begin":
        begins[label] = int(r[3])
    elif label in begins:
        b = begins.pop(label); t = int(r[3])
        top = sorted((c for c in calls if b <= c[3] <= t), reverse=True)[:4]
        print("%d %s: %s" % (t - b, label[:40], "; ".join("%d %s %s" % c[:3] for c in top)))
PY
  done
  say "update: between steps $(awk -F '\t' '$3 == "all" { printf "%d ms, of it %d ms in digests", $1, $2 }' "$OUT/calls-update-gaps.tsv"); digests in all $(awk -F '\t' '$4 == "all" { printf "%d ms (%d)", $1, $2 }' "$OUT/calls-update-digests.tsv")"
  grep -v '	all	' "$OUT/calls-update-gaps.tsv" | head -n 6 | while IFS= read -r l; do say "update gap (ms, digests ms, before, after): $l"; done
  head -n 8 "$OUT/calls-update-digests.tsv" | while IFS= read -r l; do say "update digests (ms, count, slowest, step<role): $l"; done
fi
# Home's progress card: every step the update's log says is done ("==> LABEL ready (T)", as lib/helper.sh _job_steps
# reads them) is in the helper's status — what Home lists — in that order and each with its time, and none is left
# running. A helper of this version or later (its log's lines carry their time, "20:02:40 ==> …") lists the whole job,
# from the backup to what's new; an older one — the helper of the version updated FROM runs the update — the steps
# after the log's last "update: N/4" line. The steps' table goes to $OUT/steps.tsv (label, time).
cp "$STACK/.state/helper/last-update.log" "$LOGS/update-job.log" 2>/dev/null; redact "$LOGS/update-job.log"
python3 - "$LOGS/update-job.log" "$LOGS/helper-status.json" "$OUT/steps.tsv" > "$OUT/steps.check" 2>&1 <<'PY'
import json, re, sys
STAMP = re.compile(r"^[0-2][0-9]:[0-5][0-9]:[0-5][0-9] ")
raw = [l.rstrip("\n") for l in open(sys.argv[1], encoding="utf-8", errors="replace")]
stamped = bool(raw) and all(STAMP.match(l) for l in raw if l.strip())
lines = [STAMP.sub("", l) for l in raw]
if stamped:
    start, cap = -1, 80
else:
    start, cap = max([i for i, l in enumerate(lines) if re.match(r"^==> (update: [1-4]/4|rollback: [1-3]/3)", l)], default=-1), 40
# (the helper writes each label through _json_str, lib/helper.sh: no " or \\ or control characters, at most 300 bytes)
def js(t):
    return re.sub(r'["\\\x00-\x1f]', "", t).encode()[:300].decode("utf-8", "ignore")
want = [(js(m.group(1)), js(m.group(2))) for m in (re.match(r"^==> (.*) ready \((.*)\)$", l) for l in lines[start + 1:]) if m][:cap]
st = json.load(open(sys.argv[2]))
got = [(s["label"], s["took"]) for s in st.get("steps") or []]
assert want, "the update's log names no step"
assert got == want, f"Home lists {got}, the log says {want}"
assert not st.get("step"), f"a step left running: {st.get('step')}"
untimed = [l for l, t in got if not re.fullmatch(r"[0-9]{1,4}m[0-9]{2}s|[0-9]{1,4}s|skipped", t or "")]
assert not untimed, f"steps without their time: {untimed}"
if stamped:
    assert any(l == "Backup" for l, _ in got) and any(l.startswith("Smoke test") for l, _ in got), "the whole job's steps (the backup, the smoke test)"
with open(sys.argv[3], "w") as f:
    for l, t in got:
        f.write(f"{l}\t{t}\n")
print(f"{len(got)} steps on Home's card ({'the whole job, a stamped log' if stamped else 'after the last update: N/4 line, an older helper'}), each with its time: " + ", ".join(f"{l} {t}" for l, t in got))
PY
check home-card-steps "$?" "$(tail -n 1 "$OUT/steps.check")"
# JON-978: the update recorded its steps as the next update's plan (label, seconds or skipped, in order), and Home's card, given the
# job's final status, is at 100 % at "Updated to" — the portal's own arithmetic (static/updatecheck.js progress) run by node when the
# host has it, the status' fields checked by hand when not. A helper of an older version writes no plan: the card then counts the steps.
# (the backup and the code are the release updated FROM's own steps, before it runs the new code: they are in the recorded plan
# only when that release has a plan of its own, lib/plan.sh)
FROM_PLANS=0; git -C "$STACK" cat-file -e "$FROM:lib/plan.sh" 2>/dev/null && FROM_PLANS=1
python3 - "$STACK/.state/update/last-steps.tsv" "$LOGS/helper-status.json" "$FROM_PLANS" > "$OUT/progress.check" 2>&1 <<'PY'
import json, re, sys
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1], encoding="utf-8") if l.strip()]
assert rows, "the update recorded no steps (.state/update/last-steps.tsv)"
bad = [r for r in rows if len(r) != 2 or not re.fullmatch(r"[0-9]+|skipped", r[1]) or " (" in r[0]]
assert not bad, f"unusable lines in the recorded plan: {bad[:3]}"
if sys.argv[3] == "1":   # (from a release without a plan, the record starts at the new code's first step)
    assert rows[0][0] == "Backup", f"the plan starts with {rows[0][0]!r}"
st = json.load(open(sys.argv[2]))
assert st.get("phase") == "done" and str(st.get("message", "")).startswith("Updated to"), f"not at 'Updated to': {st.get('phase')} {st.get('message')!r}"
assert not st.get("step"), f"a step left running: {st.get('step')}"
plan = st.get("plan")
assert plan is None or (isinstance(plan, list) and all(isinstance(p.get("label"), str) and isinstance(p.get("secs"), int) for p in plan)), f"plan: {plan!r}"
print(f"{len(rows)} steps recorded as the next plan, from {rows[0][0]!r}; the status is done at {st['message']!r}, " + ("its plan has %d steps" % len(plan) if plan else "no plan (an older helper)"))
PY
check progress-plan-recorded "$?" "$(tail -n 1 "$OUT/progress.check")"
if command -v node >/dev/null 2>&1 && [ -f "$STACK/portal/portal/static/updatecheck.js" ]; then
  node -e 'const fs = require("fs"), vm = require("vm"); const c = vm.createContext({ console });
    vm.runInContext(fs.readFileSync(process.argv[1], "utf8"), c);
    const p = c.bnUpdateCheck._pure.progress(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
    if (!p || p.pct !== 100 || p.valuenow !== p.valuemax || !/^Done/.test(p.valuetext)) { console.log("the card is not at 100 %: " + JSON.stringify(p)); process.exit(1); }
    console.log("the card is at 100 %: " + p.valuetext + " (aria-valuenow " + p.valuenow + " of " + p.valuemax + ")")' \
    "$STACK/portal/portal/static/updatecheck.js" "$LOGS/helper-status.json" > "$OUT/progress-card.check" 2>&1
  check home-card-100-percent "$?" "$(tail -n 1 "$OUT/progress-card.check")"
else
  say "no node here: the card's 100 % is checked in the portal's unit tests (portal/tests/js/updateprogress.test.mjs)"
fi
# each step's time, one line each (and the whole job's wall-clock time, bounded)
while IFS="$(printf '\t')" read -r l t; do say "step  ${t:-?}  $l"; done < "$OUT/steps.tsv"
UPD_S=$((UPD_T1 - UPD_T0))
check update-time-bound "$([ "$UPD_S" -le "$UPGRADE_COLD_MAX_S" ] && echo 0 || echo 1)" "Update now took ${UPD_S}s from the request to the helper's end (bound ${UPGRADE_COLD_MAX_S}s; the first update to this code runs every step)"
# The model check again (JON-1239): an update checks the models again only when what their answers depend on changed — the
# fingerprint (LiteLLM's pin, the probe's code, the catalog, the AWS key's lines) — as a new LiteLLM does; never with the same one.
# Its two steps (LiteLLM started on the full catalog, the check) are bounded on their own (UPGRADE_RECHECK_MAX_S) and left out
# of the prepared bound below; LiteLLM's start on the models found stays in it (any new LiteLLM image is started once).
UPGRADE_RECHECK_MAX_S="${UPGRADE_RECHECK_MAX_S:-120}"
step_secs() { case "$1" in *m*s) echo $(( 10#${1%%m*} * 60 + 10#$(printf '%s' "${1#*m}" | tr -d s) )) ;; *s) echo $(( 10#${1%s} )) ;; *) echo 0 ;; esac; }
RECHECK_S=0; RECHECK_RAN=0
while IFS="$(printf '\t')" read -r l t; do
  case "$l" in 'LiteLLM (full catalog, for probing)' | 'Model check')
    case "$t" in [0-9]*s) RECHECK_RAN=1; RECHECK_S=$((RECHECK_S + $(step_secs "$t"))) ;; esac ;;
  esac
done < "$OUT/steps.tsv"
PROBE_FP_AFTER="$(sed -n 's/^fingerprint=//p' "$STACK/.state/models/probe.mark" 2>/dev/null)"
# (checked when it ran: a kept check may rewrite a mark of an older formula with today's fingerprint, and a release from before
# the mark has none — then it is due)
if [ "$RECHECK_RAN" = 1 ]; then
  check model-check-only-when-due "$({ [ -z "$PROBE_FP_BEFORE" ] || [ "$PROBE_FP_BEFORE" != "$PROBE_FP_AFTER" ]; } && echo 0 || echo 1)" "the update checked the models again (${RECHECK_S}s), and what their answers depend on had changed (the fingerprint moved)"
  check model-check-time-bound "$([ "$RECHECK_S" -le "$UPGRADE_RECHECK_MAX_S" ] && echo 0 || echo 1)" "the model check again took ${RECHECK_S}s (bound ${UPGRADE_RECHECK_MAX_S}s)"
fi
if [ "$PREPARED" = 1 ]; then
  # an Update now on a release prepared ahead: the tighter bound (the model check again, when due, timed apart above), the job
  # says so, and what was prepared is cleaned up
  check prepared-update-time-bound "$([ $((UPD_S - RECHECK_S)) -le "$UPGRADE_PREPARED_MAX_S" ] && echo 0 || echo 1)" "Update now on a prepared release took ${UPD_S}s$([ "$RECHECK_RAN" = 1 ] && echo ", $((UPD_S - RECHECK_S))s without the model check again")"" (bound ${UPGRADE_PREPARED_MAX_S}s)"
  check prepared-apply-said "$(grep -q 'update: prepared ahead' "$LOGS/update-job.log" && echo 0 || echo 1)" "the job's log says the release was prepared ahead"
  check prepared-no-prepare-steps "$(grep -q '==> Prepare: ' "$LOGS/update-job.log" && echo 1 || echo 0)" "no Prepare step in the job: it was done before the click"
  check prepared-cleaned-up "$([ ! -f "$STACK/.state/update/prepare/state" ] && ! docker image inspect "${PROJECT}-prep/portal:local" >/dev/null 2>&1 && echo 0 || echo 1)" "the record and the ${PROJECT}-prep names are gone after the update"
fi

fi

# --- 4. after ---
if [ "$MIGRATE" != 0 ]; then   # from here on it is the new project, in the new folder, on the new host (the old folder is a link)
  OLD_STACK="$STACK"; OLD_PROJECT="$PROJECT"; OLD_HOST="$HOST"
  STACK="$(dirname "$OLD_STACK")/devos-ade"; PROJECT="$NEWP"; HOST="$NEWHOST"
fi
snapshot "$OUT/after"
check version "$(grep -qx "$TO" "$OUT/after/version" && echo 0 || echo 1)" "installed $(cat "$OUT/after/version"), want $TO"
# (each step the update ran, and what in its inputs changed since the setup before — key names and checksums only, from the
# trace: trace.prev/ is the setup before's, trace/ the update's. Said, never checked: a release may change what a step reads.)
if [ "$MIGRATE" = 0 ] && [ "$FAST_CHECK" = 1 ] && [ -d "$STACK/.state/update/trace.prev" ]; then
  for f in "$STACK/.state/update/trace"/*.same; do
    [ -f "$f" ] || continue
    name="${f##*/}"; name="${name%.same}"
    p="$STACK/.state/update/trace.prev/$name.note"; [ -f "$p" ] || p="$STACK/.state/update/trace.prev/$name.same"
    [ -f "$p" ] || { say "update step $name: no trace from the setup before"; continue; }
    if ! diff "$p" "$f" > "$OUT/update-why-$name.diff" 2>&1; then
      redact "$OUT/update-why-$name.diff"
      say "update ran $name: what changed: $(grep '^[<>]' "$OUT/update-why-$name.diff" | head -n 8 | tr '\n' ' ' | cut -c1-600)"
    else rm -f "$OUT/update-why-$name.diff"; fi
  done
  # JON-1884: the model hidden through ./stack config apply before the update ran no step again (the release updated from
  # notes what config apply applied: before it, every step that reads .env ran again)
  if [ "$HIDE_HOW" = settings ] && [ "$FROM_NOTES_APPLIED" = 1 ] && [ "$SAVED_READ" = 0 ]; then
    check setting-saved-ran-no-step 1 "the .env keys around the Settings save could not be read: nothing to compare the update with"
  elif [ "$HIDE_HOW" = settings ] && [ "$FROM_NOTES_APPLIED" = 1 ]; then
    keys="$(printf '%s\n' MODELS_HIDDEN $SAVED_KEYS | LC_ALL=C sort -u | tr '\n' ' ' | sed 's/^ //; s/ $//')"
    if [ "$FROM_KEEPS_EMPTY_STT" = 0 ] && case " $keys " in *" STT_API_KEY "*) true ;; *) false ;; esac; then
      keys="$(printf '%s\n' $keys | grep -vx STT_API_KEY | tr '\n' ' ' | sed 's/ $//')"
      say "setting-saved-ran-no-step: STT_API_KEY not counted — $FROM's config apply also removed the empty STT_API_KEY= line (JON-1907 is in a later release)"
    fi
    ran="$(for k in $keys; do grep -l "^[<>] $k=" "$OUT"/update-why-*.diff 2>/dev/null; done | sed 's|.*/update-why-||; s|\.diff$||' | LC_ALL=C sort -u | tr '\n' ' ' | sed 's/ $//')"
    check setting-saved-ran-no-step "$([ -z "$ran" ] && echo 0 || echo 1)" "steps the update ran again for the setting saved in Settings (.env keys $keys): ${ran:-none}"
  elif [ "$HIDE_HOW" = settings ]; then
    say "setting-saved-ran-no-step: not checked — $FROM's config apply notes nothing for the next update (JON-1884 is in a later release)"
  fi
fi
if [ "$MIGRATE" = 0 ]; then
  check same-folder "$([ "$(real_dir "$STACK")" = "$(cd "$WORK" && pwd -P)" ] && [ -f "$STACK/.env" ] && echo 0 || echo 1)" "still in $STACK"
else
  check folder-moved "$([ -f "$STACK/.env" ] && [ -L "$OLD_STACK" ] && [ "$(real_dir "$OLD_STACK")" = "$(real_dir "$STACK")" ] && echo 0 || echo 1)" "$OLD_STACK is a link to $STACK"
fi
# (the services: none lost; one the new release adds — v0.31.0's built-in SearXNG — is said)
lost="$(comm -23 "$OUT/before/services" "$OUT/after/services" | tr '\n' ' ')"; new="$(comm -13 "$OUT/before/services" "$OUT/after/services" | tr '\n' ' ')"
check same-services "$([ -z "$lost" ] && echo 0 || echo 1)" "lost: ${lost:-none}; added by the new release: ${new:-none}"
if [ "$MIGRATE" = 0 ]; then
# (every old volume kept, at the same mount point; one the new release adds — v0.39.0's gitdata — is allowed and said, JON-858)
for f in volumes mounts; do
  lost="$(comm -23 <(LC_ALL=C sort "$OUT/before/$f") <(LC_ALL=C sort "$OUT/after/$f") | tr '\n' ' ' | cut -c1-300)"
  added="$(comm -13 <(LC_ALL=C sort "$OUT/before/$f") <(LC_ALL=C sort "$OUT/after/$f") | tr '\n' ' ' | cut -c1-300)"
  check "same-$f" "$([ -z "$lost" ] && echo 0 || echo 1)" "lost or moved: ${lost:-none}; added by the new release: ${added:-none}"
done
check same-addresses "$(cmp -s "$OUT/before/addresses" "$OUT/after/addresses" && echo 0 || echo 1)" "$(diff "$OUT/before/addresses" "$OUT/after/addresses" | head -5 | tr '\n' ' ')"
else
  # the volumes carry the new project's name (the sockets' and the owner marker's too); the mount points follow; the ports stay
  norm() { sed "s/^${OLD_PROJECT}_/${PROJECT}_/; s#/${OLD_PROJECT}_#/${PROJECT}_#g; s/bedrock-now-owner/devos-ade-owner/" "$1" | LC_ALL=C sort; }
  lostv="$(comm -23 <(norm "$OUT/before/volumes" | grep -v -- '-owner$') <(norm "$OUT/after/volumes" | grep -v -- '-owner$') | tr '\n' ' ')"
  check volumes-copied "$([ -z "$lostv" ] && echo 0 || echo 1)" "a volume of the old name without its new one: ${lostv:-none}"
  grep -E '^(PORTAL_PORT|LITELLM_PORT|SHARED_MCP_PORT|TERMINAL_WORKSPACE)=' "$OUT/before/addresses" > "$OUT/ports-before"
  grep -E '^(PORTAL_PORT|LITELLM_PORT|SHARED_MCP_PORT|TERMINAL_WORKSPACE)=' "$OUT/after/addresses" > "$OUT/ports-after"
  check ports-unchanged "$(cmp -s "$OUT/ports-before" "$OUT/ports-after" && echo 0 || echo 1)" "$(diff "$OUT/ports-before" "$OUT/ports-after" | head -3 | tr '\n' ' ')"
fi
# JON-1378: the update wrote the Code page's origin by the portal's rule (no ":80" at port 80, the port otherwise), and the
# running Caddy, whose frame rules read it, has it: the origin of the portal with code. before its host (the default CODE_HOST)
po="$(get_env PORTAL_ORIGIN)"; want="${po/:\/\//://code.}"; wsuf=''
case "$po" in *://*:[0-9]*) wsuf=":${po##*:}" ;; esac
got="$(get_env CODE_ORIGIN)|$(get_env PORT_SUFFIX)"
cad="$(cd "$STACK" && timeout 30 docker compose -p "$PROJECT" exec -T caddy sh -c 'printf "%s|%s|%s" "$CODE_MODE" "$CODE_ORIGIN" "$PORT_SUFFIX"' </dev/null 2>/dev/null || true)"
if [ "${cad%%|*}" = on ]; then
  cad="${cad#on|}"
  check code-origin-written "$([ -n "$po" ] && [ -z "$(get_env CODE_HOST)" ] && [ "$got" = "$want|$wsuf" ] && [ "$cad" = "$got" ] && echo 0 || echo 1)" "CODE_ORIGIN|PORT_SUFFIX in .env: $got, in Caddy: ${cad:-unreadable} (want $want|$wsuf)"
else say "code-origin-written: not checked, the Code page is not on in Caddy (${cad%%|*})"; fi
for k in $KEYS; do
  f="keys-${k//:/-}"; n="$(wc -l < "$OUT/before/$f" | tr -d ' ')"
  gone="$(comm -23 "$OUT/before/$f" "$OUT/after/$f" | wc -l | tr -d ' ')"
  check "rows-$f" "$([ "$n" -gt 0 ] && [ "$gone" = 0 ] && echo 0 || echo 1)" "$n row(s) before, $gone gone"
done
# JON-848: the stored ids moved to the devos-ade names by the update (docs/internal-names.md)
users="$(psql_sql litellm "SELECT count(*) FILTER (WHERE user_id = 'devos-ade-admin') || '/' || count(*) FILTER (WHERE user_id = 'bedrock-now-admin') FROM \"LiteLLM_UserTable\"")"
check admin-renamed "$([ "$users" = 1/0 ] && echo 0 || echo 1)" "LiteLLM_UserTable rows devos-ade-admin/bedrock-now-admin: ${users:-unreadable}"
# the admin's login (as lib/owui.sh _litellm_login: POST /v2/login with the admin's email and LITELLM_UI_PASSWORD; both read from .env, never printed), then its session key dropped as litellm_drop_session_key does
( umask 077; E2E_U="$(get_env OPENWEBUI_ADMIN_EMAIL)" E2E_P="$(get_env LITELLM_UI_PASSWORD)" python3 -c 'import json, os; print(json.dumps({"username": os.environ["E2E_U"], "password": os.environ["E2E_P"]}))' > "$OUT/admin-login.body" )
code="$(curl -sS -m 30 -o "$OUT/admin-login.json" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary "@$OUT/admin-login.body" "http://127.0.0.1:$L/v2/login" 2>/dev/null || true)"
rm -f "$OUT/admin-login.body"
check admin-login "$([ "$code" = 200 ] && echo 0 || echo 1)" "LiteLLM's admin login after the update: HTTP ${code:-none}"
sk="$(python3 -c 'import base64, json, sys
t = json.load(open(sys.argv[1]))["token"]; p = t.split(".")[1]; p += "=" * (-len(p) % 4)
k = json.loads(base64.urlsafe_b64decode(p)).get("key", ""); print(k if k.startswith("sk-") and all(c.isalnum() or c in "-_" for c in k) else "")' "$OUT/admin-login.json" 2>/dev/null || true)"
if [ -n "$sk" ] && [ "$sk" != "$(get_env LITELLM_MASTER_KEY)" ] && [ "$sk" != "$(get_env LITELLM_KEY_CLAUDE_CODE)" ] && [ "$sk" != "$(get_env LITELLM_KEY_OPENWEBUI)" ] && [ "$sk" != "$(get_env LITELLM_KEY_SETUP)" ]; then
  ( umask 077; printf 'Authorization: Bearer %s\n' "$(get_env LITELLM_MASTER_KEY)" > "$OUT/admin-hdr" )
  curl -sS -m 30 -o /dev/null -H "@$OUT/admin-hdr" -H 'Content-Type: application/json' -d "{\"keys\":[\"$sk\"]}" "http://127.0.0.1:$L/key/delete" > /dev/null 2>&1 || true
  rm -f "$OUT/admin-hdr"
fi
rm -f "$OUT/admin-login.json"; unset sk
left="$(psql_sql litellm "SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I where %I = %L', c.table_name, c.column_name, 'bedrock-now-admin'), false, true, '')))[1]::text::int), 0) FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name IN ('user_id', 'created_by', 'updated_by') AND c.data_type IN ('text', 'character varying') AND c.table_name NOT IN ('LiteLLM_SpendLogs', 'LiteLLM_AuditLog', 'LiteLLM_EndUserTable')")"
check admin-ids-moved "$([ "$left" = 0 ] && echo 0 || echo 1)" "rows of text columns user_id/created_by/updated_by still equal to the old admin id (spend logs, audit log and end users left out): ${left:-unreadable}"
if [ "$HIDE_HOW" = settings ]; then
  got="$(psql_sql openwebui "SELECT (meta::text LIKE '%\"hidden\": true%' OR meta::text LIKE '%\"hidden\":true%')::text || '/' || (meta::text LIKE '%devos_ade_hidden%')::text || '/' || (meta::text LIKE '%bedrock_now_hidden%')::text FROM model WHERE id = '$OLD_HIDE_ID'")"
  check hidden-kept "$([ "$got" = true/true/false ] && echo 0 || echo 1)" "model $OLD_HIDE_ID, hidden/devos_ade_hidden/bedrock_now_hidden: ${got:-gone}"
elif [ -n "$OLD_HIDE_ID" ]; then
  got="$(psql_sql openwebui "SELECT is_active::text || '/' || (meta::text LIKE '%devos_ade_hidden%')::text || '/' || (meta::text LIKE '%bedrock_now_hidden%')::text FROM model WHERE id = '$OLD_HIDE_ID'")"
  check hidden-kept "$([ "$got" = false/true/false ] && echo 0 || echo 1)" "model $OLD_HIDE_ID, is_active/devos_ade_hidden/bedrock_now_hidden: ${got:-gone}"
else
  check hidden-kept 0 "skipped: no model row was marked before the update"
fi
oldm="$(psql_sql openwebui "SELECT count(*) FROM model WHERE meta::text LIKE '%bedrock_now%'")"
banners="$(owui "print(json.dumps(api('GET', '/api/v1/configs/banners', None, TOKEN)))" 2>/dev/null)"
case "$banners" in '') banner_old=unreadable ;; *bedrock-now-budget*) banner_old=yes ;; *) banner_old=no ;; esac
check owui-old-marks-gone "$([ "$oldm" = 0 ] && [ "$banner_old" = no ] && echo 0 || echo 1)" "models with a bedrock_now mark: ${oldm:-unreadable}; a budget banner with the old id prefix: $banner_old"
removed="$(comm -23 "$OUT/before/env" "$OUT/after/env" | sed 's/=.*//' | tr '\n' ' ')"
added="$(comm -13 "$OUT/before/env" "$OUT/after/env" | sed 's/=.*//' | tr '\n' ' ')"
if [ "$MIGRATE" = 0 ]; then
check env-kept "$([ -z "$removed" ] && echo 0 || echo 1)" "removed or changed: ${removed:-none}; added: ${added:-none}"
code="$(pcurl -o /dev/null -w '%{http_code}' -H 'X-Requested-With: devos-ade' "$(purl /api/summary)")"
check still-signed-in "$([ "$code" = 200 ] && echo 0 || echo 1)" "the session from before: /api/summary $code"
else
  # .env: the backup is the .env from before; nothing is lost but renamed keys and the old default host; the email is unchanged
  python3 - "$OUT/before/env" "$STACK/.env" "$STACK/.env.pre-devos-ade" > "$OUT/env.check" 2>&1 <<'PY'
import sys
def load(p): return dict(l.rstrip("\n").split("=", 1) for l in open(p) if "=" in l and not l.startswith("#"))
before, after, backup = load(sys.argv[1]), load(sys.argv[2]), load(sys.argv[3])
assert backup == before, "the backup is not the .env from before: " + str(sorted(set(backup.items()) ^ set(before.items()))[:4])
lost = []
for k, v in before.items():
    nk = "DEVOS_ADE_" + k[len("BEDROCK_NOW_"):] if k.startswith("BEDROCK_NOW_") else k
    if nk not in after: lost.append(k)
assert not lost or lost == ["COMPOSE_PROJECT_NAME"], f"keys lost: {lost}"
assert after["OPENWEBUI_ADMIN_EMAIL"] == before["OPENWEBUI_ADMIN_EMAIL"] == "admin@bedrock-now.local", "the owner email changed"
print("backup equals the .env before; no key lost but the renamed; owner email kept")
PY
  check env-migrated "$?" "$(tail -n 1 "$OUT/env.check")"
  check port-host-new "$([ "$(get_env PORTAL_HOST)" = "$HOST" ] || [ -z "$(get_env PORTAL_HOST)" ] && echo 0 || echo 1)" "PORTAL_HOST $(get_env PORTAL_HOST), want $HOST"
  # the new origin is a new site: everyone signs in once there (the old session is not honoured), and signing in works
  code="$(pcurl -o /dev/null -w '%{http_code}' -H 'X-Requested-With: devos-ade' "$(purl /api/summary)")"
  check new-origin-needs-sign-in "$([ "$code" != 200 ] && echo 0 || echo 1)" "/api/summary on the new host with the old session's jar: $code"
  get_env PORTAL_PASSWORD > "$OUT/pw"
  code="$(pcurl -o /dev/null -w '%{http_code}' -H "Origin: $(purl '')" --data-urlencode "password@$OUT/pw" "$(purl /login)")"; rm -f "$OUT/pw"
  check new-origin-signs-in "$([ "$code" = 303 ] && echo 0 || echo 1)" "sign-in on the new host: $code"
  migrate_checks
fi
got="$(owui "print(api('GET', '/api/v1/chats/$CHAT_ID', None, TOKEN)['title'])" 2>/dev/null)"
check chat-kept "$([ "$got" = e2e-upgrade ] && echo 0 || echo 1)" "the chat: ${got:-gone}"
got="$( ( clean_env; cd "$STACK" && docker compose -p "$PROJECT" -f compose.yaml run --rm --no-deps -T --entrypoint /bin/sh rustfs-init -c \
  'aws --endpoint-url http://rustfs:9000 s3 cp --only-show-errors s3://'"$CANARY"' -' ) </dev/null 2>/dev/null)"
check shared-file-kept "$([ "$got" = "$CANARY_V" ] && echo 0 || echo 1)" "the shared bucket's file: ${got:-gone}"
check workspace-file-kept "$([ "$(cat "$WS/e2e-upgrade.txt" 2>/dev/null)" = kept ] && echo 0 || echo 1)" "the workspace file"
code_project "${PROJECT_ID:-none}" > "$OUT/code-project-after.json" 2>> "$LOGS/code-after.log"
check code-project-kept "$(grep -q '"state": "trusted"' "$OUT/code-project-after.json" && cmp -s "$OUT/code-project-before.json" "$OUT/code-project-after.json" && echo 0 || echo 1)" \
  "before $(cat "$OUT/code-project-before.json" 2>/dev/null), after $(cat "$OUT/code-project-after.json" 2>/dev/null)"
got="$(cexec terminal cat /home/claude/.e2e-upgrade-home 2>/dev/null)"
check home-file-kept "$([ "$got" = "$HOME_V" ] && echo 0 || echo 1)" "the sandbox's home file: ${got:-gone}"
# the pages say DevOS ADE, and nothing but internal names say bedrock-now
pcurl "$(purl /)" > "$OUT/home.html"; curl -sS -m 30 --resolve "$HOST:$(pp):127.0.0.1" "$(purl /login)" > "$OUT/login.html"
for pg in login home; do
  t="$(sed -n 's:.*<title>\(.*\)</title>.*:\1:p' "$OUT/$pg.html" | head -1)"
  # (the throwaway's own path is on the page — the sign-in hint names its .env —, and this checkout's path may hold
  # the old name: it is taken out first). A tool that fails fails the check: never read as "nothing left".
  rc=0
  STACK="$STACK" python3 -c 'import os, sys; t = sys.stdin.read(); s = os.environ["STACK"]; h = os.path.expanduser("~")
print(t.replace(s, "STACK").replace("~" + s[len(h):] if s.startswith(h + "/") else s, "STACK"))' < "$OUT/$pg.html" > "$OUT/$pg.txt" || rc=3
  # (after --then rollback the old release serves the pages: its internal names are its own, only the title is checked)
  left=''; [ "$rc" != 0 ] || [ "$ROLLED_BACK" = 1 ] || { left="$(python3 "$ROOT/tests/brand_check.py" --stdin "$pg" < "$OUT/$pg.txt")" || rc=$?; }
  case "$rc" in 0 | 1) ;; *) left="the page check itself failed (exit $rc)" ;; esac
  ok=1; case "$t" in *"DevOS ADE"*) [ "$rc" = 0 ] && ok=0 ;; esac
  check "page-$pg" "$ok" "title '$t'${left:+; old name: $(printf '%s' "$left" | head -3 | tr '\n' ' ')}"
done
mrc=0
[ "$MIGRATE" != 0 ] || python3 - "$OUT/before/manifest.json" "$OUT/after/manifest.json" "$PROJECT" "$(pp)" > "$OUT/manifest.check" 2>&1 <<'PY' || mrc=$?
import json, sys
a, b = (json.load(open(p)) for p in sys.argv[1:3])
want = f"DevOS ADE ({sys.argv[3]}, port {sys.argv[4]})"
assert b["name"] == want, f"name {b['name']!r}, want {want!r}"
assert b["id"] == a["id"] == "/", f"id {a['id']!r} -> {b['id']!r}"
assert b["protocol_handlers"] == a["protocol_handlers"], f"link scheme {a['protocol_handlers']} -> {b['protocol_handlers']}"
print(f"name {a['name']!r} -> {b['name']!r}; id and link scheme kept")
PY
[ "$MIGRATE" != 0 ] || check manifest "$mrc" "$(tail -n 1 "$OUT/manifest.check")"
st test > "$LOGS/test-after.log" 2>&1; rc=$?; redact "$LOGS/test-after.log"
check stack-test-after "$([ "$rc" = 0 ] && grep -q 'all checks passed' "$LOGS/test-after.log" && echo 0 || echo 1)" "./stack test: exit $rc"
# dc port from Docker's own list (lib/common.sh _dc_port_fast, JON-972) answers as Compose itself does, on this live
# stack: its published ports, one it does not publish, one only exposed, a service with no published port. Its libs
# as ./stack loads them; port bindings only are printed.
if [ "$MIGRATE" = 0 ]; then
  ( clean_env; cd "$STACK" && STACK_DIR="$STACK" bash -c '
      for f in $(sed -n "s/^\. \"\$STACK_DIR\/\(lib\/[a-z_]*\.sh\)\"\$/\1/p" stack); do . "$STACK_DIR/$f"; done
      for a in "litellm 4000" "shared-mcp 8000" "caddy 8080" "litellm 4001" "postgres 5432" "open-webui 8080"; do
        set -- $a
        d="$(DEVOS_ADE_PS_VIA_COMPOSE=0 dc port "$1" "$2" 2>/dev/null; echo "rc=$?")"
        c="$(DEVOS_ADE_PS_VIA_COMPOSE=1 dc port "$1" "$2" 2>/dev/null; echo "rc=$?")"
        printf "%s %s\t%s\t%s\n" "$1" "$2" "$(printf %s "$d" | tr "\n" " ")" "$(printf %s "$c" | tr "\n" " ")"
      done' ) > "$OUT/dc-port.tsv" 2> "$LOGS/dc-port.log"
  redact "$LOGS/dc-port.log"
  while IFS="$(printf '\t')" read -r q d c; do say "dc port $q: Docker's list [$d], Compose [$c]"; done < "$OUT/dc-port.tsv"
  # (every answer has its status — the libs loaded — and the stack's own LiteLLM port is one Docker's list found)
  check dc-port-as-compose "$(awk -F '\t' '$2 != $3 || $2 !~ /rc=[0-9]+ ?$/ { bad = 1 } $1 == "litellm 4000" && $2 !~ /:[0-9]+ rc=0 ?$/ { bad = 1 }
    END { exit !(NR == 6 && !bad) }' "$OUT/dc-port.tsv" && echo 0 || echo 1)" \
    "dc port from Docker's list answers as Compose does ($(awk -F '\t' '$2 == $3' "$OUT/dc-port.tsv" | wc -l | tr -d ' ') of 6 the same)"
fi
# --- 6. fast apply: nothing changed, the backup through exec, and a rollback after it (JON-972) ---
if [ "$MIGRATE" = 0 ] && [ "$FAST_CHECK" = 1 ]; then
  # an unchanged update's setup: every gated step says it did not run, and the whole takes seconds
  T0="$(now)"; st setup --yes --update-mode > "$LOGS/fast-apply.log" 2>&1; n=$?; T1="$(now)"; redact "$LOGS/fast-apply.log"
  check fast-apply-ran "$n" "./stack setup --yes --update-mode with nothing changed: exit $n"
  FAST_S=$((T1 - T0))
  check fast-apply-time "$([ "$FAST_S" -le "$UPGRADE_APPLY_MAX_S" ] && echo 0 || echo 1)" "the apply took ${FAST_S}s (bound ${UPGRADE_APPLY_MAX_S}s on an idle host)"
  grep -E '^==> .* ready \(' "$LOGS/fast-apply.log" | sed 's/^==> //' | while IFS= read -r l; do say "fast apply step: $l"; done
  # (a step that ran: what changed in its inputs, from the trace the stack keeps — .state/update/trace-on, set before Update now)
  tdir="$STACK/.state/update"
  for pair in "Prices|prices" "LiteLLM keys, Admin sign-in|keys" "Web app sign-in and Chat|signin" "Open WebUI syncs|syncs" \
    "Git server account|gitafter" "Smoke test|smoke" "Ports and settings in .env|settings"; do
    want="${pair%|*}"; name="${pair#*|}"; why=''
    if ! grep -q "^==> $want.*: not run" "$LOGS/fast-apply.log"; then
      p="$tdir/trace.prev/$name.note"; [ -f "$p" ] || p="$tdir/trace.prev/$name.same"
      diff "$p" "$tdir/trace/$name.same" > "$OUT/trace-$name.diff" 2>&1; redact "$OUT/trace-$name.diff"
      why="; what changed: $(grep '^[<>]' "$OUT/trace-$name.diff" | head -n 8 | tr '\n' ' ' | cut -c1-600)"
    fi
    check "fast-apply-skips-$(printf '%s' "$want" | tr -c 'A-Za-z0-9' '-' | cut -c1-24)" "$([ -z "$why" ] && echo 0 || echo 1)" "$want: not run (nothing it reads changed)$why"
  done
  # (where the time went: the apply's docker, curl and sleep calls, summed by command and the functions they came from — calls.tsv)
  if [ -f "$tdir/trace/calls.tsv" ]; then
    cp "$tdir/trace/calls.tsv" "$OUT/calls.tsv"
    profile_summaries "$OUT/calls.tsv" "$OUT/calls"
    head -n 8 "$OUT/calls-steps.tsv" | while IFS= read -r l; do say "fast apply step time outside calls (ms, step ms, step): $l"; done
    head -n 15 "$OUT/calls-summary.tsv" | while IFS= read -r l; do say "fast apply calls (ms, count, what, callers): $l"; done
    # (each compose up the apply made although nothing changed: why, from lib/common.sh _up_why)
    awk -F'\t' '$2 == "up-changed" { print $3 }' "$OUT/calls.tsv" | while IFS= read -r l; do say "fast apply compose up, because: $l"; done
  fi
  check fast-apply-one-up "$([ "$(grep -c '^==> Services ([0-9]*).*ready' "$LOGS/fast-apply.log")" = 1 ] && echo 0 || echo 1)" "the services started in one phase"
  # (the shell's own time, line by line: an apply of its own with .state/update/profile-on, as profiling slows the shell —
  # lib/steps.sh upd_shprof_begin; UPGRADE_PROFILE=0 leaves it out. Its time is said, never bounded.)
  if [ "${UPGRADE_PROFILE:-1}" = 1 ]; then
    : > "$tdir/profile-on"
    T0="$(now)"; st setup --yes --update-mode > "$LOGS/profiled-apply.log" 2>&1; n=$?; T1="$(now)"; redact "$LOGS/profiled-apply.log"
    rm -f "$tdir/profile-on"
    check profiled-apply-ran "$n" "a second apply with nothing changed and the shell profiled: exit $n, $((T1 - T0))s"
    if [ -s "$tdir/trace/profile.tsv" ]; then
      cp "$tdir/trace/profile.tsv" "$OUT/profile-apply.tsv"
      # (depth 0: the setup's own shell, its lines add up to its time; deeper: inside the subshells those lines started)
      awk -F '\t' '$3 == 0 { s += $1; n++ } END { printf "%d ms in %d lines of its own shell\n", s, n }' "$OUT/profile-apply.tsv" | while IFS= read -r l; do say "profiled apply: $l"; done
      head -n 25 "$OUT/profile-apply.tsv" | while IFS= read -r l; do say "profiled apply (ms, count, depth, function@file:line): $l"; done
    else
      say "profiled apply: no profile written (a bash without EPOCHREALTIME?)"
    fi
  fi
  # the Code page's records (JON-1559): a marker in code-state before the backup, another over it after, then a restore of that
  # backup (this release's own: the update's backup was made by the release updated from, which has no copy of them) — the
  # first marker must be back. Every wait is bounded by docker exec and by the restore's own bounds.
  csx() { ( cd "$STACK" && docker compose -p "$PROJECT" exec -T code sh -c "$1" ) </dev/null 2>/dev/null; }
  csx 'echo before > /var/lib/bn-code/e2e-marker-1559'; csn=$?
  check code-state-marker-written "$csn" "a marker written into the code-state volume before the backup"
  # the backup through docker exec: seconds, the same files
  fid="$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.oneoff=False --filter label=com.docker.compose.service=forgejo --filter status=running 2>/dev/null | head -n 1)"
  T0="$(now)"; st backup > "$LOGS/fast-backup.log" 2>&1; n=$?; T1="$(now)"
  bdir="$STACK/$(sed -n 's/.*backup written to \(backups\/[0-9-]*\).*/\1/p' "$LOGS/fast-backup.log" | tail -n 1)"
  check fast-backup-ran "$n" "./stack backup: exit $n"
  check fast-backup-time "$([ $((T1 - T0)) -le "$UPGRADE_BACKUP_MAX_S" ] && echo 0 || echo 1)" "the backup took $((T1 - T0))s (bound ${UPGRADE_BACKUP_MAX_S}s)"
  check fast-backup-files "$([ -f "$bdir/litellm.dump" ] && [ -f "$bdir/openwebui.dump" ] && [ -d "$bdir/s3/openwebui" ] && [ -d "$bdir/s3/shared" ] && [ -f "$bdir/s3/$CANARY" ] && echo 0 || echo 1)" "dumps, both bucket folders and the canary file in ${bdir#"$STACK"/}"
  # the git server's copy runs beside the dumps (JON-972): it is still there, readable, with the server's app.ini
  # (a case, not grep -q: pipefail would read tar's broken pipe as a failure; outside $( ): bash 3.2 misreads a case there)
  gl="$(tar -tzf "$bdir/gitdata.tar.gz" 2>/dev/null || true)"; gok=1
  case "$gl" in *app.ini*) gok=0 ;; esac
  check fast-backup-git "$gok" "the git server's repositories and app.ini (gitdata.tar.gz, $(printf '%s\n' "$gl" | grep -c .) entries) in ${bdir#"$STACK"/}"
  cl="$(tar -tzf "$bdir/codestate.tar.gz" 2>/dev/null || true)"; cok=1
  case "$cl" in *e2e-marker-1559*) cok=0 ;; esac
  check fast-backup-code-state "$cok" "the Code page's records (codestate.tar.gz, $(printf '%s\n' "$cl" | grep -c .) entries) in ${bdir#"$STACK"/}"
  check fast-backup-code-state-mode "$([ "$(ls -l "$bdir/codestate.tar.gz" 2>/dev/null | cut -c1-10)" = "-rw-------" ] && echo 0 || echo 1)" "codestate.tar.gz has mode 600"
  # (JON-972) the git server runs again after the backup: the container that ran before it, stopped and started, not a new one
  fst="$(docker inspect --format '{{.State.Status}}' "${fid:-none}" 2>/dev/null || true)"
  check fast-backup-git-running "$([ -n "$fid" ] && [ "$fst" = running ] && echo 0 || echo 1)" "the git server's container ${fid:0:12} is ${fst:-gone} after the backup"
  # its own calls, timed (the update's trace is on on this stack: job-trace/calls-backup.tsv): Postgres and RustFS ran
  # already, so no compose up; the git server's container stopped and started by Docker, not compose
  bt="$tdir/job-trace/calls-backup.tsv"
  if [ -s "$bt" ]; then
    cp "$bt" "$OUT/calls-backup.tsv"
    sort -t "$(printf '\t')" -k4,4n "$bt" | awk -F '\t' '{ printf "%s ms at %s ms: %s (%s)\n", $1, $4, $2, $3 }' | while IFS= read -r l; do say "backup call: $l"; done
    bup=0; ! grep -q $'\tdocker compose.up\t' "$bt" || bup=1
    check fast-backup-no-up "$bup" "Postgres and RustFS were running: the backup made no compose up"
    bgit=1; grep -q $'\tdocker stop\tlocalgit_backup_into<' "$bt" && grep -q $'\tdocker start\t_lg_resume<' "$bt" && ! grep -q $'\tdocker compose.st' "$bt" && bgit=0
    check fast-backup-git-by-docker "$bgit" "the git server's container stopped and started by Docker, not compose"
  else
    check fast-backup-traced 1 "the backup wrote no trace: $bt"
  fi
  csx 'echo after > /var/lib/bn-code/e2e-marker-1559'
  # (bounded: the restore runs in the background and is stopped after 15 minutes)
  st restore "$bdir" --yes > "$LOGS/code-state-restore.log" 2>&1 & rp=$!; rw=0
  while kill -0 "$rp" 2>/dev/null && [ "$rw" -lt 180 ]; do sleep 5; rw=$((rw + 1)); done
  if kill -0 "$rp" 2>/dev/null; then kill "$rp" 2>/dev/null; wait "$rp" 2>/dev/null; n=124; else wait "$rp"; n=$?; fi
  redact "$LOGS/code-state-restore.log"
  # (a failure says the restore's own last lines, already redacted: 0.84.2a's said only "exit 1")
  check code-state-restore-ran "$n" "./stack restore of that backup: exit $n$( [ "$n" = 0 ] || printf '; it said: %s' "$(grep -v '^[[:space:]]*$' "$LOGS/code-state-restore.log" | tail -n 3 | tr '\n' ' ' | cut -c1-300)")"
  cgot=''; cn=0
  while [ "$cn" -lt 12 ] && [ -z "$cgot" ]; do cgot="$(csx 'cat /var/lib/bn-code/e2e-marker-1559' || true)"; [ -n "$cgot" ] || { sleep 5; cn=$((cn + 1)); }; done
  check code-state-restored "$([ "$cgot" = before ] && echo 0 || echo 1)" "the marker in code-state after the restore: ${cgot:-gone} (want: before)"
  csx 'rm -f /var/lib/bn-code/e2e-marker-1559' || true
  # a chat written after the update, then the rollback: code, data and images as they were before the update
  owui "print(api('POST', '/api/v1/chats/new', {'chat': {'title': 'e2e-after-fast', 'messages': []}}, TOKEN)['id'])" > /dev/null 2>&1
  st rollback --yes > "$LOGS/fast-rollback.log" 2>&1; n=$?; redact "$LOGS/fast-rollback.log"
  check fast-rollback-ran "$n" "./stack rollback after the fast apply: exit $n"
  check fast-rollback-code "$([ "$(git -C "$STACK" describe --tags --always 2>/dev/null)" = "$(cat "$OUT/before/version")" ] && echo 0 || echo 1)" "code: $(git -C "$STACK" describe --tags --always 2>/dev/null), before the update $(cat "$OUT/before/version" 2>/dev/null)"
  titles="$(owui "print([c['title'] for c in api('GET', '/api/v1/chats/', None, TOKEN)])" 2>/dev/null)"
  dok=1; case "$titles" in *e2e-upgrade*) case "$titles" in *e2e-after-fast*) ;; *) dok=0 ;; esac ;; esac
  check fast-rollback-data "$dok" "chats after the rollback: ${titles:-none} (the seeded one back, the one written after the update gone)"
  check fast-rollback-images "$([ -n "$(cat "$OUT/portal-id-before")" ] && [ "$(docker image inspect --format '{{.Id}}' "$PROJECT/portal:local" 2>/dev/null)" = "$(cat "$OUT/portal-id-before")" ] && echo 0 || echo 1)" "the portal image is the one from before the update ($(cut -c1-19 "$OUT/portal-id-before"))"
fi
if [ "$REAL_GITHUB" = 1 ]; then
  o="$(git -C "$STACK" remote get-url origin)"
  check origin-moved "$([ "$o" = "$NEW_URL" ] && echo 0 || echo 1)" "origin is $o (want $NEW_URL)"
  pcurl -o /dev/null -X POST -H 'X-Requested-With: devos-ade' -H "Origin: $(purl '')" "$(purl /api/update/check)"
  sleep 10
  u="$(pcurl -H 'X-Requested-With: devos-ade' "$(purl /api/summary)" | python3 -c 'import json, sys; u = json.load(sys.stdin)["update"]; print(u.get("error") or "", u.get("latest") or "")')"
  check update-check "$([ -z "${u%% *}" ] && [ -n "${u#* }" ] && echo 0 || echo 1)" "error '${u%% *}', latest '${u#* }'"
fi
! grep -q "	FAIL	" "$RESULTS"
