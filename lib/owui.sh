# shellcheck shell=bash
# Open WebUI experience (friendly model names, hidden helper models, the cost filter function, budget
# banners) and the LiteLLM database admin. Needs lib/common.sh, lib/models.sh and lib/commands.sh.
# Everything here is best-effort during setup: failures warn, never abort.
# Open WebUI publishes no port: every call goes through Caddy (lib/portal.sh) with the portal session the
# caller opened (portal_session_or_die / portal_session_start … portal_session_end) plus OPENWEBUI_API_KEY.

DISPLAY_CATALOG="${DISPLAY_CATALOG:-$STACK_DIR/catalog/display.tsv}"
COST_FILTER_ID=bedrock_cost
COST_FILTER_FILE="${COST_FILTER_FILE:-$STACK_DIR/owui/functions/bedrock_cost.py}"
HANDOFF_ACTION_ID=make_project
HANDOFF_ACTION_FILE="${HANDOFF_ACTION_FILE:-$STACK_DIR/owui/functions/make_project.py}"
LITELLM_DB_ADMIN_ID=devos-ade-admin
# The admin's user id up to v0.84.0. A store the rename did not reach (the update could not run it) still has this one:
# litellm_admin_id picks whichever exists, the new id first. Dropping this one is for a later release.
LITELLM_DB_ADMIN_ID_OLD=bedrock-now-admin


# --- friendly names and tiers (catalog/display.tsv) ---

# display_field NAME COLUMN(2=display_name 3=icon 4=tags) -> value, empty when missing or "-"
display_field() {
  [ -r "$DISPLAY_CATALOG" ] || return 0
  tr -d '\r' < "$DISPLAY_CATALOG" | N="$1" awk -F'\t' -v c="$2" \
    '!f && !/^[[:space:]]*#/ && $1 == ENVIRON["N"] { if ($c != "-") print $c; f = 1 }'
}

display_name() { local d; d="$(display_field "$1" 2)"; printf '%s\n' "${d:-$1}"; }

ICONS_DIR="${ICONS_DIR:-$STACK_DIR/catalog/icons}"

# icon_url NAME -> the picker icon for NAME: catalog/icons/<key>.png (a provider logo from lobe-icons, 128x128,
# rendered by catalog/icons/build.sh) as an inline data:image/png URI (no network needed), a
# data:/http(s)/absolute URL as written, or nothing. PNG, not SVG: Open WebUI only keeps png/jpeg/gif/webp
# data URIs (an SVG one is silently stored as no icon).
icon_url() { _icon_url_of "$(display_field "$1" 3)"; }
# _icon_url_of VALUE (display.tsv's icon column) -> the URL icon_url gives for it
_icon_url_of() {
  case "$1" in
    '') ;;
    data:* | http://* | https://* | /*) printf '%s\n' "$1" ;;
    *[!a-z0-9_-]*) ;;
    *) [ -r "$ICONS_DIR/$1.png" ] && printf 'data:image/png;base64,%s\n' "$(openssl base64 -A < "$ICONS_DIR/$1.png")" ;;
  esac
  return 0
}

# sha256 of the data: URIs of the generic two-letter badges this project's 0.1.x-0.2.0 sent (catalog/icons/
# {amazon,anthropic,cohere,meta,mistral,openai,stability,xai}.png and the .svg ones before that). Models
# still showing one of them get the real logo; an icon the user picked is never one of these.
OWUI_LEGACY_ICON_HASHES='7504a6fae0e5521cc79d58e0c69a39af32ae357c5e984decc912e118427a0c2d
7502060cee56a99f76bcfcbdc3fffea6e376f4ff48039a87945f41536373c802
49d493375866ab791e7d97d008d6abaaad4d29a282091d229c7d7d7fd78f824e
d5b8e897fc2949ee5c2ec6c2ef99959700e3a8a01e98ab3f12315f60ba09c797
7966a1fedc02221fd37a27d4e648c7be95fe1f85a8f4fcdc7226a3d4735f7a2d
fdcf78164abb1674e7fab250c028aa7b588293e2531a398510c266a9c1c8ec0a
35c856567f6ca60c038e80b122b8a0e5c518838e642fc6f83bd9ce0f5ad05f70
72c2def73f19a28d147b6eae5f7c6f848b37f81fae608abdc1f644e22dfefb4d
f7eb161dc0351c923afbff51cce38e913b6f5de08a6c2e882b57650d77eb2033
431ea8da288ff86889c3668d06719ebf96aa910e4c0ade8c81604411ec1f2621
03c06c7fb8626dcd2cbabed243f89f934f3975afc4c41014122712809240b1b8
03254f1286174c3209e72f0b890b7a05fba5532ed5ae203eccaaf3035b4fba30
bc024cae81e96d54737c8b86c3ebe566e35ab14d4b55d2de8ab1ee26dbc82643
a4133ed7d206cc3085720a2ddaba28096063215df0a467f8ebdd1b39105602c5
a5f161255ef7a5ad3ac4246fc69030669eb285c5b031e3b0386763f40a867638
839b5b09509ae3bb69fd392f50ee1dd04b00dedfc4098926b22d6f4531ca6806'

# icon_data_uri FILE -> data:image/png;base64,… (FILE is a PNG)
icon_data_uri() { printf 'data:image/png;base64,%s' "$(openssl base64 -A < "$1")"; }

# owui_our_icon_hashes -> the sha256 of every data: URI DevOS ADE sends (catalog/icons/*.png and
# catalog/icons/or/*.png) or used to send (OWUI_LEGACY_ICON_HASHES), space-separated: how owui_merge_model
# and the OpenRouter sync tell our icons from one the user picked. Kept in .state/owui-icon-hashes under a checksum
# of the icons (their names, sizes and contents) and the old hashes, and made again for any other set: two openssl
# for each of the 60-odd icons took 0.7 s on a Mac, and a sync asked for them up to three times (JON-972).
owui_our_icon_hashes() {
  local f out='' key rec="$STATE_DIR/owui-icon-hashes" k1='' h1='' tmp
  key="$({ cksum "$ICONS_DIR"/*.png "$ICONS_DIR"/or/*.png 2>/dev/null || true; printf '%s\n' "$OWUI_LEGACY_ICON_HASHES"; } | cksum)"
  [ ! -f "$rec" ] || { IFS= read -r k1; IFS= read -r h1; } < "$rec" 2>/dev/null || true
  if [ "$k1" = "v1 $key" ] && [ -n "$h1" ]; then printf '%s\n' "$h1"; return 0; fi
  for f in "$ICONS_DIR"/*.png "$ICONS_DIR"/or/*.png; do
    [ -r "$f" ] || continue
    out="$out $(icon_data_uri "$f" | openssl dgst -sha256 | awk '{print $NF}')"
  done
  out="$(printf '%s %s' "${out# }" "$OWUI_LEGACY_ICON_HASHES" | tr '\n' ' ' | tr -s ' ' | sed 's/^ //; s/ $//')"
  printf '%s\n' "$out"
  [ -d "$STATE_DIR" ] && tmp="$(mktemp "$STATE_DIR/.owui-icon-hashes.XXXXXX" 2>/dev/null)" || return 0
  { printf 'v1 %s\n%s\n' "$key" "$out" > "$tmp" && chmod 644 "$tmp" && mv -f "$tmp" "$rec"; } 2>/dev/null || rm -f "$tmp"
  return 0
}

# model_tier NAME -> "$" (< $0.50), "$$" (< $3.00) or "$$$" by input price per 1M tokens; empty without one.
# Input price alone keeps the tiers stable and easy to explain; output is usually 4-5x input on Bedrock.
model_tier() {
  local in; in="$(price_field "$1" in)"
  [ -n "$in" ] || return 0
  awk -v p="$in" 'BEGIN { if (p < 0.5) print "$"; else if (p < 3) print "$$"; else print "$$$" }'
}

# owui_model_name NAME MODE -> what Open WebUI's picker shows: "Claude Sonnet 5.5 · $$" for chat models
owui_model_name() {
  local d t; d="$(display_name "$1")"
  [ "$2" = chat ] && t="$(model_tier "$1")" || t=''
  if [ -n "$t" ]; then printf '%s · %s\n' "$d" "$t"; else printf '%s\n' "$d"; fi
}

# owui_tags_json NAME MODE -> [{"name":"$$"},{"name":"Bedrock"},{"name":"Anthropic"}]
owui_tags_json() {
  local t extra out='' tag
  [ "$2" = chat ] && t="$(model_tier "$1")" || t=''
  [ -z "$t" ] || out="{\"name\":\"$t\"},"
  out="$out{\"name\":\"Bedrock\"}"
  extra="$(display_field "$1" 4)"
  if [ -n "$extra" ]; then
    local -a tags
    IFS=, read -r -a tags <<< "$extra"
    for tag in ${tags[@]+"${tags[@]}"}; do [ -z "$tag" ] || out="$out,{\"name\":\"$tag\"}"; done
  fi
  printf '[%s]\n' "$out"
}

# --- Open WebUI API helpers (OPENWEBUI_API_KEY = the admin's API key; through Caddy at chat.PORTAL_HOST) ---

# _owui_get PATH OUTFILE -> HTTP status (000 = no answer)
_owui_get() {
  portal_curl_auth "$(get_env OPENWEBUI_API_KEY)" chat "$1" -sS -m 30 -o "$2" -w '%{http_code}' 2>/dev/null || true
}

# _owui_post PATH JSON OUTFILE -> HTTP status (000 = no answer). The body goes through a mode-600 file.
_owui_post() {
  local body; body="$(mktemp)"; chmod 600 "$body"; printf '%s' "$2" > "$body"
  portal_curl_auth "$(get_env OPENWEBUI_API_KEY)" chat "$1" -sS -m 30 -X POST -o "$3" -w '%{http_code}' \
    -H 'Content-Type: application/json' --data-binary "@$body" 2>/dev/null || true
  rm -f "$body"
}

# _owui_py SCRIPT ARGS... — Python inside the open-webui container (no jq/python needed on the host)
_owui_py() { local s="$1"; shift; dc exec -T open-webui python3 -c "$s" "$@"; }

# --- models: friendly names, prices, hidden helper models ---

# owui_model_json ID NAME DESCRIPTION TAGS_JSON HIDDEN(true|false) [ICON_URL] -> Open WebUI v0.12 ModelForm for
# a NEW base-model override (same id as the LiteLLM model, base_model_id null) readable by every user.
# No JSON escaping: ids/names come from catalog/*.tsv, descriptions from price_label and icons are
# base64/URLs (no quotes/backslashes).
owui_model_json() {
  local extra=''
  [ "$5" = true ] && extra=',"hidden":true'
  [ -z "${6:-}" ] || extra="$extra,\"profile_image_url\":\"$6\""
  printf '{"id":"%s","name":"%s","base_model_id":null,"meta":{"description":"%s","tags":%s%s},"params":{},"access_grants":[{"principal_type":"user","principal_id":"*","permission":"read"}],"is_active":true}' \
    "$1" "$2" "$3" "$4" "$extra"
}

# owui_merge_model NAME DISPLAY DESCRIPTION TAGS_JSON HIDDEN ICON_URL [OUR_ICON_HASHES] < model JSON (GET /api/v1/models/model)
# -> the updated JSON, or nothing when it is already up to date. User customisations survive:
#   - name changes only while it is still one we generated (the id, DISPLAY, or "DISPLAY · <tier>");
#   - user tags are kept, but ours (tier, "Bedrock", the display.tsv tags) are re-added every setup;
#   - the icon changes only while it is unset, Open WebUI's default, or one of ours: a data: URI whose
#     sha256 is in OUR_ICON_HASHES (owui_our_icon_hashes: current logos and the old generic badges);
#   - hidden is set only when the user never chose (an unhidden helper model stays visible);
#   - params, capabilities, knowledge, system prompt and access grants are untouched.
# Known leftovers: after a display_name change in catalog/display.tsv the old generated name no longer
# matches, so it stays until renamed by hand; a vendor tag removed from display.tsv stays as a user tag.
owui_merge_model() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import hashlib, json, sys
name, display, desc, tags, hidden, icon = sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4]), sys.argv[5] == "true", sys.argv[6]
our_icons = set(sys.argv[7].split()) if len(sys.argv) > 7 else set()
def our_icon(url):
    return url.startswith("data:") and hashlib.sha256(url.encode()).hexdigest() in our_icons
d = json.load(sys.stdin)
before = json.dumps(d, sort_keys=True)
meta = d.get("meta") if isinstance(d.get("meta"), dict) else {}
d["meta"] = meta
meta["description"] = desc
cur = d.get("name") or ""
if cur in ("", d.get("id"), display) or cur.startswith(display + " · "):
    d["name"] = name
ours = {"$", "$$", "$$$", "Bedrock"} | {t["name"] for t in tags}
kept = [t for t in (meta.get("tags") or []) if isinstance(t, dict) and t.get("name") not in ours]
meta["tags"] = tags + kept
if hidden and "hidden" not in meta:
    meta["hidden"] = True
cur_icon = meta.get("profile_image_url")
if icon and (cur_icon in (None, "", "/static/favicon.png") or (isinstance(cur_icon, str) and our_icon(cur_icon))):
    meta["profile_image_url"] = icon
if json.dumps(d, sort_keys=True) != before:
    json.dump(d, sys.stdout)' "$@"
}

# owui_upsert_model ID NAME DISPLAY DESCRIPTION TAGS_JSON HIDDEN [ICON_URL] -> 0 when Open WebUI is up to
# date. On failure OWUI_ERR says why. OWUI_OUR_ICONS (owui_our_icon_hashes) says which icons are ours.
owui_upsert_model() {
  local tmp code body
  tmp="$(mktemp)"
  code="$(_owui_get "/api/v1/models/model?id=$1" "$tmp")"
  if [ "$code" = 200 ]; then
    if ! body="$(owui_merge_model "$2" "$3" "$4" "$5" "$6" "${7:-}" "${OWUI_OUR_ICONS:-}" < "$tmp" 2>/dev/null)"; then
      OWUI_ERR="could not edit its existing settings safely, so they were left untouched"; rm -f "$tmp"; return 1
    fi
    [ -n "$body" ] || { rm -f "$tmp"; return 0; }
    code="$(_owui_post /api/v1/models/model/update "$body" "$tmp")"
  else
    body="$(owui_model_json "$1" "$2" "$4" "$5" "$6" "${7:-}")"
    code="$(_owui_post /api/v1/models/create "$body" "$tmp")"
  fi
  [ "$code" = 200 ] || { OWUI_ERR="HTTP $code: $(head -c 200 "$tmp" | tr '\n' ' ')"; rm -f "$tmp"; return 1; }
  rm -f "$tmp"
}

# OWUI_MODELS_SYNC_PY — the merge of owui_merge_model and owui_hidden_merge for every Bedrock model in one run (JON-972:
# one `docker compose exec` instead of two per model). stdin: one tab-separated line per wanted model (id, name, display,
# description, tags JSON, hidden, icon, MODELS_HIDDEN wish: true/false, or "-" for a model it does not govern), then
# "---existing---" and Open WebUI's models (GET /api/v1/models/base). argv[1]: our icon hashes. stdout: "CREATE<TAB>id"
# (not there yet), "UPDATE<TAB>id<TAB>1|0 (the MODELS_HIDDEN part changed)<TAB>JSON" (the POST body), "BAD<TAB>id" (a
# wanted line it could not read) and, always last, "UNCHANGED<TAB>n" (no such line: the output is incomplete).
# Keep the merge rules in step with owui_merge_model and owui_hidden_merge above.
# shellcheck disable=SC2016  # Python source, not shell
OWUI_MODELS_SYNC_PY='import hashlib, json, sys
raw = sys.stdin.read()
want_txt, _, rest = raw.partition("---existing---\n")
existing = json.loads(rest or "[]")
if isinstance(existing, dict):
    existing = existing.get("items") or existing.get("data") or []
our_icons = set(sys.argv[1].split()) if len(sys.argv) > 1 else set()
def our_icon(url):
    return url.startswith("data:") and hashlib.sha256(url.encode()).hexdigest() in our_icons
by_id = {m.get("id"): m for m in existing if isinstance(m, dict)}
unchanged = 0
for line in want_txt.splitlines():
    f = line.split("\t")
    if len(f) < 8:
        print("BAD\t" + (f[0] if f and f[0] else "?"))
        continue
    mid, name, display, desc, tags, hidden, icon, wish = f[:8]
    try:
        tags, hidden = json.loads(tags), hidden == "true"
    except ValueError:
        print("BAD\t" + mid)
        continue
    cur_d = by_id.get(mid)
    if cur_d is None:
        print("CREATE\t" + mid)
        continue
    d = json.loads(json.dumps(cur_d))
    before = json.dumps(d, sort_keys=True)
    meta = d.get("meta") if isinstance(d.get("meta"), dict) else {}
    d["meta"] = meta
    if "bedrock_now_hidden" in meta:
        old_hidden = meta.pop("bedrock_now_hidden")
        if "devos_ade_hidden" not in meta and old_hidden:
            meta["devos_ade_hidden"] = old_hidden
    meta["description"] = desc
    cur = d.get("name") or ""
    if cur in ("", d.get("id"), display) or cur.startswith(display + " \u00b7 "):
        d["name"] = name
    ours = {"$", "$$", "$$$", "Bedrock"} | {t["name"] for t in tags}
    kept = [t for t in (meta.get("tags") or []) if isinstance(t, dict) and t.get("name") not in ours]
    meta["tags"] = tags + kept
    if hidden and "hidden" not in meta:
        meta["hidden"] = True
    cur_icon = meta.get("profile_image_url")
    if icon and (cur_icon in (None, "", "/static/favicon.png") or (isinstance(cur_icon, str) and our_icon(cur_icon))):
        meta["profile_image_url"] = icon
    mid_state = json.dumps(d, sort_keys=True)
    if wish == "true":
        meta["hidden"] = True
        meta["devos_ade_hidden"] = True
    elif wish == "false" and meta.get("devos_ade_hidden"):
        meta["hidden"] = False
        meta.pop("devos_ade_hidden", None)
    after = json.dumps(d, sort_keys=True)
    if after == before:
        unchanged += 1
    else:
        print("UPDATE\t%s\t%d\t%s" % (mid, 1 if after != mid_state else 0, json.dumps(d)))
print("UNCHANGED\t%d" % unchanged)'

# _owui_hide_one NAME WANT -> 0 changed, 1 nothing to change (or no answer), 2 the update failed. As owui_apply_hidden
# does for each model; sync_openwebui_models uses it for a model it has just created.
_owui_hide_one() {
  local tmp code body rc=1
  tmp="$(mktemp)"
  code="$(_owui_get "/api/v1/models/model?id=$1" "$tmp")"
  if [ "$code" = 200 ] && body="$(owui_hidden_merge "$2" < "$tmp" 2>/dev/null)" && [ -n "$body" ]; then
    code="$(_owui_post /api/v1/models/model/update "$body" "$tmp")"
    if [ "$code" = 200 ]; then rc=0; else warn "Open WebUI: could not change whether $1 is shown (HTTP $code)"; rc=2; fi
  elif [ "$code" != 200 ]; then rc=2
  fi
  rm -f "$tmp"; return "$rc"
}

# _owui_create_wanted ID WANTFILE -> creates the model from its line in WANTFILE (the body owui_model_json makes, as
# before); sets OWUI_WISH to its MODELS_HIDDEN wish. A create the list did not expect (the list was cut short, the
# model exists) goes the per-model way, which merges instead.
_owui_create_wanted() {
  local row  # cut, not read: an empty icon must stay a field
  row="$(awk -F'\t' -v id="$1" '$1 == id { print; exit }' "$2")"
  OWUI_WISH="$(printf '%s' "$row" | cut -f8)"
  owui_upsert_model "$1" "$(printf '%s' "$row" | cut -f2)" "$(printf '%s' "$row" | cut -f3)" "$(printf '%s' "$row" | cut -f4)" \
    "$(printf '%s' "$row" | cut -f5)" "$(printf '%s' "$row" | cut -f6)" "$(printf '%s' "$row" | cut -f7)"
}

# _owui_models_wanted -> one tab-separated line per enabled model and alias (OWUI_MODELS_SYNC_PY's stdin): name, picker
# name, display name, description, tags, hidden, icon, wish. One awk reads the catalog, prices.tsv, display.tsv, the
# enabled list and MODELS_HIDDEN and writes what price_label, owui_model_name, display_name and owui_tags_json say for
# each, with the icon column as display.tsv has it; each of those is then made into its URL once (_icon_url_of). The
# per-model helpers took about 80 ms a model (JON-972). tests/test_owui_wanted_identity.sh holds it to them, byte for
# byte: a catalog row splits as bash's read with IFS=TAB does (a run of tabs is one break; leading and trailing ones
# go), each file's first row for a name counts, CRs are dropped, and prices compare as numbers. Two cases read
# differently, on purpose: a name matches a row of the same name only (the helpers' awk took "1.0" for "1", as
# numbers), and an enabled name that starts with "-" counts (the helpers' grep took it for an option).
_owui_models_wanted() {
  local rows map v
  rows="$(mktemp)" || return 0
  map="$(mktemp)" || { rm -f "$rows"; return 0; }
  F_EN="$(_enabled_or_all)" F_PRICES="$PRICES" F_DISP="$DISPLAY_CATALOG" F_HIDDEN="$(get_env MODELS_HIDDEN)" awk '
    function rd(f, arr,    l, a) {
      while ((getline l < f) > 0) { gsub(/\r/, "", l); if (l ~ /^[[:space:]]*#/) continue; split(l, a, "\t"); if (!(a[1] in arr)) arr[a[1]] = l }
      close(f)
    }
    function df(n, c,    a) { if (!(n in D)) return ""; split(D[n], a, "\t"); return a[c] == "-" ? "" : a[c] }
    function pf(n, i,    a) { if (!(n in P)) return ""; split(P[n], a, "\t"); return (a[i + 1] != "-" && a[i + 1] != "") ? a[i + 1] : "" }
    function money(v,    s) { s = sprintf("%.4f", v); while (s ~ /\.[0-9][0-9][0-9]+$/ && s ~ /0$/) s = substr(s, 1, length(s) - 1); return "$" s }
    function tier(n,    p) { p = pf(n, 1); if (p == "") return ""; if (p < 0.5) return "$"; if (p < 3) return "$$"; return "$$$" }
    function plabel(n,    i, o, im, q) {
      i = pf(n, 1); o = pf(n, 2); im = pf(n, 5); q = pf(n, 6)
      if (i != "" && o != "") return money(i) " in / " money(o) " out per 1M tokens"
      if (i != "") return money(i) " per 1M tokens"
      if (im != "") return money(im) " per image"
      if (q != "") return money((q * 1000) "") " per 1K queries"
      return "price not in catalog"
    }
    BEGIN {
      if (ENVIRON["F_PRICES"] != "") rd(ENVIRON["F_PRICES"], P)
      if (ENVIRON["F_DISP"] != "") rd(ENVIRON["F_DISP"], D)
      en = ENVIRON["F_EN"]
      if (en != "") { while ((getline l < en) > 0) E[l] = 1; close(en) }
      hid = "," ENVIRON["F_HIDDEN"] ","
    }
    {
      l = $0; sub(/^\t+/, "", l); sub(/\t+$/, "", l); split(l, f, /\t+/)
      n = f[1]; mode = f[2]; al = f[4]
      if (en != "" && !(n in E)) next
      price = plabel(n)
      t = mode == "chat" ? tier(n) : ""
      if (mode == "chat") { h = "false"; w = index(hid, "," n ",") ? "true" : "false" } else { h = "true"; w = "-" }
      dn = df(n, 2); if (dn == "") dn = n
      tags = (t != "" ? "{\"name\":\"" t "\"}," : "") "{\"name\":\"Bedrock\"}"
      k = split(df(n, 4), tg, ","); for (i = 1; i <= k; i++) if (tg[i] != "") tags = tags ",{\"name\":\"" tg[i] "\"}"
      print n "\t" (t != "" ? dn " · " t : dn) "\t" dn "\tAWS Bedrock · " price "\t[" tags "]\t" h "\t" df(n, 3) "\t" w
      if (al == "-" || al == "") next
      k = split(al, a, ","); for (i = 1; i <= k; i++) if (a[i] != "")
        print a[i] "\t" a[i] "\t" a[i] "\tAWS Bedrock · alias of " n " · " price "\t[{\"name\":\"Bedrock\"}]\ttrue\t\t-"
    }' < <(catalog_rows) > "$rows"
  cut -f7 "$rows" | LC_ALL=C sort -u | while IFS= read -r v; do
    [ -z "$v" ] || printf '%s\t%s\n' "$v" "$(_icon_url_of "$v")"
  done > "$map"
  F_MAP="$map" awk -F'\t' '
    BEGIN { while ((getline l < ENVIRON["F_MAP"]) > 0) { i = index(l, "\t"); m[substr(l, 1, i - 1)] = substr(l, i + 1) } }
    { print $1 "\t" $2 "\t" $3 "\t" $4 "\t" $5 "\t" $6 "\t" (($7 != "" && ($7 in m)) ? m[$7] : "") "\t" $8 }' "$rows"
  rm -f "$rows" "$map"
  return 0
}

# (The sync's Python below also moves a record's old meta.bedrock_now_hidden to meta.devos_ade_hidden; a record with both keeps the new.)
# sync_openwebui_models — friendly names ("Claude Sonnet 5.5 · $$"), exact prices in the description and
# tier/vendor tags for every enabled chat model; embedding, rerank and image models (and aliases) are
# hidden from the picker but stay callable (meta.hidden, never is_active:false). MODELS_HIDDEN is applied in
# the same pass. One GET of Open WebUI's models, ONE Python run for every merge, and a POST only for a model that is
# new or changed (JON-972: ~35 `docker compose exec` calls, 20 s, became one). If that run fails as a whole, the
# per-model path below does the sync. Never fatal.
sync_openwebui_models() {
  local want tmp code plan kind a b c ok=0 bad=0 n_hid=0 failed=0 OWUI_ERR='' OWUI_OUR_ICONS OWUI_WISH='' rc why TAB=$'\t'
  [ -n "$(get_env OPENWEBUI_API_KEY)" ] || { warn "no Open WebUI API key — skipping model names and prices"; return 0; }
  OWUI_OUR_ICONS="$(owui_our_icon_hashes)"
  want="$(mktemp)"; tmp="$(mktemp)"
  _owui_models_wanted > "$want"
  code="$(_owui_get /api/v1/models/base "$tmp")"
  plan=''; why="HTTP $code"
  if [ "$code" = 200 ]; then
    if plan="$({ cat "$want"; printf '%s\n' '---existing---'; cat "$tmp"; } | _owui_py "$OWUI_MODELS_SYNC_PY" "$OWUI_OUR_ICONS" 2>/dev/null)"; then
      # a cut-off answer must not pass for the whole plan: it always ends with UNCHANGED
      case "$(printf '%s\n' "$plan" | tail -n 1)" in UNCHANGED"$TAB"*) why='' ;; *) why='incomplete output' ;; esac
    else why='exec failed'; fi
  fi
  if [ -z "$why" ]; then
    while IFS=$'\t' read -r kind a b c; do
      case "$kind" in
        UNCHANGED) ok=$((ok + a)) ;;
        BAD) bad=$((bad + 1)); failed=1; warn "Open WebUI: could not update $a (its wanted entry could not be read)" ;;
        UPDATE)
          code="$(_owui_post /api/v1/models/model/update "$c" "$tmp")"
          if [ "$code" = 200 ]; then ok=$((ok + 1)); n_hid=$((n_hid + b))
          else bad=$((bad + 1)); failed=1; warn "Open WebUI: could not update $a (HTTP $code: $(head -c 200 "$tmp" | tr '\n' ' '))"; fi ;;
        CREATE)
          if _owui_create_wanted "$a" "$want"; then
            ok=$((ok + 1))
            if [ "$OWUI_WISH" = true ]; then
              rc=0; _owui_hide_one "$a" true || rc=$?
              [ "$rc" != 0 ] || n_hid=$((n_hid + 1)); [ "$rc" != 2 ] || failed=1
            fi
          else bad=$((bad + 1)); failed=1; warn "Open WebUI: could not update $a ($OWUI_ERR)"; fi ;;
      esac
    done <<< "$plan"
    rm -f "$want" "$tmp"
    [ "$n_hid" = 0 ] || log "Chat's model picker: $n_hid model(s) shown or hidden as MODELS_HIDDEN says"
    [ "$failed" = 1 ] || models_hidden_mark   # ./stack up skips the check while MODELS_HIDDEN stays the same
    if [ "$bad" -eq 0 ]; then log "Open WebUI model picker: friendly names and Bedrock prices ($ok models; helper models hidden)"
    else warn "$bad Open WebUI model update(s) failed — prices are still in ./stack costs and the LiteLLM UI; re-run ./stack setup to retry"; fi
    return 0
  fi
  rm -f "$want" "$tmp"
  warn "Open WebUI: the one-run model sync did not work ($why); updating models one by one"
  _sync_openwebui_models_each
}

# _sync_openwebui_models_each — the same sync one model at a time (a GET, a Python run and a POST for each, then
# owui_apply_hidden): the fallback when the one-run path cannot work. Never fatal.
_sync_openwebui_models_each() {
  local en name mode aliases a desc hidden ok=0 bad=0 OWUI_ERR='' OWUI_OUR_ICONS
  local -a alias_list
  en="$(_enabled_or_all)"
  OWUI_OUR_ICONS="$(owui_our_icon_hashes)"
  while IFS=$'\t' read -r name mode _ aliases _ <&3; do
    is_enabled "$name" "$en" || continue
    desc="AWS Bedrock · $(price_label "$name")"
    if [ "$mode" = chat ]; then hidden=false; else hidden=true; fi
    if owui_upsert_model "$name" "$(owui_model_name "$name" "$mode")" "$(display_name "$name")" "$desc" \
      "$(owui_tags_json "$name" "$mode")" "$hidden" "$(icon_url "$name")"
    then ok=$((ok + 1)); else bad=$((bad + 1)); warn "Open WebUI: could not update $name ($OWUI_ERR)"; fi
    [ "$aliases" != - ] && [ -n "$aliases" ] || continue
    IFS=, read -r -a alias_list <<< "$aliases"
    for a in ${alias_list[@]+"${alias_list[@]}"}; do
      [ -n "$a" ] || continue
      if owui_upsert_model "$a" "$a" "$a" "AWS Bedrock · alias of $name · $(price_label "$name")" '[{"name":"Bedrock"}]' true
      then ok=$((ok + 1)); else bad=$((bad + 1)); warn "Open WebUI: could not update $a ($OWUI_ERR)"; fi
    done
  done 3< <(catalog_rows)
  owui_apply_hidden   # MODELS_HIDDEN (Settings → Chat & voice)
  if [ "$bad" -eq 0 ]; then log "Open WebUI model picker: friendly names and Bedrock prices ($ok models; helper models hidden)"
  else warn "$bad Open WebUI model update(s) failed — prices are still in ./stack costs and the LiteLLM UI; re-run ./stack setup to retry"; fi
}

# owui_hidden_merge WANT(true|false) < model JSON -> the updated JSON, or nothing when nothing changes. MODELS_HIDDEN
# hides a model and marks it (meta.devos_ade_hidden; meta.bedrock_now_hidden up to v0.84.0: read, and moved to the new name when a pass writes the record; dropping the old-name read is for a later release); a model
# it no longer lists is shown again only if it carries that mark, so a model you hid in Chat's own settings stays hidden.
owui_hidden_merge() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import json, sys
want = sys.argv[1] == "true"
d = json.load(sys.stdin)
meta = d.get("meta") if isinstance(d.get("meta"), dict) else {}
d["meta"] = meta
before = json.dumps(d, sort_keys=True)
old_hidden = meta.pop("bedrock_now_hidden", None)
if old_hidden and not meta.get("devos_ade_hidden"):
    meta["devos_ade_hidden"] = True
if want:
    meta["hidden"] = True
    meta["devos_ade_hidden"] = True
elif meta.get("devos_ade_hidden"):
    meta["hidden"] = False
    meta.pop("devos_ade_hidden", None)
if json.dumps(d, sort_keys=True) != before:
    json.dump(d, sys.stdout)' "$1"
}

# owui_apply_hidden — MODELS_HIDDEN in .env: those chat models are left out of Chat's picker (for everyone; the API
# and Claude Code can still use them). Needs a portal session. Never fatal.
owui_apply_hidden() {
  local en name mode tmp code body want list n=0 failed=0
  [ -n "$(get_env OPENWEBUI_API_KEY)" ] || return 0
  list=",$(get_env MODELS_HIDDEN),"
  en="$(_enabled_or_all)"
  while IFS=$'\t' read -r name mode _ <&3; do
    [ "$mode" = chat ] && is_enabled "$name" "$en" || continue
    want=false; case "$list" in *",$name,"*) want=true ;; esac
    tmp="$(mktemp)"
    code="$(_owui_get "/api/v1/models/model?id=$name" "$tmp")"
    if [ "$code" = 200 ] && body="$(owui_hidden_merge "$want" < "$tmp" 2>/dev/null)" && [ -n "$body" ]; then
      code="$(_owui_post /api/v1/models/model/update "$body" "$tmp")"
      if [ "$code" = 200 ]; then n=$((n + 1)); else warn "Open WebUI: could not change whether $name is shown (HTTP $code)"; failed=1; fi
    elif [ "$code" != 200 ]; then failed=1
    fi
    rm -f "$tmp"
  done 3< <(catalog_rows)
  [ "$n" = 0 ] || log "Chat's model picker: $n model(s) shown or hidden as MODELS_HIDDEN says"
  [ "$failed" = 1 ] || models_hidden_mark   # ./stack up skips the check while MODELS_HIDDEN stays the same
}


# --- cost filter function (owui/functions/bedrock_cost.py) ---

# cost_prices_json -> {"claude-sonnet-5-5":{"name":"Claude Sonnet 5.5","input_cost_per_token":0.0000022,...},...}
# for every enabled model with a token price (aliases included), per-token like LiteLLM's price map.
cost_prices_json() {
  local en name aliases a entry out='' row
  local -a alias_list
  en="$(_enabled_or_all)"
  while IFS=$'\t' read -r name _ _ aliases _ <&3; do
    is_enabled "$name" "$en" || continue
    row="$(price_row "$name")"
    [ -n "$row" ] || continue
    entry="$(printf '%s\n' "$row" | D="$(display_name "$name")" awk -F'\t' '
      function tok(v,  s) { s = sprintf("%.12f", v / 1000000); sub(/0+$/, "", s); sub(/\.$/, "", s); if (s ~ /^\./) s = "0" s; return s }
      function has(v) { return v != "-" && v != "" }
      { o = ""
        if (has($1)) o = o ",\"input_cost_per_token\":" tok($1)
        if (has($2)) o = o ",\"output_cost_per_token\":" tok($2)
        if (has($3)) o = o ",\"cache_read_input_token_cost\":" tok($3)
        if (has($4)) o = o ",\"cache_creation_input_token_cost\":" tok($4)
        if (o != "") printf "{\"name\":\"%s\"%s}", ENVIRON["D"], o }')"
    [ -n "$entry" ] || continue
    out="$out,\"$name\":$entry"
    [ "$aliases" != - ] && [ -n "$aliases" ] || continue
    IFS=, read -r -a alias_list <<< "$aliases"
    for a in ${alias_list[@]+"${alias_list[@]}"}; do [ -z "$a" ] || out="$out,\"$a\":$entry"; done
  done 3< <(catalog_rows)
  # Optional OpenRouter models ("or/<id>", lib/openrouter.sh): nothing unless OpenRouter is on.
  ! declare -F openrouter_cost_prices_entries >/dev/null || out="$out$(openrouter_cost_prices_entries)"
  # Optional Experiential Labs models ("xl/<id>", lib/explabs.sh): their list prices, marked gateway_cost (the cost line
  # takes the gateway's own figure for each answer, these only without one). Nothing unless it is on.
  ! declare -F explabs_cost_prices_entries >/dev/null || out="$out$(explabs_cost_prices_entries)"
  printf '{%s}\n' "${out#,}"
}

cost_filter_version() { sed -n 's/^version:[[:space:]]*//p' "$COST_FILTER_FILE" | head -n 1; }

# file_sha256 FILE -> hex digest
file_sha256() { openssl dgst -sha256 < "$1" | awk '{ print $NF }'; }

# owui_function_hash < GET /api/v1/functions/id/… JSON -> sha256 of the installed source
owui_function_hash() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import hashlib, json, sys
d = json.load(sys.stdin) or {}
print(hashlib.sha256((d.get("content") or "").encode("utf-8")).hexdigest())'
}

# owui_cost_check EXPECTED_HASH < "PRICES_JSON<newline>---func---<newline>function JSON<newline>---valves---<newline>valves JSON"
# -> "same" or "diff" (does the installed source hash to EXPECTED_HASH), then, when "same", what owui_merge_valves would
# print. One run for both: the update with nothing to do needs one `docker compose exec` here, not two (JON-972).
owui_cost_check() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import hashlib, json, sys
raw = sys.stdin.read()
prices, _, rest = raw.partition("\n---func---\n")
func, _, valves = rest.partition("\n---valves---\n")
f = json.loads(func) or {}
if hashlib.sha256((f.get("content") or "").encode("utf-8")).hexdigest() != sys.argv[1]:
    print("diff"); sys.exit(0)
print("same")
cur = json.loads(valves)
v = dict(cur) if isinstance(cur, dict) else {}
v["prices_json"] = prices
if v != cur:
    print(json.dumps(v))' "$1"
}

# owui_function_json DESCRIPTION [NAME [ID]] < function source -> FunctionForm JSON (Python does the escaping); the cost filter's by default
owui_function_json() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import json, sys
print(json.dumps({"id": sys.argv[1], "name": sys.argv[3], "content": sys.stdin.read(), "meta": {"description": sys.argv[2]}}))' \
    "${3:-$COST_FILTER_ID}" "$1" "${2:-Bedrock cost}"
}

# owui_merge_valves < "PRICES_JSON<newline>current valves JSON (or null)" -> valves with only prices_json replaced
# (the admin's enabled/priority stay), or nothing when nothing changed. Both arrive on stdin, never argv: with
# OpenRouter on, the prices are hundreds of KB, beyond the per-argument limit of `docker exec`'s execve.
owui_merge_valves() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import json, sys
prices, _, rest = sys.stdin.read().partition("\n")
cur = json.loads(rest)
v = dict(cur) if isinstance(cur, dict) else {}
v["prices_json"] = prices
if v != cur:
    print(json.dumps(v))'
}

# owui_install_cost_filter — installs the "Bedrock cost" filter and keeps its code and prices current.
# Setup owns the code and the prices_json valve only: the filter is enabled and made global once, at its
# first install (OWUI_COST_FILTER_INSTALLED=true in .env); after that, turning it off, un-globalling it or
# changing its other valves in Admin Panel → Functions sticks. A deleted filter is installed again.
# Idempotent; never fatal.
owui_install_cost_filter() {
  local tmp vtmp code body path first=0 merged chk pre=0
  [ -n "$(get_env OPENWEBUI_API_KEY)" ] || { warn "no Open WebUI API key — skipping the chat cost filter"; return 0; }
  [ -r "$COST_FILTER_FILE" ] || { warn "missing $COST_FILTER_FILE — skipping the chat cost filter"; return 0; }
  tmp="$(mktemp)"
  code="$(_owui_get "/api/v1/functions/id/$COST_FILTER_ID" "$tmp")"
  if [ "$code" = 200 ]; then
    path=''
    # The code unchanged (the usual update): its check and the prices merge are one run, from both replies read up front.
    vtmp="$(mktemp)"
    if [ "$(_owui_get "/api/v1/functions/id/$COST_FILTER_ID/valves" "$vtmp")" = 200 ] &&
       chk="$({ cost_prices_json; printf '%s\n' '---func---'; cat "$tmp"; printf '\n%s\n' '---valves---'; cat "$vtmp"; } |
         owui_cost_check "$(file_sha256 "$COST_FILTER_FILE")" 2>/dev/null)" && [ "${chk%%$'\n'*}" = same ]; then
      merged="${chk#same}"; merged="${merged#$'\n'}"; pre=1
    elif [ "$(owui_function_hash < "$tmp" 2>/dev/null)" != "$(file_sha256 "$COST_FILTER_FILE")" ]; then
      path="/api/v1/functions/id/$COST_FILTER_ID/update"
    fi
    rm -f "$vtmp"
  else
    path=/api/v1/functions/create; first=1
  fi
  [ "$(get_env OWUI_COST_FILTER_INSTALLED)" = true ] || first=1
  if [ -n "$path" ]; then
    if ! body="$(owui_function_json "Cost of each answer and of the whole chat, from $PRODUCT_NAME's Bedrock prices" < "$COST_FILTER_FILE")" || [ -z "$body" ]; then
      rm -f "$tmp"; warn "Open WebUI: could not prepare the cost filter — answers won't show their cost"; return 0
    fi
    code="$(_owui_post "$path" "$body" "$tmp")"
    [ "$code" = 200 ] || { warn "Open WebUI: could not install the cost filter (HTTP $code: $(head -c 200 "$tmp" | tr '\n' ' '))"; rm -f "$tmp"; return 0; }
  fi
  if [ "$first" = 1 ]; then
    # toggle endpoints flip the flag, so only call them when it is off
    if ! grep -qF '"is_active":true' "$tmp"; then
      code="$(_owui_post "/api/v1/functions/id/$COST_FILTER_ID/toggle" '{}' "$tmp")"
      [ "$code" = 200 ] || warn "Open WebUI: could not enable the cost filter (HTTP $code)"
    fi
    if ! grep -qF '"is_global":true' "$tmp"; then
      code="$(_owui_post "/api/v1/functions/id/$COST_FILTER_ID/toggle/global" '{}' "$tmp")"
      [ "$code" = 200 ] || warn "Open WebUI: could not make the cost filter global (HTTP $code)"
    fi
    set_env OWUI_COST_FILTER_INSTALLED true
  fi
  if [ "$pre" = 0 ]; then
    code="$(_owui_get "/api/v1/functions/id/$COST_FILTER_ID/valves" "$tmp")"
    if [ "$code" != 200 ] || ! merged="$({ cost_prices_json; cat "$tmp"; } | owui_merge_valves 2>/dev/null)"; then
      rm -f "$tmp"; warn "Open WebUI: could not read the cost filter's settings (HTTP $code) — prices not updated; re-run ./stack setup to retry"; return 0
    fi
  fi
  if [ -n "$merged" ]; then
    code="$(_owui_post "/api/v1/functions/id/$COST_FILTER_ID/valves/update" "$merged" "$tmp")"
    [ "$code" = 200 ] || { rm -f "$tmp"; warn "Open WebUI: could not update the cost filter's prices (HTTP $code) — re-run ./stack setup to retry"; return 0; }
  fi
  rm -f "$tmp"
  log "Open WebUI shows the cost of each answer (and of the chat) under every reply"
}

# owui_install_handoff_action — installs the "Make it a project" action (owui/functions/make_project.py: a button under each
# Chat answer that hands the chat to the Code page as text, JON-1060) and keeps its code current. It has no settings, no
# key and no address of anything: the button only asks the Chat page to say the chat to the portal's page (docs/security.md).
# Like the cost filter: enabled and made global once, when it is first installed (or installed again after it was deleted);
# after that, turning it off in Admin Panel → Functions sticks. Idempotent; never fatal.
owui_install_handoff_action() {
  local tmp code body path='' first=0
  [ -n "$(get_env OPENWEBUI_API_KEY)" ] || { warn "no Open WebUI API key — skipping Chat's Make it a project button"; return 0; }
  [ -r "$HANDOFF_ACTION_FILE" ] || { warn "missing $HANDOFF_ACTION_FILE — skipping Chat's Make it a project button"; return 0; }
  tmp="$(mktemp)"
  code="$(_owui_get "/api/v1/functions/id/$HANDOFF_ACTION_ID" "$tmp")"
  if [ "$code" = 200 ]; then
    [ "$(owui_function_hash < "$tmp" 2>/dev/null)" = "$(file_sha256 "$HANDOFF_ACTION_FILE")" ] || path="/api/v1/functions/id/$HANDOFF_ACTION_ID/update"
  else
    path=/api/v1/functions/create; first=1
  fi
  if [ -n "$path" ]; then
    if ! body="$(owui_function_json "Carries this chat over to the Code page as a new project, kept on your local git server" "Make it a project" "$HANDOFF_ACTION_ID" < "$HANDOFF_ACTION_FILE")" || [ -z "$body" ]; then
      rm -f "$tmp"; warn "Open WebUI: could not prepare Make it a project — the button won't show"; return 0
    fi
    code="$(_owui_post "$path" "$body" "$tmp")"
    [ "$code" = 200 ] || { warn "Open WebUI: could not install Make it a project (HTTP $code: $(head -c 200 "$tmp" | tr '\n' ' '))"; rm -f "$tmp"; return 0; }
  fi
  if [ "$first" = 1 ]; then
    # toggle endpoints flip the flag, so only call them when it is off
    if ! grep -qF '"is_active":true' "$tmp"; then
      code="$(_owui_post "/api/v1/functions/id/$HANDOFF_ACTION_ID/toggle" '{}' "$tmp")"
      [ "$code" = 200 ] || warn "Open WebUI: could not enable Make it a project (HTTP $code)"
    fi
    if ! grep -qF '"is_global":true' "$tmp"; then
      code="$(_owui_post "/api/v1/functions/id/$HANDOFF_ACTION_ID/toggle/global" '{}' "$tmp")"
      [ "$code" = 200 ] || warn "Open WebUI: could not make Make it a project global (HTTP $code)"
    fi
  fi
  rm -f "$tmp"
  [ -z "$path" ] || log "Chat has a Make it a project button under each answer (it hands the chat to the Code page)"
}

# --- budget banner in Open WebUI ---

BUDGET_BANNER_PREFIX=devos-ade-budget
# The prefix up to v0.84.0: banners stored under it are ours too. They are replaced by the new ones (and the first sync
# after the update drops them); reading it goes in a later release.
BUDGET_BANNER_PREFIX_OLD=bedrock-now-budget

# budget_banner_json NOW_EPOCH < "alias<TAB>spend<TAB>max_budget<TAB>reset_date" lines -> JSON list of
# Open WebUI banners for keys at >= alert_pct (BUDGET_ALERT_PCT, default 80%) of their budget ("warning"), >= 100% ("error"); [] when none.
budget_banner_json() {
  awk -F'\t' -v now="$1" -v p="$BUDGET_BANNER_PREFIX" -v a="$(alert_pct)" '
    function usd(v) { return (v < 1 && v > 0) ? sprintf("$%.4f", v) : sprintf("$%.2f", v) }
    function envk(a) { return a == "claude-code" ? "BUDGET_CLAUDE_CODE" : (a == "open-webui" ? "BUDGET_OPENWEBUI" : "BUDGET_SETUP") }
    NF >= 3 && $3 + 0 > 0 {
      pct = int($2 / $3 * 100)
      if (pct < a) next
      reset = ($4 != "") ? " (resets " $4 ")" : ""
      if (pct >= 100) { type = "error"; what = "has used its whole monthly budget" reset " — requests with this key are refused until then" }
      else { type = "warning"; what = "has used " pct "% of its monthly budget" reset }
      msg = "The **" $1 "** key " what ": " usd($2 + 0) " of " usd($3 + 0) ". To raise it: Settings in the web app, or ./stack config set " envk($1) "."
      out = out (n++ ? "," : "") sprintf("{\"id\":\"%s-%s-%s\",\"type\":\"%s\",\"title\":\"Budget\",\"content\":\"%s\",\"dismissible\":true,\"timestamp\":%d}", p, $1, type, type, msg, now)
    }
    END { print "[" out "]" }'
}

# budget_key_lines -> "alias<TAB>spend<TAB>max<TAB>reset" for the keys whose budget Open WebUI users care about
budget_key_lines() {
  local alias envk k j spend max reset
  for alias in open-webui claude-code; do
    case "$alias" in open-webui) envk=LITELLM_KEY_OPENWEBUI ;; *) envk=LITELLM_KEY_CLAUDE_CODE ;; esac
    k="$(get_env "$envk")"; [ -n "$k" ] || continue
    j="$(key_info "$k")" || continue
    spend="$(printf '%s' "$j" | json_num spend)"; max="$(printf '%s' "$j" | json_num max_budget)"
    reset="$(printf '%s' "$j" | json_get budget_reset_at | cut -c1-10)"
    [ -n "$spend" ] && [ -n "$max" ] || continue
    printf '%s\t%s\t%s\t%s\n' "$alias" "$spend" "$max" "$reset"
  done
}

# owui_merge_banners NEW_JSON < current banners JSON -> {"banners":[...]} with our budget banners replaced
# (other banners untouched; an unchanged banner keeps its timestamp, also one stored under the old prefix, which is
# replaced), or nothing when nothing changed.
owui_merge_banners() {
  # shellcheck disable=SC2016  # Python source, not shell
  _owui_py 'import json, sys
prefix, new, legacy = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
cur = json.load(sys.stdin) or []
old = {}
for b in cur:
    if isinstance(b, dict):
        bid = str(b.get("id", ""))
        if bid.startswith(legacy):
            bid = prefix + bid[len(legacy):]
        if bid not in old or str(b.get("id", "")).startswith(prefix):
            old[bid] = b
for b in new:
    o = old.get(b["id"])
    if o and o.get("content") == b["content"] and o.get("type") == b["type"]:
        b["timestamp"] = o.get("timestamp", b["timestamp"])
keep = [b for b in cur if not (isinstance(b, dict) and str(b.get("id", "")).startswith((prefix, legacy)))]
merged = keep + new
if merged != cur:
    print(json.dumps({"banners": merged}))' "$BUDGET_BANNER_PREFIX" "$1" "$BUDGET_BANNER_PREFIX_OLD"
}

# sync_budget_banner — shows a banner in Open WebUI while a key is at >= alert_pct of its budget, removes it
# otherwise. Runtime config (ENABLE_PERSISTENT_CONFIG=false keeps it in memory only), so setup and
# ./stack up re-apply it after every Open WebUI restart. Never fatal.
sync_budget_banner() {
  local tmp code new body
  [ -n "$(get_env OPENWEBUI_API_KEY)" ] || return 0
  new="$(budget_key_lines | budget_banner_json "$(date +%s)")"
  tmp="$(mktemp)"
  code="$(_owui_get /api/v1/configs/banners "$tmp")"
  if [ "$code" != 200 ]; then rm -f "$tmp"; warn "Open WebUI: could not read banners (HTTP $code) — budget banner skipped"; return 0; fi
  # No budget banner to show and none of ours shown: nothing to merge, so no exec (JON-972).
  if [ "$new" = '[]' ] && ! grep -qF -e "$BUDGET_BANNER_PREFIX" -e "$BUDGET_BANNER_PREFIX_OLD" "$tmp"; then rm -f "$tmp"; return 0; fi
  if ! body="$(owui_merge_banners "$new" < "$tmp" 2>/dev/null)"; then rm -f "$tmp"; warn "Open WebUI: could not merge banners — budget banner skipped"; return 0; fi
  if [ -n "$body" ]; then
    code="$(_owui_post /api/v1/configs/banners "$body" "$tmp")"
    [ "$code" = 200 ] || warn "Open WebUI: could not set the budget banner (HTTP $code)"
  fi
  rm -f "$tmp"
  [ "$new" = '[]' ] || warn "a LiteLLM key is at $(alert_pct)% or more of its monthly budget — see ./stack costs (Open WebUI shows a banner)"
}

# --- LiteLLM database admin (replaces the shared env-credential login) ---

# jwt_claim TOKEN CLAIM -> a string claim from a JWT's payload (no signature check: LiteLLM just issued it)
jwt_claim() {
  local p; p="$(printf '%s' "$1" | cut -d. -f2 | tr '_-' '/+')"
  case $((${#p} % 4)) in 2) p="$p==" ;; 3) p="$p=" ;; esac
  printf '%s' "$p" | openssl base64 -d -A 2>/dev/null | json_get "$2"
}

# awk prelude: esc(s) -> s escaped for the inside of a JSON string (backslashes, then quotes)
# shellcheck disable=SC2016  # awk source, not shell
_JSON_ESC='function esc(s) { gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s); return s }'

# _litellm_login USER PASSWORD OUTFILE -> HTTP status of POST /v2/login (password via a mode-600 file)
_litellm_login() {
  local body code; body="$(mktemp)"; chmod 600 "$body"
  U="$1" P="$2" awk "$_JSON_ESC"' BEGIN { printf "{\"username\":\"%s\",\"password\":\"%s\"}", esc(ENVIRON["U"]), esc(ENVIRON["P"]) }' > "$body"
  code="$(curl -sS -m 30 -o "$3" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary "@$body" \
    "http://127.0.0.1:$(get_env LITELLM_PORT)/v2/login" 2>/dev/null || true)"
  rm -f "$body"; printf '%s\n' "$code"
}

# litellm_drop_session_key TOKEN (from a /v2/login response) — every /v2/login makes LiteLLM store a new,
# unnamed session key (a row under Virtual Keys); setup's logins are only checks, so their keys are deleted right away instead of piling up on each setup/update.
# Never fatal: a key left behind expires on its own.
litellm_drop_session_key() {
  local key; key="$(jwt_claim "$1" key 2>/dev/null || true)"
  case "$key" in sk-*) case "$key" in *[!A-Za-z0-9_-]*) return 0 ;; esac ;; *) return 0 ;; esac
  local k   # never one of the stack's own keys, whatever a token claims
  for k in LITELLM_MASTER_KEY LITELLM_KEY_CLAUDE_CODE LITELLM_KEY_OPENWEBUI LITELLM_KEY_SETUP; do
    [ "$key" != "$(get_env "$k")" ] || return 0
  done
  litellm_api POST /key/delete "{\"keys\":[\"$key\"]}" >/dev/null || true
}

# litellm_admin_id -> the LiteLLM database admin's user id that exists, by what LiteLLM answers for /user/info (200: there,
# 404: not there; LiteLLM 1.111.0 answers 404 for an unknown user_id): the new one, else the old one (a store the rename
# has not reached). Prints the new id and returns 1 when both answered 404 (a confirmed absence: ensure_litellm_db_admin
# creates it); prints nothing and returns 2 when an answer was anything else (a 5xx, no answer) and no id answered 200.
litellm_admin_id() {
  local tmp code new_code
  tmp="$(mktemp)"
  new_code="$(litellm_api GET "/user/info?user_id=$LITELLM_DB_ADMIN_ID" "" "$tmp")"
  if [ "$new_code" = 200 ]; then rm -f "$tmp"; printf '%s\n' "$LITELLM_DB_ADMIN_ID"; return 0; fi
  code="$(litellm_api GET "/user/info?user_id=$LITELLM_DB_ADMIN_ID_OLD" "" "$tmp")"
  rm -f "$tmp"
  if [ "$code" = 200 ]; then printf '%s\n' "$LITELLM_DB_ADMIN_ID_OLD"; return 0; fi
  if [ "$new_code" = 404 ] && [ "$code" = 404 ]; then printf '%s\n' "$LITELLM_DB_ADMIN_ID"; return 1; fi
  return 2
}

# litellm_admin_update JSON_FIELDS OUT -> the HTTP code of LiteLLM's /user/update for its admin user (JSON_FIELDS: the
# fields after user_id, e.g. "user_email":"…"); 000 and no call at all when LiteLLM did not say which id the admin has
# (an update with an empty user_id could be matched by e-mail instead)
litellm_admin_update() {
  local id; id="$(litellm_admin_id)"
  [ -n "$id" ] || { echo 000; return 0; }
  litellm_api POST /user/update "{\"user_id\":\"$id\",$1}" "$2"
}

# litellm_admin_rename_sql OLD NEW -> the SQL that renames the admin's user id in LiteLLM's database (LiteLLM has no API
# for it): one transaction, and only when OLD exists and NEW does not. LiteLLM 1.111.0's schema: every foreign key to
# LiteLLM_UserTable.user_id (invitation links, organization memberships, verified subjects) is ON UPDATE CASCADE, so the
# row's own update carries them; every other table that stores a user id as plain text (a key's user_id, a team
# membership, the daily spend rows, the created_by and updated_by of whatever the admin made) is found by its column name
# (user_id, created_by, updated_by) and updated where it equals OLD, so a column a later release adds is covered too.
# History is left as it was written: the spend logs and the audit log (all their columns, whatever they are called), and
# the end users (another kind of user). A lock or a statement that waits longer than 10 s / 60 s ends the transaction
# (LiteLLM is running and may hold the row). Any error (a foreign key that does not cascade, a clash, a timeout) aborts
# the transaction: psql stops at the first one (ON_ERROR_STOP) and the connection closes, which rolls everything back.
litellm_admin_rename_sql() {
  cat <<SQL
BEGIN;
SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '60s';
DO \$do\$
DECLARE r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "LiteLLM_UserTable" WHERE user_id = '$1') THEN RAISE NOTICE 'ADMIN_RENAME old id not found'; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM "LiteLLM_UserTable" WHERE user_id = '$2') THEN RAISE NOTICE 'ADMIN_RENAME new id exists'; RETURN; END IF;
  UPDATE "LiteLLM_UserTable" SET user_id = '$2' WHERE user_id = '$1';
  FOR r IN SELECT c.table_name, c.column_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name IN ('user_id', 'created_by', 'updated_by')
        AND c.data_type IN ('text', 'character varying') AND c.table_name NOT IN ('LiteLLM_UserTable', 'LiteLLM_EndUserTable', 'LiteLLM_AuditLog', 'LiteLLM_SpendLogs')
  LOOP
    EXECUTE format('UPDATE public.%I SET %I = %L WHERE %I = %L', r.table_name, r.column_name, '$2', r.column_name, '$1');
  END LOOP;
  RAISE NOTICE 'ADMIN_RENAME done';
END
\$do\$;
COMMIT;
SQL
}

# litellm_admin_id_migrate — moves the admin from the old user id to the new one, once, when the old exists and the new
# does not (LiteLLM answers /user/info for each; the SQL checks again inside its transaction). Through Postgres's
# container, the way lib/litellm_live.sh reaches LiteLLM's database. Never fatal: on any failure it warns and the old id
# stays in use (litellm_admin_id). LiteLLM may be running: it caches a user it read for 60 seconds
# (UserAPIKeyCacheTTLEnum in 1.111.0), so the admin page's own session can be told "unknown user" for up to a minute;
# nothing else uses this user.
litellm_admin_id_migrate() {
  local tmp old_code new_code pg sqlf outf pid wd rc=0 out
  tmp="$(mktemp)"
  old_code="$(litellm_api GET "/user/info?user_id=$LITELLM_DB_ADMIN_ID_OLD" "" "$tmp")"
  [ "$old_code" != 404 ] || { rm -f "$tmp"; return 0; }   # (no old user: nothing to move)
  if [ "$old_code" = 200 ]; then new_code="$(litellm_api GET "/user/info?user_id=$LITELLM_DB_ADMIN_ID" "" "$tmp")"; else new_code=''; fi
  rm -f "$tmp"
  if [ "$old_code" != 200 ] || { [ "$new_code" != 404 ] && [ "$new_code" != 200 ]; }; then
    warn "LiteLLM did not say whether its admin user exists (HTTP ${new_code:-$old_code}) — the admin user is left as it is; re-run ./stack setup to try again"
    return 0
  fi
  [ "$new_code" = 404 ] || return 0   # (both exist: left alone)
  pg="$(_compose_cid postgres)"
  [ -n "$pg" ] || return 0
  # (bounded: LITELLM_ADMIN_RENAME_SECS, 90; the SQL's own lock and statement timeouts end a wait inside Postgres first.
  # The docker call runs in the background with its input and output in files, and a watcher stops it when the time is up.)
  sqlf="$(mktemp)"; outf="$(mktemp)"
  litellm_admin_rename_sql "$LITELLM_DB_ADMIN_ID_OLD" "$LITELLM_DB_ADMIN_ID" > "$sqlf"
  docker exec -i "$pg" psql -U postgres -d litellm -v ON_ERROR_STOP=1 -q < "$sqlf" > "$outf" 2>&1 &
  pid=$!
  ( sleep "${LITELLM_ADMIN_RENAME_SECS:-90}"; kill "$pid" 2>/dev/null ) >/dev/null 2>&1 &
  wd=$!
  wait "$pid" || rc=$?
  kill "$wd" 2>/dev/null || true; wait "$wd" 2>/dev/null || true
  out="$(cat "$outf")"; rm -f "$sqlf" "$outf"
  if [ "$rc" != 0 ]; then
    [ -n "$out" ] || out="no answer in time (exit $rc)"
    warn "could not rename LiteLLM's admin user to $LITELLM_DB_ADMIN_ID ($(printf '%s' "$out" | head -c 200 | tr '\n' ' ')) — it keeps $LITELLM_DB_ADMIN_ID_OLD; re-run ./stack setup to try again"
    return 0
  fi
  case "$out" in *"ADMIN_RENAME done"*) log "LiteLLM's admin user is now $LITELLM_DB_ADMIN_ID (it was $LITELLM_DB_ADMIN_ID_OLD)" ;; esac
  return 0
}

# ensure_litellm_db_admin -> 0 when a LiteLLM database admin (login: OPENWEBUI_ADMIN_EMAIL /
# LITELLM_UI_PASSWORD) exists. First time: create the user, set a temporary password, log in with it and
# change it to LITELLM_UI_PASSWORD (which clears LiteLLM's "change your password" flag). If the admin
# exists with a different password (changed in the LiteLLM UI), it is left alone.
ensure_litellm_db_admin() {
  local email pw tmp code temp token key body admin_id id_rc=0
  email="$(get_env OPENWEBUI_ADMIN_EMAIL)"; pw="$(get_env LITELLM_UI_PASSWORD)"; tmp="$(mktemp)"
  if [ "$(_litellm_login "$email" "$pw" "$tmp")" = 200 ]; then litellm_drop_session_key "$(json_get token < "$tmp")"; rm -f "$tmp"; return 0; fi
  admin_id="$(litellm_admin_id)" || id_rc=$?
  if [ "$id_rc" = 2 ]; then
    LITELLM_ADMIN_ERR="LiteLLM did not say whether the admin user exists (not a 404 either): nothing was created; re-run ./stack setup"; rm -f "$tmp"; return 1
  fi
  if [ "$id_rc" = 0 ]; then code=200; else code=404; fi
  if [ "$code" = 200 ] && [ "$(get_env LITELLM_DB_ADMIN_READY)" = true ]; then
    rm -f "$tmp"
    warn "LiteLLM admin $email exists but LITELLM_UI_PASSWORD in .env no longer logs in (changed in the LiteLLM UI?) — left as is"
    return 0
  fi
  if [ "$code" != 200 ]; then
    code="$(litellm_api POST /user/new "{\"user_id\":\"$admin_id\",\"user_email\":\"$email\",\"user_role\":\"proxy_admin\",\"auto_create_key\":false,\"send_invite_email\":false}" "$tmp")"
    if [ "$code" != 200 ] && ! grep -q 'already exists' "$tmp"; then
      LITELLM_ADMIN_ERR="creating the user failed (HTTP $code): $(head -c 200 "$tmp")"; rm -f "$tmp"; return 1
    fi
  fi
  temp="Tmp-9$(gen_hex 12)"
  code="$(litellm_api POST /user/update "{\"user_email\":\"$email\",\"user_role\":\"proxy_admin\",\"password\":\"$temp\"}" "$tmp")"
  [ "$code" = 200 ] || { LITELLM_ADMIN_ERR="setting a temporary password failed (HTTP $code): $(head -c 200 "$tmp")"; rm -f "$tmp"; return 1; }
  code="$(_litellm_login "$email" "$temp" "$tmp")"
  token="$(json_get token < "$tmp")"
  [ "$code" = 200 ] && [ -n "$token" ] || { LITELLM_ADMIN_ERR="logging in with the temporary password failed (HTTP $code)"; rm -f "$tmp"; return 1; }
  key="$(jwt_claim "$token" key)"
  [ -n "$key" ] || { LITELLM_ADMIN_ERR="the login token carried no session key"; rm -f "$tmp"; return 1; }
  body="$(T="$temp" P="$pw" awk "$_JSON_ESC"' BEGIN { printf "{\"current_password\":\"%s\",\"new_password\":\"%s\"}", esc(ENVIRON["T"]), esc(ENVIRON["P"]) }')"
  code="$(litellm_call "$key" POST /user/password/change "$body" "$tmp")"
  litellm_drop_session_key "$token"   # after the change: that call needs the key
  [ "$code" = 200 ] || { LITELLM_ADMIN_ERR="setting LITELLM_UI_PASSWORD failed (HTTP $code): $(head -c 200 "$tmp")"; rm -f "$tmp"; return 1; }
  rm -f "$tmp"
  log "created LiteLLM admin $email (password: LITELLM_UI_PASSWORD in .env)"
}

# setup_litellm_admin — creates the LiteLLM database admin (LITELLM_UI_PASSWORD already meets LiteLLM's
# policy: setup_secrets sees to that), then turns the shared env-credential login (and its red warning
# banner) off by re-rendering the config with disable_env_credential_login (one extra LiteLLM restart,
# first time only). Never fatal.
setup_litellm_admin() {
  local LITELLM_ADMIN_ERR=''
  litellm_admin_id_migrate   # (an install that has the old user id: moved to the new one, once)
  if ! ensure_litellm_db_admin; then
    if [ "$(get_env LITELLM_DB_ADMIN_READY)" = true ]; then
      warn "could not check the LiteLLM admin account ($LITELLM_ADMIN_ERR) — re-run ./stack setup to retry; see README › Troubleshooting if you can't log in"
    else
      warn "could not create the LiteLLM admin account ($LITELLM_ADMIN_ERR) — keeping the admin / LITELLM_UI_PASSWORD login; re-run ./stack setup to retry"
    fi
    return 0
  fi
  if [ "$(get_env LITELLM_DB_ADMIN_READY)" != true ]; then
    set_env LITELLM_DB_ADMIN_READY true
    render_config "$(_enabled_or_all)"
    run_phase "LiteLLM (admin login: $(get_env OPENWEBUI_ADMIN_EMAIL))" litellm dc up -d --no-deps --force-recreate --wait litellm
  fi
  set_env LITELLM_UI_USER "$(litellm_ui_user)"   # the portal's Home shows this sign-in
}
