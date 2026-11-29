#!/bin/bash
# JON-1499 e2e (checks_code.py code-cli-sessions-from-terminal): makes REAL sessions of the pinned Copilot CLI, Grok Build and Gemini CLI in
# a project folder, with no sign-in and no cost — each tool talks to a stand-in model on 127.0.0.1 (the research's record-real-sessions.sh's
# way: Copilot's BYOK with COPILOT_OFFLINE, a [model.fake] entry in Grok's config.toml, Gemini CLI's API-key mode with a made-up key). Typed
# into the Terminal tab as `bash cli-sessions.sh run`; `undo` puts everything back. The tools' folders (~/.copilot, ~/.grok, ~/.gemini) are
# copied before and put back after, whole, so no config file is left changed and the sessions are gone. The two settings the stand-in
# needs (Grok's [model.fake], Gemini CLI's API-key mode) are put back as soon as the tools have run, and the stand-in stopped: the Code page
# then meets the sessions as a person who has since signed out would, the stack's own state (no sign-in).
#   run  CWD MARK   starts the stand-in, runs each tool once with -p, puts the two settings back, prints "RC <tool> <exit code>" (127: not in
#                   this image), "ID <tool> <its own session id>" and CLI-RUN-DONE
#   undo            stops the stand-in and puts the folders back
set -u
B=$HOME/.e2e-cli-sessions; PORT=18765
case "${1:-}" in
  undo)
    [ -f "$B/fake.pid" ] && kill "$(cat "$B/fake.pid")" 2>/dev/null
    # (only once the folders were copied: before that nothing of theirs was touched)
    if [ -f "$B/snapped" ]; then
      for d in .copilot .grok .gemini; do rm -rf "${HOME:?}/$d"; done
      [ -f "$B/snap.tar" ] && tar -xf "$B/snap.tar" -C "$HOME"
    fi
    rm -rf "$B"; echo "CLI-UNDO-DONE"; exit 0 ;;
  run) ;;
  *) echo "usage: cli-sessions.sh run CWD MARK | undo"; exit 2 ;;
esac
CWD=$2; MARK=$3
mkdir -p "$B" && cd "$CWD" || exit 1
echo readme > README.md
# what is there now, kept whole (these folders hold the tools' own settings: the stack has no sign-in in them)
: > "$B/had"; for d in .copilot .grok .gemini; do [ -e "$HOME/$d" ] && echo "$d" >> "$B/had"; done
if [ -s "$B/had" ]; then tar -cf "$B/snap.tar" -C "$HOME" $(cat "$B/had") || { echo "CLI-SNAPSHOT-FAILED"; exit 1; }; fi
touch "$B/snapped"
cat > "$B/fake.py" <<'PY'
import json, http.server, os, sys
README = os.environ["README"]
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, obj, ctype="application/json"):
        b = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(200); self.send_header("content-type", ctype); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"): return self.send({"object": "list", "data": [{"id": "fake-model", "object": "model", "owned_by": "x"}]})
        self.send({"error": "no"})
    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        try: req = json.loads(self.rfile.read(n) or b"{}")
        except Exception: req = {}
        p = self.path; ev = lambda d: ("data: " + json.dumps(d) + "\n\n").encode()
        if "chat/completions" in p:
            msgs = req.get("messages") or []; tools = [t.get("function", {}) for t in req.get("tools") or []]
            last = next((m for m in reversed(msgs) if m.get("role") == "user"), {})
            pick = next((f for k in ("view", "read_file", "read", "Read") for f in tools if f.get("name") == k), None)
            base = {"id": "c1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model"}
            if "LIST" in json.dumps(last.get("content")) and not any(m.get("role") == "tool" for m in msgs) and pick:
                props = list(((pick.get("parameters") or {}).get("properties") or {}).keys())
                key = next((k for k in ("path", "file_path", "absolute_path", "filePath") if k in props), props[0] if props else "path")
                call = {"index": 0, "id": "call_1", "type": "function", "function": {"name": pick["name"], "arguments": json.dumps({key: README})}}
                out = ev({**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": None, "tool_calls": [call]}, "finish_reason": None}]})
                out += ev({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}], "usage": {"prompt_tokens": 10, "completion_tokens": 6, "total_tokens": 16}})
            else:
                out = ev({**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": "The readme says readme."}, "finish_reason": None}]})
                out += ev({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 10, "completion_tokens": 6, "total_tokens": 16}})
            return self.send(out + b"data: [DONE]\n\n", "text/event-stream")
        if ":countTokens" in p: return self.send({"totalTokens": 10})
        if ":generateContent" in p or ":streamGenerateContent" in p:
            raw = json.dumps(req); parts = [{"text": "The readme says readme."}]
            if "next_speaker" in raw: parts = [{"text": json.dumps({"reasoning": "answered", "next_speaker": "user"})}]
            elif "LIST" in raw and "functionResponse" not in raw: parts = [{"functionCall": {"name": "read_file", "args": {"file_path": README}}}]
            c = {"candidates": [{"content": {"role": "model", "parts": parts}, "finishReason": "STOP", "index": 0}], "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 6, "totalTokenCount": 16}, "modelVersion": "gemini-2.5-flash"}
            return self.send(("data: " + json.dumps(c) + "\n\n").encode(), "text/event-stream") if ":stream" in p else self.send(c)
        self.send({"error": {"message": "not in the stand-in"}})
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
PY
README="$CWD/README.md" python3 "$B/fake.py" "$PORT" 2> "$B/fake.log" & echo $! > "$B/fake.pid"
sleep 1
URL=http://127.0.0.1:$PORT
# (the two settings as they are now, to put back once the tools have run: a file that was not there is removed again)
mkdir -p "$HOME/.grok" "$HOME/.gemini"
for x in .grok/config.toml .gemini/settings.json; do [ -f "$HOME/$x" ] && cp "$HOME/$x" "$B/$(echo "$x" | tr / _)"; done
printf '\n[model.fake]\nmodel = "fake-model"\nbase_url = "%s/v1"\napi_key = "fake"\n' "$URL" >> "$HOME/.grok/config.toml"
python3 - <<'PY'
import json, os
f = os.path.expanduser("~/.gemini/settings.json")
try: s = json.load(open(f))
except Exception: s = {}
s.setdefault("security", {}).setdefault("auth", {})["selectedType"] = "gemini-api-key"
json.dump(s, open(f, "w"))
PY
PROMPT="LIST the readme $MARK"
# fin TOOL RC FILE: the exit code, a failure's last lines, and the tool's own id of the session (the one thing that has the mark)
fin() {
  echo "RC $1 $2"
  if [ "$2" -ne 0 ] && [ "$2" -ne 127 ]; then tail -n 3 "$B/$1.out" | cut -c1-200; fi
  [ "$2" -eq 0 ] && echo "ID $1 $3"
}
COPILOT_OFFLINE=true COPILOT_PROVIDER_BASE_URL="$URL/v1" COPILOT_PROVIDER_API_KEY=fake COPILOT_MODEL=fake-model timeout 150 copilot -p "$PROMPT" --allow-all-tools < /dev/null > "$B/copilot.out" 2>&1
rc=$?; f=$(grep -l "$MARK" "$HOME"/.copilot/session-state/*/events.jsonl 2>/dev/null | head -n 1)
fin copilot $rc "$(basename "$(dirname "$f")")"
timeout 150 grok -p "$PROMPT" -m fake --always-approve < /dev/null > "$B/grok.out" 2>&1
rc=$?; f=$(grep -l "$MARK" "$HOME"/.grok/sessions/*/*/updates.jsonl 2>/dev/null | head -n 1)
fin grok $rc "$(basename "$(dirname "$f")")"
GEMINI_CLI_TRUST_WORKSPACE=true GEMINI_API_KEY=fake GOOGLE_GEMINI_BASE_URL="$URL" timeout 150 gemini -p "$PROMPT" -m gemini-2.5-flash < /dev/null > "$B/gemini.out" 2>&1
rc=$?; f=$(grep -l "$MARK" "$HOME"/.gemini/tmp/*/chats/session-*.jsonl 2>/dev/null | head -n 1)
fin gemini $rc "$(head -n 1 "$f" 2>/dev/null | grep -o '"sessionId":"[^"]*"' | head -n 1 | cut -d'"' -f4)"
# the stand-in and its two settings out again (the sessions stay)
kill "$(cat "$B/fake.pid")" 2>/dev/null
for x in .grok/config.toml .gemini/settings.json; do k="$B/$(echo "$x" | tr / _)"; if [ -f "$k" ]; then cp "$k" "$HOME/$x"; else rm -f "$HOME/$x"; fi; done
echo "CLI-RUN-DONE"
