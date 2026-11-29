# shellcheck shell=bash
# shellcheck disable=SC2034  # PRICES/CATALOG/... are read by sourced lib functions
# lib/owui.sh: friendly model names, the cost filter install, budget banners, the LiteLLM DB admin.
# No Docker, no network: the Open WebUI / LiteLLM API calls are stubbed.
. "$STACK_DIR/lib/commands.sh"
. "$STACK_DIR/lib/owui.sh"
FIX="$STACK_DIR/tests/fixtures/catalog.tsv"

test_owui_calls_go_through_the_portal() {
  printf 'OPENWEBUI_API_KEY=sk-o\n' > "$ENV_FILE"
  portal_curl_auth() { printf '%s|%s|%s\n' "$1" "$2" "$3" >> "$TMP/calls"; printf 200; }
  assert_eq "$(_owui_get /api/v1/x "$TMP/o")" 200
  assert_eq "$(_owui_post /api/v1/y '{}' "$TMP/o")" 200
  assert_eq "$(cat "$TMP/calls")" "$(printf 'sk-o|chat|/api/v1/x\nsk-o|chat|/api/v1/y')"
}

_fixtures() {
  CATALOG="$FIX"; PRICES="$STACK_DIR/tests/fixtures/prices.tsv"; DISPLAY_CATALOG="$STACK_DIR/tests/fixtures/display.tsv"
}

_need_python() { command -v python3 >/dev/null 2>&1 || { echo "python3 not on host (the real code runs it inside open-webui)" >&2; return 77; }; }

# Open WebUI API stub. GET replies come from get_reply PATH (prints "CODE BODY"); POSTs are logged to
# $TMP/posts as "PATH BODY" and answer ${POST_CODE:-200} with ${POST_BODY:-{\}}. `dc exec -T open-webui
# python3 …` runs the local python3.
_stub_owui() {
  printf 'OPENWEBUI_API_KEY=sk-o\n' >> "$ENV_FILE"
  _owui_get() { local r; r="$(get_reply "$1")"; printf '%s' "${r#* }" > "$2"; printf '%s' "${r%% *}"; }
  _owui_post() { printf '%s %s\n' "$1" "$2" >> "$TMP/posts"; printf '%s' "${POST_BODY:-{\}}" > "$3"; printf '%s' "${POST_CODE:-200}"; }
  dc() { shift 3; "$@"; }
  : > "$TMP/posts"
}

# --- names, tiers, tags ---

test_model_tier_by_input_price() {
  _fixtures
  assert_eq "$(model_tier small)" '$'      # 0.11
  assert_eq "$(model_tier big)" '$$$'      # 4.40
  assert_eq "$(model_tier img)" ''         # no token price
  printf 'mid\t0.50\t1\t-\t-\t-\t-\nedge\t2.99\t1\t-\t-\t-\t-\nthree\t3.00\t1\t-\t-\t-\t-\n' > "$TMP/p.tsv"
  PRICES="$TMP/p.tsv"
  assert_eq "$(model_tier mid)" '$$'
  assert_eq "$(model_tier edge)" '$$'
  assert_eq "$(model_tier three)" '$$$'
}

test_real_catalog_tiers() {
  assert_eq "$(model_tier claude-haiku-5-5)" '$'
  assert_eq "$(model_tier claude-sonnet-5-5)" '$$'
  assert_eq "$(model_tier claude-opus-5-5)" '$$$'
}

test_display_names_and_picker_names() {
  _fixtures
  assert_eq "$(display_name big)" "Big Model 1.0"
  assert_eq "$(display_name rr)" "rr"                         # no row: the id
  assert_eq "$(owui_model_name big chat)" 'Big Model 1.0 · $$$'
  assert_eq "$(owui_model_name emb embedding)" "Embedder"     # no tier outside chat
  assert_eq "$(owui_model_name img image_generation)" "img"
}

test_tags_json() {
  _fixtures
  assert_eq "$(owui_tags_json big chat)" '[{"name":"$$$"},{"name":"Bedrock"},{"name":"VendorA"},{"name":"Extra"}]'
  assert_eq "$(owui_tags_json small chat)" '[{"name":"$"},{"name":"Bedrock"}]'
  assert_eq "$(owui_tags_json emb embedding)" '[{"name":"Bedrock"},{"name":"VendorB"}]'
}

test_every_real_catalog_model_has_a_display_name() {
  missing="$(catalog_rows | while IFS=$'\t' read -r n _; do [ -n "$(display_field "$n" 2)" ] || echo "$n"; done)"
  assert_eq "$missing" ""
  assert_eq "$(owui_model_name claude-sonnet-5-5 chat)" 'Claude Sonnet 5.5 · $$'
}

# --- model upsert ---

test_owui_model_json_create_payload() {
  out="$(owui_model_json emb Embedder 'AWS Bedrock · $0.12 per 1M tokens' '[{"name":"Bedrock"}]' true)"
  assert_eq "$out" '{"id":"emb","name":"Embedder","base_model_id":null,"meta":{"description":"AWS Bedrock · $0.12 per 1M tokens","tags":[{"name":"Bedrock"}],"hidden":true},"params":{},"access_grants":[{"principal_type":"user","principal_id":"*","permission":"read"}],"is_active":true}'
  assert_not_contains "$(owui_model_json big B d '[]' false)" "hidden"
}

test_owui_upsert_creates_missing_model() {
  _stub_owui
  get_reply() { echo '401 {"detail":"not found"}'; }
  owui_upsert_model big 'Big · $$$' Big 'AWS Bedrock · x' '[{"name":"$$$"}]' false
  assert_contains "$(cat "$TMP/posts")" '/api/v1/models/create {"id":"big","name":"Big · $$$"'
}

test_owui_upsert_merges_and_keeps_user_customisations() {
  _need_python || return 77
  _stub_owui
  get_reply() { echo '200 {"id":"big","name":"Big · $$","meta":{"description":"old","tags":[{"name":"$$"},{"name":"mine"}],"capabilities":{"vision":false}},"params":{"system":"Be terse"},"access_grants":[{"principal_type":"group","principal_id":"g1","permission":"read"}]}'; }
  owui_upsert_model big 'Big · $$$' Big 'AWS Bedrock · new' '[{"name":"$$$"},{"name":"Bedrock"}]' false
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '/api/v1/models/model/update '
  assert_contains "$p" '"name": "Big \u00b7 $$$"'   # our generated name follows the tier (JSON-escaped ·)
  assert_contains "$p" '"tags": [{"name": "$$$"}, {"name": "Bedrock"}, {"name": "mine"}]'
  assert_contains "$p" '"system": "Be terse"'
  assert_contains "$p" '"vision": false'
  assert_contains "$p" '"principal_id": "g1"'
  assert_not_contains "$p" '"hidden"'
}

test_owui_upsert_keeps_a_user_chosen_name_and_visibility() {
  _need_python || return 77
  _stub_owui
  get_reply() { echo '200 {"id":"emb","name":"My embedder","meta":{"description":"d","tags":[{"name":"Bedrock"}],"hidden":false}}'; }
  owui_upsert_model emb Embedder Embedder 'AWS Bedrock · new' '[{"name":"Bedrock"}]' true
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '"name": "My embedder"'
  assert_contains "$p" '"hidden": false'
}

test_owui_upsert_hides_helper_model_once_and_skips_when_current() {
  _need_python || return 77
  _stub_owui
  get_reply() { echo '200 {"id":"emb","name":"emb","meta":{"description":"d"}}'; }
  owui_upsert_model emb Embedder Embedder 'AWS Bedrock · x' '[{"name":"Bedrock"}]' true
  assert_contains "$(cat "$TMP/posts")" '"hidden": true'
  : > "$TMP/posts"
  get_reply() { echo '200 {"id":"emb","name":"Embedder","meta":{"description":"AWS Bedrock · x","tags":[{"name":"Bedrock"}],"hidden":true}}'; }
  POST_CODE=500 owui_upsert_model emb Embedder Embedder 'AWS Bedrock · x' '[{"name":"Bedrock"}]' true
  assert_eq "$(cat "$TMP/posts")" ""
}

test_owui_upsert_leaves_existing_model_alone_when_edit_fails() {
  _stub_owui
  get_reply() { echo '200 {"id":"big","meta":{"description":"old"}}'; }
  dc() { cat >/dev/null; return 1; }
  OWUI_ERR=''
  if owui_upsert_model big B B new '[]' false; then return 1; fi
  assert_contains "$OWUI_ERR" "left untouched"
  assert_eq "$(cat "$TMP/posts")" ""
}

test_sync_openwebui_models_hides_helpers_and_never_fails() {
  _fixtures; STACK_DIR="$TMP"; mkdir -p "$TMP/litellm"
  printf 'big\nemb\n' > "$TMP/litellm/enabled-models.txt"
  _stub_owui
  get_reply() { echo '404 {}'; }
  sync_openwebui_models > "$TMP/o" 2>&1
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '"id":"big","name":"Big Model 1.0 · $$$","base_model_id":null,"meta":{"description":"AWS Bedrock · $4.40 in / $22.00 out per 1M tokens","tags":[{"name":"$$$"},{"name":"Bedrock"},{"name":"VendorA"},{"name":"Extra"}]}'
  assert_contains "$p" '"id":"emb","name":"Embedder"'
  assert_contains "$p" '"id":"old-big","name":"old-big","base_model_id":null,"meta":{"description":"AWS Bedrock · alias of big · $4.40 in / $22.00 out per 1M tokens","tags":[{"name":"Bedrock"}],"hidden":true}'
  assert_eq "$(grep -c '"id":"emb".*"hidden":true' "$TMP/posts")" 1
  assert_contains "$(cat "$TMP/o")" "4 models"
  : > "$TMP/posts"
  POST_CODE=403 sync_openwebui_models > "$TMP/o" 2>&1
  out="$(cat "$TMP/o")"
  assert_contains "$out" "could not update big (HTTP 403"
  assert_contains "$out" "4 Open WebUI model update(s) failed"
}

# --- cost filter ---

test_cost_prices_json_is_per_token_with_names_and_aliases() {
  _fixtures; STACK_DIR="$TMP"; mkdir -p "$TMP/litellm"
  printf 'big\nsmall\nimg\nrr\n' > "$TMP/litellm/enabled-models.txt"
  out="$(cost_prices_json)"
  assert_contains "$out" '"big":{"name":"Big Model 1.0","input_cost_per_token":0.0000044,"output_cost_per_token":0.000022,"cache_read_input_token_cost":0.00000022,"cache_creation_input_token_cost":0.0000055}'
  assert_contains "$out" '"small":{"name":"Small One","input_cost_per_token":0.00000011,"output_cost_per_token":0.00000055}'
  assert_contains "$out" '"old-big":{"name":"Big Model 1.0"'
  assert_not_contains "$out" '"img"'
  assert_not_contains "$out" '"rr"'
  case "$out" in '{"big"'*'}') ;; *) echo "not an object: $out" >&2; return 1 ;; esac
}

test_cost_filter_version_matches_module() {
  assert_eq "$(cost_filter_version)" "6"
}

test_merge_valves_keeps_the_admins_settings() {
  _need_python || return 77
  _stub_owui
  # stdin: the prices JSON on line 1, then the current valves (never argv: the prices can be hundreds of KB)
  out="$(printf '%s\n%s' '{"m":{"name":"M"}}' '{"priority":5,"enabled":false,"prices_json":"{}"}' | owui_merge_valves)"
  assert_eq "$out" '{"priority": 5, "enabled": false, "prices_json": "{\"m\":{\"name\":\"M\"}}"}'
  assert_eq "$(printf '%s\n%s' '{}' 'null' | owui_merge_valves)" '{"prices_json": "{}"}'
  assert_eq "$(printf '%s\n%s' '{}' '{"prices_json":"{}"}' | owui_merge_valves)" ''   # unchanged: no POST
}

# Cost filter stub: a tiny module whose installed copy matches when $REMOTE_CONTENT is its text.
_stub_filter() {
  _fixtures; STACK_DIR="$TMP"; mkdir -p "$TMP/litellm"; printf 'small\n' > "$TMP/litellm/enabled-models.txt"
  COST_FILTER_FILE="$TMP/f.py"; printf 'x = 1\n' > "$COST_FILTER_FILE"
  _stub_owui
  get_reply() {
    case "$1" in
      */valves) echo "${VALVES_REPLY:-200 null}" ;;
      *) echo "$FUNC_REPLY" ;;
    esac
  }
}

test_install_cost_filter_first_install_enables_and_sets_prices() {
  _need_python || return 77
  _stub_filter
  FUNC_REPLY='401 {"detail":"not found"}'
  POST_BODY='{"id":"bedrock_cost","is_active":false,"is_global":false}' owui_install_cost_filter 2> "$TMP/err"
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '/api/v1/functions/create {"id": "bedrock_cost", "name": "Bedrock cost", "content": "x = 1\n"'
  assert_contains "$p" '/api/v1/functions/id/bedrock_cost/toggle {}'
  assert_contains "$p" '/api/v1/functions/id/bedrock_cost/toggle/global {}'
  assert_contains "$p" '/api/v1/functions/id/bedrock_cost/valves/update {"prices_json": "{\"small\":{\"name\":\"Small One\"'
  assert_eq "$(get_env OWUI_COST_FILTER_INSTALLED)" true
  assert_contains "$(cat "$TMP/err")" "cost of each answer"
}

test_install_cost_filter_is_idempotent() {
  _need_python || return 77
  _stub_filter
  printf 'OWUI_COST_FILTER_INSTALLED=true\n' >> "$ENV_FILE"
  FUNC_REPLY='200 {"id":"bedrock_cost","content":"x = 1\n","is_active":true,"is_global":true}'
  VALVES_REPLY="200 {\"prices_json\":\"$(cost_prices_json | sed 's/"/\\"/g')\"}"
  owui_install_cost_filter 2>/dev/null
  assert_eq "$(cat "$TMP/posts")" ""
}

test_install_cost_filter_updates_changed_code_and_respects_admin_switches() {
  _need_python || return 77
  _stub_filter
  printf 'OWUI_COST_FILTER_INSTALLED=true\n' >> "$ENV_FILE"
  # same version line, different code: the hash decides; the admin turned the filter off and set a priority
  FUNC_REPLY='200 {"id":"bedrock_cost","content":"x = 0\n","is_active":false,"is_global":false}'
  VALVES_REPLY='200 {"priority":7,"enabled":true,"prices_json":"{}"}'
  POST_BODY='{"id":"bedrock_cost","is_active":false,"is_global":false}' owui_install_cost_filter 2>/dev/null
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '/api/v1/functions/id/bedrock_cost/update {"id": "bedrock_cost"'
  assert_not_contains "$p" "toggle"
  assert_contains "$p" '/valves/update {"priority": 7, "enabled": true, "prices_json": "{\"small\"'
}

test_install_cost_filter_reinstalls_a_deleted_filter() {
  _need_python || return 77
  _stub_filter
  printf 'OWUI_COST_FILTER_INSTALLED=true\n' >> "$ENV_FILE"
  FUNC_REPLY='401 {"detail":"not found"}'
  POST_BODY='{"id":"bedrock_cost","is_active":false,"is_global":false}' owui_install_cost_filter 2>/dev/null
  p="$(cat "$TMP/posts")"
  assert_contains "$p" "/api/v1/functions/create"
  assert_contains "$p" "/toggle {}"
}

test_install_cost_filter_never_fails() {
  _stub_filter
  FUNC_REPLY='000 '
  dc() { cat >/dev/null; return 1; }
  owui_install_cost_filter 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "could not prepare the cost filter"
  _need_python || return 77
  _stub_filter
  FUNC_REPLY='200 {"content":"x = 1\n","is_active":true,"is_global":true}'
  printf 'OWUI_COST_FILTER_INSTALLED=true\n' >> "$ENV_FILE"
  VALVES_REPLY='000 '
  owui_install_cost_filter 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "prices not updated"
}

# --- Chat's "Make it a project" action (owui/functions/make_project.py; JON-1060) ---

# The action stub: a tiny module whose installed copy matches when $FUNC_REPLY's content is its text.
_stub_action() {
  _stub_owui
  HANDOFF_ACTION_FILE="$TMP/a.py"; printf 'y = 2\n' > "$HANDOFF_ACTION_FILE"
  get_reply() { echo "$FUNC_REPLY"; }
}

test_install_handoff_action_first_install_enables_and_makes_it_global() {
  _need_python || return 77
  _stub_action
  FUNC_REPLY='401 {"detail":"not found"}'
  POST_BODY='{"id":"make_project","is_active":false,"is_global":false}' owui_install_handoff_action 2> "$TMP/err"
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '/api/v1/functions/create {"id": "make_project", "name": "Make it a project", "content": "y = 2\n"'
  assert_contains "$p" '/api/v1/functions/id/make_project/toggle {}'
  assert_contains "$p" '/api/v1/functions/id/make_project/toggle/global {}'
  assert_not_contains "$p" "valves"
  assert_contains "$(cat "$TMP/err")" "Make it a project button"
}

test_install_handoff_action_is_idempotent() {
  _need_python || return 77
  _stub_action
  FUNC_REPLY='200 {"id":"make_project","content":"y = 2\n","is_active":true,"is_global":true}'
  owui_install_handoff_action 2> "$TMP/err"
  assert_eq "$(cat "$TMP/posts")" ""
  assert_eq "$(cat "$TMP/err")" ""
}

test_install_handoff_action_updates_changed_code_and_respects_admin_switches() {
  _need_python || return 77
  _stub_action
  # the admin turned it off: a new version of the code goes in, the switches stay where the admin put them
  FUNC_REPLY='200 {"id":"make_project","content":"y = 1\n","is_active":false,"is_global":false}'
  POST_BODY='{"id":"make_project","is_active":false,"is_global":false}' owui_install_handoff_action 2>/dev/null
  p="$(cat "$TMP/posts")"
  assert_contains "$p" '/api/v1/functions/id/make_project/update {"id": "make_project"'
  assert_not_contains "$p" "toggle"
}

test_install_handoff_action_reinstalls_a_deleted_action() {
  _need_python || return 77
  _stub_action
  FUNC_REPLY='401 {"detail":"not found"}'
  POST_BODY='{"id":"make_project","is_active":true,"is_global":true}' owui_install_handoff_action 2>/dev/null
  p="$(cat "$TMP/posts")"
  assert_contains "$p" "/api/v1/functions/create"
  assert_not_contains "$p" "toggle"   # (the answer says it is on and global already)
}

test_install_handoff_action_never_fails() {
  _stub_action
  : > "$ENV_FILE"
  owui_install_handoff_action 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "no Open WebUI API key"
  _stub_action
  HANDOFF_ACTION_FILE="$TMP/missing.py"
  owui_install_handoff_action 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "missing"
  _need_python || return 77
  _stub_action
  FUNC_REPLY='401 {}'; POST_CODE=500
  owui_install_handoff_action 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "could not install Make it a project (HTTP 500"
}

test_the_real_handoff_action_is_an_action_with_no_settings_or_address() {
  a="$(cat "$STACK_DIR/owui/functions/make_project.py")"
  assert_contains "$a" "class Action:"
  assert_contains "$a" "icon_url: data:image/svg+xml;base64,"
  assert_not_contains "$a" "class Filter"
  assert_not_contains "$a" "http://"
  assert_not_contains "$a" "https://"
  assert_eq "$HANDOFF_ACTION_ID" make_project
}

test_file_sha256_matches_python_hash() {
  _need_python || return 77
  _stub_owui
  printf 'x = 1\n' > "$TMP/f.py"
  assert_eq "$(file_sha256 "$TMP/f.py")" "$(printf '%s' '{"content":"x = 1\n"}' | owui_function_hash)"
}

# --- budget banner ---

test_budget_banner_thresholds() {
  out="$(printf 'open-webui\t39.9\t50\t2026-11-01\nclaude-code\t10\t200\t2026-11-03\n' | budget_banner_json 1700000000)"
  assert_eq "$out" "[]"
  out="$(printf 'open-webui\t42.10\t50\t2026-11-01\n' | budget_banner_json 1700000000)"
  assert_contains "$out" '"id":"devos-ade-budget-open-webui-warning","type":"warning","title":"Budget"'
  assert_contains "$out" 'used 84% of its monthly budget (resets 2026-11-01): $42.10 of $50.00. To raise it: Settings in the web app, or ./stack config set BUDGET_OPENWEBUI'
  assert_contains "$out" '"dismissible":true,"timestamp":1700000000}'
  out="$(printf 'claude-code\t201\t200\t\nopen-webui\t5\t0\t\n' | budget_banner_json 1)"
  assert_contains "$out" '"type":"error"'
  assert_contains "$out" 'has used its whole monthly budget — requests with this key are refused until then'
  assert_contains "$out" 'BUDGET_CLAUDE_CODE'
  assert_not_contains "$out" 'open-webui'   # no budget = no banner
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$out" | python3 -c 'import json,sys; assert len(json.load(sys.stdin)) == 1'
  fi
}

test_budget_key_lines_reads_key_info() {
  printf 'LITELLM_KEY_OPENWEBUI=sk-o\nLITELLM_KEY_CLAUDE_CODE=sk-c\n' > "$ENV_FILE"
  key_info() { case "$1" in sk-o) echo '{"info":{"spend":42.1,"max_budget":50.0,"budget_reset_at":"2026-11-01T00:00:00Z"}}' ;; *) return 1 ;; esac; }
  assert_eq "$(budget_key_lines)" "$(printf 'open-webui\t42.1\t50.0\t2026-11-01')"
}

test_merge_banners_keeps_others_and_timestamps() {
  _need_python || return 77
  _stub_owui
  new='[{"id":"devos-ade-budget-open-webui-warning","type":"warning","title":"Budget","content":"c","dismissible":true,"timestamp":2}]'
  out="$(printf '%s' '[{"id":"mine","type":"info","content":"hi","dismissible":true,"timestamp":1},{"id":"devos-ade-budget-open-webui-warning","type":"warning","title":"Budget","content":"c","dismissible":true,"timestamp":1}]' | owui_merge_banners "$new")"
  assert_eq "$out" ""   # unchanged (same content keeps its timestamp)
  out="$(printf '%s' '[{"id":"mine","type":"info","content":"hi","dismissible":true,"timestamp":1},{"id":"devos-ade-budget-claude-code-error","type":"error","content":"x","dismissible":true,"timestamp":1}]' | owui_merge_banners '[]')"
  assert_eq "$out" '{"banners": [{"id": "mine", "type": "info", "content": "hi", "dismissible": true, "timestamp": 1}]}'
  out="$(printf '%s' 'null' | owui_merge_banners "$new")"
  assert_contains "$out" '"id": "devos-ade-budget-open-webui-warning"'
}

# The old prefix of the budget banners (bedrock-now-budget, up to v0.84.0): a banner under it is ours, replaced by the new one
# (never kept next to it, its timestamp kept when its text did not change); a banner of the user's is left alone.
test_merge_banners_replaces_the_old_prefix() {
  _need_python || return 77
  _stub_owui
  new='[{"id":"devos-ade-budget-open-webui-warning","type":"warning","title":"Budget","content":"c","dismissible":true,"timestamp":9}]'
  out="$(printf '%s' '[{"id":"mine","type":"info","content":"hi","dismissible":true,"timestamp":1},{"id":"bedrock-now-budget-open-webui-warning","type":"warning","title":"Budget","content":"c","dismissible":true,"timestamp":1}]' | owui_merge_banners "$new")"
  assert_eq "$out" '{"banners": [{"id": "mine", "type": "info", "content": "hi", "dismissible": true, "timestamp": 1}, {"id": "devos-ade-budget-open-webui-warning", "type": "warning", "title": "Budget", "content": "c", "dismissible": true, "timestamp": 1}]}'
  # none to show any more: the old one goes too
  out="$(printf '%s' '[{"id":"bedrock-now-budget-claude-code-error","type":"error","content":"x","dismissible":true,"timestamp":1}]' | owui_merge_banners '[]')"
  assert_not_contains "$out" 'claude-code-error'
  # both prefixes of one banner: the new one is the one kept, and shown once
  out="$(printf '%s' '[{"id":"bedrock-now-budget-open-webui-warning","type":"warning","title":"Budget","content":"c","dismissible":true,"timestamp":1},{"id":"devos-ade-budget-open-webui-warning","type":"warning","title":"Budget","content":"c","dismissible":true,"timestamp":5}]' | owui_merge_banners "$new")"
  assert_eq "$(printf '%s' "$out" | python3 -c 'import json,sys; b = json.load(sys.stdin)["banners"]; print(len(b), b[0]["id"], b[0]["timestamp"])')" "1 devos-ade-budget-open-webui-warning 5"
}

test_sync_budget_banner_looks_at_the_old_prefix_too() {
  _need_python || return 77
  _stub_owui
  budget_key_lines() { :; }
  get_reply() { echo '200 [{"id":"bedrock-now-budget-open-webui-warning","type":"warning","content":"c","dismissible":true,"timestamp":1}]'; }
  sync_budget_banner 2> "$TMP/err"
  assert_eq "$(cat "$TMP/posts")" '/api/v1/configs/banners {"banners": []}'
}

test_sync_budget_banner_posts_only_on_change() {
  _need_python || return 77
  _stub_owui
  budget_key_lines() { printf 'open-webui\t45\t50\t2026-11-01\n'; }
  get_reply() { echo '200 []'; }
  sync_budget_banner 2> "$TMP/err"
  assert_contains "$(cat "$TMP/posts")" '/api/v1/configs/banners {"banners": [{"id": "devos-ade-budget-open-webui-warning"'
  assert_contains "$(cat "$TMP/err")" "80% or more"
  : > "$TMP/posts"
  budget_key_lines() { :; }
  sync_budget_banner 2> "$TMP/err"
  assert_eq "$(cat "$TMP/posts")" ""
  assert_eq "$(cat "$TMP/err")" ""
}

test_sync_budget_banner_never_fails() {
  _stub_owui
  budget_key_lines() { :; }
  get_reply() { echo '000 '; }
  sync_budget_banner 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "could not read banners"
}

# --- LiteLLM database admin ---

test_litellm_password_policy() {
  litellm_password_ok 'Bn9-0123456789ab' || return 1
  if litellm_password_ok '0123456789abcdef0123'; then return 1; fi   # old hex passwords
  if litellm_password_ok 'Bn9-short'; then return 1; fi
  if litellm_password_ok 'BN9-0123456789AB'; then return 1; fi
  if litellm_password_ok 'Bn9x0123456789ab'; then return 1; fi
}

test_jwt_claim_reads_payload() {
  payload="$(printf '%s' '{"user_id":"u1","key":"sk-sess_ion-1","x":1}' | openssl base64 -A | tr '/+' '_-' | tr -d '=')"
  assert_eq "$(jwt_claim "aGVhZGVy.$payload.c2ln" key)" "sk-sess_ion-1"
  assert_eq "$(jwt_claim "garbage" key)" ""
}

# LiteLLM stub: logins succeed for $GOOD_PW (and the temp password); admin API calls are logged.
_stub_litellm() {
  printf 'OPENWEBUI_ADMIN_EMAIL=me@x.io\nLITELLM_UI_PASSWORD=Bn9-0123456789ab\nLITELLM_PORT=4000\n' >> "$ENV_FILE"
  _litellm_login() {
    printf 'login %s\n' "$1" >> "$TMP/calls"
    case "$2" in
      "${GOOD_PW:-none}") printf '{"token":"h.%s.s"}' "$(printf '{"key":"sk-check"}' | openssl base64 -A | tr '/+' '_-' | tr -d '=')" > "$3"; echo 200 ;;
      Tmp-9*) printf '{"token":"h.%s.s"}' "$(printf '{"key":"sk-session"}' | openssl base64 -A | tr '/+' '_-' | tr -d '=')" > "$3"; echo 200 ;;
      *) echo '{"detail":"bad"}' > "$3"; echo 401 ;;
    esac
  }
  litellm_api() { printf '%s %s %s\n' "$1" "$2" "${3:-}" >> "$TMP/calls"; printf '%s' "${API_BODY:-{\}}" > "${4:-/dev/null}"; case "$2" in /user/info*) echo "${INFO_CODE:-404}" ;; /user/new) echo "${NEW_CODE:-200}" ;; *) echo 200 ;; esac; }
  litellm_call() { printf 'call %s %s %s %s\n' "$1" "$2" "$3" "${4:-}" >> "$TMP/calls"; echo "${CHANGE_CODE:-200}"; }
  : > "$TMP/calls"
}

test_db_admin_four_call_flow() {
  _stub_litellm
  ensure_litellm_db_admin 2> "$TMP/err" || { cat "$TMP/err"; return 1; }
  c="$(cat "$TMP/calls")"
  assert_contains "$c" 'POST /user/new {"user_id":"devos-ade-admin","user_email":"me@x.io","user_role":"proxy_admin","auto_create_key":false,"send_invite_email":false}'
  assert_contains "$c" 'POST /user/update {"user_email":"me@x.io","user_role":"proxy_admin","password":"Tmp-9'
  assert_contains "$c" 'call sk-session POST /user/password/change {"current_password":"Tmp-9'
  assert_contains "$c" '"new_password":"Bn9-0123456789ab"}'
  assert_contains "$(cat "$TMP/err")" "created LiteLLM admin me@x.io"
}

test_db_admin_is_a_no_op_when_login_works() {
  _stub_litellm
  GOOD_PW=Bn9-0123456789ab ensure_litellm_db_admin
  # the check's login creates a LiteLLM session key: deleted right away, so updates don't pile up tokens
  assert_eq "$(cat "$TMP/calls")" "$(printf 'login me@x.io\nPOST /key/delete {"keys":["sk-check"]}')"
}

test_db_admin_deletes_the_session_key_of_its_temporary_login() {
  _stub_litellm
  ensure_litellm_db_admin 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" 'POST /key/delete {"keys":["sk-session"]}'
  # after the password change, not before (that call needs the key)
  a="$(grep -n '/user/password/change' "$TMP/calls" | cut -d: -f1)"; b="$(grep -n '/key/delete' "$TMP/calls" | cut -d: -f1)"
  [ "$a" -lt "$b" ]
}

test_db_admin_session_key_drop_ignores_odd_tokens() {
  _stub_litellm
  litellm_drop_session_key x
  litellm_drop_session_key ""
  litellm_drop_session_key "h.$(printf '{"key":"sk-a\\"},{x"}' | openssl base64 -A | tr '/+' '_-' | tr -d '=').s"
  _tok() { printf 'h.%s.s' "$(printf '{"key":"%s"}' "$1" | openssl base64 -A | tr '/+' '_-' | tr -d '=')"; }
  printf 'LITELLM_MASTER_KEY=sk-master1\nLITELLM_KEY_CLAUDE_CODE=sk-cc1\nLITELLM_KEY_OPENWEBUI=sk-ow1\nLITELLM_KEY_SETUP=sk-set1\n' >> "$ENV_FILE"
  for k in sk-master1 sk-cc1 sk-ow1 sk-set1; do litellm_drop_session_key "$(_tok "$k")"; done
  assert_eq "$(cat "$TMP/calls")" ""
}

test_db_admin_existing_user_email_is_reused() {
  _stub_litellm
  NEW_CODE=400 API_BODY='{"error":"User with email me@x.io already exists"}' ensure_litellm_db_admin 2>/dev/null || return 1
  assert_contains "$(cat "$TMP/calls")" "POST /user/password/change"
}

test_db_admin_leaves_a_changed_password_alone() {
  _stub_litellm
  printf 'LITELLM_DB_ADMIN_READY=true\n' >> "$ENV_FILE"
  INFO_CODE=200 ensure_litellm_db_admin 2> "$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" "/user/update"
  assert_contains "$(cat "$TMP/err")" "left as is"
}

test_db_admin_recreated_after_database_reset() {
  _stub_litellm
  printf 'LITELLM_DB_ADMIN_READY=true\n' >> "$ENV_FILE"
  INFO_CODE=404 ensure_litellm_db_admin 2>/dev/null || return 1
  assert_contains "$(cat "$TMP/calls")" "POST /user/new"
}

test_db_admin_failure_reports_step() {
  _stub_litellm
  LITELLM_ADMIN_ERR=''
  if NEW_CODE=500 API_BODY='{"error":"db down"}' ensure_litellm_db_admin 2>/dev/null; then return 1; fi
  assert_contains "$LITELLM_ADMIN_ERR" "creating the user failed (HTTP 500)"
  if CHANGE_CODE=400 ensure_litellm_db_admin 2>/dev/null; then return 1; fi
  assert_contains "$LITELLM_ADMIN_ERR" "setting LITELLM_UI_PASSWORD failed (HTTP 400)"
}

# The admin's user id: devos-ade-admin; a store the rename has not reached still has bedrock-now-admin (litellm_admin_id picks
# the one that exists, the new one first, the new one when none does).
_stub_admin_users() {  # ADMIN_NEW and ADMIN_OLD: 200 or 404, what LiteLLM answers for each id
  litellm_api() {
    printf '%s %s %s\n' "$1" "$2" "${3:-}" >> "$TMP/calls"; printf '{}' > "${4:-/dev/null}"
    case "$2" in
      "/user/info?user_id=devos-ade-admin") echo "${ADMIN_NEW:-404}" ;;
      "/user/info?user_id=bedrock-now-admin") echo "${ADMIN_OLD:-404}" ;;
      *) echo 200 ;;
    esac
  }
  : > "$TMP/calls"
}

test_litellm_admin_id_is_the_one_that_exists() {
  _stub_admin_users
  local id rc
  id="$(ADMIN_NEW=200 ADMIN_OLD=200 litellm_admin_id)"; assert_eq "$id" devos-ade-admin
  id="$(ADMIN_NEW=200 litellm_admin_id)"; assert_eq "$id" devos-ade-admin
  id="$(ADMIN_OLD=200 litellm_admin_id)"; assert_eq "$id" bedrock-now-admin
  # neither: a confirmed absence (404 twice) says the new id and 1; anything else unknown: nothing and 2
  rc=0; id="$(litellm_admin_id)" || rc=$?; assert_eq "$id|$rc" "devos-ade-admin|1"
  rc=0; id="$(ADMIN_OLD=500 litellm_admin_id)" || rc=$?; assert_eq "$id|$rc" "|2"
  rc=0; id="$(ADMIN_NEW=000 litellm_admin_id)" || rc=$?; assert_eq "$id|$rc" "|2"
  rc=0; id="$(ADMIN_NEW=503 ADMIN_OLD=200 litellm_admin_id)" || rc=$?; assert_eq "$id|$rc" "bedrock-now-admin|0"
}

test_litellm_admin_update_names_the_admin_or_makes_no_call() {
  _stub_litellm; _stub_admin_users
  local code
  code="$(ADMIN_OLD=200 litellm_admin_update '"user_email":"a@b.c"' "$TMP/out")"
  assert_contains "$(cat "$TMP/calls")" '"user_id":"bedrock-now-admin","user_email":"a@b.c"'
  # LiteLLM did not say which id the admin has: no /user/update at all (an empty id could be matched by e-mail), and 000
  : > "$TMP/calls"
  code="$(ADMIN_OLD=500 litellm_admin_update '"user_email":"a@b.c"' "$TMP/out")"
  assert_eq "$code" 000
  assert_not_contains "$(cat "$TMP/calls")" '/user/update'
}

test_db_admin_creates_the_new_id_and_follows_the_old_one_when_that_is_all_there_is() {
  _stub_litellm; _stub_admin_users; LITELLM_ADMIN_ERR=''
  ensure_litellm_db_admin 2>/dev/null
  assert_contains "$(cat "$TMP/calls")" '"user_id":"devos-ade-admin"'
  assert_not_contains "$(cat "$TMP/calls")" 'bedrock-now-admin"'
  # LiteLLM does not answer for the old id (a 5xx): nothing is created next to an admin that may be there
  : > "$TMP/calls"; set_env LITELLM_DB_ADMIN_READY ""
  rc=0; ADMIN_OLD=500 ensure_litellm_db_admin 2>"$TMP/err" || rc=$?
  assert_eq "$rc" 1
  assert_not_contains "$(cat "$TMP/calls")" 'POST /user/new'
  assert_contains "$LITELLM_ADMIN_ERR" "did not say whether"
  # only the old user exists (a store the rename did not reach), set up before: left as it is, not created again
  : > "$TMP/calls"; set_env LITELLM_DB_ADMIN_READY true
  ADMIN_OLD=200 ensure_litellm_db_admin 2>"$TMP/err"
  assert_not_contains "$(cat "$TMP/calls")" 'POST /user/new'
  assert_contains "$(cat "$TMP/err")" "exists but LITELLM_UI_PASSWORD"
}

test_litellm_admin_rename_sql_is_one_guarded_transaction() {
  sql="$(litellm_admin_rename_sql bedrock-now-admin devos-ade-admin)"
  assert_contains "$sql" "BEGIN;"; assert_contains "$sql" "COMMIT;"
  # (a lock or a statement that waits is given up on: LiteLLM is running and may hold a row)
  assert_eq "$(printf '%s\n' "$sql" | sed -n 2p)" "SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '60s';"
  # (history is kept as written)
  assert_contains "$sql" "c.table_name NOT IN ('LiteLLM_UserTable', 'LiteLLM_EndUserTable', 'LiteLLM_AuditLog', 'LiteLLM_SpendLogs')"
  assert_eq "$(printf '%s\n' "$sql" | grep -c -E '^(BEGIN|COMMIT);$')" 2
  # only when the old user is there and the new one is not (checked inside the transaction)
  assert_contains "$sql" "IF NOT EXISTS (SELECT 1 FROM \"LiteLLM_UserTable\" WHERE user_id = 'bedrock-now-admin') THEN"
  assert_contains "$sql" "IF EXISTS (SELECT 1 FROM \"LiteLLM_UserTable\" WHERE user_id = 'devos-ade-admin') THEN"
  # the user row first (its foreign keys cascade), then every plain user id column, only where it equals the old id
  assert_contains "$sql" "UPDATE \"LiteLLM_UserTable\" SET user_id = 'devos-ade-admin' WHERE user_id = 'bedrock-now-admin';"
  assert_contains "$sql" "c.column_name IN ('user_id', 'created_by', 'updated_by')"
  assert_contains "$sql" "WHERE %I = %L"
  assert_not_contains "$sql" "DELETE"; assert_not_contains "$sql" "DROP"; assert_not_contains "$sql" "TRUNCATE"
}

# the migration's one call: through Postgres's container, only when the old user exists and the new one does not
_stub_admin_psql() {
  _compose_cid() { [ -z "${NO_PG:-}" ] && echo pgcid || true; }
  docker() { printf 'docker %s\n' "$*" >> "$TMP/calls"; cat > "$TMP/sql"; printf '%s' "${PSQL_OUT:-}"; return "${PSQL_RC:-0}"; }
}

test_litellm_admin_id_migrate_runs_once_when_only_the_old_user_exists() {
  _stub_admin_users; _stub_admin_psql
  ADMIN_NEW=404 ADMIN_OLD=200 PSQL_OUT='NOTICE:  ADMIN_RENAME done' litellm_admin_id_migrate 2> "$TMP/err" || return 1
  assert_contains "$(cat "$TMP/calls")" 'docker exec -i pgcid psql -U postgres -d litellm -v ON_ERROR_STOP=1 -q'
  assert_eq "$(grep -c '^docker ' "$TMP/calls")" 1
  assert_contains "$(cat "$TMP/sql")" "SET user_id = 'devos-ade-admin' WHERE user_id = 'bedrock-now-admin'"
  assert_contains "$(cat "$TMP/err")" "LiteLLM's admin user is now devos-ade-admin"
}

test_litellm_admin_id_migrate_does_nothing_otherwise() {
  _stub_admin_users; _stub_admin_psql
  litellm_admin_id_migrate                                 # neither exists (a new install)
  ADMIN_NEW=200 litellm_admin_id_migrate                   # only the new one (done before)
  ADMIN_NEW=200 ADMIN_OLD=200 litellm_admin_id_migrate     # both: left alone
  NO_PG=1 ADMIN_OLD=200 litellm_admin_id_migrate           # Postgres is not running: the old id stays
  assert_eq "$(grep -c '^docker ' "$TMP/calls")" 0
}

test_litellm_admin_id_migrate_failure_keeps_the_old_id() {
  _stub_admin_users; _stub_admin_psql
  ADMIN_OLD=200 ADMIN_NEW=404 PSQL_RC=3 PSQL_OUT='ERROR:  update or delete on table violates foreign key constraint' litellm_admin_id_migrate 2> "$TMP/err" || return 1   # never fatal
  assert_contains "$(cat "$TMP/err")" "could not rename LiteLLM's admin user to devos-ade-admin (ERROR:  update or delete on table violates foreign key constraint) — it keeps bedrock-now-admin; re-run ./stack setup to try again"
  # nothing was renamed: the next call still finds the old one
  assert_eq "$(ADMIN_OLD=200 litellm_admin_id)" bedrock-now-admin
  # the SQL's own refusal (a user appeared meanwhile) is not an error
  ADMIN_OLD=200 PSQL_OUT='NOTICE:  ADMIN_RENAME new id exists' litellm_admin_id_migrate 2> "$TMP/err"
  assert_eq "$(cat "$TMP/err")" ""
}

# only a 404 means "not there": any other answer (a 5xx, no answer) skips the move and says so; a stop by the time bound is a warning too
test_litellm_admin_id_migrate_only_acts_on_confirmed_answers() {
  _stub_admin_users; _stub_admin_psql
  ADMIN_OLD=500 litellm_admin_id_migrate 2> "$TMP/err" || return 1
  assert_contains "$(cat "$TMP/err")" "re-run ./stack setup"
  ADMIN_OLD=000 litellm_admin_id_migrate 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "re-run ./stack setup"
  ADMIN_OLD=200 ADMIN_NEW=503 litellm_admin_id_migrate 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "re-run ./stack setup"
  assert_eq "$(grep -c '^docker ' "$TMP/calls")" 0
  : > "$TMP/calls"
  ADMIN_OLD=200 ADMIN_NEW=404 PSQL_OUT='NOTICE:  ADMIN_RENAME done' litellm_admin_id_migrate 2> "$TMP/err"
  assert_eq "$(grep -c '^docker ' "$TMP/calls")" 1
  ADMIN_OLD=200 ADMIN_NEW=404 PSQL_RC=143 litellm_admin_id_migrate 2> "$TMP/err" || return 1
  assert_contains "$(cat "$TMP/err")" "it keeps bedrock-now-admin; re-run ./stack setup to try again"
}

test_litellm_admin_id_migrate_gives_up_on_a_hung_call() {
  _stub_admin_users; _stub_admin_psql
  LITELLM_ADMIN_RENAME_SECS=1
  docker() { sleep 30; }
  local t0=$SECONDS
  ADMIN_OLD=200 ADMIN_NEW=404 litellm_admin_id_migrate 2> "$TMP/err" || return 1
  [ $((SECONDS - t0)) -lt 15 ] || { echo "waited $((SECONDS - t0)) s" >&2; return 1; }
  assert_contains "$(cat "$TMP/err")" "re-run ./stack setup to try again"
}

test_setup_litellm_admin_moves_the_old_user_first() {
  printf 'LITELLM_UI_PASSWORD=Bn9-0123456789ab\nOPENWEBUI_ADMIN_EMAIL=me@x.io\n' > "$ENV_FILE"
  litellm_admin_id_migrate() { echo migrate >> "$TMP/calls"; }
  ensure_litellm_db_admin() { echo ensure >> "$TMP/calls"; }
  render_config() { :; }; run_phase() { :; }
  : > "$TMP/calls"; setup_litellm_admin 2>/dev/null
  assert_eq "$(head -n 2 "$TMP/calls" | tr '\n' ' ')" "migrate ensure "
}

test_setup_litellm_admin_turns_env_login_off_once() {
  litellm_admin_id_migrate() { :; }
  printf 'LITELLM_UI_PASSWORD=Bn9-0123456789ab\nOPENWEBUI_ADMIN_EMAIL=me@x.io\n' > "$ENV_FILE"
  ensure_litellm_db_admin() { echo "admin with $(get_env LITELLM_UI_PASSWORD)" >> "$TMP/calls"; }
  render_config() { echo "render $(get_env LITELLM_DB_ADMIN_READY)" >> "$TMP/calls"; }
  run_phase() { echo "restart" >> "$TMP/calls"; }
  setup_litellm_admin 2>/dev/null
  assert_eq "$(cat "$TMP/calls")" "$(printf 'admin with Bn9-0123456789ab\nrender true\nrestart')"
  : > "$TMP/calls"
  setup_litellm_admin 2>/dev/null
  assert_eq "$(cat "$TMP/calls")" "admin with Bn9-0123456789ab"   # no second restart
  assert_eq "$(get_env LITELLM_UI_USER)" "me@x.io"                 # what the portal's Home shows
}

test_setup_litellm_admin_failure_keeps_env_login() {
  litellm_admin_id_migrate() { :; }
  printf 'LITELLM_UI_PASSWORD=Bn9-0123456789ab\n' > "$ENV_FILE"
  ensure_litellm_db_admin() { LITELLM_ADMIN_ERR="boom"; return 1; }
  render_config() { echo render >> "$TMP/calls"; }
  setup_litellm_admin 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "could not create the LiteLLM admin account (boom) — keeping the admin / LITELLM_UI_PASSWORD login"
  assert_eq "$(get_env LITELLM_DB_ADMIN_READY)" ""
  assert_eq "$(cat "$TMP/calls" 2>/dev/null)" ""
}

test_setup_litellm_admin_failure_after_ready_does_not_claim_env_login() {
  litellm_admin_id_migrate() { :; }
  printf 'LITELLM_UI_PASSWORD=Bn9-0123456789ab\nLITELLM_DB_ADMIN_READY=true\n' > "$ENV_FILE"
  ensure_litellm_db_admin() { LITELLM_ADMIN_ERR="creating the user failed (HTTP 000)"; return 1; }
  setup_litellm_admin 2> "$TMP/err"
  assert_contains "$(cat "$TMP/err")" "could not check the LiteLLM admin account"
  assert_not_contains "$(cat "$TMP/err")" "keeping the admin"
  assert_eq "$(get_env LITELLM_DB_ADMIN_READY)" "true"
}

test_upgrade_litellm_password() {
  printf 'LITELLM_UI_PASSWORD=0123456789abcdef01234567\n' > "$ENV_FILE"
  upgrade_litellm_password 2>/dev/null
  assert_eq "$(get_env LITELLM_UI_PASSWORD)" "Bn9-0123456789abcdef01234567"
  upgrade_litellm_password 2>/dev/null
  assert_eq "$(get_env LITELLM_UI_PASSWORD)" "Bn9-0123456789abcdef01234567"   # once only, no Bn9-Bn9-
  printf 'LITELLM_UI_PASSWORD=Bn9-short\n' > "$ENV_FILE"   # a prefixed value that still fails: replaced
  upgrade_litellm_password 2> "$TMP/err"
  pw="$(get_env LITELLM_UI_PASSWORD)"
  litellm_password_ok "$pw" || return 1
  case "$pw" in Bn9-Bn9-*) return 1 ;; esac
  assert_contains "$(cat "$TMP/err")" "generated a new one"
  printf 'LITELLM_UI_PASSWORD=abc\n' > "$ENV_FILE"   # too short even with the prefix
  upgrade_litellm_password 2>/dev/null
  litellm_password_ok "$(get_env LITELLM_UI_PASSWORD)" || return 1
  printf 'LITELLM_UI_PASSWORD=My-Own-Pass-123\n' > "$ENV_FILE"   # compliant hand-set value is left alone
  upgrade_litellm_password
  assert_eq "$(get_env LITELLM_UI_PASSWORD)" "My-Own-Pass-123"
}

# --- icons ---

# Open WebUI v0.12 (utils/validate.py validate_image_url) keeps only png/jpeg/gif/webp data URIs: an SVG one
# is stored as no icon, so icon_url must send the PNG renders.
test_icon_url_inlines_png_files_offline() {
  printf '# n\td\ti\tt\nbig\tBig\tclaude-color\t-\nurl\tU\thttps://example.test/i.png\t-\nbad\tB\t../x\t-\nnone\tN\t-\t-\nmiss\tM\tnosuch\t-\n' > "$TMP/d.tsv"
  DISPLAY_CATALOG="$TMP/d.tsv"
  out="$(icon_url big)"
  case "$out" in data:image/png\;base64,*) ;; *) echo "not a PNG data URI: ${out:0:40}" >&2; return 1 ;; esac
  assert_eq "$(printf '%s' "${out#data:image/png;base64,}" | openssl base64 -d -A | od -An -tx1 -N8 | tr -d ' \n')" "89504e470d0a1a0a"
  assert_eq "$(icon_url url)" "https://example.test/i.png"
  assert_eq "$(icon_url bad)" ""
  assert_eq "$(icon_url none)" ""
  assert_eq "$(icon_url miss)" ""
}

test_every_real_catalog_icon_exists_and_is_local() {
  missing="$(catalog_rows | while IFS=$'\t' read -r n _; do [ -n "$(icon_url "$n")" ] || echo "$n"; done)"
  assert_eq "$missing" ""
  [ -z "$(ls "$STACK_DIR"/catalog/icons/*.svg 2>/dev/null)" ] || { echo "SVG icons are back (Open WebUI drops them)" >&2; return 1; }
}

# Each Bedrock model shows its maker's real logo (lobe-icons), not a generic badge.
test_bedrock_models_map_to_their_provider_logos() {
  local n want
  for n in claude-opus-5-5:claude-color claude-sonnet-4-5:claude-color gpt-6-sol:openai gpt-6-luna:openai \
      grok-4-7:grok llama-3-3-70b:meta-color mistral-large-3:mistral-color cohere-embed-v4:cohere-color \
      cohere-rerank-3-5:cohere-color titan-embed-v2:aws-color sd3-5-large:stability-color stable-image-ultra:stability-color; do
    want="data:image/png;base64,$(openssl base64 -A < "$STACK_DIR/catalog/icons/${n#*:}.png")"
    assert_eq "$(icon_url "${n%%:*}")" "$want"
  done
}

# 128x128 PNGs for Bedrock, 64x64 for OpenRouter; small, and the whole set stays modest.
test_logo_pngs_are_small_and_sized() {
  local f total=0
  for f in "$STACK_DIR"/catalog/icons/*.png "$STACK_DIR"/catalog/icons/or/*.png; do
    assert_eq "$(od -An -tx1 -N8 "$f" | tr -d ' \n')" "89504e470d0a1a0a"
    case "$f" in
      */or/*) assert_eq "$(od -An -tx1 -j16 -N8 "$f" | tr -d ' \n')" "0000004000000040"
              [ "$(wc -c < "$f")" -lt 4096 ] || { echo "$f is over 4 KB" >&2; return 1; } ;;
      *)      assert_eq "$(od -An -tx1 -j16 -N8 "$f" | tr -d ' \n')" "0000008000000080"
              [ "$(wc -c < "$f")" -lt 8192 ] || { echo "$f is over 8 KB" >&2; return 1; } ;;
    esac
    total=$((total + $(wc -c < "$f")))
  done
  [ "$total" -lt 153600 ] || { echo "logos total $total bytes" >&2; return 1; }
}

test_logo_license_and_attribution_ship_with_the_logos() {
  local l="$STACK_DIR/catalog/icons/LICENSE-lobe-icons"
  [ -r "$l" ] || { echo "no $l" >&2; return 1; }
  assert_contains "$(cat "$l")" "MIT License"
  assert_contains "$(cat "$l")" "Copyright (c) 2023 LobeHub"
  assert_contains "$(cat "$l")" "trademarks of their respective owners"
  assert_contains "$(cat "$STACK_DIR/README.md")" "catalog/icons/LICENSE-lobe-icons"
  assert_contains "$(cat "$STACK_DIR/README.md")" "trademarks of their respective owners"
}

test_owui_create_payload_carries_icon() {
  assert_contains "$(owui_model_json big B d '[]' false 'data:image/png;base64,AAA')" '"tags":[],"profile_image_url":"data:image/png;base64,AAA"}'
}

test_owui_our_icon_hashes_cover_current_logos_and_old_badges() {
  ICONS_DIR="$TMP/icons"; mkdir -p "$ICONS_DIR/or"
  printf 'png-bytes' > "$ICONS_DIR/a.png"; printf 'or-bytes' > "$ICONS_DIR/or/b.png"
  hashes="$(owui_our_icon_hashes)"
  for f in "$ICONS_DIR/a.png" "$ICONS_DIR/or/b.png"; do
    assert_contains " $hashes " " $(printf 'data:image/png;base64,%s' "$(openssl base64 -A < "$f")" | openssl dgst -sha256 | awk '{print $NF}') "
  done
  assert_eq "$(printf '%s\n' "$hashes" | wc -w | tr -d ' ')" "18"   # 2 + the 16 old badges (8 PNG, 8 SVG)
  ICONS_DIR="$TMP/none"; assert_eq "$(owui_our_icon_hashes)" "$(printf '%s' "$OWUI_LEGACY_ICON_HASHES" | tr '\n' ' ')"
}

test_owui_our_icon_hashes_are_kept_for_the_same_icons_and_made_again_for_others() {
  # (two openssl for each of the 60-odd icons took 0.7 s on a Mac, and a sync asked for them up to three times)
  ICONS_DIR="$TMP/icons"; mkdir -p "$ICONS_DIR/or" "$STATE_DIR"
  printf 'png-bytes' > "$ICONS_DIR/a.png"; printf 'or-bytes' > "$ICONS_DIR/or/b.png"
  local first n="$TMP/openssl-calls" want
  first="$(owui_our_icon_hashes)"
  [ -f "$STATE_DIR/owui-icon-hashes" ]
  openssl() { echo x >> "$n"; command openssl "$@"; }
  : > "$n"; assert_eq "$(owui_our_icon_hashes)" "$first"; assert_eq "$(wc -l < "$n" | tr -d ' ')" 0   # (the same icons: kept)
  # other bytes of the same size, one icon more, one fewer, a damaged record: made again, as with no record at all
  printf 'PNG-bytes' > "$ICONS_DIR/a.png"
  want="$(STATE_DIR="$TMP/no-state" owui_our_icon_hashes)"; [ "$want" != "$first" ]
  : > "$n"; assert_eq "$(owui_our_icon_hashes)" "$want"; [ "$(wc -l < "$n" | tr -d ' ')" -gt 0 ]
  printf 'c' > "$ICONS_DIR/or/c.png"; want="$(STATE_DIR="$TMP/no-state" owui_our_icon_hashes)"
  assert_eq "$(owui_our_icon_hashes)" "$want"
  rm -f "$ICONS_DIR/or/b.png" "$ICONS_DIR/or/c.png"; want="$(STATE_DIR="$TMP/no-state" owui_our_icon_hashes)"
  assert_eq "$(owui_our_icon_hashes)" "$want"
  printf 'v1 junk\n\n' > "$STATE_DIR/owui-icon-hashes"; assert_eq "$(owui_our_icon_hashes)" "$want"
  : > "$STATE_DIR/owui-icon-hashes"; assert_eq "$(owui_our_icon_hashes)" "$want"
  # (other old hashes: made again; a state folder it cannot write to: made each time, the same answer)
  OWUI_LEGACY_ICON_HASHES="$OWUI_LEGACY_ICON_HASHES feed"; assert_contains " $(owui_our_icon_hashes) " " feed "
  assert_eq "$(STATE_DIR="$TMP/no-state" owui_our_icon_hashes)" "$(owui_our_icon_hashes)"
  if [ "$(id -u)" != 0 ]; then
    rm -f "$STATE_DIR/owui-icon-hashes"; chmod 500 "$STATE_DIR"
    assert_eq "$(owui_our_icon_hashes)" "$(STATE_DIR="$TMP/no-state" owui_our_icon_hashes)"; chmod 700 "$STATE_DIR"
  fi
  unset -f openssl
}

# An install from 0.2.0 or older shows the generic two-letter badges; they are ours, so they get upgraded.
test_old_generic_badges_are_recognised_as_ours() {
  local f
  for f in "$STACK_DIR"/tests/fixtures/legacy-icons/*; do
    case "$f" in *.png) m=image/png ;; *) m=image/svg+xml ;; esac
    assert_contains " $(owui_our_icon_hashes) " " $(printf 'data:%s;base64,%s' "$m" "$(openssl base64 -A < "$f")" | openssl dgst -sha256 | awk '{print $NF}') "
  done
}

test_owui_merge_upgrades_our_icons_but_keeps_a_users_own() {
  _need_python || return 77
  _stub_owui
  ICONS_DIR="$TMP/icons"; mkdir -p "$ICONS_DIR"
  printf 'old-png' > "$ICONS_DIR/old.png"
  ours_png="data:image/png;base64,$(openssl base64 -A < "$ICONS_DIR/old.png")"
  badge="data:image/png;base64,$(openssl base64 -A < "$STACK_DIR/tests/fixtures/legacy-icons/anthropic.png")"
  ours_svg="data:image/svg+xml;base64,$(openssl base64 -A < "$STACK_DIR/tests/fixtures/legacy-icons/openai.svg")"
  hashes="$(owui_our_icon_hashes)"
  newer='data:image/png;base64,TkVXLVBORw=='
  # unset, empty, Open WebUI's default, our PNG, an old generic badge (PNG or SVG) -> replaced with the new icon
  for cur in '' '"profile_image_url":null,' '"profile_image_url":"",' '"profile_image_url":"/static/favicon.png",' \
      "\"profile_image_url\":\"$ours_png\"," "\"profile_image_url\":\"$badge\"," "\"profile_image_url\":\"$ours_svg\","; do
    out="$(printf '{"id":"big","name":"B","meta":{%s"description":"d","tags":[]}}' "$cur" | owui_merge_model B B d '[]' false "$newer" "$hashes")"
    assert_contains "$out" "\"profile_image_url\": \"$newer\""
  done
  # a user's own icons (a PNG, a URL, an SVG without being one of ours) -> untouched
  for mine in 'data:image/png;base64,iVBORw0KGgo=' 'https://example.test/me.png' \
      "data:image/svg+xml;base64,$(printf '<svg id="devos-ade-icon" v="mine"/>' | openssl base64 -A)"; do
    out="$(printf '{"id":"big","name":"B","meta":{"profile_image_url":"%s","description":"d","tags":[]}}' "$mine" | owui_merge_model B B d '[]' false "$newer" "$hashes")"
    assert_eq "$out" ""   # nothing to change
  done
  # without the hash list (older callers) only unset/default icons are filled in
  out="$(printf '{"id":"big","name":"B","meta":{"profile_image_url":"%s","description":"d","tags":[]}}' "$ours_png" | owui_merge_model B B d '[]' false "$newer")"
  assert_eq "$out" ""
}

test_sync_sends_our_icon_hashes_to_the_merge() {
  _need_python || return 77
  ICONS_DIR="$TMP/icons"; mkdir -p "$ICONS_DIR"; printf 'p' > "$ICONS_DIR/k.png"
  OWUI_OUR_ICONS="$(owui_our_icon_hashes)"
  owui_merge_model() { printf '%s\n' "$7" > "$TMP/hashes"; }
  _owui_get() { printf '{}' > "$2"; printf 200; }
  owui_upsert_model id N D desc '[]' false 'data:image/png;base64,AA' || return 1
  assert_eq "$(cat "$TMP/hashes")" "$OWUI_OUR_ICONS"
}

# --- one-run model sync (JON-972) ---

# Open WebUI with a store ($TMP/store.json, a list of models): /models/base lists it, /models/model?id= finds one
# (404 when absent). `dc` counts its calls in $TMP/execs and runs the local python3.
_stub_store() {
  _fixtures; STACK_DIR="$TMP"; mkdir -p "$TMP/litellm"
  printf 'big\nsmall\nemb\n' > "$TMP/litellm/enabled-models.txt"
  _stub_owui
  [ -e "$TMP/store.json" ] || printf '[]' > "$TMP/store.json"
  get_reply() {
    case "$1" in
      /api/v1/models/base) printf '200 %s' "$(cat "$TMP/store.json")" ;;
      /api/v1/models/model?id=*)
        python3 -c 'import json,sys
for m in json.load(open(sys.argv[1])):
    if m["id"] == sys.argv[2]:
        print("200 " + json.dumps(m)); break
else:
    print("404 {}")' "$TMP/store.json" "${1#*id=}" ;;
      *) echo '404 {}' ;;
    esac
  }
  dc() { echo x >> "$TMP/execs"; shift 3; "$@"; }
  : > "$TMP/execs"
}
_execs() { wc -l < "$TMP/execs" | tr -d ' '; }
# _seed_store: the store as a first sync leaves it (the create bodies)
_seed_store() {
  sync_openwebui_models >/dev/null 2>&1
  sed 's/^[^ ]* //' "$TMP/posts" | python3 -c 'import json,sys; print(json.dumps([json.loads(l) for l in sys.stdin if l.strip()]))' > "$TMP/store.json"
  : > "$TMP/posts"; : > "$TMP/execs"
}
# _store_edit PYTHON-STATEMENT-ON-m-BY-ID ID
_store_edit() {
  python3 -c 'import json,sys
d = json.load(open(sys.argv[1]))
for m in d:
    if m["id"] == sys.argv[3] and sys.argv[2] != "DROP":
        exec(sys.argv[2])
if sys.argv[2] == "DROP":
    d = [m for m in d if m["id"] != sys.argv[3]]
json.dump(d, open(sys.argv[1], "w"))' "$TMP/store.json" "$1" "$2"
}

test_sync_models_nothing_changed_is_one_exec_and_no_post() {
  _need_python || return 77
  _stub_store; _seed_store
  sync_openwebui_models > "$TMP/o" 2>&1
  assert_eq "$(cat "$TMP/posts")" ""
  [ "$(_execs)" -le 2 ] || { echo "dc exec calls: $(_execs)" >&2; return 1; }
  assert_contains "$(cat "$TMP/o")" "5 models"   # big, old-big, legacy, small, emb
}

test_sync_models_exec_count_does_not_grow_with_models() {
  _need_python || return 77
  _stub_store
  printf 'big\nsmall\nemb\nrr\nimg\n' > "$TMP/litellm/enabled-models.txt"
  _seed_store
  sync_openwebui_models >/dev/null 2>&1
  [ "$(_execs)" -le 2 ] || { echo "dc exec calls: $(_execs)" >&2; return 1; }
  assert_eq "$(cat "$TMP/posts")" ""
}

test_sync_models_one_changed_model_one_post_same_body_as_before() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["meta"]["description"] = "stale"; m["meta"]["tags"].append({"name": "mine"})' small
  python3 -c 'import json; print(json.dumps([m for m in json.load(open("'"$TMP"'/store.json")) if m["id"] == "small"][0]))' > "$TMP/one.json"
  want="$(owui_merge_model "$(owui_model_name small chat)" "$(display_name small)" "AWS Bedrock · $(price_label small)" "$(owui_tags_json small chat)" false "" "" < "$TMP/one.json")"
  : > "$TMP/execs"
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(cat "$TMP/posts")" "/api/v1/models/model/update $want"
  [ "$(_execs)" -le 2 ] || return 1
}

test_sync_models_new_model_is_created_with_the_old_body() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit DROP small
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(cat "$TMP/posts")" "/api/v1/models/create $(owui_model_json small "$(owui_model_name small chat)" "AWS Bedrock · $(price_label small)" "$(owui_tags_json small chat)" false "")"
  [ "$(_execs)" -le 2 ] || return 1
}

test_sync_models_hides_aliases_and_helpers() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["meta"].pop("hidden", None)' old-big
  _store_edit 'm["meta"].pop("hidden", None)' emb
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(grep -c . "$TMP/posts")" 2
  assert_contains "$(grep '"id": "old-big"' "$TMP/posts")" '"hidden": true'
  assert_contains "$(grep '"id": "emb"' "$TMP/posts")" '"hidden": true'
  [ "$(_execs)" -le 2 ] || return 1
}

test_sync_models_honours_models_hidden_and_shows_them_again() {
  _need_python || return 77
  _stub_store; _seed_store
  set_env MODELS_HIDDEN small
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(grep -c . "$TMP/posts")" 1
  assert_contains "$(cat "$TMP/posts")" '"hidden": true, "devos_ade_hidden": true'
  # what Open WebUI now holds
  p="$(sed 's/^[^ ]* //' "$TMP/posts")"
  python3 -c 'import json,sys
b = json.loads(sys.argv[1]); d = [m for m in json.load(open(sys.argv[2])) if m["id"] != "small"]
json.dump(d + [b], open(sys.argv[2], "w"))' "$p" "$TMP/store.json"
  : > "$TMP/posts"
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(cat "$TMP/posts")" ""
  set_env MODELS_HIDDEN ""
  sync_openwebui_models >/dev/null 2>&1
  assert_contains "$(cat "$TMP/posts")" '"hidden": false'
  assert_not_contains "$(cat "$TMP/posts")" _hidden\"
}

# meta.bedrock_now_hidden (up to v0.84.0) is the stack's mark too: the pass that writes the model moves it to
# meta.devos_ade_hidden; a model hidden in Chat's own settings (no mark) is never shown again by the stack.
test_sync_models_moves_the_old_hidden_marker() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["meta"]["hidden"] = True; m["meta"]["bedrock_now_hidden"] = True' small
  set_env MODELS_HIDDEN small
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(grep -c . "$TMP/posts")" 1
  assert_contains "$(cat "$TMP/posts")" '"hidden": true, "devos_ade_hidden": true'
  assert_not_contains "$(cat "$TMP/posts")" bedrock_now_hidden
  # (the same, kept: nothing is posted again)
  p="$(sed 's/^[^ ]* //' "$TMP/posts")"
  python3 -c 'import json,sys
b = json.loads(sys.argv[1]); d = [m for m in json.load(open(sys.argv[2])) if m["id"] != "small"]
json.dump(d + [b], open(sys.argv[2], "w"))' "$p" "$TMP/store.json"
  : > "$TMP/posts"; sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(cat "$TMP/posts")" ""
  # not asked to hide it any more: shown again, no mark of either name left
  _store_edit 'm["meta"].pop("devos_ade_hidden", None); m["meta"]["bedrock_now_hidden"] = True' small
  set_env MODELS_HIDDEN ""
  sync_openwebui_models >/dev/null 2>&1
  assert_contains "$(cat "$TMP/posts")" '"hidden": false'
  assert_not_contains "$(cat "$TMP/posts")" _hidden\"
}

test_hidden_merge_reads_both_marks_and_never_shows_the_users_own() {
  _need_python || return 77
  _stub_owui
  # the old mark alone, still wanted hidden: moved
  out="$(printf '{"id":"m","meta":{"hidden":true,"bedrock_now_hidden":true}}' | owui_hidden_merge true)"
  assert_contains "$out" '"devos_ade_hidden": true'; assert_not_contains "$out" bedrock_now_hidden
  # both marks: the new one kept, the old one dropped
  out="$(printf '{"id":"m","meta":{"hidden":true,"bedrock_now_hidden":true,"devos_ade_hidden":true}}' | owui_hidden_merge true)"
  assert_contains "$out" '"devos_ade_hidden": true'; assert_not_contains "$out" bedrock_now_hidden
  out="$(printf '{"id":"m","meta":{"hidden":true,"bedrock_now_hidden":true}}' | owui_hidden_merge false)"
  assert_contains "$out" '"hidden": false'; assert_not_contains "$out" _hidden\"
  # hidden by the user, no mark: left hidden
  assert_eq "$(printf '{"id":"m","meta":{"hidden":true}}' | owui_hidden_merge false)" ""
}

test_sync_models_keeps_the_users_edits() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["name"] = "My Big"; m["params"] = {"system": "Be terse"}; m["meta"]["description"] = "mine"; m["meta"]["tags"] = [{"name": "keep"}]' big
  sync_openwebui_models >/dev/null 2>&1
  p="$(cat "$TMP/posts")"
  assert_eq "$(grep -c . "$TMP/posts")" 1
  assert_contains "$p" '"name": "My Big"'
  assert_contains "$p" '"system": "Be terse"'
  assert_contains "$p" '{"name": "keep"}'
  assert_contains "$p" 'AWS Bedrock'   # the description is ours again, as before
}

test_sync_models_falls_back_to_per_model_when_the_one_run_fails() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["meta"]["description"] = "stale"' small
  python3 -c 'import json; print(json.dumps([m for m in json.load(open("'"$TMP"'/store.json")) if m["id"] == "small"][0]))' > "$TMP/one.json"
  want="$(owui_merge_model "$(owui_model_name small chat)" "$(display_name small)" "AWS Bedrock · $(price_label small)" "$(owui_tags_json small chat)" false "" "" < "$TMP/one.json")"
  # the first exec (the one run) fails, the rest work
  dc() { echo x >> "$TMP/execs"; [ "$(_execs)" != 1 ] || { cat > /dev/null; return 1; }; shift 3; "$@"; }
  : > "$TMP/execs"
  sync_openwebui_models > "$TMP/o" 2>&1
  assert_eq "$(cat "$TMP/posts")" "/api/v1/models/model/update $want"
  [ "$(_execs)" -gt 2 ] || return 1
  assert_contains "$(cat "$TMP/o")" "5 models"
}

test_sync_models_failed_post_names_the_model() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["meta"]["description"] = "stale"' small
  POST_CODE=403 sync_openwebui_models > "$TMP/o" 2>&1
  assert_contains "$(cat "$TMP/o")" "could not update small (HTTP 403"
  assert_contains "$(cat "$TMP/o")" "1 Open WebUI model update(s) failed"
}

test_cost_filter_unchanged_update_is_one_exec() {
  _need_python || return 77
  _stub_filter
  printf 'OWUI_COST_FILTER_INSTALLED=true\n' >> "$ENV_FILE"
  FUNC_REPLY='200 {"id":"bedrock_cost","content":"x = 1\n","is_active":true,"is_global":true}'
  VALVES_REPLY="200 {\"prices_json\":\"$(cost_prices_json | sed 's/"/\\"/g')\"}"
  dc() { echo x >> "$TMP/execs"; shift 3; "$@"; }
  : > "$TMP/execs"
  owui_install_cost_filter 2>/dev/null
  assert_eq "$(cat "$TMP/posts")" ""
  assert_eq "$(_execs)" 1
}

test_budget_banner_nothing_to_show_or_clear_is_no_exec() {
  _stub_owui
  budget_key_lines() { :; }
  get_reply() { echo '200 [{"id":"someone-elses","type":"info","content":"hi"}]'; }
  dc() { echo x >> "$TMP/execs"; shift 3; "$@"; }
  : > "$TMP/execs"
  sync_budget_banner 2>/dev/null
  assert_eq "$(cat "$TMP/posts")" ""
  assert_eq "$(_execs)" 0
}

# --- one-run model sync: real list shape, partial output, malformed lines (JON-972 review) ---

test_sync_models_update_keeps_everything_in_open_webuis_real_list_shape() {
  _need_python || return 77
  _stub_store; _seed_store
  # GET /api/v1/models/base items are full ModelResponse objects (Open WebUI v0.12.4)
  _store_edit 'm.update({"user_id": "u1", "version_id": "v9", "created_at": 1700000000, "updated_at": 1700000100, "is_active": False, "base_model_id": None})
m["params"] = {"system": "Be terse", "temperature": 0.2}
m["meta"]["custom_x"] = {"keep": [1, 2]}
m["meta"]["description"] = "stale"
m["access_grants"] = [{"id": "g1", "resource_type": "model", "resource_id": "big", "principal_type": "group", "principal_id": "grp", "permission": "read", "created_at": 1700000000}]' big
  sync_openwebui_models >/dev/null 2>&1
  assert_eq "$(grep -c . "$TMP/posts")" 1
  sed 's/^[^ ]* //' "$TMP/posts" | python3 -c 'import json,sys
b = json.load(sys.stdin)
assert b["params"] == {"system": "Be terse", "temperature": 0.2}, b["params"]
assert b["meta"]["custom_x"] == {"keep": [1, 2]}, b["meta"]
assert b["is_active"] is False and b["user_id"] == "u1" and b["version_id"] == "v9", b
assert b["access_grants"][0]["principal_id"] == "grp", b
assert b["created_at"] == 1700000000 and b["updated_at"] == 1700000100, b
assert b["meta"]["description"].startswith("AWS Bedrock"), b' || return 1
}

# The one-run sync builds its update bodies from GET /api/v1/models/base. That it returns the whole model (params, meta,
# access grants) and that /models/model/update replaces params and meta from the form but leaves grants alone was read in
# Open WebUI's v0.12.4 source, and again in v0.13.5's (routers/models.py, models/models.py _write_model): /base returns
# ModelModel (now with version_id); an update replaces name, params and meta, writes grants only for a new model, keeps
# is_active and params.model_controls when the form leaves them out, and adds a history row only when the model changed.
test_open_webui_pin_is_the_one_whose_models_base_was_checked() {
  grep -q 'ghcr.io/open-webui/open-webui:v0.13.5-slim@' "$STACK_DIR/compose.yaml" || {
    echo "Open WebUI was bumped: before changing this pin, re-check that GET /api/v1/models/base still returns the full model" >&2
    echo "(params, meta, access_grants, is_active) and that /api/v1/models/model/update still replaces only params and meta;" >&2
    echo "sync_openwebui_models (lib/owui.sh) posts updates built from that list. Then update this test." >&2
    return 1
  }
}

test_sync_models_incomplete_output_falls_back_and_says_why() {
  _need_python || return 77
  _stub_store; _seed_store
  _store_edit 'm["meta"]["description"] = "stale"' small
  dc() { echo x >> "$TMP/execs"; if [ "$(_execs)" = 1 ]; then cat > /dev/null; printf 'UPDATE\tbig\t0\t{}\n'; return 0; fi; shift 3; "$@"; }
  sync_openwebui_models > "$TMP/o" 2>&1
  assert_contains "$(cat "$TMP/o")" "the one-run model sync did not work (incomplete output); updating models one by one"
  assert_eq "$(grep -c . "$TMP/posts")" 1
  assert_contains "$(cat "$TMP/posts")" '"id": "small"'
}

test_sync_models_fallback_names_the_reason() {
  _need_python || return 77
  _stub_store; _seed_store
  dc() { cat > /dev/null; return 1; }
  sync_openwebui_models > "$TMP/o" 2>&1
  assert_contains "$(cat "$TMP/o")" "the one-run model sync did not work (exec failed)"
  get_reply() { echo '503 {}'; }
  sync_openwebui_models > "$TMP/o" 2>&1
  assert_contains "$(cat "$TMP/o")" "the one-run model sync did not work (HTTP 503)"
}

test_sync_models_counts_an_unreadable_wanted_line_as_failed() {
  _need_python || return 77
  _stub_store; _seed_store
  _owui_models_wanted() { printf 'broken-model\tonly two\n'; }
  sync_openwebui_models > "$TMP/o" 2>&1
  assert_contains "$(cat "$TMP/o")" "could not update broken-model"
  assert_contains "$(cat "$TMP/o")" "1 Open WebUI model update(s) failed"
}
