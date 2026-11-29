# shellcheck shell=bash
# shellcheck disable=SC2010  # ls | grep -c over our own temp files (plain names)
# Task 13: backup / restore / update / rotate-aws / uninstall — Docker and AWS are stubbed.
. "$STACK_DIR/lib/commands.sh"
# ./stack update checks the containers it recreated (lib/versions.sh: tests/test_versions.sh): no Docker here
update_verify_images() { :; }
# Never touch real Docker images from these tests (lib/images.sh is covered by tests/test_images.sh).
images_snapshot_before() { :; }; images_after_update() { :; }; disk_line() { echo "Disk: (stub)"; }

_stub_dc() { # logs every dc call; pg_dump prints a fake dump unless PG_FAIL=1
  dc() {
    echo "dc $*" >> "$TMP/calls"
    case "$*" in
      *pg_dump*) : > "$TMP/dumped"; [ "${PG_FAIL:-0}" = 1 ] && { echo "pg_dump: connection refused" >&2; return 1; }; local args="$*"; printf 'PGDMP-%s' "${args##* }" ;;
      *"exec -T postgres true") [ "${PG_EXEC_FAIL:-0}" != 1 ] || return 1 ;;
      "ps -q --status running forgejo" | "ps -aq forgejo") [ "${LG_RUNNING:-0}" != 1 ] || echo cid123 ;;
      *"pg_restore --list"*) cat > /dev/null; [ "${LIST_EMPTY:-0}" = 1 ] || echo "1; 0 0 ENCODING - ENCODING" ;;
      *pg_restore*) cat > "$TMP/restored.$(echo "$*" | sed 's/.* -d \([a-z]*\).*/\1/')" ;;
    esac
    return 0
  }
  s3_job() { echo "s3 $*" >> "$TMP/calls"; mkdir -p "$1/s3/shared"; }
  chat_proxy_rm() { echo "chat_proxy_rm" >> "$TMP/calls"; }   # (Chat's own egress proxy: lib/terminal.sh, by its labels)
  _stub_gitdata_docker
}

# The git server's volume (JON-1012): LG_VOL=1 = the volume exists; LG_RUNNING=1 = forgejo is up (container cid123); TAR_FAIL=1 =
# the copy breaks.
# docker volume inspect / docker run (the throwaway tar container) are logged to calls; a "backup" run writes a real tar.gz
# of $TMP/gitsrc into the folder mounted at /backup, a "restore" run extracts the one it finds there into $TMP/gitvol.
_stub_gitdata_docker() {
  docker() {
    # (the backup's space check reads the volume's size in a throwaway container: answered, not logged — the tests below count the copies)
    case "$*" in *"du -sk /v"*) echo 2048; return 0 ;; esac
    echo "docker $*" >> "$TMP/calls"
    case "$1 $2" in
      "volume inspect") case "$3" in *code-state) [ "${CS_VOL:-0}" = 1 ] ;; *) [ "${LG_VOL:-0}" = 1 ] ;; esac ;;
      "image inspect") [ "${CODE_IMG:-1}" = 1 ] ;;
      # (the git server's own container, stopped and started by Docker around the copy; DK_STOP_FAIL / DK_START_FAIL=1 refuse)
      "stop "*) [ "${DK_STOP_FAIL:-0}" != 1 ] ;;
      "start "*) [ "${DK_START_FAIL:-0}" != 1 ] ;;
      "run --rm")
        local a host='' script=''
        for a in "$@"; do case "$a" in *:/backup*) host="${a%%:/backup*}" ;; esac; script="$a"; done
        case "$script" in
          # the Code page's records (JON-1559): its backup script runs for real on $TMP/codesrc (its /v and /backup swapped for
          # folders here); its restore unpacks the archive it finds into $TMP/codevol
          */backup/codestate.tar.gz*)
            [ "${CS_TAR_FAIL:-0}" != 1 ] || { echo "tar: boom" >&2; return 1; }
            # (CS_WAIT_DUMP=1: the copy waits, bounded, until the first database dump has been made: it only gets there when
            # it runs beside the dumps and not before them)
            if [ "${CS_WAIT_DUMP:-0}" = 1 ]; then i=0; while [ ! -e "$TMP/dumped" ] && [ "$i" -lt 40 ]; do sleep 0.1; i=$((i + 1)); done; [ -e "$TMP/dumped" ] || return 1; fi
            ( umask 022; sh -c "$(printf '%s' "$script" | sed -e "s#-A /v)#-A $TMP/codesrc)#" -e "s#-C /v #-C $TMP/codesrc #" -e "s#/backup/#$host/#g")" ) ;;
          # (its restore: stage unpacks into the staging folder — CS_STAGE_FAIL=1 breaks it; swap and all leave the volume as the archive)
          *LG_ARCH=codestate.tar.gz*)
            case "$script" in
              M=stage*) [ "${CS_STAGE_FAIL:-0}" != 1 ] || { echo "tar: cannot extract" >&2; return 1; } ;;
              *) rm -rf "$TMP/codevol"; mkdir -p "$TMP/codevol"; tar -C "$TMP/codevol" -xzf "$host/codestate.tar.gz" ;;
            esac ;;
          *czf*) [ "${TAR_FAIL:-0}" != 1 ] || { echo "tar: boom" >&2; return 1; }
                 tar -C "$TMP/gitsrc" -czf "$host/gitdata.tar.gz" . ;;
          *xzf*) rm -rf "$TMP/gitvol"; mkdir -p "$TMP/gitvol"; tar -C "$TMP/gitvol" -xzf "$host/gitdata.tar.gz" ;;
        esac ;;
      *) return 1 ;;
    esac
  }
}

test_backup_writes_dumps_env_and_buckets() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"
  printf 'LITELLM_SALT_KEY=sk-salt\n' > "$ENV_FILE"; _stub_dc
  cmd_backup 2> "$TMP/err"
  assert_eq "$LAST_BACKUP" "backups/$(ls "$STACK_DIR/backups")"
  assert_eq "$(trap -p EXIT)" ""
  d="$(ls -d "$STACK_DIR"/backups/*)"
  assert_eq "$(cat "$d/litellm.dump")" "PGDMP-litellm"
  assert_eq "$(cat "$d/openwebui.dump")" "PGDMP-openwebui"
  assert_eq "$(cat "$d/.env")" "LITELLM_SALT_KEY=sk-salt"
  assert_eq "$(ls -l "$d/.env" | cut -c1-10)" "-rw-------"
  assert_eq "$(ls -l "$d/litellm.dump" | cut -c1-10)" "-rw-------"
  assert_eq "$(ls -ld "$d" | cut -c1-10)" "drwx------"
  assert_contains "$(cat "$TMP/calls")" "s3 $d.partial"
  assert_eq "$(ls "$STACK_DIR/backups" | grep -c partial || true)" 0
  assert_contains "$(cat "$TMP/err")" "backup written to backups/"
}

test_backup_failure_leaves_no_complete_looking_backup() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc; PG_FAIL=1
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not dump database litellm"
  assert_contains "$out" "incomplete backup was removed"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
}

_mk_gitsrc() { STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; sed -n '/^  forgejo:/,/^    image:/p' "$T_ROOT/compose.yaml" > "$STACK_DIR/compose.yaml"; mkdir -p "$TMP/gitsrc/git/repositories/jon" "$TMP/gitsrc/gitea/conf"; echo "ref: refs/heads/main" > "$TMP/gitsrc/git/repositories/jon/HEAD"; echo "SECRET_KEY = k" > "$TMP/gitsrc/app.ini"; }

test_backup_includes_the_git_servers_volume_when_it_is_on() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  cmd_backup 2> "$TMP/err"
  d="$(ls -d "$STACK_DIR"/backups/*)"
  assert_eq "$(tar -xzOf "$d/gitdata.tar.gz" ./app.ini)" "SECRET_KEY = k"   # app.ini (its SECRET_KEY) is kept, not stripped
  assert_eq "$(ls -l "$d/gitdata.tar.gz" | cut -c1-10)" "-rw-------"
  assert_contains "$(cat "$TMP/err")" "git server"
  assert_contains "$(cat "$TMP/calls")" "docker volume inspect"
  assert_contains "$(cat "$TMP/calls")" ":/v:ro"      # the volume is only read
}

_mk_codesrc() { mkdir -p "$TMP/codesrc/git" "$TMP/codesrc/imports"; echo '{"hosts":[]}' > "$TMP/codesrc/git/hosts.json"; echo '{"rows":[]}' > "$TMP/codesrc/imports/index-p1.json"; }

test_backup_includes_the_code_pages_records_with_mode_600_and_no_stop() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_codesrc
  printf 'CODE_ENABLED=true\nLOCALGIT=off\n' > "$ENV_FILE"; _stub_dc; CS_VOL=1
  cmd_backup 2> "$TMP/err"
  d="$(ls -d "$STACK_DIR"/backups/*)"
  assert_eq "$(tar -xzOf "$d/codestate.tar.gz" ./git/hosts.json)" '{"hosts":[]}'
  assert_eq "$(ls -l "$d/codestate.tar.gz" | cut -c1-10)" "-rw-------"
  assert_contains "$(cat "$TMP/err")" "the Code page's records"
  assert_contains "$(grep 'docker run' "$TMP/calls")" "_code-state:/v:ro"      # only read
  # the page keeps running: every writer renames a whole file over the record
  assert_not_contains "$(cat "$TMP/calls")" "docker stop"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
  # nothing from the volume in the messages
  assert_not_contains "$(cat "$TMP/err")" "hosts.json"
  assert_not_contains "$(cat "$TMP/err")" "index-p1"
}

test_backup_skips_the_code_pages_records_when_the_page_is_off_or_there_is_nothing_to_copy() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_codesrc
  printf 'CODE_ENABLED=false\nLOCALGIT=off\n' > "$ENV_FILE"; _stub_dc; CS_VOL=1
  cmd_backup 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR"/backups/*/codestate.tar.gz 2>/dev/null | wc -l | tr -d ' ')" 0
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  assert_not_contains "$(cat "$TMP/err")" "Code page"
  # on, but no volume yet / no image built yet
  rm -rf "$STACK_DIR/backups"; : > "$TMP/calls"; printf 'CODE_ENABLED=true\nLOCALGIT=off\n' > "$ENV_FILE"; CS_VOL=0
  cmd_backup 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR"/backups/*/codestate.tar.gz 2>/dev/null | wc -l | tr -d ' ')" 0
  rm -rf "$STACK_DIR/backups"; CS_VOL=1; CODE_IMG=0
  cmd_backup 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR"/backups/*/codestate.tar.gz 2>/dev/null | wc -l | tr -d ' ')" 0
  # on, a volume with nothing in it: no archive (an empty one would fail its own check at restore)
  rm -rf "$STACK_DIR/backups" "$TMP/codesrc"; CODE_IMG=1; mkdir -p "$TMP/codesrc"
  cmd_backup 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR"/backups/*/codestate.tar.gz 2>/dev/null | wc -l | tr -d ' ')" 0
  assert_contains "$(cat "$TMP/err")" "backup written to"
}

test_a_failed_copy_of_the_code_pages_records_removes_the_incomplete_backup() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_codesrc
  printf 'CODE_ENABLED=true\nLOCALGIT=off\n' > "$ENV_FILE"; _stub_dc; CS_VOL=1; CS_TAR_FAIL=1
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not copy the Code page's records"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
}

test_backup_skips_the_git_server_when_it_is_off_or_has_no_volume() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=off\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  cmd_backup 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR"/backups/*/gitdata.tar.gz 2>/dev/null | wc -l | tr -d ' ')" 0
  assert_not_contains "$(cat "$TMP/calls")" "docker stop"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop forgejo"
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  # on, but no volume yet (the server never started)
  rm -rf "$STACK_DIR/backups"; : > "$TMP/calls"; printf 'LOCALGIT=on\n' > "$ENV_FILE"; LG_VOL=0
  cmd_backup 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR"/backups/*/gitdata.tar.gz 2>/dev/null | wc -l | tr -d ' ')" 0
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
}

test_backup_stops_forgejo_around_the_copy_and_starts_it_again() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  cmd_backup 2> "$TMP/err"
  c="$(grep -n 'docker stop\|docker run\|docker start\|dc stop\|dc start' "$TMP/calls" | sed 's/^[0-9]*://' | cut -c1-20)"
  # (Docker's own stop and start of the container that ran: no compose call, JON-972)
  assert_eq "$c" "docker stop cid123
docker run --rm --ne
docker start cid123"
  # it was not running to begin with (the owner stopped it): it stays that way
  rm -rf "$STACK_DIR/backups"; : > "$TMP/calls"; LG_RUNNING=0
  cmd_backup 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" "docker start"
  assert_not_contains "$(cat "$TMP/calls")" "dc start forgejo"
  assert_contains "$(cat "$TMP/calls")" "docker run"
}

test_backup_never_leaves_forgejo_stopped_even_when_the_copy_fails() {
  # INVARIANT (JON-1012): a backup never leaves the git server stopped.
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1; TAR_FAIL=1
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not copy the git server"
  assert_contains "$out" "incomplete backup was removed"
  assert_eq "$(grep -n 'docker stop\|docker start\|dc stop\|dc start' "$TMP/calls" | sed 's/^[0-9]*://')" "docker stop cid123
docker start cid123"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
  # an interrupt (the shell leaves) in the middle of the copy: the exit hook starts it again
  : > "$TMP/calls"; TAR_FAIL=0
  docker() { echo "docker $*" >> "$TMP/calls"; case "$1 $2" in "volume inspect") return 0 ;; "run --rm") exit 130 ;; esac; }
  ( cmd_backup ) >/dev/null 2>&1 || true
  assert_contains "$(cat "$TMP/calls")" "docker start cid123"
}

# JON-972: the git copy runs beside the dumps. The pg_dump stub waits (up to 5 s) for the git copy's tar container to have
# started; run one after the other, it never does and the dump is marked "alone".
test_backup_copies_the_git_volume_while_the_databases_are_dumped() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  eval "_lc_$(declare -f dc)"; eval "_lc_$(declare -f docker)"
  docker() { case "$1 $2" in "run --rm") : > "$TMP/git.started" ;; esac; _lc_docker "$@"; }
  dc() {
    case "$*" in *"pg_dump"*"litellm") local i=0; while [ ! -e "$TMP/git.started" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
      [ -e "$TMP/git.started" ] && : > "$TMP/overlap" ;; esac
    _lc_dc "$@"
  }
  cmd_backup 2> "$TMP/err"
  assert_eq "$([ -e "$TMP/overlap" ] && echo yes || echo alone)" yes
  # and the backup still holds everything a restore reads
  d="$(ls -d "$STACK_DIR"/backups/*)"
  assert_eq "$(cat "$d/litellm.dump")" "PGDMP-litellm"
  assert_eq "$(cat "$d/openwebui.dump")" "PGDMP-openwebui"
  assert_eq "$(tar -xzOf "$d/gitdata.tar.gz" ./app.ini)" "SECRET_KEY = k"
  assert_eq "$(cat "$d/.env")" "LOCALGIT=on"
  [ -d "$d/s3/shared" ]
  localgit_validate_archive "$d/gitdata.tar.gz"
  _is_backup "$d"
  assert_contains "$(cat "$TMP/calls")" "docker start cid123"
  assert_eq "$(trap -p EXIT)" ""
}

test_a_failed_dump_still_starts_the_git_server_again_and_removes_the_backup() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1; PG_FAIL=1
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not dump database litellm"
  assert_contains "$(cat "$TMP/calls")" "docker start cid123"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
}

test_a_failed_git_copy_fails_the_backup_and_starts_the_server_again() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1; TAR_FAIL=1
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not copy the git server's repositories"
  assert_contains "$(cat "$TMP/calls")" "docker start cid123"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
}

# JON-972 review: the copy runs in a subshell; a signal to it between "stop" and "start" must not leave the server stopped.
# (a parent EXIT hook exists before the fork, as in real use: stack_lock's)
_git_signal_case() { # SIGNAL CALL — CALL: what starts the server again
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  eval "_lc_$(declare -f docker)"
  # shellcheck disable=SC2317
  docker() { case "$1 $2" in "run --rm") echo "docker $*" >> "$TMP/calls"; sh -c 'echo $PPID' > "$TMP/subpid"; kill -"$SIG" "$(cat "$TMP/subpid")"; sleep 1; return 0 ;; esac; _lc_docker "$@"; }
  SIG="$1"; _t_parent_hook() { :; }; on_exit _t_parent_hook
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$(cat "$TMP/calls")" "$2"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
}
test_a_terminated_git_copy_starts_the_server_again() { _git_signal_case TERM "docker start cid123"; }
# (the copy's own hook cannot run: the parent starts the service through compose, by its name)
test_a_killed_git_copy_is_made_up_for_by_the_parent() { _git_signal_case KILL "dc start forgejo"; }

test_a_bucket_copy_failure_during_the_git_copy_starts_the_server_again() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  _backup_buckets_exec() { return 1; }; s3_job() { return 1; }
  if out="$( (cmd_backup) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not copy the object-store buckets"
  assert_contains "$(cat "$TMP/calls")" "docker start cid123"
  assert_eq "$(ls -A "$STACK_DIR/backups" 2>/dev/null)" ""
}

test_an_abort_after_the_fork_waits_for_the_git_copy_before_cleanup_and_unlock() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  : > "$TMP/order"
  eval "_lc_$(declare -f docker)"
  docker() { case "$1 $2" in "run --rm") sleep 1; echo git-done >> "$TMP/order" ;; esac; _lc_docker "$@"; }
  eval "_lc_$(declare -f _cleanup_partial_backup)"
  _cleanup_partial_backup() { echo cleanup >> "$TMP/order"; _lc__cleanup_partial_backup; }
  _t_unlock() { echo unlock >> "$TMP/order"; }
  cp() { exit 1; }   # an abort after the fork that is not a die
  ( on_exit _t_unlock; cmd_backup ) >/dev/null 2>&1 || true
  [[ "$(head -n 1 "$TMP/order")" == "git-done"* ]] || { echo "order: $(cat "$TMP/order")" >&2; return 1; }
  assert_contains "$(cat "$TMP/order")" "cleanup"
}

test_the_volume_job_copies_the_right_volume_with_few_privileges() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'COMPOSE_PROJECT_NAME=pj1\nLOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  cmd_backup 2>/dev/null
  r="$(grep '^docker run' "$TMP/calls")"
  assert_contains "$r" " -v pj1_gitdata:/v:ro "
  assert_contains "$r" "--network none"
  assert_contains "$r" "--cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER"
  assert_contains "$r" "--security-opt no-new-privileges"
}

test_backup_leaves_the_git_server_out_loudly_when_it_cannot_be_stopped() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  DK_STOP_FAIL=1
  cmd_backup 2> "$TMP/err"
  d="$(ls -d "$STACK_DIR"/backups/*)"
  assert_eq "$([ -e "$d/gitdata.tar.gz" ] && echo has || echo none)" none
  assert_eq "$(cat "$d/litellm.dump")" "PGDMP-litellm"   # the rest of the backup stands
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  assert_contains "$(cat "$TMP/err")" "LEFT OUT of this backup"
  assert_contains "$(cat "$TMP/calls")" "docker start cid123"   # (a stop that failed may have stopped it all the same)
}

# JON-972: the git server's container is started again by Docker; failing that, by compose (by the service's name); failing
# both, said loudly. The backup stands either way: the copy was made.
test_the_git_server_is_started_again_through_compose_when_docker_cannot() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1; DK_START_FAIL=1
  cmd_backup 2> "$TMP/err"
  assert_eq "$(grep -n 'docker start\|dc start' "$TMP/calls" | sed 's/^[0-9]*://')" "docker start cid123
dc start forgejo"
  assert_not_contains "$(cat "$TMP/err")" "STILL STOPPED"
  assert_eq "$(ls "$STACK_DIR"/backups/*/gitdata.tar.gz | wc -l | tr -d ' ')" 1
  rm -rf "$STACK_DIR/backups"; : > "$TMP/calls"
  eval "_lc_$(declare -f dc)"
  dc() { case "$*" in "start forgejo") echo "dc start forgejo" >> "$TMP/calls"; return 1 ;; esac; _lc_dc "$@"; }
  cmd_backup 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "THE GIT SERVER IS STILL STOPPED"
  assert_eq "$(ls "$STACK_DIR"/backups/*/gitdata.tar.gz | wc -l | tr -d ' ')" 1
}

# JON-972: a backup (and a restore) starts Postgres and RustFS only when they are not both running already — one container
# each, running, neither starting nor unhealthy: what `up --wait` of the two waits for (RustFS has no health check).
test_the_data_services_are_started_only_when_they_are_not_running() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc
  eval "_lc_$(declare -f dc)"
  dc() {
    case "$*" in
      "ps -a --format {{.Service}} {{.State}} {{.Health}} postgres rustfs")
        echo "dc $*" >> "$TMP/calls"; [ "${DS_FAIL:-0}" != 1 ] || return 1
        [ -z "$DS_ROWS" ] || printf '%s\n' "$DS_ROWS"; return 0 ;;
      "up -d --wait postgres rustfs") echo "dc $*" >> "$TMP/calls"; [ "${UP_FAIL:-0}" != 1 ] ;;
      *) _lc_dc "$@" ;;
    esac
  }
  local want rows got bad=0
  while IFS='|' read -r want rows; do
    : > "$TMP/calls"
    DS_ROWS="$(printf '%b' "$rows")" _data_services_up
    got=skip; ! grep -q 'dc up' "$TMP/calls" || got=up
    [ "$got" = "$want" ] || { echo "rows [$rows]: $got, want $want" >&2; bad=1; }
    grep -q 'dc ps' "$TMP/calls" || { echo "rows [$rows]: Docker's list was not read" >&2; bad=1; }
  done <<'CASES'
skip|postgres running healthy\nrustfs running
skip|rustfs running\npostgres running healthy
up|postgres running starting\nrustfs running
up|postgres running unhealthy\nrustfs running
up|postgres exited\nrustfs running
up|postgres running healthy\nrustfs exited
up|postgres running healthy\nrustfs restarting
up|postgres running healthy\nrustfs paused
up|postgres running healthy
up|rustfs running
up|postgres running healthy\npostgres running healthy\nrustfs running
up|postgres running healthy\nrustfs running\nlitellm running healthy
up|
CASES
  # (the list cannot be read: compose decides)
  : > "$TMP/calls"; DS_ROWS='' DS_FAIL=1 _data_services_up
  assert_contains "$(cat "$TMP/calls")" "dc up -d --wait postgres rustfs"
  # (and the up failing: the backup stops, saying so)
  if out="$( (DS_ROWS='postgres exited' UP_FAIL=1 _data_services_up) 2>&1)"; then echo "should fail" >&2; return 1; fi
  assert_contains "$out" "could not start postgres/rustfs"
  return "$bad"
}

test_the_data_services_check_is_one_docker_call() {
  # (a form dc answers from Docker's own list, as Compose prints it: lib/common.sh _dc_ps_fast; tests/run.sh sends the other
  # tests' ps to their compose stubs)
  _dc_ps_form ps -a --format '{{.Service}} {{.State}} {{.Health}}' postgres rustfs || { echo "dc would ask Compose for the data services' list" >&2; return 1; }
  unset DEVOS_ADE_PS_VIA_COMPOSE
  printf 'X=1\n' > "$ENV_FILE"
  docker() { echo "docker $*" >> "$TMP/calls"; case "$1" in ps) printf '%s\n' "$DK_ROWS" ;; *) return 1 ;; esac; }
  local p; p="$(project_name)"
  : > "$TMP/calls"
  DK_ROWS="$p-litellm-1|i3|litellm|running|Up 3 minutes (healthy)
$p-postgres-1|i1|postgres|running|Up 3 minutes (healthy)
$p-rustfs-1|i2|rustfs|running|Up 3 minutes" _data_services_ready
  assert_eq "$(grep -c '^docker ' "$TMP/calls")" 1
  assert_contains "$(cat "$TMP/calls")" "docker ps -a "
  assert_not_contains "$(cat "$TMP/calls")" "docker compose"
  if DK_ROWS="$p-postgres-1|i1|postgres|running|Up 2 seconds (health: starting)
$p-rustfs-1|i2|rustfs|running|Up 3 minutes" _data_services_ready; then echo "a postgres still starting was taken as ready" >&2; return 1; fi
  if DK_ROWS="$p-postgres-1|i1|postgres|running|Up 3 minutes (healthy)
$p-rustfs-1|i2|rustfs|exited|Exited (0) 5 seconds ago" _data_services_ready; then echo "a stopped rustfs was taken as ready" >&2; return 1; fi
}

test_the_backup_times_its_own_calls_with_the_trace_on() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_gitsrc
  printf 'LOCALGIT=on\n' > "$ENV_FILE"; _stub_dc; LG_VOL=1; LG_RUNNING=1
  local f="$STATE_DIR/update/job-trace/calls-backup.tsv"
  cmd_backup 2> "$TMP/err"
  assert_eq "$([ -e "$f" ] && echo traced || echo none)" none
  mkdir -p "$STATE_DIR/update"; : > "$STATE_DIR/update/trace-on"
  ( cmd_backup ) 2> "$TMP/err"
  # (its calls by name and caller, never an argument)
  assert_contains "$(cut -f2,3 "$f")" "docker stop	localgit_backup_into<"
  assert_contains "$(cut -f2,3 "$f")" "docker start	_lg_resume<"
  assert_not_contains "$(cat "$f")" "cid123"
}

test_validate_archive_rejects_links_devices_and_absolute_names() {
  . "$STACK_DIR/lib/localgit.sh"
  python3 -c 'import sys,tarfile,io
k=sys.argv[1]; t=tarfile.open(sys.argv[2],"w:gz")
f=tarfile.TarInfo("ok"); f.size=1; t.addfile(f,io.BytesIO(b"x"))
if k=="sym": i=tarfile.TarInfo("l"); i.type=tarfile.SYMTYPE; i.linkname="/etc/passwd"; t.addfile(i)
if k=="hard": i=tarfile.TarInfo("h"); i.type=tarfile.LNKTYPE; i.linkname="ok"; t.addfile(i)
if k=="fifo": i=tarfile.TarInfo("p"); i.type=tarfile.FIFOTYPE; t.addfile(i)
if k=="abs": i=tarfile.TarInfo("/abs"); i.size=1; t.addfile(i,io.BytesIO(b"x"))
t.close()' good "$TMP/good.tgz"
  localgit_validate_archive "$TMP/good.tgz" || { echo "a plain archive was refused" >&2; return 1; }
  for k in sym hard fifo abs; do
    python3 -c 'import sys,tarfile,io
k=sys.argv[1]; t=tarfile.open(sys.argv[2],"w:gz")
f=tarfile.TarInfo("ok"); f.size=1; t.addfile(f,io.BytesIO(b"x"))
if k=="sym": i=tarfile.TarInfo("l"); i.type=tarfile.SYMTYPE; i.linkname="/etc/passwd"; t.addfile(i)
if k=="hard": i=tarfile.TarInfo("h"); i.type=tarfile.LNKTYPE; i.linkname="ok"; t.addfile(i)
if k=="fifo": i=tarfile.TarInfo("p"); i.type=tarfile.FIFOTYPE; t.addfile(i)
if k=="abs": i=tarfile.TarInfo("/abs"); i.size=1; t.addfile(i,io.BytesIO(b"x"))
t.close()' "$k" "$TMP/$k.tgz"
    if localgit_validate_archive "$TMP/$k.tgz"; then echo "$k member accepted" >&2; return 1; fi
  done
}

test_validate_backup_rejects_a_corrupt_or_empty_git_archive() {
  printf 'X=1\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; ASSUME_YES=1
  confirm() { return 0; }   # (validation comes first: nothing here may reach a backup of the real checkout)
  printf 'not a tar' > "$B/gitdata.tar.gz"
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "gitdata.tar.gz is not a readable archive"
  assert_contains "$out" "nothing was changed"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
  mkdir -p "$TMP/empty"; tar -C "$TMP/empty" -czf "$B/gitdata.tar.gz" .
  : > "$TMP/calls"
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "gitdata.tar.gz"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
  # a name that leaves the volume
  python3 -c 'import sys,tarfile,io
t=tarfile.open(sys.argv[1],"w:gz"); i=tarfile.TarInfo("../escape"); i.size=1; t.addfile(i,io.BytesIO(b"x")); t.close()' "$B/gitdata.tar.gz"
  : > "$TMP/calls"
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "gitdata.tar.gz"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
}

test_restore_replaces_the_git_volume_and_reapplies_the_account() {
  printf 'LOCALGIT=on\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'LOCALGIT=on\n'; _stub_dc; LG_VOL=1; _mk_gitsrc
  tar -C "$TMP/gitsrc" -czf "$B/gitdata.tar.gz" .
  mkdir -p "$TMP/gitvol"; echo stale > "$TMP/gitvol/stale"
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; localgit_after_up() { echo "AFTER_UP" >> "$TMP/calls"; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_eq "$(cat "$TMP/gitvol/app.ini")" "SECRET_KEY = k"
  assert_eq "$([ -e "$TMP/gitvol/stale" ] && echo stale || echo gone)" "gone"   # (the stub extracts into a fresh folder; the real job empties the volume first)
  c="$(cat "$TMP/calls")"
  assert_contains "$c" "dc rm -sf forgejo"
  assert_contains "$c" "AFTER_UP"
  assert_contains "$(cat "$TMP/err")" "git server"
  # the script unpacks beside the repositories and swaps; it never empties the volume first (JON-1145)
  assert_contains "$(cat "$TMP/calls")" ".restore-new"
  assert_not_contains "$(cat "$TMP/calls")" "rm -rf {}"
  assert_not_contains "$(grep 'docker run' "$TMP/calls")" ":/v:ro"      # the volume is written, the backup only read
  assert_contains "$(grep 'docker run' "$TMP/calls")" ":/backup:ro,z"
  # the archive is checked (staged) first, before any database is touched; the swap follows the buckets, with the container gone
  assert_eq "$(grep -n 'dc rm -sf forgejo\|docker run\|AFTER_UP' "$TMP/calls" | sed 's/^[0-9]*://' | cut -c1-11 | tr '\n' ' ')" "docker run  dc rm -sf f docker run  AFTER_UP "
}

test_a_git_archive_that_will_not_unpack_stops_the_restore_before_anything_changes() {
  printf 'LOCALGIT=on\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'LOCALGIT=on\n'; _stub_dc; LG_VOL=1; _mk_gitsrc
  tar -C "$TMP/gitsrc" -czf "$B/gitdata.tar.gz" .
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  docker() { echo "docker $*" >> "$TMP/calls"; case "$1 $2" in "volume inspect") return 0 ;; "run --rm") return 1 ;; esac; }
  if out="$( (cmd_restore "$B") 2>&1)"; then echo "the restore went on" >&2; return 1; fi
  assert_contains "$out" "did not unpack completely"
  assert_contains "$out" "NOT changed"
  c="$(cat "$TMP/calls")"
  assert_not_contains "$c" "dc stop"
  assert_not_contains "$c" "dc rm -sf forgejo"
  assert_not_contains "$c" "restored."
  assert_not_contains "$c" "s3 "
}

test_validate_backup_refuses_a_bad_code_archive_before_anything_changes() {
  printf 'CODE_ENABLED=true\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; ASSUME_YES=1
  confirm() { return 0; }
  printf 'not a tar' > "$B/codestate.tar.gz"
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "codestate.tar.gz is not a readable archive of the Code page's records"
  assert_contains "$out" "nothing was changed"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
  # a name outside the archive's root, a link out, an absolute name
  for k in dots symlink abs; do
    python3 -c 'import sys,tarfile,io
k=sys.argv[1]; t=tarfile.open(sys.argv[2],"w:gz")
if k=="dots": i=tarfile.TarInfo("../escape"); i.size=1; t.addfile(i,io.BytesIO(b"x"))
if k=="symlink": i=tarfile.TarInfo("l"); i.type=tarfile.SYMTYPE; i.linkname="/etc"; t.addfile(i)
if k=="abs": i=tarfile.TarInfo("/abs"); i.size=1; t.addfile(i,io.BytesIO(b"x"))
t.close()' "$k" "$B/codestate.tar.gz"
    : > "$TMP/calls"
    if out="$( (cmd_restore "$B") 2>&1)"; then echo "$k archive accepted" >&2; return 1; fi
    assert_contains "$out" "codestate.tar.gz is not a readable archive"
    assert_not_contains "$(cat "$TMP/calls")" "dc stop"
    assert_not_contains "$(cat "$TMP/calls")" "docker run"
    assert_not_contains "$(cat "$TMP/calls")" "restored."
  done
}

test_restore_replaces_the_code_pages_volume_with_its_container_stopped() {
  printf 'CODE_ENABLED=true\nLOCALGIT=off\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'CODE_ENABLED=true\n'; _stub_dc; CS_VOL=1; _mk_codesrc
  tar -C "$TMP/codesrc" -czf "$B/codestate.tar.gz" .
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_eq "$(cat "$TMP/codevol/git/hosts.json")" '{"hosts":[]}'
  assert_contains "$(cat "$TMP/err")" "restoring the Code page's records"
  c="$(cat "$TMP/calls")"
  assert_contains "$c" ".restore-new"                       # unpacked beside the records and swapped: never emptied first
  assert_not_contains "$(grep 'docker run' "$TMP/calls")" "_code-state:/v:ro"
  assert_contains "$(grep 'docker run' "$TMP/calls")" "--name"
  # checked in the staging folder first, before any database changes; then the container is stopped and the staged copy swapped
  # in; the up that follows starts it again
  assert_eq "$(grep 'dc stop open-webui\|dc stop code\|docker run\|dc up -d --wait --force' "$TMP/calls" | cut -c1-14 | tr '\n' '|')" "docker run --r|dc stop open-w|dc stop code|docker run --r|dc up -d --wai|"
  assert_contains "$(grep 'docker run' "$TMP/calls" | head -n 1)" "M=stage"
  assert_contains "$(grep 'docker run' "$TMP/calls" | tail -n 1)" "M=swap"
  assert_eq "$(grep -c 'dc up -d --wait' "$TMP/calls")" 4
}

test_a_code_archive_that_lists_but_will_not_unpack_stops_the_restore_before_anything_changes() {
  printf 'CODE_ENABLED=true\nLOCALGIT=off\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'CODE_ENABLED=true\n'; _stub_dc; CS_VOL=1; CS_STAGE_FAIL=1; _mk_codesrc
  tar -C "$TMP/codesrc" -czf "$B/codestate.tar.gz" .
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  if out="$( (cmd_restore "$B") 2>&1)"; then echo "the restore went on" >&2; return 1; fi
  assert_contains "$out" "the Code page's archive did not unpack completely"
  assert_contains "$out" "NOT changed"
  c="$(cat "$TMP/calls")"
  assert_not_contains "$c" "dc stop"
  assert_not_contains "$c" "s3 "
  assert_not_contains "$c" "--no-owner"
  assert_eq "$(grep -c 'docker run' "$TMP/calls")" 1
}

test_a_code_archive_with_special_bits_links_or_devices_is_refused_before_anything_changes() {
  printf 'CODE_ENABLED=true\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; ASSUME_YES=1
  confirm() { return 0; }
  for k in setuid setgid stickyfile hard device; do
    python3 -c 'import sys,tarfile,io
k=sys.argv[1]; t=tarfile.open(sys.argv[2],"w:gz")
def f(n,m): i=tarfile.TarInfo(n); i.size=1; i.mode=m; t.addfile(i,io.BytesIO(b"x"))
f("ok",0o600)
if k=="setuid": f("su",0o4755)
if k=="setgid": i=tarfile.TarInfo("sg"); i.type=tarfile.DIRTYPE; i.mode=0o2755; t.addfile(i)
if k=="stickyfile": f("st",0o1644)
if k=="hard": i=tarfile.TarInfo("h"); i.type=tarfile.LNKTYPE; i.linkname="ok"; t.addfile(i)
if k=="device": i=tarfile.TarInfo("d"); i.type=tarfile.CHRTYPE; i.devmajor=1; i.devminor=3; t.addfile(i)
t.close()' "$k" "$B/codestate.tar.gz"
    : > "$TMP/calls"
    if out="$( (cmd_restore "$B") 2>&1)"; then echo "$k archive accepted" >&2; return 1; fi
    assert_contains "$out" "codestate.tar.gz is not a readable archive"
    assert_not_contains "$(cat "$TMP/calls")" "dc stop"
    assert_not_contains "$(cat "$TMP/calls")" "docker run"
  done
  # a plain archive is accepted by the same check
  tar -C "$TMP" -czf "$B/codestate.tar.gz" ./b
  code_validate_archive "$B/codestate.tar.gz"
  # and so is the real volume's: its top folder is 1777 (the code image makes /var/lib/bn-code so), and a sticky folder
  # inside it is harmless too (the sticky bit only limits who may delete in it) -- release tests 0.84.2a refused it
  python3 -c 'import sys,tarfile,io
t=tarfile.open(sys.argv[1],"w:gz")
i=tarfile.TarInfo("."); i.type=tarfile.DIRTYPE; i.mode=0o1777; t.addfile(i)
i=tarfile.TarInfo("./imports"); i.type=tarfile.DIRTYPE; i.mode=0o1777; t.addfile(i)
i=tarfile.TarInfo("./hosts.json"); i.size=2; i.mode=0o600; t.addfile(i,io.BytesIO(b"{}"))
t.close()' "$B/codestate.tar.gz"
  code_validate_archive "$B/codestate.tar.gz" || { echo "an archive with a sticky top folder was refused" >&2; return 1; }
}

test_the_code_copy_runs_beside_the_dumps_and_leaves_out_temporary_files_and_locks() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; _mk_codesrc
  mkdir -p "$TMP/codesrc/agents"; : > "$TMP/codesrc/agents/index.json"
  for n in .lock .lock.break .index-aaaaaaaaaaaa .forgotten-aaaaaaaaaaaa .trim-aaaaaaaaaaaa .hosts-12-aaaaaaaaaaaa .projects-12-aaaaaaaaaaaa \
    .prefs-12-aaaaaaaaaaaa; do : > "$TMP/codesrc/$n"; done
  : > "$TMP/codesrc/.hosts-12-aaaaaaaaaaaa"; : > "$TMP/codesrc/git/.hosts-12-aaaaaaaaaaaa"; : > "$TMP/codesrc/git/.lock"
  : > "$TMP/codesrc/imports/.index-p1.json-12-aaaaaaaaaaaa"; mkdir -p "$TMP/codesrc/chat"; : > "$TMP/codesrc/chat/conversations.json.aaaaaaaaaaaa"
  : > "$TMP/codesrc/chat/conversations.json"; : > "$TMP/codesrc/agents/.index-bbbbbbbbbbbb"; : > "$TMP/codesrc/agents/.trim-cccccccccccc"
  printf 'CODE_ENABLED=true\nLOCALGIT=off\n' > "$ENV_FILE"; _stub_dc; CS_VOL=1; CS_WAIT_DUMP=1
  cmd_backup 2> "$TMP/err"
  d="$(ls -d "$STACK_DIR"/backups/*)"
  l="$(tar -tzf "$d/codestate.tar.gz")"
  assert_contains "$l" "./git/hosts.json"
  assert_contains "$l" "./imports/index-p1.json"
  assert_contains "$l" "./agents/index.json"
  assert_contains "$l" "./chat/conversations.json"
  assert_eq "$(printf '%s\n' "$l" | grep -c 'lock\|aaaaaaaaaaaa\|bbbbbbbbbbbb\|cccccccccccc' || true)" 0
}

test_restore_of_a_backup_made_before_the_records_were_included_leaves_them_alone() {
  printf 'CODE_ENABLED=true\nLOCALGIT=off\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'CODE_ENABLED=true\n'; _stub_dc; CS_VOL=1
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop code"
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  assert_eq "$(grep -c "the backup has no Code page records" "$TMP/err")" 1
  assert_contains "$(cat "$TMP/err")" "(made before they were included, or with the Code page off or empty); they were left as they are"
}

test_restore_skips_the_code_pages_records_when_the_page_is_off_now() {
  printf 'CODE_ENABLED=false\nLOCALGIT=off\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'CODE_ENABLED=true\n'; _stub_dc; CS_VOL=1; _mk_codesrc
  tar -C "$TMP/codesrc" -czf "$B/codestate.tar.gz" .
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  assert_contains "$(cat "$TMP/err")" "the Code page is off now"
}

test_restore_leaves_the_git_server_alone_when_the_backup_has_no_archive() {
  printf 'LOCALGIT=on\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'LOCALGIT=on\n'; _stub_dc; LG_VOL=1
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" "dc rm -sf forgejo"
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  assert_contains "$(cat "$TMP/err")" "git server data"
}

test_restore_skips_the_git_archive_when_the_server_is_off_now() {
  printf 'LOCALGIT=off\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'LOCALGIT=on\n'; _stub_dc; LG_VOL=1; _mk_gitsrc
  tar -C "$TMP/gitsrc" -czf "$B/gitdata.tar.gz" .
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" "docker run"
  assert_contains "$(cat "$TMP/err")" "LOCALGIT=off"
}

test_an_old_backup_without_a_git_archive_is_still_a_backup() {
  STACK_DIR="$TMP/stack"
  _mk_backup 'X=1\n'
  _is_backup "$B" || return 1
  [ ! -e "$B/gitdata.tar.gz" ]
  rm "$B/openwebui.dump"; ! _is_backup "$B"
}

test_restore_requires_a_backup_dir() {
  if out="$( (cmd_restore "$TMP/nope") 2>&1)"; then return 1; fi
  assert_contains "$out" "usage: ./stack restore backups/<timestamp>"
  if out="$( (cmd_restore) 2>&1)"; then return 1; fi
  assert_contains "$out" "usage"
}

_mk_dumps() { local d; for d in "$@"; do mkdir -p "$d/s3/openwebui" "$d/s3/shared"; printf 'L' > "$d/litellm.dump"; printf 'O' > "$d/openwebui.dump"; done; }

test_restore_finds_a_relative_backup_in_the_checkout_from_any_folder() {
  STACK_DIR="$TMP/stack"; _mk_dumps "$STACK_DIR/backups/20260101-000000" "$TMP/elsewhere/backups/20260202-000000"
  real="$(cd "$STACK_DIR" && pwd -P)"; other="$(cd "$TMP/elsewhere" && pwd -P)"
  # from another folder: the path every message prints (backups/<ts>) is the checkout's (always an absolute path)
  assert_eq "$(cd "$TMP/elsewhere" && backup_dir_arg backups/20260101-000000)" "$real/backups/20260101-000000"
  # only relative to the current folder: that one; absolute paths are kept
  assert_eq "$(cd "$TMP/elsewhere" && backup_dir_arg backups/20260202-000000)" "$other/backups/20260202-000000"
  assert_eq "$(cd / && backup_dir_arg "$TMP/elsewhere/backups/20260202-000000")" "$TMP/elsewhere/backups/20260202-000000"
  # from inside the checkout: the same folder both ways, not ambiguous
  assert_eq "$(cd "$STACK_DIR" && backup_dir_arg backups/20260101-000000)" "$real/backups/20260101-000000"
  # nowhere: unchanged, so restore still prints its usage
  assert_eq "$(cd / && backup_dir_arg backups/nope)" "backups/nope"
  printf 'LITELLM_SALT_KEY=a\nWEBUI_SECRET_KEY=b\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _stub_dc
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { echo "TESTED" >> "$TMP/calls"; }; ASSUME_YES=1
  (cd / && cmd_restore backups/20260101-000000) 2> "$TMP/err"
  assert_contains "$(cat "$TMP/calls")" "s3 $real/backups/20260101-000000 ro"
  assert_contains "$(cat "$TMP/calls")" "TESTED"
  assert_contains "$(cat "$TMP/err")" "backup to restore: $real/backups/20260101-000000"
  assert_contains "$(cat "$TMP/err")" "spend history with $real/backups/20260101-000000"
  if out="$( (cd / && cmd_restore backups/nope) 2>&1)"; then return 1; fi
  assert_contains "$out" "usage: ./stack restore backups/<timestamp>"
}

test_restore_refuses_a_relative_path_that_names_two_backups() {
  STACK_DIR="$TMP/stack"; _mk_dumps "$STACK_DIR/backups/20260101-000000" "$TMP/elsewhere/backups/20260101-000000"
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc; ASSUME_YES=1
  if out="$( (cd "$TMP/elsewhere" && cmd_restore backups/20260101-000000) 2>&1)"; then return 1; fi
  assert_contains "$out" "ambiguous backup path 'backups/20260101-000000'"
  assert_contains "$out" "pass an absolute path"
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)" ""
  # a folder whose dumps are incomplete is no backup: not ambiguous, the checkout's is used
  rm "$TMP/elsewhere/backups/20260101-000000/openwebui.dump"
  assert_eq "$(cd "$TMP/elsewhere" && backup_dir_arg backups/20260101-000000)" "$(cd "$STACK_DIR" && pwd -P)/backups/20260101-000000"
}

test_restore_validates_the_backup_before_stopping_anything() {
  printf 'X=1\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; ASSUME_YES=1
  # an empty / unreadable dump: refused before stop / DROP DATABASE
  LIST_EMPTY=1
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "litellm.dump is not a readable database dump"
  assert_contains "$(cat "$TMP/calls")" "pg_restore --list"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
  assert_not_contains "$(cat "$TMP/calls")" "DROP DATABASE"
  # postgres not usable: said so, not blamed on the dump
  LIST_EMPTY=0; : > "$TMP/calls"; PG_EXEC_FAIL=1
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "cannot run commands in the postgres container"
  assert_not_contains "$out" "not a readable database dump"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
  PG_EXEC_FAIL=0
  # a missing bucket folder: refused too, before any dump is even read
  LIST_EMPTY=0; : > "$TMP/calls"; rmdir "$B/s3/shared"
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "has no s3/shared folder"
  assert_not_contains "$(cat "$TMP/calls")" "dc stop"
}

_mk_backup() {
  mkdir -p "$TMP/b/20260101-000000/s3/openwebui" "$TMP/b/20260101-000000/s3/shared"; B="$TMP/b/20260101-000000"
  printf 'L' > "$B/litellm.dump"; printf 'O' > "$B/openwebui.dump"; printf "$1" > "$B/.env"
}

test_restore_aborts_when_not_confirmed() {
  printf 'LITELLM_SALT_KEY=a\nWEBUI_SECRET_KEY=b\n' > "$ENV_FILE"; _mk_backup 'LITELLM_SALT_KEY=zzz\nWEBUI_SECRET_KEY=b\n'; _stub_dc
  confirm() { return 1; }; _have_tty() { return 0; }
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "LITELLM_SALT_KEY differs"
  assert_contains "$out" "nothing was changed"
  # only read: postgres/rustfs started (if stopped) and the dumps listed — nothing stopped, dropped or restored
  assert_not_contains "$(cat "$TMP/calls" 2>/dev/null)" "dc stop"
  assert_not_contains "$(cat "$TMP/calls" 2>/dev/null)" "DROP DATABASE"
  assert_not_contains "$(cat "$TMP/calls" 2>/dev/null)" "-d litellm"
}

test_restore_recreates_dbs_syncs_buckets_and_tests() {
  printf 'LITELLM_SALT_KEY=a\nWEBUI_SECRET_KEY=b\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup 'LITELLM_SALT_KEY=a\nWEBUI_SECRET_KEY=b\n'; _stub_dc
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { echo "TESTED" >> "$TMP/calls"; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  c="$(cat "$TMP/calls")"
  assert_contains "$c" "dc stop open-webui litellm shared-mcp"
  assert_contains "$c" 'DROP DATABASE IF EXISTS "openwebui" WITH (FORCE)'
  assert_contains "$c" 'CREATE DATABASE "litellm"'
  assert_eq "$(cat "$TMP/restored.litellm")" "L"
  assert_eq "$(cat "$TMP/restored.openwebui")" "O"
  assert_contains "$c" "s3 $(cd "$B" && pwd -P) ro"   # the resolved (physical) path
  assert_contains "$c" "dc up -d --wait"
  assert_contains "$c" "TESTED"
  assert_not_contains "$(cat "$TMP/err")" "differs"
  assert_contains "$(cat "$TMP/err")" "no pre-restore backup"
}

test_restore_uploads_every_backup_file_then_deletes_what_the_backup_lacks() {
  # `aws s3 sync` alone skips a file of unchanged size that is not newer than its object, and a backup's files keep
  # the objects' dates: a file overwritten since the backup with the same size kept its new content. cp --recursive
  # uploads every file first; sync --delete then removes the objects the backup does not have.
  printf 'SHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup ''; _stub_dc
  s3_job() { echo "s3 $1 $2" >> "$TMP/calls"; printf '%s\n' "$3" > "$TMP/s3-script"; }
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" "s3 $(cd "$B" && pwd -P) ro"   # the backup is mounted read-only
  # The job's own script, run with a fake aws (its calls logged) and /backup as a folder here: openwebui is in the
  # backup, shared is not (that bucket is emptied).
  mkdir -p "$TMP/fake" "$TMP/backup/s3/openwebui"
  printf '#!/bin/sh\necho "aws $*" >> "$AWS_LOG"\ncase "$*" in *" cp "*) exit "${CP_RC:-0}" ;; esac\n' > "$TMP/fake/aws"; chmod +x "$TMP/fake/aws"
  sed "s#/backup/#$TMP/backup/#g" "$TMP/s3-script" > "$TMP/s3-script.sh"
  AWS_LOG="$TMP/aws" PATH="$TMP/fake:$PATH" sh "$TMP/s3-script.sh"
  e="aws --endpoint-url http://rustfs:9000 s3"
  assert_eq "$(cat "$TMP/aws")" "$e cp --recursive --only-show-errors $TMP/backup/s3/openwebui s3://openwebui
$e sync --delete --only-show-errors $TMP/backup/s3/openwebui s3://openwebui
$e rm --recursive --only-show-errors s3://shared"
  # a failed upload stops the job (set -e): nothing is deleted after it, and restore says the buckets failed
  : > "$TMP/aws"
  if AWS_LOG="$TMP/aws" CP_RC=1 PATH="$TMP/fake:$PATH" sh "$TMP/s3-script.sh"; then echo "should fail" >&2; return 1; fi
  assert_eq "$(cat "$TMP/aws")" "$e cp --recursive --only-show-errors $TMP/backup/s3/openwebui s3://openwebui"
}

test_restore_hides_composes_container_progress_lines() {
  printf 'SHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"; _mk_backup ''; _stub_dc
  eval "_logged_$(declare -f dc)"   # dc as stubbed, plus the COMPOSE_PROGRESS each call runs with
  dc() { echo "dc $* progress=${COMPOSE_PROGRESS:-unset}" >> "$TMP/progress"; _logged_dc "$@"; }
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  ( cmd_restore "$B" ) 2> "$TMP/err"
  p="$(cat "$TMP/progress")"
  assert_contains "$p" "dc stop open-webui litellm shared-mcp progress=quiet"
  assert_contains "$p" "dc up -d --wait --force-recreate open-webui shared-mcp progress=quiet"
  assert_contains "$(cat "$TMP/err")" "starting the services again"
  : > "$TMP/progress"
  ( DEVOS_ADE_VERBOSE=1 cmd_restore "$B" ) 2>/dev/null   # verbose: Compose's own output, as before
  assert_contains "$(cat "$TMP/progress")" "dc stop open-webui litellm shared-mcp progress=unset"
  : > "$TMP/progress"
  ( COMPOSE_PROGRESS=plain cmd_restore "$B" ) 2>/dev/null   # your own choice is kept
  assert_contains "$(cat "$TMP/progress")" "dc stop open-webui litellm shared-mcp progress=plain"
}

test_dc_passes_compose_progress_on_to_compose() {
  # what rollback relies on for the restored version's restore (v0.1.0-v0.2.1's dc() does not strip it either)
  printf 'X=1\n' > "$ENV_FILE"
  docker() { echo "progress=${COMPOSE_PROGRESS:-unset}"; }
  assert_eq "$(COMPOSE_PROGRESS=quiet dc ps)" "progress=quiet"
}

test_dc_builds_without_default_attestations_so_an_unchanged_image_keeps_its_id() {
  # (Docker's containerd image store: a build's default provenance carries its time, so a build all from the cache was a
  # new image — and compose recreated its container on every update)
  printf 'X=1\n' > "$ENV_FILE"
  docker() { echo "attest=${BUILDX_NO_DEFAULT_ATTESTATIONS:-unset}"; }
  assert_eq "$(unset BUILDX_NO_DEFAULT_ATTESTATIONS; dc build portal)" "attest=1"
  assert_eq "$(BUILDX_NO_DEFAULT_ATTESTATIONS=0 dc build portal)" "attest=0"   # your own choice is kept
  assert_eq "${BUILDX_NO_DEFAULT_ATTESTATIONS:-unset}" "unset"                  # (compose's alone: not this shell's, nor a program's it starts)
}

# `dc ps` from Docker's own list (two docker calls) in the forms this code uses, as Compose prints them; any other form asks
# Compose. (tests/run.sh sets DEVOS_ADE_PS_VIA_COMPOSE=1 for the other tests' docker stubs; these unset it.)
_ps_docker() {   # a project of four containers: a one-off and another project's are left out by Docker's filters, as asked
  unset DEVOS_ADE_PS_VIA_COMPOSE
  printf 'X=1\n' > "$ENV_FILE"
  docker() {
    local all="$*"
    echo "docker $*" >> "$TMP/calls"
    case "$1 $2" in
      "ps -a") [ "${all% --format *}" = "ps -a --no-trunc --filter label=com.docker.compose.project=$(project_name) --filter label=com.docker.compose.oneoff=False" ] || return 9
        [ -z "${PS_DOWN:-}" ] || return 1
        printf '%s\n' "p-terminal-1|i3|terminal|exited|Exited (137) 5 seconds ago" "p-litellm-1|i1|litellm|running|Up 2 minutes (healthy)" \
          "p-code-1|i4|code|restarting|Restarting (1) 2 seconds ago" "p-portal-1|i2|portal|running|Up 2 minutes" ;;
      compose*) echo "COMPOSE" ;;
    esac
  }
  : > "$TMP/calls"
}
test_dc_ps_answers_the_ids_and_services_from_dockers_list() {
  _ps_docker
  assert_eq "$(dc ps -q litellm portal)" "$(printf 'i1\ni2')"
  assert_eq "$(dc ps -q)" "$(printf 'i4\ni1\ni2')"                         # running, restarting, paused: as `docker ps`
  assert_eq "$(dc ps -q --status running)" "$(printf 'i1\ni2')"
  assert_eq "$(dc ps -aq terminal)" "i3"; assert_eq "$(dc ps -a -q terminal)" "i3"
  assert_eq "$(dc ps --services --status running)" "$(printf 'litellm\nportal')"
  assert_eq "$(dc ps -q forgejo; echo "rc=$?")" "rc=0"                     # (no container: nothing, as a stopped one)
  assert_not_contains "$(cat "$TMP/calls")" "docker compose"
}
test_dc_ps_formats_as_compose_does_with_an_empty_health_kept_in_its_column() {
  _ps_docker
  assert_eq "$(dc ps -a --format '{{.Service}}	{{.State}}	{{.Health}}	{{.ExitCode}}')" \
    "$(printf 'code\trestarting\t\t1\nlitellm\trunning\thealthy\t0\nportal\trunning\t\t0\nterminal\texited\t\t137')"
  assert_eq "$(dc ps --format '{{.Health}}' litellm)" "healthy"
  assert_eq "$(dc ps -a --format '{{.State}} {{.Health}}' terminal)" "exited "
  assert_eq "$(dc ps --format '{{.Name}} {{.ID}}' portal)" "p-portal-1 i2"
}
test_dc_ps_asks_compose_for_any_other_form_or_when_told_to() {
  _ps_docker
  for f in "ps" "ps --format json" "ps --format table" "ps --format {{.Ports}}" "ps --format {{.Service}}\\t" "ps --status exited -q" "ps --filter status=running -q" "ps -q Bad/name"; do
    # shellcheck disable=SC2086  # the form, a word an argument
    assert_eq "$(dc $f)" "COMPOSE"
  done
  assert_eq "$(DEVOS_ADE_PS_VIA_COMPOSE=1 dc ps -q)" "COMPOSE"
}
test_dc_ps_fails_when_docker_cannot_be_asked() {
  _ps_docker
  if out="$(PS_DOWN=1 dc ps -q --status running terminal)"; then echo "a docker that failed answered: $out" >&2; return 1; fi
  assert_eq "$out" ""
}

test_rotate_aws_rejected_key_leaves_env_untouched() {
  printf 'AWS_ACCESS_KEY_ID=AKIAOLD\nAWS_SECRET_ACCESS_KEY=oldsecret\nAWS_REGION_NAME=us-east-1\n' > "$ENV_FILE"
  before="$(cat "$ENV_FILE")"; _stub_dc
  _have_tty() { return 1; }
  aws_run() { echo "An error occurred (InvalidClientTokenId): The security token included in the request is invalid." >&2; return 254; }
  if out="$( (AWS_ACCESS_KEY_ID=AKIABOGUS AWS_SECRET_ACCESS_KEY=bogus cmd_rotate_aws) 2>&1)"; then return 1; fi
  assert_eq "$(cat "$ENV_FILE")" "$before"
  assert_contains "$out" "InvalidClientTokenId"
  assert_contains "$out" ".env was NOT changed"
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)" ""
}

test_rotate_aws_verifies_new_key_then_writes_and_restarts() {
  printf 'AWS_ACCESS_KEY_ID=AKIAOLD\nAWS_SECRET_ACCESS_KEY=oldsecret\nAWS_REGION_NAME=us-east-1\n' > "$ENV_FILE"; _stub_dc
  # STS answers with the ARN; the free Bedrock check (an invalid invoke-model) with ValidationException = authorized
  aws_run() { printf '%s|%s|%s\n' "$1" "$2" "$3" > "$TMP/aws"; case "$*" in *invoke-model*) echo ValidationException >&2; return 254 ;; esac; echo "arn:aws:iam::1:user/me"; }
  cmd_test() { echo "TESTED" >> "$TMP/calls"; }; ASSUME_YES=1
  AWS_ACCESS_KEY_ID=AKIANEW AWS_SECRET_ACCESS_KEY=newsecret cmd_rotate_aws 2> "$TMP/err"
  assert_eq "$(cat "$TMP/aws")" "AKIANEW|newsecret|us-east-1"
  assert_eq "$(get_env AWS_ACCESS_KEY_ID)" "AKIANEW"
  assert_eq "$(get_env AWS_SECRET_ACCESS_KEY)" "newsecret"
  assert_contains "$(cat "$TMP/calls")" "dc up -d --wait litellm"
  assert_contains "$(cat "$TMP/calls")" "TESTED"
  assert_contains "$(cat "$TMP/err")" "deactivate the old key (AKIAOLD"
  assert_not_contains "$(cat "$TMP/err")" "newsecret"
}

test_rotate_aws_requires_both_values_non_interactively() {
  printf 'AWS_ACCESS_KEY_ID=AKIAOLD\n' > "$ENV_FILE"; ASSUME_YES=1
  if out="$( (unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; cmd_rotate_aws) 2>&1)"; then return 1; fi
  assert_contains "$out" "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY"
  assert_eq "$(cat "$ENV_FILE")" "AWS_ACCESS_KEY_ID=AKIAOLD"
}

test_uninstall_aborts_on_wrong_confirmation() {
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc
  ask() { echo "yes"; }
  if out="$( (cmd_uninstall) 2>&1)"; then return 1; fi
  assert_contains "$out" "aborted — nothing was removed"
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)" ""
}

test_uninstall_asks_for_devos_ade_and_takes_the_old_name_too() {
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc; HOME="$TMP/home"; STACK_DIR="$TMP/stack"; mkdir -p "$HOME" "$STACK_DIR"
  confirm() { return 1; }; docker() { :; }
  local w
  for w in "DevOS ADE" "devos ade" "devos ade" "DevOS ADE" ""; do
    ask() { echo "$1" > "$TMP/asked"; echo "$w"; }; : > "$TMP/calls"
    if (cmd_uninstall) >/dev/null 2>&1; then echo "took '$w'" >&2; return 1; fi
    assert_eq "$(cat "$TMP/calls")" ""
  done
  assert_eq "$(cat "$TMP/asked")" "Type 'devos-ade' to confirm"
  for w in devos-ade bedrock-now; do   # (its name before v0.25.0, too)
    ask() { echo "$w"; }; : > "$TMP/calls"
    cmd_uninstall 2>/dev/null || { echo "refused '$w'" >&2; return 1; }
    assert_contains "$(cat "$TMP/calls")" "dc down -v --remove-orphans"
  done
}

test_uninstall_aborts_under_assume_yes() {
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc; ASSUME_YES=1
  if (cmd_uninstall) >/dev/null 2>&1; then return 1; fi
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)" ""
}

test_uninstall_confirmed_removes_volumes_and_own_symlink_only() {
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc; HOME="$TMP/home"; STACK_DIR="$TMP/stack"
  mkdir -p "$HOME/.local/bin" "$STACK_DIR/bin"; ln -s "$STACK_DIR/bin/devos-claude" "$HOME/.local/bin/devos-claude"
  ask() { echo "devos-ade"; }; confirm() { return 1; }
  docker() { echo "docker $*" >> "$TMP/calls"; }
  cmd_uninstall 2> "$TMP/err"
  assert_contains "$(cat "$TMP/calls")" "dc down -v --remove-orphans"
  assert_contains "$(cat "$TMP/calls")" "docker volume rm devos-ade_terminal-home"   # also while the terminal is off
  [ ! -e "$HOME/.local/bin/devos-claude" ] && [ ! -L "$HOME/.local/bin/devos-claude" ] || { echo "symlink not removed" >&2; return 1; }
  assert_contains "$(cat "$TMP/err")" ".env and backups/ were kept"
  assert_not_contains "$(cat "$TMP/err")" ".claude-bedrock"
  mkdir -p "$HOME/.claude-bedrock" "$TMP/cb"; CLAUDE_BEDROCK_CONFIG_DIR="$TMP/cb" cmd_uninstall 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "~/.claude-bedrock (devos-claude's Claude Code settings and sessions) was kept"
  assert_contains "$(cat "$TMP/err")" "$TMP/cb (devos-claude's Claude Code settings and sessions) was kept"
  [ -d "$HOME/.claude-bedrock" ] && [ -d "$TMP/cb" ] || { echo "a config folder was removed" >&2; return 1; }
  CLAUDE_BEDROCK_CONFIG_DIR="$HOME/.claude-bedrock/" cmd_uninstall 2> "$TMP/err"
  assert_eq "$(grep -c 'devos-claude.s Claude Code settings' "$TMP/err")" 1
  # never names ~/.claude, your home folder or / to delete: only folders that resolve as lean
  mkdir -p "$HOME/.claude"; rm -rf "$HOME/.claude-bedrock"
  for v in "$HOME/.claude" "$HOME" / '~' rel/dir; do
    CLAUDE_BEDROCK_CONFIG_DIR="$v" cmd_uninstall 2> "$TMP/err"
    assert_not_contains "$(cat "$TMP/err")" "Claude Code settings and sessions) was kept"
  done
  CLAUDE_BEDROCK_USE_MY_CONFIG=1 cmd_uninstall 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/err")" "Claude Code settings and sessions) was kept"
}

test_uninstall_removes_this_installs_built_images_by_exact_name() {
  printf 'COMPOSE_PROJECT_NAME=bn-x\n' > "$ENV_FILE"; _stub_dc; HOME="$TMP/home"; STACK_DIR="$TMP/stack"; mkdir -p "$HOME" "$STACK_DIR"
  ask() { echo "devos-ade"; }; confirm() { return 1; }
  # present: portal:local and :previous, stt:local, shared-mcp:local (still used by something: its rm fails)
  docker() {
    echo "docker $*" >> "$TMP/calls"
    case "$*" in
      "image inspect bn-x/portal:local" | "image inspect bn-x/portal:previous" | "image inspect bn-x/stt:local" | \
        "image inspect bn-x/shared-mcp:local") return 0 ;;
      "image inspect "*) return 1 ;;
      "image rm bn-x/shared-mcp:local") return 1 ;;
    esac
    return 0
  }
  cmd_uninstall 2> "$TMP/err"
  # each one by its name, only those that exist (the Code page's and the terminal's as before: lib/code.sh,
  # lib/terminal.sh); never forced or pruned
  assert_eq "$(grep '^docker image rm' "$TMP/calls")" "docker image rm bn-x/code:local bn-x/code:previous
docker image rm bn-x/terminal:local bn-x/terminal:previous
docker image rm bn-x/terminal-egress:local bn-x/terminal-egress:previous
docker image rm bn-x/portal:local
docker image rm bn-x/portal:previous
docker image rm bn-x/shared-mcp:local
docker image rm bn-x/stt:local"
  for ref in caddy-dns:local caddy-dns:previous stt:previous terminal:local; do
    assert_contains "$(cat "$TMP/calls")" "docker image inspect bn-x/$ref"
  done
  assert_eq "$(grep -cE 'prune|image rm -f|image rm --force|docker rmi ' "$TMP/calls" || true)" 0
  assert_contains "$(cat "$TMP/err")" "removed this install's built images: portal:local portal:previous stt:local"
  assert_contains "$(cat "$TMP/err")" "could not remove the image(s) bn-x/shared-mcp:local (still in use?)"
  assert_contains "$(cat "$TMP/err")" ".env and backups/ were kept"
  # nothing built here (a fresh checkout): nothing removed, nothing said
  : > "$TMP/calls"; docker() { echo "docker $*" >> "$TMP/calls"; case "$1 $2" in "image inspect") return 1 ;; esac; return 0; }
  local_builds_remove 2> "$TMP/err"
  assert_eq "$(grep -c '^docker image rm' "$TMP/calls" || true)" 0
  assert_eq "$(cat "$TMP/err")" ""
}

test_uninstall_and_its_help_name_the_built_images() {
  assert_contains "$(cmd_help_for uninstall)" "ALL data volumes and this install's built images"
  assert_contains "$(cmd_help_for uninstall)" "(keeps .env and backups/)"
  assert_contains "$(cat "$STACK_DIR/README.md")" "| \`./stack uninstall\` | Remove the containers, ALL data volumes and this install's built images"
}

test_update_runs_setup_as_separate_process_without_aws_env() {
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc; STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"
  printf '#!/bin/sh\necho "STACK $* id=${AWS_ACCESS_KEY_ID:-unset} tok=${AWS_SESSION_TOKEN:-unset} r=${AWS_REGION:-unset} p=${COMPOSE_PROJECT_NAME:-unset}" >> "%s/calls"\nexit ${FAKE_RC:-0}\n' "$TMP" > "$STACK_DIR/stack"
  chmod +x "$STACK_DIR/stack"
  _backup_named() { LAST_BACKUP=backups/20260101-000000-auto; echo "BACKUP $1" >> "$TMP/calls"; }
  prune_auto_backups() { echo "PRUNE $1" >> "$TMP/calls"; }
  AWS_ACCESS_KEY_ID=AKIASHELL AWS_SESSION_TOKEN=t AWS_REGION=x COMPOSE_PROJECT_NAME=stray cmd_update 2>/dev/null
  # (dc config --images: the images to download side by side, none in this stub — so one compose pull, as before)
  assert_eq "$(tr '\n' ';' < "$TMP/calls")" "BACKUP auto;PRUNE 5;dc config --images;dc pull --ignore-buildable;STACK setup --yes --update-mode id=unset tok=unset r=unset p=unset;"
  # --force runs every step: setup is not given the update mode
  : > "$TMP/calls"; cmd_update --force 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" "STACK setup --yes id="
  assert_not_contains "$(cat "$TMP/calls")" "--update-mode"
  if out="$( (FAKE_RC=3 cmd_update) 2>&1)"; then return 1; fi
  assert_contains "$out" "your pre-update backup is backups/20260101-000000-auto"
}

# --- batch C2 ---

test_restore_without_tty_or_yes_dies() {
  printf 'X=1\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; _have_tty() { return 1; }; ASSUME_YES=0
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "re-run with --yes to do it non-interactively"
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)" ""
}

test_restore_rejects_partial_backup() {
  printf 'X=1\n' > "$ENV_FILE"; mkdir -p "$TMP/b/20260101-000000.partial"; printf L > "$TMP/b/20260101-000000.partial/litellm.dump"
  printf O > "$TMP/b/20260101-000000.partial/openwebui.dump"; ASSUME_YES=1; _stub_dc
  if out="$( (cmd_restore "$TMP/b/20260101-000000.partial") 2>&1)"; then return 1; fi
  assert_contains "$out" "incomplete backup"
}

test_restore_failure_names_pre_restore_backup() {
  printf 'X=1\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; ASSUME_YES=1
  cmd_backup() { LAST_BACKUP=backups/20261012-000001; }
  dc() { echo "dc $*" >> "$TMP/calls"; case "$*" in *"pg_restore --list"*) cat >/dev/null; echo "1; x" ;; *pg_restore*) cat >/dev/null; return 1 ;; esac; }
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "your pre-restore state is in backups/20261012-000001 — run ./stack restore backups/20261012-000001"
  assert_not_contains "$out" "./stack up"
}

test_restore_failure_without_pre_backup_says_so() {
  printf 'X=1\n' > "$ENV_FILE"; _mk_backup 'X=1\n'; _stub_dc; ASSUME_YES=1
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  dc() { echo "dc $*" >> "$TMP/calls"; case "$*" in *"pg_restore --list"*) cat >/dev/null; echo "1; x" ;; *pg_restore*) cat >/dev/null; return 1 ;; esac; }
  if out="$( (cmd_restore "$B") 2>&1)"; then return 1; fi
  assert_contains "$out" "no pre-restore backup was taken"
}

test_rotate_aws_interactive_ignores_env_unless_confirmed() {
  printf 'AWS_ACCESS_KEY_ID=AKIAOLD\nAWS_SECRET_ACCESS_KEY=old\nAWS_REGION_NAME=us-east-1\n' > "$ENV_FILE"; _stub_dc; ASSUME_YES=0
  _have_tty() { return 0; }
  ask() { echo "$1" >> "$TMP/prompts"; case "$1" in *"use it?"*) echo n ;; *) echo AKIATYPED ;; esac; }
  ask_secret() { echo typedsecret; }
  aws_run() { printf '%s|%s\n' "$1" "$2" > "$TMP/aws"; case "$*" in *invoke-model*) echo ValidationException >&2; return 254 ;; esac; echo arn; }
  cmd_test() { :; }
  AWS_ACCESS_KEY_ID=AKIAENVVALUE123 AWS_SECRET_ACCESS_KEY=envsecret cmd_rotate_aws 2>/dev/null
  assert_eq "$(cat "$TMP/aws")" "AKIATYPED|typedsecret"
  assert_contains "$(cat "$TMP/prompts")" "found AWS_ACCESS_KEY_ID=AKIAENVV… in your environment — use it? [Y/n]"
  assert_not_contains "$(cat "$TMP/prompts")" "AKIAENVVALUE123"
  ask() { case "$1" in *"use it?"*) echo y ;; *) echo WRONG ;; esac; }
  AWS_ACCESS_KEY_ID=AKIAENVVALUE123 AWS_SECRET_ACCESS_KEY=envsecret cmd_rotate_aws 2>/dev/null
  assert_eq "$(cat "$TMP/aws")" "AKIAENVVALUE123|envsecret"
}

# --- final review: key trio on restore, auto-backup pruning ---

test_restore_brings_back_key_trio_and_recreates_consumers() {
  printf 'LITELLM_KEY_CLAUDE_CODE=sk-cur1\nLITELLM_KEY_OPENWEBUI=sk-cur2\nOPENWEBUI_API_KEY=sk-cur3\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t\n' > "$ENV_FILE"
  _mk_backup 'LITELLM_KEY_CLAUDE_CODE=sk-bak1\nLITELLM_KEY_OPENWEBUI=sk-bak2\nOPENWEBUI_API_KEY=sk-bak3\n'; _stub_dc
  STATE_DIR="$TMP/state"; mkdir -p "$STATE_DIR"
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { echo "TESTED" >> "$TMP/calls"; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_eq "$(get_env LITELLM_KEY_CLAUDE_CODE)|$(get_env LITELLM_KEY_OPENWEBUI)|$(get_env OPENWEBUI_API_KEY)" "sk-bak1|sk-bak2|sk-bak3"
  assert_contains "$(cat "$TMP/calls")" "dc up -d --wait --force-recreate open-webui shared-mcp"
  [ -f "$STATE_DIR/mcp.json" ] || { echo "mcp.json not rewritten" >&2; return 1; }
  assert_contains "$(cat "$TMP/err")" "restored the backup's keys"
  assert_not_contains "$(cat "$TMP/err")" "sk-bak"
}

test_restore_warns_when_backup_lacks_a_key() {
  printf 'LITELLM_KEY_CLAUDE_CODE=sk-cur1\nOPENWEBUI_API_KEY=sk-cur3\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"
  _mk_backup 'LITELLM_KEY_CLAUDE_CODE=sk-bak1\n'; _stub_dc; STATE_DIR="$TMP/state"; mkdir -p "$STATE_DIR"
  confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
  cmd_test() { :; }; ASSUME_YES=1
  cmd_restore "$B" 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "OPENWEBUI_API_KEY is missing from the backup's .env"
  assert_contains "$(cat "$TMP/err")" "./stack setup --yes"
  assert_eq "$(get_env OPENWEBUI_API_KEY)" "sk-cur3"
}

test_prune_auto_backups_keeps_newest_n_auto_only() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR/backups"
  for d in 20260101-000001-auto 20260102-000001-auto 20260103-000001-auto 20260104-000001-auto 20260101-000000 20260105-000001-auto.partial; do
    mkdir -p "$STACK_DIR/backups/$d"
  done
  prune_auto_backups 2 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR/backups" | tr '\n' ' ')" "20260101-000000 20260103-000001-auto 20260104-000001-auto 20260105-000001-auto.partial "
  assert_contains "$(cat "$TMP/err")" "removed 2 old automatic backup(s)"
}

test_prune_auto_backups_never_removes_the_backup_rollback_needs() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR/backups" "$STATE_DIR/update"
  for d in 20260101-000001-auto 20260102-000001-auto 20260103-000001-auto 20260104-000001-auto; do
    mkdir -p "$STACK_DIR/backups/$d"
  done
  printf 'from=abc\nbackup=backups/20260101-000001-auto\nresult=done\n' > "$STATE_DIR/update/last.env"
  prune_auto_backups 2 2> "$TMP/err"
  assert_eq "$(ls "$STACK_DIR/backups" | tr '\n' ' ')" "20260101-000001-auto 20260103-000001-auto 20260104-000001-auto "
  assert_contains "$(cat "$TMP/err")" "removed 1 old automatic backup(s)"
  assert_contains "$(cat "$TMP/err")" "the one ./stack rollback needs"
  # one of the newest: it counts as one of them
  printf 'from=abc\nbackup=backups/20260104-000001-auto/\nresult=running\n' > "$STATE_DIR/update/last.env"
  prune_auto_backups 2 2>/dev/null
  assert_eq "$(ls "$STACK_DIR/backups" | tr '\n' ' ')" "20260103-000001-auto 20260104-000001-auto "
}

test_backup_named_suffix() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR"; printf 'X=1\n' > "$ENV_FILE"; _stub_dc
  _backup_named auto 2>/dev/null
  case "$LAST_BACKUP" in backups/*-auto) ;; *) echo "got $LAST_BACKUP" >&2; return 1 ;; esac
  [ -d "$STACK_DIR/$LAST_BACKUP" ] || return 1
  if (cmd_backup extra) 2>/dev/null; then return 1; fi
}

# The backup through docker exec into the running Open WebUI (JON-972): the same files in the same places as the old
# path (s3_job: a new aws-cli container), and the old path when Open WebUI does not run or cannot do it.
_stub_dc_exec_s3() { # the stub dc of _stub_dc, plus a running open-webui that answers `exec … python` with a tar of $TMP/objs
  _stub_dc
  local base; base="$(declare -f dc)"
  eval "_dc_base${base#dc }"
  dc() {
    case "$*" in
      "ps -q --status running open-webui") [ "${OWUI_DOWN:-0}" = 1 ] || echo abc123 ;;
      "exec -T open-webui python"*) echo "dc $*" >> "$TMP/calls"
        [ "${EXEC_FAIL:-0}" != 1 ] || return 3
        if [ -n "${CRAFTED_TAR:-}" ]; then cat "$CRAFTED_TAR"; else tar -cf - -C "$TMP/objs" openwebui shared; fi ;;
      *) _dc_base "$@" ;;
    esac
  }
}
_backup_listing() { (cd "$1" && find . -type f -o -type d | LC_ALL=C sort | grep -v '^\.$'); }

test_backup_through_exec_has_the_same_files_as_the_old_path() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR" "$TMP/objs/openwebui/uploads" "$TMP/objs/shared"
  printf 'chat file' > "$TMP/objs/openwebui/uploads/a.txt"; printf 'shared doc' > "$TMP/objs/shared/b.md"
  printf 'LITELLM_SALT_KEY=sk-salt\n' > "$ENV_FILE"
  # the old path: s3_job stands in for aws s3 sync (the same objects as files)
  _stub_dc_exec_s3; OWUI_DOWN=1
  s3_job() { echo "s3 $*" >> "$TMP/calls"; mkdir -p "$1/s3"; cp -R "$TMP/objs/openwebui" "$TMP/objs/shared" "$1/s3/"; }
  _backup_named old 2>/dev/null; old="$STACK_DIR/$LAST_BACKUP"
  assert_eq "$(grep -c '^s3 /' "$TMP/calls")" "1"
  : > "$TMP/calls"; OWUI_DOWN=0
  _backup_named fast 2>/dev/null; fast="$STACK_DIR/$LAST_BACKUP"
  assert_eq "$(grep -c '^s3 /' "$TMP/calls" || true)" "0"            # no new container
  assert_contains "$(cat "$TMP/calls")" "exec -T open-webui python"
  assert_eq "$(_backup_listing "$fast")" "$(_backup_listing "$old")"
  assert_eq "$(cat "$fast/s3/openwebui/uploads/a.txt")" "chat file"
  assert_eq "$(cat "$fast/s3/shared/b.md")" "shared doc"
  assert_eq "$(cat "$fast/litellm.dump")" "$(cat "$old/litellm.dump")"
  assert_eq "$(ls -l "$fast/.env" | cut -c1-10)" "-rw-------"
  assert_eq "$(ls -ld "$fast/s3/shared" | cut -c1-10)" "drwx------"
}

test_backup_falls_back_to_the_old_path_when_the_exec_cannot_do_it() {
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR" "$TMP/objs/openwebui" "$TMP/objs/shared"
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc_exec_s3
  s3_job() { echo "s3 $1" >> "$TMP/calls"; mkdir -p "$1/s3/openwebui" "$1/s3/shared"; }
  OWUI_DOWN=1; _backup_named auto 2>/dev/null                    # Open WebUI is not running
  assert_eq "$(grep -c '^s3 /' "$TMP/calls")" "1"
  : > "$TMP/calls"; OWUI_DOWN=0; EXEC_FAIL=1; _backup_named auto 2>/dev/null   # it is, but the copy fails
  assert_eq "$(grep -c '^s3 /' "$TMP/calls")" "1"
  [ -d "$STACK_DIR/$LAST_BACKUP/s3/shared" ] && [ -f "$STACK_DIR/$LAST_BACKUP/litellm.dump" ]
}

# The stream out of Open WebUI is untrusted (a container with third-party code): a link, a device or a name that leaves the
# two bucket folders is refused before anything is written, and the old path takes over.
_crafted_tar() { # _crafted_tar KIND -> $TMP/crafted.tar with a good file and one bad entry of KIND
  python3 - "$1" "$TMP/crafted.tar" <<'PYEOF'
import sys, tarfile, io
kind, out = sys.argv[1:3]
tf = tarfile.open(out, "w")
for d in ("openwebui", "shared"):
    t = tarfile.TarInfo(d); t.type = tarfile.DIRTYPE; t.mode = 0o755; tf.addfile(t)
t = tarfile.TarInfo("shared/ok.txt"); t.size = 2; tf.addfile(t, io.BytesIO(b"ok"))
bad = {"symlink": ("openwebui/ln", tarfile.SYMTYPE, "/etc/passwd"), "hardlink": ("openwebui/hl", tarfile.LNKTYPE, "shared/ok.txt"),
       "dotdot": ("../x", None, ""), "abs": ("/abs", None, ""), "inner": ("openwebui/../../x", None, ""),
       "outside": ("other/x", None, ""), "device": ("openwebui/dev", tarfile.CHRTYPE, "")}[kind]
t = tarfile.TarInfo(bad[0])
if bad[1] is None: t.size = 1; tf.addfile(t, io.BytesIO(b"x"))
else: t.type = bad[1]; t.linkname = bad[2]; tf.addfile(t)
tf.close()
PYEOF
}
test_backup_refuses_a_crafted_archive_from_the_container() {
  local kind
  STACK_DIR="$TMP/stack"; mkdir -p "$STACK_DIR" "$TMP/objs/openwebui" "$TMP/objs/shared"
  printf 'X=1\n' > "$ENV_FILE"; _stub_dc_exec_s3
  s3_job() { echo "s3 $1" >> "$TMP/calls"; mkdir -p "$1/s3/openwebui" "$1/s3/shared"; }
  for kind in symlink hardlink dotdot abs inner outside device; do
    : > "$TMP/calls"; _crafted_tar "$kind"; rm -rf "$STACK_DIR/backups"
    CRAFTED_TAR="$TMP/crafted.tar" _backup_named "x$kind" 2> "$TMP/err"
    assert_eq "$(grep -c '^s3 /' "$TMP/calls")" "1"            # the old path was taken
    assert_contains "$(cat "$TMP/err")" "was refused"
    assert_eq "$(find "$STACK_DIR/$LAST_BACKUP/s3" -type f | wc -l | tr -d ' ')" "0"   # nothing of the archive stayed
    [ ! -e "$STACK_DIR/x" ] && [ ! -e "$TMP/x" ] && [ ! -e /abs ] && [ ! -e "$STACK_DIR/backups/x" ] || { echo "$kind wrote outside" >&2; return 1; }
    [ ! -e "$STACK_DIR/$LAST_BACKUP/s3/openwebui/ln" ] && [ ! -e "$STACK_DIR/$LAST_BACKUP/.s3.tar" ] || return 1
  done
}

test_write_mcp_config_refuses_empty_token() {
  printf 'SHARED_MCP_PORT=8765\n' > "$ENV_FILE"
  if out="$( (write_mcp_config) 2>&1)"; then return 1; fi
  assert_contains "$out" "SHARED_MCP_TOKEN missing"
  [ ! -f "$STATE_DIR/mcp.json" ]
}

test_write_mcp_config_writes_port_and_token() {
  printf 'SHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n' > "$ENV_FILE"
  write_mcp_config
  assert_contains "$(cat "$STATE_DIR/mcp.json")" '"url":"http://127.0.0.1:8765/mcp"'
  assert_contains "$(cat "$STATE_DIR/mcp.json")" '"Bearer t0k"'
  assert_eq "$(ls -l "$STATE_DIR/mcp.json" | cut -c1-10)" "-rw-------"
}

# ./stack restore: Chat's own egress proxy, should the restored .env no longer make it Chat's way out, goes before the
# services come up — an up that fails leaves Chat's sandbox with no way out, never with the one it had
test_restore_removes_chats_own_proxy_before_any_up() {
  local first
  # (Chat's way out stays only while host egress, the terminal and the Code page are all on)
  for env in 'TERMINAL_EGRESS=internet\nCODE_ENABLED=true\nTERMINAL_ENABLED=true\n' 'TERMINAL_EGRESS=host\nCODE_ENABLED=false\nTERMINAL_ENABLED=true\n' \
    'TERMINAL_EGRESS=host\nCODE_ENABLED=true\nTERMINAL_ENABLED=false\n' 'TERMINAL_EGRESS=host\nCODE_ENABLED=true\nTERMINAL_ENABLED=true\n'; do
    printf "LITELLM_SALT_KEY=a\nWEBUI_SECRET_KEY=b\nSHARED_MCP_PORT=8765\nSHARED_MCP_TOKEN=t0k\n$env" > "$ENV_FILE"
    _mk_backup "LITELLM_SALT_KEY=a\nWEBUI_SECRET_KEY=b\n$env"; _stub_dc; : > "$TMP/calls"
    # (the services' up failing: restore stops there)
    dc() { echo "dc $*" >> "$TMP/calls"; case "$*" in "up -d --wait --force-recreate"*) return 1 ;; *pg_dump*) printf 'PGDMP' ;; *"pg_restore --list"*) cat > /dev/null; echo "1; 0 0 ENCODING - ENCODING" ;; *pg_restore*) cat > /dev/null ;; esac; return 0; }
    confirm() { case "$1" in *"backup of the current state"*) return 1 ;; *) return 0 ;; esac; }
    cmd_test() { :; }; ASSUME_YES=1
    (cmd_restore "$B") > /dev/null 2>&1 || true
    # (the services' ups, once the restored .env decides — the data services' up before it starts no sandbox)
    first="$(grep -n -m1 '^dc up -d --wait --force-recreate' "$TMP/calls" | cut -d: -f1 || true)"
    case "$env" in
      *host*CODE_ENABLED=true*TERMINAL_ENABLED=true*) assert_not_contains "$(cat "$TMP/calls")" "chat_proxy_rm" ;;
      *) [ -n "$first" ] && [ "$(grep -n -m1 '^chat_proxy_rm' "$TMP/calls" | cut -d: -f1 || echo 9999)" -lt "$first" ] ||
           { echo "Chat's proxy not removed before the first up ($env): $(tr '\n' '|' < "$TMP/calls")" >&2; return 1; } ;;
    esac
    rm -rf "$B"
  done
}
