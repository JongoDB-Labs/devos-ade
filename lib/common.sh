# shellcheck shell=bash
# Shared helpers for ./stack and bin/devos-claude. Must stay bash 3.2-compatible (macOS default shell).

# C locale for every tool we run: macOS awk/printf honour LC_NUMERIC, so a German locale would turn
# 0.0000044 into "0,0000044" in config.yaml and "$4,40" in price labels.
# The caller's locale is remembered so restore_caller_locale can hand it back to user programs.
if [ -z "${_CALLER_LC_ALL_CAPTURED:-}" ]; then
  _CALLER_LC_ALL_CAPTURED=1; _CALLER_LC_ALL_SET="${LC_ALL+1}"; _CALLER_LC_ALL="${LC_ALL-}"
fi
export LC_ALL=C

# restore_caller_locale — undo the C locale before exec'ing a user program (e.g. devos-claude → claude).
restore_caller_locale() {
  if [ -n "$_CALLER_LC_ALL_SET" ]; then export LC_ALL="$_CALLER_LC_ALL"; else unset LC_ALL; fi
}

STACK_DIR="${STACK_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
ENV_FILE="${ENV_FILE:-$STACK_DIR/.env}"
STATE_DIR="${STATE_DIR:-$STACK_DIR/.state}"
CATALOG="${CATALOG:-$STACK_DIR/catalog/models.tsv}"
# The project's names (PRODUCT_NAME, PRODUCT_SLUG, PRODUCT_REPO, and its names before v0.25.0).
. "$STACK_DIR/lib/brand.sh"
# shellcheck disable=SC2034  # used by lib/commands.sh
# env_fallback_old_names — kept for an update from a release before v0.45.0 (the migration's path: that ./stack re-execs the new
# code with BEDROCK_NOW_CODE_UPDATED, BEDROCK_NOW_LOCK_HELD, … and the update would fail on its own lock without them): every
# BEDROCK_NOW_X in the environment with DEVOS_ADE_X unset is exported as DEVOS_ADE_X, and the old name is dropped. ./stack calls it at its start,
# so that update (and a shell or a script that still sets BEDROCK_NOW_*) keeps working. The old name is not read anywhere else.
env_fallback_old_names() {
  local old new
  for old in $(compgen -e | grep '^BEDROCK_NOW_[A-Za-z0-9_]*$' || true); do
    new="DEVOS_ADE_${old#BEDROCK_NOW_}"
    if [ -z "${!new+x}" ]; then export "$new=${!old}"; fi
    unset "$old"   # (the one name left: a child `env -u DEVOS_ADE_X` must not see the old one come back)
  done
}
AWS_CLI_IMAGE="amazon/aws-cli:2.37.12"

# color_on FD -> 0 if output on FD should be coloured: a TTY, and NO_COLOR (https://no-color.org) unset/empty.
# Checked at call time, so a function whose stdout is redirected decides for where it really writes.
color_on() { [ -z "${NO_COLOR:-}" ] && [ -t "$1" ]; }

# C_* are for messages on stderr (log/warn/die and progress lines).
if color_on 2; then
  C_RED=$'\033[31m'; C_GRN=$'\033[32m'; C_YEL=$'\033[33m'; C_OFF=$'\033[0m'
else
  C_RED=''; C_GRN=''; C_YEL=''; C_OFF=''
fi

# out_colors -> sets O_RED O_GRN O_YEL O_OFF for text written to stdout (tables, summary)
# shellcheck disable=SC2034  # read by the callers, which declare them local
out_colors() {
  if color_on 1; then O_RED=$'\033[31m'; O_GRN=$'\033[32m'; O_YEL=$'\033[33m'; O_OFF=$'\033[0m'
  else O_RED=''; O_GRN=''; O_YEL=''; O_OFF=''; fi
}

# _SIGNAL_HOOK — a function run on INT/TERM (with the signal's name) before the script ends: setup sets one, which says
# what was done, what still runs and how to go on, then exits. Empty: the signal's default (the script just ends).
_SIGNAL_HOOK=''
# _signal_traps_restore — INT/TERM back to the hook (or the default), after a trap of their own
_signal_traps_restore() {
  trap - INT TERM
  if [ -n "$_SIGNAL_HOOK" ]; then
    # shellcheck disable=SC2064  # the hook's name now
    trap "$_SIGNAL_HOOK INT" INT
    # shellcheck disable=SC2064
    trap "$_SIGNAL_HOOK TERM" TERM
  fi
}

# _cleanup_on_signal FILE... — on INT/TERM remove FILEs, then hand the signal on: to _SIGNAL_HOOK, else re-raise it
# (callers end it with _signal_traps_restore once the files are gone).
_cleanup_on_signal() {
  local q; q="$(printf '%q ' "$@")"
  # shellcheck disable=SC2064  # expand the file list now
  trap "rm -f $q; trap - INT; ${_SIGNAL_HOOK:+$_SIGNAL_HOOK INT; }kill -INT \$\$" INT
  # shellcheck disable=SC2064
  trap "rm -f $q; trap - TERM; ${_SIGNAL_HOOK:+$_SIGNAL_HOOK TERM; }kill -TERM \$\$" TERM
}

# on_exit FUNC / off_exit FUNC — cleanups that must run however the script ends (die, error, Ctrl-C, kill).
# Several can be active at once (the LiteLLM config restore during setup's probe, the portal session file,
# a partial backup), so they share one EXIT trap instead of replacing each other's.
# A subshell inherits the list but not the trap: its first on_exit/off_exit starts a list of its own
# (BASH_SUBSHELL), so a subshell's exit never runs its parent's hooks (the lock, a partial backup, a config restore).
_EXIT_HOOKS=' '; _EXIT_LEVEL=0
# _shell_level -> _LEVEL: how deep a subshell this is. bash 3.2 says 0 in the EXIT trap of a $( ) subshell, so the
# hooks use the level their list was built at (a variable, not $(...): that would be a subshell itself)
_shell_level() { if [ -n "${_IN_EXIT_HOOKS:-}" ]; then _LEVEL="$_EXIT_LEVEL"; else _LEVEL="$BASH_SUBSHELL"; fi; }
# (_EXIT_RC: the status the script ends with, for hooks that report it; 0 also after a signal without a trap)
_run_exit_hooks() { _EXIT_RC=$?; local h; _IN_EXIT_HOOKS=1; for h in $_EXIT_HOOKS; do "$h" || true; done; }
_exit_hooks_here() { _shell_level; [ "$_EXIT_LEVEL" = "$_LEVEL" ] || { _EXIT_HOOKS=' '; _EXIT_LEVEL="$_LEVEL"; }; }
on_exit() {
  _exit_hooks_here
  case "$_EXIT_HOOKS" in *" $1 "*) ;; *) _EXIT_HOOKS="$_EXIT_HOOKS$1 " ;; esac
  trap _run_exit_hooks EXIT
}
# on_exit_first FUNC — as on_exit, but FUNC runs before the hooks already there (one that must finish before the lock goes)
on_exit_first() {
  _exit_hooks_here
  case "$_EXIT_HOOKS" in *" $1 "*) ;; *) _EXIT_HOOKS=" $1${_EXIT_HOOKS}" ;; esac
  trap _run_exit_hooks EXIT
}
# The trap itself goes once no hook is left: bash 3.2 can report status 0 from an EXIT trap after a fatal error.
off_exit() {
  _exit_hooks_here
  _EXIT_HOOKS="${_EXIT_HOOKS/ $1 / }"
  [ "$_EXIT_HOOKS" != ' ' ] || trap - EXIT
}

log()  { printf '%s==>%s %s\n' "$C_GRN" "$C_OFF" "$*" >&2; case "$*" in *' ready ('*')') ! declare -F plan_bar >/dev/null || plan_bar ;; esac; }   # (a finished step of an update: its bar on a terminal, lib/plan.sh)
warn() { printf '%s!!%s  %s\n' "$C_YEL" "$C_OFF" "$*" >&2; }
# test_url_ignored NAME WHAT — a test suite's address (DEVOS_ADE_TEST_OPENROUTER_API, DEVOS_ADE_TEST_STT_API,
# DEVOS_ADE_TEST_EXPLABS_API) found without DEVOS_ADE_TESTING=1: not used, and said (lib/openrouter.sh, lib/stt.sh,
# lib/explabs.sh: only the test suite may change where WHAT, a key, goes)
test_url_ignored() { warn "$1 in your shell is ignored: only the test suite (DEVOS_ADE_TESTING=1) may change where $2 goes"; }
die()  { _BN_DIE_MSG="$*"; printf '%sxx%s  %s\n' "$C_RED" "$C_OFF" "$*" >&2; exit 1; }   # (the message: for Home, lib/lock.sh)

require_cmd() { command -v "$1" >/dev/null 2>&1 || die "missing required command: $1${2:+ — $2}"; }

# _with_deadline SECS CMD… -> CMD's status, or 124 when it had not ended SECS seconds later: then it is ended — TERM to
# its process group, KILL 2 s later — and so is anything it started. A watchdog on this computer, for a probe into the
# sandbox: a timeout inside the container binds nothing there (a sandbox process can stop it, SIGSTOP), this does.
# CMD (a command or a function) gets /dev/null as stdin; its stdout and stderr are the caller's. Works under
# set -euo pipefail and bash 3.2 (macOS has no timeout(1)); kills by PID — its own process group's — only.
_with_deadline() {
  local secs="$1" rc=0 dir flag
  shift
  # (the watcher says it fired by making a file — a status alone could not tell a deadline from the command's own —
  # in a folder of this run's own: mktemp -d, mode 700, so nobody else can plant a link where it writes; removed when
  # this returns — if ./stack itself is killed meanwhile, an empty bn-deadline.* folder, maybe with an empty marker,
  # stays: no process outlives it)
  dir="$(mktemp -d "${TMPDIR:-/tmp}/bn-deadline.XXXXXX")" || { warn "cannot make a temporary folder for a deadline"; return 125; }
  flag="$dir/fired"
  { (
    set +e +u +o pipefail
    set -m                                  # (CMD, then the watcher: each in a process group of its own)
    "$@" </dev/null 2>&3 3>&- &
    pid=$!
    ( sleep "$secs"; : > "$flag"; kill -TERM -- "-$pid"; sleep 2; kill -KILL -- "-$pid" ) </dev/null >/dev/null 2>&1 3>&- &
    w=$!
    set +m
    wait "$pid"; r=$?
    kill -KILL -- "-$pid" 2>/dev/null       # (whatever of its group outlived it)
    kill -KILL -- "-$w" 2>/dev/null; wait "$w" 2>/dev/null   # (the watcher and its sleep, at once)
    exit "$r"
  ) 2>/dev/null; } 3>&2 || rc=$?
  if [ -e "$flag" ]; then rc=124; fi
  rm -rf -- "$dir"
  return "$rc"
}
# PROBE_DEADLINE_S: how long ./stack waits on one probe into the sandbox (_probe) before it says it could not check
PROBE_DEADLINE_S="${PROBE_DEADLINE_S:-30}"
# _probe CMD… -> CMD's output, under _with_deadline PROBE_DEADLINE_S; after the deadline its output is "couldn't check
# (timed out after N s)" — never what a check passes on. Always 0.
_probe() {
  local rc=0 out d
  d="$(_probe_deadline)"
  out="$(_with_deadline "$d" "$@")" || rc=$?
  if [ "$rc" = 124 ]; then printf "couldn't check (timed out after %s s)" "$d"; else printf '%s' "$out"; fi
  return 0
}
# _probe_deadline -> the seconds one probe may take now: PROBE_DEADLINE_S (a caller may set its own, 90 for some), and
# on the smoke test's one retry (PROBE_LONGER set, JON-996) twice that, at least PROBE_RETRY_MIN_S (90)
_probe_deadline() {
  local d="$PROBE_DEADLINE_S" m="${PROBE_RETRY_MIN_S:-90}"
  if [ -n "${PROBE_LONGER:-}" ]; then d=$((d * 2)); [ "$d" -ge "$m" ] || d="$m"; fi
  printf '%s' "$d"
}

# --- .env access. Never `source` the file: values can contain $, quotes, etc. ---

# get_env KEY -> value (empty if unset). Last occurrence wins, like docker compose. While dc or an update's digest
# (lib/steps.sh upd_hash) runs, from its snapshot of .env (_env_snap, below), without an awk.
get_env() {
  [ -f "$ENV_FILE" ] || return 0
  if [ "${_dc_env_snap:-}" = 1 ] && [ "${_ENV_SNAP_OF:-}" = "$ENV_FILE" ]; then
    case "$1" in '' | [0123456789]* | *[!$_ENV_KEY_CHARS]*) ;; *) local n="_ENVV_$1"; printf '%s' "${!n-}"; return 0 ;; esac
  fi
  K="$1" awk 'index($0, ENVIRON["K"] "=") == 1 { v = substr($0, length(ENVIRON["K"]) + 2) } END { printf "%s", v }' "$ENV_FILE"
}
# get_env_into VAR KEY — VAR = "$(get_env KEY)": while dc's snapshot is in effect without the subshell (a fork each, some 20 of
# them a dc call: JON-972), otherwise from get_env as before. (A snapshot's values never end in a newline: no line does.)
get_env_into() {
  if [ "${_dc_env_snap:-}" = 1 ] && [ "${_ENV_SNAP_OF:-}" = "$ENV_FILE" ] && [ -f "$ENV_FILE" ]; then
    case "$2" in '' | [0123456789]* | *[!$_ENV_KEY_CHARS]*) ;; *) local _gei_n="_ENVV_$2"; printf -v "$1" '%s' "${!_gei_n-}"; return 0 ;; esac
  fi
  printf -v "$1" '%s' "$(get_env "$2")"
}
# _text_of VAR FILE DEFAULT — VAR = "$(cat FILE 2>/dev/null || echo DEFAULT)", without a subshell or cat: the file's
# text without its last newlines, or DEFAULT when it cannot be opened (no such file, no permission, gone meanwhile) or
# is a folder. (A NUL byte ends the text, where cat's would be dropped: these are small files of the stack's own, such
# as a runtime's "uid:gid".)
_text_of() {
  local _to_t='' _to_open=0
  if [ ! -d "$2" ]; then { _to_open=1; IFS= read -r -d '' _to_t; } 2>/dev/null < "$2" || true; fi
  if [ "$_to_open" = 1 ]; then
    while [ "${_to_t%$'\n'}" != "$_to_t" ]; do _to_t="${_to_t%$'\n'}"; done
  else _to_t="$3"; fi
  printf -v "$1" '%s' "$_to_t"
}

# _env_snap -> .env as it is now, a variable a key: _ENVV_<KEY>, the value of its last line, as get_env reads it. dc takes
# one for each call (after localgit_sso_ensure, the one thing in it that may write .env): its own and its helpers' some
# 20 get_env then run no awk each (JON-972); so does each update digest (upd_hash). Only while _dc_env_snap is 1 (dc's or
# upd_hash's local) and for this ENV_FILE does
# get_env read it; set_env, set_env_batch and unset_env drop it. Keys of an identifier's characters only (spelled out:
# a range such as A-Z may take in other letters in some locales); get_env reads any other key from the file. Every
# _ENVV_ variable from before goes first (the last snapshot's, and any this shell was given), and none is exported,
# under set -a too: .env's values never reach a program's environment this way. Status 1, and no snapshot, without a
# readable .env.
_ENV_KEY_CHARS=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_
_env_snap() {
  local line k ae=0
  # shellcheck disable=SC2046,SC2086  # (variable names, identifiers, a word each)
  unset ${!_ENVV_@} 2>/dev/null || true
  _ENV_SNAP_OF=''
  [ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ] || return 1
  case $- in *a*) ae=1; set +a ;; esac
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in *=*) ;; *) continue ;; esac
    k="${line%%=*}"
    case "$k" in '' | [0123456789]* | *[!$_ENV_KEY_CHARS]*) continue ;; esac
    printf -v "_ENVV_$k" '%s' "${line#*=}"
  done < "$ENV_FILE"
  [ "$ae" = 0 ] || set -a
  _ENV_SNAP_OF="$ENV_FILE"
}

# env_value_problem VALUE -> why set_env would refuse VALUE (nothing, status 1, when it is fine)
env_value_problem() {
  local tab=$'\t'
  case "$1" in
    *$'\n'*) echo "contains a newline" ;;
    *'$'* | *'"'* | *"'"* | *'`'*) echo "contains \$, a quote or a backtick, which docker compose would interpret — use a different value" ;;
    *" #"* | *"$tab#"*) echo "contains whitespace followed by #, which docker compose reads as a comment" ;;
    [[:space:]]* | *[[:space:]]) echo "has leading or trailing whitespace" ;;
    *) return 1 ;;
  esac
}

# set_env KEY VALUE -> writes/replaces KEY in $ENV_FILE atomically, keeps mode 600.
# Values must survive docker compose's .env parsing literally, so anything compose would
# interpolate or treat as quoting/comment syntax is rejected (generated secrets are hex,
# AWS keys are [A-Za-z0-9+/], emails are fine; backslashes pass through literally).
set_env() {
  local tmp
  _ENV_SNAP_OF=''
  _env_value_check "$1" "$2"
  [ -f "$ENV_FILE" ] || { : > "$ENV_FILE"; }
  chmod 600 "$ENV_FILE"
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")" || die "set_env: cannot create temp file next to $ENV_FILE"
  chmod 600 "$tmp"
  # Values go through ENVIRON, not -v, so awk doesn't interpret backslashes.
  if ! K="$1" V="$2" awk '
    index($0, ENVIRON["K"] "=") == 1 { if (!done) print ENVIRON["K"] "=" ENVIRON["V"]; done = 1; next }
    { print }
    END { if (!done) print ENVIRON["K"] "=" ENVIRON["V"] }' "$ENV_FILE" > "$tmp" || ! mv "$tmp" "$ENV_FILE"; then
    rm -f "$tmp"
    die "set_env: failed to update $ENV_FILE"
  fi
}

# _env_value_check KEY VALUE — dies unless docker compose reads VALUE literally (set_env's rules)
_env_value_check() {
  local why
  if why="$(env_value_problem "$2")"; then die "set_env: value for $1 $why"; fi
}

# set_env_batch KEY VALUE [KEY VALUE…] -> every pair in ONE atomic write (mode 600 kept); "-KEY ''" removes KEY's
# lines. Every value is checked first, so nothing is written unless all pass. Values reach awk through variables
# exported in a subshell, never through a command line.
set_env_batch() {
  local tmp n=0 i=0 k a=("$@")
  _ENV_SNAP_OF=''
  [ $(($# % 2)) -eq 0 ] || die "set_env_batch: KEY VALUE pairs expected"
  while [ "$i" -lt "$#" ]; do
    k="${a[$i]#-}"
    case "$k" in '' | *[!A-Za-z0-9_]*) die "set_env_batch: bad key name" ;; esac
    _env_value_check "$k" "${a[$((i + 1))]}"
    i=$((i + 2))
  done
  [ -f "$ENV_FILE" ] || { : > "$ENV_FILE"; }
  chmod 600 "$ENV_FILE"
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")" || die "set_env: cannot create temp file next to $ENV_FILE"
  chmod 600 "$tmp"
  if ! (
    while [ $# -gt 0 ]; do
      case "$1" in -*) export "SETB_K$n=${1#-}" "SETB_D$n=1" ;; *) export "SETB_K$n=$1" "SETB_D$n=" ;; esac
      export "SETB_V$n=$2"; n=$((n + 1)); shift 2
    done
    export SETB_N="$n"
    awk 'BEGIN { n = ENVIRON["SETB_N"] + 0; for (i = 0; i < n; i++) { k[i] = ENVIRON["SETB_K" i]; v[i] = ENVIRON["SETB_V" i]; d[i] = ENVIRON["SETB_D" i] } }
      { for (i = 0; i < n; i++) if (index($0, k[i] "=") == 1) { if (!d[i] && !w[i]) print k[i] "=" v[i]; w[i] = 1; next }; print }
      END { for (i = 0; i < n; i++) if (!d[i] && !w[i]) print k[i] "=" v[i] }' "$ENV_FILE"
  ) > "$tmp" || ! mv "$tmp" "$ENV_FILE"; then
    rm -f "$tmp"; die "set_env: failed to update $ENV_FILE"
  fi
}

# unset_env KEY -> removes every KEY= line from $ENV_FILE atomically (mode 600 kept); no-op if absent.
unset_env() {
  local tmp
  _ENV_SNAP_OF=''
  [ -f "$ENV_FILE" ] || return 0
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")" || die "unset_env: cannot create temp file next to $ENV_FILE"
  chmod 600 "$tmp"
  if ! K="$1" awk 'index($0, ENVIRON["K"] "=") != 1' "$ENV_FILE" > "$tmp" || ! mv "$tmp" "$ENV_FILE"; then
    rm -f "$tmp"; die "unset_env: failed to update $ENV_FILE"
  fi
}

# ensure_env KEY VALUE -> set only if currently empty (makes setup idempotent).
ensure_env() { [ -n "$(get_env "$1")" ] || set_env "$1" "$2"; }
# ensure_env_hex KEY NBYTES [PREFIX] — ensure_env KEY PREFIX<new hex>, the hex made only for a KEY that has none (an
# openssl for each of a dozen secrets that were all there made a part of every setup's settings step; JON-972)
ensure_env_hex() { [ -n "$(get_env "$1")" ] || set_env "$1" "${3:-}$(gen_hex "$2")"; }

# gen_hex NBYTES -> 2*NBYTES hex chars (openssl is a checked prerequisite).
gen_hex() { openssl rand -hex "${1:-32}"; }

# json_get FIELD < json -> value of the first "FIELD": "string" pair (we avoid a jq dependency).
# Limitations: string values only, no escaped quotes, no commas/braces inside the value;
# nesting is ignored, so the first occurrence in document order wins. FIELD: [A-Za-z0-9_].
json_get() {
  case "$1" in '' | *[!A-Za-z0-9_]*) die "json_get: invalid field name: $1" ;; esac
  tr ',{}' '\n\n\n' | sed -n 's/^[[:space:]]*"'"$1"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1
}

# json_num FIELD < json -> the first "FIELD": <number> value, as written (empty if absent or null).
# Same limitations as json_get (first occurrence in document order wins).
json_num() {
  case "$1" in '' | *[!A-Za-z0-9_]*) die "json_num: invalid field name: $1" ;; esac
  tr ',{}' '\n\n\n' | sed -n 's/^[[:space:]]*"'"$1"'"[[:space:]]*:[[:space:]]*\(-\{0,1\}[0-9][0-9.eE+-]*\).*/\1/p' | head -n 1
}

# date_to_epoch YYYY-MM-DD -> seconds since epoch at 00:00 UTC that day (BSD date, then GNU/BusyBox).
date_to_epoch() {
  case "$1" in [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;; *) return 1 ;; esac
  TZ=UTC date -j -f '%Y-%m-%d %H:%M:%S' "$1 00:00:00" +%s 2>/dev/null || TZ=UTC date -d "$1" +%s 2>/dev/null
}

# valid_region REGION -> 0 if it looks like an AWS region id (lowercase letters, digits, dashes).
# (POSIX classes, not a-z: bash 3.2 ranges follow locale collation and would accept uppercase.)
valid_region() { case "$1" in '' | *[![:lower:][:digit:]-]*) return 1 ;; esac; }

# --- prompts (respect ASSUME_YES=1 for --yes / non-interactive) ---
_have_tty() { { : > /dev/tty; } 2>/dev/null; }
_stdout_tty() { [ -t 1 ]; }   # stdout is a terminal (not a pipe or a log file)
ask() { # ask "Prompt" "default" -> answer on stdout
  local ans=''
  if [ "${ASSUME_YES:-0}" = 1 ] || ! _have_tty; then printf '%s\n' "${2:-}"; return; fi
  printf '%s%s: ' "$1" "${2:+ [$2]}" > /dev/tty
  IFS= read -r ans < /dev/tty || true
  printf '%s\n' "${ans:-${2:-}}"
}
ask_secret() { # ask_secret "Prompt" -> answer on stdout, no echo (echo restored on Ctrl-C)
  local ans='' old_int old_term
  _have_tty || die "$1: no terminal; set it via environment instead"
  old_int="$(trap -p INT)"; old_term="$(trap -p TERM)"
  # (it runs in a $(...) subshell: the Ctrl-C reaches the calling shell too, whose own trap or hook then runs)
  trap 'stty echo < /dev/tty 2>/dev/null; printf "\n" > /dev/tty; exit 130' INT TERM
  printf '%s: ' "$1" > /dev/tty
  stty -echo < /dev/tty; IFS= read -r ans < /dev/tty || true; stty echo < /dev/tty
  trap - INT TERM
  [ -z "$old_int" ] || eval "$old_int"
  [ -z "$old_term" ] || eval "$old_term"
  printf '\n' > /dev/tty
  printf '%s\n' "$ans"
}
confirm() { # confirm "Question?" -> 0 yes / 1 no (default yes)
  case "$(ask "$1 [Y/n]" "y")" in [Nn]*) return 1 ;; *) return 0 ;; esac
}

# --- docker compose wrapper pinned to this checkout ---
DEFAULT_PROJECT=devos-ade   # = `name:` in compose.yaml

# project_name -> this checkout's Compose project: COMPOSE_PROJECT_NAME from .env (setup stores it there for a
# second copy), else the default. A shell COMPOSE_PROJECT_NAME never repoints an existing checkout.
project_name() { local p; p="$(get_env COMPOSE_PROJECT_NAME)"; printf '%s\n' "${p:-$DEFAULT_PROJECT}"; }

# env_file_display -> this checkout's .env as a person would type it: $HOME shortened to ~ (the portal's login
# page names it, so a second copy's password is looked up in the right folder)
env_file_display() {
  local h="${HOME%/}" f="$ENV_FILE"
  if [ -n "$h" ]; then case "$f" in "$h"/*) f="~${f#"$h"}" ;; esac; fi
  printf '%s\n' "$f"
}

# localgit_sso_ensure — while the git server is on, the secret name of the portal sign-in's header is in .env (made once).
# Every dc call makes sure of it, so no way of starting the stack (setup, up, update, restore, recreate) runs without it.
localgit_sso_ensure() {
  ! flag_off "$(get_env LOCALGIT)" || return 0
  [ -n "$(get_env LOCALGIT_SSO_HEADER)" ] || set_env LOCALGIT_SSO_HEADER "X-Bn-Git-$(gen_hex 16)"
}

# dc ARGS... — docker compose for this checkout. -p and the COMPOSE_PROJECT_NAME seen by compose's own
# interpolation are both forced to project_name, so a stray shell value is ignored (with one warning).
dc() {
  # (allexport off for dc's own work and restored at each return: under set -a nothing dc sets — the project, the
  # checksums, .env's values it reads — would otherwise go into docker's environment)
  case $- in *a*) set +a; local _dc_ae=1 ;; *) local _dc_ae=0 ;; esac
  local p; p="$(project_name)"
  localgit_sso_ensure 2>/dev/null || true
  if [ -n "${COMPOSE_PROJECT_NAME:-}" ] && [ "$COMPOSE_PROJECT_NAME" != "$p" ] && [ -z "${_DC_PROJECT_WARNED:-}" ]; then
    warn "COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME in your shell is ignored: this checkout is project '$p' (from .env or the default)"
    _DC_PROJECT_WARNED=1
  fi
  if [ "${1:-}" = ps ] && [ "${DEVOS_ADE_PS_VIA_COMPOSE:-0}" != 1 ] && _dc_ps_form "$@"; then
    _dc_ps_fast "$p" "$@"; local _dc_rc=$?; [ "$_dc_ae" = 0 ] || set -a; return "$_dc_rc"
  fi
  # (dc port SERVICE PORT the same way: one docker call; 2 when Compose has to answer it after all)
  if [ "${1:-}" = port ] && [ "${DEVOS_ADE_PS_VIA_COMPOSE:-0}" != 1 ] && [ $# = 3 ]; then
    local _dc_rc=0; _dc_port_fast "$p" "$2" "$3" || _dc_rc=$?
    if [ "$_dc_rc" != 2 ]; then [ "$_dc_ae" = 0 ] || set -a; return "$_dc_rc"; fi
  fi
  # .env as it is now, for this call's get_env (_env_snap: nothing below writes .env; dc ps above reads none)
  local _dc_env_snap=0; ! _env_snap || _dc_env_snap=1
  # (the OS for runtime_profiles and runtime_overlays: one uname a call, not one each)
  local _dc_os=''; ! declare -F rt_os >/dev/null || _dc_os="$(rt_os)"
  # Compose lets shell variables beat --env-file: OpenRouter, Experiential Labs, speech-to-text and the search keys are
  # opt-in via .env only, so an OPENROUTER_*, EXPLABS_*, STT_* or WEBSEARCH_* in your shell never switches them on (or
  # keeps them on after a remove).
  # (A subshell, not `env -u`: same effect on docker's environment, and tests can still stub docker.)
  # The same for AWS: .env decides the key (or none, with AWS_AUTH=instance-role) and the region, never the shell
  # (./stack warns once per command when your shell's key differs: warn_shell_aws_ignored in lib/host.sh).
  local f=() o
  # the portal's docs index (compose.portal-docs.yaml): only where this Docker Compose reads additional_contexts
  if compose_reads_contexts; then f+=(-f "$STACK_DIR/compose.portal-docs.yaml"); fi
  # (the git server's certificate checked in this shell, where localgit_tls_ensure remembers it: compose_overlays runs
  # in a subshell, and finds it checked, as the next calls do. When the check fails, nothing is remembered, and the
  # subshell checks again and decides, as before.)
  ! localgit_overlay_wanted > /dev/null 2>&1 || true
  for o in $(compose_overlays); do
    case "$o" in @projects) f+=(-f "$STATE_DIR/projects/compose.yaml") ;; *) f+=(-f "$STACK_DIR/$o") ;; esac
  done
  # The Code page's container mounts the project folders' public list (compose.code.yaml: the folder, read-only, never
  # created by Docker): there before compose needs it (lib/projects.sh writes its roots.json)
  # (mkdir only when it is not there; the mode is set at every call)
  local v; get_env_into v CODE_ENABLED
  if flag_on "$v"; then { [ -d "$STATE_DIR/projects/public" ] || mkdir -p "$STATE_DIR/projects/public" 2>/dev/null; } && chmod 700 "$STATE_DIR/projects" 2>/dev/null || true; fi
  # The runtime folder the terminal and Chat's sandbox mount (runtime_env_sync): there, and current, before compose needs it
  runtime_env_sync
  # Bedrock speech-to-text: its container is in the "stt" profile (lib/stt.sh), so down/ps/logs include it too.
  get_env_into v STT_PROVIDER
  if [ "${_STT_PROFILE:-}" = 1 ] || [ "$v" = bedrock ]; then f+=(--profile stt); fi
  # The built-in SearXNG (lib/websearch.sh): in the "searxng" profile, on unless WEBSEARCH_SEARXNG_BUILTIN=off
  get_env_into v WEBSEARCH_SEARXNG_BUILTIN
  if [ "${_WS_SEARXNG_PROFILE:-}" = 1 ] || ! flag_off "$v"; then f+=(--profile searxng); fi
  # The built-in git server, Forgejo (lib/localgit.sh): in the "forgejo" profile, on unless LOCALGIT=off
  local lg_off=0 lg_mode=on sso sso_on=false scheme=http llu vlu lmu
  get_env_into v LOCALGIT; ! flag_off "$v" || { lg_off=1; lg_mode=off; }
  if [ "${_LG_PROFILE:-}" = 1 ] || [ "$lg_off" = 0 ]; then f+=(--profile forgejo); fi
  # The runtimes as containers (lib/runtimes.sh, Linux): each in its own profile while this stack installed it
  if declare -F runtime_profiles >/dev/null; then local rp; for rp in $(runtime_profiles); do f+=(--profile "$rp"); done; fi
  # the checksums of the configuration files the services read only at their start (config_sums, below): every compose
  # call passes the same ones, so none recreates a service whose files did not change, and each recreates one whose did
  local policy sums; policy="$(claude_policy)"; sums="$(config_sums "$policy")"
  get_env_into sso LOCALGIT_SSO_HEADER; [ -z "$sso" ] || sso_on=true
  get_env_into v PORTAL_HTTPS; ! flag_on "$v" || scheme=https
  # (the runtimes' users, as their installs wrote them: lib/runtimes.sh)
  _text_of llu "$STATE_DIR/runtimes/llamacpp/user" 65534:65534; _text_of vlu "$STATE_DIR/runtimes/vllm/user" 65534:65534
  _text_of lmu "$STATE_DIR/runtimes/lmstudio/user" 65534:65534
  # The browser terminal too: an exported TERMINAL_WORKSPACE must never decide what the container sees.
  ( unset OPENROUTER_API_KEY OPENROUTER_MODELS OPENROUTER_MAX_MODELS EXPLABS_API_KEY EXPLABS_MODELS STT_PROVIDER STT_API_KEY STT_MODEL OWUI_STT_ENGINE \
      WEBSEARCH_TAVILY_API_KEY WEBSEARCH_BRAVE_API_KEY WEBSEARCH_PERPLEXITY_API_KEY WEBSEARCH_SEARXNG_SECRET WEBSEARCH_SEARXNG_BUILTIN \
      LOCALGIT LOCALGIT_ADMIN_PASSWORD LOCALGIT_READ_TOKEN LOCALGIT_INDEXER LOCALGIT_SSO_HEADER LOCALGIT_SSO_ON LOCALGIT_MIRROR_EGRESS LOCALGIT_MIRROR_HOSTS GIT_HOST GIT_ORIGIN BN_LOCALGIT_MODE BN_LOCALGIT_TLS \
      OWUI_STT_BASE_URL STT_BEDROCK_MODEL COMPOSE_PROFILES \
      AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_REGION_NAME \
      PORTAL_HTTPS TERMINAL_ENABLED TERMINAL_WORKSPACE TERMINAL_EGRESS TERMINAL_EGRESS_ALLOW TERMINAL_EGRESS_DENY TERMINAL_HOST TERMINAL_UID TERMINAL_GID TERMINAL_MEM_LIMIT \
      REMOTE_TERMINAL REMOTE_TERMINAL_HOST CODE_ENABLED CODE_HOST CODE_PROXY_SECRET REMOTE_CODE_HOST PREVIEW_DOMAIN PREVIEW_PROXY_SECRET CODE_ALLOW_BYPASS \
      CODE_AUTO_MODE TERMINAL_AUTO_MODE GIT_GITHUB_CLIENT_ID GIT_GITHUB_APP_SLUG GIT_GITLAB_CLIENT_ID CODE_CLAUDE_PLAN CODE_CHAT_KEY
    # (and the BN_*_SUM of config_sums: only ./stack sets them, never this shell)
    while IFS='=' read -r o p_sum; do [ -z "$o" ] || export "$o=$p_sum"; done <<SUMS
$sums
SUMS
    # Builds without the default provenance attestation (unless your shell says otherwise): with Docker's containerd image
    # store it carries the build's time, so a build all from the cache gave a new image ID — and compose recreated that
    # service, and every step that reads the images ran again, on every update. Images built here are never pushed.
    # which of terminal/managed/*.json the sandbox gets as Claude Code's managed settings (read-only): from .env alone
    TERMINAL_CLAUDE_POLICY="$policy" BN_PROJECTS_PUBLIC="$STATE_DIR/projects/public" BN_RUNTIME_DIR="$STATE_DIR/runtime" \
    LOCALGIT_SSO_HEADER="$sso" LOCALGIT_SSO_ON="$sso_on" \
    BN_TLS_SERVE="$STATE_DIR/tls/serve" BN_LOCAL_SCHEME="$scheme" \
    BN_LOCALGIT_TLS="$STATE_DIR/localgit/tls" BN_LOCALGIT_MODE="$lg_mode" \
    BN_LLAMACPP_DIR="$STATE_DIR/runtimes/llamacpp" BN_LLAMACPP_USER="$llu" \
    BN_VLLM_DIR="$STATE_DIR/runtimes/vllm" BN_VLLM_USER="$vlu" \
    BN_LMSTUDIO_DIR="$STATE_DIR/runtimes/lmstudio" BN_LMSTUDIO_USER="$lmu" \
    BUILDX_NO_DEFAULT_ATTESTATIONS="${BUILDX_NO_DEFAULT_ATTESTATIONS:-1}" \
    DEVOS_ADE_ENV_DISPLAY="$(env_file_display)" COMPOSE_PROJECT_NAME="$p" docker compose -p "$p" --project-directory "$STACK_DIR" -f "$STACK_DIR/compose.yaml" ${f[@]+"${f[@]}"} \
      --env-file "$ENV_FILE" "$@" )
  local _dc_rc=$?; [ "$_dc_ae" = 0 ] || set -a; return "$_dc_rc"
}

# `dc ps` without Compose (JON-972). Compose reads and checks every compose file before it answers (about 0.3 s a call, and a
# setup or an update asks dozens of times); Docker lists the project's containers by the labels Compose gave them, in two
# calls of a few milliseconds. The forms this code uses are answered as Compose prints them: the IDs (-q), the services
# (--services), a --format of .Service, .State, .Health, .ExitCode, .Name and .ID; -a, --status running and service names
# (one-off containers left out, sorted by name). Any other form — or DEVOS_ADE_PS_VIA_COMPOSE=1 — asks Compose. A service
# with no container gives nothing, whether it is stopped or not in this stack (where Compose said "no such service").
# (Checked against Compose on a live stack of 15 containers, healthy, starting, exited and without a health check: the same.)
_dc_ps_form() {   # ps ARGS... -> 0 when _dc_ps_fast answers it as Compose would
  local out='' rest t
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      -a | --all) ;;
      -q | --quiet | -aq | -qa | --services) out=1 ;;
      --status) [ "${2:-}" = running ] || return 1; shift ;;
      --format)
        case "${2:-}" in *'{{'*) ;; *) return 1 ;; esac
        case "$2" in table* | json* | *'\'* | *'|'*) return 1 ;; esac
        rest="$2"; for t in Service State Health ExitCode Name ID; do rest="${rest//"{{.$t}}"/}"; done
        case "$rest" in *'{{'* | *'}}'*) return 1 ;; esac
        out=1; shift ;;
      -*) return 1 ;;
      *) case "$1" in '' | *[!a-z0-9_-]*) return 1 ;; esac ;;
    esac
    shift
  done
  [ -n "$out" ]
}
_dc_ps_fast() {   # PROJECT ps ARGS... (a form _dc_ps_form took)
  local p="$1" all='' quiet='' services='' running='' fmt='' svcs=' ' rows name id svc state status health code line
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      -a | --all) all=1 ;; -q | --quiet) quiet=1 ;; -aq | -qa) all=1; quiet=1 ;; --services) services=1 ;;
      --status) running=1; shift ;; --format) fmt="$2"; shift ;;
      *) svcs="$svcs$1 " ;;
    esac
    shift
  done
  # (one call: the health and the exit code are in Docker's status, "Up 2 minutes (healthy)", "Exited (137) 5 seconds ago")
  rows="$(docker ps -a --no-trunc --filter "label=com.docker.compose.project=$p" --filter label=com.docker.compose.oneoff=False \
    --format '{{.Names}}|{{.ID}}|{{.Label "com.docker.compose.service"}}|{{.State}}|{{.Status}}')" || return 1
  [ -n "$rows" ] || return 0
  while IFS='|' read -r name id svc state status; do
    [ -n "$id" ] || continue
    case "$status" in *'(healthy)'*) health=healthy ;; *'(unhealthy)'*) health=unhealthy ;; *'(health: starting)'*) health=starting ;; *) health='' ;; esac
    case "$status" in 'Exited ('* | 'Restarting ('*) code="${status#*(}"; code="${code%%)*}" ;; *) code=0 ;; esac
    case "$code" in '' | *[!0-9-]*) code=0 ;; esac
    [ "$svcs" = ' ' ] || case "$svcs" in *" $svc "*) ;; *) continue ;; esac
    if [ -n "$running" ]; then [ "$state" = running ] || continue
    elif [ -z "$all" ]; then case "$state" in running | restarting | paused) ;; *) continue ;; esac; fi
    if [ -n "$services" ]; then printf '%s\n' "$svc"
    elif [ -n "$quiet" ]; then printf '%s\n' "$id"
    else
      line="${fmt//"{{.Service}}"/$svc}"; line="${line//"{{.State}}"/$state}"; line="${line//"{{.Health}}"/$health}"
      line="${line//"{{.ExitCode}}"/$code}"; line="${line//"{{.Name}}"/${name#/}}"; line="${line//"{{.ID}}"/$id}"
      printf '%s\n' "$line"
    fi
  done <<ROWS | { if [ -n "$services" ]; then awk '!seen[$0]++'; else cat; fi; }
$(printf '%s\n' "$rows" | LC_ALL=C sort)
ROWS
}
# _dc_port_fast PROJECT SERVICE PORT — `dc port SERVICE PORT` from one docker call: through Compose (dc's preparation of
# its files and Compose's own start) it took a third of a second, and setup asks for three ports (resolve_port: is the
# port in use our own?), JON-972. Compose
# answers with the address and host port its container publishes PORT/tcp on ("127.0.0.1:4000"), status 0; ":0" for a
# port the container only exposes; nothing, status 1, without either (no running container, a port it does not have). Docker's own list says the same:
# "127.0.0.1:4000->4000/tcp, …" (from the same API: with a v4 and a v6 address for the port, the one Compose takes first
# has no fixed order; both are the same host port). Status 2, nothing printed, for what that list may not say as Compose would — a
# service name or port of other characters, more than one container, a range of ports, PORT published on two host
# ports, docker failing — and dc asks Compose. (Checked against Compose on a live stack: tests/e2e/upgrade.sh.)
_dc_port_fast() {
  local rows e hit='' exposed=''
  case "$2" in '' | -* | *[!a-z0-9_-]*) return 2 ;; esac
  case "$3" in '' | 0* | *[!0-9]*) return 2 ;; esac
  rows="$(docker ps --no-trunc --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=$2" \
    --filter label=com.docker.compose.oneoff=False --format '{{.Ports}}' 2>/dev/null)" || return 2
  case "$rows" in *$'\n'*) return 2 ;; esac
  rows="$rows, "
  while [ -n "$rows" ]; do
    e="${rows%%, *}"; rows="${rows#*, }"
    case "$e" in
      *"->$3/tcp") ;;
      *"->"*-*"/tcp") return 2 ;;   # (a published range)
      *"->"*) continue ;;
      "$3/tcp") exposed=1; continue ;;
      *-*"/tcp") return 2 ;;        # (a range only exposed)
      *) continue ;;
    esac
    e="${e%"->$3/tcp"}"
    case "${e##*:}" in '' | *[!0-9]*) return 2 ;; esac
    if [ -z "$hit" ]; then hit="$e"; elif [ "${hit##*:}" != "${e##*:}" ]; then return 2; fi
  done
  # (a port the image exposes but nothing publishes: Compose answers ":0", status 0 — seen on a live stack)
  if [ -z "$hit" ]; then [ -n "$exposed" ] || return 1; printf ':0\n'; return 0; fi
  # (Compose prints the address as Docker's API gives it, "::", where docker ps writes "[::]")
  case "$hit" in '['*']:'*) e="${hit%%]:*}"; hit="${e#[}:${hit##*]:}" ;; esac
  printf '%s\n' "$hit"
}

# --- configuration files read at a service's start: their checksums, for compose's own change detection ---
# Compose recreates a service's container only when the service's configuration (compose files, .env's values) or its
# image changed — never for a mounted file's content. So each file a service reads only when it starts has its
# checksum in that service's environment (compose files: BN_CONFIG_SUM, or SearXNG's BN_SETTINGS_SUM): a file ./stack
# renders again (LiteLLM's config.yaml, SearXNG's settings.yml) or an update brings (the Caddyfile, LiteLLM's hook, the
# sandboxes' managed settings) then changes exactly that service's configuration, and compose recreates it — and only
# it — at the next `up` that includes it. setup and ./stack update rely on that instead of recreating services each time.
#   BN_LITELLM_CONFIG_SUM    litellm           litellm/config.yaml and its hook, bn_hooks.py (the hook reads
#                                              code-models.tsv and web-search.json again by itself when they change)
#   BN_CADDY_CONFIG_SUM      caddy             caddy/Caddyfile and the caddy/*.caddy it imports (Caddy's admin API is off:
#                                              it reads them only at start)
#   BN_GATEWAY_CONFIG_SUM    terminal-gateway  caddy/terminal-gateway.caddy and the localgit-gateway-*.caddy it imports
#   BN_OLLAMA_GATE_CONFIG_SUM  ollama-gate     caddy/ollama-gate.caddy (Linux, while DevOS ADE's Ollama is installed)
#   BN_SEARXNG_SETTINGS_SUM  searxng           searxng/settings.yml (the built-in web search)
#   BN_TERMINAL_POLICY_SUM   terminal          terminal/managed/<policy>.json, Claude Code's managed settings (a mount of
#                                              one file: once git replaced it, a running container no longer sees it)
#   BN_CHAT_POLICY_SUM       subs-chat         terminal/managed/chat.json, the same for Chat's sandbox
# Not here, as each is read again where it is used: the portal's litellm/, catalog/ and .state files, the Code page's
# project list, Tailscale's serve.json (containerboot watches it); postgres/init.sql is read once, by a new database.
# config_sums [POLICY] -> NAME=SUM lines (POLICY: claude_policy's answer, when the caller has it already)
config_sums() {
  local policy="${1:-}" c=() g
  [ -n "$policy" ] || policy="$(claude_policy)"
  for g in "$STACK_DIR"/caddy/*.caddy; do case "${g##*/}" in terminal-gateway.caddy | localgit-gateway-*.caddy | ollama-gate.caddy) ;; *) c+=("${g##*/}") ;; esac; done
  ! _config_sums_one_pass "$policy" ${c[@]+"${c[@]}"} || return 0
  printf 'BN_LITELLM_CONFIG_SUM=%s\n' "$(litellm_compose_sum)"
  printf 'BN_TLS_SUM=%s\n' "$(files_sum "$STATE_DIR/tls/serve" site.pem)"
  printf 'BN_CADDY_CONFIG_SUM=%s\n' "$(files_sum "$STACK_DIR/caddy" Caddyfile ${c[@]+"${c[@]}"})"
  printf 'BN_GATEWAY_CONFIG_SUM=%s\n' "$(files_sum "$STACK_DIR/caddy" terminal-gateway.caddy localgit-gateway-on.caddy localgit-gateway-off.caddy)"
  printf 'BN_OLLAMA_GATE_CONFIG_SUM=%s\n' "$(files_sum "$STACK_DIR/caddy" ollama-gate.caddy)"
  # (as v0.31.0 gave it: the checksum alone, so an update to this version leaves an unchanged SearXNG running)
  g=''; [ ! -f "$STACK_DIR/searxng/settings.yml" ] || g="$(cksum < "$STACK_DIR/searxng/settings.yml" | awk '{ print $1 }')"
  printf 'BN_SEARXNG_SETTINGS_SUM=%s\n' "$g"
  printf 'BN_TERMINAL_POLICY_SUM=%s\n' "$(files_sum "$STACK_DIR/terminal/managed" "$policy.json")"
  printf 'BN_CHAT_POLICY_SUM=%s\n' "$(files_sum "$STACK_DIR/terminal/managed" chat.json)"
}
# _config_sums_one_pass POLICY CADDY_IMPORT... -> config_sums' lines, the very same sums, from two cksum runs: one over
# every file of every line, then one over each line's "CRC BYTES NAME" lines (what each files_sum's two cksums are
# given; seven files_sum made some 35 processes a dc call, and an update makes some 35 dc calls: JON-972). Only cksum's
# numbers are used, in order. Status 1, with nothing printed, where it could not be sure of the same sums: a file there
# but not readable (files_sum leaves its line out), a backslash, newline or carriage return in a path (a cksum may
# escape it), a name that starts with "-" (GNU's cksum reads it as options there, wherever it is), a sum missing (a file
# gone meanwhile). config_sums then takes them one at a time, as before.
_config_sums_one_pass() {
  local policy="$1" f=() g=() nm=() out a b i=0 t=('' '' '' '' '' '' '' '') sum=() sx=''
  shift
  # (the lines, in config_sums' order: 0 LiteLLM, 1 TLS, 2 Caddy, 3 the gateway, 4 Ollama's gate, 5 SearXNG (the file's
  # CRC alone), 6 the terminal's policy, 7 Chat's)
  _cs_files 0 "$STACK_DIR/litellm" config.yaml bn_hooks.py || return 1
  _cs_files 1 "$STATE_DIR/tls/serve" site.pem || return 1
  _cs_files 2 "$STACK_DIR/caddy" Caddyfile "$@" || return 1
  _cs_files 3 "$STACK_DIR/caddy" terminal-gateway.caddy localgit-gateway-on.caddy localgit-gateway-off.caddy || return 1
  _cs_files 4 "$STACK_DIR/caddy" ollama-gate.caddy || return 1
  _cs_files 5 "$STACK_DIR/searxng" settings.yml || return 1
  _cs_files 6 "$STACK_DIR/terminal/managed" "$policy.json" || return 1
  _cs_files 7 "$STACK_DIR/terminal/managed" chat.json || return 1
  if [ ${#f[@]} -gt 0 ]; then
    out="$(cksum -- "${f[@]}" 2>/dev/null)" || return 1
    while IFS=' ' read -r a b _; do
      [ "$i" -lt ${#f[@]} ] || return 1
      if [ "${g[$i]}" = 5 ]; then sx="$a"; else t[${g[$i]}]="${t[${g[$i]}]}$a $b ${nm[$i]}"$'\n'; fi
      i=$((i + 1))
    done <<< "$out"
    [ "$i" = ${#f[@]} ] || return 1
  fi
  # (each line's text from a here-string, which the shell writes itself, not a process each: seven fewer a dc call. A
  # line's text ends in its one newline, which the here-string gives back; an empty one's sum is not used, below.)
  out="$(cksum /dev/fd/3 /dev/fd/4 /dev/fd/5 /dev/fd/6 /dev/fd/7 /dev/fd/8 /dev/fd/9 2>/dev/null 3<<< "${t[0]%$'\n'}" \
    4<<< "${t[1]%$'\n'}" 5<<< "${t[2]%$'\n'}" 6<<< "${t[3]%$'\n'}" 7<<< "${t[4]%$'\n'}" 8<<< "${t[6]%$'\n'}" 9<<< "${t[7]%$'\n'}")" || return 1
  while IFS=' ' read -r a b _; do sum+=("$a-$b"); done <<< "$out"
  [ ${#sum[@]} = 7 ] || return 1
  # (a line none of whose files is there: nothing, as files_sum gives)
  for i in 0 1 2 3 4; do [ -n "${t[$i]}" ] || sum[i]=''; done
  [ -n "${t[6]}" ] || sum[5]=''
  [ -n "${t[7]}" ] || sum[6]=''
  printf 'BN_LITELLM_CONFIG_SUM=%s\n' "$(_litellm_as_composed "${sum[0]}")"
  printf 'BN_TLS_SUM=%s\nBN_CADDY_CONFIG_SUM=%s\nBN_GATEWAY_CONFIG_SUM=%s\nBN_OLLAMA_GATE_CONFIG_SUM=%s\n' "${sum[1]}" "${sum[2]}" "${sum[3]}" "${sum[4]}"
  printf 'BN_SEARXNG_SETTINGS_SUM=%s\nBN_TERMINAL_POLICY_SUM=%s\nBN_CHAT_POLICY_SUM=%s\n' "$sx" "${sum[5]}" "${sum[6]}"
}
# _cs_files LINE DIR NAME... — DIR's files NAME… that are there, onto _config_sums_one_pass's f, g and nm; status 1 for
# one it cannot vouch for (above)
_cs_files() {
  local k="$1" d="$2" x
  shift 2
  for x in "$@"; do
    [ -f "$d/$x" ] || continue
    [ -r "$d/$x" ] || return 1
    case "$d/$x" in *\\* | *$'\n'* | *$'\r'*) return 1 ;; esac
    case "$x" in -*) return 1 ;; esac
    f+=("$d/$x"); g+=("$k"); nm+=("$x")
  done
  return 0
}
# LiteLLM's model list changes without a restart (lib/litellm_live.sh): once it has taken a config.yaml live, that
# file is what it serves although it did not start with it. litellm_live_sum_file then holds "SUM BASE": the checksum of
# that config.yaml (with its hook) and the BN_CONFIG_SUM of the container that took it. While config.yaml is still
# that one, BN_LITELLM_CONFIG_SUM stays BASE: Compose recreates LiteLLM for a config it does not serve yet, never for one
# it was given live. Any other config.yaml (rendered and not given to it live) has its own checksum again.
litellm_live_sum_file() { printf '%s\n' "$STATE_DIR/litellm-live.sum"; }
litellm_config_sum_now() { files_sum "$STACK_DIR/litellm" config.yaml bn_hooks.py; }
litellm_compose_sum() { _litellm_as_composed "$(litellm_config_sum_now)"; }
# _litellm_as_composed SUM -> SUM, or the BASE litellm_live_sum_file gives it while SUM is the config it took live
_litellm_as_composed() {
  local s="$1" live='' base=''
  [ ! -r "$(litellm_live_sum_file)" ] || read -r live base < "$(litellm_live_sum_file)" 2>/dev/null || true
  if [ -n "$s" ] && [ "$live" = "$s" ] && [ -n "$base" ]; then s="$base"; fi
  printf '%s\n' "$s"
}
# files_sum DIR NAME... -> "CRC-BYTES" (cksum) of the names and contents of DIR's files NAME… that exist, in the order
# given; nothing when none exists
files_sum() {
  local d="$1" n=() x
  shift
  for x in "$@"; do [ ! -f "$d/$x" ] || n+=("$x"); done
  [ ${#n[@]} -gt 0 ] || return 0
  ( cd "$d" && cksum "${n[@]}" 2>/dev/null ) | cksum | awk '{ print $1 "-" $2 }'
}

# SETUP_BUILT — the images setup built side by side in this command (lib/commands.sh setup_build_images: " portal
# shared-mcp … "): each one's own step takes it as it is. built_now SERVICE -> 0 for those.
SETUP_BUILT=''; _OWUI_TRY=''
built_now() { case "$SETUP_BUILT" in *" $1 "*) return 0 ;; esac; return 1; }

# up_services [OPTION...] SERVICE... — `dc up -d --wait` of the SERVICEs in one compose call: compose starts each as
# soon as what it depends on is up (side by side where nothing is between them), and recreates a container only where
# its image or its configuration changed — with config_sums (above), the files it reads at its start too. The
# others keep running, untouched. setup and ./stack update bring the stack up through here, never with --force-recreate.
# One exception: a listed container that runs unhealthy is recreated all the same (up --wait would only wait on it).
# And when that call would change nothing (_up_unchanged), there is none: compose takes 1 to 5 s to find that out — it
# reads every compose file and asks Docker about each service — and an update makes several of these calls (JON-972).
# DEVOS_ADE_UP_ALWAYS=1 makes the call every time.
up_services() {
  local a opts=() svcs=() sick
  for a in "$@"; do case "$a" in -*) opts+=("$a") ;; *) svcs+=("$a") ;; esac; done
  sick="$(dc ps --format '{{.Service}} {{.Health}}' "${svcs[@]}" 2>/dev/null | awk '$2 == "unhealthy" { printf "%s ", $1 }' || true)"
  # shellcheck disable=SC2086  # (a service a word)
  [ -z "$sick" ] || dc up -d --no-deps --force-recreate $sick || return
  if [ "${DEVOS_ADE_UP_ALWAYS:-0}" = 1 ]; then dc up -d --wait ${opts[@]+"${opts[@]}"} "${svcs[@]}"; return; fi
  _UP_MODEL=''   # (the configuration's checksum _up_unchanged found, for _up_converged)
  if [ -z "$sick" ] && _up_unchanged "$@"; then return 0; fi
  dc up -d --wait ${opts[@]+"${opts[@]}"} "${svcs[@]}" || return
  _up_converged "$*"
}

# _up_unchanged [--no-deps] SERVICE... -> 0 when `dc up -d --wait` of them would change nothing, by compose's own
# comparisons, from what Docker and compose's configuration say now:
#   each SERVICE has one container, running, and not unhealthy or still starting (what --wait waits for); without
#     --no-deps (compose would bring up what they depend on too), every service of the stack — or, for one not listed,
#     exited 0 (a one-shot, rustfs-init). (Compose's com.docker.compose.depends_on label cannot say which: a container
#     created with --no-deps has it empty.)
#   their configuration's hash is the one their container has (`dc config --hash`: what `up` compares to its
#     com.docker.compose.config-hash label), and their image the one their image's name gives now (a rebuilt one: a new ID);
#   the rest of the configuration (networks, volumes…: _up_model) and the stack's networks are the ones the last `up` of
#     these same arguments went through with (_up_converged). A network compose made again since has a new ID.
# Anything else, or anything it cannot read: 1, and compose decides. It leaves _UP_MODEL for _up_converged.
_up_unchanged() {
  local a nodeps='' listed=' ' key="$*" rec="$STATE_DIR/up-converged" p rows ids t hashes imgs now odd
  _UP_MODEL=''
  for a in "$@"; do case "$a" in --no-deps) nodeps=1 ;; -*) _up_why "$key" "an option it does not read: $a"; return 1 ;; *) listed="$listed$a " ;; esac; done
  [ "$listed" != ' ' ] && grep -qxF -- "$key" "$rec" 2>/dev/null || { _up_why "$key" "no up of these arguments since the configuration or the networks changed"; return 1; }
  p="$(project_name)"
  rows="$(docker ps -a --no-trunc --filter "label=com.docker.compose.project=$p" --filter label=com.docker.compose.oneoff=False \
    --format '{{.Label "com.docker.compose.service"}}|{{.ID}}|{{.State}}|{{.Status}}|{{.Label "com.docker.compose.config-hash"}}')" || return 1
  # what runs (the IDs of the containers whose images to compare)
  ids="$(ROWS="$rows" LISTED="$listed" NODEPS="$nodeps" awk 'BEGIN {
    n = split(ENVIRON["ROWS"], r, "\n")
    for (i = 1; i <= n; i++) {
      if (split(r[i], f, "|") < 5) continue
      s = f[1]; count[s]++; mine = index(ENVIRON["LISTED"], " " s " ") > 0
      up = f[3] == "running" && f[4] !~ /\((unhealthy|health: starting)\)/
      if (mine && !up) exit 1
      if (ENVIRON["NODEPS"] == "") { if (!up && !(f[3] == "exited" && f[4] ~ /^Exited \(0\)/)) exit 1 } else if (!mine) continue
      print f[2]
    }
    n = split(ENVIRON["LISTED"], l, " ")
    for (i = 1; i <= n; i++) if (count[l[i]] != 1) exit 1
  }')" || { _up_why "$key" "a container not running, not healthy yet, missing or doubled"; return 1; }
  # the configuration: its services' hashes, and the rest of it, side by side (each reads every compose file)
  t="$(mktemp "${TMPDIR:-/tmp}/bn-up.XXXXXX")" || return 1
  _up_model > "$t" 2>/dev/null & a=$!
  hashes="$(dc config --hash '*' 2>/dev/null)" || hashes=''
  if wait "$a"; then _UP_MODEL="$(cat "$t")"; fi
  rm -f "$t"
  [ -n "$hashes" ] && [ -n "$_UP_MODEL" ] || { _up_why "$key" "compose's configuration could not be read"; return 1; }
  HASHES="$hashes" ROWS="$rows" LISTED="$listed" NODEPS="$nodeps" awk 'BEGIN {
    n = split(ENVIRON["HASHES"], h, "\n")
    for (i = 1; i <= n; i++) if (split(h[i], f, " ") == 2) want[f[1]] = f[2]
    n = split(ENVIRON["ROWS"], r, "\n")
    for (i = 1; i <= n; i++) if (split(r[i], f, "|") >= 5) { count[f[1]]++; have[f[1]] = f[5] }
    n = split(ENVIRON["LISTED"], l, " ")
    for (i = 1; i <= n; i++) if (!(l[i] in want) || want[l[i]] != have[l[i]]) exit 1
    if (ENVIRON["NODEPS"] == "") for (s in want) if (count[s] != 1 || want[s] != have[s]) exit 1
  }' || { _up_why "$key" "a service's configuration hash is not its container's"; return 1; }
  [ "$(head -n 1 "$rec")" = "$_UP_MODEL $(_up_nets "$p")" ] || { _up_why "$key" "the configuration besides the services, or the networks, changed"; return 1; }
  # the images: each container's, and the one its image's name gives now
  # shellcheck disable=SC2086  # (IDs: a word each)
  imgs="$(docker container inspect --format '{{.Image}} {{.Config.Image}}' $ids)" && [ -n "$imgs" ] || { _up_why "$key" "the containers could not be read"; return 1; }
  # shellcheck disable=SC2046  # (image names: a word each)
  now="$(docker image inspect --format '{{.Id}}' $(printf '%s\n' "$imgs" | awk '!seen[$2]++ { print $2 }'))" || { _up_why "$key" "an image could not be read"; return 1; }
  # (the first container whose image is not the one its image's name gives now: its image name and both IDs, for the trace)
  odd="$(IMGS="$imgs" NOW="$now" awk 'BEGIN {
    n = split(ENVIRON["IMGS"], c, "\n"); split(ENVIRON["NOW"], d, "\n"); k = 0
    for (i = 1; i <= n; i++) { split(c[i], f, " "); if (!(f[2] in id)) id[f[2]] = d[++k] }
    for (i = 1; i <= n; i++) { split(c[i], f, " "); if (f[1] == "" || f[1] != id[f[2]]) { print f[2] " runs " substr(f[1], 8, 12) ", the name gives " substr(id[f[2]], 8, 12); exit } }
  }')" || odd="the images could not be compared"
  [ -z "$odd" ] || { _up_why "$key" "a container's image is not the one its name gives now: $odd"; return 1; }
}
# _up_why KEY REASON — with the update's trace on (lib/steps.sh upd_prof_begin), why up_services made its compose call after all:
# a line in trace/calls.tsv ("0  up-changed  KEY: REASON"). Service and image names and IDs only, never a value.
_up_why() {
  [ -n "${_UPD_PROF:-}" ] || return 0
  printf '0\tup-changed\t%s: %s\t%s\n' "$1" "$(printf '%s' "$2" | LC_ALL=C tr -c ' -~' ' ' | cut -c1-200)" "$(( $(_ms_now) - ${_UPD_PROF_T0:-0} ))" >> "$_UPD_PROF" 2>/dev/null || true
}
# _up_model -> a checksum of the stack's compose configuration other than its services (networks, volumes…: what a
# service's hash leaves out), as `dc config` gives it
_up_model() {
  local m
  m="$(dc config 2>/dev/null)" && [ -n "$m" ] || return 1
  printf '%s\n' "$m" | awk '/^[^ ]/ { s = $0 == "services:" } !s' | cksum | awk '{ print $1 "-" $2 }'
}
# _up_nets PROJECT -> a checksum of the IDs of the stack's networks
_up_nets() { docker network ls -q --no-trunc --filter "label=com.docker.compose.project=$1" | LC_ALL=C sort | cksum | awk '{ print $1 "-" $2 }'; }
# _up_converged KEY — a `dc up` of up_services' arguments KEY went through: KEY in $STATE_DIR/up-converged, under the
# configuration (_up_model) and the networks it went through with. Another configuration or other networks: KEY alone.
_up_converged() {
  local rec="$STATE_DIR/up-converged" head t
  [ -n "${_UP_MODEL:-}" ] || _UP_MODEL="$(_up_model)" || return 0
  head="$_UP_MODEL $(_up_nets "$(project_name)")"
  mkdir -p "$STATE_DIR" && t="$(mktemp "$rec.XXXXXX")" || return 0
  if { echo "$head"; if [ "$(head -n 1 "$rec" 2>/dev/null)" = "$head" ]; then tail -n +2 "$rec" | grep -vxF -- "$1"; fi; echo "$1"; } > "$t"; then
    mv -f "$t" "$rec"
  else rm -f "$t"; fi
}

# compose_contexts_ok VERSION -> 0 for a Docker Compose version (2.40.3-desktop.1, v2.17.0) that reads a service's
# build.additional_contexts: 2.17 or newer. Anything unreadable counts as older.
compose_contexts_ok() {
  local v="${1#v}" maj min
  maj="${v%%.*}"; v="${v#*.}"; min="${v%%.*}"; min="${min%%[!0-9]*}"
  case "$maj" in '' | *[!0-9]*) return 1 ;; esac
  case "$min" in '' | *[!0-9]*) return 1 ;; esac
  [ "$maj" -gt 2 ] || { [ "$maj" -eq 2 ] && [ "$min" -ge 17 ]; }
}

# compose_version_ge VERSION MAJ MIN PATCH -> 0 for a Docker Compose version (2.40.3-desktop.1, v2.24.4,
# 2.24.6+ds1-0ubuntu1) at least MAJ.MIN.PATCH. Anything unreadable counts as older.
compose_version_ge() {
  local v="${1#v}" a b c
  a="${v%%.*}"; v="${v#*.}"; [ "$v" != "$1" ] || return 1
  b="${v%%.*}"; c=0
  case "$v" in *.*) c="${v#*.}"; c="${c%%[!0-9]*}" ;; esac
  b="${b%%[!0-9]*}"
  case "$a" in '' | *[!0-9]*) return 1 ;; esac
  case "$b" in '' | *[!0-9]*) return 1 ;; esac
  [ -n "$c" ] || c=0
  [ "$a" -gt "$2" ] && return 0; [ "$a" -lt "$2" ] && return 1
  [ "$b" -gt "$3" ] && return 0; [ "$b" -lt "$3" ] && return 1
  [ "$c" -ge "$4" ]
}

# compose_overrides_ok -> 0 when this machine's Docker Compose reads the !override and !reset tags of the compose files
# (2.24.4 or newer: Chat's sandbox's network, remote access under your own domain); DEVOS_ADE_COMPOSE_OVERRIDES=1|0
# decides instead (tests/run.sh sets 1). _BN_COMPOSE_VERSION keeps the version for the message.
compose_overrides_ok() {
  case "${DEVOS_ADE_COMPOSE_OVERRIDES:-}" in 0) return 1 ;; 1) return 0 ;; esac
  [ -n "${_BN_COMPOSE_VERSION:-}" ] || _BN_COMPOSE_VERSION="$(docker compose version --short 2>/dev/null || true)"
  compose_version_ge "$_BN_COMPOSE_VERSION" 2 24 4
}
compose_too_old() {
  printf 'Docker Compose %s is older than 2.24.4, which %s needs (its compose files use !override and !reset): update Docker Desktop (on Linux, the docker-compose-plugin) and run this again' \
    "${_BN_COMPOSE_VERSION:-(this one)}" "$PRODUCT_NAME"
}

# compose_reads_contexts -> 0 when this machine's Docker Compose reads build.additional_contexts, which the portal's
# docs index needs (compose.portal-docs.yaml). Asked once per command (./stack asks before anything else; the answer
# is exported to the commands it runs); DEVOS_ADE_COMPOSE_CONTEXTS=1|0 decides instead (tests/run.sh sets 0).
# _BN_COMPOSE_VERSION keeps the version for the message of an older one.
compose_reads_contexts() {
  case "${DEVOS_ADE_COMPOSE_CONTEXTS:-}" in 0) return 1 ;; 1) return 0 ;; esac
  if [ -z "${_BN_COMPOSE_CTX:-}" ]; then
    _BN_COMPOSE_VERSION="$(docker compose version --short 2>/dev/null || true)"
    _BN_COMPOSE_CTX=no
    if compose_contexts_ok "$_BN_COMPOSE_VERSION"; then _BN_COMPOSE_CTX=yes; fi
    export _BN_COMPOSE_CTX _BN_COMPOSE_VERSION
  fi
  [ "$_BN_COMPOSE_CTX" = yes ]
}

# --- the built-in git server (lib/localgit.sh has the rest) ---
# localgit_mirror_wanted -> 0 while the git server has a mirror to reach (compose.localgit-mirror.yaml: a network of its own to the
# internet, limited to the mirrors' host names): it is on, and ./stack's record (reconciled with the server's own mirrors) has hosts
localgit_mirror_wanted() {
  local v; localgit_on || return 1
  get_env_into v LOCALGIT_MIRROR_EGRESS; flag_on "$v" || return 1
  get_env_into v LOCALGIT_MIRROR_HOSTS; [ -n "$v" ]
}
# localgit_on -> 0 while the built-in git server is on: LOCALGIT anything but off (blank = on, the default)
localgit_on() { local v; get_env_into v LOCALGIT; ! flag_off "$v"; }
# localgit_overlay_wanted -> 0 while the sandbox's gateway should also serve it (compose.localgit.yaml): it is on, and so is
# the terminal (the sandbox's gateway exists then) — and its certificate is there
localgit_overlay_wanted() {
  local v; localgit_on || return 1
  get_env_into v TERMINAL_ENABLED; flag_on "$v" || return 1
  get_env_into v TERMINAL_WORKSPACE; [ -n "$v" ] && localgit_tls_ensure
}
localgit_tls_dir() { printf '%s/localgit/tls\n' "$STATE_DIR"; }

# localgit_tls_ensure -> 0 with a certificate for the name "gateway" in .state/localgit/tls (tls.crt, tls.key): made once, made
# again a month before it ends. World-readable files in a folder of 755: the gateway's user (the terminal's) is not yours on
# Linux, and what they protect is the sandbox's git to one internal service, whose CA (this very certificate) only the code
# container hands to git. A self-signed certificate that is its own CA (basicConstraints CA:TRUE): git trusts exactly it.
localgit_tls_ensure() {
  local d crt key cfg rc=0
  d="$(localgit_tls_dir)"; crt="$d/tls.crt"; key="$d/tls.key"
  ! _lg_tls_checked "$d" || return 0
  if [ -s "$crt" ] && [ -s "$key" ] && openssl x509 -in "$crt" -noout -checkend 2592000 >/dev/null 2>&1; then
    localgit_ca_publish || return $?
    _lg_tls_mark "$d"; return 0
  fi
  command -v openssl >/dev/null 2>&1 || return 1
  mkdir -p "$d" 2>/dev/null || return 1
  cfg="$(mktemp)" || return 1
  cat > "$cfg" <<'EOF'
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = gateway
[v3]
subjectAltName = DNS:gateway
basicConstraints = critical,CA:TRUE
keyUsage = critical,digitalSignature,keyCertSign
extendedKeyUsage = serverAuth
EOF
  if openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -config "$cfg" \
      -keyout "$key.new" -out "$crt.new" >/dev/null 2>&1; then
    chmod 644 "$key.new" "$crt.new"; chmod 755 "$d" "$STATE_DIR/localgit" 2>/dev/null || true
    mv "$key.new" "$key" && mv "$crt.new" "$crt" || rc=1
  else rc=1; rm -f "$key.new" "$crt.new"; fi
  rm -f "$cfg"
  [ "$rc" = 0 ] && { localgit_ca_publish || rc=1; }
  [ "$rc" != 0 ] || _lg_tls_mark "$d"
  return "$rc"
}
# _lg_tls_checked DIR -> 0 when this shell found DIR's certificate good (a month or more left) and published it within
# the hour, and the certificate and its published copy are still that very text (the key still there): localgit_tls_ensure
# then runs no openssl and no cmp (a certificate that comes within a month of its end meanwhile is made again up to an
# hour later). dc asks for it at every compose call, some 35 an update (JON-972). bash's read
# compares the text, not a file's time (bash 3.2's are whole seconds). _LG_TLS_OK: "DIR SECONDS" of that check;
# _LG_TLS_CRT: the certificate's text then (no secret: the key is never read).
_LG_TLS_OK=''; _LG_TLS_CRT=''
_lg_tls_checked() {
  local d="$1" t c='' a=''
  case "$_LG_TLS_OK" in "$d "*) t="${_LG_TLS_OK##* }" ;; *) return 1 ;; esac
  # (SECONDS set back by someone, as lib/helper.sh does: no longer within the hour)
  t=$((SECONDS - t)); [ "$t" -ge 0 ] && [ "$t" -lt 3600 ] && [ -s "$d/tls.key" ] || return 1
  IFS= read -r -d '' c 2>/dev/null < "$d/tls.crt" || true
  IFS= read -r -d '' a 2>/dev/null < "$d/ca/tls.crt" || true
  [ -n "$c" ] && [ "$c" = "$_LG_TLS_CRT" ] && [ "$a" = "$c" ]
}
# _lg_tls_mark DIR — what _lg_tls_checked asks for: DIR's certificate, as it is now, good and published
_lg_tls_mark() {
  local c=''
  IFS= read -r -d '' c 2>/dev/null < "$1/tls.crt" || true
  _LG_TLS_OK="$1 $SECONDS"; _LG_TLS_CRT="$c"
}

# localgit_ca_publish -> 0 with the certificate (never the key) copied to .state/localgit/tls/ca/tls.crt: the one folder the
# sandbox gets (compose.localgit.yaml, read-only), because its git trusts that certificate for the name gateway:8093 alone
# (terminal/gitconfig) — the folder above it also holds the key the gateway serves with, which the sandbox never sees.
localgit_ca_publish() {
  local d ca; d="$(localgit_tls_dir)"; ca="$d/ca"
  [ -s "$d/tls.crt" ] || return 1
  cmp -s "$d/tls.crt" "$ca/tls.crt" 2>/dev/null && return 0
  mkdir -p "$ca" 2>/dev/null || return 1
  cp "$d/tls.crt" "$ca/tls.crt.new" && chmod 644 "$ca/tls.crt.new" && chmod 755 "$ca" && mv "$ca/tls.crt.new" "$ca/tls.crt" || { rm -f "$ca/tls.crt.new"; return 1; }
}

# compose_overlays -> extra compose files for this checkout: remote access (REMOTE_MODE in .env, lib/remote.sh)
# adds the Tailscale sidecar, and own-domain mode also the Caddy build with a DNS plugin; the browser terminal
# (TERMINAL_ENABLED=true, lib/terminal.sh) its container, and its way out to the internet (TERMINAL_EGRESS, read by
# egress_mode below): the egress proxy (internet, the default), the sandbox on the internet itself
# (host) or none (off); the Code page (CODE_ENABLED=true, lib/code.sh) its container, only together with the terminal
# (its sandbox). The project folders' generated file (.state/projects/compose.yaml, lib/projects.sh) comes after the
# terminal's (@projects).
compose_overlays() {
  local v em   # (.env's values, read by get_env_into: no subshell while dc's snapshot is in effect)
  if [ "${REMOTE_DEGRADED:-0}" != 1 ]; then   # remote network unusable this run (lib/remote.sh remote_net_preflight)
    get_env_into v REMOTE_MODE
    case "$v" in
      tailscale) echo compose.tailscale.yaml ;;
      domain) echo compose.tailscale.yaml compose.domain.yaml ;;
    esac
  fi
  # (Without a folder in TERMINAL_WORKSPACE compose could not even read that file: it is left out, and ./stack up
  # says why — lib/terminal.sh terminal_up_hook.)
  get_env_into v TERMINAL_ENABLED
  if flag_on "$v" && { get_env_into v TERMINAL_WORKSPACE; [ -n "$v" ]; }; then
    echo compose.terminal.yaml
    # the project folders of this computer (lib/projects.sh generates it while there are any): @projects is
    # .state/projects/compose.yaml for dc (a word: a checkout's path may have spaces)
    [ ! -f "$STATE_DIR/projects/compose.yaml" ] || echo @projects
    get_env_into v TERMINAL_EGRESS; em="$(egress_mode "$v")"
    case "$em" in
      internet) echo compose.terminal-proxy.yaml ;;
      host) echo compose.terminal-egress.yaml ;;
    esac
    # the built-in git server as the sandbox's git host: the gateway's TLS listener (lib/localgit.sh)
    ! localgit_overlay_wanted || echo compose.localgit.yaml
    get_env_into v CODE_ENABLED
    if flag_on "$v"; then
      echo compose.code.yaml
      # (Chat's sandbox's way out: the terminal's proxy; with the direct one, a proxy of its own; none with none —
      # compose.code.yaml subs-chat)
      case "$em" in
        internet) echo compose.code-proxy.yaml ;;
        host) echo compose.code-egress.yaml ;;
        *) echo compose.code-offline.yaml ;;
      esac
    fi
  fi
  # the portal over HTTPS (lib/tls.sh): Caddy's certificate, once ./stack https on made it
  ! declare -F https_overlay_wanted >/dev/null || ! https_overlay_wanted || echo compose.https.yaml
  # (independent of the terminal: the git server alone, while it has a mirror)
  ! localgit_mirror_wanted || echo compose.localgit-mirror.yaml
  # the runtimes' GPUs (lib/runtimes.sh: Ollama's, llama.cpp's and vLLM's containers with the NVIDIA runtime)
  ! declare -F runtime_overlays >/dev/null || runtime_overlays
  return 0
}

# flag_on VALUE / flag_off VALUE -> 0 for true|1|yes|on / false|0|no|off, in any case (the portal reads its
# switches the same way: portal/portal/config.py _on)
_flag() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]'; }
# flag_on, flag_off and egress_mode read a value as _flag does, without its pipe of two programs (dc reads a dozen
# switches a call; JON-972), when the value is made of ASCII letters, digits, _ and ASCII's six spaces only (_FLAG_PLAIN):
# they then ask whether it is one of a few ASCII words, in any case, once those spaces are out, as tr does in any locale
# (no word has an i, which a Turkish locale lowercases otherwise). Any other value goes through _flag as before: in a UTF-8
# locale tr's [:space:] also takes in a no-break or an ideographic space, so "on" with one after it was on.
_FLAG_WS=$' \t\n\v\f\r'
_FLAG_PLAIN="$_ENV_KEY_CHARS$_FLAG_WS"
flag_on() {
  case "$1" in *[!$_FLAG_PLAIN]*) case "$(_flag "$1")" in true | 1 | yes | on) return 0 ;; esac; return 1 ;; esac
  case "${1//[$_FLAG_WS]/}" in [Tt][Rr][Uu][Ee] | 1 | [Yy][Ee][Ss] | [Oo][Nn]) return 0 ;; esac; return 1
}
# auto_reviewer_text -> what Claude Code's auto mode reviewer runs on here and about what it costs: the stack's Haiku
# while it is a Claude Haiku (CLAUDE_CODE_AUTO_MODE_MODEL: terminal/bin/bn-coded.mjs reviewerModel, both devos-claude
# wrappers), else Sonnet 5.5 (Claude Code's claude-sonnet-5, the catalog's alias)
auto_reviewer_text() {
  local h; h="$(get_env CLAUDE_BEDROCK_HAIKU_MODEL)"
  case "$h" in
    claude-haiku-*) printf '%s; ~$0.006 per 5 minutes in use\n' "$h" ;;
    *) printf 'Sonnet 5.5; ~$0.13 per 5 minutes in use\n' ;;
  esac
}
flag_off() {
  case "$1" in *[!$_FLAG_PLAIN]*) case "$(_flag "$1")" in false | 0 | no | off) return 0 ;; esac; return 1 ;; esac
  case "${1//[$_FLAG_WS]/}" in [Ff][Aa][Ll][Ss][Ee] | 0 | [Nn][Oo] | [Oo][Ff][Ff]) return 0 ;; esac; return 1
}

# egress_mode VALUE -> internet | host | off: TERMINAL_EGRESS as the stack reads it (portal/portal/settings.py
# egress_mode and code/server/main.mjs read it the same way). internet, the default (blank, and the old on values:
# true/1/yes/on, which meant the internet): through the egress proxy, public addresses only; host: the sandbox on the
# internet itself, this computer's services and your network included (how v0.10.0 and earlier always did it); off
# (false/0/no/off): neither. Anything else reads as the default (lib/terminal.sh terminal_flag_warnings says so).
egress_mode() {
  case "$1" in
    *[!$_FLAG_PLAIN]*) case "$(_flag "$1")" in host) echo host ;; false | 0 | no | off) echo off ;; *) echo internet ;; esac; return 0 ;;
  esac
  case "${1//[$_FLAG_WS]/}" in
    [Hh][Oo][Ss][Tt]) echo host ;;
    [Ff][Aa][Ll][Ss][Ee] | 0 | [Nn][Oo] | [Oo][Ff][Ff]) echo off ;;
    *) echo internet ;;
  esac
}

# valid_gemini_project VALUE: Google's rule for a Cloud project ID (6-30 characters, lowercase letters, digits and
# hyphens, a letter first, no hyphen last); blank = not set (JON-1663)
valid_gemini_project() { [ -z "$1" ] || [[ $1 =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; }

# The runtime folder (.state/runtime, mode 755): files ./stack writes for the terminal's and Chat's sandboxes to read
# while they run, mounted read-only into both (compose.terminal.yaml, compose.code.yaml subs-chat) — so a setting reaches
# a session started after it with nothing recreated and no shell ended. Only the folder is mounted (a file renamed into
# it shows at once), never created by Docker. Today: gemini-project, GEMINI_CODE_ASSIST_PROJECT's value, which
# terminal/bin/gemini hands to Gemini CLI as GOOGLE_CLOUD_PROJECT at each start (Terminal, Code page, Chat). Absent = not set.
runtime_dir() { printf '%s/runtime\n' "$STATE_DIR"; }
# runtime_env_sync: the folder there, its files as .env says (a value that is not a project ID counts as not set). Written only
# when it changed (a temporary file renamed into place: a reader sees the old whole file or the new one). Quiet, 0 even where the state folder cannot be written (compose then fails on the mount, saying so).
runtime_env_sync() {
  local d f v cur='' tmp; d="$(runtime_dir)"; f="$d/gemini-project"
  # (no program runs while nothing changed: dc calls this, and an update makes dozens of calls)
  [ -d "$d" ] || { mkdir -p "$d" 2>/dev/null && chmod 755 "$d" 2>/dev/null; } || return 0
  get_env_into v GEMINI_CODE_ASSIST_PROJECT
  valid_gemini_project "$v" || v=''
  if [ -z "$v" ]; then
    if [ -e "$f" ] || [ -L "$f" ]; then rm -f "$f" 2>/dev/null || true; fi
    return 0
  fi
  [ ! -f "$f" ] || [ -L "$f" ] || _text_of cur "$f" ''
  [ "$cur" != "$v" ] || [ -L "$f" ] || return 0
  chmod 755 "$d" 2>/dev/null || true
  tmp="$(mktemp "$d/.gemini-project.XXXXXX" 2>/dev/null)" || return 0
  printf '%s\n' "$v" > "$tmp" && chmod 644 "$tmp" && mv -f "$tmp" "$f" || rm -f "$tmp"
  return 0
}

# claude_policy -> off | code-auto | on: the browser terminal's Claude Code managed settings, terminal/managed/<it>.json,
# from the two auto mode switches in .env (compose.terminal.yaml mounts that file read-only; managed settings outrank
# every other tier, so the sandbox never chooses or writes them):
#   off        both switches off: auto mode off for every claude in the sandbox
#   on         TERMINAL_AUTO_MODE: nothing set, Claude Code decides as anywhere else
#   code-auto  only CODE_AUTO_MODE: auto mode available (the Code page switches its sessions to it; managed settings
#              would win over the page), the terminal's claude starts in Manual and its Plan mode asks
claude_policy() {
  local v; get_env_into v TERMINAL_AUTO_MODE
  if flag_on "$v"; then echo on; return 0; fi
  get_env_into v CODE_AUTO_MODE
  if flag_on "$v"; then echo code-auto; else echo off; fi
}

# curl with a bearer token that never appears in `ps` output (token is fed via -K stdin).
curl_auth() { # curl_auth TOKEN curl-args...
  local token="$1"; shift
  printf 'header = "Authorization: Bearer %s"\n' "$token" | curl -K - "$@"
}

# claude_subcommands < `claude --help` output -> one subcommand name per line ("plugin|plugins" → both).
claude_subcommands() {
  awk '/^Commands:/ { f = 1; next } f && /^[^ ]/ { f = 0 }
       f && /^  [a-z]/ { n = split($1, a, "|"); for (i = 1; i <= n; i++) print a[i] }'
}
