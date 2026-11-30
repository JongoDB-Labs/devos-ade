# shellcheck shell=bash
# Your AI subscriptions (./stack subscriptions; README "Your AI subscriptions"): each provider's own, unmodified client
# — Claude Code on your Claude plan (claude-sub), Codex, Gemini CLI, Copilot CLI, Cursor CLI, Grok Build — in the
# sandbox's image (terminal/Dockerfile's ai-tools stage), signed in THERE with its own flow, its login in its own file in
# the sandbox's home (the terminal-home volume: the terminal's and the Code page's). Chat's sandbox (compose.code.yaml
# subs-chat: your subscriptions as Chat models) has sign-ins of its own, in volumes of its own (subs-chat-*), signed in
# there with the same flows (--chat) — never the terminal's: nothing is copied between the two. This side never sees
# a login: it asks the sandbox's `subscriptions status --tsv` (each tool's own status command, reduced to words) and
# keeps only what passes the checks below, in .state/status/subscriptions.json (Chat's: subscriptions-chat.json) for
# Settings › Models & providers › Your AI subscriptions.
#
#   status [--chat]       asks the sandbox now (and Chat's, while the Code page is on), writes the status files,
#                         prints them; --chat: Chat's alone
#   login ID [--chat]     the tool's own sign-in, in the sandbox (docker compose exec; --chat: in Chat's), its words
#                         shown here as plain text (never a terminal escape of the sandbox's): a link and a code for your
#                         browser (Claude Code: a link, then the code pasted back on stdin); Gemini CLI signs in inside
#                         its own screen (Terminal tab)
#   logout ID [--chat]    its own sign-out (Gemini CLI and Copilot sign out inside them: /auth signout, /logout; Chat's: said how)
#
# .env: TERMINAL_AI_TOOLS — all (blank: the default) | none | a comma list of codex, gemini, copilot, cursor, grok: which
# of them the sandbox's image holds, from its next build (./stack update, ./stack terminal enable). Claude Code is
# always there. Their logins are never in a backup (the terminal's home folder is not part of one).

SUBS_TOOLS="claude codex gemini copilot cursor grok"
SUBS_OPTIONAL="codex gemini copilot cursor grok"
SUBS_SIGNOUT="claude codex cursor grok"   # the ones with a sign-out command (the others: inside their own screens)
# the tools that are Chat models (catalog/ai-tools.tsv chat_model yes): signed in for Chat in Chat's own sandbox
SUBS_CHAT_TOOLS="claude codex gemini copilot grok"
# where a command works: terminal (the sandbox: the terminal's and the Code page's sign-ins) or chat (Chat's sandbox)
SUBS_WHERE=terminal
subs_service() { if [ "$SUBS_WHERE" = chat ]; then echo subs-chat; else echo terminal; fi; }
subs_status_file() { if [ "$SUBS_WHERE" = chat ]; then printf '%s/subscriptions-chat.json\n' "$(status_dir)"; else printf '%s/subscriptions.json\n' "$(status_dir)"; fi; }
subs_where_words() { if [ "$SUBS_WHERE" = chat ]; then echo "Chat's sandbox"; else echo "the sandbox"; fi; }
subs_chat_on() { terminal_on && code_on; }
# The sandbox's own command, by its path in the image (never a program of the same name its home put ahead on PATH),
# run with the system's PATH only
SUBS_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
SUBS_CMD=/usr/local/bin/subscriptions
# what of the sandbox's answer is read at most: the status (16 KiB), a sign-in's or sign-out's words (lines of 300
# characters at most, 400 lines)
SUBS_TSV_MAX=16384 SUBS_LINE_MAX=300 SUBS_LINES_MAX=400

subscriptions_usage() {
  cat <<'EOF'
Usage: ./stack subscriptions <command> [--chat]

  status          Each tool in the sandbox: its version, and whether it is signed in (asked now) — and, while the
                  Code page is on, the same for Chat's sandbox
  login ID        Its own sign-in, its words shown here: a link and a code for your browser (Gemini CLI: in the
                  Terminal tab, inside its own screen)
  logout ID       Its own sign-out (Gemini CLI and Copilot sign out inside them: /auth signout, /logout)
  --chat          For Chat's sandbox (your subscriptions as Chat models: claude, codex, gemini, copilot, grok): its own
                  sign-ins, never the terminal's — sign in there once more, with the same flow

  ID: a TOOL — claude (Claude Code on your Claude plan), codex, gemini, copilot, cursor, grok — or TOOL:NAME, another account
  of it (up to 8 a tool; the terminal's `subscriptions add|accounts|rename|remove` manage them; Chat's has one a tool). In the sandbox's terminal:
  claude-sub, codex, gemini, copilot, cursor-agent, grok, and `subscriptions` (the same commands). Each login stays
  in that tool's own file in the sandbox: DevOS ADE never opens it, and backups leave it out.
  .env: TERMINAL_AI_TOOLS=all (default) | none | codex,copilot,…  — which go into the sandbox (next ./stack update or
  ./stack terminal enable).
EOF
}

subs_name() {
  case "$1" in claude) echo "Claude Code (your Claude plan)" ;; codex) echo "Codex" ;; gemini) echo "Gemini CLI" ;;
    copilot) echo "GitHub Copilot CLI" ;; cursor) echo "Cursor CLI" ;; grok) echo "Grok Build" ;; *) echo "$1" ;; esac
}
subs_kind_words() {
  case "$1" in
    claude-pro) echo "Claude Pro" ;; claude-max) echo "Claude Max" ;; claude-team) echo "Claude Team" ;;
    claude-enterprise) echo "Claude Enterprise" ;; claude.ai) echo "a Claude account" ;; chatgpt) echo "ChatGPT" ;;
    api-key) echo "an API key" ;; oauth-token) echo "a long-lived token" ;; api-key-helper) echo "an API key helper" ;;
    third-party) echo "a cloud provider" ;; access-token) echo "an access token" ;; bedrock-key) echo "an Amazon Bedrock key" ;;
    google) echo "Google" ;; vertex-ai) echo "Vertex AI" ;; cursor) echo "Cursor" ;; xai) echo "xAI" ;; *) echo "" ;;
  esac
}
subs_valid_tool() { case " $SUBS_TOOLS " in *" $1 "*) [ -n "$1" ] ;; *) return 1 ;; esac; }
# an account id: a tool, or TOOL:NAME (NAME: lowercase letters, digits and -, 1 to 20, not starting with -)
SUBS_NAME_RE='^[a-z0-9][a-z0-9-]{0,19}$'
subs_valid_id() { subs_valid_tool "${1%%:*}" && { case "$1" in *:*) [[ ${1#*:} =~ $SUBS_NAME_RE ]] ;; *) true ;; esac; }; }

# subs_tools_arg -> TERMINAL_AI_TOOLS as the image build takes it (BN_AI_TOOLS): all, none, or the known names as a
# comma list; a name it does not know is said and left out (blank, or nothing known left: all)
subs_tools_arg() {
  local v t out='' bad=''
  v="$(printf '%s' "$(get_env TERMINAL_AI_TOOLS)" | tr 'A-Z,' 'a-z ')"
  case " $v " in *" none "*) echo none; return 0 ;; esac
  for t in $v; do
    [ "$t" != all ] || { echo all; return 0; }
    case " $SUBS_OPTIONAL " in
      *" $t "*) case ",$out," in *",$t,"*) ;; *) out="$out${out:+,}$t" ;; esac ;;
      *) bad="$bad $(plain_text "$t")" ;;
    esac
  done
  [ -z "$bad" ] || warn "TERMINAL_AI_TOOLS in .env: no tool called$bad — one of: $SUBS_OPTIONAL, all, none"
  printf '%s\n' "${out:-all}"
}

# subs_parse < TSV -> one JSON object per line that passes: id (TOOL, or TOOL:NAME for another account of it: NAME a word of
# lowercase letters, digits and -, at most 8 accounts a tool, each once), installed yes/no, version (letters, digits . + -,
# at most 40, or -), signed in yes/no/unknown, kind (one of the tool's own, or -), how (the tool's own: command, file or
# none) — and, on the first account's line only, a seventh: its name (the same kind of word, or -). The sandbox's word is
# never more than one of these: anything else is dropped. Written as {"id":TOOL,"account":""|NAME,"first_name":NAME|"",…}.
# Each tool's kinds and its way of telling are its own (terminal/bin/subscriptions' state; the portal's answers.py
# TOOL_KINDS, TOOL_HOW): a kind another tool would say, or another way, is not taken.
SUBS_TOOL_KINDS="claude:claude-pro,claude-max,claude-team,claude-enterprise,claude.ai,api-key,oauth-token,api-key-helper,third-party codex:chatgpt,api-key,access-token,bedrock-key cursor:cursor gemini:google,vertex-ai,api-key grok:xai copilot:"
SUBS_TOOL_HOW="claude:command codex:command cursor:command gemini:file grok:file copilot:none"
subs_parse() {
  LC_ALL=C awk -F'\t' -v ids="$SUBS_TOOLS" -v kinds="$SUBS_TOOL_KINDS" -v hows="$SUBS_TOOL_HOW" '
    BEGIN { n = split(ids, a, " "); for (i = 1; i <= n; i++) okid[a[i]] = 1
            n = split(kinds, a, " "); for (i = 1; i <= n; i++) { split(a[i], p, ":"); m = split(p[2], k, ","); for (j = 1; j <= m; j++) okkind[p[1] "/" k[j]] = 1 }
            n = split(hows, a, " "); for (i = 1; i <= n; i++) { split(a[i], p, ":"); okhow[p[1]] = p[2] } }
    NF != 6 && NF != 7 { next }
    { tool = $1; acct = ""; c = index($1, ":")
      if (c) { tool = substr($1, 1, c - 1); acct = substr($1, c + 1) } }
    !(tool in okid) || ($1 in seen) { next }
    c && (acct !~ /^[a-z0-9][a-z0-9-]*$/ || length(acct) > 20 || NF != 6) { next }
    !c && NF == 7 && $7 != "-" && ($7 !~ /^[a-z0-9][a-z0-9-]*$/ || length($7) > 20) { next }
    c && count[tool] >= 7 { next }
    $2 != "yes" && $2 != "no" { next }
    $3 != "-" && ($3 !~ /^[0-9A-Za-z][0-9A-Za-z.+-]*$/ || length($3) > 40) { next }
    $4 != "yes" && $4 != "no" && $4 != "unknown" { next }
    $5 != "-" && !((tool "/" $5) in okkind) { next }
    $6 != okhow[tool] && !($2 == "no" && $6 == "none") { next }
    { seen[$1] = 1; if (c) count[tool]++
      fn = (NF == 7 && $7 != "-") ? $7 : ""
      printf "{\"id\":\"%s\",\"account\":\"%s\",\"first_name\":\"%s\",\"installed\":%s,\"version\":\"%s\",\"signed_in\":\"%s\",\"kind\":\"%s\",\"how\":\"%s\"}\n",
        tool, acct, fn, ($2 == "yes" ? "true" : "false"), ($3 == "-" ? "" : $3), ($2 == "yes" ? $4 : "no"), ($5 == "-" ? "" : $5), $6 }'
}

# _subs_tsv — the sandbox's status lines, at most SUBS_TSV_MAX bytes (cut inside the deadline: a sandbox that prints
# forever is stopped there, never read whole); nothing on this side's stdin
_subs_tsv() {
  dc exec -T -e "PATH=$SUBS_PATH" -e BN_SUBS_TIMEOUT=15 "$(subs_service)" "$SUBS_CMD" status --tsv </dev/null 2>/dev/null | head -c "$SUBS_TSV_MAX"
}

# subs_running -> 0 while the sandbox's container (SUBS_WHERE's) runs
subs_running() { [ -n "$(dc ps -q --status running "$(subs_service)" 2>/dev/null | head -n 1)" ]; }

# subs_refresh -> asks the sandbox (each tool at most 15 s) and writes the status file: {"version", "written_at",
# "terminal": running | off | down | error, "tools": [...]}. 0 when the sandbox answered.
SUBS_LAST_ROWS=''
subs_refresh() {
  local state=running out rows='' rc=0
  SUBS_LAST_ROWS=''
  if ! terminal_on || { [ "$SUBS_WHERE" = chat ] && ! code_on; }; then state=off
  elif ! subs_running; then state=down
  else
    out="$(PROBE_DEADLINE_S="${SUBS_DEADLINE_S:-150}" _probe _subs_tsv)"
    rows="$(printf '%s\n' "$out" | subs_parse)"
    # (Chat's sandbox: its Chat tools alone — the others are not Chat models, whatever it says of them)
    [ "$SUBS_WHERE" != chat ] || rows="$(printf '%s\n' "$rows" | grep -E "^\{\"id\":\"($(printf '%s' "$SUBS_CHAT_TOOLS" | tr ' ' '|'))\",\"account\":\"\"" || true)"
    [ -n "$rows" ] || state=error
  fi
  SUBS_LAST_ROWS="$rows"
  mkdir -p "$(status_dir)" 2>/dev/null || true
  # (read by the portal: 644 in the status folder, like the other status files)
  _pj_write_file "$(subs_status_file)" "{\"version\":1,\"written_at\":$(date +%s),\"terminal\":\"$state\",\"tools\":[$(printf '%s' "$rows" | paste -sd, -)]}" 644 || rc=1
  [ "$state" = running ] || rc=1
  return "$rc"
}

# subs_refresh_start [chat] — subs_refresh (Chat's sandbox's with "chat"), never fatal, its output nowhere. In setup and
# ./stack update (SUBS_REFRESH_BG=1) in the background: asking each tool in the sandbox can take a minute (a signed-in
# tool may ask its own service, each at most 15 s), and nothing after it needs the answer — it is for Settings. setup
# waits for it at its end (subs_refresh_reap), only as long as SUBS_REAP_S. Elsewhere it is asked here and now.
SUBS_REFRESH_PIDS=''
subs_refresh_start() {
  local where=terminal
  [ "${1:-}" != chat ] || where=chat
  if [ "${SUBS_REFRESH_BG:-0}" != 1 ]; then (SUBS_WHERE="$where"; subs_refresh >/dev/null 2>&1) || true; return 0; fi
  ( trap - EXIT; SUBS_WHERE="$where"; subs_refresh ) </dev/null >/dev/null 2>&1 &
  SUBS_REFRESH_PIDS="$SUBS_REFRESH_PIDS $!"
}
# subs_refresh_reap — setup's end: the background asks of subs_refresh_start, waited for at most SUBS_REAP_S seconds
# (30) in all; one that takes longer finishes on its own (it holds no lock and writes only its status file). Says when
# it waited. Never fatal.
subs_refresh_reap() {
  local p left='' deadline n=0
  [ -n "$SUBS_REFRESH_PIDS" ] || return 0
  deadline=$((SECONDS + ${SUBS_REAP_S:-30}))
  for p in $SUBS_REFRESH_PIDS; do
    while kill -0 "$p" 2>/dev/null && [ "$SECONDS" -lt "$deadline" ]; do sleep 1; n=1; done
    if kill -0 "$p" 2>/dev/null; then left="$left $p"; else wait "$p" 2>/dev/null || true; fi
  done
  SUBS_REFRESH_PIDS=''
  [ -z "$left" ] || log "your subscriptions' tools are still being asked what they say (Settings shows it when they have answered)"
  [ "$n" = 0 ] || [ -n "$left" ] || log "your subscriptions' tools answered (Settings › Your AI subscriptions)"
  return 0
}

# subs_print — the last answer, as a table (names and words from this side, never the sandbox's text)
subs_print() {
  local id inst ver signed kind how line words acct first label sid
  if [ -z "$SUBS_LAST_ROWS" ]; then return 0; fi
  printf '  %-32s %-20s %s\n' TOOL VERSION "SIGNED IN"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    id="$(json_get id <<< "$line")"; ver="$(json_get version <<< "$line")"; signed="$(json_get signed_in <<< "$line")"
    kind="$(json_get kind <<< "$line")"; how="$(json_get how <<< "$line")"
    acct="$(json_get account <<< "$line")"; first="$(json_get first_name <<< "$line")"
    sid="$id${acct:+:$acct}"; label="$(subs_name "$id")${acct:+ · $acct}${first:+ · $first}"
    case "$line" in *'"installed":true'*) inst=1 ;; *) inst=0 ;; esac
    if [ "$inst" = 0 ]; then printf '  %-32s %-20s %s\n' "$label" - "not in the sandbox (TERMINAL_AI_TOOLS)"; continue; fi
    words="$(subs_kind_words "$kind")"
    case "$signed" in
      yes) signed="yes${words:+ — $words}"; [ "$how" != file ] || signed="$signed (its login file is there)" ;;
      no) signed="no — ./stack subscriptions login $sid$([ "$SUBS_WHERE" != chat ] || echo ' --chat')" ;;
      *) if [ "$id" = copilot ]; then signed="not known here (/user in Copilot says)"; else signed="not known here${words:+ ($words)}"; fi ;;
    esac
    printf '  %-32s %-20s %s\n' "$label" "$ver" "$signed"
  done <<< "$SUBS_LAST_ROWS"
}

# (a sign-in's or sign-out's whole output: at most this many bytes reach awk — a line without end cannot grow it)
SUBS_STREAM_MAX=262144
# subs_plain_stream — the sandbox's output as it comes, line by line, as plain text marked as the sandbox's
# ("sandbox│ "): terminal escapes (CSI, OSC — a clipboard write, a title) taken out, every other byte that is not
# printable ASCII dropped, each line cut at SUBS_LINE_MAX characters, and after SUBS_LINES_MAX lines no more is read
# (the sandbox's command then stops). Nothing the sandbox prints reaches this computer's terminal as a control, or
# passes for a line of ./stack's own.
subs_plain_stream() {
  LC_ALL=C awk -v max="$SUBS_LINE_MAX" -v lines="$SUBS_LINES_MAX" '
    NR > lines { print "sandbox│ (more not shown)"; exit }
    { gsub(/\033\[[0-9;?]*[ -\/]*[@-~]/, ""); gsub(/\033\][^\007\033]*(\007|\033\\)?/, ""); gsub(/[^ -~]/, "")
      print "sandbox│ " substr($0, 1, max); fflush() }'
}

subs_need_sandbox() {
  terminal_on || die "the sandbox is off — ./stack terminal enable (the tools run in it)"
  if [ "$SUBS_WHERE" = chat ]; then
    code_on || die "Chat's sandbox runs with the Code page — ./stack code enable (your subscriptions as Chat models)"
    subs_running || die "Chat's sandbox is not running — ./stack up (./stack logs subs-chat says why)"
  else subs_running || die "the sandbox is not running — ./stack up"; fi
}

# _subs_status_print — one status file's table, after a refresh (rc of the refresh), with what to do when it failed
_subs_status_print() {
  local ok="$1" what
  what="$(subs_where_words)"
  if [ "$ok" = 0 ]; then
    if [ "$SUBS_WHERE" = chat ]; then
      printf "Chat's own sign-ins (Chat's sandbox: your subscriptions as Chat models — never the terminal's):\n"
    else
      printf 'Your AI subscriptions in the sandbox — the terminal'"'"'s and the Code page'"'"'s (each signs in with its own flow there; %s never sees the login):\n' "$PRODUCT_NAME"
    fi
    subs_print
    return 0
  fi
  case "$(sed -n 's/.*"terminal":"\([a-z]*\)".*/\1/p' "$(subs_status_file)" 2>/dev/null)" in
    off) if [ "$SUBS_WHERE" = chat ]; then printf "Chat's sandbox is off (it runs with the Code page: ./stack code enable)\n"; else printf 'the sandbox is off — ./stack terminal enable (the tools run in it)\n'; fi ;;
    down) printf '%s is not running — ./stack up\n' "$what" ;;
    *) printf '%s did not say (./stack logs %s)\n' "$what" "$(subs_service)" ;;
  esac
  return 1
}

cmd_subscriptions() {
  local sub="${1:-status}" rc=0 a args=()
  [ $# -eq 0 ] || shift
  SUBS_WHERE=terminal
  for a in "$@"; do if [ "$a" = --chat ]; then SUBS_WHERE=chat; else args+=("$a"); fi; done
  set -- ${args[@]+"${args[@]}"}
  case "$sub" in
    status)
      [ $# -eq 0 ] || die "usage: ./stack subscriptions status [--chat]"
      [ -f "$ENV_FILE" ] || die "run ./stack setup first"
      if [ "$SUBS_WHERE" = chat ]; then
        subs_refresh; _subs_status_print $? || die "Chat's sandbox did not answer"
        return 0
      fi
      if ! subs_refresh; then
        case "$(sed -n 's/.*"terminal":"\([a-z]*\)".*/\1/p' "$(subs_status_file)" 2>/dev/null)" in
          off) die "the sandbox is off — ./stack terminal enable (the tools run in it)" ;;
          down) die "the sandbox is not running — ./stack up" ;;
          *) die "the sandbox did not say (./stack logs terminal)" ;;
        esac
      fi
      _subs_status_print 0
      if subs_chat_on; then
        printf '\n'
        SUBS_WHERE=chat; subs_refresh; _subs_status_print $? || true; SUBS_WHERE=terminal
      fi
      printf '\nSign in: ./stack subscriptions login TOOL (here), or the Terminal tab'"'"'s Open menu; for Chat, ./stack subscriptions login TOOL --chat. Settings › Models & providers shows the same.\n' ;;
    login | logout)
      [ $# -eq 1 ] || die "usage: ./stack subscriptions $sub ID [--chat]   (ID: ${SUBS_TOOLS// /, }, or TOOL:NAME for another account)"
      subs_valid_id "$1" || die "no tool or account called '$(plain_text "$1")' — a tool (${SUBS_TOOLS// /, }), or TOOL:NAME"
      [ "$SUBS_WHERE" != chat ] || [ "${1#*:}" = "$1" ] || die "Chat's sandbox has one account a tool: $(subs_name "${1%%:*}")'s, without a :NAME"
      local tool="${1%%:*}"
      if [ "$SUBS_WHERE" = chat ]; then
        case " $SUBS_CHAT_TOOLS " in *" $1 "*) ;; *) die "$(subs_name "$1") is not a Chat model (Settings › Models & providers says why): nothing to sign in to for Chat — one of: ${SUBS_CHAT_TOOLS// /, }" ;; esac
      fi
      [ -f "$ENV_FILE" ] || die "run ./stack setup first"
      subs_need_sandbox
      local svc; svc="$(subs_service)"
      if [ "$sub" = logout ]; then
        case " $SUBS_SIGNOUT " in
          *" $tool "*) dc exec -T -e "PATH=$SUBS_PATH" "$svc" "$SUBS_CMD" logout "$1" </dev/null 2>&1 | head -c "$SUBS_STREAM_MAX" | subs_plain_stream; rc="${PIPESTATUS[0]}" ;;
          *) [ "$tool" = gemini ] && { [ "$SUBS_WHERE" != chat ] || die "Gemini CLI signs out inside it, and Chat's sandbox has no screen of it: remove Chat's sign-in with docker volume rm $(project_name)_subs-chat-gemini while the Code page is off (./stack code disable)"; die "Gemini CLI signs out inside it: in the Terminal tab, gemini, then /auth signout"; }
             [ "$SUBS_WHERE" != chat ] || die "Copilot signs out inside it, and Chat's sandbox has no screen of it: remove Chat's sign-in with docker volume rm $(project_name)_subs-chat-copilot while the Code page is off (./stack code disable), and revoke it on github.com › Settings › Applications"
             die "Copilot signs out inside it: in the Terminal tab, copilot, then /logout (and revoke it on github.com › Settings › Applications)" ;;
        esac
      else
        # Its own sign-in, its words shown here as plain text marked as the sandbox's (subs_plain_stream): a link and a
        # code to open in your browser. What you type here reaches the sandbox only for the two tools whose own sign-in
        # asks something back — Claude Code (the code your browser shows) and Copilot (whether to keep its login in a
        # file) — and is said first; the others get nothing of this terminal's. The login stays in the sandbox (--chat:
        # in Chat's, its own). Gemini CLI signs in inside its own screen: the Terminal tab's.
        [ "$tool" != gemini ] || [ "$SUBS_WHERE" = chat ] || die "Gemini CLI signs in inside its own screen: open it in the Terminal tab (Open › Gemini CLI), or gemini in a shell window there"
        [ "$SUBS_WHERE" != chat ] || printf "For Chat: %s's own sign-in, in Chat's sandbox — a sign-in of its own, apart from the terminal's.\n" "$(subs_name "$tool")"
        case "$tool" in
          claude | copilot | gemini)
            [ "$tool" != gemini ] || printf 'Gemini CLI: Login with Google only (an organisation'"'"'s Gemini Code Assist); Chat takes no API key for it.\n'
            [ "$tool" != claude ] || printf 'Claude Code: open the link below in your browser and sign in; then paste the code it shows here and press Enter.\n'
            [ "$tool" != copilot ] || printf 'Copilot: open the link below in your browser and enter the code; it may then ask here whether to keep its login in a file (answer y).\n'
            printf '(What you type here now goes to %s'"'"'s own sign-in in %s, and nowhere else.)\n' "$(subs_name "$tool")" "$(subs_where_words)"
            dc exec -T -e "PATH=$SUBS_PATH" "$svc" "$SUBS_CMD" login "$1" 2>&1 | head -c "$SUBS_STREAM_MAX" | subs_plain_stream; rc="${PIPESTATUS[0]}" ;;
          *) dc exec -T -e "PATH=$SUBS_PATH" "$svc" "$SUBS_CMD" login "$1" </dev/null 2>&1 | head -c "$SUBS_STREAM_MAX" | subs_plain_stream; rc="${PIPESTATUS[0]}" ;;
        esac
      fi
      subs_refresh >/dev/null 2>&1 || true
      return "$rc" ;;
    help | -h | --help) subscriptions_usage ;;
    *) subscriptions_usage >&2; die "unknown: ./stack subscriptions $(plain_text "$sub")" ;;
  esac
}

# subs_count WORD -> how many times the status file has WORD (0 without the file; never fails)
subs_count() { awk -v w="$1" '{ n += gsub(w, "") } END { print n + 0 }' "$(subs_status_file)" 2>/dev/null || echo 0; }

# subs_status_line — ./stack terminal status: what the status file said last (never asks the sandbox)
subs_status_line() {
  local f n=0 t=0 at
  f="$(subs_status_file)"
  [ -f "$f" ] || { printf '  AI tools   ./stack subscriptions — Codex, Gemini CLI, Copilot, Cursor, Grok and Claude Code on your plan, in the sandbox\n'; return 0; }
  t="$(subs_count '"account":"","first_name":"[a-z0-9-]*","installed":true')"
  n="$(subs_count '"signed_in":"yes"')"
  at="$(sed -n 's/.*"written_at":\([0-9]*\).*/\1/p' "$f" 2>/dev/null || true)"
  printf '  AI tools   %s in the sandbox, %s signed in (checked %s; ./stack subscriptions)\n' "$t" "$n" \
    "$( [ -n "$at" ] && date -r "$at" '+%F %H:%M' 2>/dev/null || date -d "@${at:-0}" '+%F %H:%M' 2>/dev/null || echo '?')"
}
