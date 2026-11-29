#!/usr/bin/env bash
# `caddy validate` of the main Caddyfile in every mode combination, with the pinned Caddy image and the values compose
# would pass (no stack, no network, nothing kept: each run is a `docker run --rm` with caddy/ mounted read-only). Opt-in,
# like tests/e2e (tests/run.sh never starts a container):
#
#   tests/caddy-validate.sh                       local + Tailscale combinations (stock caddy image)
#   CADDY_DNS_IMAGE=<image> tests/caddy-validate.sh   also own-domain mode, whose `dns cloudflare` needs the plugin build
#                                                  (caddy/Dockerfile: docker build -t <image> caddy)
#
# Combinations: remote off / tailscale / domain (× REMOTE_PREVIEW_SITE off / own) × the terminal off/on × the Code
# page (and its previews) off/on (the Code page only with the terminal) × the remote preview host set or not × the
# built-in git server's site off/on; then terminal-gateway.caddy without and with the git server's TLS listener; then
# ollama-gate.caddy, validated and run: in front of a stub Ollama (on a network of this script's own, removed after), a
# request for 127.0.0.1 or localhost goes through and one for another name (DNS rebinding) is 403. Exit 0 when every one
# passes.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
DNS_IMAGE="${CADDY_DNS_IMAGE:-}"
command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "needs a running Docker" >&2; exit 2; }

TN=tail1234.ts.net
fails=0; n=0
EXTRA_MOUNT=()   # (extra docker flags for run(): the HTTPS combinations mount the site certificate)
# run IMAGE NAME KEY=VALUE... — caddy validate with that environment
run() {
  local img="$1" name="$2" out; shift 2
  local envs=(); for kv in "$@"; do envs+=(-e "$kv"); done
  n=$((n + 1))
  if out="$(docker run --rm --network none "${envs[@]}" ${EXTRA_MOUNT[@]+"${EXTRA_MOUNT[@]}"} -v "$here/caddy:/etc/caddy:ro" --entrypoint caddy "$img" \
        validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1)"; then
    printf 'ok   %s\n' "$name"
  else
    fails=$((fails + 1)); printf 'FAIL %s\n' "$name"; printf '%s\n' "$out" | grep -E '"level":"error"|Error' | tail -n 3 | sed 's/^/     /'
  fi
}

base=(PORTAL_HOST=bn.localhost PORTAL_ORIGIN=http://bn.localhost:8800 CHAT_HOST=chat.bn.localhost ADMIN_HOST=admin.bn.localhost
      FILES_HOST=files.bn.localhost GIT_HOST=git.bn.localhost LOCALGIT_SSO_HEADER=X-Bn-Git-0123456789abcdef0123456789abcdef CADDY_AUTO_HTTPS=off REMOTE_SIDECAR_IP=10.255.255.254 PORTAL_PROXY_SECRET="$(printf 'p%.0s' $(seq 1 64))")
for rm in off tailscale domain; do
  img="$IMAGE"
  if [ "$rm" = domain ]; then
    [ -n "$DNS_IMAGE" ] || { printf 'skip remote-domain (CADDY_DNS_IMAGE not set: the plugin build parses dns cloudflare)\n'; continue; }
    img="$DNS_IMAGE"
  fi
  case "$rm" in
    off) r=(REMOTE_MODE=off REMOTE_HOST=remote.invalid REMOTE_CHAT_HOST=chat.remote.invalid REMOTE_ADMIN_HOST=admin.remote.invalid
            REMOTE_FILES_HOST=files.remote.invalid REMOTE_ORIGIN=https://remote.invalid) ;;
    tailscale) r=(REMOTE_MODE=tailscale REMOTE_HOST=bn.$TN REMOTE_CHAT_HOST=bn-chat.$TN REMOTE_ADMIN_HOST=bn-admin.$TN
                  REMOTE_FILES_HOST=bn-files.$TN REMOTE_ORIGIN=https://bn.$TN) ;;
    domain) r=(REMOTE_MODE=domain REMOTE_HOST=bn.example.com REMOTE_CHAT_HOST=chat.bn.example.com REMOTE_ADMIN_HOST=admin.bn.example.com
               REMOTE_FILES_HOST=files.bn.example.com REMOTE_ORIGIN=https://bn.example.com CADDY_AUTO_HTTPS=disable_redirects
               CLOUDFLARE_API_TOKEN="$(printf 'v%.0s' $(seq 1 40))") ;;
  esac
  for tm in off on; do for cm in off on; do
    [ "$tm:$cm" != off:on ] || continue   # the Code page only with the terminal
    t=(TERMINAL_MODE="$tm"); c=(CODE_MODE="$cm" PREVIEW_MODE="$cm")
    [ "$tm" = off ] || t+=(TERMINAL_HOST=terminal.bn.localhost TERMINAL_PROXY_SECRET=0123456789abcdef0123456789abcdef)
    [ "$cm" = off ] || c+=(CODE_HOST=code.bn.localhost CODE_ORIGIN=http://code.bn.localhost:8800 PORTAL_PORT=8800 PORT_SUFFIX=:8800 CODE_PROXY_SECRET=0123456789abcdef0123456789abcdef
                           PREVIEW_DOMAIN=bn-preview.localhost PREVIEW_PROXY_SECRET=00112233445566778899aabbccddeeff)
    previews=(none)
    if [ "$rm" != off ] && [ "$cm" = on ]; then
      case "$rm" in
        tailscale) t+=(REMOTE_TERMINAL_HOST=bn-terminal.$TN); c+=(REMOTE_CODE_HOST=bn-code.$TN); previews=(none bn-preview.$TN) ;;
        domain) t+=(REMOTE_TERMINAL_HOST=terminal.bn.example.com); c+=(REMOTE_CODE_HOST=code.bn.example.com)
                previews=(none preview.bn.example.com own:preview.bn-usercontent.example.net) ;;
      esac
    fi
    for pv in "${previews[@]}"; do
      p=()
      case "$pv" in none) ;; own:*) p=(REMOTE_PREVIEW_HOST="${pv#own:}" REMOTE_PREVIEW_SITE=own) ;; *) p=(REMOTE_PREVIEW_HOST="$pv") ;; esac
      for lg in off on; do
        run "$img" "remote-$rm terminal-$tm code-$cm preview-${pv%%:*} git-$lg" "${base[@]}" "${r[@]}" "${t[@]}" "${c[@]}" ${p[@]+"${p[@]}"} LOCALGIT_MODE=$lg
      done
    done
  done; done
done
# The portal over HTTPS (PORTAL_HTTPS, lib/tls.sh; compose.https.yaml sets these four): the local sites on https:// with the site
# certificate mounted at /etc/bn-tls, plain http redirected, a plain listener for the health check, with remote access off and
# on (the remote sites keep their own addresses), the terminal, Code page and git server off and on
https_tls="$(mktemp -d)"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj "/CN=bn.localhost" -addext "subjectAltName=DNS:bn.localhost,DNS:*.bn.localhost" \
  -keyout "$https_tls/site.key" -out "$https_tls/site.pem" >/dev/null 2>&1
chmod 755 "$https_tls"; chmod 644 "$https_tls"/site.*
EXTRA_MOUNT=(-v "$https_tls:/etc/bn-tls:ro")
hb=("${base[@]}"); hb=("${hb[@]/PORTAL_ORIGIN=http:*/PORTAL_ORIGIN=https://bn.localhost:8800}")
for rm in off tailscale; do
  case "$rm" in
    off) r=(REMOTE_MODE=off REMOTE_HOST=remote.invalid REMOTE_CHAT_HOST=chat.remote.invalid REMOTE_ADMIN_HOST=admin.remote.invalid
            REMOTE_FILES_HOST=files.remote.invalid REMOTE_ORIGIN=https://remote.invalid) ;;
    tailscale) r=(REMOTE_MODE=tailscale REMOTE_HOST=bn.$TN REMOTE_CHAT_HOST=bn-chat.$TN REMOTE_ADMIN_HOST=bn-admin.$TN
                  REMOTE_FILES_HOST=bn-files.$TN REMOTE_ORIGIN=https://bn.$TN) ;;
  esac
  for on in off on; do
    t=(TERMINAL_MODE=$on); c=(CODE_MODE=$on PREVIEW_MODE=$on)
    [ "$on" = off ] || { t+=(TERMINAL_HOST=terminal.bn.localhost TERMINAL_PROXY_SECRET=0123456789abcdef0123456789abcdef)
                         c+=(CODE_HOST=code.bn.localhost CODE_ORIGIN=https://code.bn.localhost:8800 PORTAL_PORT=8800 PORT_SUFFIX=:8800 CODE_PROXY_SECRET=0123456789abcdef0123456789abcdef
                             PREVIEW_DOMAIN=bn-preview.localhost PREVIEW_PROXY_SECRET=00112233445566778899aabbccddeeff) ; }
    run "$IMAGE" "https-local remote-$rm terminal-$on code-$on git-$on" "${hb[@]}" "${r[@]}" "${t[@]}" "${c[@]}" LOCALGIT_MODE=$on \
      LOCAL_TLS=on LOCAL_SCHEME=https HTTP_PORT=8089 HTTPS_PORT=8080
  done
done
EXTRA_MOUNT=(); rm -rf "$https_tls"
n=$((n + 1))
if out="$(docker run --rm --network none -e PREVIEW_PROXY_SECRET=00112233445566778899aabbccddeeff -e TERMINAL_PROXY_SECRET=0123456789abcdef0123456789abcdef \
      -v "$here/caddy:/etc/caddy:ro" --entrypoint caddy "$IMAGE" validate --config /etc/caddy/terminal-gateway.caddy --adapter caddyfile 2>&1)"; then
  printf 'ok   terminal-gateway.caddy\n'
else
  fails=$((fails + 1)); printf 'FAIL terminal-gateway.caddy\n%s\n' "$out" | tail -n 3
fi
# the gateway's TLS listener for the built-in git server (caddy/localgit-gateway-on.caddy): its certificate and key as ./stack
# makes them (lib/common.sh localgit_tls_ensure), in a folder made here
tls="$(mktemp -d)"
cfg="$tls/c.cnf"; printf '[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=gateway\n[v3]\nsubjectAltName=DNS:gateway\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyCertSign\nextendedKeyUsage=serverAuth\n' > "$cfg"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -config "$cfg" -keyout "$tls/tls.key" -out "$tls/tls.crt" >/dev/null 2>&1
chmod 755 "$tls"; chmod 644 "$tls"/tls.*
n=$((n + 1))
if out="$(docker run --rm --network none -e BN_LOCALGIT_GATEWAY=on -e PREVIEW_PROXY_SECRET=00112233445566778899aabbccddeeff -e TERMINAL_PROXY_SECRET=0123456789abcdef0123456789abcdef \
      -v "$here/caddy:/etc/caddy:ro" -v "$tls:/etc/bn-localgit:ro" --entrypoint caddy "$IMAGE" validate --config /etc/caddy/terminal-gateway.caddy --adapter caddyfile 2>&1)"; then
  printf 'ok   terminal-gateway.caddy with the git server (BN_LOCALGIT_GATEWAY=on)\n'
else
  fails=$((fails + 1)); printf 'FAIL terminal-gateway.caddy with the git server\n%s\n' "$out" | tail -n 3
fi
rm -rf "$tls"
# Ollama's gate (Linux): validated, then run as compose runs it (unprivileged, read-only) with a stub "ollama" behind it
n=$((n + 1))
if out="$(docker run --rm --network none -v "$here/caddy:/etc/caddy:ro" --entrypoint caddy "$IMAGE" validate --config /etc/caddy/ollama-gate.caddy --adapter caddyfile 2>&1)"; then
  printf 'ok   ollama-gate.caddy\n'
else
  fails=$((fails + 1)); printf 'FAIL ollama-gate.caddy\n%s\n' "$out" | tail -n 3
fi
n=$((n + 1)); net="bn-gate-check-$$"; gate=''; why=''
if docker network create "$net" >/dev/null &&
   docker run -d --rm --name "$net-ollama" --network "$net" --network-alias ollama --entrypoint caddy "$IMAGE" respond --listen :11434 'Ollama is running' >/dev/null &&
   gate="$(docker run -d --rm --name "$net-gate" --network "$net" -p 127.0.0.1::11434 --user 65534:65534 --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE \
             --security-opt no-new-privileges:true --tmpfs /data:uid=65534,gid=65534,mode=0700 --tmpfs /config:uid=65534,gid=65534,mode=0700 \
             -v "$here/caddy:/etc/caddy:ro" "$IMAGE" caddy run --config /etc/caddy/ollama-gate.caddy --adapter caddyfile)"; then
  port="$(docker port "$gate" 11434/tcp | head -n 1 | sed 's/.*://')"
  for _ in $(seq 1 30); do docker exec "$gate" wget -q -O /dev/null http://127.0.0.1:11435/health 2>/dev/null && break; sleep 1; done
  code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: $1" "http://127.0.0.1:$port/"; }
  [ "$(curl -s --max-time 5 "http://127.0.0.1:$port/")" = 'Ollama is running' ] || why="$why 127.0.0.1 did not reach it;"
  [ "$(code "localhost:11434")" = 200 ] || why="$why localhost was not let through;"
  [ "$(code "127.0.0.1")" = 200 ] || why="$why 127.0.0.1 (no port) was not let through;"
  for h in rebind.example:11434 rebind.example 127.0.0.1.nip.io:11434 ollama:11434 192.168.1.10:11434; do
    [ "$(code "$h")" = 403 ] || why="$why $h was not refused;"
  done
  [ "$(docker exec "$gate" wget -q -O - http://127.0.0.1:11435/health 2>/dev/null)" = ok ] || why="$why its health check failed;"
else
  why=" it did not start"
fi
docker rm -f "$net-gate" "$net-ollama" >/dev/null 2>&1; docker network rm "$net" >/dev/null 2>&1
if [ -z "$why" ]; then printf 'ok   ollama-gate.caddy: loopback names reach Ollama, any other name is 403\n'
else fails=$((fails + 1)); printf 'FAIL ollama-gate.caddy:%s\n' "$why"; fi
printf '\n%d of %d combinations validate\n' "$((n - fails))" "$n"
[ "$fails" -eq 0 ]
