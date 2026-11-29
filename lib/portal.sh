# shellcheck shell=bash
# Portal helpers: host names, the portal port, URLs, and curl through Caddy with a portal session.
# Browser UIs are only reachable through Caddy on 127.0.0.1:PORTAL_PORT:
#   http://PORTAL_HOST (Home)  chat.PORTAL_HOST (Open WebUI)  admin.PORTAL_HOST (LiteLLM)  files.PORTAL_HOST (RustFS)

DEFAULT_PORTAL_HOST=devos-ade.localhost
PORTAL_FALLBACK_PORT=8800

# default_portal_host PROJECT -> devos-ade.localhost for the default project, else <project>.localhost, so a
# second copy (COMPOSE_PROJECT_NAME=bn-dev → bn-dev.localhost) never shares host names or cookies with the first.
# A project named <x>-preview gets <x>-preview-portal.localhost: <x>-preview.localhost is the Code page previews' site
# of an install at <x>.localhost (lib/code.sh), and a portal there would get those previews' requests with its cookies.
default_portal_host() {
  local p="$1"
  if [ "$p" = "$DEFAULT_PROJECT" ]; then echo "$DEFAULT_PORTAL_HOST"; return 0; fi
  p="$(printf '%s' "$p" | tr '_' '-' | sed 's/-*$//')"   # "_" is not allowed in host names
  case "$p" in *-preview) p="$p-portal" ;; esac
  printf '%s.localhost\n' "${p:-devos-ade-2}"
}

# preview_site HOST -> 0 when HOST is on a site of the Code page's previews (its last two labels: <x>-preview.localhost)
preview_site() {
  local site
  site="$(printf '%s\n' "$1" | awk -F. 'NF >= 2 { print $(NF-1) "." $NF }')"
  case "$site" in *-preview.localhost) return 0 ;; esac
  return 1
}

# valid_hostname NAME -> 0 for lowercase dot-separated labels of letters, digits and inner dashes
valid_hostname() {
  case "$1" in '' | .* | *. | *..* | *[!a-z0-9.-]* | -* | *-.* | *.-* | *-) return 1 ;; esac
  [ "${#1}" -le 200 ]
}

portal_host() { local h; h="$(get_env PORTAL_HOST)"; [ -n "$h" ] || h="$(default_portal_host "$(project_name)")"; printf '%s\n' "$h"; }
portal_port() { local p; p="$(get_env PORTAL_PORT)"; printf '%s\n' "${p:-80}"; }

# ensure_portal_reachable — Docker Desktop can keep forwarding the portal's port to a Caddy container that was just
# replaced: the port on this computer then accepts every connection and resets it (curl: 000) while Caddy answers in
# its new container. An update from Home ended that way (every portal check of the smoke test 000, and no portal left
# to roll back from); recreating Caddy once mends the forward. Called wherever Caddy was recreated before the portal is
# used: setup (before its portal sign-in and before the smoke test), ./stack up, restore, caddy_up. Said when it acts; never
# fatal (the smoke test says what is left). Only while Caddy runs: with no Caddy, the caller's own checks say why.
_portal_port_answers() {   # -> 0 unless every try is a connection failure (000); any HTTP status counts as reaching it
  local i code
  for i in 1 2 3; do
    code="$(curl -q --noproxy '*' -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$(portal_port)/caddy-health" 2>/dev/null || true)"
    [ "$code" = 000 ] || return 0
    [ "$i" = 3 ] || sleep 2
  done
  return 1
}
# caddy_up — Caddy with its configuration as it is now (it reads it, and the app hosts, only at start): up_services
# recreates it only when that changed — its environment, the overlays' networks, or its Caddyfile and the files it
# imports (config_sums) — and leaves an unchanged one running. Then ensure_portal_reachable: every place that brings
# Caddy up goes through here, so a stale port forward is caught wherever a new Caddy replaced the old one
# (non-zero when the port still does not answer after that, so a run_phase around it shows the advice instead of "ready")
caddy_up() {
  up_services caddy || return
  ensure_portal_reachable
  [ "${PORTAL_FORWARD_BROKEN:-0}" = 0 ]
}
ensure_portal_reachable() {
  PORTAL_FORWARD_BROKEN=0
  [ -n "$(dc ps -q --status running caddy 2>/dev/null)" ] || return 0
  _portal_port_answers && return 0   # (Caddy's catch-all site answers /caddy-health for any host name)
  dc exec -T caddy wget -q -O /dev/null "http://127.0.0.1:$(https_on && echo 8089 || echo 8080)/caddy-health" >/dev/null 2>&1 || return 0
  warn "port $(portal_port) on this computer does not reach Caddy, although Caddy answers in its container (Docker's port forward): recreating Caddy"
  dc up -d --no-deps --force-recreate --wait caddy >/dev/null 2>&1 || true
  if _portal_port_answers; then
    log "Caddy recreated: the web app answers again"
  else
    PORTAL_FORWARD_BROKEN=1
    warn "port $(portal_port) still does not reach Caddy: restart Docker (on a Mac: quit Docker Desktop and open it again), then ./stack up"
  fi
  return 0
}

# app_host [SUB] -> PORTAL_HOST, or an app's host name: CHAT_HOST / ADMIN_HOST / FILES_HOST / GIT_HOST / TERMINAL_HOST / CODE_HOST from .env, else
# SUB.PORTAL_HOST (the default; any other SUB is always SUB.PORTAL_HOST)
app_host() {
  local h k=''
  h="$(portal_host)"
  case "${1:-}" in '') printf '%s\n' "$h"; return 0 ;; chat) k=CHAT_HOST ;; admin) k=ADMIN_HOST ;; files) k=FILES_HOST ;; git) k=GIT_HOST ;; terminal) k=TERMINAL_HOST ;; code) k=CODE_HOST ;; esac
  [ -z "$k" ] || k="$(get_env "$k")"
  printf '%s\n' "${k:-$1.$h}"
}

# chat_csp FRAME_ORIGIN CHAT_HOST -> the Content-Security-Policy Caddy sends on Chat's site, framed by FRAME_ORIGIN
# (caddy/Caddyfile chat_csp, with {args[0]} and {http.request.host} filled in: tests/test_portal.sh keeps the two the same)
chat_csp() {
  printf "frame-ancestors %s; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-src 'self' blob:; object-src 'none'; form-action 'self'; base-uri 'self'; connect-src 'self' ws://%s:* wss://%s:*; font-src 'self' data:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; default-src 'self' data: blob:\n" "$1" "$2" "$2"
}

# chat_csp_check SERVED FRAME_ORIGIN CHAT_HOST -> 0, printing nothing, when the policy SERVED has each of chat_csp's
# directives with exactly its sources, and nothing else that widens it: no directive that would widen one of them
# (script-src-elem / -attr, style-src-elem / -attr, worker-src, child-src, fenced-frame-src, prefetch-src), and any other
# directive with only keywords ('none', 'self' …), data: or blob: — never *, http:, https: or a host (one that only
# narrows, added later, does not break the check); else the first directive missing, different or widening, and 1.
# Read as browsers read it (CSP3's parse): a directive with any byte beyond ASCII is dropped whole, names and sources are
# split on ASCII whitespace alone (space, tab, form feed, CR, LF), names are lowercased, and the first of a directive
# given twice counts. report-uri: only paths of the page's own origin
# (/ and then neither / nor \ — never //…, /\…, any \, another host or a scheme: a report carries what was refused); report-to: a group's name, as before
# (where its reports go is the Reporting-Endpoints header's, which the stack never sends).
CHAT_CSP_WIDENING="script-src-elem script-src-attr style-src-elem style-src-attr worker-src child-src fenced-frame-src prefetch-src"
CHAT_CSP_NO_SOURCES="sandbox report-to upgrade-insecure-requests block-all-mixed-content require-trusted-types-for trusted-types"
chat_csp_check() {
  local served want d name got wanted='' t toks
  served="$(printf '%s' "$1" | LC_ALL=C tr '\t\n\f\r' '    ' | tr ';' '\n' | LC_ALL=C awk '/[\200-\377]/ { next } NF { $1 = tolower($1); print }')"
  want="$(chat_csp "$2" "$3" | tr ';' '\n' | sed 's/^ //; s/ $//')"
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    name="${d%% *}"; wanted="$wanted $name"
    got="$(printf '%s\n' "$served" | awk -v n="$name" '!f && tolower($1) == tolower(n) { print; f = 1 }')"
    [ "$got" = "$d" ] || { printf '%s\n' "$name"; return 1; }
  done <<WANT
$want
WANT
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    name="$(printf '%s' "${d%% *}" | tr '[:upper:]' '[:lower:]')"
    case " $wanted " in *" $name "*) continue ;; esac
    case " $CHAT_CSP_WIDENING " in *" $name "*) printf '%s\n' "$name"; return 1 ;; esac
    case " $CHAT_CSP_NO_SOURCES " in *" $name "*) continue ;; esac
    if [ "$name" = report-uri ]; then
      read -r -a toks <<< "${d#"${d%% *}"}"
      [ "${#toks[@]}" -gt 0 ] || { printf '%s\n' "$name"; return 1; }
      # (a path: / and then neither / nor \, and no \ anywhere — browsers read /\host/ as //host/, another origin)
      for t in "${toks[@]}"; do case "$t" in *\\*) printf '%s\n' "$name"; return 1 ;; /[!/]*) ;; *) printf '%s\n' "$name"; return 1 ;; esac; done
      continue
    fi
    # (its sources as words, never as patterns: a * stays a *)
    read -r -a toks <<< "${d#"${d%% *}"}"
    for t in ${toks[@]+"${toks[@]}"}; do
      case "$t" in "'"*"'" | data: | blob:) ;; *) printf '%s\n' "$name"; return 1 ;; esac
    done
  done <<SERVED
$served
SERVED
}

# https_on -> 0 while the portal is served over HTTPS (PORTAL_HTTPS=true; lib/tls.sh; empty and false: plain HTTP)
https_on() { flag_on "$(get_env PORTAL_HTTPS)"; }
# portal_scheme -> https while the portal is served over HTTPS, else http
portal_scheme() { if https_on; then echo https; else echo http; fi; }

# portal_url [SUB] -> <scheme>://<app_host SUB>[:PORTAL_PORT] — ":80" is left out of an http address, never from an https one
portal_url() { _portal_url_at "$(portal_port)" "${1:-}"; }

# portal_port_suffix -> the ":PORT" every browser-facing origin carries, or "" for plain HTTP on port 80 — where the
# browser (and _portal_url_at) leave it off. Caddy builds the preview/artifact wildcard origins (which are not a single
# host, so portal_url cannot) by appending this, so they match the Origin the browser sends. Same rule as _portal_url_at:
# a stray ":80" is a different origin, and a cross-origin / CSP frame-ancestors check then fails (JON-1127).
portal_port_suffix() { local p; p="$(portal_port)"; if [ "$p" = 80 ] && ! https_on; then echo ""; else echo ":$p"; fi; }

# portal_app_name [NAME] -> the installed web app's name: "DevOS ADE" (PRODUCT_NAME) for the default address, else
# "DevOS ADE (<project>[, port N])" (no ":" or "/": the name becomes a file name). Same rule as app_name in portal/portal/webapp.py (the manifest).
# NAME instead of PRODUCT_NAME: the same rule for another name (PRODUCT_LEGACY_NAME, lib/open.sh).
portal_app_name() {
  local h p label="" base="${1:-$PRODUCT_NAME}"
  h="$(portal_host)"; p="$(portal_port)"
  [ "$h" = "$DEFAULT_PORTAL_HOST" ] || label="${h%.localhost}"
  if [ "$p" != 80 ]; then if [ -n "$label" ]; then label="$label, port $p"; else label="port $p"; fi; fi
  if [ -n "$label" ]; then printf '%s (%s)\n' "$base" "$label"; else printf '%s\n' "$base"; fi
}

# save_portal_origin — the browser-facing origins in .env, rewritten whenever the host or port is decided (and at every
# up): PORTAL_ORIGIN (= portal_url), CHAT_ORIGIN (Open WebUI's CORS_ALLOW_ORIGIN), GIT_ORIGIN, CODE_ORIGIN (Caddy's
# frame-ancestors for the terminal panel, previews and the artifact viewer), and PORT_SUFFIX (the ":PORT", empty on
# port 80, for the preview/artifact wildcard origins Caddy builds inline). All one rule, so none carries a stray ":80"
# that the browser does not (JON-1127).
save_portal_origin() {
  set_env PORTAL_ORIGIN "$(portal_url)"; set_env CHAT_ORIGIN "$(portal_url chat)"
  set_env GIT_ORIGIN "$(portal_url git)"; set_env CODE_ORIGIN "$(portal_url code)"
  set_env PORT_SUFFIX "$(portal_port_suffix)"
}

# setup_portal_host — PORTAL_HOST in .env: kept if set (validated), else derived from the project name.
setup_portal_host() {
  local h; h="$(get_env PORTAL_HOST)"
  if [ -z "$h" ]; then h="$(default_portal_host "$(project_name)")"; set_env PORTAL_HOST "$h"; fi
  check_portal_host "$h"
  check_app_hosts
}

# check_app_hosts — CHAT_HOST / ADMIN_HOST / FILES_HOST / TERMINAL_HOST / CODE_HOST, when set, follow PORTAL_HOST's rules
# (never on a *-preview.localhost site), and all the names must differ: Open WebUI and LiteLLM both keep a host-only
# cookie named "token".
check_app_hosts() {
  local k v seen; seen=" $(portal_host) "
  for k in CHAT_HOST ADMIN_HOST FILES_HOST GIT_HOST TERMINAL_HOST CODE_HOST; do
    v="$(get_env "$k")"
    if [ -n "$v" ]; then
      valid_hostname "$v" || die "$k=$v in .env is not a valid host name"
      ! preview_site "$v" || die "$k=$v is on a *-preview.localhost site: those names are the Code page previews' (sandbox content would share a site with it) — pick another name"
      case "$v" in *.localhost) ;; *) [ "${DEVOS_ADE_ALLOW_PUBLIC_HOST:-$(get_env DEVOS_ADE_ALLOW_PUBLIC_HOST)}" = 1 ] ||
        die "$k=$v does not end in .localhost (same rule as PORTAL_HOST; DEVOS_ADE_ALLOW_PUBLIC_HOST=1 allows it)" ;; esac
    fi
    v="$(app_host "$(printf '%s' "${k%_HOST}" | tr '[:upper:]' '[:lower:]')")"
    case "$seen" in *" $v "*) die "$k=$v is the same host name as another app or the web app — each needs its own (their cookies would collide)" ;; esac
    seen="$seen$v "
  done
}

# check_portal_host HOST — dies unless HOST is a valid name under .localhost, or DEVOS_ADE_ALLOW_PUBLIC_HOST=1
# (environment or .env) allows another name. The portal is plain HTTP on 127.0.0.1: its session cookie is not
# Secure and goes to HOST and all its subdomains, which is only safe for a name nobody else can serve.
check_portal_host() {
  local h="$1"
  valid_hostname "$h" || die "PORTAL_HOST=$h in .env is not a valid host name (lowercase letters, digits, dots and dashes, e.g. devos-ade.localhost)"
  # <x>-preview.localhost is where the Code page shows sandbox content (lib/code.sh code_preview_domain): a portal on
  # such a site — this install's or another's — would share a site with those previews, and get their requests with
  # its session cookie
  ! preview_site "$h" || die "PORTAL_HOST=$h is on a *-preview.localhost site: names ending in -preview.localhost are where the Code page shows previews of sandbox content, and a web app there would share a site (and its cookies) with them. Use another name (e.g. ${h%-preview.localhost}-portal.localhost)"
  case "$h" in *.localhost) return 0 ;; esac
  [ "${DEVOS_ADE_ALLOW_PUBLIC_HOST:-$(get_env DEVOS_ADE_ALLOW_PUBLIC_HOST)}" = 1 ] ||
    die "PORTAL_HOST=$h does not end in .localhost. The web app is plain HTTP, so its session cookie has no Secure flag and is sent to $h and every *.$h — a name anything else can answer for could collect it. Use a name ending in .localhost (e.g. devos-ade.localhost), or set DEVOS_ADE_ALLOW_PUBLIC_HOST=1 in .env if $h is yours and resolves only to this machine."
  warn "PORTAL_HOST=$h does not end in .localhost (allowed by DEVOS_ADE_ALLOW_PUBLIC_HOST=1) — make sure $h and chat./admin./files.$h resolve to 127.0.0.1 (e.g. in /etc/hosts); the session cookie is not Secure (plain HTTP)"
}

# _port80_usable -> 0 if the portal can publish 127.0.0.1:80: not rootless Docker (it cannot bind ports
# below 1024), and port 80 is free or already ours.
_port80_usable() {
  ! _docker_rootless || return 1
  ! port_taken_by_other PORTAL_PORT 80 || return 1
  port_in_use 80 || return 0
  dc port caddy 8080 2>/dev/null | grep ':80$' >/dev/null
}

# resolve_portal_port — PORTAL_PORT: 80 when usable (URLs need no port), else 8800 or the next port that is free at
# that moment. An interactive setup says why and asks (Enter accepts the suggestion; a port in use is asked again);
# --yes takes the suggestion. Either way one line names the port, the reason and the new address. A port other than
# 80 in .env is kept while it is free or ours (resolve_port).
resolve_portal_port() {
  local cur why port
  cur="$(get_env PORTAL_PORT)"
  if [ -n "$cur" ] && [ "$cur" != 80 ]; then resolve_port PORTAL_PORT "$cur" caddy 8080; save_portal_origin; return 0; fi
  if _port80_usable; then set_env PORTAL_PORT 80; save_portal_origin; return 0; fi
  if _docker_rootless; then why="rootless Docker cannot publish port 80"
  elif port_taken_by_other PORTAL_PORT 80; then why="port 80 is already assigned to another service in .env"
  else why="port 80 is in use"; fi
  port="$(free_port_near PORTAL_PORT "$PORTAL_FALLBACK_PORT")" || die "$why, and no port from $PORTAL_FALLBACK_PORT to $((PORTAL_FALLBACK_PORT + 99)) is free — set PORTAL_PORT in .env"
  if [ "${ASSUME_YES:-0}" != 1 ] && _have_tty; then
    warn "$why, so the web app cannot have the address $(_portal_url_at 80): it needs another port (its address then ends in :PORT)"
    port="$(ask_port PORTAL_PORT "$port")" || exit 1   # (its die ended only the $(...))
  fi
  set_env PORTAL_PORT "$port"
  save_portal_origin
  warn "$why → using $port for the web app (PORTAL_PORT): $(portal_url)"
}

# _portal_url_at PORT [SUB] -> the portal's (or an app's) address on PORT
_portal_url_at() {
  local h; h="$(app_host "${2:-}")"
  if [ "$1" = 80 ] && ! https_on; then printf 'http://%s\n' "$h"; else printf '%s://%s:%s\n' "$(portal_scheme)" "$h" "$1"; fi
}

# migrate_direct_ports — v0.1.x published Open WebUI and the RustFS console on their own ports; both are now
# reached only through the portal, so those keys are dropped from .env (they would only confuse port checks).
migrate_direct_ports() {
  local k removed=''
  for k in OPENWEBUI_PORT RUSTFS_CONSOLE_PORT; do
    grep -q "^$k=" "$ENV_FILE" 2>/dev/null || continue
    unset_env "$k"; removed="$removed $k"
  done
  [ -z "$removed" ] || log "Open WebUI and the RustFS console are now reached through the web app — removed${removed} from .env"
}

# --- curl through Caddy with a portal session ---

# portal_curl SUB PATH CURL_ARGS... — curl to http://[SUB.]PORTAL_HOST[:port]PATH via 127.0.0.1 (--resolve,
# so no DNS is needed) with the session cookie in $PORTAL_JAR when set.
portal_curl() {
  local sub="$1" path="$2" h p jar=(); shift 2
  h="$(app_host "$sub")"; p="$(portal_port)"
  [ -z "${PORTAL_JAR:-}" ] || jar=(-b "$PORTAL_JAR")
  ! https_on || jar+=(--cacert "$(tls_dir)/ca.pem")   # (the install's own CA: lib/tls.sh)
  curl --resolve "$h:$p:127.0.0.1" ${jar[@]+"${jar[@]}"} "$@" "$(portal_url "$sub")$path"
}

# portal_curl_auth TOKEN SUB PATH CURL_ARGS... — portal_curl plus "Authorization: Bearer TOKEN" (never on argv)
portal_curl_auth() {
  local token="$1" sub="$2" path="$3" h p jar=(); shift 3
  h="$(app_host "$sub")"; p="$(portal_port)"
  [ -z "${PORTAL_JAR:-}" ] || jar=(-b "$PORTAL_JAR")
  ! https_on || jar+=(--cacert "$(tls_dir)/ca.pem")
  curl_auth "$token" --resolve "$h:$p:127.0.0.1" ${jar[@]+"${jar[@]}"} "$@" "$(portal_url "$sub")$path"
}

# portal_login JAR -> HTTP status of POST /login (303 = logged in; the session cookie is written to JAR).
# The password reaches curl on stdin, never on argv.
portal_login() {
  printf '%s' "$(get_env PORTAL_PASSWORD)" |
    PORTAL_JAR='' portal_curl '' /login -sS -m 15 -o /dev/null -w '%{http_code}' -c "$1" \
      -H "Origin: $(portal_url)" --data-urlencode 'password@-' 2>/dev/null || true
}

# portal_session_start — logs in and sets PORTAL_JAR (a mode-600 file in .state/); returns 1 if login failed
# (PORTAL_LOGIN_CODE has the HTTP status). portal_session_end deletes the jar; an EXIT hook does it too when the
# run ends early (die, Ctrl-C). Jars older than an hour are leftovers of runs killed hard (kill -9) and go first;
# younger ones may belong to another ./stack command running right now.
portal_session_start() {
  mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
  portal_session_end
  find "$STATE_DIR" -maxdepth 1 -name 'portal-session.*' -type f -mmin +60 -exec rm -f {} + 2>/dev/null || true
  on_exit portal_session_end
  PORTAL_JAR="$(mktemp "$STATE_DIR/portal-session.XXXXXX")" || die "cannot create a temp file in $STATE_DIR"
  PORTAL_JAR_LEVEL="$BASH_SUBSHELL"
  chmod 600 "$PORTAL_JAR"
  PORTAL_LOGIN_CODE="$(portal_login "$PORTAL_JAR")"
  [ "$PORTAL_LOGIN_CODE" = 303 ]
}
portal_session_end() {
  # (a subshell forgets its parent's session; only the level that started it deletes the file)
  _shell_level
  [ -z "${PORTAL_JAR:-}" ] || { [ -n "${PORTAL_JAR_LEVEL:-}" ] && [ "$PORTAL_JAR_LEVEL" != "$_LEVEL" ]; } || rm -f "$PORTAL_JAR"
  PORTAL_JAR=''
  off_exit portal_session_end
}
