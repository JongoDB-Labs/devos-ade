# shellcheck shell=bash
# The slow parts of ./stack update and setup, side by side and each timed (Home's update card shows every step with its
# time: lib/helper.sh _job_steps). Sourced by lib/commands.sh.
#
#   Image downloads  ./stack update starts them before setup (pulls_start): every image at once, each its own
#                    `docker pull`; an image pinned by its digest that is here already is not asked for again. Setup
#                    builds meanwhile and waits for them (pulls_wait) before it starts anything with them.
#   Image builds     each build's BuildKit output is read for when each image was ready, and whether it came from
#                    Docker's cache or what was built again (build_report): "Image terminal (rebuilt from RUN apt-get …)".
#   The sandboxes    the terminal's, its egress proxy's and the Code page's images build in the background
#                    (sandbox_build_start), while LiteLLM, Open WebUI and the portal come up; the terminal's step waits
#                    for them (sandbox_build_wait).

# --- image downloads ---

# image_short REF -> the image's name for people: litellm:1.105.0 (no registry, no digest)
image_short() { local r="${1%%@*}"; printf '%s\n' "${r##*/}"; }

# pull_needed REF -> 0 unless REF is pinned by its digest (NAME@sha256:…) and that image is here already: a digest
# never moves, so there is nothing to ask the registry. A tag is asked again (a rebuilt image under the same tag is
# fetched; an unchanged one costs a look at its manifest).
pull_needed() {
  case "$1" in *@sha256:*) ! docker image inspect "$1" >/dev/null 2>&1 ;; *) return 0 ;; esac
}

# update_pull_refs -> the images compose would pull (dc config --images: every service .env turns on, with its
# overlays and profiles), once each; this install's own builds (<project>/NAME:local) are left out, as
# `dc pull --ignore-buildable` leaves them out
update_pull_refs() {
  local p img; p="$(project_name)"
  dc config --images 2>/dev/null | awk '!seen[$0]++' | while IFS= read -r img; do
    case "$img" in '' | "$p"/*:local) continue ;; esac
    printf '%s\n' "$img"
  done
}

pulls_dir() { printf '%s/update-pulls\n' "$STATE_DIR"; }

# pulls_start — the update's image downloads, all at once, in the background: N.ref (the image), N.log (its `docker pull`
# words), N.res ("REF<TAB>SECONDS<TAB>STATUS") when it ended, skipped (the ones pinned by digest that are here), pid
# (the process that runs them) and done once all ended. PULLS_DIR and PULLS_PID say where and which (setup gets them in
# its environment: DEVOS_ADE_PULLS_DIR, DEVOS_ADE_PULLS_PID). Fails only when the images cannot be listed.
PULLS_DIR=''; PULLS_PID=''
pulls_start() {
  local d ref refs here i=0
  d="$(pulls_dir)"
  rm -rf "$d"; mkdir -p "$d" || return 1
  refs="$(update_pull_refs)" || return 1
  [ -n "$refs" ] || return 1
  # (which of them are here: one docker call for all — snapshot_refs, lib/images.sh — not one for each digest-pinned image)
  here="$(printf '%s\n' "$refs" | snapshot_refs | cut -f2)"
  for ref in $refs; do
    case "$ref" in
      *@sha256:*) case "
$here
" in *"
$ref
"*) printf '%s\n' "$ref" >> "$d/skipped"; continue ;; esac ;;
    esac
    i=$((i + 1)); printf '%s\n' "$ref" > "$d/$i.ref"
  done
  # (no terminal and no lock of its own: this command's lock covers it, and setup waits for it)
  ( trap - EXIT
    for f in "$d"/*.ref; do
      [ -f "$f" ] || continue
      ( n="${f%.ref}"; r="$(cat "$f")"; s=$SECONDS; rc=0
        docker pull "$r" > "$n.log" 2>&1 || rc=$?
        printf '%s\t%s\t%s\n' "$r" $((SECONDS - s)) "$rc" > "$n.res" ) &
    done
    wait
    : > "$d/done" ) </dev/null >/dev/null 2>&1 &
  PULLS_PID=$!
  # shellcheck disable=SC2034  # (read by lib/commands.sh cmd_update)
  PULLS_DIR="$d"
  printf '%s\n' "$PULLS_PID" > "$d/pid"
  log "downloading $i image(s) side by side while setup builds$([ ! -s "$d/skipped" ] || printf ' (%s here already, pinned by digest)' "$(wc -l < "$d/skipped" | tr -d ' ')")"
}

# pulls_wait — setup run by ./stack update (DEVOS_ADE_PULLS_DIR): its downloads, before anything starts with an image
# of this version. Each one as a step of its own ("Download litellm:1.105.0 ready (1m10s)": its own time, side by side
# with the others and setup's builds; the caller's step times the wait); one that failed stops setup there, with the
# image's own last words (nothing runs a new image yet: the update can be finished, or rolled back, as after any setup
# that stopped). Still waiting, it says so every 2½ minutes (BUILD_TICK_S); a download process that is gone counts as
# failed for what it had not finished.
pulls_wait() {
  local d="${DEVOS_ADE_PULLS_DIR:-}" pid="${DEVOS_ADE_PULLS_PID:-}" f r t rc bad='' start next
  [ -n "$d" ] && [ -d "$d" ] || return 0
  start="$(_now)"; next=$((SECONDS + BUILD_TICK_S))
  while [ ! -f "$d/done" ]; do
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
    [ "$SECONDS" -ge "$next" ] || continue
    next=$((next + BUILD_TICK_S)); log "still downloading images ($(fmt_elapsed $(($(_now) - start))))"
  done
  for f in "$d"/*.ref; do
    [ -f "$f" ] || continue
    r="$(cat "$f")"; t=''; rc=''
    [ ! -f "${f%.ref}.res" ] || IFS=$'\t' read -r _ t rc < "${f%.ref}.res"
    if [ "$rc" = 0 ]; then log "$(phase_line "Download $(image_short "$r")" "${t:-0}")"
    else
      bad="$bad $r"
      warn "could not download $r — its last words:"
      tail -n 8 "${f%.ref}.log" 2>/dev/null | sed 's/^/    /' >&2
    fi
  done
  [ ! -s "$d/skipped" ] || log "here already, pinned by digest (not asked again): $(while IFS= read -r r; do printf '%s ' "$(image_short "$r")"; done < "$d/skipped")"
  [ -z "$bad" ] || die "image download failed (network/registry?):$bad — nothing was started with this version's images yet"
  rm -rf "$d"
}

# --- image builds: when each image was ready, and what was built again ---

# _stamp_rel — stdin to stdout, each line after the seconds since it started ("12 #5 DONE 3.1s"); bash only
_stamp_rel() {
  local line
  SECONDS=0
  while IFS= read -r line || [ -n "$line" ]; do printf '%s %s\n' "$SECONDS" "$line"; done
}

# build_plain ARGS... — dc build ARGS with BuildKit's plain output, each line after the seconds since the build began
# (_stamp_rel), for build_report; its exit status is the build's. Called where set -e is off (a condition).
build_plain() {
  dc --progress plain build "$@" 2>&1 | _stamp_rel
  return "${PIPESTATUS[0]}"
}

# build_report < build_plain's output -> a line per image built: "IMAGE<TAB>READY_S<TAB>STEPS_RUN<TAB>WHY<TAB>WHY_S"
# — when it was ready (its "naming to …/IMAGE" line: seconds since the build began), how many of its steps ran again
# (not from Docker's cache), and the slowest of them with its own time; then "tools<TAB>-<TAB>RAN<TAB>…<TAB>SECONDS" for the
# terminal's ai-tools stage (your subscriptions' tools; RAN 0: from Docker's cache, else what install.sh says it
# installed and kept). IMAGE is the image's name without project and tag (portal, terminal-egress).
build_report() {
  awk '
    function clean(s) { gsub(/[\t\r]/, " ", s); return s }
    $2 ~ /^#[0-9]+$/ {
      id = $2; t = $1
      rest = $0; sub(/^[0-9]+ #[0-9]+ /, "", rest)
      if (rest ~ /^\[/) {
        hdr = substr(rest, 2, index(rest, "]") - 2); title = substr(rest, index(rest, "]") + 2)
        n = split(hdr, w, " "); svc = w[1]; stage = (n >= 2 ? w[2] : "")
        if (stage == "internal" || svc == "internal") next
        step_svc[id] = svc; step_title[id] = title
        if (title ~ /^RUN .*sh \/tmp\/tools\/install\.sh/) { tools_id[id] = 1; tools_seen = 1 }
        next
      }
      if (rest == "CACHED") { cached[id] = 1; next }
      if (rest ~ /^naming to /) {
        img = rest; sub(/^naming to /, "", img); sub(/ done$/, "", img); sub(/:[^:\/]*$/, "", img); sub(/^.*\//, "", img)
        if (!(img in ready)) { ready[img] = t; order[++k] = img; svc_of[img] = step_svc[id] }
        next
      }
      # (the tools stage says what it installed and what it kept: install.sh last line)
      if ((id in tools_id) && rest ~ /ai-tools: installed: /) { d = rest; sub(/^.*ai-tools: /, "", d); tools_detail = clean(d); next }
      if (rest ~ /^DONE [0-9.]+s$/ && (id in step_svc) && !(id in cached)) {
        s = rest; sub(/^DONE /, "", s); sub(/s$/, "", s); s += 0
        ttl = step_title[id]
        if (id in tools_id) { tools_s = s; tools_ran = 1 }
        if (ttl ~ /^(RUN|COPY|ADD) /) {
          sv = step_svc[id]; ran[sv]++
          if (s >= slow[sv]) { slow[sv] = s; why[sv] = ttl }
        }
      }
    }
    END {
      for (i = 1; i <= k; i++) {
        img = order[i]; sv = svc_of[img]
        y = clean(why[sv]); gsub(/--mount=[^ ]* /, "", y); if (length(y) > 48) y = substr(y, 1, 47) "…"
        printf "%s\t%d\t%d\t%s\t%d\n", img, ready[img], ran[sv] + 0, y, slow[sv] + 0
      }
      if (tools_seen) printf "tools\t-\t%d\t%s\t%d\n", tools_ran + 0, (tools_detail == "" ? "-" : tools_detail), tools_s + 0
    }'
}

# build_steps OUT — build_report's lines as steps of Home's card: "Image portal (from Docker's cache) ready (2s)",
# "Image terminal (rebuilt from RUN apt-get …) ready (4m20s)" and "Subscription tools (pinned, unchanged) ready (0s)" /
# "Subscription tools (installed again) ready (3m05s)". Never fatal.
build_steps() {
  local img at ran why ws
  while IFS=$'\t' read -r img at ran why ws; do
    [ -n "$img" ] || continue
    if [ "$img" = tools ]; then
      # (from Docker's cache: nothing ran; else install.sh's own account — what it installed, what it kept)
      if [ "$ran" = 0 ]; then log "$(phase_line "Subscription tools (pinned, unchanged)" 0)"
      elif [ "$why" != - ]; then log "$(phase_line "Subscription tools ($why)" "$ws")"
      else log "$(phase_line "Subscription tools (installed)" "$ws")"; fi
    elif [ "$ran" = 0 ]; then log "$(phase_line "Image $img (from Docker's cache)" "$at")"
    else log "$(phase_line "Image $img (rebuilt from ${why:-a changed step}, $(fmt_elapsed "$ws"))" "$at")"; fi
  done < <(build_report < "$1" 2>/dev/null)
  return 0
}

# --- the sandboxes' images, in the background ---

# sandbox_build_start ARGS -- SERVICE... — dc build of the terminal's, its egress proxy's and the Code page's images in
# the background (build_plain into a file): SANDBOX_BUILD names them while it runs. sandbox_build_wait collects it.
# A setup that ends before (an error, Ctrl-C) waits for it first (_sandbox_build_reap): no build of this run may name
# an image after the command that started it has ended.
SANDBOX_BUILD=''; SANDBOX_BUILD_PID=''; SANDBOX_BUILD_OUT=''; SANDBOX_BUILD_START=''
sandbox_build_start() {
  local args=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do args+=("$1"); shift; done
  shift
  [ $# -gt 0 ] || return 0
  SANDBOX_BUILD=" $* "; SANDBOX_BUILD_OUT="$(mktemp)"; SANDBOX_BUILD_START="$(_now)"
  ( trap - EXIT; build_plain ${args[@]+"${args[@]}"} "$@" > "$SANDBOX_BUILD_OUT" 2>&1; echo "$?" > "$SANDBOX_BUILD_OUT.rc" ) </dev/null &
  SANDBOX_BUILD_PID=$!
  on_exit _sandbox_build_reap
}
_sandbox_build_reap() {
  [ -n "$SANDBOX_BUILD_PID" ] || return 0
  wait "$SANDBOX_BUILD_PID" 2>/dev/null || true
  rm -f "$SANDBOX_BUILD_OUT" "$SANDBOX_BUILD_OUT.rc"
  SANDBOX_BUILD_PID=''
}

# sandbox_build_wait — the background build's result, once: as steps of their own (build_steps; "Sandbox images" for
# the wait), and SETUP_BUILT names its images when it succeeded (lib/common.sh built_now). One that failed is said, and
# each image is built on its own next (terminal_build, code_build), which says the failure where it belongs. A helper
# job's log gets "still building" lines meanwhile.
sandbox_build_wait() {
  local rc start next svcs
  [ -n "$SANDBOX_BUILD_PID" ] || return 0
  start="$(_now)"; phase_start "Sandbox images"; next=$((SECONDS + BUILD_TICK_S))
  while kill -0 "$SANDBOX_BUILD_PID" 2>/dev/null; do
    sleep 1
    [ "$SECONDS" -ge "$next" ] || continue
    next=$((next + BUILD_TICK_S)); log "still building the sandbox's images ($(fmt_elapsed $(($(_now) - SANDBOX_BUILD_START))))"
  done
  wait "$SANDBOX_BUILD_PID" 2>/dev/null || true
  rc="$(cat "$SANDBOX_BUILD_OUT.rc" 2>/dev/null || echo 1)"
  svcs="$SANDBOX_BUILD"; SANDBOX_BUILD=''
  if [ "$rc" = 0 ]; then
    build_steps "$SANDBOX_BUILD_OUT"
    SETUP_BUILT="${SETUP_BUILT:- }${svcs# }"
    log "$(phase_line "Sandbox images" $(($(_now) - start)))"
  else
    warn "the sandbox's images did not build side by side — each is built on its own next; the build's last messages:"
    sed 's/^[0-9]* //' "$SANDBOX_BUILD_OUT" | tail -n 12 | sed 's/^/    /' >&2
  fi
  rm -f "$SANDBOX_BUILD_OUT" "$SANDBOX_BUILD_OUT.rc"; SANDBOX_BUILD_PID=''
}

# --- setup's update mode: a step runs only when its inputs changed since the last successful setup (JON-972) ---
#
# ./stack update runs `./stack setup --yes --update-mode` (nothing else turns it on; ./stack update --force, a plain
# ./stack setup, ./stack models --recheck run every step). Each gated step has an input digest (upd_in_NAME below: a hash of
# what the step reads — the .env keys, the catalog and templates, the compose files, the images this checkout builds, the
# containers' identity, the price file's age, and the step's own code). The digests of the last setup that SUCCEEDED are
# kept in .state/update/step-inputs.tsv, written only at its end (upd_commit); a setup removes the file when it starts
# (upd_begin), so one that fails halfway leaves none and the next update runs every step. A digest is taken after the step
# ran (what a later step reads from it is then in it) and compared before the next time. When in doubt a step runs: a digest
# that cannot be made differs from every earlier one. The model check (setup_bringup_and_probe; probe_reusable) skips on the
# same footing, with its own mark.
UPD_MODE=0; UPD_RECORD=0; UPD_PREV=''; UPD_NOW=''; UPD_CTR=''; UPD_CTR_SET=0; UPD_IDS=''; UPD_IDS_SET=0
UPD_STARTED_ALL=0   # the one `compose up` of all the services ran (upd_start_all_ok): the steps that start one are not needed
upd_file() { printf '%s/update/step-inputs.tsv\n' "$STATE_DIR"; }
upd_begin() {
  local f; f="$(upd_file)"
  UPD_PREV=''; UPD_NOW=''; UPD_CTR=''; UPD_CTR_SET=0; UPD_IDS=''; UPD_IDS_SET=0; UPD_STARTED_ALL=0
  UPD_RECORD=1   # (only a command that begins one — ./stack setup — notes digests: models --recheck runs the steps without)
  upd_env_overlay_check
  if [ -f "$f" ] && [ ! -L "$f" ]; then UPD_PREV="$(cat "$f" 2>/dev/null || true)"; fi
  rm -f "$f" 2>/dev/null || true
  if upd_trace_on; then rm -rf "${f%/*}/trace.prev"; mv "${f%/*}/trace" "${f%/*}/trace.prev" 2>/dev/null || true; fi
  upd_prof_begin
  upd_shprof_begin
}
upd_forget() { rm -f "$(upd_file)" "$(upd_env_sums_file)" "$(upd_env_applied_file)" 2>/dev/null || true; }
# upd_commit — the setup succeeded: its digests become the state the next update compares with. A mark of the commit is
# not needed: the file exists only after a success.
upd_commit() {
  local f; f="$(upd_file)"
  upd_shprof_end
  mkdir -p "${f%/*}" 2>/dev/null && chmod 700 "${f%/*}" 2>/dev/null || return 0
  printf '%s\n' "$UPD_NOW" > "$f.tmp" 2>/dev/null && chmod 600 "$f.tmp" && mv -f "$f.tmp" "$f" 2>/dev/null || rm -f "$f.tmp" 2>/dev/null
  # .env as these digests saw it (JON-1884); the keys config apply applied are in it now, so no longer counted apart
  f="$(upd_env_sums_file)"
  { UPD_ENV_OVL=0 _upd_env_lines | LC_ALL=C sort; } > "$f.tmp" 2>/dev/null && chmod 600 "$f.tmp" && mv -f "$f.tmp" "$f" 2>/dev/null ||
    rm -f "$f.tmp" "$f" 2>/dev/null   # (none rather than the setup before's: no key then counts as applied)
  rm -f "$(upd_env_applied_file)" 2>/dev/null || true
  return 0
}
# _upd_sum -> the SHA-256 of its input, in hex: the last word openssl prints ("SHA2-256(stdin)= …", "(stdin)= …" or the hex
# alone), nothing when it prints nothing; openssl's status under pipefail, else 0, as the pipe into awk it was. (Without
# an awk: a digest's each; JON-972.)
_upd_sum() {
  local h rc=0; h="$(openssl dgst -sha256 2>/dev/null)" || rc=$?
  case "$h" in
    *$'\n'* | *[![:print:]]* | ' '*) printf '%s\n' "$h" | awk '{ print $NF }' ;;
    *) h="${h%"${h##*[! ]}"}"; [ -z "$h" ] || printf '%s\n' "${h##* }" ;;
  esac
  case ":$SHELLOPTS:" in *:pipefail:*) return "$rc" ;; esac
  return 0
}
# _upd_files FILE... -> each file's name and checksum ("-" for one that is not there, nothing after the name for one that
# cannot be read), in their order; status 0. One cksum and one awk for the readable ones (a pair of processes for each
# file made the digests between an update's steps take seconds on a Mac; JON-972), with the same lines as one cksum
# each, so the same digests. Only cksum's numbers are used, in order, never the names it prints back (GNU cksum may
# escape some); a name with a newline in it, or fewer sums than files (a file gone meanwhile), takes one cksum each.
_upd_files() {
  local f rd=() s sums='' n
  [ $# -gt 0 ] || return 0
  for f in "$@"; do
    case "$f" in *$'\n'*) _upd_files_each "$@"; return 0 ;; esac
    [ ! -f "$f" ] || [ ! -r "$f" ] || rd+=("$f")
  done
  if [ ${#rd[@]} -gt 0 ]; then
    sums="$(cksum -- "${rd[@]}" 2>/dev/null | awk '{ sub(/^\\/, "", $1); print $1 "-" $2 } END { print NR }')" || true
    n="${sums##*$'\n'}"   # (the last line: how many sums)
    [ "$n" = "${#rd[@]}" ] || { _upd_files_each "$@"; return 0; }
    case "$sums" in *$'\n'*) sums="${sums%$'\n'*}" ;; *) sums='' ;; esac
  fi
  for f in "$@"; do
    if [ ! -f "$f" ]; then printf '%s -\n' "$f"
    elif [ ! -r "$f" ]; then printf '%s \n' "$f"
    else
      s="${sums%%$'\n'*}"; case "$sums" in *$'\n'*) sums="${sums#*$'\n'}" ;; *) sums='' ;; esac
      printf '%s %s\n' "$f" "$s"
    fi
  done
  return 0
}
# _upd_files_each FILE... -> _upd_files' lines, one cksum for each file (as before JON-972's batching)
_upd_files_each() {
  local f
  for f in "$@"; do if [ -f "$f" ]; then printf '%s %s\n' "$f" "$(cksum < "$f" 2>/dev/null | awk '{ print $1 "-" $2 }')"; else printf '%s -\n' "$f"; fi; done
  return 0
}
# _upd_tree DIR... -> the names (./…) and checksums of the files under them, sorted; status 0 (a name with a newline in
# it is not supported here: it reads as two names, as it did before)
_upd_tree() {
  local d f l
  for d in "$@"; do
    [ -d "$d" ] || { printf '%s -\n' "$d"; continue; }
    ( cd "$d" || exit 0
      l="$(find . -type f 2>/dev/null | LC_ALL=C sort)" || true; set --
      while IFS= read -r f; do [ -z "$f" ] || set -- "$@" "$f"; done <<< "$l"
      [ $# = 0 ] || _upd_files "$@" ) || true
  done
  return 0
}
# _upd_fn NAME... -> the step's own code: the definition of each function (a release that changes it re-runs the step)
_upd_fn() { local n; for n in "$@"; do declare -f "$n" 2>/dev/null || printf 'no function %s\n' "$n"; done | cksum; }
# the .env keys setup itself writes after the ports and settings step (keys, the models' defaults, voice, the Open WebUI
# marks): never an input of a step before them
UPD_ENV_DERIVED='^(LITELLM_KEY_[A-Z_]*|OPENWEBUI_API_KEY|LITELLM_UI_USER|LITELLM_DB_ADMIN_READY|OWUI_[A-Z_]*|STT_BEDROCK_MODEL|CLAUDE_BEDROCK_[A-Z_]*|PORTAL_GID|REMOTE_SIDECAR_IP|LOCALGIT_CADDY_IP)='
# the keys the last steps write (the git server's search token, by the git account step, which recreates the portal itself
# when it is new): an input of no step, whatever else a step leaves out. As one, they ran every step that reads .env again on
# the next update (tests/test_update_mode.sh).
UPD_ENV_LATE='^(LOCALGIT_READ_TOKEN)='
_upd_env() { _upd_env_lines | grep -vE "${1:-$UPD_ENV_DERIVED}" | grep -vE "$UPD_ENV_LATE" | LC_ALL=C sort; }   # (hashed with the rest, never printed)

# JON-1884: a setting saved in Settings is applied at once by ./stack config apply, which runs no setup and so notes no
# digest: the next Update now found .env changed and ran every step that reads it again (12 steps, about 20 s of 60 in the
# v0.88.11 release tests; more on a busy Mac), and started the services in phases. So the digests see .env as KEY=checksum
# lines, one per key (the values of a key written more than once joined, in order; comments and blank lines left out: no
# step reads them). A successful setup keeps those lines (env-sums.tsv, upd_commit); config apply, when it applied a change
# live, notes each key it changed with its checksum then (env-applied.tsv, upd_env_applied). An update compares (upd_same)
# with such a key, while its checksum is still the one applied, as the setup kept it; what it notes is .env as it is (the
# next update compares with that), and its end forgets the applied keys. A key changed otherwise — by hand, saved while the
# stack was stopped (./stack up applies it), in a change that failed — or a follow-up of a change still to do
# (followup.todo: Chat's banner, names, prices) runs the steps, as before. Both files keep checksums, never a value.
upd_env_sums_file() { printf '%s/update/env-sums.tsv\n' "$STATE_DIR"; }
upd_env_applied_file() { printf '%s/update/env-applied.tsv\n' "$STATE_DIR"; }
# _upd_env_lines -> .env as KEY=checksum lines, in .env's order ("?=checksum" for a line that is no KEY=VALUE); with
# UPD_ENV_OVL=1, each key config apply applied whose checksum is still the one applied as env-sums.tsv has it (left out when
# it had none; a key the apply removed and that is still gone, back as it was). One awk, its own checksum of each value:
# two sums of 31 bits each, over its bytes (the awks of macOS and Linux read bytes under LC_ALL=C; one that reads a
# character its byte table lacks makes that value's checksum one of its own, never equal to another: its steps run).
_upd_env_lines() {
  local s='' a=''
  [ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ] || return 0
  if [ "${UPD_ENV_OVL:-0}" = 1 ]; then s="$(upd_env_sums_file)"; a="$(upd_env_applied_file)"; fi
  LC_ALL=C awk -v S="$s" -v A="$a" -v R="$RANDOM$RANDOM$$" '
    function kv(f, arr,   l, e) { while ((getline l < f) > 0) { e = index(l, "="); if (e > 1) arr[substr(l, 1, e - 1)] = substr(l, e + 1) }; close(f) }
    function sum(x,   h, g, i, c, ch) {
      h = 7; g = 11
      for (i = 1; i <= length(x); i++) {
        ch = substr(x, i, 1); if (!(ch in ord)) return "x" R
        c = ord[ch]; h = (h * 31 + c) % 2147483647; g = (g * 131 + c) % 2147483629
      }
      return sprintf("%d.%d", h, g)
    }
    BEGIN { for (i = 1; i < 256; i++) ord[sprintf("%c", i)] = i; if (S != "") kv(S, s); if (A != "") kv(A, a) }
    /^[ \t]*(#|$)/ { next }
    /^[A-Za-z_][A-Za-z0-9_]*=/ {
      e = index($0, "="); k = substr($0, 1, e - 1)
      if (k in v) v[k] = v[k] "\n" substr($0, e + 1); else { n++; ks[n] = k; v[k] = substr($0, e + 1) }
      next
    }
    { o++; other[o] = $0 }
    END {
      for (j = 1; j <= n; j++) {
        k = ks[j]; h = sum(v[k])
        if ((k in a) && a[k] == h) { if (k in s) print k "=" s[k] } else print k "=" h
      }
      for (k in a) if (a[k] == "-" && !(k in v) && (k in s)) print k "=" s[k]
      for (j = 1; j <= o; j++) print "?=" sum(other[j])
    }' "$ENV_FILE"
}
# upd_env_applied KEY... — ./stack config apply applied these keys live (lib/settings.sh config_apply): each with its
# checksum now ("-" when it is not in .env), for the next update's comparisons (an earlier apply of a key: this one counts)
upd_env_applied() {
  local f d k t
  f="$(upd_env_applied_file)"; d="${f%/*}"
  [ "$#" -gt 0 ] || return 0
  mkdir -p "$d" 2>/dev/null && chmod 700 "$d" 2>/dev/null || return 0
  t="$(mktemp "$f.XXXXXX")" || return 0
  {
    if [ -f "$f" ] && [ ! -L "$f" ]; then
      K=" $* " awk -F= '{ if (index(ENVIRON["K"], " " $1 " ") == 0) print }' "$f" 2>/dev/null || true
    fi
    UPD_ENV_OVL=0 _upd_env_lines | K=" $* " awk -F= '{ if (index(ENVIRON["K"], " " $1 " ") > 0) { print; seen[$1] = 1 } }
      END { n = split(ENVIRON["K"], k, " "); for (i = 1; i <= n; i++) if (!(k[i] in seen)) print k[i] "=-" }'
  } > "$t" 2>/dev/null && chmod 600 "$t" && mv -f "$t" "$f" 2>/dev/null || rm -f "$t" 2>/dev/null
  return 0
}
# upd_env_overlay_check — UPD_ENV_OVERLAY=1 when this setup's comparisons count the keys config apply applied: there are
# such keys and the sums of the setup before, and no follow-up of a change is still to do
UPD_ENV_OVERLAY=0
upd_env_overlay_check() {
  UPD_ENV_OVERLAY=0
  [ -s "$(upd_env_applied_file)" ] && [ -s "$(upd_env_sums_file)" ] || return 0
  if type cfg_followup_todo > /dev/null 2>&1 && [ -s "$(cfg_followup_todo)" ]; then return 0; fi
  UPD_ENV_OVERLAY=1
}
# The keys the Code page default (code_default_on, and the terminal's and the Code page's hooks after it) writes into .env on a
# new install: the Code page's and the terminal's switches, their secrets, the sandbox's user and the previews' site (JON-1419).
# Written after the steps before that one noted their digests, so as an input of theirs the first Update now ran each of them
# again (41 s instead of 26 s). The steps before it read none of them (tests/test_update_mode.sh, the trace in the JON-1419
# ticket): the ones that run compose only start services of their own (--no-deps, or the phases' own lists), and what a Code
# page or terminal that was turned on or off changes in a container they know — Open WebUI's, LiteLLM's, the portal's — is in
# the identity they hash (_upd_container_of). Those steps keep every other key; the Code page default step and the two after
# it (the git account, the smoke test) are noted after the keys are written, and keep these too.
UPD_ENV_CODE_LATE='^(CODE_ENABLED|CODE_CHAT_KEY|CODE_PROXY_SECRET|PREVIEW_DOMAIN|PREVIEW_PROXY_SECRET|TERMINAL_ENABLED|TERMINAL_GID|TERMINAL_PROXY_SECRET|TERMINAL_UID|TERMINAL_WORKSPACE)='
# _upd_env_early [DERIVED] -> _upd_env without them: for the steps before the Code page default
_upd_env_early() { _upd_env "$@" | { grep -vE "$UPD_ENV_CODE_LATE" || true; }; }
_upd_env_settings() { _upd_env_early '^(LITELLM_KEY_[A-Z_]*|OPENWEBUI_API_KEY|LITELLM_UI_USER|LITELLM_DB_ADMIN_READY|OWUI_[A-Z_]*|STT_PROVIDER|STT_MODEL|STT_BEDROCK_MODEL|CLAUDE_BEDROCK_[A-Z_]*|PORTAL_GID|REMOTE_SIDECAR_IP|LOCALGIT_CADDY_IP)='; }
# _upd_keys [NAMES] -> the keys' lines, as get_env reads each (the last line of a name wins), in one awk. NAMES: the keys the
# step reads, one per word; all five without it.
# JON-1480: setup writes LITELLM_KEY_CLAUDE_CODE, LITELLM_KEY_OPENWEBUI and LITELLM_DB_ADMIN_READY in the keys step (noted
# after it, so its own), and OPENWEBUI_API_KEY in the sign-in step, which come after the web search check and, for the
# last, after the keys step. As an input of a step before the one that writes them, the first Update now ran that step again:
#  - the keys step reads LiteLLM's keys and its admin mark (the check of each key, ensure_litellm_db_admin), not Chat's API
#    key (commands.sh ensure_virtual_key, owui.sh setup_litellm_admin, settings.sh alert_pct_mark: none reads it; the
#    compose service that carries it, shared-mcp, is not one the step starts);
#  - the web search check reads the setup key only (websearch.sh: setup_key for the search and the redaction of its answer;
#    the backend's own WEBSEARCH_* keys and AWS_*, which .env hashes).
# The sign-in, the Open WebUI syncs and the smoke test read them all, and are noted after they are written.
# shellcheck disable=SC2086  # ($k: one key per word)
_upd_keys() {
  local k="${1:-LITELLM_KEY_CLAUDE_CODE LITELLM_KEY_OPENWEBUI LITELLM_KEY_SETUP OPENWEBUI_API_KEY LITELLM_DB_ADMIN_READY}"
  if [ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ] && K="$k" awk 'BEGIN { n = split(ENVIRON["K"], k, " ") }
      { for (i = 1; i <= n; i++) if (index($0, k[i] "=") == 1) v[i] = substr($0, length(k[i]) + 2) }
      END { for (i = 1; i <= n; i++) printf "%s=%s\n", k[i], v[i] }' "$ENV_FILE" 2>/dev/null; then :
  else printf '%s=\n' $k; fi   # (no .env, or one that cannot be read: each key empty, as get_env gives it)
  return 0
}
_upd_compose() { { cat "$STACK_DIR"/compose*.yaml 2>/dev/null; compose_overlays 2>/dev/null; project_name; } | cksum; }
# _upd_compose_early -> _upd_compose without the overlays the terminal and the Code page switch on (JON-1419: compose_overlays
# lists them from the keys above, which a first setup writes after these steps). For the voice service, the keys, SearXNG and the
# git server: the services they start (stt, searxng, forgejo, each --no-deps) and the containers they only exec into are in
# none of those files (compose.terminal*.yaml, compose.code*.yaml, compose.localgit.yaml: caddy, portal, litellm, shared-mcp,
# open-webui and the sandbox's own). The files' own text is still hashed, whichever are on.
_upd_compose_early() {
  { cat "$STACK_DIR"/compose*.yaml 2>/dev/null
    compose_overlays 2>/dev/null | { grep -vE '^(compose\.(terminal|terminal-proxy|terminal-egress|code|code-proxy|code-egress|code-offline|localgit)\.yaml|@projects)$' || true; }
    project_name; } | cksum
}
# _upd_local_ids -> the IDs of the images this checkout builds (portal, shared-mcp, Open WebUI, LiteLLM, stt), one docker call, kept for
# the rest of one digest (upd_hash runs in a subshell: each digest asks Docker again — never an ID from before a build)
_upd_local_ids() {
  if [ "$UPD_IDS_SET" = 0 ]; then
    local p; p="$(project_name)"
    UPD_IDS="$(printf '%s\n' "$p/portal:local" "$p/shared-mcp:local" "$p/open-webui:local" "$p/litellm:local" "$p/stt:local" | snapshot_refs 2>/dev/null | LC_ALL=C sort)"
    UPD_IDS_SET=1
  fi
  printf '%s\n' "$UPD_IDS"
}
# _upd_containers -> the identity of the LiteLLM and Open WebUI containers (id and when each started), two docker calls, kept
# for the rest of one digest, like the IDs (a recreated or restarted one is not the one an earlier step saw)
_upd_containers() {
  if [ "$UPD_CTR_SET" = 0 ]; then
    local ids
    ids="$(dc ps -q litellm open-webui 2>/dev/null | tr '\n' ' ')"
    # shellcheck disable=SC2086  # one id per word
    if [ -n "$ids" ]; then UPD_CTR="$(docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}}' $ids 2>/dev/null | LC_ALL=C sort)"; else UPD_CTR=''; fi
    UPD_CTR_SET=1
  fi
  printf '%s\n' "$UPD_CTR"
}
upd_forget_containers() { UPD_CTR=''; UPD_CTR_SET=0; }
# upd_containers_now — the containers read once, in this shell (never in a $(): a cache filled there is gone after it), for the
# digests and the upd_moved calls that follow, until upd_forget_containers; in place of the reads those digests make each
# (JON-1488: what a step saw is what its digest hashed, and an update reads the containers no more often than before)
# (a setup that records nothing reads nothing: no digest and no upd_moved asks)
upd_containers_now() { upd_forget_containers; [ "$UPD_RECORD" = 1 ] || return 0; _upd_containers > /dev/null; }
# upd_saw NAME -> NAME's container as upd_containers_now read it (nothing when this setup records nothing), for upd_moved
upd_saw() { [ "$UPD_RECORD" = 1 ] || return 0; _upd_container_of "$1"; }
_upd_container_of() { _upd_containers | awk -v n="$1" 'index($1, n) { print }'; }
# upd_moved NAME SAW -> 0 when NAME's container (litellm, open-webui) runs and is not SAW, the one a step noted earlier in this
# setup saw (_upd_container_of: its id and start time): it was recreated or restarted since (JON-1488)
upd_moved() {
  local now
  [ "$UPD_RECORD" = 1 ] && [ -n "$2" ] || return 1
  now="$(_upd_container_of "$1")"
  [ -n "$now" ] && [ "$now" != "$2" ]
}

# --- each step's inputs (upd_in_NAME prints them; they are hashed, never shown) ---

# Ports and settings in .env: every .env key but the ones later steps write, and the code of the step (with the writer of
# the browser origins Caddy's frame rules read, JON-1378: a release that changes them writes them on its first update). Remote access on: the
# step always runs (remote_net_preflight tells this run whether that network works, and a skipped step cannot).
upd_in_settings() {
  _upd_env_settings
  _upd_fn _setup_settings setup_ports setup_secrets setup_portal_host resolve_portal_port resolve_port migrate_direct_ports \
    save_portal_origin portal_port_suffix remote_net_preflight localgit_net_preflight setup_remote_choice setup_openrouter setup_explabs setup_stt ensure_portal_password_hash localgit_secrets \
    remote_ensure_proxy_secret owner_email_lowercase _pw_hash_memo_key ensure_env_hex
  _upd_files "$STACK_DIR"/lib/ports.sh "$STACK_DIR"/lib/remote.sh "$STACK_DIR"/lib/localgit.sh "$STACK_DIR"/lib/openrouter.sh "$STACK_DIR"/lib/explabs.sh "$STACK_DIR"/lib/stt.sh
  if ! remote_on; then echo remote-off; else echo "remote-on $RANDOM$RANDOM"; fi
}
# _upd_shell_aws -> the AWS settings in this shell that setup_aws_creds would act on (JON-1480). Setup runs in a terminal, the
# update in the helper, whose environment has no AWS_* variables: the keys of the one were an input the other did not have, so
# the first Update now ran the check again. Only what changes the check's result is recorded:
#  - AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, with the session token, when both are set and are not .env's own pair
#    (_env_aws_creds_chosen takes only both; the same pair gives what no shell key gives: .env's key is checked; a token, or
#    a temporary ASIA key, is refused by _reject_temporary_creds, so it is an input);
#  - the region the shell names (AWS_REGION_NAME, else AWS_REGION: the default of setup's question, written to .env) when it
#    is not the one .env holds.
# Any other key or region in the shell is an input as before: a new or changed one runs the check.
_upd_shell_aws() {
  local id="${AWS_ACCESS_KEY_ID:-}" secret="${AWS_SECRET_ACCESS_KEY:-}" tok="${AWS_SESSION_TOKEN:-}" reg="${AWS_REGION_NAME:-${AWS_REGION:-}}"
  if [ -n "$id" ] && [ -n "$secret" ]; then
    if [ "$id" != "$(get_env AWS_ACCESS_KEY_ID)" ] || [ "$secret" != "$(get_env AWS_SECRET_ACCESS_KEY)" ] || [ -n "$tok" ]; then
      printf 'SHELL_AWS=%s %s %s\n' "$id" "$secret" "$tok"
    fi
  fi
  if [ -n "$reg" ] && [ "$reg" != "$(get_env AWS_REGION_NAME)" ]; then printf 'SHELL_AWS_REGION=%s\n' "$reg"; fi
  return 0
}
# The AWS key check: the key, its secret and the region in .env (or this machine's IAM role), the AWS keys in your shell
# (setup takes those), the aws-cli image and the check's code; and a check passed in the last 24 hours
upd_in_aws() {
  local k
  for k in AWS_AUTH AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_REGION_NAME; do printf '%s=%s\n' "$k" "$(get_env "$k")"; done
  _upd_shell_aws
  printf 'image=%s\n' "$AWS_CLI_IMAGE"
  _upd_fn _setup_aws_check _upd_shell_aws setup_aws_creds setup_instance_role _env_aws_creds_chosen _reject_temporary_creds verify_key_leaving_role \
    aws_cli aws_run aws_run_role
  if [ -n "$(find "$STATE_DIR/update/aws-checked" -mmin -1440 2>/dev/null)" ]; then echo fresh; else echo "stale $RANDOM$RANDOM"; fi
}
# Prices: what the updater reads. It is portal/portal/prices.py (which imports brand.py) run in a throwaway portal container
# (lib/prices.sh refresh_prices): the image's recipe and pinned packages, the catalog files it reads from a mount, whether
# there is a portal image to run it in, whether prices are updated at all, the catalog's prices, and the price file's age
# (fresh: written in the last 12 hours — the portal asks the sources itself every 24 h). Not the image's ID: the rest of the
# portal (a page's script) is none of its business, and every release changes that (JON-972).
upd_in_prices() {
  # (a case, not grep -q: it ends the pipe early and pipefail then reads the pipeline as a failure)
  case "$(_upd_local_ids)" in *'/portal:local'*) echo portal-image=here ;; *) echo portal-image=missing ;; esac
  printf 'updates=%s region=%s\n' "$(get_env PRICE_UPDATES)" "$(get_env AWS_REGION_NAME)"
  # (the container always reads ./catalog/prices.tsv, whatever PRICES_CATALOG says; the portal's compose block is not hashed:
  # all of compose would run this step again on nearly every release)
  _upd_files "$(prices_catalog)" "$STACK_DIR"/catalog/prices.tsv "$STACK_DIR"/lib/prices.sh "$STACK_DIR"/catalog/models.tsv "$STACK_DIR"/catalog/aws-price-map.tsv \
    "$STACK_DIR"/portal/portal/prices.py "$STACK_DIR"/portal/portal/brand.py "$STACK_DIR"/portal/portal/__init__.py \
    "$STACK_DIR"/portal/requirements.txt "$STACK_DIR"/portal/Dockerfile
  _upd_fn refresh_prices _setup_prices use_best_prices
  if [ "$(get_env PRICE_UPDATES)" = false ] || [ -n "$(find "$(prices_meta)" -mmin -720 2>/dev/null)" ]; then echo fresh; else echo "stale $RANDOM$RANDOM"; fi
}
# LiteLLM's config: everything render_config reads (.env, the catalog, the models found, the prices in use, the web search
# backend, the template code) and what it wrote (a config or hook that was changed by hand is written again)
upd_in_litellm_config() {
  _upd_env_early "^(LITELLM_KEY_[A-Z_]*|OPENWEBUI_API_KEY|LITELLM_UI_USER|OWUI_[A-Z_]*|CLAUDE_BEDROCK_[A-Z_]*|PORTAL_GID|REMOTE_SIDECAR_IP|LOCALGIT_CADDY_IP)="
  printf 'admin=%s\n' "$(get_env LITELLM_DB_ADMIN_READY)"
  catalog_rows 2>/dev/null | cksum
  _upd_files "$STACK_DIR/litellm/enabled-models.txt" "$STACK_DIR/litellm/probe-results.tsv" "$STACK_DIR/litellm/config.yaml" \
    "$STACK_DIR/litellm/bn_hooks.py" "$STACK_DIR/litellm/code-models.tsv" "$STACK_DIR/searxng/settings.yml" \
    "$STACK_DIR"/lib/models.sh "$STACK_DIR"/lib/websearch.sh "$STACK_DIR"/lib/code_models.sh "$STACK_DIR"/lib/explabs.sh \
    "$STACK_DIR"/lib/openrouter.sh "$STACK_DIR"/lib/local_models.sh "$STACK_DIR"/lib/litellm-hooks/bn_hooks.py
  prices_identity 2>/dev/null
  printf 'search=%s\n' "$(websearch_backend 2>/dev/null)"
  _upd_files "$STATE_DIR"/explabs-key.sha "$STATE_DIR"/openrouter-models-auto
  _upd_fn render_config _setup_websearch_render choose_defaults
}
# Voice (the choice of Bedrock speech-to-text from the models found)
upd_in_voice() {
  _upd_env_early; printf 'stt=%s\n' "$(get_env STT_PROVIDER)"
  _upd_files "$STACK_DIR/litellm/probe-results.tsv" "$STACK_DIR"/lib/stt.sh "$STATE_DIR/stt-start-failed"
  _upd_fn stt_after_probe stt_sync_env
}
# The speech-to-text container: its sources, the week of its ffmpeg layer, the compose files and the mark of a start that failed
upd_in_stt_service() {
  _upd_env_early; _upd_tree "$STACK_DIR/stt"; stt_apk_week; _upd_compose_early
  _upd_files "$STATE_DIR/stt-start-failed" "$STATE_DIR/stt-service" "$STACK_DIR"/lib/stt.sh
  _upd_local_ids | grep '/stt:local'
  _upd_fn stt_setup_service _stt_build_and_up _stt_build
}
# LiteLLM's virtual keys and its admin account (kept in its database): the budgets (.env), the keys as they are now, LiteLLM's
# image (the compose files), the database's volume (one made again holds no key) and the code
upd_in_keys() {
  _upd_env_early; _upd_keys 'LITELLM_KEY_CLAUDE_CODE LITELLM_KEY_OPENWEBUI LITELLM_KEY_SETUP LITELLM_DB_ADMIN_READY'; _upd_compose_early
  printf 'pgdata=%s\n' "$(docker volume inspect --format '{{.CreatedAt}}' "$(project_name)_pgdata" 2>/dev/null || echo missing)"
  _upd_fn _setup_litellm_keys ensure_virtual_key setup_litellm_admin ensure_litellm_db_admin litellm_admin_id litellm_admin_id_migrate litellm_admin_rename_sql alert_pct_mark
}
# The portal sign-in and Chat's API key, and the Open WebUI syncs (models, prices, banner; the banner lives in Open WebUI's
# memory): the same Open WebUI container, and what the syncs send it
upd_in_signin() {
  _upd_env_early; _upd_keys; _upd_container_of open-webui; _upd_local_ids | grep -E '/(portal|open-webui):local'
  _upd_fn _setup_portal_signin settings_reconcile ensure_openwebui_api_key portal_session_start
}
upd_in_syncs() {
  _upd_env_early; _upd_keys; _upd_container_of open-webui; _upd_local_ids | grep '/open-webui:local'
  catalog_rows 2>/dev/null | cksum; prices_identity 2>/dev/null
  _upd_files "$STACK_DIR/litellm/enabled-models.txt" "$STATE_DIR/openrouter-owui-synced" "$STATE_DIR/explabs-owui-synced" "$STACK_DIR"/lib/owui.sh "$STACK_DIR"/lib/openrouter.sh
  _upd_tree "$STACK_DIR/owui"
  _upd_fn _setup_owui_syncs sync_openwebui_models owui_install_cost_filter owui_install_handoff_action sync_budget_banner openrouter_sync_owui explabs_sync_owui stt_sync_owui
}
# The built-in SearXNG and the git server (Forgejo): their settings, compose files and code. The compose files carry their
# pinned images; compose itself recreates a container whose image or settings changed (config_sums), the step only checks.
upd_in_searxng() {
  _upd_env_early; _upd_compose_early; _upd_files "$STACK_DIR/searxng/settings.yml" "$STACK_DIR"/lib/websearch.sh
  _upd_fn websearch_builtin_up websearch_searxng_write websearch_builtin_on
}
upd_in_gitserver() {
  _upd_env_early; _upd_compose_early; _upd_files "$STACK_DIR"/lib/localgit.sh "$STATE_DIR"/localgit/tls/*
  _upd_fn localgit_start localgit_secrets localgit_tls_ensure
}
# The git server's account and the Code page's host (set in the Code page's container): the forgejo CLI (its image: the compose
# files), the code container's importer (server/import-host.mjs; the container's identity: a new image is a new container), the
# certificate and the code. Not the portal's or Open WebUI's image: the step reads nothing from them (JON-972).
upd_in_gitafter() {
  _upd_env; _upd_compose
  _upd_files "$STATE_DIR"/localgit/tls/* "$STACK_DIR"/lib/localgit.sh "$STACK_DIR"/lib/code.sh "$STACK_DIR"/code/server/import-host.mjs
  # (the search token is .env's, left out of _upd_env: whether there is one, so a lost one is made again; and the git
  # server's container: one made again may hold no owner account, as after a restored backup)
  [ -n "$(get_env LOCALGIT_READ_TOKEN)" ] && echo token=set || echo token=none
  { dc ps -q code terminal 2>/dev/null | tr '\n' ' '; } | awk '{ print "ctr " $0 }'
  { dc ps -q forgejo 2>/dev/null | tr '\n' ' '; } | awk '{ print "git " $0 }'
  _upd_fn localgit_after_up localgit_ensure_admin localgit_register_host
}
# The web search check (one search through LiteLLM) and the smoke test: LiteLLM's container, its config, models and keys
upd_in_websearch() {
  _upd_env_early; _upd_keys LITELLM_KEY_SETUP; _upd_container_of litellm; printf 'cfg=%s\n' "$(litellm_compose_sum)"
  printf 'fp=%s\n' "$(_ws_search_fp "$(websearch_backend 2>/dev/null)" 2>/dev/null | _upd_sum)"
  _upd_files "$STACK_DIR/litellm/enabled-models.txt" "$STACK_DIR"/lib/websearch.sh
  _upd_fn websearch_after_start websearch_search_check websearch_report
}
upd_in_smoke() {
  _upd_env; _upd_keys; _upd_container_of litellm; printf 'cfg=%s\n' "$(litellm_compose_sum)"
  _upd_files "$STACK_DIR/litellm/enabled-models.txt"; _upd_compose
  # (the checks themselves: a release that changes any of them runs them once)
  _upd_fn _setup_smoke_test cmd_test _check _test_portal ensure_portal_reachable _test_checks _test_group _test_group_die \
    _test_wait _test_checks_stop _test_litellm _test_mcp stt_test_checks terminal_test_checks projects_test_checks code_test_checks
}
# The Code page on by default: the Code and terminal settings, their failure marks and the workspace folder
upd_in_codedefault() {
  _upd_env; _upd_files "$STATE_DIR"/code-default-failed "$STACK_DIR"/lib/code.sh
  [ -d "$(get_env TERMINAL_WORKSPACE)" ] && echo workspace-here || echo workspace-missing
  _upd_fn code_default_on code_default_wanted _code_default_skip
}

# upd_hash NAME -> the digest of the step's inputs now
# (through a file, so a grep that finds nothing is not a failure; called as $(upd_hash …), a subshell: what an input keeps — the
# images' IDs, the containers — is gone with it, and the next digest asks Docker again. .env is read once for it, as dc reads
# it (_env_snap, lib/common.sh): the inputs' some 4 to 40 get_env then run no awk each; a digest only reads .env, and a set_env
# would drop the snapshot. A local: for this digest alone. JON-972.)
upd_hash() {
  local t h t0='' _dc_env_snap=0
  [ -z "$_UPD_PROF" ] || t0="$(_ms_now)"
  ! _env_snap || _dc_env_snap=1
  t="$(mktemp)" || return 1
  { printf 'v1 %s %s\n' "$(project_name)" "$STACK_DIR"; "upd_in_$1" || true; } > "$t" 2>/dev/null
  h="$(_upd_sum < "$t")"
  ! upd_trace_on || _upd_trace "${UPD_TRACE_ROLE:-note}" "$1" "$t"
  rm -f "$t"
  [ -z "$t0" ] || _upd_prof_digest "$t0" "$1"
  printf '%s\n' "$h"
}
# DEVOS_ADE_UPD_TRACE=1, or a file .state/update/trace-on (the e2e upgrade test's stack): each digest's inputs are also kept
# as text in .state/update/trace/ (NAME.same: compared before the step; NAME.note: noted after it; the setup before's in
# trace.prev/), the value of every NAME=VALUE line and every comment as its checksum — .env and the keys are never written.
# What made a step run: the diff of trace.prev/NAME.note (or .same, when it was skipped) and trace/NAME.same.
upd_trace_on() { [ -n "${DEVOS_ADE_UPD_TRACE:-}" ] || [ -f "$STATE_DIR/update/trace-on" ]; }
_upd_trace() {   # ROLE NAME FILE
  local d="$STATE_DIR/update/trace"
  mkdir -p "$d" 2>/dev/null && chmod 700 "$d" 2>/dev/null || return 0
  # (one awk for the whole file, its own checksum of each value: a process for each line made a traced setup half a minute
  # slower, and the profile beside it wrong)
  LC_ALL=C awk 'BEGIN { for (i = 1; i < 256; i++) ord[sprintf("%c", i)] = i }
    function sum(s,   h, i) { h = 7; for (i = 1; i <= length(s); i++) h = (h * 31 + ord[substr(s, i, 1)]) % 2147483647; return h }
    /^#/ { print "# " sum($0); next }
    /^[A-Za-z_][^=]*=/ { e = index($0, "="); print substr($0, 1, e - 1) "=" sum(substr($0, e + 1)); next }
    { print }' "$3" > "$d/$2.$1" 2>/dev/null || true
  chmod 600 "$d/$2.$1" 2>/dev/null || true
}
# With the trace on, the setup's calls too: each docker, curl and sleep, one line each in trace/calls.tsv — its milliseconds,
# the command (docker's subcommand, compose's after it), the four functions it was called from and when it started (ms since
# the setup began); never an argument, so never a value. Each step's start and end are lines too ("0 step begin|end LABEL"),
# so the time between calls is placed. Where the steps that always run spend their time (JON-972: an update in 30 s),
# measured rather than guessed. What is called stays what it was (a function of that name — a test's stub — or the
# program): it is only timed.
# upd_prof_begin [FILE] — into FILE: the setup's is trace/calls.tsv (the default); ./stack update's own steps, the backup
# and the clean-up, have files of their own in job-trace/ (each setup moves trace/ aside)
_UPD_PROF=''; _UPD_PROF_T0=0
upd_prof_begin() {
  local f="${1:-$STATE_DIR/update/trace/calls.tsv}" d n
  d="${f%/*}"
  upd_trace_on || return 0
  mkdir -p "$d" 2>/dev/null && chmod 700 "$d" 2>/dev/null || return 0
  : > "$f" 2>/dev/null && chmod 600 "$f" 2>/dev/null || return 0
  _UPD_PROF_T0="$(_ms_now)"; case "$_UPD_PROF_T0" in '' | *[!0-9]*) _UPD_PROF_T0=0 ;; esac
  [ -z "$_UPD_PROF" ] || { _UPD_PROF="$f"; return 0; }   # (wrapped once: a wrapper of the wrapper would call itself)
  _UPD_PROF="$f"
  for n in docker curl sleep; do
    if [ "$(type -t "$n")" = function ]; then eval "_upd_prof_was_$n$(declare -f "$n" | sed '1s/^[^ (]*//')"
    elif type -P "$n" > /dev/null 2>&1; then eval "_upd_prof_was_$n() { command $n \"\$@\"; }"
    else continue; fi
    eval "$n() { local _t _rc=0; _t=\"\$(_ms_now)\"; _upd_prof_was_$n \"\$@\" || _rc=\$?; _upd_prof \"\$_t\" $n \"\$@\"; return \"\$_rc\"; }"
  done
}
_upd_prof() {   # START_MS NAME ARGS... — the line of one call
  local t="$1" w="$2" pre="docker " a skip='' now
  shift 2
  if [ "$w" = docker ]; then
    w="docker ?"
    for a in "$@"; do
      if [ -n "$skip" ]; then skip=''; continue; fi
      case "$a" in
        -f | -p | --file | --project-name | --profile | --env-file | --project-directory | --progress | --ansi | -H | --host | --context | --config | --log-level) skip=1 ;;
        -*) ;;
        compose) pre="docker compose."; w="${pre}?" ;;
        up | down | ps | config | build | pull | push | exec | run | logs | images | create | start | stop | restart | rm | kill | port | top | version | ls | cp | wait | events | inspect | image | network | volume | container | info | buildx | builder | tag | save | load | system | context)
          w="$pre$a"; break ;;
        *) w="${pre}other"; break ;;
      esac
    done
  fi
  now="$(_ms_now)"
  case "$t$now" in '' | *[!0-9]*) return 0 ;; esac
  printf '%s\t%s\t%s<%s<%s<%s\t%s\n' "$((now - t))" "$w" "${FUNCNAME[2]:-main}" "${FUNCNAME[3]:-main}" "${FUNCNAME[4]:-main}" "${FUNCNAME[5]:-main}" \
    "$((t - _UPD_PROF_T0))" >> "$_UPD_PROF" 2>/dev/null || true
}
# _upd_prof_digest START_MS NAME — one digest in the profile: "MS digest NAME<same|note START", its whole time (the docker
# calls it made have lines of their own too); the time between the steps of an update is mostly these (JON-972)
_upd_prof_digest() {
  local now
  now="$(_ms_now)"; case "$1$now" in '' | *[!0-9]*) return 0 ;; esac
  printf '%s\tdigest\t%s<%s\t%s\n' "$((now - $1))" "$2" "${UPD_TRACE_ROLE:-note}" "$(($1 - _UPD_PROF_T0))" >> "$_UPD_PROF" 2>/dev/null || true
}
# upd_prof_mark begin|end LABEL — a step's start or end in the profile (phase_start, phase_line); nothing without one
upd_prof_mark() {
  local now
  [ -n "$_UPD_PROF" ] || return 0
  now="$(_ms_now)"; case "$now" in '' | *[!0-9]*) return 0 ;; esac
  printf '0\tstep\t%s %s\t%s\n' "$1" "$(printf '%s' "$2" | LC_ALL=C tr -c ' -~' ' ' | cut -c1-80)" "$((now - _UPD_PROF_T0))" >> "$_UPD_PROF" 2>/dev/null || true
}
# The shell's own time, line by line (JON-972: an update in 30 s, measured rather than guessed): with the trace on, a file
# .state/update/profile-on and bash 5 (its EPOCHREALTIME: never macOS's bash 3.2), a DEBUG trap (set -T: in functions and
# subshells too) appends each command's time until the next to trace/profile.raw — microseconds, the subshell depth,
# FUNCTION@FILE:LINE (the depth counted from the shell that began the setup); never a command's text or a value. The end of a setup that succeeded (upd_commit) sums it into
# trace/profile.tsv: ms, count, depth, place, the 400 biggest. Depth 0 is the setup's own shell (its lines add up to the
# setup's time); a line that starts a subshell — $( ), a pipe — includes that subshell's time, and the subshell's own
# lines are there too at depth 1 and more. A ( … ) subshell, and a for loop's word list, get no trap of their own: their
# time goes to the line before them (dc's compose call shows as _text_of's last line). The switch is used once: removed when a setup starts with it. It slows the
# shell's own work (about twice): the e2e upgrade test turns it on for an apply of its own, never a timed one. A setup
# that fails keeps the trap until it exits, and leaves profile.raw (so may a background job that outlives the setup;
# the next traced setup moves trace/ away). Errexit applies inside a trap: the write is guarded,
# and nothing in it prints (inside $( ) that would be captured). The trap's variables are _UPD_SP_*, a name nothing else
# uses (it runs inside every function); it keeps $? for the command it comes before, and sets $_ (nothing here reads it).
_UPD_SP=0; _UPD_SP_RAW=''
upd_shprof_stop() { [ "$_UPD_SP" = 1 ] || return 0; trap - DEBUG; set +T; _UPD_SP=0; }
upd_shprof_begin() {
  upd_shprof_stop   # (a second begin starts again, or not at all: never a trap left from the first)
  [ -n "$_UPD_PROF" ] && [ -f "$STATE_DIR/update/profile-on" ] && [ -n "${EPOCHREALTIME:-}" ] || return 0
  rm -f "$STATE_DIR/update/profile-on" 2>/dev/null || true
  _UPD_SP_RAW="$STATE_DIR/update/trace/profile.raw"
  { : > "$_UPD_SP_RAW" && chmod 600 "$_UPD_SP_RAW"; } 2>/dev/null || return 0
  _UPD_SP_L='main@:0'; _UPD_SP_F=''; _UPD_SP_X=0; _UPD_SP_D0="$BASH_SUBSHELL"; _UPD_SP_T="${EPOCHREALTIME//[!0-9]/}"; _UPD_SP=1
  set -T
  trap '_UPD_SP_X="${EPOCHREALTIME//[!0-9]/}"; { printf "%s\t%s\t%s\n" "$(( _UPD_SP_X - _UPD_SP_T ))" "$(( BASH_SUBSHELL - _UPD_SP_D0 ))" "$_UPD_SP_L" >> "$_UPD_SP_RAW"; } 2>/dev/null || :; _UPD_SP_F="${BASH_SOURCE[0]:-}"; _UPD_SP_L="${FUNCNAME[0]:-main}@${_UPD_SP_F##*/}:$LINENO"; _UPD_SP_T="${EPOCHREALTIME//[!0-9]/}"' DEBUG
}
upd_shprof_end() {
  [ "$_UPD_SP" = 1 ] || return 0
  upd_shprof_stop
  local f="${_UPD_SP_RAW%/*}/profile.tsv"
  { LC_ALL=C awk -F '\t' 'NF == 3 && $1 ~ /^-?[0-9]+$/ && $2 ~ /^[0-9]+$/ { k = $2 "\t" $3; t[k] += $1; n[k]++ }
      END { for (k in t) printf "%d\t%d\t%s\n", t[k] / 1000, n[k], k }' "$_UPD_SP_RAW" |
      LC_ALL=C sort -t "$(printf '\t')" -k1,1nr | head -n 400; } 2>/dev/null > "$f" || true
  chmod 600 "$f" 2>/dev/null || true
  rm -f "$_UPD_SP_RAW" 2>/dev/null || true
}
upd_in_defaults() { upd_in_litellm_config; }
upd_in_setupkey() { upd_in_keys; }
# upd_same NAME -> 0 when update mode is on and the step's inputs are what they were after the last successful setup
upd_same() {
  local prev now
  [ "$UPD_MODE" = 1 ] || return 1
  prev="$(printf '%s\n' "$UPD_PREV" | awk -F'\t' -v n="$1" '!f && $1 == n { print $2; f = 1 }')"
  [ -n "$prev" ] || return 1
  UPD_H="$(UPD_TRACE_ROLE=same UPD_ENV_OVL="$UPD_ENV_OVERLAY" upd_hash "$1")"
  [ -n "$UPD_H" ] && [ "$UPD_H" = "$prev" ]
}
UPD_H=''
# upd_note NAME [HASH] — NAME's digest, as it is now (or HASH, when upd_same just made it), for upd_commit
upd_note() {
  local h
  [ "$UPD_RECORD" = 1 ] || return 0
  h="${2:-$(upd_hash "$1")}"
  UPD_NOW="$(printf '%s\n' "$UPD_NOW" | awk -F'\t' -v n="$1" '$1 != n && NF')"   # (a step noted twice keeps its last digest)
  UPD_NOW="${UPD_NOW}${UPD_NOW:+
}$1	$h"
}

# upd_gate [-s] NAME LABEL WHY CMD... — CMD as a timed step (timed_step; -s: CMD times itself, as a phase of its own); in update
# mode, when NAME's inputs did not change since the last successful setup, not run at all: "LABEL: not run — WHY" and a step
# of its own on Home's card, ready in 0 s (skipped). A step that ran or was skipped is noted for upd_commit; one that failed
# is not. UPD_SKIPPED says which it was.
UPD_SKIPPED=0
upd_gate() {
  local self=0 name label why rc
  [ "${1:-}" != -s ] || { self=1; shift; }
  name="$1"; label="$2"; why="$3"; shift 3
  UPD_SKIPPED=0
  if upd_same "$name"; then
    log "$label: not run — $why"; plan_step_end "$label" skipped "$why"; log "$label ready (skipped)"
    # (when the comparison counted keys config apply applied, the digest noted is .env's own: the next update's)
    if [ "$UPD_ENV_OVERLAY" = 1 ]; then upd_note "$name"; else upd_note "$name" "$UPD_H"; fi
    UPD_SKIPPED=1; return 0
  fi
  if [ "$self" = 1 ]; then "$@"; rc=$?; else timed_step "$label" "$@"; rc=$?; fi
  [ "$rc" != 0 ] || upd_note "$name"
  return "$rc"
}

# upd_start_all_ok -> 0 when an update may start every service with one compose up: update mode, and the ports and settings, the
# keys and admin account, the voice settings and the speech-to-text container all unchanged — so no key is to be made or
# changed before Open WebUI starts with it, and nothing started later changes what Open WebUI was started with.
UPD_SETTINGS_SKIPPED=0
upd_start_all_ok() {
  [ "$UPD_MODE" = 1 ] && [ "$UPD_SETTINGS_SKIPPED" = 1 ] || return 1
  [ -n "$(get_env LITELLM_KEY_CLAUDE_CODE)" ] && [ -n "$(get_env LITELLM_KEY_OPENWEBUI)" ] && [ -n "$(get_env LITELLM_KEY_SETUP)" ] &&
    [ -n "$(get_env OPENWEBUI_API_KEY)" ] && [ "$(get_env LITELLM_DB_ADMIN_READY)" = true ] || return 1
  upd_same keys && upd_same voice && upd_same stt_service
}
