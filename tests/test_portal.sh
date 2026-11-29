# shellcheck shell=bash
# Batch B: portal host names, the portal port, migration of the old direct ports, curl through Caddy.
. "$STACK_DIR/lib/commands.sh"
# On Linux the portal's folders ask Docker whether it runs rootless (lib/prices.sh portal_gid): answered here as
# Docker Engine (rootful), never by the real docker (a test of rootless Docker sets its own)
_docker_rootless() { return 1; }

test_default_portal_host_follows_project() {
  assert_eq "$(default_portal_host devos-ade)" "devos-ade.localhost"
  assert_eq "$(default_portal_host bn-dev)" "bn-dev.localhost"
  assert_eq "$(default_portal_host my_copy-)" "my-copy.localhost"
}

test_valid_hostname() {
  for h in devos-ade.localhost bn-dev.localhost a.b x1; do valid_hostname "$h" || { echo "rejected $h" >&2; return 1; }; done
  for h in '' Bn.localhost .x x. a..b -a.b a-.b 'a b' 'a/b' 'a_b'; do
    if valid_hostname "$h"; then echo "accepted '$h'" >&2; return 1; fi
  done
}

test_portal_url_omits_port_80() {
  printf 'PORTAL_HOST=devos-ade.localhost\nPORTAL_PORT=80\n' > "$ENV_FILE"
  assert_eq "$(portal_url)" "http://devos-ade.localhost"
  assert_eq "$(portal_url chat)" "http://chat.devos-ade.localhost"
  set_env PORTAL_PORT 8800
  assert_eq "$(portal_url admin)" "http://admin.devos-ade.localhost:8800"
}

test_portal_host_defaults_without_env() {
  printf 'COMPOSE_PROJECT_NAME=bn-dev\n' > "$ENV_FILE"
  assert_eq "$(portal_url files)" "http://files.bn-dev.localhost"
}

test_setup_portal_host_derives_keeps_and_validates() {
  printf 'COMPOSE_PROJECT_NAME=bn-dev\n' > "$ENV_FILE"
  setup_portal_host
  assert_eq "$(get_env PORTAL_HOST)" "bn-dev.localhost"
  set_env PORTAL_HOST mine.localhost; setup_portal_host
  assert_eq "$(get_env PORTAL_HOST)" "mine.localhost"
  set_env PORTAL_HOST 'Bad_Host'
  if (setup_portal_host) 2>/dev/null; then echo "should die" >&2; return 1; fi
}

test_public_portal_host_needs_explicit_opt_in() {
  printf 'PORTAL_HOST=example.test\n' > "$ENV_FILE"
  if out="$(setup_portal_host 2>&1)"; then echo "should refuse a non-.localhost host" >&2; return 1; fi
  assert_contains "$out" "does not end in .localhost"
  assert_contains "$out" "DEVOS_ADE_ALLOW_PUBLIC_HOST=1"
  assert_contains "$out" "Secure"
  out="$(DEVOS_ADE_ALLOW_PUBLIC_HOST=1 setup_portal_host 2>&1)" || return 1
  assert_contains "$out" "resolve to 127.0.0.1"
  set_env DEVOS_ADE_ALLOW_PUBLIC_HOST 1   # the opt-in may also live in .env
  setup_portal_host 2>/dev/null || return 1
}

test_migrate_direct_ports_drops_only_the_old_keys() {
  printf 'LITELLM_PORT=4000\nOPENWEBUI_PORT=8082\nRUSTFS_CONSOLE_PORT=9001\nPORTAL_PORT=80\n' > "$ENV_FILE"
  out="$(migrate_direct_ports 2>&1)"
  assert_contains "$out" "removed OPENWEBUI_PORT RUSTFS_CONSOLE_PORT from .env"
  assert_eq "$(cat "$ENV_FILE")" "$(printf 'LITELLM_PORT=4000\nPORTAL_PORT=80')"
  assert_eq "$(migrate_direct_ports 2>&1)" ""   # second run: nothing to do, nothing said
}

# --- cmd_up keeps PORTAL_ORIGIN in sync with hand-edited PORTAL_HOST / PORTAL_PORT ---

_stub_up() {
  ensure_images() { :; }; owui_build() { :; }; litellm_build() { :; }; run_phase() { :; }; sync_budget_banner() { :; }; cmd_status() { :; }; maybe_auto_open() { :; }
  portal_login() { echo 303; }; aws_auth_check() { :; }   # (tested in test_host.sh)
  dc() { :; }; refresh_prices() { :; }   # never the real Compose project (it may be a live install)
  owui_apply_hidden() { :; }   # (lib/owui.sh: tested in test_settings.sh)
  # never this checkout's litellm/ either (STACK_DIR is the checkout): in one that ran setup, the re-render would copy
  # LiteLLM's hook into it whenever lib/litellm-hooks/bn_hooks.py had changed (right after a pull) and write a temp
  # config next to it (tested with a folder of their own in test_price_updates.sh, test_stt.sh, test_openrouter.sh)
  config_prices_line() { echo p; }; stt_up_hook() { return 1; }; reprice_litellm_config() { return 1; }
  openrouter_up_hook() { :; }
  chat_proxy_rm() { :; }   # (lib/terminal.sh: tested in test_terminal.sh)
}

test_up_rewrites_portal_origin() {
  printf 'PORTAL_HOST=mine.localhost\nPORTAL_PORT=8900\nPORTAL_ORIGIN=http://devos-ade.localhost\n' > "$ENV_FILE"
  _stub_up
  cmd_up 2>/dev/null
  assert_eq "$(get_env PORTAL_ORIGIN)" "http://mine.localhost:8900"
  assert_eq "$(get_env CHAT_ORIGIN)" "http://chat.mine.localhost:8900"   # Open WebUI's CORS_ALLOW_ORIGIN
  assert_eq "$(get_env CODE_ORIGIN)" "http://code.mine.localhost:8900"   # Caddy's frame-ancestors (the terminal panel, previews, artifacts)
  printf 'CHAT_HOST=talk.localhost\nPORTAL_PORT=80\n' >> "$ENV_FILE"
  cmd_up 2>/dev/null
  assert_eq "$(get_env CHAT_ORIGIN)" "http://talk.localhost"
  assert_eq "$(get_env CODE_ORIGIN)" "http://code.mine.localhost"        # (no stray :80 at the default port — JON-1127)
}

# JON-1127: on plain HTTP at port 80 the browser sends no ":80", and _portal_url_at leaves it off. Every browser-facing
# origin ./stack writes (PORTAL/CHAT/GIT/CODE_ORIGIN) and the one Caddy builds inline (the preview/artifact wildcard,
# via PORT_SUFFIX) must agree, or a cross-origin / CSP frame-ancestors check fails — the Code page's terminal panel,
# previews, the artifact viewer, and the Chat->Code hand-off. The e2e never caught it: it runs on a high port (where
# both sides carry the port), never 80.
test_browser_origins_omit_port_80_consistently() {
  printf 'PORTAL_HOST=devos-ade.localhost\nPORTAL_PORT=80\n' > "$ENV_FILE"
  assert_eq "$(portal_port_suffix)" ""
  save_portal_origin
  assert_eq "$(get_env CODE_ORIGIN)" "http://code.devos-ade.localhost"
  assert_eq "$(get_env CODE_ORIGIN)" "$(portal_url code)"               # the same rule as every other origin
  assert_eq "$(get_env PORT_SUFFIX)" ""                                 # Caddy's inline preview/artifact origins
  # a non-default port: every origin carries it, exactly as the browser does
  set_env PORTAL_PORT 8800
  assert_eq "$(portal_port_suffix)" ":8800"
  save_portal_origin
  assert_eq "$(get_env CODE_ORIGIN)" "http://code.devos-ade.localhost:8800"
  assert_eq "$(get_env PORT_SUFFIX)" ":8800"
  # and over HTTPS the port is kept whatever it is (the browser keeps it off 443 only; local HTTPS is never on 443)
  printf 'PORTAL_HOST=devos-ade.localhost\nPORTAL_PORT=80\nPORTAL_HTTPS=true\n' > "$ENV_FILE"
  assert_eq "$(portal_port_suffix)" ":80"
}

# JON-1127: the Caddy files must build their inline browser-facing origins with {$PORT_SUFFIX} (empty at port 80),
# never a hardcoded :{$PORTAL_PORT} — which would be a different origin than the browser's at port 80. (Redirect
# targets in legacy-on.caddy may still carry it: a 308 Location is normalized by the browser, not origin-compared.)
test_caddy_files_use_port_suffix_in_origins() {
  for f in code-on artifact-on; do
    ! grep -nE ':\{\$PORTAL_PORT' "$STACK_DIR/caddy/$f.caddy" ||
      { echo "caddy/$f.caddy still builds an origin with :{\$PORTAL_PORT} (use {\$PORT_SUFFIX}) — JON-1127" >&2; return 1; }
  done
}

test_open_webui_answers_cross_origin_requests_from_chat_only() {
  [ -n "${BN_REAL_DOCKER:-}" ] && "$BN_REAL_DOCKER" compose version >/dev/null 2>&1 || { echo "no docker compose" >&2; return 77; }
  docker() { case "$*" in *" config --format json") "$BN_REAL_DOCKER" "$@" ;; *) echo "unexpected docker $*" >&2; return 97 ;; esac; }
  printf 'POSTGRES_PASSWORD=p\nRUSTFS_ACCESS_KEY=a\nRUSTFS_SECRET_KEY=s\nLITELLM_MASTER_KEY=m\nLITELLM_SALT_KEY=s\nLITELLM_UI_PASSWORD=u\nWEBUI_SECRET_KEY=w\nOPENWEBUI_ADMIN_EMAIL=a@b.c\nOPENWEBUI_ADMIN_PASSWORD=p\nSHARED_MCP_TOKEN=t\nCHAT_ORIGIN=http://chat.mine.localhost:8900\n' > "$ENV_FILE"
  _cors() { dc config --format json 2>/dev/null | python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["open-webui"]["environment"]["CORS_ALLOW_ORIGIN"])'; }
  assert_eq "$(_cors)" "http://chat.mine.localhost:8900"
  printf 'REMOTE_CHAT_HOST=devos-ade-chat.tail1234.ts.net\n' >> "$ENV_FILE"
  assert_eq "$(_cors)" "http://chat.mine.localhost:8900;https://devos-ade-chat.tail1234.ts.net"
  # before ./stack up has written CHAT_ORIGIN: Open WebUI's own default, never an origin that is not Chat's
  printf 'CHAT_ORIGIN=\n' >> "$ENV_FILE"
  assert_eq "$(_cors)" "*"
}

test_up_refuses_a_public_host_edited_into_env() {
  printf 'PORTAL_HOST=example.test\nPORTAL_PORT=80\n' > "$ENV_FILE"
  _stub_up
  if (cmd_up) 2>/dev/null; then echo "cmd_up should refuse" >&2; return 1; fi
}

# --- portal session files never linger in .state/ ---

_jars() { find "$STATE_DIR" -name 'portal-session.*' 2>/dev/null | wc -l | tr -d ' '; }

test_failed_portal_login_leaves_no_session_file() {
  portal_login() { echo 401; }
  if (portal_session_or_die) 2>/dev/null; then echo "should die" >&2; return 1; fi
  assert_eq "$(_jars)" 0
}

test_session_file_is_removed_when_setup_dies() {
  portal_login() { echo 303; }
  local rc=0
  ( portal_session_or_die; [ -f "$PORTAL_JAR" ] || exit 3; die "ensure_openwebui_api_key failed" ) 2>/dev/null || rc=$?
  assert_eq "$rc" 1
  assert_eq "$(_jars)" 0
}

test_session_cleanup_composes_with_other_exit_hooks() {
  portal_login() { echo 303; }
  _hook_a() { echo a >> "$TMP/hooks"; }
  ( on_exit _hook_a; portal_session_start; trap -p EXIT > "$TMP/trap"; exit 0 )
  assert_eq "$(cat "$TMP/hooks")" a
  assert_eq "$(_jars)" 0
  # a hook taken off again does not run; the others still do
  : > "$TMP/hooks"
  ( on_exit _hook_a; portal_session_start; off_exit _hook_a; exit 0 )
  assert_eq "$(cat "$TMP/hooks")" ""
  assert_eq "$(_jars)" 0
}

test_session_file_is_removed_on_sigterm() {
  portal_login() { echo 303; }
  local rc=0
  # sh's parent is the subshell (bash 3.2 has no $BASHPID): it is killed while the session is open.
  # shellcheck disable=SC2016
  ( portal_session_start; [ "$(_jars)" = 1 ] || exit 3; sh -c 'kill -TERM $PPID'; sleep 5; exit 4 ) 2>/dev/null || rc=$?
  assert_eq "$rc" 143
  assert_eq "$(_jars)" 0
}

test_stale_session_files_are_cleared() {
  mkdir -p "$STATE_DIR"
  : > "$STATE_DIR/portal-session.OLD123"; touch -t 202001010000 "$STATE_DIR/portal-session.OLD123"
  : > "$STATE_DIR/portal-session.NEW123"   # another run in progress right now: left alone
  portal_login() { echo 303; }
  ( portal_session_start; portal_session_end )
  [ ! -e "$STATE_DIR/portal-session.OLD123" ] || { echo "stale jar kept" >&2; return 1; }
  [ -e "$STATE_DIR/portal-session.NEW123" ] || { echo "a fresh jar of another run was deleted" >&2; return 1; }
}

# --- static hardening of compose.yaml / Caddyfile ---

test_compose_portal_state_and_caddy_hardening() {
  local c; c="$(cat "$STACK_DIR/compose.yaml")"
  assert_contains "$c" "      - portal-state:/state"
  assert_contains "$c" "  portal-state:"
  assert_contains "$c" '"/data:uid=65534,gid=65534,mode=0700"'
  assert_contains "$c" '"/config:uid=65534,gid=65534,mode=0700"'
  assert_contains "$c" "portal: { condition: service_healthy }"
  assert_contains "$(cat "$STACK_DIR/caddy/Caddyfile")" "request_body /login {"
  assert_contains "$(cat "$STACK_DIR/caddy/Caddyfile")" "max_size 16KB"
}

# A Caddy that adds a secret header logs no request headers (JON-1011): a failed proxied request's log has the headers sent
# upstream (Caddy leaves out only Cookie and Authorization). The main Caddy adds the code container's, the portal's, the
# terminal's, the preview's and the git server's; the terminal's gateway the terminal's. (ollama-gate.caddy adds none.)
test_caddy_logs_have_no_request_headers() {
  local f g
  for f in Caddyfile terminal-gateway.caddy; do
    g="$(awk '/^\{$/ { on = 1 } on { print } on && /^\}$/ { exit }' "$STACK_DIR/caddy/$f" | grep -v '^[[:space:]]*#' | tr -d '\t')"
    assert_contains "$g" "log default {
format filter {
wrap json
fields {
request>headers delete
}
}
}" || { echo "caddy/$f: its global options have no filter for request headers" >&2; return 1; }
  done
  # (and no site of its own logs otherwise)
  assert_eq "$(grep -lE '^[[:space:]]*log( |$)' "$STACK_DIR/caddy/Caddyfile" "$STACK_DIR"/caddy/*.caddy | sed 's|.*/||' | tr '\n' ' ')" "Caddyfile terminal-gateway.caddy "
}

test_caddy_web_app_files_are_public_before_login() {
  # Browsers fetch the manifest, its icons and the service worker without the session cookie.
  local f="$STACK_DIR/caddy/Caddyfile" line
  line="$(grep '@public path' "$f")"
  assert_contains "$line" " /manifest.webmanifest"
  assert_contains "$line" " /sw.js"
  # browsers ask for /favicon.ico on their own, before any login: the portal serves the 32 px PNG there itself
  assert_contains "$line " " /favicon.ico "
  # Exactly the icon files the portal serves (portal/appicons.py FILES), each by name: no wildcard, so nothing
  # else that ever lands under /icons/ (the provider logos) is public.
  local names n
  names="$(sed -n 's/^ *"\(app-[a-z0-9-]*\.png\)": (.*/\1/p' "$STACK_DIR/portal/portal/appicons.py")"
  [ "$(printf '%s\n' "$names" | wc -l | tr -d ' ')" -ge 10 ] || { echo "icon list not found in appicons.py" >&2; return 1; }
  for n in $names; do assert_contains "$line " " /icons/$n "; done
  assert_eq "$(printf '%s\n' "$line" | tr ' ' '\n' | grep -c '^/icons/')" "$(printf '%s\n' "$names" | wc -l | tr -d ' ')"
  # ...and never a wildcard, the provider logos or anything else under /icons/ or /static/ beyond the login page's
  # own files: its style sheets, its script (the password's Show / Hide), the logo and the three fonts (docs/design.md),
  # each by name.
  case "$line" in *"*"*) echo "public paths use a wildcard: $line" >&2; return 1 ;; esac
  case "$line" in *" /icons/"[!a]*) echo "public paths too broad: $line" >&2; return 1 ;; esac
  assert_eq "$(printf '%s\n' "$line" | tr ' ' '\n' | grep '^/static/' | sort | tr '\n' ' ')" \
    "/static/fonts.css /static/fonts/inter-latin-wght-normal.woff2 /static/fonts/jetbrains-mono-latin-wght-normal.woff2 /static/fonts/source-serif-4-latin-wght-normal.woff2 /static/login.css /static/login.js /static/logo.svg /static/tokens.css "
}

test_caddy_unknown_host_is_the_portals_page_and_public_files_only() {
  # A name that is not this install's (every catch-all, here and on the remote sites): the portal's one page for it
  # (every page load rewritten there: no other path of the portal) and the sign-in page's public files it needs, by
  # name; no cookie, sign-in header or proxy secret goes on (UX-10)
  local f="$STACK_DIR/caddy/Caddyfile" snip pub assets
  snip="$(sed -n '/^(unknown_host) {/,/^}/p' "$f")"
  assert_contains "$snip" "rewrite @bn_unknown_page /auth/unknown-host?site={args[0]}"
  for h in Cookie Authorization X-Portal-User X-Portal-Remote X-Portal-Proxy Tailscale-User-Login; do
    assert_contains "$snip" "request_header -$h"
  done
  case "$snip" in *PORTAL_PROXY_SECRET* | *"request_header X-Portal"*) echo "the unknown host passes something on" >&2; return 1 ;; esac
  pub="$(grep '@public path' "$f" | tr ' ' '\n' | grep '^/static/' | sort)"
  assets="$(printf '%s\n' "$snip" | grep -E '^[[:space:]]*path ' | tr ' \t' '\n\n' | grep '^/' | sort)"
  [ -n "$assets" ] || { echo "no files for the unknown host's page" >&2; return 1; }
  case "$assets" in *"*"*) echo "a wildcard in the unknown host's files" >&2; return 1 ;; esac
  [ -z "$(comm -13 <(printf '%s\n' "$pub") <(printf '%s\n' "$assets"))" ] || { echo "the unknown host's files are not all public" >&2; return 1; }
  # the words alone while the portal does not answer: only for the requests unknown_host marked (a catch-all's error
  # handling would otherwise answer every other site's errors on the same listener)
  assert_contains "$snip" "vars bn_unknown_host 1"
  assert_contains "$(sed -n '/^(unknown_host_down) {/,/^}/p' "$f")" 'respond @bn_unknown_down "unknown host" 404'
  assert_contains "$(sed -n '/^(unknown_host_down) {/,/^}/p' "$f")" "@bn_unknown_down vars bn_unknown_host 1"
  assert_eq "$(grep -c 'handle_errors' "$f" "$STACK_DIR"/caddy/remote-*.caddy | awk -F: '{ s += $2 } END { print s }')" 1
  assert_contains "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/ {/,/^}/p' "$f")" "import unknown_host local"
  assert_contains "$(cat "$STACK_DIR/caddy/remote-tailscale.caddy")" "import unknown_host remote"
  assert_contains "$(cat "$STACK_DIR/caddy/remote-domain.caddy")" "import unknown_host remote"
}

test_caddy_public_paths_have_one_definition_in_a_snippet() {
  # A second portal site block (remote access) must import the same list, never copy it.
  local f="$STACK_DIR/caddy/Caddyfile"
  assert_eq "$(grep -c '@public' "$f" | tr -d ' ')" "$(( $(grep -c 'reverse_proxy @public' "$f") + 1 ))"
  assert_eq "$(grep -c '@public path' "$f" | tr -d ' ')" 1
  assert_eq "$(sed -n '/^(public_paths) {/,/^}/p' "$f" | grep -c '@public path')" 1
  # every site block that serves @public imports the snippet first
  awk '/^(\{\$LOCAL_SCHEME:http\}|http):\/\// || /^\(/ { blk = $0; imp = 0 } /import public_paths/ { imp = 1 }
       /reverse_proxy @public/ && !imp { print "no import public_paths before @public in " blk; bad = 1 }
       END { exit bad }' "$f"
  # every portal site block — the local one and the remote ones (caddy/remote-*.caddy) — goes through
  # (portal_routes), which imports the list; the remote files never define or serve @public themselves
  assert_contains "$(sed -n '/^(portal_routes) {/,/^}/p' "$f")" "import public_paths"
  assert_contains "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$PORTAL_HOST} {/,/^}/p' "$f")" "import portal_routes"
  local r
  for r in "$STACK_DIR"/caddy/remote-tailscale.caddy "$STACK_DIR"/caddy/remote-domain.caddy; do
    assert_eq "$(grep -c '@public' "$r" | tr -d ' ')" 0
    assert_eq "$(grep -c 'import portal_routes' "$r" | tr -d ' ')" 1
  done
  assert_contains "$(sed -n '/^http:\/\/{\$REMOTE_HOST}:8081 {/,/^}/p' "$STACK_DIR/caddy/remote-tailscale.caddy")" "import portal_routes"
  assert_contains "$(sed -n '/@portal host {\$REMOTE_HOST}/,/^	}/p' "$STACK_DIR/caddy/remote-domain.caddy")" "import portal_routes"
}

# _sso_block_ok "BLOCK" UPSTREAM — in a site block: Caddy's session check, then /.bn/sso (the portal), then the app
_sso_block_ok() {
  local a s u
  a="$(printf '%s\n' "$1" | grep -n 'import portal_auth' | cut -d: -f1)"
  s="$(printf '%s\n' "$1" | grep -n 'import app_sso' | cut -d: -f1)"
  u="$(printf '%s\n' "$1" | grep -n "reverse_proxy $2 {" | cut -d: -f1)"
  if [ -z "$a" ] || [ -z "$s" ] || [ -z "$u" ] || [ "$a" -ge "$s" ] || [ "$s" -ge "$u" ]; then
    printf 'app_sso is not between portal_auth and %s in:\n%s\n' "$2" "$1" >&2; return 1
  fi
}

test_caddy_app_sso_only_on_admin_and_files_after_the_session_check() {
  # Automatic sign-in (portal/portal/appsso.py): /.bn/sso is the portal's on the Admin and Files hosts only, after
  # Caddy's session check, in the local site and in both remote sites; one definition, in the Caddyfile.
  local f="$STACK_DIR/caddy/Caddyfile" t="$STACK_DIR/caddy/remote-tailscale.caddy" d="$STACK_DIR/caddy/remote-domain.caddy" r
  assert_eq "$(grep -c '^(app_sso) {' "$f" | tr -d ' ')" 1
  assert_contains "$(sed -n '/^(app_sso) {/,/^}/p' "$f")" "rewrite /auth/app-sso?{query}"
  assert_contains "$(sed -n '/^(app_sso) {/,/^}/p' "$f")" "@bn_sso path /.bn/sso"
  # their page loads are never taken from the browser's cache without Caddy's check (LiteLLM sends no Cache-Control)
  assert_contains "$(sed -n '/^(app_sso) {/,/^}/p' "$f")" 'header @bn_page ?Cache-Control "no-cache"'
  _sso_block_ok "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$ADMIN_HOST} {/,/^}/p' "$f")" litellm:4000
  _sso_block_ok "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$FILES_HOST} {/,/^}/p' "$f")" rustfs:9001
  _sso_block_ok "$(sed -n '/^http:\/\/{\$REMOTE_ADMIN_HOST}:8081 {/,/^}/p' "$t")" litellm:4000
  _sso_block_ok "$(sed -n '/^http:\/\/{\$REMOTE_FILES_HOST}:8081 {/,/^}/p' "$t")" rustfs:9001
  _sso_block_ok "$(sed -n '/@admin host {\$REMOTE_ADMIN_HOST}/,/^	}/p' "$d")" litellm:4000
  _sso_block_ok "$(sed -n '/@files host {\$REMOTE_FILES_HOST}/,/^	}/p' "$d")" rustfs:9001
  for r in "$f" "$t" "$d"; do
    assert_eq "$(grep -c 'import app_sso' "$r" | tr -d ' ')" 2   # admin and files; never chat, the portal or the terminal
  done
  assert_eq "$(grep -c '(app_sso)' "$t" "$d" | awk -F: '{ n += $2 } END { print n }')" 0
  # the markers are the portal's: kept from the apps, like the session cookie
  assert_contains "$(sed -n '/^(drop_session_cookie) {/,/^}/p' "$f")" 'header_up Cookie "bn_sso(_n|_pass)?=[^;]*;?\s*" ""'
  for r in "$t" "$d"; do
    assert_contains "$(sed -n '/^(remote_upstream) {/,/^}/p' "$r")" 'header_up Cookie "__Host-bn_sso(_n|_pass)?=[^;]*;?\s*" ""'
  done
}

test_caddy_keeps_litellms_cookie_from_litellm_and_files_objects_inert() {
  # LiteLLM takes its `token` cookie as a credential on a few routes: it never reaches LiteLLM (its UI sends
  # Authorization), on every admin block, never elsewhere (Open WebUI's own `token` cookie stays).
  local f="$STACK_DIR/caddy/Caddyfile" t="$STACK_DIR/caddy/remote-tailscale.caddy" d="$STACK_DIR/caddy/remote-domain.caddy" r b
  assert_contains "$(sed -n '/^(litellm_upstream) {/,/^}/p' "$f")" 'header_up Cookie "(^|;\s*)token=[^;]*" ""'
  for b in "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$ADMIN_HOST} {/,/^}/p' "$f")" "$(sed -n '/^http:\/\/{\$REMOTE_ADMIN_HOST}:8081 {/,/^}/p' "$t")" \
           "$(sed -n '/@admin host {\$REMOTE_ADMIN_HOST}/,/^	}/p' "$d")"; do
    assert_contains "$(printf '%s\n' "$b" | sed -n '/reverse_proxy litellm:4000 {/,/}/p')" "import litellm_upstream"
  done
  for r in "$f" "$t" "$d"; do assert_eq "$(grep -c 'import litellm_upstream' "$r" | tr -d ' ')" 1; done
  # (the regex takes the cookie named token only: csrftoken, bn_token=… stay)
  local re='(^|;\s*)token=[^;]*'
  assert_eq "$(printf 'a=1; token=x; csrftoken=y\n' | sed -E "s/$(printf '%s' "$re" | sed 's/\\s/[[:space:]]/')//")" "a=1; csrftoken=y"
  # The files host: everything but the console and the hand-off is sandboxed, framed by the portal only, not sniffed.
  local inert; inert="$(sed -n '/^(files_inert) {/,/^}/p' "$f")"
  assert_contains "$inert" "@bn_object not path /rustfs/console /rustfs/console/* /.bn/*"
  assert_contains "$inert" "Content-Security-Policy \"sandbox; default-src 'none'; frame-ancestors {args[0]}\""
  assert_contains "$inert" "X-Content-Type-Options nosniff"
  assert_contains "$inert" "defer"
  assert_contains "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$FILES_HOST} {/,/^}/p' "$f")" 'import files_inert {$PORTAL_ORIGIN}'
  assert_contains "$(sed -n '/^http:\/\/{\$REMOTE_FILES_HOST}:8081 {/,/^}/p' "$t")" 'import files_inert {$REMOTE_ORIGIN}'
  assert_contains "$(sed -n '/@files host {\$REMOTE_FILES_HOST}/,/^	}/p' "$d")" 'import files_inert {$REMOTE_ORIGIN}'
  for r in "$f" "$t" "$d"; do assert_eq "$(grep -c 'import files_inert' "$r" | tr -d ' ')" 1; done
}

test_caddy_chat_policy_one_definition_local_and_remote() {
  # Chat's site (Open WebUI sends no CSP of its own): what an answer can make the browser fetch — one snippet, on the
  # local site and on both remote ones; every copy of its text (./stack test, the e2e, the remote harness) the same.
  local f="$STACK_DIR/caddy/Caddyfile" t="$STACK_DIR/caddy/remote-tailscale.caddy" d="$STACK_DIR/caddy/remote-domain.caddy" snip line want r
  snip="$(sed -n '/^(chat_csp) {/,/^}/p' "$f")"
  assert_eq "$(grep -c '^(chat_csp) {' "$f" | tr -d ' ')" 1
  line="$(printf '%s\n' "$snip" | sed -n 's/^	header_down Content-Security-Policy "\(.*\)"$/\1/p')"
  assert_eq "$line" "$(chat_csp '{args[0]}' '{http.request.host}')"
  assert_contains "$snip" "header_down Referrer-Policy no-referrer"
  for want in "img-src 'self' data: blob:" "media-src 'self' data: blob:" "frame-src 'self' blob:" "object-src 'none'" "form-action 'self'" \
              "base-uri 'self'" "connect-src 'self' ws://{http.request.host}:* wss://{http.request.host}:*" "font-src 'self' data:" \
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:" "style-src 'self' 'unsafe-inline'" "default-src 'self' data: blob:"; do
    assert_contains "$line" "$want"
  done
  assert_contains "$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$CHAT_HOST} {/,/^}/p' "$f")" 'import chat_csp {$PORTAL_ORIGIN}'
  assert_contains "$(sed -n '/^http:\/\/{\$REMOTE_CHAT_HOST}:8081 {/,/^}/p' "$t")" 'import chat_csp {$REMOTE_ORIGIN}'
  assert_contains "$(sed -n '/@chat host {\$REMOTE_CHAT_HOST}/,/^	}/p' "$d")" 'import chat_csp {$REMOTE_ORIGIN}'
  # (once on each Chat site, and once in chat_runtime — Pyodide's static files get the same policy)
  assert_eq "$(grep -c 'import chat_csp' "$f" | tr -d ' ')" 2
  assert_contains "$(sed -n '/^(chat_runtime) {/,/^}/p' "$f")" 'import chat_csp {args[0]}'
  for r in "$t" "$d"; do assert_eq "$(grep -c 'import chat_csp' "$r" | tr -d ' ')" 1; done
  # (after remote_upstream's frame-ancestors-only policy: the later one is what Caddy sends)
  for r in "$(sed -n '/^http:\/\/{\$REMOTE_CHAT_HOST}:8081 {/,/^}/p' "$t")" "$(sed -n '/@chat host {\$REMOTE_CHAT_HOST}/,/^	}/p' "$d")"; do
    assert_eq "$(printf '%s\n' "$r" | grep -oE 'import (remote_upstream|chat_csp)' | tr '\n' ' ')" "import remote_upstream import chat_csp "
  done
  # the copies: the e2e's (checks_http, the remote harness) — filled in the same way
  local py
  py="$(sed -n '/^CHAT_CSP = (/,/)$/p' "$STACK_DIR/tests/e2e/remote/harness.py")"
  assert_eq "$(python3 -c 'import sys; ns = {}; exec(sys.stdin.read(), ns); print(ns["CHAT_CSP"].format(origin="{args[0]}", host="{http.request.host}"))' <<< "$py")" "$line"
  py="$(sed -n '/^CHAT_CSP = (/,/)$/p' "$STACK_DIR/tests/e2e/browser/common.py")"
  assert_eq "$(python3 -c 'import sys; ns = {}; exec(sys.stdin.read(), ns); print(ns["CHAT_CSP"].format(origin="{args[0]}", host="{http.request.host}"))' <<< "$py")" "$line"
}

test_caddy_chat_runtime_is_one_exact_public_route_before_the_guard() {
  # Open WebUI's Python runner's static files (a sandboxed frame: no cookie, Origin: null): GET/HEAD whose request
  # target as it arrived — not decoded, not cleaned — is one file name directly under /pyodide/, sent on as exactly that
  # path, nothing passed on that says who you are, CORS open without credentials, Chat's policy — imported on every Chat
  # site (local and both remote ones) right after the request's own headers, before the guard
  local f="$STACK_DIR/caddy/Caddyfile" t="$STACK_DIR/caddy/remote-tailscale.caddy" d="$STACK_DIR/caddy/remote-domain.caddy" snip site want
  snip="$(sed -n '/^(chat_runtime) {/,/^}/p' "$f")"
  assert_eq "$(grep -c '^(chat_runtime) {' "$f" | tr -d ' ')" 1
  for want in "method GET HEAD" 'vars_regexp chat_runtime {http.request.orig_uri} ^/pyodide/([A-Za-z0-9][A-Za-z0-9._-]*)$' \
              'rewrite @chat_runtime /pyodide/{re.chat_runtime.1}' "request_header @chat_runtime -Cookie" \
              "request_header @chat_runtime -Authorization" "request_header @chat_runtime -X-Portal-User" "request_header @chat_runtime -X-Portal-Proxy" \
              "request_header @chat_runtime -X-Portal-Remote" "reverse_proxy @chat_runtime open-webui:8080 {" "header_down -Set-Cookie" \
              "header_down Access-Control-Allow-Origin *" "header_down -Access-Control-Allow-Credentials" "import chat_csp {args[0]}"; do
    assert_contains "$snip" "$want"
  done
  # (nothing else in it: no other matcher, no other upstream, no session check; no matcher on Caddy's cleaned path)
  assert_eq "$(printf '%s\n' "$snip" | grep -c '@' | tr -d ' ')" 8
  assert_not_contains "$snip" "path_regexp"
  assert_not_contains "$snip" "uri.path"
  assert_not_contains "$snip" "portal_auth"
  assert_not_contains "$snip" "forward_auth"
  # the pattern on the request target as it arrived (path and query): one plain name, nothing else
  local re='^/pyodide/([A-Za-z0-9][A-Za-z0-9._-]*)$' p
  for p in /pyodide/pyodide.js /pyodide/pyodide.asm.wasm /pyodide/python_stdlib.zip /pyodide/pyodide-lock.json /pyodide/numpy-2.2.5-cp314-cp314-pyodide_2026_0_wasm32.whl; do
    grep -qE "$re" <<< "$p" || { echo "should be the runtime: $p" >&2; return 1; }
  done
  for p in /pyodide/ /pyodide/.. /pyodide/../api/v1/chats /pyodide/a/b /pyodide/.env /pyodide/x%2e /pyodide/a/../../api /pyodide /pyodidex/a \
           /api/pyodide/x '/pyodide/a b' /PYODIDE/x /pyodide/%2e%2e/api/config /pyodide/a%2Fb /pyodide//a /api/../pyodide/a '/pyodide/a;b' \
           '/pyodide/a?x=1' /api/v1/x/../../../pyodide/a /pyodide/%61.js /pyodide/./a.js '/pyodide/a\b' '/pyodide/{env.PORTAL_PROXY_SECRET}' \
           '/pyodide/a{?x=1}' '/pyodide/{http.request.uri}'; do
    if grep -qE "$re" <<< "$p"; then echo "should stay behind the guard and the session: $p" >&2; return 1; fi
  done
  # on every Chat site: right after the request's own headers, before the guard and the session check
  site="$(sed -n '/^{\$LOCAL_SCHEME:http}:\/\/{\$CHAT_HOST} {/,/^}/p' "$f")"
  assert_eq "$(printf '%s\n' "$site" | grep -oE 'import (local_request|chat_runtime \{\$PORTAL_ORIGIN\}|not_from_preview|portal_auth)' | tr '\n' '|')" \
    'import local_request|import chat_runtime {$PORTAL_ORIGIN}|import not_from_preview|import portal_auth|'
  site="$(sed -n '/^http:\/\/{\$REMOTE_CHAT_HOST}:8081 {/,/^}/p' "$t")"
  assert_eq "$(printf '%s\n' "$site" | grep -oE 'import (remote_request|chat_runtime \{\$REMOTE_ORIGIN\}|not_from_preview|portal_auth)' | tr '\n' '|')" \
    'import remote_request|import chat_runtime {$REMOTE_ORIGIN}|import not_from_preview|import portal_auth|'
  site="$(sed -n '/@chat host {\$REMOTE_CHAT_HOST}/,/^	}/p' "$d")"
  assert_eq "$(printf '%s\n' "$site" | grep -oE 'import (remote_request|chat_runtime \{\$REMOTE_ORIGIN\}|not_from_preview|portal_auth)' | tr '\n' '|')" \
    'import remote_request|import chat_runtime {$REMOTE_ORIGIN}|import not_from_preview|import portal_auth|'
  # and nowhere else
  assert_eq "$(cat "$f" "$t" "$d" "$STACK_DIR"/caddy/*-on.caddy 2>/dev/null | grep -c 'import chat_runtime' | tr -d ' ')" 3
}

test_chat_csp_check_takes_each_directive_whole() {
  # ./stack test and the e2e: each of Chat's directives with exactly its sources — more may come (one added later does
  # not break it), in any order; one left out, loosened, or given twice with a looser first: a failure
  local w o=http://p.localhost h=chat.p.localhost
  w="$(chat_csp "$o" "$h")"
  chat_csp_check "$w" "$o" "$h" || return 1
  chat_csp_check "$w; report-to x" "$o" "$h" || return 1
  chat_csp_check "manifest-src 'self'; $(printf '%s' "$w" | tr ';' '\n' | sort | tr '\n' ';')" "$o" "$h" || return 1
  chat_csp_check "$(printf '%s' "$w" | tr -s ' ' | sed 's/; /;   /g')" "$o" "$h" || return 1   # (spacing)
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/img-src 'self' data: blob:;/img-src 'self' data: blob: https:;/")" "$o" "$h")" "img-src"
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/img-src 'self' data: blob:; //")" "$o" "$h")" "img-src"
  assert_eq "$(chat_csp_check "img-src *; $w" "$o" "$h")" "img-src"
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/connect-src 'self' /connect-src * /")" "$o" "$h")" "connect-src"
  # (scripts and style sheets from another host: refused too — what a srcdoc artifact would load them from)
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/script-src 'self' /script-src 'self' https:\/\/cdn.example /")" "$o" "$h")" "script-src"
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/; style-src 'self' 'unsafe-inline'/; style-src 'self' 'unsafe-inline' https:/")" "$o" "$h")" "style-src"
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/; default-src [^;]*//")" "$o" "$h")" "default-src"
  # (and nothing added that widens it: a directive that would widen one of them, or another allowing another host)
  local extra
  for extra in "script-src-elem 'self' https://cdn.example" "script-src-attr 'unsafe-inline'" "style-src-elem *" "worker-src 'self'" "child-src blob:" \
               "fenced-frame-src https:" "manifest-src https://x.example" "media-src-x http:"; do
    assert_eq "$(chat_csp_check "$w; $extra" "$o" "$h")" "${extra%% *}"
  done
  chat_csp_check "$w; manifest-src 'self'; sandbox allow-scripts; upgrade-insecure-requests; report-to g" "$o" "$h" || return 1
  # (report-uri: paths of Chat's own origin only — a report carries what was refused)
  chat_csp_check "$w; report-uri /csp-report /x" "$o" "$h" || return 1
  for extra in "report-uri https://collect.example/r" "report-uri //collect.example/r" "report-uri /ok https://x.example/r" "report-uri" \
               "report-uri http://$h/r" "report-uri data:,x" 'report-uri /\evil.example/x' 'report-uri /ok\x' 'report-uri \\evil.example/x' \
               "report-uri /" "report-uri /ok /\\x"; do
    assert_eq "$(chat_csp_check "$w; $extra" "$o" "$h")" "report-uri"
  done
  # (the e2e's copies decide the same)
  local py r
  for py in "$STACK_DIR/tests/e2e/browser/common.py" "$STACK_DIR/tests/e2e/remote/harness.py"; do
    r="$(python3 -c 'import sys, ast
src = open(sys.argv[1]).read(); tree = ast.parse(src)
fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "csp_differs")
ns = {}; exec(compile(ast.Module([fn], []), "x", "exec"), ns)
w = sys.argv[2]
print([ns["csp_differs"](w + "; " + e, w) for e in ("report-uri /csp-report", "report-uri https://collect.example/r", "report-uri //x/r", "report-to g",
  "report-uri /\\evil.example/x", "report-uri /ok\\x", "report-uri /")])' "$py" "$w")"
    assert_eq "$r" "[[], ['report-uri'], ['report-uri'], [], ['report-uri'], ['report-uri'], ['report-uri']]"
  done
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s/; script-src [^;]*//")" "$o" "$h")" "script-src"
  assert_eq "$(chat_csp_check "frame-ancestors *" "$o" "$h")" "frame-ancestors"
  if chat_csp_check "" "$o" "$h" >/dev/null; then echo "an empty policy passed" >&2; return 1; fi
  # (./stack test uses it, and wants no Referer there)
  local t; t="$(sed -n '/^_test_portal()/,/^}/p' "$STACK_DIR/lib/commands.sh")"
  assert_contains "$t" 'chat_csp_check "$csp" "$origin" "$(app_host chat)"'
  assert_contains "$t" "want_ref='|no-referrer'"
}

test_csp_checks_read_a_policy_as_browsers_do() {
  # (CSP3's parse, in ./stack test's check and in the e2e's copies — JON-449: ASCII whitespace alone separates, tabs,
  # form feeds, CR and LF too; a directive with a character beyond ASCII is dropped whole, as browsers drop it; names are
  # read in any case; the first of a name counts)
  local w o=http://p.localhost h=chat.p.localhost nb tab ff cr
  w="$(chat_csp "$o" "$h")"; nb="$(printf '\302\240')"; tab="$(printf '\t')"; ff="$(printf '\f')"; cr="$(printf '\r')"
  chat_csp_check "$(printf '%s' "$w" | sed "s/; /;$tab/g; s/ 'self'/$ff'self'/g")$cr" "$o" "$h" || return 1
  chat_csp_check "$(printf '%s' "$w" | sed 's/img-src/IMG-SRC/')" "$o" "$h" || return 1
  # (one browsers drop for a character beyond ASCII never counts: not as the first img-src, nor as Chat's frame-ancestors,
  # which browsers would then not have at all)
  chat_csp_check "img-src *$nb; $w" "$o" "$h" || return 1
  assert_eq "$(chat_csp_check "$(printf '%s' "$w" | sed "s|frame-ancestors $o|frame-ancestors $o$nb|")" "$o" "$h")" "frame-ancestors"
  # (an ASCII control character separates nothing: a widening source beside it still counts)
  assert_eq "$(chat_csp_check "$w; manifest-src * $(printf '\013')" "$o" "$h")" "manifest-src"
  # (the e2e's copies decide the same)
  local py r
  for py in "$STACK_DIR/tests/e2e/browser/common.py" "$STACK_DIR/tests/e2e/remote/harness.py"; do
    r="$(python3 -I -c 'import sys, ast
src = open(sys.argv[1]).read(); tree = ast.parse(src)
fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "csp_differs")
ns = {}; exec(compile(ast.Module([fn], []), "x", "exec"), ns)
w, o = sys.argv[2], sys.argv[3]; nb = " "
print([ns["csp_differs"](p, w) for p in (w.replace("; ", ";\t").replace(" \x27self\x27", "\f\x27self\x27") + "\r", "img-src *" + nb + "; " + w,
  w.replace("frame-ancestors " + o, "frame-ancestors " + o + nb), w + "; manifest-src * \x0b")])' "$py" "$w" "$o")"
    assert_eq "$r" "[[], [], ['frame-ancestors'], ['manifest-src']]"
  done
  # (and the Code page's: a looser first script-src, or a frame-ancestors browsers drop, is never taken for the one wanted)
  r="$(python3 -I -c 'import sys, ast, re
src = open(sys.argv[1]).read(); tree = ast.parse(src)
fns = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ("csp_directives", "csp_problems")]
ns = {"re": re, "HOST": "p.localhost", "PORT": "80", "ENV": {}, "origin": lambda: "http://p.localhost"}
exec(compile(ast.Module(fns, []), "x", "exec"), ns)
want = [x for x in ns["csp_problems"]("") if not x.startswith("style-src")]
good = "; ".join(want) + "; style-src \x27self\x27 \x27nonce-" + "0" * 36 + "\x27"
print([ns["csp_problems"](p) for p in (good, good.replace("; ", ";\t"), "script-src *; " + good,
  good.replace("frame-ancestors http://p.localhost", "frame-ancestors http://p.localhost "))])' "$STACK_DIR/tests/e2e/browser/checks_code.py")"
  assert_eq "$r" "[[], [], [\"script-src 'self'\"], ['frame-ancestors http://p.localhost']]"
}

test_compose_open_webui_artifacts_policy_is_the_artifact_viewers() {
  # Open WebUI writes IFRAME_CSP into an artifact's document: the Code page's artifact viewer's policy (its HTML
  # runner's, caddy/artifact-on.caddy) without what a policy in a document cannot set (sandbox, frame-ancestors).
  # An html code block opens there only on a click (detectArtifacts off by default).
  local c runner got
  c="$(sed -n '/^  open-webui:/,/^  [a-z-]*:$/p' "$STACK_DIR/compose.yaml")"
  got="$(printf '%s\n' "$c" | sed -n 's/^      IFRAME_CSP: "\(.*\)"$/\1/p')"
  runner="$(sed -n '/reverse_proxy @runner /,/^		}$/p' "$STACK_DIR/caddy/artifact-on.caddy" | sed -n 's/^			header_down Content-Security-Policy "\(.*\)"$/\1/p')"
  assert_contains "$runner" "connect-src 'none'"
  assert_eq "$got" "$(printf '%s\n' "$runner" | sed 's/^sandbox allow-scripts; //; s/; frame-ancestors [^;]*$//')"
  assert_contains "$got" "connect-src 'none'"
  assert_contains "$c" '"detectArtifacts":false'
}

test_compose_litellm_ui_sessions_for_the_automatic_sign_in() {
  local c; c="$(sed -n '/^  litellm:/,/^  [a-z-]*:$/p' "$STACK_DIR/compose.yaml")"
  assert_contains "$c" "PROXY_LOGOUT_URL: /ui/login/?sso=off"   # LiteLLM's own Logout shows its form
  assert_contains "$c" 'LITELLM_EXPIRED_UI_SESSION_KEY_CLEANUP_ENABLED: "true"'
}

test_check_port_allows_80_only_for_the_portal() {
  (check_port PORTAL_PORT 80) || return 1
  if (check_port LITELLM_PORT 80) 2>/dev/null; then return 1; fi
  if (check_port PORTAL_PORT 81) 2>/dev/null; then return 1; fi
}

_stub_ports() { # _stub_ports "BUSY PORTS" ROOTLESS(0/1)
  BUSY=" $1 "; ROOTLESS="$2"
  port_in_use() { case "$BUSY" in *" $1 "*) return 0 ;; esac; return 1; }
  _docker_rootless() { [ "$ROOTLESS" = 1 ]; }
  dc() { return 1; }
}

test_portal_port_prefers_80() {
  : > "$ENV_FILE"; _stub_ports "" 0
  ASSUME_YES=1 resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 80
  assert_eq "$(cat "$TMP/err")" ""
}

test_portal_port_falls_back_to_8800_when_80_is_busy() {
  : > "$ENV_FILE"; _stub_ports "80" 0
  ASSUME_YES=1 resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 8800
  assert_contains "$(cat "$TMP/err")" "port 80 is in use → using 8800 for the web app (PORTAL_PORT): http://"
}

test_portal_port_rootless_docker_skips_80() {
  printf 'PORTAL_HOST=devos-ade.localhost\n' > "$ENV_FILE"; _stub_ports "8800" 1
  ASSUME_YES=1 resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 8801
  assert_contains "$(cat "$TMP/err")" "rootless Docker cannot publish port 80 → using 8801 for the web app"
  assert_contains "$(cat "$TMP/err")" "http://devos-ade.localhost:8801"
}

# Interactive: port 80 busy → setup says why and which port it suggests (one that is free right now), and asks; a typed
# port in use is asked again, never taken (the rehearsal moved the portal to 8800 without a word)
test_portal_port_is_offered_interactively_and_never_one_in_use() {
  printf 'PORTAL_HOST=bn-x.localhost\n' > "$ENV_FILE"; _stub_ports "80 8800 8801 18930" 0
  ASSUME_YES=0; _have_tty() { return 0; }
  printf '18930\n\n' > "$TMP/answers"   # first a port in use, then Enter (the suggestion)
  ask() { local a; echo "$1 [$2]" >> "$TMP/prompts"; a="$(head -n 1 "$TMP/answers")"; sed -i.bak 1d "$TMP/answers"; echo "${a:-$2}"; }
  resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 8802
  assert_eq "$(sed -n 1p "$TMP/prompts")" "  Port to use for PORTAL_PORT [8802]"
  assert_eq "$(grep -c 'Port to use' "$TMP/prompts")" 2
  assert_contains "$(cat "$TMP/err")" "port 80 is in use, so the web app cannot have the address http://bn-x.localhost: it needs another port"
  assert_contains "$(cat "$TMP/err")" "port 18930 is in use right now — choose another"
  assert_contains "$(cat "$TMP/err")" "port 80 is in use → using 8802 for the web app (PORTAL_PORT): http://bn-x.localhost:8802"
  # a free port typed: taken
  printf 'PORTAL_HOST=bn-x.localhost\n' > "$ENV_FILE"; : > "$TMP/prompts"; printf '18931\n' > "$TMP/answers"
  resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 18931
  assert_contains "$(cat "$TMP/err")" "→ using 18931 for the web app (PORTAL_PORT): http://bn-x.localhost:18931"
  # three unusable answers: setup stops (nothing in use is ever written)
  printf 'PORTAL_HOST=bn-x.localhost\n' > "$ENV_FILE"; printf '8800\nabc\n80\n' > "$TMP/answers"
  if (resolve_portal_port) 2> "$TMP/err"; then return 1; fi
  assert_eq "$(get_env PORTAL_PORT)" ""
  assert_contains "$(cat "$TMP/err")" "'abc' is not a port number"
}

# --yes (or no terminal): no question, the suggestion is a port free right now, and the line says which and why
test_portal_port_without_a_terminal_takes_a_free_port_and_says_so() {
  : > "$ENV_FILE"; _stub_ports "80 8800" 0
  ASSUME_YES=0; _have_tty() { return 1; }
  ask() { echo "asked" >> "$TMP/prompts"; echo "${2:-}"; }
  resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 8801
  [ ! -e "$TMP/prompts" ] || { echo "asked without a terminal" >&2; return 1; }
  assert_eq "$(grep -c . "$TMP/err")" 1
  assert_contains "$(cat "$TMP/err")" "port 80 is in use → using 8801 for the web app (PORTAL_PORT)"
}

test_portal_port_keeps_80_when_it_is_ours() {
  printf 'PORTAL_PORT=80\n' > "$ENV_FILE"; _stub_ports "80" 0
  dc() { [ "$1" = port ] && echo "127.0.0.1:80"; }
  ASSUME_YES=1 resolve_portal_port 2>/dev/null
  assert_eq "$(get_env PORTAL_PORT)" 80
}

# A port of its own in .env that something else holds now: asked again (with the new address in the decision line)
test_portal_port_of_its_own_taken_is_asked_again_with_the_address() {
  printf 'PORTAL_HOST=bn-x.localhost\nPORTAL_PORT=18952\n' > "$ENV_FILE"; _stub_ports "18952" 0
  ASSUME_YES=0; _have_tty() { return 0; }
  printf '18952\n18950\n' > "$TMP/answers"
  ask() { local a; a="$(head -n 1 "$TMP/answers")"; sed -i.bak 1d "$TMP/answers"; echo "${a:-$2}"; }
  resolve_portal_port 2> "$TMP/err"
  assert_eq "$(get_env PORTAL_PORT)" 18950
  assert_contains "$(cat "$TMP/err")" "port 18952 is in use right now — choose another"
  assert_contains "$(cat "$TMP/err")" "port 18952 is in use → using 18950 for the web app (PORTAL_PORT): http://bn-x.localhost:18950"
  assert_eq "$(get_env PORTAL_ORIGIN)" "http://bn-x.localhost:18950"
}

test_portal_port_keeps_a_custom_port() {
  printf 'PORTAL_PORT=8900\n' > "$ENV_FILE"; _stub_ports "" 0
  ASSUME_YES=1 resolve_portal_port 2>/dev/null
  assert_eq "$(get_env PORTAL_PORT)" 8900
}

test_unset_env_removes_only_that_key() {
  printf 'A=1\nOPENWEBUI_PORT=8082\nAB=2\nOPENWEBUI_PORT=9\n' > "$ENV_FILE"
  unset_env OPENWEBUI_PORT
  assert_eq "$(cat "$ENV_FILE")" "$(printf 'A=1\nAB=2')"
  unset_env MISSING
  assert_eq "$(ls -l "$ENV_FILE" | cut -c1-10)" "-rw-------"
}

test_status_table_shows_portal_urls() {
  printf 'PORTAL_HOST=bn-dev.localhost\nPORTAL_PORT=8800\nLITELLM_PORT=4000\nSHARED_MCP_PORT=8765\n' > "$ENV_FILE"
  out="$(printf 'caddy\trunning\thealthy\t0\n' | status_table)"
  out="$(printf 'caddy\trunning\thealthy\t0\nportal\trunning\thealthy\t0\n' | status_table)"
  assert_contains "$(printf '%s\n' "$out" | grep '^  portal ')" "http://bn-dev.localhost:8800"
  assert_contains "$(printf '%s\n' "$out" | grep '^  open-webui ')" "http://chat.bn-dev.localhost:8800"
  assert_contains "$(printf '%s\n' "$out" | grep '^  litellm ')" "http://admin.bn-dev.localhost:8800/ui"
  assert_contains "$(printf '%s\n' "$out" | grep '^  rustfs ')" "http://files.bn-dev.localhost:8800"
  assert_not_contains "$out" "127.0.0.1:9001"
  for l in $(printf '%s\n' "$out" | awk '{ print length($0) }'); do [ "$l" -le 100 ] || { echo "line too long: $l" >&2; return 1; }; done
}

test_image_size_knows_caddy() {
  assert_eq "$(image_size_mb caddy:2.11.7-alpine@sha256:abc)" 90
}

# --- ./stack test: the browser path through Caddy (stubbed) ---

# _fake_caddy: answers like a healthy portal; FRAME_CSP overrides what the apps send.
_fake_caddy() {
  portal_curl() {
    local sub="$1" path="$2" hdr='' prev='' a; shift 2
    for a in "$@"; do [ "$prev" = -D ] && hdr="$a"; prev="$a"; done
    local code=200 h=''
    case "$sub:$path:${PORTAL_JAR:-}" in
      ':/login:'*) code=200 ;;
      chat:/:) code=302; h="Location: $(portal_url)/login?next=x" ;;
      chat:/api/v1/auths/signin:) code=401 ;;
      chat:/pyodide/pyodide.js:) h="Access-Control-Allow-Origin: *" ;;
      chat:/pyodide/*:) code=401 ;;
      nope:*) code=404 ;;
      :/login\?next=*) code=303; h="Location: /" ;;
      chat:/*) h="Content-Security-Policy: ${FRAME_CSP:-$(chat_csp "$(portal_url)" "$(app_host chat)")}"$'\r\n'"Referrer-Policy: no-referrer" ;;
      admin:/*|files:/*) h="Content-Security-Policy: ${FRAME_CSP:-frame-ancestors $(portal_url)}" ;;
    esac
    [ -z "$hdr" ] || printf '%s\r\n' "$h" > "$hdr"
    case " $* " in *" -w "*) printf '%s' "$code" ;; esac
  }
  portal_curl_auth() { shift; echo '"o"'; }
  portal_session_start() { PORTAL_JAR="$(mktemp "$STATE_DIR/portal-session.XXXXXX")"; JAR_SEEN="$PORTAL_JAR"; }
}

test_test_portal_passes_and_deletes_the_session_file() {
  printf 'PORTAL_HOST=devos-ade.localhost\nPORTAL_PORT=8800\nCLAUDE_BEDROCK_OPUS_MODEL=o\n' > "$ENV_FILE"; mkdir -p "$STATE_DIR"
  _fake_caddy; fails=0
  out="$(_test_portal; echo "fails=$fails")"
  assert_contains "$out" "fails=0"
  assert_contains "$out" "ok    admin. loads, framable only by the web app"
  _test_portal >/dev/null
  [ ! -e "$JAR_SEEN" ] || { echo "session file left behind" >&2; return 1; }
}

test_test_portal_flags_a_frameable_app() {
  printf 'PORTAL_HOST=devos-ade.localhost\nPORTAL_PORT=80\n' > "$ENV_FILE"; mkdir -p "$STATE_DIR"
  _fake_caddy; fails=0; FRAME_CSP="frame-ancestors *"
  out="$(_test_portal; echo "fails=$fails")"
  assert_contains "$out" "FAIL  admin. loads, framable only by the web app"
  assert_contains "$out" "fails=3"
}

test_exit_trap_is_gone_once_every_hook_is_off() {
  portal_login() { echo 303; }
  _hook_b() { :; }
  on_exit _hook_b; portal_session_start
  portal_session_end
  assert_contains "$(trap -p EXIT)" "_run_exit_hooks"
  off_exit _hook_b
  assert_eq "$(trap -p EXIT)" ""
}

# --- the portal's docs index needs Docker Compose 2.17+ (additional_contexts): an overlay only where it is read ---

test_compose_version_that_reads_additional_contexts() {
  for v in 2.17.0 v2.17.0 2.40.3-desktop.1 2.24.6+ds1-0ubuntu1 3.0.0 10.1; do compose_contexts_ok "$v" || { echo "should read: $v" >&2; return 1; }; done
  for v in 2.16.9 v2.3.3 1.29.2 2 '' x.y.z 2.x; do ! compose_contexts_ok "$v" || { echo "should not read: $v" >&2; return 1; }; done
}

test_compose_version_for_override_and_reset_tags() {
  # setup and update need Docker Compose 2.24.4 (the compose files' !override and !reset); an older one: said, and stopped
  local v
  for v in 2.24.4 v2.24.4 2.24.6+ds1-0ubuntu1 2.40.3-desktop.1 2.25 3.0.0; do compose_version_ge "$v" 2 24 4 || { echo "should do: $v" >&2; return 1; }; done
  for v in 2.24.3 2.23.9 v2.17.0 1.29.2 2 '' x.y.z 2.x 2.24.x; do ! compose_version_ge "$v" 2 24 4 || { echo "should not do: $v" >&2; return 1; }; done
  docker() { case "$*" in "compose version --short") echo 2.20.1 ;; *) return 0 ;; esac; }
  unset DEVOS_ADE_COMPOSE_OVERRIDES _BN_COMPOSE_VERSION
  ! compose_overrides_ok || return 1
  assert_contains "$(compose_too_old)" "Docker Compose 2.20.1 is older than 2.24.4"
  assert_contains "$(sed -n '/^check_prereqs()/,/^}/p' "$STACK_DIR/lib/commands.sh")" 'compose_overrides_ok || die "$(compose_too_old)"'
  assert_contains "$(sed -n '/^cmd_update()/,/^}/p' "$STACK_DIR/lib/commands.sh")" 'compose_overrides_ok || die "$(compose_too_old)"'
}

test_dc_adds_the_docs_overlay_only_where_compose_reads_it() {
  docker() { case "$*" in "compose version --short") echo "$VER"; echo asked >> "$TMP/asked" ;; *) printf '%s\n' "$*" >> "$TMP/args" ;; esac; }
  : > "$ENV_FILE"
  unset DEVOS_ADE_COMPOSE_CONTEXTS _BN_COMPOSE_CTX _BN_COMPOSE_VERSION
  VER=2.40.3-desktop.1; dc ps; dc ps
  assert_contains "$(cat "$TMP/args")" "-f $STACK_DIR/compose.yaml -f $STACK_DIR/compose.portal-docs.yaml"
  assert_eq "$(wc -l < "$TMP/asked" | tr -d ' ')" 1   # asked once per command
  : > "$TMP/args"; unset _BN_COMPOSE_CTX; VER=2.16.2; dc ps
  assert_not_contains "$(cat "$TMP/args")" "compose.portal-docs.yaml"
  assert_eq "$_BN_COMPOSE_VERSION" 2.16.2
  : > "$TMP/args"; unset _BN_COMPOSE_CTX; VER=''; dc ps   # (no answer: an older one)
  assert_not_contains "$(cat "$TMP/args")" "compose.portal-docs.yaml"
  : > "$TMP/args"; : > "$TMP/asked"; DEVOS_ADE_COMPOSE_CONTEXTS=1 dc ps
  assert_contains "$(cat "$TMP/args")" "compose.portal-docs.yaml"
  assert_eq "$(cat "$TMP/asked")" ""   # the override asks nothing
  # ./stack asks before anything else (once), never for help
  assert_contains "$(cat "$STACK_DIR/stack")" 'case "$cmd" in help | -h | --help) ;; *) compose_reads_contexts || true ;; esac'
}

test_an_older_compose_builds_the_portal_without_the_docs_index_and_says_so() {
  ensure_portal_password_hash() { :; }
  dc() { echo "dc $*" >> "$TMP/dc"; }
  DEVOS_ADE_COMPOSE_CONTEXTS=0; _BN_COMPOSE_VERSION=2.12.2
  out="$(_build_and_up_front open-webui portal caddy 2>&1)"
  assert_contains "$out" "Docker Compose 2.12.2 is older than 2.24.4, which $PRODUCT_NAME needs (./stack setup and ./stack update stop for it): the web app is built without its search's docs index"
  assert_contains "$(cat "$TMP/dc")" "dc build -q portal"   # it still builds and starts
  : > "$TMP/dc"; DEVOS_ADE_COMPOSE_CONTEXTS=1
  assert_not_contains "$(_build_and_up_front open-webui portal caddy 2>&1)" "older than 2.24.4"
}

test_compose_renders_the_portals_docs_context_only_with_the_overlay() {
  [ -n "${BN_REAL_DOCKER:-}" ] && compose_contexts_ok "$("$BN_REAL_DOCKER" compose version --short 2>/dev/null)" \
    || { echo "no docker compose 2.17+" >&2; return 77; }
  docker() { case "$*" in *" config --format json") "$BN_REAL_DOCKER" "$@" ;; *) echo "unexpected docker $*" >&2; return 97 ;; esac; }
  printf 'POSTGRES_PASSWORD=p\nRUSTFS_ACCESS_KEY=a\nRUSTFS_SECRET_KEY=s\nLITELLM_MASTER_KEY=m\nLITELLM_SALT_KEY=s\nLITELLM_UI_PASSWORD=u\nWEBUI_SECRET_KEY=w\nOPENWEBUI_ADMIN_EMAIL=a@b.c\nOPENWEBUI_ADMIN_PASSWORD=p\nSHARED_MCP_TOKEN=t\n' > "$ENV_FILE"
  _build() { dc config --format json 2>/dev/null | python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin)["services"]["portal"]["build"], sort_keys=True))'; }
  local b
  b="$(DEVOS_ADE_COMPOSE_CONTEXTS=1 _build)"
  assert_contains "$b" "\"additional_contexts\": {\"repo\": \"$STACK_DIR\"}"
  assert_contains "$b" "\"context\": \"$STACK_DIR/portal\"" && assert_contains "$b" '"target": "runtime"'
  b="$(DEVOS_ADE_COMPOSE_CONTEXTS=0 _build)"
  assert_not_contains "$b" "additional_contexts"
  assert_contains "$b" '"target": "runtime"'
  # compose.yaml itself never names it (an older Compose refuses the whole file for an unknown key)
  assert_not_contains "$(cat "$STACK_DIR/compose.yaml")" "additional_contexts"
}

# Docker Desktop forwarding the portal's port to a Caddy that up replaced (an update from Home, 2026-10): every
# connection reset (000) while Caddy answers in its container → Caddy recreated once, said
_before() {   # _before FUNC A B: in FUNC's body (lib/commands.sh), A is called on a line before B's first call
  local body a b
  body="$(awk -v f="$1" '$0 ~ "^"f"\\(\\) \\{" {on=1} on {print} on && /^}/ {exit}' "$T_ROOT/lib/commands.sh")"
  a="$(printf '%s\n' "$body" | grep -nE "(^| )$2([; ]|\$)" | head -n 1 | cut -d: -f1)"
  b="$(printf '%s\n' "$body" | grep -nE "(^| )$3([; ]|\$)" | head -n 1 | cut -d: -f1)"
  [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] || { echo "$1: $2 (line ${a:-none}) is not called before $3 (line ${b:-none})" >&2; return 1; }
}
_stub_forward() {   # FWD: the curl answers in turn (default 200); IN_OK=0: Caddy does not answer in its container either
  printf '%s\n' ${FWD:-200} > "$TMP/fwd"; _IN_OK="${IN_OK:-1}"; _CADDY_UP="${CADDY_UP:-1}"
  dc() {
    echo "dc $*" >> "$TMP/calls"
    case "$*" in
      "ps -q --status running caddy") [ "$_CADDY_UP" = 0 ] || echo cid ;;
      "exec -T caddy"*) [ "$_IN_OK" = 1 ] ;;
    esac
  }
  curl() { echo "curl $*" >> "$TMP/calls"; local c; c="$(head -n 1 "$TMP/fwd")"; sed -i.bak 1d "$TMP/fwd"; [ -s "$TMP/fwd" ] || echo "$c" > "$TMP/fwd"; printf '%s' "$c"; }
  sleep() { :; }
}

test_ensure_portal_reachable_recreates_caddy_when_its_port_forward_resets() {
  printf 'PORTAL_PORT=80\n' > "$ENV_FILE"; : > "$TMP/calls"
  FWD="000 000 000 200" _stub_forward
  out="$(ensure_portal_reachable 2>&1)"
  assert_contains "$out" "port 80 on this computer does not reach Caddy, although Caddy answers in its container"
  assert_contains "$out" "Caddy recreated: the web app answers again"
  assert_contains "$(cat "$TMP/calls")" "dc up -d --no-deps --force-recreate --wait caddy"
  assert_contains "$(cat "$TMP/calls")" "http://127.0.0.1:80/caddy-health"
  # still unreachable after it: said how to go on
  : > "$TMP/calls"; FWD="000" _stub_forward
  assert_contains "$(ensure_portal_reachable 2>&1)" "still does not reach Caddy: restart Docker (on a Mac: quit Docker Desktop and open it again), then ./stack up"
}

test_ensure_portal_reachable_leaves_caddy_alone_otherwise() {
  printf 'PORTAL_PORT=8800\n' > "$ENV_FILE"
  # the port answers (any HTTP status, a 404 too): nothing recreated
  : > "$TMP/calls"; FWD="200" _stub_forward; ensure_portal_reachable 2>/dev/null
  assert_not_contains "$(cat "$TMP/calls")" "force-recreate"
  assert_contains "$(cat "$TMP/calls")" "http://127.0.0.1:8800/caddy-health"
  : > "$TMP/calls"; FWD="000 404" _stub_forward; ensure_portal_reachable 2>/dev/null
  assert_not_contains "$(cat "$TMP/calls")" "force-recreate"
  # Caddy itself does not answer either: not the port forward — left to the smoke test
  : > "$TMP/calls"; FWD="000" IN_OK=0 _stub_forward; ensure_portal_reachable 2>/dev/null
  assert_not_contains "$(cat "$TMP/calls")" "force-recreate"
  # Caddy not running: no probe at all
  : > "$TMP/calls"; CADDY_UP=0 _stub_forward; ensure_portal_reachable 2>/dev/null
  assert_not_contains "$(cat "$TMP/calls")" "curl"
  # where Caddy was recreated, before the portal is used: ./stack up and restore before their sign-in, setup before its
  # sign-in and before the smoke test (the update path: ./stack update runs setup, which never calls ./stack up)
  _before cmd_up ensure_portal_reachable portal_session_start
  _before cmd_restore ensure_portal_reachable settings_reconcile_with_session
  # (setup's: each in a step of its own — the portal's sign-in, the smoke test — that checks it first)
  _before _setup_portal_signin ensure_portal_reachable portal_session_or_die
  _before _setup_smoke_test ensure_portal_reachable cmd_test
}

test_every_caddy_up_checks_the_port_forward() {
  # Caddy is never recreated by force but by ensure_portal_reachable itself (lib/portal.sh): compose recreates it when
  # its configuration changed (config_sums: its Caddyfile too). Every place that brings it up checks the port forward:
  # caddy_up, the terminal's bring-up (Caddy in its compose call), setup's (ensure_portal_reachable after up_front)
  local direct
  direct="$(grep -nE 'force-recreate.*caddy' "$T_ROOT"/lib/*.sh | grep -vE 'lib/portal\.sh:' || true)"
  assert_eq "$direct" ""
  for f in _code_front _remote_up_front; do
    assert_contains "$(grep -hE "^$f\(\)" -A3 "$T_ROOT"/lib/*.sh)" "caddy_up"
  done
  for f in _terminal_front _terminal_up; do
    assert_contains "$(sed -n "/^$f() {/,/^}/p" "$T_ROOT/lib/terminal.sh")" "ensure_portal_reachable"
  done
  assert_contains "$(sed -n '/^setup_keys_and_ui() {/,/^}/p' "$T_ROOT/lib/commands.sh" | grep -A8 'up_front open-webui portal caddy shared-mcp')" "_setup_portal_signin"
  # (an update that starts everything at once checks the forward right after that start)
  assert_contains "$(sed -n '/^_setup_start_all() {/,/^}/p' "$T_ROOT/lib/commands.sh")" "ensure_portal_reachable"
  assert_eq "$(sed -n '/^_setup_portal_signin() {/,/^}/p' "$T_ROOT/lib/commands.sh" | sed -n 2p | awk '{ print $1 }')" "ensure_portal_reachable"
  # a Settings change that restarts Caddy, and ./stack restart caddy, check it before the portal is used
  assert_contains "$(sed -n '/^_cfg_post() {/,/^}/p' "$T_ROOT/lib/settings.sh")" '*" caddy "*) ensure_portal_reachable'
  assert_contains "$(sed -n '/^cmd_restart() {/,/^}/p' "$T_ROOT/lib/settings.sh")" '[ "$s" != caddy ] || ensure_portal_reachable'
  # caddy_up: the up (compose decides; never forced), then the check; a failed up is the caller's to report (no check)
  : > "$TMP/calls"; FWD="200" _stub_forward
  caddy_up 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" "dc up -d --wait caddy"
  assert_not_contains "$(cat "$TMP/calls")" "force-recreate"
  assert_contains "$(cat "$TMP/calls")" "/caddy-health"
  # the port still dead after it: non-zero, so the run_phase around it shows the advice
  : > "$TMP/calls"; FWD="000" _stub_forward
  if caddy_up 2>/dev/null; then echo "caddy_up hid a port that still does not answer" >&2; return 1; fi
  dc() { echo "dc $*" >> "$TMP/calls"; return 1; }; : > "$TMP/calls"
  if caddy_up 2>/dev/null; then echo "a failed up reported success" >&2; return 1; fi
  assert_not_contains "$(cat "$TMP/calls")" "curl"
}

# --- ensure_openwebui_api_key: only a refused key is replaced (JON-972) ---

# _stub_owui_key CODES... — the saved key's check answers each code in turn (the last one repeats); a sign-in and a new
# key are recorded in $TMP/calls and answered like Open WebUI; sleep never waits
_stub_owui_key() {
  : > "$TMP/calls"; echo "$*" > "$TMP/codes"; echo 0 > "$TMP/n"
  sleep() { echo "sleep $*" >> "$TMP/calls"; }
  portal_curl() { echo "signin" >> "$TMP/calls"; _o_file "$@"; printf '{"token":"t1"}' > "$OFILE"; }
  portal_curl_auth() {
    local tok="$1" path="$3" n codes c
    case "$path" in
      /api/v1/knowledge/) n=$(( $(cat "$TMP/n") + 1 )); echo "$n" > "$TMP/n"; echo "check $tok" >> "$TMP/calls"
        codes="$(cat "$TMP/codes")"; c="$(echo "$codes" | cut -d' ' -f"$n")"; [ -n "$c" ] || c="${codes##* }"
        printf '%s' "$c" ;;
      /api/v1/auths/api_key) echo "newkey" >> "$TMP/calls"; _o_file "$@"; printf '{"api_key":"sk-new"}' > "$OFILE" ;;
    esac
  }
}
_o_file() { OFILE=; while [ $# -gt 0 ]; do [ "$1" != -o ] || OFILE="$2"; shift; done; }
_owui_calls() { grep -c "^$1" "$TMP/calls" || true; }

test_owui_key_200_is_kept_without_signing_in() {
  printf 'OPENWEBUI_API_KEY=sk-old\n' > "$ENV_FILE"; _stub_owui_key 200
  ensure_openwebui_api_key >/dev/null 2>&1
  assert_eq "$(get_env OPENWEBUI_API_KEY)" sk-old
  assert_eq "$(_owui_calls signin)" 0
  assert_eq "$(_owui_calls check)" 1
}

test_owui_key_401_and_403_make_a_new_key() {
  local c
  for c in 401 403; do
    printf 'OPENWEBUI_API_KEY=sk-old\n' > "$ENV_FILE"; _stub_owui_key "$c"
    ensure_openwebui_api_key >/dev/null 2>&1
    assert_eq "$(get_env OPENWEBUI_API_KEY)" sk-new
    assert_eq "$(_owui_calls signin)" 1
    assert_eq "$(_owui_calls check)" 1   # a refusal is a definite answer: no retry
  done
}

test_owui_key_another_answer_keeps_the_key_at_once_and_warns() {
  local c out
  for c in 404 302 400; do   # (asking again would give the same answer)
    printf 'OPENWEBUI_API_KEY=sk-old\n' > "$ENV_FILE"; _stub_owui_key "$c"
    out="$(ensure_openwebui_api_key 2>&1)" || { echo "returned non-zero for $c" >&2; return 1; }
    assert_eq "$(get_env OPENWEBUI_API_KEY)" sk-old
    assert_eq "$(_owui_calls signin)" 0
    assert_eq "$(_owui_calls check)" 1
    assert_eq "$(_owui_calls sleep)" 0
    assert_contains "$out" "HTTP $c"
  done
  printf 'OPENWEBUI_API_KEY=sk-old\n' > "$ENV_FILE"; _stub_owui_key 204   # (any 2xx: valid)
  out="$(ensure_openwebui_api_key 2>&1)"
  assert_contains "$out" "kept existing Open WebUI API key"
  assert_eq "$(_owui_calls check)" 1
}

test_owui_key_no_answer_keeps_the_key_after_three_tries_and_warns() {
  local c out
  for c in 000 503 429; do
    printf 'OPENWEBUI_API_KEY=sk-old\n' > "$ENV_FILE"; _stub_owui_key "$c"
    out="$(ensure_openwebui_api_key 2>&1)" || { echo "returned non-zero for $c" >&2; return 1; }
    assert_eq "$(get_env OPENWEBUI_API_KEY)" sk-old
    assert_eq "$(_owui_calls signin)" 0
    assert_eq "$(_owui_calls check)" 3
    assert_eq "$(_owui_calls sleep)" 2
    assert_contains "$out" "HTTP $c"
    assert_contains "$out" "kept"
  done
  assert_eq "$(cat "$ENV_FILE")" "OPENWEBUI_API_KEY=sk-old"
}

test_owui_key_slow_answer_then_200_keeps_the_key_quietly() {
  local out
  printf 'OPENWEBUI_API_KEY=sk-old\n' > "$ENV_FILE"; _stub_owui_key 503 200
  out="$(ensure_openwebui_api_key 2>&1)"
  assert_eq "$(get_env OPENWEBUI_API_KEY)" sk-old
  assert_eq "$(_owui_calls signin)" 0
  assert_eq "$(_owui_calls check)" 2
  assert_contains "$out" "kept existing Open WebUI API key"
  assert_not_contains "$out" "not checked"
}

test_owui_key_empty_makes_a_new_key() {
  printf 'OPENWEBUI_API_KEY=\n' > "$ENV_FILE"; _stub_owui_key 200
  ensure_openwebui_api_key >/dev/null 2>&1
  assert_eq "$(get_env OPENWEBUI_API_KEY)" sk-new
  assert_eq "$(_owui_calls check)" 0
}
