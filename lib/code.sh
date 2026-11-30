# shellcheck shell=bash
# The Code page (./stack code; on by default): Claude Code in the portal's Code tab, with a chat, permission prompts, model
# switching and the workspace's files (code/, compose.code.yaml, caddy/code-on.caddy). It runs Claude Code in the
# browser terminal's sandbox (lib/terminal.sh) — the same container, workspace folder, key and budget — so it needs
# the terminal on: enable turns the terminal on first when it is off. On by default: setup and ./stack update turn both
# on while CODE_ENABLED is blank in .env (never chosen; code_default_on); disable (or Settings) writes false, which
# stays.
#
#   enable [--workspace DIR]   CODE_ENABLED=true (the terminal too, with DIR, when it is off or DIR is given)
#   disable                    the code container and its network go; the terminal stays (untouched)
#   status                     on/off, the address, the container, the sandbox it uses, remote access
#
# .env: CODE_ENABLED, CODE_HOST (default code.PORTAL_HOST), and generated: CODE_PROXY_SECRET (the header the main Caddy
# adds and the code container requires; new at every enable), PREVIEW_PROXY_SECRET (likewise, the header the terminal's
# gateway requires before bn-preview: the page's previews of dev servers in the sandbox), PREVIEW_DOMAIN (the previews'
# own site, derived from PORTAL_HOST: code_preview_domain) and REMOTE_CODE_HOST (written here while REMOTE_TERMINAL=
# true and remote access is on: one switch for "the sandbox from outside"), with REMOTE_PREVIEW_HOST (and
# REMOTE_PREVIEW_SITE) for its previews over remote access once REMOTE_PREVIEW turns them on (off by default: they would
# be same-site with your tailnet's or domain's other apps; code_remote_preview_wanted). Only .env counts: dc() drops
# CODE_* from your shell.
#
# The terminal always runs bn-coded on the code-socket volume (compose.terminal.yaml, terminal/bin/bn-terminal), so
# turning the Code page on or off never recreates the terminal container (its tmux session goes on).
#
# Hooks for other parts of ./stack: code_services (status, up), code_up_hook (up), code_default_on / code_setup_hook /
# code_default_settle (setup, update),
# code_remote_sync / code_remote_app (remote host names), code_test_checks (./stack test), code_summary_line,
# code_image_refs (update/rollback), code_terminal_off (./stack terminal disable), code_rollback_cleanup,
# code_uninstall_cleanup.

code_on() { flag_on "$(get_env CODE_ENABLED)"; }
# code_ready -> 0 while it is on and the terminal is ready (its sandbox is where Claude Code runs)
code_ready() { code_on && terminal_ready; }
# (and Chat's own egress proxy while it has one: ./stack status lists it)
code_services() {
  code_ready || return 0
  if declare -F chat_proxy_wanted >/dev/null && chat_proxy_wanted; then echo "code subs-chat chat-egress"; else echo "code subs-chat"; fi
}
# code_workspace -> the folder the Code page's sandbox sees: the terminal's, or the one enable would give it
code_workspace() {
  local ws; ws="$(get_env TERMINAL_WORKSPACE)"
  [ -n "$ws" ] || ws="$(terminal_default_workspace)"
  printf '%s\n' "$ws"
}

code_usage() {
  cat <<'EOF'
Usage: ./stack code <command>

  status                      On or off, its address, the container and the sandbox it uses
  enable [--workspace DIR]    A Code tab in the web app: Claude Code with a chat, permission prompts, model
                              switching and your workspace's files. It runs in the browser terminal's sandbox
                              (turned on too when it is off; DIR as for ./stack terminal enable) and asks for
                              the web app password again
  disable                     Removes the Code page (the terminal, its folder and Claude Code's history stay)

  Remote access: with REMOTE_TERMINAL=true in .env (the terminal's switch), then ./stack up.
EOF
}

cmd_code() {
  local sub="${1:-status}"; [ $# -eq 0 ] || shift
  case "$sub" in
    status) [ $# -eq 0 ] || die "usage: ./stack code status"; code_status ;;
    enable) code_enable "$@" ;;
    disable) [ $# -eq 0 ] || die "usage: ./stack code disable"; code_disable ;;
    help | -h | --help) code_usage ;;
    *) code_usage >&2; die "unknown: ./stack code $sub" ;;
  esac
}

# code_secrets [rotate] — CODE_PROXY_SECRET (32 hex characters): the header the main Caddy adds after the portal's
# check and the code container requires on every request; PREVIEW_PROXY_SECRET likewise, the header the main Caddy adds
# to a preview's requests and the terminal's gateway requires before bn-preview; CODE_CHAT_KEY, the key of Open WebUI's
# connection to your subscriptions' Chat models (the code container's :8096, through the main Caddy's internal site
# :8098); generated when missing or weak, and anew with "rotate". And the previews' site (code_preview_domain).
code_secrets() {
  local k v
  for k in CODE_PROXY_SECRET PREVIEW_PROXY_SECRET CODE_CHAT_KEY; do
    v="$(get_env "$k")"
    case "$v" in *[!0-9a-f]* | '') v='' ;; *) [ "${#v}" -ge 32 ] || v='' ;; esac
    [ -n "$v" ] && [ "${1:-}" != rotate ] || set_env "$k" "$(gen_hex 16)"
  done
  code_preview_domain
}

# code_preview_domain — PREVIEW_DOMAIN in .env: the previews' own site, p<port>-<capability>.PREVIEW_DOMAIN, derived
# from PORTAL_HOST at every enable/up (like PORTAL_ORIGIN): <its site's first label>-preview.localhost —
# devos-ade.localhost → devos-ade-preview.localhost, bn-dev.localhost → bn-dev-preview.localhost. Browsers count
# a .localhost name's last two labels as its site, so a preview there is another site than the portal's: none of the
# portal's cookies reach it (docs/security.md "Previews of dev servers"). A PORTAL_HOST outside .localhost
# (DEVOS_ADE_ALLOW_PUBLIC_HOST) gets <project>-preview.localhost: this computer's previews are on *.localhost, this computer in every browser
# (over remote access they have a host of their own: code_remote_sync).
code_preview_domain() {
  local d; d="$(code_preview_domain_name)"
  [ "$(get_env PREVIEW_DOMAIN)" = "$d" ] || set_env PREVIEW_DOMAIN "$d"
}
# code_preview_domain_name -> that name, for this PORTAL_HOST (lib/tls.sh names the previews' certificate before the Code page is on)
code_preview_domain_name() {
  local h
  h="$(portal_host)"
  case "$h" in
    *.localhost) h="${h%.localhost}"; printf '%s-preview.localhost\n' "${h##*.}" ;;
    *) printf '%s-preview.localhost\n' "$(project_name | tr '_' '-' | sed 's/-*$//')" ;;
  esac
}

# (its sources must be readable: fix_checkout_modes)
# (one setup built already in this command — lib/commands.sh setup_build_images — is taken as it is)
code_build() {
  [ -z "${SANDBOX_BUILD_PID:-}" ] || sandbox_build_wait >&2   # (setup's background build of it first: lib/steps.sh)
  built_now code && return 0; fix_checkout_modes; building "the Code page image" dc build -q code
}
# The portal (the Code tab, the unlock), the main Caddy (the code site: a changed Caddyfile is read only at start), the
# terminal's gateway (it is recreated only when its PREVIEW_PROXY_SECRET changed: at enable — ttyd's connections then
# drop for a moment and reconnect), then the code container and Chat's sandbox (subs-chat: your subscriptions as Chat
# models — not starting says so, and the Code page still comes up). The terminal is not touched: it runs bn-coded and
# bn-preview already. Open WebUI is recreated when its connections change (the code container's, with a new
# CODE_CHAT_KEY at each enable; none once it is off): chats in progress drop for a few seconds.
_code_up() {
  _code_front && up_services terminal-gateway code || return 1
  _subs_chat_up
}
_code_front() { dc up -d --wait portal open-webui && caddy_up; }
# _subs_chat_up — Chat's sandbox; when it does not start, its last words and how to look (never fatal)
_subs_chat_up() {
  local out
  # (with the terminal's direct way out: Chat's own egress proxy built first — Docker's cache, unless its inputs
  # changed — never an image of an earlier build reused as it is; compose.code-egress.yaml. Any other way out: one
  # left from before goes first, whether or not the up below succeeds)
  if declare -F chat_proxy_wanted >/dev/null && chat_proxy_wanted; then
    built_now chat-egress || building "Chat's egress proxy's image" dc build -q chat-egress ||
      { warn "Chat's egress proxy did not build: your subscriptions cannot answer in Chat until it does — ./stack up"; return 0; }
  elif declare -F chat_proxy_rm >/dev/null; then
    chat_proxy_rm
  fi
  # (then what its own sign-ins say, for Settings and Chat's picker — in the background; never fatal; lib/subscriptions.sh)
  out="$(up_services subs-chat 2>&1)" && { subs_refresh_start chat; return 0; }
  warn "Chat's sandbox (subs-chat) did not start: your subscriptions cannot answer in Chat until it does — ./stack logs subs-chat"
  printf '%s\n' "$out" | tail -n 8 | sed 's/^/    /' >&2
  return 0
}
_code_owui_up() {
  up_services --no-deps open-webui > /dev/null 2>&1 || warn "Open WebUI did not restart with its connection to your subscriptions — ./stack up"
  return 0
}
# code_spawn_ready — bn-coded listens in the running terminal (a terminal container started by a version without it
# has to be recreated once)
code_spawn_ready() { _with_deadline 15 dc exec -T terminal timeout 10 test -S /run/bn-code/coded.sock >/dev/null 2>&1; }
_code_terminal_again() { terminal_build && dc up -d --wait terminal; }

code_enable() {
  local own=1 targs=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --workspace) [ -n "${2:-}" ] || die "usage: ./stack code enable [--workspace DIR]"; targs=(--workspace "$2"); shift 2 ;;
      --workspace=*) targs=("$1"); shift ;;
      *) die "usage: ./stack code enable [--workspace DIR]" ;;
    esac
  done
  [ -f "$ENV_FILE" ] && [ -n "$(get_env PORTAL_SECRET)" ] && [ -n "$(get_env LITELLM_MASTER_KEY)" ] || die "run ./stack setup first"
  ! stack_lock_ours || own=0
  stack_lock code
  check_prereqs
  code_secrets rotate
  # On from here: every compose call below (the terminal's too) includes compose.code.yaml once the terminal is on.
  set_env CODE_ENABLED true
  ! declare -F chat_proxy_leave >/dev/null || chat_proxy_leave   # (Chat's own proxy, not its way out: gone before any up)
  code_remote_sync
  if ! terminal_ready || [ ${#targs[@]} -gt 0 ]; then
    log "the Code page runs Claude Code in the browser terminal's sandbox: turning the terminal on first ($(code_workspace))"
    terminal_enable ${targs[@]+"${targs[@]}"}
    printf '\n'
  elif ! code_spawn_ready; then
    # a terminal started before its image had the Code page's spawn server (it normally has it: nothing restarts)
    log "the terminal container restarts once to start the Code page's spawn server (its tmux session ends)"
    run_phase "Terminal (with the Code page's spawn server)" terminal _code_terminal_again
  fi
  run_phase "Code page image (build; the first one takes a few minutes)" code code_build
  run_phase "Code page + web app + Caddy" "code portal caddy" _code_up
  code_default_forget_failures
  localgit_after_up   # lib/localgit.sh: the built-in git server's host in Git hosts, now that the Code page runs
  [ "$own" = 0 ] || stack_unlock
  printf '\n'; code_status
  printf '\nOpen the Code tab on Home (%s) and unlock it with the web app password.\n' "$(portal_url)"
}

code_disable() {
  local own=1
  [ -f "$ENV_FILE" ] || die "run ./stack setup first"
  code_default_notice_clear
  if ! code_on; then
    # blank (never chosen) would be turned on by the next setup or update: false keeps it off
    [ -n "$(get_env CODE_ENABLED)" ] || set_env CODE_ENABLED false
    log "the Code page is already off (and stays off: setup and ./stack update no longer turn it on)"; return 0
  fi
  ! stack_lock_ours || own=0
  stack_lock code
  check_prereqs
  dc rm -sf code subs-chat >/dev/null 2>&1 || true   # with the overlay still on: compose knows it
  ! declare -F chat_proxy_rm >/dev/null || chat_proxy_rm   # (Chat's own egress proxy too, with host egress: lib/terminal.sh)
  set_env CODE_ENABLED false
  code_remote_sync
  run_phase "Web app, Open WebUI + Caddy (Code page off)" "portal open-webui caddy" _code_front
  code_network_cleanup
  [ "$own" = 0 ] || stack_unlock
  log "the Code page is off: no Code tab, no code host, no code container (the terminal and its workspace stay)"
  log "kept: Git hosts — the tokens and SSH keys you connected (volume $(project_name)_code-state; docker volume rm $(project_name)_code-state forgets them, ./stack uninstall too)"
  log "kept: Chat's own sign-ins to your subscriptions (volumes $(project_name)_subs-chat-*: ./stack uninstall removes them; each tool's sign-out, before, with ./stack subscriptions logout TOOL --chat)"
}

# code_terminal_off — ./stack terminal disable: the Code page needs the terminal, so it goes off too (its container
# while the overlay still knows it; its network and volume once the terminal has left them)
code_terminal_off() {
  code_on || return 0
  dc rm -sf code subs-chat >/dev/null 2>&1 || true
  ! declare -F chat_proxy_rm >/dev/null || chat_proxy_rm   # (Chat's own egress proxy too, with host egress: lib/terminal.sh)
  set_env CODE_ENABLED false
  code_remote_sync
  log "the Code page is off too (it runs in the terminal's sandbox): ./stack code enable turns both on again"
}

# code_network_cleanup — its networks and Chat's socket volume, once nothing uses them (never fatal; the code-socket
# volume is the terminal's)
code_network_cleanup() {
  local p; p="$(project_name)"
  # (plan-chat: a network of a version before Chat's models went through Caddy — gone when nothing uses it)
  docker network rm "${p}_code-link" "${p}_plan-chat" >/dev/null 2>&1 || true
  # (Chat's own way out with host egress: compose.code-egress.yaml)
  docker network rm "${p}_chat-proxy" "${p}_chat-out" >/dev/null 2>&1 || true
  docker volume rm "${p}_chat-socket" >/dev/null 2>&1 || true
}

# code_remote_sync — REMOTE_CODE_HOST in .env: the Code page's remote name while it is on, the terminal is shared
# remotely (REMOTE_TERMINAL) and remote access has its names (<base>-code.<tailnet>, or code.<your domain>);
# otherwise none: the remote site's code block then matches nothing (and the portal refuses it anyway).
# Its previews can follow it there (REMOTE_PREVIEW_HOST, while code_remote_preview_wanted): <base>-preview.<tailnet> (a
# Tailscale Service of its own), preview.<your domain>, or REMOTE_PREVIEW_DOMAIN in domain mode — a name on a
# registrable domain of its own, so the previews are another site than the portal's (REMOTE_PREVIEW_SITE=own: a Caddy
# site with its own certificate). docs/remote.md "Previews of dev servers over remote access".
code_remote_sync() {
  local h='' r t p='' site='' d
  r="$(get_env REMOTE_HOST)"
  if code_on && terminal_on && terminal_remote_wanted && [ -n "$r" ]; then
    case "$(get_env REMOTE_MODE)" in
      tailscale) t="$(get_env TS_TAILNET)"; ! valid_tailnet "$t" || { h="$(ts_base)-code.$t"; p="$(ts_base)-preview.$t"; } ;;
      domain) h="code.$r"; p="preview.$r"; d="$(get_env REMOTE_PREVIEW_DOMAIN)"
              if [ -n "$d" ] && code_preview_domain_ok "$d" "$r" >/dev/null; then p="$d"; site=own; fi ;;
    esac
  fi
  code_remote_preview_wanted || { p=''; site=''; }
  [ "$(get_env REMOTE_CODE_HOST)" = "$h" ] || set_env REMOTE_CODE_HOST "$h"
  [ "$(get_env REMOTE_PREVIEW_HOST)" = "$p" ] || set_env REMOTE_PREVIEW_HOST "$p"
  [ "$(get_env REMOTE_PREVIEW_SITE)" = "$site" ] || set_env REMOTE_PREVIEW_SITE "$site"
}
# code_remote_app -> "code" while the remote site serves the Code page (a Tailscale Service of its own)
code_remote_app() { [ -z "$(get_env REMOTE_CODE_HOST)" ] || echo code; }
# code_remote_preview_app -> "preview" while the remote site serves its previews (a Tailscale Service of its own)
code_remote_preview_app() { [ -z "$(get_env REMOTE_PREVIEW_HOST)" ] || echo preview; }
# code_remote_preview_wanted -> 0 when previews over remote access are on: REMOTE_PREVIEW=true. Blank (the default) is
# off — on Tailscale the preview host is the same site as every other Service and machine name of your tailnet, in domain
# mode preview.<your domain> the same site as everything under your registrable domain, and a page your sandbox serves
# could send those other apps requests with their cookies (DevOS ADE's own hosts refuse them; theirs need not) — except
# with a REMOTE_PREVIEW_DOMAIN of its own in domain mode (another site): there blank is on. false is always off.
code_remote_preview_wanted() {
  local v; v="$(get_env REMOTE_PREVIEW)"
  flag_on "$v" && return 0
  flag_off "$v" && return 1
  [ "$(get_env REMOTE_MODE)" = domain ] && [ -n "$(get_env REMOTE_PREVIEW_DOMAIN)" ] &&
    code_preview_domain_ok "$(get_env REMOTE_PREVIEW_DOMAIN)" "$(get_env REMOTE_HOST)" >/dev/null
}

# code_remote_preview_tradeoff -> what turning previews over remote access on means, in plain words (./stack config set,
# Settings' note, ./stack remote enable)
code_remote_preview_tradeoff() {
  cat <<'EOF'
Previews of dev servers over remote access put a page your sandbox serves on the same site as every other app of
your tailnet (all of <tailnet>.ts.net: other Tailscale Services, Serve apps, NAS or Home Assistant pages) — or, in
own-domain mode, of your whole registrable domain. Its script could send those apps requests that carry their
SameSite cookies, and set or flood cookies for the whole site. DevOS ADE's own hosts refuse such requests (the
same-site guard); other apps on your tailnet or domain may not. In own-domain mode a REMOTE_PREVIEW_DOMAIN of their
own (another registrable domain) avoids this.
EOF
  if [ "$(get_env REMOTE_MODE)" = tailscale ]; then
    printf 'With Tailscale: first define the Service %s-preview (port tcp:443) in the admin console and add\n' "$(ts_base)"
    printf 'svc:%s-preview to your policy'"'"'s autoApprovers and grants (docs/remote.md), then turn previews on.\n' "$(ts_base)"
  fi
  printf 'On: ./stack config set REMOTE_PREVIEW (then: true) (or Settings › Remote access, on this computer). Off: ./stack config set REMOTE_PREVIEW (then: false).\n'
}

# code_preview_domain_ok NAME REMOTE_HOST -> 0 for a REMOTE_PREVIEW_DOMAIN the previews can use; else prints why
code_preview_domain_ok() {
  valid_hostname "$1" || { echo "is not a host name"; return 1; }
  case "$1" in
    *.localhost | *.ts.net | *.invalid) echo "must be a name of a domain you own (with DNS at Cloudflare, like the remote domain)"; return 1 ;;
    *.*) ;;
    *) echo "has no dot"; return 1 ;;
  esac
  case "$1" in
    "$2" | *".$2") echo "is the remote domain or under it: leave it blank for preview.$2, or use a domain of its own"; return 1 ;;
  esac
  return 0
}

# code_up_hook — ./stack up, before compose: its remote name, its secret, and why it is left out (the terminal is)
code_up_hook() {
  local d why
  code_remote_sync
  d="$(get_env REMOTE_PREVIEW_DOMAIN)"
  if [ -n "$d" ] && [ "$(get_env REMOTE_MODE)" = domain ] && ! why="$(code_preview_domain_ok "$d" "$(get_env REMOTE_HOST)")"; then
    warn "REMOTE_PREVIEW_DOMAIN=$d $why — the previews use preview.$(get_env REMOTE_HOST) meanwhile"
  fi
  code_on || return 0
  code_secrets
  if ! terminal_on; then warn "the Code page is on, but the terminal is off — it is left out (./stack code enable turns both on)"
  elif ! terminal_ready; then warn "the Code page is left out with the terminal (see above)"; fi
  return 0
}

# --- on by default (setup and ./stack update) ---
# The Code page, and the browser terminal it runs in, are on unless you turned them off: a setup that finds
# CODE_ENABLED blank in .env (never chosen: enable writes true; disable, ./stack terminal disable and Settings write
# false) turns both on, in the terminal's folder (TERMINAL_WORKSPACE, or ~/devos-ade-workspace — ~/bedrock-now-workspace
# on an install that already has it: lib/terminal.sh terminal_default_workspace —, created with mode 700
# and checked as ./stack terminal enable does), with the terminal's own key and budget. An explicit off is kept —
# CODE_ENABLED=false, or TERMINAL_ENABLED=false (its sandbox). What stays opt-in is unchanged: Bypass permissions and
# Auto mode, the sandbox's internet (TERMINAL_EGRESS keeps its default: public addresses only), remote access to the terminal and the Code
# page (REMOTE_TERMINAL) and remote previews. Never fatal: a folder that cannot be made or used leaves both off this
# time (said, with the way out), and code_default_settle undoes a default that did not come up. Idempotent: once on,
# CODE_ENABLED is no longer blank.
CODE_DEFAULT_ON=0   # set by code_default_on: 2 = it turned the terminal and the Code page on, 1 = the Code page only
code_default_wanted() { [ -z "$(get_env CODE_ENABLED)" ] && ! flag_off "$(get_env TERMINAL_ENABLED)"; }
# A default that did not come up twice is not tried again (an offline or full machine would otherwise build 1.6 GB of
# images at every setup and update): .state/code-default-failed holds how often and why; ./stack code enable, a
# default that came up, or disable forget it.
code_default_failed_file() { printf '%s/code-default-failed
' "$STATE_DIR"; }
code_default_failures() { local n; n="$(sed -n 's/^count=//p' "$(code_default_failed_file)" 2>/dev/null)"; case "$n" in '' | *[!0-9]*) echo 0 ;; *) echo "$n" ;; esac; }
code_default_forget_failures() { rm -f "$(code_default_failed_file)" 2>/dev/null || true; }
# code_default_notice — after an update nobody watched (no terminal: the update helper's Update now or its nightly
# update), .state/status/code-default.json for the portal: Home says once that the Code page was turned on, with Keep
# and Turn off. Its fields are this machine's own (the folder, the internet switch); written as ./stack writes the
# other status files.
code_default_notice() {
  local d f tmp ws egress
  d="$(status_dir)"; mkdir -p "$d" 2>/dev/null || return 0
  f="$d/code-default.json"
  ws="$(get_env TERMINAL_WORKSPACE | sed 's/\\/\\\\/g; s/"/\\"/g')"
  if terminal_egress_on; then egress=true; else egress=false; fi
  tmp="$(mktemp "$d/.code-default.XXXXXX")" 2>/dev/null || return 0
  printf '{"at": %s, "workspace": "%s", "egress": %s, "egress_mode": "%s", "terminal": %s}\n' "$(date +%s)" "$ws" "$egress" \
    "$(terminal_egress_mode)" "$([ "$CODE_DEFAULT_ON" = 2 ] && echo true || echo false)" > "$tmp" && chmod 644 "$tmp" && mv "$tmp" "$f" || rm -f "$tmp"
}
code_default_notice_clear() { rm -f "$(status_dir)/code-default.json" 2>/dev/null || true; }
code_default_on() {
  local ws real why created=0 ids n
  CODE_DEFAULT_ON=0
  code_default_wanted || return 0
  n="$(code_default_failures)"
  if [ "$n" -ge 2 ]; then
    log "the Code page (on by default) stays off: it did not come up $n times ($(sed -n 's/^why=//p' "$(code_default_failed_file)" 2>/dev/null))" \
      "— turn it on yourself with ./stack code enable once that is fixed"
    return 0
  fi
  if ! terminal_on; then
    ws="$(get_env TERMINAL_WORKSPACE)"; [ -n "$ws" ] || ws="$(terminal_default_workspace)"
    case "$ws" in "~") ws="$HOME" ;; "~/"*) ws="$HOME/${ws#"~/"}" ;; esac
    case "$ws" in /*) ;; *) _code_default_skip "its folder $ws is not an absolute path"; return 0 ;; esac
    if why="$(env_value_problem "$ws")"; then _code_default_skip "the path of its folder $ws $why"; return 0; fi
    if [ ! -e "$ws" ]; then
      if ! (umask 077; mkdir -p "$ws") 2>/dev/null; then _code_default_skip "cannot create its folder $ws"; return 0; fi
      chmod 700 "$ws" 2>/dev/null || true; created=1
    fi
    if [ ! -d "$ws" ]; then _code_default_skip "$ws is not a folder"; return 0; fi
    if ! real="$(terminal_workspace_check "$ws")"; then
      [ "$created" = 0 ] || rmdir "$ws" 2>/dev/null || true
      _code_default_skip "$ws cannot be its folder: $real"; return 0
    fi
    [ "$created" = 0 ] || log "created the workspace folder $real (mode 700)"
    ids="$(terminal_ids)"
    set_env TERMINAL_WORKSPACE "$real"
    set_env TERMINAL_UID "${ids% *}"; set_env TERMINAL_GID "${ids#* }"
    [ "${ids% *}" != 10104 ] || [ "$(id -u)" != 0 ] || warn "running as root: the terminal runs as uid 10104 — give it $real (chown -R 10104:10104 $real)"
    terminal_secrets rotate
    set_env TERMINAL_ENABLED true
    CODE_DEFAULT_ON=2
  else
    CODE_DEFAULT_ON=1
  fi
  code_secrets rotate
  set_env CODE_ENABLED true
  terminal_remote_sync
  code_remote_sync
  # (during ./stack update: in its record, so ./stack rollback puts it back as it was — code_default_rollback — with
  # whether the terminal had a key before; and, when nobody watched the update, a notice for Home)
  if declare -F _record_set >/dev/null && [ "$(_record_get result)" = running ]; then
    _record_set code_default "$CODE_DEFAULT_ON"
    _record_set code_default_key "$([ -n "$(get_env LITELLM_KEY_TERMINAL)" ] && echo kept || echo new)"
    _have_tty || code_default_notice
  fi
  log "The Code page is now on by default: Claude Code in the browser (the Code tab), in a sandbox that sees only" \
    "$(get_env TERMINAL_WORKSPACE) — ./stack code disable turns it off"
  log "its images are built next (the first time: about 1.6 GB on disk and a few minutes)"
}
_code_default_skip() {
  warn "the Code page (on by default) stays off this time: $1. ./stack code enable --workspace DIR turns it on with" \
    "another folder; ./stack code disable keeps it off (setup and updates then stop trying)"
}

# code_setup_hook — setup / ./stack update (after the terminal's): a new image (new code) and the container. Never
# stops setup: a failure leaves the previous one running, with a warning (CODE_SETUP_FAILED=1 for code_default_settle).
CODE_SETUP_FAILED=0; CODE_SETUP_WHY=''
code_setup_hook() {
  local out start
  CODE_SETUP_FAILED=0; CODE_SETUP_WHY=''
  code_remote_sync
  # (Chat's own proxy, no longer its way out: gone before any up — lib/terminal.sh)
  ! declare -F chat_proxy_leave >/dev/null || chat_proxy_leave
  code_ready || return 0
  code_secrets
  sandbox_build_wait   # (lib/steps.sh: when the terminal's step did not wait for it already)
  out="$(mktemp)"; start="$(_now)"; phase_start "Code page"
  # (the gateway again: a no-op, unless the previews' secret was made just now — the first setup after an update)
  if { code_build && up_services terminal-gateway code; } > "$out" 2>&1; then
    rm -f "$out"; log "$(phase_line "Code page" $(($(_now) - start)))"
    # Chat's sandbox (subs-chat): its own, after (not starting is said; the Code page and setup go on); Open WebUI with
    # its connection to the code container (recreated: its connections changed). Each a step of its own.
    timed_step "Chat's sandbox" _subs_chat_up
    timed_step "Open WebUI with your subscriptions" _code_owui_up
    return 0
  fi
  CODE_SETUP_FAILED=1; CODE_SETUP_WHY="the Code page's image did not build or its container did not start"
  warn "Code page: could not build or start it — its last messages:"
  tail -n 15 "$out" | sed 's/^/    /' >&2; rm -f "$out"
  warn "Code page: setup goes on without it; ./stack code enable tries again"
}

# code_default_settle — after the setup hooks: a default this setup turned on that did not come up (the terminal's
# image, its key or the Code page's image) is undone — blank again, its containers gone, the portal, Caddy (and LiteLLM
# and shared-mcp, off the terminal's network) without it — so setup, its checks and an update go on; the next setup
# or update tries again.
code_default_settle() {
  local both why n f
  [ "$CODE_DEFAULT_ON" != 0 ] || return 0
  if [ "${TERMINAL_SETUP_FAILED:-0}" != 1 ] && [ "$CODE_SETUP_FAILED" != 1 ]; then code_default_forget_failures; return 0; fi
  both=0; [ "$CODE_DEFAULT_ON" != 2 ] || both=1
  why="${TERMINAL_SETUP_WHY:-}"; [ -n "$why" ] || why="${CODE_SETUP_WHY:-it did not start}"
  n=$(( $(code_default_failures) + 1 )); f="$(code_default_failed_file)"
  { mkdir -p "${f%/*}" && printf 'count=%s\nwhy=%s\n' "$n" "$(printf '%s' "$why" | tr '\n' ' ' | cut -c1-200)" > "$f"; } 2>/dev/null || true
  if [ "$n" -ge 2 ]; then
    warn "the Code page (on by default) did not come up again ($why): it is off, and setup and updates stop trying." \
      "Turn it on yourself with ./stack code enable once that is fixed (./stack code disable: keep it off)"
  else
    warn "the Code page (on by default) did not come up ($why): it is off again for now, and setup goes on." \
      "The next ./stack setup or update tries once more; ./stack code enable tries now (./stack code disable: keep it off)"
  fi
  # (while compose still knows them)
  if [ "$both" = 1 ]; then dc rm -sf code subs-chat terminal terminal-gateway >/dev/null 2>&1 || true
  else dc rm -sf code subs-chat >/dev/null 2>&1 || true; fi
  ! declare -F chat_proxy_rm >/dev/null || chat_proxy_rm   # (Chat's own egress proxy too, with host egress: lib/terminal.sh)
  set_env CODE_ENABLED ''
  [ "$both" = 0 ] || set_env TERMINAL_ENABLED ''
  terminal_remote_sync
  code_remote_sync
  if [ "$both" = 1 ]; then _terminal_front >/dev/null 2>&1 || warn "could not restart the web app and Caddy without the terminal — ./stack up"
  else _code_front >/dev/null 2>&1 || warn "could not restart the web app and Caddy without the Code page — ./stack up"; fi
  code_network_cleanup
  [ "$both" = 0 ] || terminal_network_cleanup
  if declare -F _record_set >/dev/null && [ -n "$(_record_get code_default)" ]; then _record_set code_default ''; fi
  code_default_notice_clear
  CODE_DEFAULT_ON=0
}

# code_default_rollback MODE [KEY] — ./stack rollback of an update whose setup turned the Code page on by default (its
# record's code_default: 2 = with the terminal, 1 = the Code page alone): what is still as that default left it (true)
# goes back to blank, as before that update — so the next update turns it on again — before the restored code's
# restore and up; a switch you turned off since (false) stays false. The data restored is from before the update: a
# LiteLLM key that update made for the terminal (KEY: new) is not in it, so it goes from .env too. Their containers go
# while compose still knows them; their networks after the up (cmd_rollback). The workspace folder stays.
code_default_rollback() {
  local code=0 term=0
  case "${1:-}" in 1 | 2) ;; *) return 1 ;; esac
  ! flag_on "$(get_env CODE_ENABLED)" || code=1
  [ "$1" != 2 ] || ! flag_on "$(get_env TERMINAL_ENABLED)" || term=1
  if [ "$term" = 1 ]; then dc rm -sf code subs-chat terminal terminal-gateway >/dev/null 2>&1 || true
  elif [ "$code" = 1 ]; then dc rm -sf code subs-chat >/dev/null 2>&1 || true; fi
  [ "$code" = 0 ] || ! declare -F chat_proxy_rm >/dev/null || chat_proxy_rm   # (Chat's own egress proxy too)
  [ "$code" = 0 ] || set_env CODE_ENABLED ''
  [ "$term" = 0 ] || set_env TERMINAL_ENABLED ''
  [ "$1" != 2 ] || [ "${2:-new}" != new ] || set_env LITELLM_KEY_TERMINAL ''
  terminal_remote_sync
  code_remote_sync
  code_default_notice_clear
  if [ "$code" = 1 ] || [ "$term" = 1 ]; then
    log "rollback: that update turned the Code page$([ "$term" = 1 ] && echo ' and its terminal') on by default — off again, as before it (the next ./stack update turns $([ "$term" = 1 ] && echo them || echo it) on again)"
  else
    log "rollback: that update turned the Code page on by default, and you turned it off since — it stays off"
  fi
}

code_status() {
  local st
  if ! code_on; then
    printf 'Code page: off — ./stack code enable turns it on: the Code tab, Claude Code with a chat,\n'
    printf '  permission prompts, models and your files, in the terminal'"'"'s sandbox (README: "The Code page")\n'
    [ -n "$(get_env CODE_ENABLED)" ] || ! code_default_wanted ||
      printf '  (on by default: the next ./stack setup or update turns it on; ./stack code disable keeps it off)\n'
    return 0
  fi
  st="$(dc ps -a --format '{{.State}} {{.Health}}' code 2>/dev/null | head -n 1 || true)"
  printf 'Code page: on — %s (the Code tab; unlock with the web app password, 12 h per browser)\n' "$(portal_url code)"
  if ! terminal_on; then printf '             !! left out: the terminal is off (./stack code enable turns it on)\n'
  elif ! terminal_ready; then printf '             !! left out: %s\n' "$(terminal_why_out)"; fi
  printf '  Container  %s\n' "${st:-not created — ./stack up}"
  printf '  Sandbox    the terminal'"'"'s: %s → /workspace, key claude-code-terminal (budget $%s), internet %s\n' \
    "$(get_env TERMINAL_WORKSPACE)" "$(get_env BUDGET_TERMINAL)" "$(terminal_egress_words)"
  projects_status_lines   # lib/projects.sh: the folders of this computer it sees too
  printf '  Web search %s\n' "$(websearch_status_line --short)"   # lib/websearch.sh: Claude Code's WebSearch
  printf '  Previews   of servers in the sandbox (Ports, in its status bar), at p<port>-<link>.%s\n' "$(get_env PREVIEW_DOMAIN)"
  if [ -n "$(get_env REMOTE_PREVIEW_HOST)" ]; then
    printf '             remote: https://%s (one port at a time per browser; off: ./stack config set REMOTE_PREVIEW (then: false))\n' "$(get_env REMOTE_PREVIEW_HOST)"
  elif [ -n "$(get_env REMOTE_CODE_HOST)" ]; then
    printf '             remote: off (the default; REMOTE_PREVIEW=true turns them on — same-site with your tailnet'"'"'s or domain'"'"'s other apps: docs/remote.md)\n'
  fi
  if flag_on "$(get_env CODE_ALLOW_BYPASS)"; then
    printf '  Bypass     allowed: the mode picker offers Bypass permissions (per session, after a confirmation)\n'
  else printf '  Bypass     off (Settings › Claude Code, or ./stack config set CODE_ALLOW_BYPASS, from this computer)\n'; fi
  if flag_on "$(get_env CODE_AUTO_MODE)"; then
    printf '  Auto       allowed: the mode picker offers Auto (a reviewer model checks actions: %s)\n' "$(auto_reviewer_text)"
  else printf '  Auto       off (Settings › Claude Code, or ./stack config set CODE_AUTO_MODE, from this computer)\n'; fi
  if [ -n "$(get_env REMOTE_CODE_HOST)" ]; then printf '  Remote     on: https://%s (REMOTE_TERMINAL=true)\n' "$(get_env REMOTE_CODE_HOST)"
  else printf '  Remote     off (with the terminal'"'"'s: REMOTE_TERMINAL=true in .env, then ./stack up)\n'; fi
  printf '  Off again  ./stack code disable\n'
}

code_summary_line() {
  code_ready || return 0
  printf '  Code page       %s   (Claude Code with a chat and your files; ./stack code status)\n' "$(portal_url code)"
}

# code_test_checks — ./stack test while it is on (cmd_test's `fails`; no Bedrock calls): the container's health, the
# host's checks (login, the unlock form, another site's Origin), the code container refusing requests without the
# secret header, one round trip to bn-coded (sessions.list, the frames code/server/frames.mjs speaks), and what each
# side must not reach: the code container nothing but Caddy, the sandbox not the code container; the socket folder
# the sandbox user's alone; then the previews (code_preview_checks).
code_test_checks() {
  local code out got
  code_ready || return 0
  code="$(dc ps --format '{{.Health}}' code 2>/dev/null | head -n 1 || true)"
  _check "code container healthy" "$code" healthy
  # shellcheck disable=SC2034  # read by portal_curl
  PORTAL_JAR=''
  code="$(portal_curl code / -s -m 10 -o /dev/null -w '%{http_code}' -H 'Accept: text/html' || true)"
  _check "code host without a session → login" "$code" 302
  if portal_session_start; then
    # locally (through our own Caddy) a valid session unlocks the Code page itself — no second password (JON-1140): the
    # navigation is sent to /.bn/session-unlock, which mints the unlock. (Remote access still shows the password form.)
    out="$(portal_curl code / -s -m 10 -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Accept: text/html' || true)"
    case "$out" in '302 '*'/.bn/session-unlock'*) got=yes ;; *) got=no ;; esac
    _check "code host with a local session → single sign-on (auto-unlock, no second password)" "$got" yes
    code="$(portal_curl code /ws -s -m 10 -o /dev/null -w '%{http_code}' -H 'Origin: http://evil.example' || true)"
    _check "code host refuses another site's Origin" "$code" 403
    portal_session_end
  else
    _skip "code host unlock checks" "web app login failed"
  fi
  out="$(dc exec -T caddy wget -S -O /dev/null -T 10 http://code-upstream:8095/api/state 2>&1 || true)"
  _check "the code container refuses requests without the secret header" "$(printf '%s\n' "$out" | awk '!f && /^  HTTP\// { print $2; f = 1 }')" 407
  out="$(dc exec -T code node -e 'const net = require("net"); const hosts = [["litellm", 4000], ["portal", 8000], ["terminal", 7681], ["gateway", 8091], ["shared-mcp", 8000], ["1.1.1.1", 443]];
    let left = hosts.length; const res = {};
    for (const [h, p] of hosts) { const s = net.connect({ host: h, port: p, timeout: 3000 }); const done = (r) => { res[h] = r; s.destroy(); if (!--left) console.log(hosts.map(([x]) => res[x]).join(" ")); };
      s.on("connect", () => done("open")); s.on("timeout", () => done("closed")); s.on("error", () => done("closed")); }' 2>/dev/null || true)"
  _check "the code container reaches nothing but Caddy (no LiteLLM, web app, sandbox, gateway, shared-mcp, internet)" "$out" "closed closed closed closed closed closed"
  # one op over the spawn socket: OPEN {op: sessions.list} -> a RESULT frame (0x15) with a sessions list
  out="$(_probe dc exec -T code node -e 'const s = require("net").connect("/run/bn-code/coded.sock"); const p = Buffer.from(JSON.stringify({ op: "sessions.list" }));
    const h = Buffer.alloc(5); h[0] = 1; h.writeUInt32BE(p.length, 1); let b = Buffer.alloc(0);
    const t = setTimeout(() => { console.log("timeout"); process.exit(0); }, 10000);
    s.on("connect", () => s.write(Buffer.concat([h, p])));
    s.on("data", (d) => { b = Buffer.concat([b, d]); if (b.length < 5 || b.length < 5 + b.readUInt32BE(1)) return;
      let ok = "bad"; try { ok = b[0] === 0x15 && Array.isArray(JSON.parse(b.subarray(5, 5 + b.readUInt32BE(1))).sessions) ? "ok" : "bad"; } catch { /* bad */ }
      console.log(ok); clearTimeout(t); s.destroy(); });
    s.on("error", (e) => { console.log("error " + e.code); clearTimeout(t); });' 2>/dev/null || true)"
  _check "the code container reaches bn-coded in the sandbox (a sessions.list round trip on its socket)" "$out" ok
  # shellcheck disable=SC2016  # expanded in the container
  # (directly: through its egress proxy, TERMINAL_EGRESS=internet, a container's name is refused anyway)
  out="$(_probe dc exec -T terminal timeout 20 sh -c 'curl --noproxy "*" -s -m 3 -o /dev/null -w "%{http_code}" http://code-upstream:8095/ || true; printf " %s" "$(stat -c %a /run/bn-code)"; test -S /run/bn-code/coded.sock && printf " socket"' 2>/dev/null || true)"
  _check "the sandbox cannot reach the code container; bn-coded listens in its own folder (mode 700)" "$out" "000 700 socket"
  # Chat's own egress proxy, while the terminal's way out is the direct one (TERMINAL_EGRESS=host:
  # compose.code-egress.yaml): healthy; Chat's sandbox has no route around it (a public address, the terminal: directly,
  # nothing answers); through it, refused before any connection: this computer by Docker's name and LiteLLM's port on
  # its loopback, the metadata address, a private address, the IPv6 loopback and the stack's containers by name
  if [ "$(terminal_egress_mode)" = host ]; then
    code="$(dc ps --format '{{.Health}}' chat-egress 2>/dev/null | head -n 1 || true)"
    _check "Chat's own egress proxy healthy (the terminal's way out is the direct one)" "$code" healthy
    # shellcheck disable=SC2016  # expanded in the container
    out="$(PROBE_DEADLINE_S=90 _probe dc exec -T -e LP="$(get_env LITELLM_PORT)" subs-chat timeout 80 sh -c 'for u in http://1.1.1.1/ http://terminal:7681/; do curl --noproxy "*" -s -m 4 -o /dev/null -w "%{http_code} " "$u" || true; done; for u in "http://host.docker.internal:$LP/" "http://127.0.0.1:$LP/v1/models" http://169.254.169.254/latest/meta-data/ http://10.0.0.1/ "http://[::1]/" http://terminal:7681/ http://litellm:4000/health/liveliness; do env -u NO_PROXY -u no_proxy curl -g -x http://egress:3128 -s -m 10 -o /dev/null -w "%{http_code} " "$u" || true; done' 2>/dev/null || true)"
    _check "Chat's sandbox: no route around its own proxy; through it no host.docker.internal, LiteLLM's port, metadata, private or ::1 address, no container" \
      "$(printf '%s' "$out" | tr -s ' ' | sed 's/ $//')" "000 000 403 403 403 403 403 403 403"
  fi
  code_preview_checks
}

# code_preview_checks — the previews (part of code_test_checks): bn-preview in its own socket folder, the gateway's
# :7682 refusing requests without the preview's secret, a forged preview link refused by the portal's check, and one
# real link (the Code page unlocked with the portal password, as the page does) through the whole chain — Caddy, the
# portal's check, the gateway, bn-preview — to a port nothing listens on: bn-preview's own "nothing is listening" page.
code_preview_checks() {
  local d p out url host fake
  d="$(get_env PREVIEW_DOMAIN)"; p="$(portal_port)"
  # shellcheck disable=SC2016  # expanded in the container
  out="$(_probe dc exec -T terminal timeout 20 sh -c 'printf "%s" "$(stat -c %a /run/bn-preview)"; test -S /run/bn-preview/preview.sock && printf " socket"' 2>/dev/null || true)"
  _check "bn-preview listens in its own folder in the sandbox (mode 700)" "$out" "700 socket"
  out="$(dc exec -T caddy wget -S -O /dev/null -T 10 http://terminal-upstream:7682/ 2>&1 || true)"
  _check "the terminal's gateway refuses preview requests without the secret header" "$(printf '%s\n' "$out" | awk '!f && /^  HTTP\// { print $2; f = 1 }')" 407
  fake="p5173-aaaaaaaaa$(printf 'a%.0s' $(seq 1 24)).$d"
  out="$(curl -s -m 10 -o /dev/null -w '%{http_code}' --resolve "$fake:$p:127.0.0.1" "http://$fake:$p/" || true)"
  _check "a forged preview link is refused" "$out" 403
  # the same-site guard on every app host (caddy/Caddyfile not_from_preview): a preview's Origin, and another host's
  # script (Sec-Fetch-Site: same-site, not a page load) — refused by Caddy before the portal; a page load passes
  # shellcheck disable=SC2034  # read by portal_curl
  PORTAL_JAR=''
  out="$(portal_curl '' /api/summary -s -m 10 -o /dev/null -w '%{http_code}' -H "Origin: http://$fake:$p" || true)"
  out="$out $(portal_curl code /api/state -s -m 10 -o /dev/null -w '%{http_code}' -X POST -H 'Sec-Fetch-Site: same-site' -H 'Sec-Fetch-Mode: cors' || true)"
  out="$out $(portal_curl chat /api/config -s -m 10 -o /dev/null -w '%{http_code}' -H 'Sec-Fetch-Site: same-site' -H 'Sec-Fetch-Mode: cors' || true)"
  out="$out $(portal_curl '' /login -s -m 10 -o /dev/null -w '%{http_code}' -H 'Sec-Fetch-Site: same-site' -H 'Sec-Fetch-Mode: navigate' -H 'Accept: text/html' || true)"
  _check "the same-site guard: a preview's Origin, another host's POST and fetch refused; a page load passes" "$out" "403 403 403 200"
  # shellcheck disable=SC2034  # read by portal_curl
  PORTAL_JAR=''
  if ! portal_session_start; then _skip "a preview through the whole chain" "web app login failed"; return 0; fi
  out="$(printf '%s' "$(get_env PORTAL_PASSWORD)" | portal_curl code /.bn/unlock -s -m 15 -o /dev/null -w '%{http_code}' -c "$PORTAL_JAR" \
    -H "Origin: $(portal_url code)" --data-urlencode 'password@-' 2>/dev/null || true)"
  url="$(portal_curl code '/.bn/preview?port=9&format=json' -s -m 10 -H 'Sec-Fetch-Site: same-origin' 2>/dev/null | sed -n 's/.*"url": *"\([^"]*\)".*/\1/p')"
  portal_session_end
  host="${url#http://}"; host="${host%%/*}"; host="${host%:*}"
  case "$host" in p9-*."$d") out="$(curl -s -m 15 --resolve "$host:$p:127.0.0.1" "$url" -w ' %{http_code}' || true)" ;; *) out="no link (unlock $out)" ;; esac
  case "$out" in *"Nothing is listening on port 9 in the sandbox"*" 502") out=yes ;; esac
  _check "a preview link goes through Caddy, the web app's check and the gateway to bn-preview" "$out" yes
}

# code_image_refs -> its local build while it is on (lib/images.sh keeps it as :previous for rollback)
code_image_refs() { ! code_on || printf '%s/code:local\n' "$(project_name)"; }

# --- backup / restore of the Code page's records (JON-1559) ---
# The code-state volume (compose.code.yaml: /var/lib/bn-code in the code container) holds the Code page's own records: the Git
# hosts' tokens and keys, the project list, the index of copied sessions, preferences, Chat's session map, the history of
# other tools' sessions. ./stack backup copies it as codestate.tar.gz (mode 600, like .env: it holds secrets) and ./stack
# restore puts it back whole, with the code container stopped. The copy is made with the container RUNNING: every record
# is written as a temporary file renamed over it (githosts.mjs, projects.mjs, userprefs.mjs, chat.mjs, import-sessions.mjs,
# import-setup.mjs, agents/store.mjs index.json), so tar reads each as a whole file. The one exception is a session's
# history (agents/<id>.jsonl, agents/store.mjs append): events are appended in place, so a copy can end in a torn line; the
# next append starts a new line, and the history loses at most the event being written at the moment of the copy.
# The writers' temporary files are left out (the exact names each writer uses), and so are the lock files. tar's exit 1 (a file
# that changed or went while it was read) is accepted. The job is a throwaway container of the code image (a build on this
# computer: nothing is pulled), started beside the git server's copy (lib/commands.sh _backup_named), and takes about a
# second. File names and contents are never printed.

# code_state_volume -> the Code page's volume
code_state_volume() { printf '%s_code-state\n' "$(project_name)"; }
# _code_job VOLMODE HOST_DIR HOSTMODE SCRIPT — lib/localgit.sh's volume job, on the Code page's volume and image
_code_job() { _LG_VOLUME="$(code_state_volume)" _LG_IMAGE="$(project_name)/code:local" _lg_volume_job "$@"; }
# code_state_present -> 0 when the Code page is on, its volume exists and its image is built (else there is nothing to copy)
code_state_present() {
  code_on || return 1
  docker volume inspect "$(code_state_volume)" >/dev/null 2>&1 || return 1
  docker image inspect "$(project_name)/code:local" >/dev/null 2>&1
}

# code_backup_into DIR — DIR/codestate.tar.gz (nothing when the Code page is off, has no volume yet, or the volume is empty).
# Returns 1 when the copy failed.
code_backup_into() {
  code_state_present || return 0
  # (excluded: the lock files and each writer's temporary file: .index-*, .forgotten-*, .trim-* (agents/store.mjs), .hosts-*,
  # .projects-*, .prefs-* (their PID, then 12 hex digits), .<record>.json-PID-* (the import records), conversations.json.* (chat.mjs))
  # shellcheck disable=SC2016  # (expanded by the container's sh)
  _code_job ro "$1" '' 'set -e; umask 077; [ -n "$(ls -A /v)" ] || exit 0; rc=0
    tar -C /v --exclude=.lock --exclude=.lock.break --exclude=".index-????????????" --exclude=".forgotten-????????????" \
      --exclude=".trim-????????????" --exclude=".hosts-*-????????????" --exclude=".projects-*-????????????" \
      --exclude=".prefs-*-????????????" --exclude=".*.json-[0-9]*-????????????" --exclude="conversations.json.????????????" \
      -czf /backup/codestate.tar.gz . 2>/dev/null || rc=$?
    [ "$rc" -le 1 ] || exit "$rc"
    chmod 600 /backup/codestate.tar.gz
    [ -z "${LG_UID:-}" ] || chown "$LG_UID:$LG_GID" /backup/codestate.tar.gz' >/dev/null
}

# code_validate_archive FILE -> 0 when FILE is a readable archive of plain files and folders inside the volume
# (localgit_validate_archive) with no setuid, setgid or sticky bit in any listed mode: the restore's tar runs as root, and
# a crafted backup must not plant such a file in a volume the code container uses
code_validate_archive() {
  localgit_validate_archive "$1" || return 1
  # (no setuid or setgid bit anywhere, and a sticky bit only on a folder: the volume's own top folder is 1777, as the
  # code image makes /var/lib/bn-code, and on a folder the bit only limits who may delete in it)
  tar -tvzf "$1" 2>/dev/null | awk '{ m = $1; if (substr(m, 4, 1) ~ /[sS]/ || substr(m, 7, 1) ~ /[sS]/ || (substr(m, 10, 1) ~ /[tT]/ && substr(m, 1, 1) != "d")) bad = 1 } END { exit bad }'
}

# code_state_kb -> the volume's size in KB (nothing when there is none to copy or it cannot be read)
code_state_kb() {
  local d="$STACK_DIR/.state/lg-size" kb
  code_state_present || return 0
  mkdir -p "$d" 2>/dev/null && chmod 700 "$STACK_DIR/.state" "$d" 2>/dev/null || return 0
  kb="$(_code_job ro "$d" ro 'du -sk /v | cut -f1' 2>/dev/null | tail -n 1)" || return 0
  case "$kb" in '' | *[!0-9]*) return 0 ;; esac
  printf '%s\n' "$kb"
}

# _code_restore_job DIR MODE — the restore script (stage | swap | all) on the Code page's volume, in a container of a fixed
# name, so only one runs on the volume at a time. The records are never emptied before the new ones are known to be whole.
_code_restore_job() {
  local name; name="$(project_name)-code-restore"
  if [ -n "$(docker ps -aq --filter "name=^${name}\$" 2>/dev/null)" ]; then
    warn "an earlier restore's job ($name) is still on the Code page's volume: wait until docker ps no longer lists it (docker rm -f $name once it has stopped), then run ./stack restore again"
    return 1
  fi
  _LG_JOB_NAME="$name" _code_job '' "$1" ro "$(_lg_restore_script "$2" codestate.tar.gz "the Code page's records" "the Code page's archive" 1)" >/dev/null
}

# code_stage_restore DIR — the archive unpacked and checked in the volume's staging folder; the records are not touched
# (cmd_restore runs it before it changes anything else). Returns 1 on failure (the job says why on stderr). Until the swap
# runs, an exit hook removes the staged copy.
_CODE_STAGED=''
code_stage_restore() {
  if ! docker image inspect "$(project_name)/code:local" >/dev/null 2>&1; then
    warn "the Code page's image is not built on this computer, so its records cannot be restored — ./stack up builds it; then ./stack restore again"
    return 1
  fi
  docker volume inspect "$(code_state_volume)" >/dev/null 2>&1 || dc up --no-start --no-deps code >/dev/null 2>&1 || true
  _code_restore_job "$1" stage || return 1
  _CODE_STAGED="$1"; on_exit _code_drop_staged
}
_code_drop_staged() {
  local dir="$_CODE_STAGED"
  [ -n "$dir" ] || return 0
  _CODE_STAGED=''; off_exit _code_drop_staged
  _code_job '' "$dir" ro '[ -e /v/.restore-swapping ] || rm -rf /v/.restore-new /v/.restore-old' >/dev/null 2>&1 ||
    warn "the Code page's volume still holds an unused copy of its records (.restore-new); the next ./stack restore removes it"
}

# code_restore_from DIR [staged] — the code container stopped, then the volume's contents replaced by what code_stage_restore
# unpacked (without "staged", it stages first). Returns 1 on failure, with the records as they were. The caller's up starts
# the container again.
code_restore_from() {
  dc stop code >/dev/null 2>&1 || true
  _CODE_STAGED=''; off_exit _code_drop_staged   # (the swap removes the staged folder whether it succeeds or not)
  _code_restore_job "$1" "$([ "${2:-}" = staged ] && echo swap || echo all)"
}

# code_rollback_cleanup — ./stack rollback to a version without the Code page: its container goes (by its Compose
# labels; that version's compose files do not know it). .env keeps CODE_*: ./stack update brings it back.
code_rollback_cleanup() {
  local p ids s
  p="$(project_name)"
  for s in code subs-chat chat-egress; do
    ids="$(docker ps -aq --filter "label=com.docker.compose.project=$p" --filter "label=com.docker.compose.service=$s" 2>/dev/null || true)"
    # shellcheck disable=SC2086  # one id per word
    [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || warn "could not remove the $s container — docker rm -f $p-$s-1"
  done
  code_on || return 0
  log "code: the version you rolled back to has no Code page (./stack update brings it back)"
}

# code_uninstall_cleanup — ./stack uninstall, after compose's down: its network, its state volume (Git hosts: tokens and
# SSH keys go with the install), Chat's sign-in volumes and images by their exact names, whether or not it is on now
# (the socket volume is the terminal's: terminal_uninstall_cleanup)
code_uninstall_cleanup() {
  local p; p="$(project_name)"
  code_network_cleanup
  docker volume rm "${p}_code-state" "${p}_code-projects-public" >/dev/null 2>&1 || true
  # (Chat's own sign-ins: by their exact names)
  docker volume rm "${p}_subs-chat-claude" "${p}_subs-chat-codex" "${p}_subs-chat-copilot" "${p}_subs-chat-gemini" "${p}_subs-chat-grok" >/dev/null 2>&1 || true
  docker image rm "$p/code:local" "$p/code:previous" >/dev/null 2>&1 || true
}
