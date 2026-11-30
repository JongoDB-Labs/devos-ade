# shellcheck shell=bash
# Helpers of the local git server's e2e (run.sh), in a file of their own so that tests/test_e2e_harness.sh can load them
# without running the suite. Nothing here starts a container.

# csp_frames_only ORIGIN < HEADERS -> 0 when the response's policies let ORIGIN frame it and nothing else: every
# frame-ancestors names ORIGIN, and one names it alone (a browser enforces every policy it is sent). The policy is
# parsed, not matched as one exact line (JON-1146: the exact line failed on the test host while the policy held).
csp_frames_only() {
  python3 -I -c '
import sys
origin = sys.argv[1].rstrip("/").lower()
policies = []
for line in sys.stdin.read().replace("\r", "").split("\n"):
    name, _, value = line.partition(":")
    if name.strip().lower() == "content-security-policy":
        policies += [p for p in value.split(",") if p.strip()]
frames = []
for policy in policies:
    for directive in policy.split(";"):
        words = directive.split()
        if words and words[0].lower() == "frame-ancestors":
            frames.append([w.rstrip("/").lower() for w in words[1:]])
ok = frames and all(origin in f for f in frames) and any(f == [origin] for f in frames)
sys.exit(0 if ok else 1)' "$1"
}

# new_token CMD… -> a new Forgejo token (40 hex characters) on stdout, from CMD… --token-name NAME --raw (Forgejo's own
# generate-access-token, in whichever container CMD runs it), or nothing and 1. Right after a start that command once
# answered nothing, and the seven checks after it failed (JON-1146). So up to LG_TOKEN_TRIES tries (10), LG_TOKEN_PAUSE
# seconds apart (2), each with a name of its own (a try that made its token but lost its answer keeps its name taken).
# What an empty try said goes to stderr, as an info line, so that a run shows the cause.
new_token() {
  local i out err
  err="$(mktemp "${TMPDIR:-/tmp}/lg-token.XXXXXX")" || return 1
  for i in $(seq 1 "${LG_TOKEN_TRIES:-10}"); do
    out="$("$@" --token-name "e2e-$i-$(date +%s)" --raw 2> "$err" | tail -n 1 | tr -d '\r')"
    if printf '%s' "$out" | grep -qE '^[0-9a-f]{40}$'; then rm -f "$err"; printf '%s' "$out"; return 0; fi
    printf 'info try %s for a token: no token (%s)\n' "$i" "$(tr '\n' ' ' < "$err" | cut -c1-200)" >&2
    sleep "${LG_TOKEN_PAUSE:-2}"
  done
  rm -f "$err"
  return 1
}
