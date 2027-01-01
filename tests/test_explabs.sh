# shellcheck shell=bash
# Optional Experiential Labs gateway (lib/explabs.sh): the model list and its details, the allow-list, what each model
# is sent (the parameters its details let through, fail safe without them), LiteLLM's config, the Code page's and
# Chat's rows, the status lines — and the key, which never shows up anywhere but .env and curl's stdin.
# The gateway answers in two places, and the fixtures are split the same way:
#   tests/fixtures/explabs_v1_models.json  GET /v1/models with the key: the OpenAI list, ids only (id, object, created,
#                                          owned_by) — the real answer's shape, trimmed to seven ids, plus one free
#                                          alias it lists (deepseek-v4.1-flash:free; a key that lists none of them, as
#                                          the owner's does: the test builds one without it);
#   tests/fixtures/explabs_catalog/<id>.json  GET /api/models/<id> (keyless): one model's catalog answer in the real
#                                          shape of 2026-10-25 — the model, its deployments (each with its capabilities
#                                          and list prices) and its default waterfall — trimmed: qwen3.8-27b and
#                                          gpt-5.1-codex from real answers, four more in that shape, and
#                                          glm-5.3-uncensored from the catalog's list (2026-10-26); gpt-latest has
#                                          none (the catalog answers 404, as for an alias).
# Keys are made here, at run time: never a key-like literal in the repository.
. "$STACK_DIR/lib/commands.sh"   # also sources lib/explabs.sh
. "$STACK_DIR/lib/owui.sh"
FIX_V1="$STACK_DIR/tests/fixtures/explabs_v1_models.json"
FIX_CAT="$STACK_DIR/tests/fixtures/explabs_catalog"
XL_KEY="xpl_$(printf '%040d' 0 | tr 0 a)"
XL_KEY2="xpl_$(printf '%040d' 0 | tr 0 b)"

# A checkout in $TMP with KEY (default XL_KEY) in .env, plus any more lines.
_xl_env() {
  STACK_DIR="$TMP"; mkdir -p "$TMP/litellm" "$STATE_DIR"
  printf 'EXPLABS_API_KEY=%s\n%s' "${XL_KEY_USE:-$XL_KEY}" "${1:-}" > "$ENV_FILE"
}
# _xl_list CATALOG_DIR V1_JSON -> the cached list as a refresh writes it: the key's ids joined with each one's details
# (here every model the catalog folder has, chosen or not)
_xl_list() {
  local id
  xl_ids < "$2" > "$TMP/ids"; : > "$TMP/det"
  # (by the catalog's slug: a free alias's details are its model's, as a refresh reads them)
  while IFS= read -r id; do id="${id%:free}"; [ ! -r "$1/$id.json" ] || xl_model_tsv "$id" < "$1/$id.json" >> "$TMP/det"; done < "$TMP/ids"
  { printf '# fetched_at: 2026-10-24T00:00:00Z\n'; xl_free_rows "$TMP/ids" < "$TMP/det" | xl_join "$TMP/ids"; } > "$TMP/litellm/explabs-models.tsv"
  xl_key_hash "${XL_KEY_USE:-$XL_KEY}" > "$(xl_key_mark)"
}
# ... and the fixtures' list cached as read with that key.
_xl_cached() { _xl_env "${1:-}"; _xl_list "$FIX_CAT" "$FIX_V1"; }

# curl stub, by address: GET …/v1/models (the key on stdin, curl -K -, which goes to $TMP/stdin) answers MODELS_CODE
# (default 200) with V1_BODY (default the fixture); GET …/api/models/<id> (keyless) answers CATALOG_CODE (default 200)
# with CATALOG_DIR/<id>.json (default the fixtures' folder), 404 when that has none. No answer at all: CURL_FAIL=RC for
# every request, CATALOG_FAIL=RC for the catalog's, SLOW="id …" for those ids (after SLOW_S seconds, default 0) — curl's
# exit code RC: 6 not resolved, 7 not connected (1 means 7), 28 timed out after connecting. Each call's arguments are
# logged (never the key), with "keyed" or "keyless"; -w gets "HTTP-status connect-time", as curl writes them.
_stub_curl() {
  curl() {
    local a prev='' out='' w='' url='' keyed='' code body fail tc=0.051234 id
    for a in "$@"; do [ "$prev" = -o ] && out="$a"; [ "$prev" = -w ] && w=1; [ "$prev$a" = "-K-" ] && keyed=1; prev="$a"; case "$a" in http*) url="$a" ;; esac; done
    echo "curl $([ -n "$keyed" ] && echo keyed || echo keyless) $*" >> "$TMP/calls"
    [ -z "$keyed" ] || cat >> "$TMP/stdin"
    fail="${CURL_FAIL:-}"
    case "$url" in
      */api/models/*)
        id="${url##*/api/models/}"; [ -n "$fail" ] || fail="${CATALOG_FAIL:-}"
        case " ${SLOW:-} " in *" $id "*) fail=28; sleep "${SLOW_S:-0}" ;; esac
        code="${CATALOG_CODE:-200}"; body="${CATALOG_DIR:-$FIX_CAT}/$id.json"
        [ "$code" != 200 ] || [ -r "$body" ] || code=404 ;;
      *) code="${MODELS_CODE:-200}"; body="${V1_BODY:-$FIX_V1}" ;;
    esac
    if [ -n "$fail" ]; then
      [ "$fail" != 1 ] || fail=7; [ "$fail" = 28 ] || tc=0.000000
      [ -z "$w" ] || printf '000 %s' "$tc"; return "$fail"
    fi
    if [ "$code" = 200 ]; then cp "$body" "$out"; else printf '{"error":{"code":"x"}}' > "$out"; fi
    [ -z "$w" ] || printf '%s %s' "$code" "$tc"
  }
}

# _bg_pid -> the pid ./stack up's background refresh recorded ("PID START" in its pid file), or nothing
_bg_pid() { local p=''; read -r p _ < "$(xl_bg_pid_file)" 2>/dev/null || true; printf '%s' "$p"; }

# _assert_no_key TEXT... — not a trace of either key (nor its 40 hex digits) in TEXT
_assert_no_key() {
  local t
  for t in "$@"; do
    assert_not_contains "$t" "$XL_KEY"; assert_not_contains "$t" "$XL_KEY2"
    assert_not_contains "$t" "$(printf '%040d' 0 | tr 0 a)"; assert_not_contains "$t" "aaaaaaaaaaaa"
  done
}

# One model's catalog answer: the details of the deployment the gateway serves it on — the first active rung of its
# default waterfall, else the first active one it can route on its own — and the model's own counts
test_the_catalog_gives_a_model_the_details_of_the_deployment_that_serves_it() {
  local out id
  out="$(for id in qwen3.8-27b gpt-5.1-codex claude-fable-5; do xl_model_tsv "$id" < "$FIX_CAT/$id.json"; done)"
  # id temperature top_p top_k frequency presence logprobs tools structured reasoning sampling-needs-no-reasoning field
  # max_out context in out cache_read cache_write (nano-USD per million tokens)
  # qwen3.8-27b: its waterfall's first rung, Experiential Cloud — not fireworks, listed first but not in the waterfall
  # (it names max_tokens and other prices)
  assert_contains "$out" "$(printf 'qwen3.8-27b\t1\t1\t1\t\t\t0\t1\t0\t1\t\tmax_completion_tokens\t131072\t1000000\t320000000\t2400000000\t40000000\t')"
  # gpt-5.1-codex: its waterfall's one rung is disabled, so the deployment the gateway routes on its own
  assert_contains "$out" "$(printf 'gpt-5.1-codex\t0\t0\t0\t\t\t0\t1\t1\t1\t1\tmax_tokens\t128000\t400000\t1250000000\t10000000000\t')"
  assert_contains "$out" "$(printf 'claude-fable-5\t1\t1\t1\t\t\t0\t1\t0\t0\t0\t\t128000\t')"
  # the rules: the lowest position wins whatever the order; a rung whose deployment is off is passed over; the
  # default_provider_ids form; no active deployment: the counts alone (fail safe)
  local m='"model":{"slug":"x","max_output_tokens":64,"context_window":128}'
  local pa='{"id":"a","status":"active","capabilities":{"supports_tools":false,"chat_max_tokens_field":"max_tokens"}}'
  local pb='{"id":"b","status":"active","routable":true,"capabilities":{"supports_tools":true,"chat_max_tokens_field":"max_completion_tokens"}}'
  local pc='{"id":"c","status":"disabled","routable":true,"capabilities":{"supports_tools":true}}'
  assert_eq "$(printf '{%s,"providers":[%s,%s],"default_waterfall":[{"position":2,"model_provider_id":"b","status":"active"},{"position":0,"model_provider_id":"a","status":"active"}]}' "$m" "$pa" "$pb" | xl_model_tsv x | cut -f1,8,12,13,14)" "$(printf 'x\t0\tmax_tokens\t64\t128')"
  assert_eq "$(printf '{%s,"providers":[%s,%s],"default_waterfall":[{"position":0,"model_provider_id":"c","status":"active"},{"position":1,"model_provider_id":"a","status":"active"}]}' "$m" "$pc" "$pa" | xl_model_tsv x | cut -f8)" 0
  assert_eq "$(printf '{%s,"providers":[%s,%s],"default_provider_ids":["b","a"]}' "$m" "$pa" "$pb" | xl_model_tsv x | cut -f8,12)" "$(printf '1\tmax_completion_tokens')"
  assert_eq "$(printf '{%s,"providers":[%s],"default_waterfall":[{"position":0,"model_provider_id":"c","status":"active"}]}' "$m" "$pc" | xl_model_tsv x | tr '\t' '|')" "x||||||||||||64|128||||"
  assert_eq "$(printf '{"error":"nope"}' | xl_model_tsv x | tr -d '\t')" x
}

# /v1/models is the key's list of ids, never details: the real answer carries id, object, created and owned_by only,
# and even an answer that carried more is read for its ids alone
test_the_keys_list_is_read_for_its_ids_and_nothing_else() {
  assert_eq "$(xl_ids < "$FIX_V1" | tr '\n' ' ')" "chatgpt-image-latest claude-fable-5 deepseek-v4.1-flash deepseek-v4.1-flash:free gpt-5-mini gpt-5.1-codex gpt-latest qwen3.8-27b "
  python3 -I -c 'import json, sys; d = json.load(open(sys.argv[1]))["data"]
assert all(set(m) == {"id", "object", "created", "owned_by"} for m in d), "the fixture is not the real shape"' "$FIX_V1"
  assert_eq "$(printf '{"data":[{"id":"ok-1"},{"id":"bad id"},{"id":"ok-1"},{"id":"a/b"}]}' | xl_ids)" ok-1
  # a details-bearing answer at /v1/models and no catalog: every model fail safe — nothing of /v1/models becomes details
  printf '%s' '{"object":"list","data":[{"id":"qwen3.8-27b","object":"model","supports_temperature":true,"supports_tools":true,"chat_max_tokens_field":"max_completion_tokens"},{"id":"gpt-5-mini","object":"model","supports_tools":true}]}' > "$TMP/v1-details.json"
  assert_eq "$(xl_ids < "$TMP/v1-details.json" | tr '\n' ' ')" "qwen3.8-27b gpt-5-mini "
  _stub_curl; _xl_env 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini
'
  V1_BODY="$TMP/v1-details.json" CATALOG_CODE=503 explabs_refresh 2>/dev/null
  assert_eq "$(xl_selected | cut -f1 | tr '\n' ' ')" "failsafe failsafe "
  assert_eq "$(xl_cached_rows | awk -F'\t' '{ for (i = 2; i <= NF; i++) printf "%s", $i }')" ""   # ids alone
}

# A hostile answer whose deployment and rung sit at index 999999999 (objects, not lists): read in one step, not a loop
# over a billion indices; the CPU limit fails it instead of hanging
test_the_catalog_parser_steps_only_over_the_indices_it_holds() {
  printf '%s' '{"model":{"slug":"x"},"providers":{"999999999":{"id":"p","status":"active","capabilities":{"supports_tools":false}}},"default_waterfall":{"999999999":{"position":0,"model_provider_id":"p","status":"active"}}}' > "$TMP/h.json"
  local out
  out="$( (ulimit -t 5; xl_model_tsv x < "$TMP/h.json") )" || { echo "xl_model_tsv stepped over the indices one by one" >&2; return 1; }
  assert_eq "$(printf '%s\n' "$out" | cut -f1,8 | tr '\t\n' ': ')" "x:0 "
}

# The join: the key's ids decide what is offered, the catalog what each chosen one takes. Only the chosen models the
# key may call are asked for (a model the key may not call is never asked); one the catalog lacks (an organisation's
# own: HTTP 404) runs fail safe, and ./stack status says why although nothing failed
test_the_keys_ids_joined_with_the_catalog() {
  python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1])); v["data"].append({"id": "our-own-model", "object": "model", "created": 0, "owned_by": "org"})
json.dump(v, open(sys.argv[2], "w"))' "$FIX_V1" "$TMP/v1.json"
  mkdir -p "$TMP/cat"; cp "$FIX_CAT"/*.json "$TMP/cat/"; cp "$FIX_CAT/qwen3.8-27b.json" "$TMP/cat/not-for-this-key.json"
  _stub_curl
  _xl_env 'EXPLABS_MODELS=qwen3.8-27b,our-own-model,not-for-this-key,qwen3.8-27b:free
'
  V1_BODY="$TMP/v1.json" CATALOG_DIR="$TMP/cat" explabs_refresh 2> "$TMP/err"
  # (qwen3.8-27b:free: the key lists no such alias — left out, never swapped for the paid one, which is named)
  assert_eq "$(xl_selected | cut -f1,2 | tr '\t\n' ': ')" "details:qwen3.8-27b failsafe:our-own-model "
  assert_contains "$(cat "$TMP/err")" "'not-for-this-key' (EXPLABS_MODELS) is not on your key's model list — left out (the gateway would refuse it)"
  assert_contains "$(cat "$TMP/err")" "'qwen3.8-27b:free' (EXPLABS_MODELS) is not on your key's model list (it has no free alias for it) — left out; your key lists 'qwen3.8-27b' (billed on your credits)"
  # asked: the two the key may call, each once; never the others
  assert_eq "$(grep '^curl keyless ' "$TMP/calls" | sed 's/.*\/api\/models\///' | sort | tr '\n' ' ')" "our-own-model qwen3.8-27b "
  assert_eq "$(xl_cached_rows | cut -f1 | grep -c .)" 9                        # the key's 8 + its own; never not-for-this-key
  assert_eq "$(xl_cached_rows | awk -F'\t' '$2 != ""' | cut -f1)" qwen3.8-27b   # details: the chosen ones alone
  [ ! -e "$(xl_error_file)" ]
  assert_contains "$(explabs_status_line)" "1 without model details (the gateway's public catalog has none for it), so fail safe"
  # not fresh while a chosen model has no details: read again at the next ./stack up or Settings change, not after 12 h
  : > "$TMP/calls"; V1_BODY="$TMP/v1.json" CATALOG_DIR="$TMP/cat" explabs_refresh 720 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" "/v1/models"; assert_contains "$(cat "$TMP/calls")" "/api/models/our-own-model"
  # every chosen model with its details: young enough, no request
  _xl_env 'EXPLABS_MODELS=qwen3.8-27b
'
  : > "$TMP/calls"; V1_BODY="$TMP/v1.json" CATALOG_DIR="$TMP/cat" explabs_refresh 720
  assert_eq "$(cat "$TMP/calls")" ""
}

test_only_what_each_model_takes_is_sent() {
  local y
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini,gpt-5.1-codex,claude-fable-5,chatgpt-image-latest
'
  y="$(explabs_yaml)"
  # qwen3.8-27b takes sampling and tools; no penalties (unknown), no logprobs or structured output; its cap is
  # max_completion_tokens, so max_tokens is left out (the hook renames a max_tokens it gets)
  assert_contains "$y" "$(printf '  - model_name: "xl/qwen3.8-27b"\n    litellm_params:\n      model: "openai/qwen3.8-27b"\n      api_base: "https://api.experientiallabs.ai/v1"\n      api_key: os.environ/EXPLABS_API_KEY\n      drop_params: true\n      additional_drop_params: ["frequency_penalty", "presence_penalty", "logprobs", "top_logprobs", "response_format", "max_tokens"]')"
  assert_contains "$y" "$(printf '      bn_xl: true\n      bn_xl_max_tokens: "max_completion_tokens"')"
  # gpt-5-mini refuses sampling (temperature, top_p, top_k)
  assert_contains "$y" 'additional_drop_params: ["temperature", "top_p", "top_k", "frequency_penalty", "presence_penalty", "logprobs", "top_logprobs", "max_tokens"]'
  # gpt-5.1-codex takes sampling only with reasoning off: none of it; its cap is max_tokens
  assert_contains "$y" 'additional_drop_params: ["temperature", "top_p", "top_k", "frequency_penalty", "presence_penalty", "logprobs", "top_logprobs", "max_completion_tokens"]'
  # claude-fable-5 names no cap field: the cap goes as max_tokens (never dropped: it is a spend safety); no reasoning effort
  assert_contains "$y" "$(printf '      additional_drop_params: ["frequency_penalty", "presence_penalty", "logprobs", "top_logprobs", "response_format", "reasoning_effort", "max_completion_tokens"]')"
  assert_contains "$(printf '%s\n' "$y" | grep -A 16 '"xl/claude-fable-5"$')" 'bn_xl_max_tokens: "max_tokens"'
  # tools unknown in its details (chatgpt-image-latest: supports_tools null): the tools go, as fail safe
  assert_not_contains "$(printf '%s\n' "$y" | grep -A 7 '"xl/chatgpt-image-latest"')" '"tools"'
  # no model is ever sent without a cap field to take one: max_tokens or max_completion_tokens is always left in
  assert_eq "$(printf '%s\n' "$y" | grep additional_drop_params | grep -c '"max_tokens".*"max_completion_tokens"\|"max_completion_tokens".*"max_tokens"')" 0
  # the list price, per token, exact (only a reply without usage.cost is priced with it)
  assert_contains "$y" "$(printf '      input_cost_per_token: 0.00000032\n      output_cost_per_token: 0.0000024\n      cache_read_input_token_cost: 0.00000004\n')"
  _assert_no_key "$y"
}

# Fail safe: the sampling, penalty and logprob parameters, response_format and reasoning_effort never go; tools and the
# cap (as max_tokens) do — a model that cannot take them answers with a clear 400, never a silent chat-only Claude Code
test_without_details_sampling_goes_and_tools_and_the_cap_stay() {
  local y all
  all='["temperature", "top_p", "top_k", "frequency_penalty", "presence_penalty", "logprobs", "top_logprobs", "response_format", "reasoning_effort", "max_completion_tokens"]'
  # no list at all (it could not be read): the default model, fail safe
  _xl_env
  y="$(explabs_yaml)"
  assert_contains "$y" "$(printf '  - model_name: "xl/qwen3.8-27b"')"
  assert_contains "$y" "additional_drop_params: $all"
  assert_contains "$y" 'bn_xl_max_tokens: "max_tokens"'
  assert_not_contains "$y" '"tools"'; assert_not_contains "$y" '"max_tokens",'
  assert_eq "$(xl_selected | cut -f1)" failsafe
  # the awk rule and XL_FAILSAFE_DROPS (the status line's list) are one list
  assert_eq "$all" "[$(printf '"%s", ' $XL_FAILSAFE_DROPS | sed 's/, $//')]"
  # the Code page: tool use not known, so "not tested" (never "chat only": the tools are sent)
  assert_eq "$(explabs_code_rows | cut -f9)" ""
  # a list read with ANOTHER key (another organisation): not this key's, so fail safe too
  _xl_cached; XL_KEY_USE="$XL_KEY2" _xl_env
  assert_eq "$(xl_selected | cut -f1,2)" "$(printf 'failsafe\tqwen3.8-27b')"
  # a model the list names without details
  XL_KEY_USE='' _xl_cached 'EXPLABS_MODELS=gpt-latest
'
  assert_eq "$(xl_selected | cut -f1)" failsafe
  assert_contains "$(explabs_yaml)" "additional_drop_params: $all"
  # every name of the lists is one the hook may drop (lib/litellm-hooks/bn_hooks.py XL_OPTIONAL)
  for p in $XL_OPTIONAL_PARAMS $XL_FAILSAFE_DROPS; do assert_contains "$(cat "$T_ROOT/lib/litellm-hooks/bn_hooks.py")" "\"$p\""; done
}

test_the_allow_list_picks_the_models() {
  # blank: only qwen3.8-27b
  _xl_cached
  assert_eq "$(xl_selected | cut -f2)" qwen3.8-27b
  # a list in its own order, xl/ accepted, each once; an id the key may not call is left out (with a list), and a
  # "<slug>:free" takes its slug's details at $0
  _xl_cached 'EXPLABS_MODELS=xl/gpt-5-mini, deepseek-v4.1-flash,nope,gpt-5-mini,deepseek-v4.1-flash:free,bad id
'
  assert_eq "$(xl_selected | cut -f2 | tr '\n' ' ')" "gpt-5-mini deepseek-v4.1-flash deepseek-v4.1-flash:free "
  assert_eq "$(xl_selected | awk -F'\t' '$2 == "deepseek-v4.1-flash:free" { print $1, $3, $16, $17 }')" "details 1 0 0"
  assert_eq "$(xl_missing | tr '\t\n' ': ')" "nope: "
  assert_contains "$(explabs_yaml)" "$(printf '  - model_name: "xl/deepseek-v4.1-flash:free"\n    litellm_params:\n      model: "openai/deepseek-v4.1-flash:free"')"
  assert_contains "$(explabs_yaml | grep -A 12 'deepseek-v4.1-flash:free"$')" "$(printf '      input_cost_per_token: 0\n      output_cost_per_token: 0\n')"
  # no key: nothing, whatever EXPLABS_MODELS says
  printf 'EXPLABS_MODELS=qwen3.8-27b\n' > "$ENV_FILE"
  assert_eq "$(xl_selected)$(explabs_yaml)$(explabs_code_rows)$(explabs_owui_models)$(explabs_cost_prices_entries)" ""
}

# JON-521: a key whose list names no free alias (the owner's: 317 ids, none ":free"). "<slug>:free" is enabled only
# when the list names it exactly — the gateway answers 403 "The requested model alias is not granted to this identity"
# for one it does not — and it is never swapped for the paid alias: left out, and the alias the list has is named
# (setup's warning, ./stack status and models, and Home and Settings through the portal's file)
test_a_free_alias_the_keys_list_lacks_is_left_out_and_never_swapped() {
  python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1])); v["data"] = [m for m in v["data"] if not m["id"].endswith(":free")]
json.dump(v, open(sys.argv[2], "w"))' "$FIX_V1" "$TMP/nofree.json"
  _xl_env 'EXPLABS_MODELS=deepseek-v4.1-flash:free
'
  _xl_list "$FIX_CAT" "$TMP/nofree.json"
  assert_eq "$(xl_cached_rows | cut -f1 | grep -c ':free$')" 0
  assert_eq "$(xl_selected)" ""                                            # not the free alias, and never the paid one
  assert_eq "$(explabs_yaml)" ""
  assert_eq "$(xl_missing | tr '\t\n' '|;')" "deepseek-v4.1-flash:free|deepseek-v4.1-flash;"
  assert_eq "$(xl_missing_text deepseek-v4.1-flash:free deepseek-v4.1-flash)" \
    "'deepseek-v4.1-flash:free' (EXPLABS_MODELS) is not on your key's model list (it has no free alias for it) — left out; your key lists 'deepseek-v4.1-flash' (billed on your credits): add that one to use it"
  out="$(explabs_status_line)"
  assert_contains "$out" "Experiential Labs: no model"
  assert_contains "$out" "your key lists 'deepseek-v4.1-flash' (billed on your credits)"
  assert_contains "$(explabs_models_section)" "'deepseek-v4.1-flash:free' (EXPLABS_MODELS) is not on your key's model list"
  explabs_write_portal_json
  python3 -I -c 'import json, sys
d = json.load(open(sys.argv[1]))
assert d["models"] == [], d
assert d["missing"] == [{"id": "xl/deepseek-v4.1-flash:free", "alternative": "xl/deepseek-v4.1-flash"}], d' "$TMP/litellm/explabs-models.json"
  # the other way: a slug chosen while the list names only its free alias — left out too, the free alias named
  python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1])); v["data"] = [m for m in v["data"] if m["id"] != "deepseek-v4.1-flash"]
json.dump(v, open(sys.argv[2], "w"))' "$FIX_V1" "$TMP/freeonly.json"
  _xl_env 'EXPLABS_MODELS=deepseek-v4.1-flash,deepseek-v4.1-flash:free
'
  _xl_list "$FIX_CAT" "$TMP/freeonly.json"
  # (the listed free alias keeps its model's details from the catalog, though the key does not list the slug: at $0)
  assert_eq "$(xl_selected | awk -F'\t' '{ print $1, $2, $3, $16, $17 }')" "details deepseek-v4.1-flash:free 1 0 0"
  assert_eq "$(xl_missing | tr '\t\n' '|;')" "deepseek-v4.1-flash|deepseek-v4.1-flash:free;"
  assert_contains "$(xl_missing_text deepseek-v4.1-flash deepseek-v4.1-flash:free)" "your key lists 'deepseek-v4.1-flash:free' (its free alias)"
  # a refresh with such a list: the free alias's details are its slug's (asked once, by the slug)
  _stub_curl
  V1_BODY="$TMP/freeonly.json" explabs_refresh 2> "$TMP/err"
  assert_eq "$(grep '^curl keyless ' "$TMP/calls" | sed 's/.*\/api\/models\///' | tr '\n' ' ')" "deepseek-v4.1-flash "
  assert_eq "$(xl_cached_rows | awk -F'\t' '$1 == "deepseek-v4.1-flash:free" { print $8, $14 }')" "1 1048576"
  assert_contains "$(cat "$TMP/err")" "'deepseek-v4.1-flash' (EXPLABS_MODELS) is not on your key's model list — left out; your key lists 'deepseek-v4.1-flash:free'"
}

# The stand-in gateway (tests/e2e/explabs-mock.py) is exact about aliases as the gateway is: a "mock-nofree-" key's list
# names no free alias and a call on one is refused with the gateway's 403 words; another key's list names
# deepseek-v4.1-flash:free and a call on it is answered (the e2e checks build on both); MOCK_PROMO_ENDED's models get
# the gateway's one-time "free promotion has ended" 402 once, then an answer
test_the_stand_in_gateway_refuses_an_alias_the_keys_list_lacks() {
  command -v python3 >/dev/null 2>&1 || return 77
  mkdir -p "$TMP/m"
  M="$STACK_DIR/tests/e2e/explabs-mock.py" V1="$FIX_V1" CAT="$FIX_CAT" LOG="$TMP/m/reqs.jsonl" python3 -I - <<'PY'
import json, os, socket, subprocess, sys, time, urllib.error, urllib.request
s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
proc = subprocess.Popen([sys.executable, "-I", os.environ["M"], str(port), os.environ["LOG"], os.environ["V1"], os.environ["CAT"]],
                        env={**os.environ, "MOCK_PROMO_ENDED": "gpt-5-mini"})
try:
    base = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try:
            urllib.request.urlopen(base + "/api/models/none", timeout=1)
        except urllib.error.HTTPError:
            break
        except OSError:
            time.sleep(0.1)
    nofree, other = "mock-nofree-" + "0" * 32, "mock-key-" + "1" * 32
    def get(key):
        r = urllib.request.urlopen(urllib.request.Request(base + "/v1/models", headers={"Authorization": f"Bearer {key}"}), timeout=5)
        return [m["id"] for m in json.load(r)["data"]]
    def chat(key, model):
        req = urllib.request.Request(base + "/v1/chat/completions", method="POST", headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                                     data=json.dumps({"model": model, "messages": [{"role": "user", "content": "hi"}]}).encode())
        try:
            return 200, json.load(urllib.request.urlopen(req, timeout=5))
        except urllib.error.HTTPError as e:
            return e.code, json.load(e)
    assert "deepseek-v4.1-flash:free" in get(other) and not [m for m in get(nofree) if m.endswith(":free")], get(nofree)
    code, body = chat(nofree, "deepseek-v4.1-flash:free")
    assert code == 403 and body["error"]["code"] == "model_not_granted", (code, body)
    assert body["error"]["message"].startswith("The requested model alias is not granted to this identity."), body
    assert chat(nofree, "deepseek-v4.1-flash")[0] == 200            # (the paid alias: listed)
    assert chat(other, "deepseek-v4.1-flash:free")[0] == 200        # (a key that lists the free alias)
    assert chat(other, "qwen3.8-27b:free")[0] == 403                # (exactly: never a free alias from its slug)
    # MOCK_PROMO_ENDED: the gateway's one-time 402 for a model whose free promotion ended, then an answer (charged)
    code, body = chat(other, "gpt-5-mini")
    assert code == 402 and body["error"]["message"].startswith("The free promotion for "), (code, body)
    assert "will be charged to your credit balance. Retry to continue." in body["error"]["message"], body
    code, body = chat(other, "gpt-5-mini")
    assert code == 200 and body["usage"]["cost"] > 0, (code, body)
finally:
    proc.terminate(); proc.wait(5)
PY
}

# JON-521: once its free promotion has ended, glm-5.3-uncensored (the paid alias, its catalog entry recorded from the
# gateway's public catalog on 2026-10-26) is priced from its details everywhere — the Code page's and devos-claude's
# rows, Home's and Chat's — never as free: its spend is Actual (LiteLLM books what the gateway reports for each call)
test_a_paid_alias_is_priced_from_its_details_never_free() {
  python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1])); v["data"].append({"id": "glm-5.3-uncensored", "object": "model", "created": 0, "owned_by": "exp"})
json.dump(v, open(sys.argv[2], "w"))' "$FIX_V1" "$TMP/glm.json"
  _xl_env 'EXPLABS_MODELS=glm-5.3-uncensored
'
  _xl_list "$FIX_CAT" "$TMP/glm.json"
  assert_eq "$(xl_selected | awk -F'\t' '{ print $1, $2, $16, $17 }')" "details glm-5.3-uncensored 1400000000 4400000000"
  assert_contains "$(explabs_code_rows)" "$(printf 'xl/glm-5.3-uncensored\tglm-5.3-uncensored\tZ.ai\t1.4\t4.4\t0.26\t\t0\t1\t')"
  assert_contains "$(explabs_yaml)" "$(printf '      input_cost_per_token: 0.0000014\n      output_cost_per_token: 0.0000044\n')"
  assert_contains "$(explabs_cost_prices_entries)" '"xl/glm-5.3-uncensored":{"name":"glm-5.3-uncensored (Experiential Labs)","input_cost_per_token":0.0000014,"output_cost_per_token":0.0000044'
  explabs_write_portal_json
  python3 -I -c 'import json, sys
m = json.load(open(sys.argv[1]))["models"][0]
assert m["id"] == "xl/glm-5.3-uncensored" and m["free"] is False and m["prompt"] == 1.4e-06 and m["completion"] == 4.4e-06, m' "$TMP/litellm/explabs-models.json"
  assert_eq "$(xl_paid_prices | cut -f1,2)" "$(printf 'glm-5.3-uncensored\t0')"
}

test_validators_for_the_key_and_the_models() {
  valid_xl_key "$XL_KEY"; valid_xl_key "test-key-for-the-validator-only"
  ! valid_xl_key '' || return 1; ! valid_xl_key 'short-key' || return 1; ! valid_xl_key "$XL_KEY x" || return 1; ! valid_xl_key "${XL_KEY}\"" || return 1
  ! valid_xl_key "$(printf '%0257d' 0)" || return 1
  valid_xl_models ''; valid_xl_models qwen3.8-27b; valid_xl_models 'xl/qwen3.8-27b,gpt-5-mini,deepseek-v4.1-flash:free'
  ! valid_xl_models 'a,' || return 1; ! valid_xl_models ',a' || return 1; ! valid_xl_models 'a,,b' || return 1; ! valid_xl_models 'a/b' || return 1; ! valid_xl_models '-a' || return 1
  ! valid_xl_models 'a b' || return 1; ! valid_xl_models "a;rm" || return 1
  ! setting_validate EXPLABS_API_KEY 'not a key' || return 1
  assert_eq "$SV_ERR" "EXPLABS_API_KEY must be an Experiential Labs key (20-256 letters, digits, - and _)"
  ! setting_validate EXPLABS_MODELS 'qwen3.8-27b,' || return 1
  assert_contains "$SV_ERR" "EXPLABS_MODELS must be a comma list of the gateway's model ids"
  # the key: a secret nothing shows, changed only from this computer; the models: from anywhere
  assert_eq "$(setting_field EXPLABS_API_KEY 3)/$(setting_field EXPLABS_API_KEY 4)" "S/local"
  assert_eq "$(setting_field EXPLABS_MODELS 3)/$(setting_field EXPLABS_MODELS 4)" "-/edit"
  ! setting_allowed EXPLABS_API_KEY "$XL_KEY" remote || return 1
  assert_contains "$SV_ERR" "can only be changed from the computer running"
  setting_allowed EXPLABS_MODELS gpt-5-mini remote
  assert_eq "$(_settings_mask EXPLABS_API_KEY "$XL_KEY")" "(set)"
}

# The gateway's address: only the test suite (DEVOS_ADE_TESTING=1) can change it; anything but https gets no model
test_only_the_test_suite_can_point_the_key_elsewhere() {
  assert_eq "$(DEVOS_ADE_TEST_EXPLABS_API=http://127.0.0.1:9/v1 _xl_api 2>/dev/null)" "https://api.experientiallabs.ai/v1"
  assert_eq "$(DEVOS_ADE_TESTING=1 DEVOS_ADE_TEST_EXPLABS_API=http://127.0.0.1:9/v1 _xl_api)" "http://127.0.0.1:9/v1"
  assert_eq "$(DEVOS_ADE_TESTING=1 _xl_api)" "https://api.experientiallabs.ai/v1"
  # as test_openrouter's and test_stt's: the variable alone in a shell is ignored, with a warning; unset, nothing said
  local src='. lib/common.sh; . lib/explabs.sh; echo "$EXPLABS_API"' v
  for v in https://t.example http://127.0.0.1:9/v1; do
    assert_eq "$(DEVOS_ADE_TESTING='' DEVOS_ADE_TEST_EXPLABS_API="$v" "$BASH" -c "$src" 2> "$TMP/err")" "https://api.experientiallabs.ai/v1"
    assert_contains "$(cat "$TMP/err")" "DEVOS_ADE_TEST_EXPLABS_API in your shell is ignored: only the test suite (DEVOS_ADE_TESTING=1) may change where the Experiential Labs key goes"
  done
  assert_eq "$(DEVOS_ADE_TESTING=1 DEVOS_ADE_TEST_EXPLABS_API=https://t.example "$BASH" -c "$src" 2> "$TMP/err")/$(cat "$TMP/err")" "https://t.example/"
  assert_eq "$(DEVOS_ADE_TESTING='' "$BASH" -c "$src" 2> "$TMP/err")/$(cat "$TMP/err")" "https://api.experientiallabs.ai/v1/"
  _xl_cached
  local y
  y="$(EXPLABS_API=http://127.0.0.1:9/v1; DEVOS_ADE_TESTING=''; explabs_yaml 2> "$TMP/err")"
  assert_eq "$y" ""
  assert_contains "$(cat "$TMP/err")" "Experiential Labs: http://127.0.0.1:9/v1 is not https — no xl/ model is rendered"
  y="$(EXPLABS_API=http://127.0.0.1:9/v1; DEVOS_ADE_TESTING=1; explabs_yaml)"
  assert_contains "$y" 'api_base: "http://127.0.0.1:9/v1"'
  assert_contains "$(explabs_yaml)" 'api_base: "https://api.experientiallabs.ai/v1"'
}

test_a_malformed_key_is_off_and_never_sent() {
  _stub_curl
  STACK_DIR="$TMP"; mkdir -p "$TMP/litellm"
  printf 'EXPLABS_API_KEY=xpl_has spaces in it\n' > "$ENV_FILE"
  ! explabs_enabled || return 1
  assert_contains "$(xl_key_problem 2>&1)" "EXPLABS_API_KEY in .env is not a valid key"
  explabs_refresh 2>/dev/null
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)$(explabs_yaml)" ""   # no request, no model
}

# Two requests: the key's list with the key (on curl's stdin only), the catalog without it — nothing about you sent there
test_refresh_reads_the_keys_list_with_the_key_and_the_catalog_without() {
  _stub_curl
  _xl_env 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini
'
  explabs_refresh 2> "$TMP/err"
  assert_eq "$(grep -c '^curl keyed ' "$TMP/calls")" 1
  assert_contains "$(grep '^curl keyed ' "$TMP/calls")" "--proto =https"
  assert_contains "$(grep '^curl keyed ' "$TMP/calls")" " https://api.experientiallabs.ai/v1/models"
  # the catalog: keyless, https, one request per chosen model
  assert_eq "$(grep -c '^curl keyless ' "$TMP/calls")" 2
  assert_contains "$(grep '^curl keyless ' "$TMP/calls" | head -n 1)" "--proto =https"
  assert_contains "$(grep '^curl keyless ' "$TMP/calls")" " https://api.experientiallabs.ai/api/models/qwen3.8-27b"
  assert_contains "$(grep '^curl keyless ' "$TMP/calls")" " https://api.experientiallabs.ai/api/models/gpt-5-mini"
  assert_not_contains "$(grep '^curl keyless ' "$TMP/calls")" "Authorization"
  assert_eq "$(grep -c 'Authorization' "$TMP/stdin")" 1                       # one keyed request, the key on its stdin
  assert_contains "$(cat "$TMP/stdin")" "Authorization: Bearer $XL_KEY"     # (curl_auth: the header on curl's stdin)
  _assert_no_key "$(cat "$TMP/calls")" "$(cat "$TMP/err")"
  xl_cache_current
  assert_eq "$(ls -l "$(xl_cache_tsv)" | cut -c1-10)/$(ls -l "$(xl_key_mark)" | cut -c1-10)" "-rw-r--r--/-rw-------"
  _assert_no_key "$(cat "$(xl_cache_tsv)")" "$(cat "$(xl_key_mark)")"
  assert_eq "$(xl_selected | cut -f1,2 | tr '\n' ' ')" "$(printf 'details\tqwen3.8-27b details\tgpt-5-mini ')"
  # young enough: no request at all
  : > "$TMP/calls"; explabs_refresh 720
  assert_eq "$(cat "$TMP/calls")" ""
  # another key in .env: read again, whatever the age
  XL_KEY_USE="$XL_KEY2" _xl_env; explabs_refresh 720 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" "/v1/models"
}

# The chosen models' details are asked for side by side, each within the time the whole refresh has left; past
# XL_MODEL_MAX chosen models the others are not read, and that is said — never as if the catalog had nothing for them
test_the_details_are_read_side_by_side_within_one_deadline() {
  _stub_curl
  _xl_env 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini,claude-fable-5
'
  local t0=$SECONDS
  SLOW="qwen3.8-27b gpt-5-mini claude-fable-5" SLOW_S=2 explabs_refresh 2> "$TMP/err"
  [ $((SECONDS - t0)) -lt 5 ] || { echo "the three were read one after the other ($((SECONDS - t0)) s)" >&2; return 1; }
  # one deadline: the details get what the list left of XL_REFRESH_BUDGET (here all of it, capped at XL_MODEL_TIMEOUT)
  assert_contains "$(grep '/api/models/qwen' "$TMP/calls")" " -m 90 "
  : > "$TMP/calls"; XL_REFRESH_BUDGET=40 explabs_refresh 2>/dev/null
  local m; m="$(grep '/api/models/qwen' "$TMP/calls" | sed 's/.* -m \([0-9]*\) .*/\1/')"
  [ "$m" -le 40 ] && [ "$m" -ge 35 ] || { echo "the details got -m $m of a 40 s budget" >&2; return 1; }
  : > "$TMP/calls"; XL_MODEL_MAX=2 explabs_refresh 2> "$TMP/err"
  assert_eq "$(grep -c '^curl keyless ' "$TMP/calls")" 2
  assert_contains "$(cat "$TMP/err")" "only the first 2 chosen models' details are read: 1 more run fail safe"
  assert_eq "$(xl_selected | cut -f1 | tr '\n' ' ')" "details details failsafe "
  assert_contains "$(explabs_status_line)" "1 without model details (only the first 2 chosen models' details are read: 1 more run fail safe, "
  assert_not_contains "$(explabs_status_line)" "has none"
}

# The key's list read, the catalog not: the models run fail safe with the reason in ./stack status (the key's list is
# taken: an id it lacks is still left out); details read earlier for this key stay instead
test_the_catalog_failing_while_the_keys_list_works_runs_fail_safe() {
  _stub_curl
  _xl_env 'EXPLABS_MODELS=qwen3.8-27b,nope
'
  CATALOG_CODE=503 explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "'nope' (EXPLABS_MODELS) is not on your key's model list — left out"
  assert_contains "$(cat "$TMP/err")" "Experiential Labs: api.experientiallabs.ai answered HTTP 503 for the details of qwen3.8-27b — until the details can be read its models are sent no sampling or penalty parameter"
  assert_eq "$(xl_selected | cut -f1,2 | tr '\t\n' ': ')" "failsafe:qwen3.8-27b "
  local st; st="$(explabs_status_line)"
  assert_contains "$st" "Experiential Labs: 1 model (xl/qwen3.8-27b) — all without model details (api.experientiallabs.ai answered HTTP 503 for the details of qwen3.8-27b, "
  assert_contains "$st" "so fail safe: none of temperature, top_p"
  assert_contains "$(explabs_yaml)" 'bn_xl_max_tokens: "max_tokens"'
  # a later refresh within 12 h is not skipped while that failure stands: details then
  : > "$TMP/calls"; explabs_refresh 720 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" "/api/models/qwen3.8-27b"
  assert_eq "$(xl_selected | cut -f1)" details
  [ ! -e "$(xl_error_file)" ]
  # the catalog fails again: the details read before stay, the status line names the failure
  CATALOG_CODE=500 explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "api.experientiallabs.ai answered HTTP 500 for the details of qwen3.8-27b — keeping the model details read before"
  assert_eq "$(xl_selected | cut -f1)" details
  assert_contains "$(explabs_status_line)" "the model details read before stay (the last refresh failed: api.experientiallabs.ai answered HTTP 500 for the details of qwen3.8-27b)"
  # an answer of the catalog with no model in it
  mkdir -p "$TMP/cat"; printf '{"models":[]}' > "$TMP/cat/qwen3.8-27b.json"
  rm -f "$(xl_cache_tsv)"; CATALOG_DIR="$TMP/cat" explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "api.experientiallabs.ai sent no details for qwen3.8-27b"
  assert_eq "$(xl_selected | cut -f1)" failsafe
}

# The catalog too slow (curl's timeout), the name not resolved, no connection: each said as it is, never "could not
# reach"; a list read before with this key keeps its details. And ./stack up never waits on the catalog while it has a
# list: it reads in the background, and the next ./stack up renders what that brought
test_a_slow_or_unreachable_catalog_says_why_and_up_never_waits_for_it() {
  _stub_curl
  _xl_env
  SLOW=qwen3.8-27b explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "Experiential Labs: timed out after 90 s reading the details of qwen3.8-27b from api.experientiallabs.ai — until the details can be read"
  assert_contains "$(explabs_status_line)" "(timed out after 90 s reading the details of qwen3.8-27b from api.experientiallabs.ai, "
  explabs_refresh 2>/dev/null; assert_eq "$(xl_selected | cut -f1)" details
  # slow again: the details read before stay
  SLOW=qwen3.8-27b explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "timed out after 90 s reading the details of qwen3.8-27b from api.experientiallabs.ai — keeping the model details read before"
  assert_eq "$(xl_selected | cut -f1)" details
  # the key's list: not resolved, not connected, too slow
  CURL_FAIL=6 explabs_refresh 2> "$TMP/err"; assert_contains "$(cat "$TMP/err")" "Experiential Labs: could not resolve api.experientiallabs.ai (DNS) — keeping the model details read"
  CURL_FAIL=7 explabs_refresh 2> "$TMP/err"; assert_contains "$(cat "$TMP/err")" "Experiential Labs: could not connect to api.experientiallabs.ai — keeping"
  CURL_FAIL=28 explabs_refresh 2> "$TMP/err"; assert_contains "$(cat "$TMP/err")" "Experiential Labs: timed out after 30 s reading the model list from api.experientiallabs.ai — keeping"
  assert_eq "$(xl_curl_why 28 0.000000 30 x)" "timed out connecting to api.experientiallabs.ai"
  assert_not_contains "$(cat "$TMP/err")" "could not reach"
  # ./stack up with that list (a failure since: not fresh): no waiting — a background read, the cached models rendered
  render_config() { echo render >> "$TMP/renders"; }
  dc() { echo "dc $*" >> "$TMP/dc"; }
  printf 'model_list:
  - model_name: "xl/qwen3.8-27b"
' > "$TMP/litellm/config.yaml"
  mkdir -p "$TMP/cat"; cp "$FIX_CAT"/*.json "$TMP/cat/"
  sed -i.bak 's/"supports_temperature": true/"supports_temperature": false/' "$TMP/cat/qwen3.8-27b.json"
  local t0=$SECONDS
  CATALOG_DIR="$TMP/cat" SLOW=qwen3.8-27b SLOW_S=3 explabs_up_hook 2> "$TMP/up"
  [ $((SECONDS - t0)) -lt 2 ] || { echo "./stack up waited $((SECONDS - t0)) s on the catalog" >&2; return 1; }
  assert_contains "$(cat "$TMP/up")" "Experiential Labs: reading the model details in the background"
  assert_eq "$XL_UP_CHANGED/$(cat "$TMP/renders" 2>/dev/null)" "0/"
  xl_bg_running
  assert_contains "$(explabs_status_line)" "a refresh is under way in the background"
  # a second ./stack up meanwhile starts no second one
  explabs_up_hook 2> "$TMP/up"; assert_contains "$(cat "$TMP/up")" "the model details are being read already"
  wait "$(_bg_pid)" 2>/dev/null || true
  assert_contains "$(cat "$(xl_bg_log)")" "timed out after 90 s reading the details of qwen3.8-27b"
  # now quick: the background read brings changed details (no temperature), the next ./stack up renders them at once
  CATALOG_DIR="$TMP/cat" XL_BACKGROUND=1 explabs_refresh 2>/dev/null
  [ -e "$(xl_pending_file)" ]; assert_eq "$(cat "$TMP/renders" 2>/dev/null)" ""   # (in the background: nothing rendered)
  explabs_up_hook 2>/dev/null
  assert_eq "$XL_UP_CHANGED/$(cat "$TMP/renders")" "1/render"
  [ ! -e "$(xl_pending_file)" ]
  # an EXPLABS_MODELS edited by hand: the config follows at the next ./stack up, without waiting
  : > "$TMP/renders"; printf 'model_list:
  - model_name: "xl/qwen3.8-27b"
' > "$TMP/litellm/config.yaml"
  printf 'EXPLABS_API_KEY=%s
EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini
' "$XL_KEY" > "$ENV_FILE"
  CATALOG_DIR="$TMP/cat" explabs_up_hook 2>/dev/null
  assert_eq "$XL_UP_CHANGED/$(cat "$TMP/renders")" "1/render"
  wait "$(_bg_pid)" 2>/dev/null || true
}

test_a_failed_refresh_keeps_the_list_or_runs_fail_safe_and_says_so() {
  _stub_curl
  # no list yet, no answer: the models run fail safe, said once, and ./stack status says why
  _xl_env
  CURL_FAIL=1 explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "Experiential Labs: could not connect to api.experientiallabs.ai — until the details can be read its models are sent no sampling or penalty parameter"
  assert_eq "$(xl_selected | cut -f1)" failsafe
  local st; st="$(explabs_status_line)"
  assert_contains "$st" "Experiential Labs: 1 model (xl/qwen3.8-27b) — all without model details (could not connect to api.experientiallabs.ai, "
  assert_contains "$st" "so fail safe: none of temperature, top_p, top_k, frequency_penalty, presence_penalty, logprobs, top_logprobs, response_format, reasoning_effort is sent (tools and the max_tokens cap are)"
  _assert_no_key "$st" "$(cat "$TMP/err")" "$(cat "$(xl_error_file)")"
  assert_eq "$(ls -l "$(xl_error_file)" | cut -c1-10)" "-rw-------"
  # it works again: details, the error gone
  explabs_refresh 2>/dev/null
  assert_eq "$(xl_selected | cut -f1)" details
  [ ! -e "$(xl_error_file)" ]
  assert_contains "$(explabs_status_line)" "Experiential Labs: 1 model (xl/qwen3.8-27b) — model details read "
  # a rejected key: the list read before with it stays (and the status line names the failure)
  MODELS_CODE=401 explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "the gateway rejected the key (HTTP 401) — a new one: https://platform.experientiallabs.ai/settings/api-keys — keeping the model details read"
  assert_eq "$(xl_selected | cut -f1)" details
  assert_contains "$(explabs_status_line)" "the model details read before stay (the last refresh failed: the gateway rejected the key (HTTP 401)"
  # an answer that is no model list
  printf '<html>maintenance</html>' > "$TMP/page"
  V1_BODY="$TMP/page" explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "api.experientiallabs.ai sent no model list"
  # a failure recorded without words: never an empty "()" or ": )" in the status line
  printf '%s\t\n' "$(date +%s)" > "$(xl_error_file)"
  st="$(explabs_status_line)"
  assert_contains "$st" "(the last refresh failed)"; assert_not_contains "$st" "()"; assert_not_contains "$st" ": )"
  # off: no status line
  : > "$ENV_FILE"; assert_eq "$(explabs_status_line)" ""
}

test_a_change_re_renders_litellm_once_and_says_so() {
  _stub_curl
  _xl_env
  render_config() { echo render >> "$TMP/renders"; }
  : > "$TMP/litellm/config.yaml"
  explabs_refresh 2>/dev/null; assert_eq "$XL_CHANGED/$(cat "$TMP/renders")" "1/render"   # fail safe → details
  : > "$TMP/renders"; explabs_refresh 2>/dev/null; assert_eq "$XL_CHANGED/$(cat "$TMP/renders")" "0/"   # nothing new
  # the gateway changed a model's details (no more temperature for qwen3.8-27b): rendered again
  mkdir -p "$TMP/cat"; cp "$FIX_CAT"/*.json "$TMP/cat/"
  sed -i.bak 's/"supports_temperature": true/"supports_temperature": false/' "$TMP/cat/qwen3.8-27b.json"
  CATALOG_DIR="$TMP/cat" explabs_refresh 2>/dev/null; assert_eq "$XL_CHANGED/$(cat "$TMP/renders")" "1/render"
  assert_contains "$(explabs_yaml)" 'additional_drop_params: ["temperature", "frequency_penalty"'
}

test_litellm_config_with_the_gateway_is_valid_yaml_and_holds_no_key() {
  command -v python3 >/dev/null 2>&1 && python3 -I -c 'import yaml' 2>/dev/null || { echo "no PyYAML" >&2; return 77; }
  local cat="$TMP/catalog.tsv" y
  printf 'claude-haiku-5-5\tchat\tbedrock/x\t-\t-\n' > "$cat"
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini
'
  y="$(CATALOG="$cat" PRICES=/dev/null render_litellm_config "" us-east-1 false)"
  printf '%s\n' "$y" > "$TMP/config.yaml"
  litellm_config_safe "$TMP/config.yaml"
  python3 -I -c '
import sys, yaml
c = yaml.safe_load(open(sys.argv[1]))
xl = {m["model_name"]: m for m in c["model_list"] if m["model_name"].startswith("xl/")}
assert sorted(xl) == ["xl/gpt-5-mini", "xl/qwen3.8-27b"], sorted(xl)
q = xl["xl/qwen3.8-27b"]
assert q["litellm_params"]["model"] == "openai/qwen3.8-27b" and q["litellm_params"]["api_base"] == "https://api.experientiallabs.ai/v1"
assert q["litellm_params"]["api_key"] == "os.environ/EXPLABS_API_KEY" and q["litellm_params"]["drop_params"] is True
assert "temperature" not in q["litellm_params"]["additional_drop_params"] and "max_tokens" in q["litellm_params"]["additional_drop_params"]
assert q["model_info"]["bn_xl"] is True and q["model_info"]["input_cost_per_token"] == 3.2e-07
# Claude Code'"'"'s /v1/messages to them on Chat Completions (LiteLLM would take its Responses API for openai/ models)
assert c["litellm_settings"]["use_chat_completions_url_for_anthropic_messages"] is True
' "$TMP/config.yaml"
  _assert_no_key "$y"
  # off: neither the models nor the setting
  : > "$ENV_FILE"
  y="$(CATALOG="$cat" PRICES=/dev/null render_litellm_config "" us-east-1 false)"
  assert_not_contains "$y" "xl/"; assert_not_contains "$y" "use_chat_completions_url_for_anthropic_messages"
}

test_the_code_pages_rows_chats_names_and_the_cost_lines_prices() {
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini,chatgpt-image-latest,deepseek-v4.1-flash:free
'
  local rows
  # id name vendor in out cache_read cache_write (USD per million) free tools max_out context
  rows="$(explabs_code_rows)"
  assert_contains "$rows" "$(printf 'xl/qwen3.8-27b\tqwen3.8-27b\tQwen\t0.32\t2.4\t0.04\t\t0\t1\t131072\t1000000')"
  assert_contains "$rows" "$(printf 'xl/deepseek-v4.1-flash:free\tdeepseek-v4.1-flash:free\tDeepSeek\t0\t0\t\t\t1\t1\t')"
  # the Code page's file: the provider, tool use as its details say (none known: chat only)
  printf 'claude-haiku-5-5\tchat\tbedrock/x\t-\t-\n' > "$TMP/catalog.tsv"
  rows="$(CATALOG="$TMP/catalog.tsv" PRICES=/dev/null CODE_COMPAT=/dev/null CODE_DISPLAY_TSV=/dev/null code_models_rows "")"
  assert_contains "$rows" "$(printf 'xl/qwen3.8-27b\tqwen3.8-27b\tExperiential Labs\tQwen\t0.32\t2.4\t0.04\t-\t0\tuntested\t1\t0\t131072\t1000000\tNot checked with Claude Code here; Experiential Labs lists tool use for it.')"
  assert_contains "$rows" "$(printf 'xl/chatgpt-image-latest\tchatgpt-image-latest\tExperiential Labs\tOpenAI\t5\t32\t-\t-\t0\tuntested\t')"
  assert_contains "$rows" "$(printf 'xl/deepseek-v4.1-flash:free\tdeepseek-v4.1-flash:free\tExperiential Labs\tDeepSeek\t0\t0\t-\t-\t1\t')"
  # Chat: named and tagged as the gateway's; the description says what the list price is
  assert_contains "$(explabs_owui_models)" "$(printf 'xl/qwen3.8-27b\tqwen3.8-27b · Experiential Labs\tExperiential Labs · $0.32 in / $2.40 out per 1M tokens (list price; the gateway bills what each call cost) · 1M context\tExperiential Labs,Qwen')"
  # the cost line: the gateway's own figure for each answer (gateway_cost), these prices only without one
  python3 -I -c 'import json, sys; d = json.loads("{" + sys.argv[1][1:] + "}"); q = d["xl/qwen3.8-27b"]
assert q == {"name": "qwen3.8-27b (Experiential Labs)", "input_cost_per_token": 3.2e-07, "output_cost_per_token": 2.4e-06, "cache_read_input_token_cost": 4e-08, "gateway_cost": True}, q
f = d["xl/deepseek-v4.1-flash:free"]
assert f["input_cost_per_token"] == 0 and f["output_cost_per_token"] == 0, f
# a free tier: its model'"'"'s prices for "≈ … at paid rates" (owui/functions/bedrock_cost.py equivalent_cost)
assert (f["equivalent_input_cost_per_token"], f["equivalent_output_cost_per_token"], f["equivalent_cache_read_input_token_cost"]) == (3e-07, 1.2e-06, 6e-09), f
assert "equivalent_cache_creation_input_token_cost" not in f and not [k for k in q if k.startswith("equivalent_")]' "$(explabs_cost_prices_entries)"
}

# What Equivalent puts on each chosen model's free usage: a free tier at its model's prices (the details the refresh
# read for it), a priced model at its own list price (a promotional $0 call), none when nothing is known
test_paid_prices_are_a_free_tiers_models_and_a_priced_models_own() {
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,deepseek-v4.1-flash:free,gpt-latest,claude-fable-5:free,unknown:free
'
  local out; out="$(xl_paid_prices)"
  assert_contains "$out" "$(printf 'qwen3.8-27b\t0\t0.00000032\t0.0000024\t0.00000004\t')"
  assert_contains "$out" "$(printf 'deepseek-v4.1-flash:free\t1\t0.0000003\t0.0000012\t0.000000006\t')"
  assert_contains "$out" "$(printf 'gpt-latest\t0\t\t\t\t')"
  # (unknown:free: the key's list has no "unknown", so it is left out, as xl_selected leaves it)
  assert_not_contains "$out" "unknown"
  # another key's cached list: nothing known about a free tier's model
  XL_KEY_USE="$XL_KEY2" _xl_env 'EXPLABS_MODELS=deepseek-v4.1-flash:free
'
  assert_eq "$(xl_paid_prices)" "$(printf 'deepseek-v4.1-flash:free\t1\t\t\t\t')"
  : > "$ENV_FILE"; assert_eq "$(xl_paid_prices)" ""
}

# Chat's cost filter gets them with the Bedrock prices (lib/owui.sh cost_prices_json), and loses them with the key
test_chats_cost_filter_prices_them_while_it_is_on() {
  _xl_cached
  printf 'claude-haiku-5-5\tchat\tbedrock/x\t-\t-\n' > "$TMP/catalog.tsv"
  printf 'claude-haiku-5-5\t1\t5\t-\t-\t-\t-\n' > "$TMP/prices.tsv"
  local j; j="$(CATALOG="$TMP/catalog.tsv" PRICES="$TMP/prices.tsv" cost_prices_json)"
  python3 -I -c 'import json, sys; d = json.loads(sys.argv[1]); assert d["xl/qwen3.8-27b"]["gateway_cost"] is True and "claude-haiku-5-5" in d, d' "$j"
  _assert_no_key "$j"
  : > "$ENV_FILE"
  assert_not_contains "$(CATALOG="$TMP/catalog.tsv" PRICES="$TMP/prices.tsv" cost_prices_json)" "xl/"
}

test_the_portal_gets_the_models_and_never_the_key() {
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,gpt-latest,deepseek-v4.1-flash:free
'
  explabs_write_portal_json
  local f; f="$(xl_cache_json)"
  assert_eq "$(ls -l "$f" | cut -c1-10)" "-rw-r--r--"
  python3 -I -c 'import json, sys; d = json.load(open(sys.argv[1]))
assert d["details"] is True and d["fetched_at"] == "2026-10-24T00:00:00Z" and d["error"] is None
assert [m["id"] for m in d["models"]] == ["xl/qwen3.8-27b", "xl/gpt-latest", "xl/deepseek-v4.1-flash:free"]
assert d["models"][0] == {"id": "xl/qwen3.8-27b", "name": "qwen3.8-27b", "vendor": "Qwen", "prompt": 3.2e-07, "completion": 2.4e-06, "context_length": 1000000, "free": False, "failsafe": False,
                          "paid": {"prompt": 3.2e-07, "completion": 2.4e-06, "cache_read": 4e-08, "cache_write": None}}
assert d["models"][1]["failsafe"] is True and d["models"][1]["prompt"] is None and d["models"][1]["paid"] is None
# a free tier: $0, and its model'"'"'s prices for Home'"'"'s Equivalent view
m = d["models"][2]
assert (m["prompt"], m["completion"], m["free"]) == (0, 0, True), m
assert m["paid"] == {"prompt": 3e-07, "completion": 1.2e-06, "cache_read": 6e-09, "cache_write": None}, m' "$f"
  _assert_no_key "$(cat "$f")"
  : > "$ENV_FILE"; explabs_write_portal_json; [ ! -e "$f" ]   # off: gone
}

test_the_shells_explabs_variables_never_reach_compose() {
  EXPLABS_API_KEY="$XL_KEY" EXPLABS_MODELS=gpt-5-mini
  export EXPLABS_API_KEY EXPLABS_MODELS
  docker() { env | grep '^EXPLABS_' || true; }
  assert_eq "$(dc config)" ""
}

test_costs_status_and_summary_lines() {
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,deepseek-v4.1-flash:free,gpt-latest
'
  local out
  out="$(LITELLM_MASTER_KEY='' explabs_costs_section)"
  assert_contains "$out" "  xl/qwen3.8-27b                       list price \$0.32 in / \$2.40 out per 1M tokens"
  assert_contains "$out" "  xl/deepseek-v4.1-flash:free          free"
  assert_contains "$out" "  xl/gpt-latest                        price unknown"
  assert_contains "$out" "On your own provider key (BYOK) the provider bills you and the gateway charges \$0: such calls count \$0 here,"
  assert_contains "$out" "and Equivalent does not price them either (that provider bills them)."
  assert_not_contains "$out" "usage "   # before the first setup: no LiteLLM to ask
  assert_contains "$(explabs_summary_line)" "Experiential Labs 3 models (xl/qwen3.8-27b, xl/deepseek-v4.1-flash:free, xl/gpt-latest)"
  assert_contains "$(explabs_models_section)" "./stack config set EXPLABS_MODELS"
  _assert_no_key "$out" "$(explabs_summary_line)" "$(explabs_models_section)" "$(explabs_status_line)"
  : > "$ENV_FILE"
  assert_contains "$(explabs_costs_section)" "Experiential Labs: off — ./stack config set EXPLABS_API_KEY"
  assert_eq "$(explabs_summary_line)$(explabs_models_section)" ""
}

# ./stack costs: the xl/… models' usage in the last 30 days, from LiteLLM's daily activity — free tiers at $0 actual
# with what they would have cost at their models' prices; the Equivalent line says what that figure is
XL_ACTIVITY='{"results":[{"date":"TODAY","breakdown":{"model_groups":{
 "xl/deepseek-v4.1-flash:free":{"metrics":{"spend":0.0,"prompt_tokens":20000,"completion_tokens":2000,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"api_requests":11,"failed_requests":1},"api_key_breakdown":{}},
 "xl/qwen3.8-27b":{"metrics":{"spend":0.0015,"prompt_tokens":3000,"completion_tokens":300,"api_requests":3,"failed_requests":0}},
 "xl/old:free":{"metrics":{"spend":0.0,"prompt_tokens":80,"completion_tokens":20,"api_requests":2,"failed_requests":0}},
 "or/a/b:free":{"metrics":{"spend":0.0,"prompt_tokens":5,"completion_tokens":5,"api_requests":1,"failed_requests":0}},
 "claude-haiku-5-5":{"metrics":{"spend":0.5,"prompt_tokens":9000,"completion_tokens":900,"api_requests":9,"failed_requests":0}}}}}]}'

test_costs_show_free_tier_usage_at_zero_and_what_it_would_have_cost() {
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,deepseek-v4.1-flash:free
LITELLM_MASTER_KEY=sk-master
LITELLM_PORT=9
'
  local today out; today="$(date -u +%Y-%m-%d)"
  litellm_api() { echo "$1 $2" >> "$TMP/calls"; printf '%s' "${XL_ACTIVITY//TODAY/$today}" > "$4"; echo 200; }
  # 10 of 11 answered: 10/11 of the 20,000 prompt tokens count (18,182), at deepseek-v4.1-flash's prices
  # (0.30/1.20 per 1M): 18182*0.0000003 + 2000*0.0000012 = 0.0078546; old:free (no longer chosen): no paid version
  assert_eq "$(xl_paid_prices > "$TMP/p"; printf '%s' "${XL_ACTIVITY//TODAY/$today}" | or_json_flatten | xl_usage_totals "$TMP/p")" \
    "$(printf '12\t20282\t0.0078546000\t2\t3\t3300\t0.0015000000')"
  out="$(explabs_costs_section)"
  assert_contains "$out" '  free      12 requests, 20,282 tokens — $0 actual (≈ $0.0079 at paid rates)   (free tiers, last 30 days)'
  assert_contains "$out" '  paid      3 requests, 3,300 tokens — $0.0015   (last 30 days)'
  assert_contains "$(cat "$TMP/calls")" "GET /user/daily/activity/aggregated?start_date="
  _assert_no_key "$out"
  litellm_api() { echo 000; }
  assert_contains "$(explabs_costs_section)" "  usage     unavailable — LiteLLM did not answer"
  litellm_api() { printf '{"results":[]}' > "$4"; echo 200; }
  assert_contains "$(explabs_costs_section)" "  free      none   (free tiers, last 30 days)"
  # the whole of ./stack costs: the Equivalent line, as Home words it, while either provider is on — and not without
  PRICES="$STACK_DIR/tests/fixtures/prices.tsv"; CATALOG="$STACK_DIR/tests/fixtures/catalog.tsv"
  key_info() { printf '{"info":{"spend":1.0,"max_budget":50.0}}'; }
  out="$(TODAY=2026-01-02 cmd_costs 2>&1)"
  assert_contains "$out" "Equivalent: what the same usage would have cost with no free tiers: free OpenRouter and Experiential Labs models priced at their paid versions. Everything else is already at its real price."
  printf 'LITELLM_PORT=9\n' > "$ENV_FILE"
  assert_not_contains "$(TODAY=2026-01-02 cmd_costs 2>&1)" "Equivalent:"
  # Home says the same, word for word
  assert_contains "$(cat "$T_ROOT/portal/portal/static/app.js")" "$COST_EQUIVALENT_TEXT"
}

test_setup_adds_the_paste_in_lines_once() {
  STACK_DIR="$TMP"
  printf 'POSTGRES_PASSWORD=p\n' > "$ENV_FILE"
  setup_explabs 2>/dev/null
  assert_eq "$(grep -c '^EXPLABS_API_KEY=$' "$ENV_FILE")/$(grep -c '^EXPLABS_MODELS=$' "$ENV_FILE")" "1/1"
  assert_contains "$(cat "$ENV_FILE")" "./stack config set EXPLABS_API_KEY asks for the key"
  setup_explabs 2>/dev/null
  assert_eq "$(grep -c '^EXPLABS_API_KEY=' "$ENV_FILE")" 1
  # .env.example has them for new installs
  assert_eq "$(grep -c '^EXPLABS_API_KEY=$' "$T_ROOT/.env.example")/$(grep -c '^EXPLABS_MODELS=$' "$T_ROOT/.env.example")" "1/1"
}

test_up_renders_again_when_the_key_was_removed_by_hand() {
  STACK_DIR="$TMP"; mkdir -p "$TMP/litellm"
  : > "$ENV_FILE"
  printf 'model_list:\n  - model_name: "xl/qwen3.8-27b"\n' > "$TMP/litellm/config.yaml"
  render_config() { echo render >> "$TMP/calls"; }
  dc() { echo "dc $*" >> "$TMP/calls"; [ "$*" != "ps -q litellm" ] || echo abc; }
  explabs_up_hook 2>/dev/null
  assert_eq "$XL_UP_CHANGED" 1
  assert_contains "$(cat "$TMP/calls")" "render"
  assert_contains "$(cat "$TMP/calls")" "dc up -d --no-deps --force-recreate litellm"
  # no key and nothing of it in the config: nothing at all
  : > "$TMP/calls"; printf 'model_list: []\n' > "$TMP/litellm/config.yaml"
  explabs_up_hook; assert_eq "$(cat "$TMP/calls")/$XL_UP_CHANGED" "/0"
}

# LiteLLM's hook (lib/litellm-hooks/bn_hooks.py), with a stand-in for LiteLLM's CustomLogger: the output cap under the
# field the model takes (in extra_body) and the parameters its details refuse left out — only for the gateway's models, only on their
# Chat Completions calls; the cost LiteLLM books is the gateway's (usage.cost), $0 on your own provider key
_hook() {
  command -v python3 >/dev/null 2>&1 || return 77
  mkdir -p "$TMP/h/litellm/integrations"
  printf '' > "$TMP/h/litellm/__init__.py"; printf '' > "$TMP/h/litellm/integrations/__init__.py"
  printf 'class CustomLogger:\n    pass\n' > "$TMP/h/litellm/integrations/custom_logger.py"
  # LiteLLM's check of whether a call goes to the Responses API, as 1.105.0 answers it for a GPT-5.4-or-later name:
  # function tools with a reasoning effort (here: names starting gpt-5.5)
  printf '%s\n' 'def responses_api_bridge_check(model, custom_llm_provider, tools=None, reasoning_effort=None, api_base=None, **kw):' \
    '    go = model.startswith("gpt-5.5") and bool(tools) and reasoning_effort not in (None, "none")' \
    '    return {"mode": "responses" if go else "chat"}, model' > "$TMP/h/litellm/main.py"
  cp "$STACK_DIR/lib/litellm-hooks/bn_hooks.py" "$TMP/h/bn_hooks.py"
}

# JON-521: the gateway's 403 for a model the key may not use ("The requested model alias is not granted to this
# identity") reaches the caller as a 400 invalid_request_error in plain words — Claude Code shows a model error, not an
# expired sign-in ("Please run /login") — changed in place, as /v1/messages reads the exception itself; a real auth
# failure (401, or a 403 that says something else), another provider's 403 and other errors stay as they came
test_litellm_hook_turns_the_gateways_not_granted_into_a_model_error() {
  _hook || return $?
  PYTHONPATH="$TMP/h" python3 -c '
import asyncio, bn_hooks as h
class PermissionDeniedError(Exception):
    def __init__(self, message, status_code=403):
        super().__init__(message); self.message = message; self.status_code = status_code; self.type = None; self.code = "model_not_granted"
said = "litellm.PermissionDeniedError: OpenAIException - {\"error\":{\"message\":\"The requested model alias is not granted to this identity. GET /v1/models lists the model aliases available to this key.\",\"code\":\"model_not_granted\"}}"
fail = lambda req, e: asyncio.run(h.proxy_handler_instance.async_post_call_failure_hook(req, e, None))
e = PermissionDeniedError(said)
assert fail({"model": "xl/glm-5.3-uncensored:free", "messages": []}, e) is None   # (in place: /v1/messages reads e)
assert (e.status_code, e.type) == (400, "invalid_request_error"), vars(e)
assert e.message.startswith("Your Experiential Labs key isn\x27t allowed to use this model (xl/glm-5.3-uncensored:free)"), e.message
assert "/login" not in e.message and str(e) == e.message
# by model_info too (a request whose group name says nothing)
e = PermissionDeniedError("model \x27x\x27 is not granted to this organization")
fail({"model": "alias", "litellm_metadata": {"model_info": {"bn_xl": True}}}, e)
assert e.status_code == 400 and "(alias)" in e.message, e.message
# stays: a key the gateway rejects (401; a 403 that says nothing of a grant), another provider, another error
for req, e in (({"model": "xl/qwen3.8-27b"}, PermissionDeniedError("invalid_key: the key was revoked", 401)),
               ({"model": "xl/qwen3.8-27b"}, PermissionDeniedError("forbidden: your organization is suspended")),
               ({"model": "or/a/b"}, PermissionDeniedError(said)),
               ({"model": "xl/qwen3.8-27b"}, PermissionDeniedError(said, 500)), ("junk", PermissionDeniedError(said)), ({"model": "xl/x"}, ValueError("x"))):
    before = (getattr(e, "status_code", None), getattr(e, "message", None))
    assert fail(req, e) is None and (getattr(e, "status_code", None), getattr(e, "message", None)) == before, (req, vars(e))
'
}

# JON-521: the gateway's one-time 402 when a model's free promotion has ended ("… requests will be charged to your credit
# balance. Retry to continue."): a 400 invalid_request_error in plain words, naming the model — sending again agrees to the
# charge, so nothing in between may try again by itself (a 402 LiteLLM's router raises at once; Claude Code retries no
# 400) —; any other 402 (no credits) and another provider's stay as they came
test_litellm_hook_says_a_promotion_ended_and_leaves_the_resend_to_you() {
  _hook || return $?
  PYTHONPATH="$TMP/h" python3 -c '
import asyncio, bn_hooks as h
class APIError(Exception):
    def __init__(self, message, status_code=402):
        super().__init__(message); self.message = message; self.status_code = status_code; self.type = None
said = "litellm.APIError: APIError: OpenAIException - The free promotion for GLM-5.3 Uncensored has ended. This one-time notice is to let you know that if you keep using this model, requests will be charged to your credit balance. Retry to continue."
fail = lambda req, e: asyncio.run(h.proxy_handler_instance.async_post_call_failure_hook(req, e, None))
e = APIError(said)
assert fail({"model": "xl/glm-5.3-uncensored"}, e) is None
assert (e.status_code, e.type) == (400, "invalid_request_error"), vars(e)
assert e.message == ("Experiential Labs: the free promotion for GLM-5.3 Uncensored has ended. From now on its requests are charged "
                     "to your Experiential Labs credits. Send your message again to continue, or pick another model."), e.message
# no name in what the gateway said: the model by its id
e = APIError("402: one-time notice: if you keep using this model, requests will be charged to your credit balance")
fail({"model": "xl/glm-5.3-uncensored"}, e)
assert "the free promotion for xl/glm-5.3-uncensored has ended" in e.message, e.message
# a name the gateway words oddly is not taken over: the id instead
e = APIError("The free promotion for <b>x</b>\nenter a code has ended. one-time notice")
fail({"model": "xl/a"}, e)
assert "for xl/a has ended" in e.message, e.message
for req, e in (({"model": "xl/glm-5.3-uncensored"}, APIError("insufficient credits: top up at the dashboard")),
               ({"model": "or/z-ai/glm"}, APIError(said)), ({"model": "xl/glm-5.3-uncensored"}, APIError(said, 429))):
    before = (e.status_code, e.message)
    fail(req, e)
    assert (e.status_code, e.message) == before, vars(e)
'
}

test_litellm_hook_sends_each_gateway_model_only_what_it_takes() {
  _hook || return $?
  PYTHONPATH="$TMP/h" python3 -c '
import asyncio, copy, enum, bn_hooks as h
class CallTypes(enum.Enum):
    acompletion = "acompletion"
    anthropic_messages = "anthropic_messages"
run = lambda kw, ct=CallTypes.acompletion: asyncio.run(h.proxy_handler_instance.async_pre_call_deployment_hook(kw, ct))
mi = {"bn_xl": True, "bn_xl_max_tokens": "max_completion_tokens"}
drops = ["frequency_penalty", "logprobs", "top_logprobs", "response_format", "max_tokens", "messages", "model"]
kw = {"model": "openai/qwen3.8-27b", "messages": [{"role": "user", "content": "hi"}], "model_info": mi, "additional_drop_params": drops,
      "max_tokens": 32000, "temperature": 0.3, "frequency_penalty": 0.5, "logprobs": True, "extra_body": {"top_logprobs": 2, "keep": 1}}
out = run(copy.deepcopy(kw))
# the cap under its field, in extra_body (LiteLLM renames a top-level max_tokens for o-series and GPT-5 names)
assert "max_tokens" not in out and "max_completion_tokens" not in out, out
assert out["temperature"] == 0.3 and "frequency_penalty" not in out and "logprobs" not in out, out
assert out["extra_body"] == {"keep": 1, "max_completion_tokens": 32000}, out          # extra_body dropped from too
assert out["messages"] == kw["messages"] and out["model"] == kw["model"], out          # never anything but XL_OPTIONAL
# a cap already under its field wins; the other way round for a max_tokens model (o4-mini, gpt-5.1-codex)
assert run({**copy.deepcopy(kw), "max_completion_tokens": 100})["extra_body"]["max_completion_tokens"] == 100
mi_mt = {"bn_xl": True, "bn_xl_max_tokens": "max_tokens"}
mt = run({"model": "openai/o4-mini", "model_info": mi_mt, "max_completion_tokens": 50})
assert mt == {"model": "openai/o4-mini", "model_info": mi_mt, "extra_body": {"max_tokens": 50}}, mt
assert run({"model": "openai/o4-mini", "model_info": mi_mt, "max_tokens": 7, "extra_body": None})["extra_body"] == {"max_tokens": 7}
# no cap asked: none added
assert run({"model": "openai/x", "model_info": mi_mt}) == {"model": "openai/x", "model_info": mi_mt}
# anything failing here: the request exactly as it came, its cap where it was
class Odd(dict):
    def keys(self): raise RuntimeError("odd")
odd = {"model": "openai/x", "model_info": mi_mt, "max_tokens": 9, "additional_drop_params": ["top_k"], "extra_body": Odd(a=1)}
assert run(odd) is odd and odd["max_tokens"] == 9 and "max_tokens" not in odd["extra_body"], odd
# not on LiteLLM'"'"'s own anthropic_messages call (it needs Anthropic'"'"'s max_tokens), nor for another model, nor odd shapes
assert run(copy.deepcopy(kw), CallTypes.anthropic_messages) == kw
other = {"model": "bedrock/x", "model_info": {"id": "1"}, "max_tokens": 9, "temperature": 1, "additional_drop_params": ["temperature"]}
assert run(copy.deepcopy(other)) == other
for odd in ({"model_info": "x"}, {"model_info": {"bn_xl": "yes"}, "max_tokens": 1}, {"model_info": {"bn_xl": True}, "additional_drop_params": "max_tokens", "max_tokens": 1}):
    assert run(copy.deepcopy(odd)) == odd, odd
assert run(None) is None and run(["x"]) == ["x"]
'
}

# Claude Code with extended thinking on: LiteLLM renames the model openai/responses/<id> (for OpenAI's Responses API)
# and shapes reasoning_effort for it; the gateway gets the id it knows, on Chat Completions, and a plain effort
test_litellm_hook_keeps_a_thinking_request_on_the_models_own_id() {
  _hook || return $?
  PYTHONPATH="$TMP/h" python3 -c '
import asyncio, copy, enum, bn_hooks as h
class CallTypes(enum.Enum):
    acompletion = "acompletion"
run = lambda kw: asyncio.run(h.proxy_handler_instance.async_pre_call_deployment_hook(kw, CallTypes.acompletion))
mi = {"bn_xl": True, "bn_xl_max_tokens": "max_tokens"}
out = run({"model": "openai/responses/claude-fable-5", "model_info": mi, "reasoning_effort": {"effort": "high", "summary": "detailed"}})
assert out["model"] == "openai/claude-fable-5" and out["reasoning_effort"] == "high", out
assert run({"model": "responses/gemini-3.7-flash", "custom_llm_provider": "openai", "model_info": mi})["model"] == "gemini-3.7-flash"
out = run({"model": "openai/responses/claude-fable-5", "model_info": mi, "reasoning_effort": {"summary": "auto"}})
assert "reasoning_effort" not in out, out                                               # no effort in it: none sent
# a plain id, an effort already plain, an id holding "responses/" elsewhere: as they came
for kw in ({"model": "openai/claude-fable-5", "model_info": mi, "reasoning_effort": "low"},
           {"model": "openai/acme/responses/x", "model_info": mi, "reasoning_effort": {"effort": "low"}}):
    assert run(copy.deepcopy(kw)) == kw, kw
# another deployment (OpenAI itself, were there one): LiteLLM'"'"'s rule stands
other = {"model": "openai/responses/gpt-5", "model_info": {"id": "1"}, "reasoning_effort": {"effort": "high"}}
assert run(copy.deepcopy(other)) == other
'
}

# A call LiteLLM moves to the Responses API after the hook (GPT-5.4 and later with a reasoning effort and function tools:
# its responses_api_bridge_check) leaves extra_body behind: there the cap stays at the top level, under the model's own
# field (LiteLLM sends it as max_output_tokens). Without that check, or when it fails: the same — never a lost cap
test_litellm_hook_keeps_the_cap_on_calls_litellm_moves_to_the_responses_api() {
  _hook || return $?
  local py='
import asyncio, enum, sys, bn_hooks as h
class CallTypes(enum.Enum):
    acompletion = "acompletion"
run = lambda kw: asyncio.run(h.proxy_handler_instance.async_pre_call_deployment_hook(kw, CallTypes.acompletion))
mi = {"bn_xl": True, "bn_xl_max_tokens": "max_completion_tokens"}
T = [{"type": "function", "function": {"name": "f", "parameters": {"type": "object"}}}]
moved = {"model": "openai/gpt-5.5", "model_info": mi, "max_tokens": 32000, "tools": T, "reasoning_effort": "high", "additional_drop_params": ["max_tokens"]}
chat = {"model": "openai/gpt-5.5", "model_info": mi, "max_tokens": 300, "tools": T}
out = run(moved)
assert out["max_completion_tokens"] == 32000 and "max_tokens" not in out and "extra_body" not in out, out
out = run(chat)
if sys.argv[1] == "check":
    assert out["extra_body"] == {"max_completion_tokens": 300} and "max_completion_tokens" not in out, out
else:   # no check to ask: at the top level, under its field
    assert out["max_completion_tokens"] == 300 and "extra_body" not in out, out
'
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TMP/h" python3 -c "$py" check
  rm -f "$TMP/h/litellm/main.py"; PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TMP/h" python3 -c "$py" none
  printf 'def responses_api_bridge_check(**kw):\n    raise RuntimeError("changed")\n' > "$TMP/h/litellm/main.py"
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TMP/h" python3 -c "$py" none
}

# Claude Code's second message after a model's reasoning: it replays the earlier answer with its thinking, and LiteLLM's
# /v1/messages translation puts that in thinking_blocks (and tool calls' provider_specific_fields), which the gateway's
# Chat Completions refuses with a 400 ("Invalid value for 'messages.3.thinking_blocks'"). The gateway gets the history
# without them, the thinking as reasoning_content; a call LiteLLM moves to the Responses API keeps them (it makes
# reasoning items of them); another deployment's call is never touched.
test_litellm_hook_sends_the_gateway_a_replayed_history_without_litellms_own_fields() {
  _hook || return $?
  local py='
import asyncio, copy, enum, json, sys, bn_hooks as h
class CallTypes(enum.Enum):
    acompletion = "acompletion"
run = lambda kw: asyncio.run(h.proxy_handler_instance.async_pre_call_deployment_hook(kw, CallTypes.acompletion))
mi = {"bn_xl": True, "bn_xl_max_tokens": "max_completion_tokens"}
sig = "litellm_encrypted_reasoning:" + "x" * 40
history = [
    {"role": "system", "content": "be brief"},
    {"role": "user", "content": "first question"},
    # as LiteLLM 1.105.0 translates an answer that had thinking: thinking_blocks, and reasoning_content from them
    {"role": "assistant", "content": "first answer", "reasoning_content": "Thought about it",
     "thinking_blocks": [{"type": "thinking", "thinking": "Thought about it", "signature": "sig-1"}]},
    {"role": "user", "content": [{"type": "text", "text": "second", "cache_control": {"type": "ephemeral"}}]},
    # thinking alone (no reasoning_content), a redacted block, and a tool call with a provider'"'"'s fields
    {"role": "assistant", "content": None, "thinking_blocks": [{"type": "redacted_thinking", "data": "opaque"},
        {"type": "thinking", "thinking": "Step one", "signature": sig}, {"type": "thinking", "thinking": "Step two"}],
     "provider_specific_fields": {"refusal": None},
     "tool_calls": [{"id": "c1", "type": "function", "provider_specific_fields": {"a": 1},
                     "function": {"name": "Read", "arguments": "{}", "provider_specific_fields": {"thought_signature": "t"}}}]},
    {"role": "tool", "tool_call_id": "c1", "content": "file"},
    {"role": "assistant", "content": "no thinking here", "thinking_blocks": None},
    {"role": "user", "content": "third"},
]
kw = {"model": "openai/glm-5.3-uncensored:free", "model_info": mi, "messages": copy.deepcopy(history), "max_tokens": 9}
out = run(kw)
m = out["messages"]
flat = json.dumps(m)
assert "thinking_blocks" not in flat and "provider_specific_fields" not in flat, flat
assert m[2] == {"role": "assistant", "content": "first answer", "reasoning_content": "Thought about it"}, m[2]
assert m[4]["reasoning_content"] == "Step one\nStep two", m[4]                    # (a redacted block has no text)
assert m[4]["tool_calls"] == [{"id": "c1", "type": "function", "function": {"name": "Read", "arguments": "{}"}}], m[4]
assert m[6] == {"role": "assistant", "content": "no thinking here"}, m[6]
for i in (0, 1, 3, 5, 7):                                                            # the rest exactly as it came
    assert m[i] == history[i], (i, m[i])
assert kw["messages"] == history, "the hook changed the messages it was given"      # (a copy: never in place)
if sys.argv[1] == "check":
    # a call LiteLLM moves to the Responses API: LiteLLM makes reasoning items of thinking_blocks there
    T = [{"type": "function", "function": {"name": "f", "parameters": {"type": "object"}}}]
    moved = {"model": "openai/gpt-5.5", "model_info": mi, "messages": copy.deepcopy(history), "tools": T, "reasoning_effort": "high"}
    assert run(moved)["messages"] == history
# another deployment: as it came
other = {"model": "openai/x", "model_info": {"id": "1"}, "messages": copy.deepcopy(history)}
assert run(other)["messages"] == history
'
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TMP/h" python3 -c "$py" check
  # without LiteLLM's check, or when it fails: cleaned (a Chat Completions history is never refused)
  rm -f "$TMP/h/litellm/main.py"; PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TMP/h" python3 -c "$py" none
  printf 'def responses_api_bridge_check(**kw):\n    raise RuntimeError("changed")\n' > "$TMP/h/litellm/main.py"
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TMP/h" python3 -c "$py" none
}

test_litellm_hook_books_the_cost_the_gateway_reported() {
  _hook || return $?
  PYTHONPATH="$TMP/h" python3 -c '
import asyncio, math, bn_hooks as h
class Usage:
    def __init__(self, **kw): self.__dict__.update(kw)
class Resp:
    def __init__(self, usage, hidden=None): self.usage = usage; self._hidden_params = {} if hidden is None else hidden
xl = {"model": "openai/qwen3.8-27b", "model_info": {"bn_xl": True}}
post = lambda req, r: asyncio.run(h.proxy_handler_instance.async_post_call_success_deployment_hook(req, r, None))
H = "llm_provider-x-litellm-response-cost"
r = post(xl, Resp(Usage(prompt_tokens=58, completion_tokens=48, cost=0.00013376, is_byok=False), {"additional_headers": {"llm_provider-x-gateway-provider": "experiential_cloud"}}))
assert r._hidden_params["additional_headers"] == {"llm_provider-x-gateway-provider": "experiential_cloud", H: 0.00013376}, r._hidden_params
# your own provider key: $0, whatever cost says
assert post(xl, Resp(Usage(cost=0.002, is_byok=True)))._hidden_params["additional_headers"][H] == 0.0
# a usage dict works too
assert post(xl, Resp({"cost": 0.5}))._hidden_params["additional_headers"][H] == 0.5
# no figure, or not a usable one: nothing booked here (LiteLLM prices it from the config)
for u in (Usage(), Usage(cost=None), Usage(cost="0.1"), Usage(cost=True), Usage(cost=-1), Usage(cost=math.inf), Usage(cost=float("nan")), None):
    assert "additional_headers" not in post(xl, Resp(u))._hidden_params, u
# another model: never
assert post({"model": "bedrock/x", "model_info": {}}, Resp(Usage(cost=1.0)))._hidden_params == {}
# odd shapes: unchanged, never an error
class NoHidden: usage = Usage(cost=1.0)
assert isinstance(post(xl, NoHidden()), NoHidden)
assert post(None, Resp(Usage(cost=1.0)))._hidden_params == {}
assert post(xl, None) is None
'
}

# Open WebUI: names "<id> · Experiential Labs", tags Experiential Labs and the vendor; a name or tag of your own stays;
# its own entries that are no longer offered go (also once the key went), OpenRouter's and yours are never touched
test_open_webui_names_tags_and_cleans_up_only_its_own() {
  command -v python3 >/dev/null || return 77
  _xl_cached 'EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini
OPENWEBUI_API_KEY=sk-ow
'
  _owui_get() { echo "GET $1" >> "$TMP/owui"; printf '%s' "${OWUI_BASE:-[]}" > "$2"; echo 200; }
  _owui_post() { echo "POST $1 $2" >> "$TMP/owui"; echo 200; }
  _owui_py() { local s="$1"; shift; python3 -c "$s" "$@"; }
  OWUI_BASE='[{"id":"xl/qwen3.8-27b","name":"My Qwen","meta":{"tags":[{"name":"mine"}],"bedrock_now":"explabs"}},
 {"id":"xl/old-model","name":"old-model · Experiential Labs","meta":{"bedrock_now":"explabs"}},
 {"id":"or/a/b","name":"B · OpenRouter","meta":{"bedrock_now":"openrouter"}},
 {"id":"xl/hand-made","name":"mine","meta":{}}]'
  local out imp; out="$(explabs_sync_owui 2>&1)"
  assert_contains "$out" "Open WebUI: Experiential Labs models named and tagged (2 updated, 0 unchanged, 1 removed)"
  imp="$(grep '^POST /api/v1/models/import ' "$TMP/owui" | cut -d' ' -f3-)"
  assert_eq "$(printf '%s' "$imp" | python3 -c 'import json, sys
m = {x["id"]: x for x in json.load(sys.stdin)["models"]}
print(m["xl/qwen3.8-27b"]["name"], [t["name"] for t in m["xl/qwen3.8-27b"]["meta"]["tags"]], m["xl/gpt-5-mini"]["name"], m["xl/gpt-5-mini"]["meta"]["devos_ade"])')" \
    "My Qwen ['Experiential Labs', 'Qwen', 'mine'] gpt-5-mini · Experiential Labs explabs"
  assert_contains "$(cat "$TMP/owui")" 'POST /api/v1/models/model/delete {"id": "xl/old-model"}'
  assert_not_contains "$(cat "$TMP/owui")" "or/a/b"; assert_not_contains "$(cat "$TMP/owui")" "xl/hand-made"
  [ -e "$STATE_DIR/explabs-owui-synced" ]
  _assert_no_key "$(cat "$TMP/owui")" "$out"
  # the key went: its entries go with it, the marker too
  printf 'OPENWEBUI_API_KEY=sk-ow\n' > "$ENV_FILE"; : > "$TMP/owui"
  OWUI_BASE='[{"id":"xl/qwen3.8-27b","name":"My Qwen","meta":{"bedrock_now":"explabs"}}]'
  explabs_sync_owui 2>/dev/null
  assert_contains "$(cat "$TMP/owui")" 'POST /api/v1/models/model/delete {"id": "xl/qwen3.8-27b"}'
  [ ! -e "$STATE_DIR/explabs-owui-synced" ]
  # never synced and off: no request at all
  : > "$TMP/owui"; explabs_sync_owui; assert_eq "$(cat "$TMP/owui")" ""
}

# LiteLLM's use_chat_completions_url_for_anthropic_messages is one switch for every openai/ deployment: rendered for
# Experiential Labs' models, it must never reach another openai/ chat model unseen. The whole config as ./stack renders
# it — the real catalog, OpenRouter's models, OpenAI speech-to-text (an openai/ model too, but no chat one) — holds
# no openai/ chat model but the gateway's; a catalog or provider that adds one fails here first
test_the_messages_switch_reaches_no_openai_chat_model_but_the_gateways() {
  command -v python3 >/dev/null 2>&1 && python3 -I -c 'import yaml' 2>/dev/null || { echo "no PyYAML" >&2; return 77; }
  _xl_cached "EXPLABS_MODELS=qwen3.8-27b,gpt-5-mini
OPENROUTER_API_KEY=sk-or-v1-$(printf '%032d' 0)
STT_PROVIDER=openai
STT_API_KEY=sk-$(printf '%040d' 0)
"
  { printf '# fetched_at: 2026-10-24T00:00:00Z\n'; or_models_tsv < "$T_ROOT/tests/fixtures/openrouter_models.json" | or_classify; } > "$TMP/litellm/openrouter-models.tsv"
  CATALOG="$T_ROOT/catalog/models.tsv" PRICES="$T_ROOT/catalog/prices.tsv" render_litellm_config "" us-east-1 false > "$TMP/config.yaml"
  python3 -I -c '
import sys, yaml
c = yaml.safe_load(open(sys.argv[1]))
assert c["litellm_settings"]["use_chat_completions_url_for_anthropic_messages"] is True
models = c["model_list"]
assert any(m["model_name"].startswith("or/") for m in models) and any(m["model_name"] == "stt" for m in models), "the render left OpenRouter or speech-to-text out"
openai = [m for m in models if str(m["litellm_params"]["model"]).startswith("openai/")]
chat = [m["model_name"] for m in openai if (m.get("model_info") or {}).get("mode", "chat") == "chat"]
other = [n for n in chat if not n.startswith("xl/")]
assert not other, "openai/ chat models beside the gateway'"'"'s, which use_chat_completions_url_for_anthropic_messages would move: %s" % other
assert sorted(chat) == ["xl/gpt-5-mini", "xl/qwen3.8-27b"], chat
' "$TMP/config.yaml"
}

# Tools: left out only when the details say false; null (not said) sends them, as fail safe does — a model that cannot
# take them answers with a clear 400, where silently losing them would leave Claude Code chat-only. The other nulls
# (sampling, penalties, logprobs, response_format, reasoning_effort) stay left out.
test_tools_go_unless_the_details_say_false() {
  mkdir -p "$TMP/tools"
  python3 -I -c 'import json, sys, os; q = json.load(open(os.path.join(sys.argv[1], "qwen3.8-27b.json")))
def variant(**caps):
    d = json.loads(json.dumps(q))
    for p in d["providers"]:
        if p.get("capabilities"): p["capabilities"].update(caps)
    return d
json.dump(variant(supports_tools=None, supports_temperature=None), open(os.path.join(sys.argv[2], "tools-null.json"), "w"))
json.dump(variant(supports_tools=False), open(os.path.join(sys.argv[2], "tools-false.json"), "w"))
json.dump({"object": "list", "data": [{"id": i, "object": "model", "created": 0, "owned_by": "exp"} for i in ("tools-null", "tools-false")]}, open(sys.argv[3], "w"))' "$FIX_CAT" "$TMP/tools" "$TMP/tools-v1.json"
  _xl_env 'EXPLABS_MODELS=tools-null,tools-false
'
  _xl_list "$TMP/tools" "$TMP/tools-v1.json"
  local y n f
  y="$(explabs_yaml)"
  n="$(printf '%s\n' "$y" | grep -A 6 '"xl/tools-null"$' | grep additional_drop_params)"
  f="$(printf '%s\n' "$y" | grep -A 6 '"xl/tools-false"$' | grep additional_drop_params)"
  assert_not_contains "$n" '"tools"'
  assert_contains "$n" '"temperature"'          # a null sampling field: still left out
  assert_contains "$f" '"tools", "tool_choice", "parallel_tool_calls", "functions", "function_call"'
  # the Code page: null tools "not tested" (they are sent), false "chat only"
  printf 'claude-haiku-5-5\tchat\tbedrock/x\t-\t-\n' > "$TMP/catalog.tsv"
  local rows; rows="$(CATALOG="$TMP/catalog.tsv" PRICES=/dev/null CODE_COMPAT=/dev/null CODE_DISPLAY_TSV=/dev/null code_models_rows "")"
  assert_eq "$(printf '%s\n' "$rows" | awk -F'\t' '$1 ~ /^xl\// { print $1, $10 }' | tr '\n' ' ')" "xl/tools-null untested xl/tools-false chat-only "
}

# tests/e2e/explabs.sh: an earlier run's results never stand for this one. A run that stops early leaves an explabs.json
# that says it did not finish and why; a skipped run, that it was skipped (both before any container or request)
test_the_e2e_results_file_is_always_this_runs() {
  local r="$TMP/out/explabs.json"
  mkdir -p "$TMP/out"; printf '{"mode": "gateway", "failures": 0, "calls": [{"label": "completion", "ok": true}]}\n' > "$r"
  if E2E_EXPLABS_API_KEY='not a key!' "$BASH" "$T_ROOT/tests/e2e/explabs.sh" --out "$TMP/out" >/dev/null 2>&1; then return 1; fi
  python3 -I -c 'import json, sys; d = json.load(open(sys.argv[1]))
assert d["finished"] is False and d["failures"] >= 1 and "calls" not in d, d
assert d["reason"] == "E2E_EXPLABS_API_KEY is not a key (letters, digits, - and _ only)", d' "$r"
  printf '{"mode": "gateway", "failures": 0, "calls": [{"label": "completion", "ok": true}]}\n' > "$r"
  env -u E2E_EXPLABS_API_KEY "$BASH" "$T_ROOT/tests/e2e/explabs.sh" --out "$TMP/out" >/dev/null 2>&1
  python3 -I -c 'import json, sys; d = json.load(open(sys.argv[1]))
assert d == {"mode": "gateway", "skipped": "E2E_EXPLABS_API_KEY is not set", "failures": 0}, d' "$r"
}

# A background refresh (./stack up) for one key, slow, then a Settings change to another key: the Settings refresh
# stops the background one (by its pid: nothing of it is written, its temp files gone) and reads for the new key. And a
# read whose key or EXPLABS_MODELS changes in .env while it runs is dropped, never marked as read for the new ones
# (the review's race: the old organisation's models, marked current for the new key, fresh for 12 h)
test_a_refresh_never_saves_one_keys_list_as_anothers() {
  local K1 K2
  K1="xpl_$(printf '%040d' 0 | tr 0 1)"; K2="xpl_$(printf '%040d' 0 | tr 0 2)"
  STACK_DIR="$TMP"; mkdir -p "$TMP/litellm" "$STATE_DIR"
  printf 'EXPLABS_API_KEY=%s\nEXPLABS_MODELS=qwen3.8-27b\n' "$K1" > "$ENV_FILE"
  curl() {
    local a out='' url='' prev='' key
    for a in "$@"; do [ "$prev" = -o ] && out="$a"; case "$a" in http*) url="$a" ;; esac; prev="$a"; done
    case "$url" in
      */v1/models)
        key="$(cat)"
        [ -z "${SWITCH_TO:-}" ] || printf 'EXPLABS_API_KEY=%s\nEXPLABS_MODELS=%s\n' "$SWITCH_TO" "${SWITCH_MODELS:-qwen3.8-27b}" > "$ENV_FILE"
        case "$key" in
          *"$K1"*) sleep "${K1_S:-0}"; printf '{"data":[{"id":"qwen3.8-27b"},{"id":"org1-only"}]}' > "$out" ;;
          *) printf '{"data":[{"id":"qwen3.8-27b"},{"id":"org2-only"}]}' > "$out" ;;
        esac ;;
      */api/models/*) cp "$FIX_CAT/${url##*/}.json" "$out" 2>/dev/null || { printf '{}' > "$out"; printf '404 0.01'; return 0; } ;;
    esac
    printf '200 0.01'
  }
  K1_S=30 xl_refresh_in_background 2>/dev/null
  xl_bg_running; [ -d "$(xl_lock_dir)" ]
  local bg; bg="$(_bg_pid)"
  sleep 0.5
  printf 'EXPLABS_API_KEY=%s\nEXPLABS_MODELS=qwen3.8-27b\n' "$K2" > "$ENV_FILE"
  local t0=$SECONDS
  explabs_refresh 2> "$TMP/err"
  [ $((SECONDS - t0)) -lt 15 ] || { echo "the Settings refresh waited for the background one" >&2; return 1; }
  assert_contains "$(cat "$TMP/err")" "Experiential Labs: stopped the background read of the model details"
  ! kill -0 "$bg" 2>/dev/null || return 1
  assert_eq "$(xl_cached_rows | cut -f1 | tr '\n' ' ')" "qwen3.8-27b org2-only "
  xl_cache_current; xl_fresh 720
  [ ! -e "$(xl_bg_pid_file)" ] && [ ! -d "$(xl_lock_dir)" ]
  assert_eq "$(find "$STATE_DIR" "$TMP/litellm" -maxdepth 1 -name 'explabs-tmp.*' -o -maxdepth 1 -name 'explabs-models.tsv.*')" ""   # its temp folder gone too
  # .env changes while a read runs: that read is dropped, the list and its key mark stay as they were
  local before mark; before="$(cat "$(xl_cache_tsv)")"; mark="$(cat "$(xl_key_mark)")"
  SWITCH_TO="$K1" explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "the key or EXPLABS_MODELS changed while the model list was read — that read is dropped"
  assert_eq "$(cat "$(xl_cache_tsv)")/$(cat "$(xl_key_mark)")" "$before/$mark"
  ! xl_cache_current || return 1                                                                   # (K1 now: not K2's list)
  printf 'EXPLABS_API_KEY=%s\nEXPLABS_MODELS=qwen3.8-27b\n' "$K2" > "$ENV_FILE"
  SWITCH_TO="$K2" SWITCH_MODELS=qwen3.8-27b,org2-only explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "that read is dropped"
  # the same in the background: nothing written, nothing pending
  printf 'EXPLABS_API_KEY=%s\nEXPLABS_MODELS=qwen3.8-27b\n' "$K2" > "$ENV_FILE"
  SWITCH_TO="$K1" xl_refresh_in_background 2>/dev/null
  wait "$(_bg_pid)" 2>/dev/null || true
  [ ! -e "$(xl_pending_file)" ]
  assert_contains "$(cat "$(xl_bg_log)")" "that read is dropped"
  assert_eq "$(cat "$(xl_key_mark)")" "$mark"
}

# One refresh at a time; ./stack down (and update, restore, uninstall) stop a background one by its pid, its temp
# files going with it; ./stack status says what is under way and what waits for ./stack up
test_the_background_refresh_is_one_stoppable_and_said() {
  _stub_curl
  _xl_env
  explabs_refresh 2>/dev/null
  SLOW=qwen3.8-27b SLOW_S=30 xl_refresh_in_background 2>/dev/null
  local bg; bg="$(_bg_pid)"
  sleep 0.5
  # a second one meanwhile: not started
  SLOW=qwen3.8-27b SLOW_S=30 xl_refresh_in_background 2> "$TMP/second"
  assert_contains "$(cat "$TMP/second")" "the model details are being read already"
  assert_eq "$(_bg_pid)" "$bg"
  assert_contains "$(explabs_status_line)" "a refresh is under way in the background"
  # fail safe and a refresh under way: both said
  printf 'EXPLABS_API_KEY=%s\nEXPLABS_MODELS=qwen3.8-27b,gpt-latest\n' "$XL_KEY" > "$ENV_FILE"
  assert_contains "$(explabs_status_line)" "so fail safe"; assert_contains "$(explabs_status_line)" "; a refresh is under way in the background"
  _xl_env
  dc() { :; }
  cmd_down 2> "$TMP/down"
  assert_contains "$(cat "$TMP/down")" "stopped the background read of the model details"
  ! kill -0 "$bg" 2>/dev/null || return 1
  [ ! -e "$(xl_bg_pid_file)" ] && [ ! -d "$(xl_lock_dir)" ]
  assert_eq "$(find "$STATE_DIR" "$TMP/litellm" -maxdepth 1 -name 'explabs-tmp.*' -o -maxdepth 1 -name 'explabs-models.tsv.*')" ""
  assert_not_contains "$(explabs_status_line)" "under way"
  # read in the background, not yet rendered: "./stack up applies them", not as if LiteLLM had them
  : > "$(xl_pending_file)"
  assert_contains "$(explabs_status_line)" "— model details read $(date -u +%Y)-"; assert_contains "$(explabs_status_line)" "; ./stack up applies them"
  # the stop points
  local f
  for f in cmd_update cmd_restore cmd_uninstall; do assert_contains "$(declare -f "$f")" "xl_bg_stop"; done
  assert_contains "$(cat "$T_ROOT/lib/rollback.sh")" "xl_bg_stop"
}

# A checkout path with a space, and a folder named after its first word beside it: stopping a background refresh
# removes its own temp folder and nothing else (the review's repro: a list of temp paths split on the space named
# ".../Code", which went)
test_stopping_a_refresh_removes_only_its_own_temp_folder() {
  local top="$TMP/sp" bg
  mkdir -p "$top/Code" "$top/Code Projects/devos-ade/litellm"
  echo keep > "$top/Code/canary.txt"
  STACK_DIR="$top/Code Projects/devos-ade"; STATE_DIR="$STACK_DIR/.state"; ENV_FILE="$STACK_DIR/.env"; mkdir -p "$STATE_DIR"
  printf 'EXPLABS_API_KEY=%s\n' "$XL_KEY" > "$ENV_FILE"
  _stub_curl
  SLOW=qwen3.8-27b SLOW_S=30 xl_refresh_in_background 2>/dev/null
  read -r bg _ < "$(xl_bg_pid_file)"
  local n=0; while [ -z "$(ls -d "$STATE_DIR"/explabs-tmp.?* 2>/dev/null)" ] && [ "$n" -lt 40 ]; do n=$((n + 1)); sleep 0.1; done
  [ -n "$(ls -d "$STATE_DIR"/explabs-tmp.?* 2>/dev/null)" ]   # (its temp folder, while it runs)
  xl_bg_stop 2>/dev/null
  ! kill -0 "$bg" 2>/dev/null || return 1
  assert_eq "$(cat "$top/Code/canary.txt")" keep
  assert_eq "$(ls "$top" | tr '\n' '|')" "Code|Code Projects|"
  assert_eq "$(ls -d "$STATE_DIR"/explabs-tmp.?* 2>/dev/null)" ""
  # and _xl_tmp_end removes nothing but a folder of that name under .state
  mkdir -p "$TMP/other"; XL_TMPDIR="$TMP/other"; _xl_tmp_end; [ -d "$TMP/other" ]
  XL_TMPDIR="$STATE_DIR/explabs-tmp."; mkdir -p "$XL_TMPDIR"; _xl_tmp_end; [ -d "$STATE_DIR/explabs-tmp." ]
  XL_TMPDIR=''; _xl_tmp_end
}

# A pid file is acted on only while it still names that process (the review's reuse.sh: a refresh killed hard leaves its
# pid file; the pid, taken since by another process, got TERM with its children). Fresh (10 min), alive, started when
# the file says, a shell of ./stack's — else the file is only removed, and a lock naming such a pid is taken over. A
# refresh that did not get the lock never lets it go.
test_a_pid_file_is_acted_on_only_while_it_names_that_process() {
  _xl_env
  mkdir -p "$STATE_DIR"
  local other sh_other f; f="$(xl_bg_pid_file)"
  # (their output away from the test's pipe, short-lived should the test stop before it kills them; a shell: two
  # commands, so bash does not exec into sleep)
  sleep 60 > /dev/null 2>&1 & other=$!
  bash -c 'sleep 60; :' > /dev/null 2>&1 & sh_other=$!
  sleep 0.3
  # another program under the recorded pid: left alone, the file removed
  printf '%s\n' "$other" > "$f"; xl_bg_stop 2>/dev/null; kill -0 "$other"; [ ! -e "$f" ]
  _xl_pid_line "$other" > "$f"; xl_bg_stop 2>/dev/null; kill -0 "$other"
  # a shell, but started at another time than the file says, or a file hours old: left alone
  printf '%s Thu Jan  1 00:00:00 2026\n' "$sh_other" > "$f"; xl_bg_stop 2>/dev/null; kill -0 "$sh_other"
  _xl_pid_line "$sh_other" > "$f"; touch -t 202601010000 "$f"; xl_bg_stop 2>/dev/null; kill -0 "$sh_other"
  ! xl_bg_running || return 1
  # the same file naming it as it is: that one is ours, and is stopped
  _xl_pid_line "$sh_other" > "$f"; xl_bg_running; xl_bg_stop 2>/dev/null; ! kill -0 "$sh_other" 2>/dev/null
  # a lock naming a reused pid, or an old one: taken over
  mkdir -p "$(xl_lock_dir)"; printf '%s\n' "$other" > "$(xl_lock_dir)/pid"
  _xl_lock 0 "$$"; _xl_unlock
  # a lock held by a live refresh of ours: a foreground refresh waits, reads anyway, and leaves that lock as it was
  bash -c 'sleep 60; :' > /dev/null 2>&1 & sh_other=$!
  sleep 0.3
  mkdir -p "$(xl_lock_dir)"; _xl_pid_line "$sh_other" > "$(xl_lock_dir)/pid"
  _stub_curl
  XL_LOCK_WAIT=1 explabs_refresh 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "another refresh of the model list is still running — reading it anyway"
  assert_eq "$(_xl_pid_of "$(xl_lock_dir)/pid")" "$sh_other"
  _xl_kill_tree "$sh_other"; kill "$other" 2>/dev/null || true
}

# A refresh killed hard (SIGKILL: no trap runs) leaves its temp folder: the next refresh removes the ones older than 10
# minutes — refreshes' temp folders only, by the same checks — and leaves a younger one (another refresh's) alone
test_a_refresh_sweeps_the_temp_folders_left_by_killed_ones() {
  _stub_curl
  _xl_env
  mkdir -p "$STATE_DIR/explabs-tmp.old1/t.x" "$STATE_DIR/explabs-tmp.young" "$STATE_DIR/explabs-tmpnot" "$STATE_DIR/other"
  touch -t 202601010000 "$STATE_DIR/explabs-tmp.old1" "$STATE_DIR/explabs-tmpnot" "$STATE_DIR/other"
  explabs_refresh 2>/dev/null
  [ ! -e "$STATE_DIR/explabs-tmp.old1" ]
  [ -d "$STATE_DIR/explabs-tmp.young" ] && [ -d "$STATE_DIR/explabs-tmpnot" ] && [ -d "$STATE_DIR/other" ]
  assert_eq "$(xl_selected | cut -f1)" details
}

# Where neither ps (BusyBox: no lstart) nor /proc gives process start times, a pid file is judged by its age and its
# command — never by the pid alone — and the background refresh's log says so once
test_without_start_times_a_pid_file_is_judged_by_age_and_command() {
  ps() { case " $* " in *lstart*) return 1 ;; esac; command ps "$@"; }
  _xl_proc_dir() { printf '%s\n' "$TMP/no-proc"; }
  _xl_env
  mkdir -p "$STATE_DIR"
  local other sh_other f; f="$(xl_bg_pid_file)"
  sleep 60 > /dev/null 2>&1 & other=$!
  bash -c 'sleep 60; :' > /dev/null 2>&1 & sh_other=$!
  sleep 0.3
  assert_eq "$(_xl_pid_line "$sh_other")" "$sh_other "
  _xl_pid_line "$other" > "$f"; xl_bg_stop 2>/dev/null; kill -0 "$other"                  # another program: left alone
  _xl_pid_line "$sh_other" > "$f"; touch -t 202601010000 "$f"; xl_bg_stop 2>/dev/null; kill -0 "$sh_other"   # old
  _xl_pid_line "$sh_other" > "$f"; xl_bg_running; xl_bg_stop 2>/dev/null; ! kill -0 "$sh_other" 2>/dev/null
  kill "$other" 2>/dev/null || true
  _stub_curl
  SLOW=qwen3.8-27b SLOW_S=1 xl_refresh_in_background 2>/dev/null
  wait "$(_bg_pid)" 2>/dev/null || true
  assert_eq "$(grep -c 'neither ps nor /proc gives process start times here' "$(xl_bg_log)")" 1
}

# Linux without lstart in ps (BusyBox): the start time is /proc/<pid>/stat's field 22, read after the command's last
# ")", recorded and compared as lstart is — so a fresh pid file naming an unrelated live shell (its pid reused) is not
# acted on. (A /proc stand-in: each process's stat with a command that holds spaces and parentheses.)
test_without_lstart_the_start_time_comes_from_proc() {
  ps() { case " $* " in *lstart*) return 1 ;; esac; command ps "$@"; }
  local proc="$TMP/proc" sh_other f
  _xl_proc_dir() { printf '%s\n' "$TMP/proc"; }
  _stat() { mkdir -p "$proc/$1"; printf '%s (bash -c (x) y) S %s %s 0 0\n' "$1" "$(seq 4 21 | tr '\n' ' ')" "$2" > "$proc/$1/stat"; }
  _xl_env
  mkdir -p "$STATE_DIR"; f="$(xl_bg_pid_file)"
  bash -c 'sleep 60; :' > /dev/null 2>&1 & sh_other=$!
  sleep 0.3
  _stat "$sh_other" 4242
  assert_eq "$(_xl_start_of "$sh_other")" "proc:4242"
  assert_eq "$(_xl_pid_line "$sh_other")" "$sh_other proc:4242"
  _xl_pid_line "$sh_other" > "$f"
  # the pid since taken by another process (its start time not the one recorded): left alone, the file removed
  _stat "$sh_other" 9999
  ! xl_bg_running || return 1
  xl_bg_stop 2>/dev/null; kill -0 "$sh_other"; [ ! -e "$f" ]
  # a pid file written with no start time while /proc has one: not ours either
  printf '%s\n' "$sh_other" > "$f"; xl_bg_stop 2>/dev/null; kill -0 "$sh_other"
  # the process the file names, as it started: stopped
  _xl_pid_line "$sh_other" > "$f"; xl_bg_running; xl_bg_stop 2>/dev/null; ! kill -0 "$sh_other" 2>/dev/null
  # a stat of another shape: no start time from it
  printf 'garbage\n' > "$proc/$sh_other/stat"; assert_eq "$(_xl_start_of "$sh_other")" ""
}
