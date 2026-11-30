"""The Settings page's data and requests. The portal never reads .env: ./stack writes a masked snapshot
(STATUS_DIR/settings.json, lib/settings.sh) with every key's metadata from catalog/settings.tsv, plain values, and only
"set" plus a short hint for secrets. Where the page shows each key (its sections, what is folded under More, which
switch a setting belongs to) comes from catalog/settings-layout.tsv, read from the portal's read-only catalog mount. A change is a request file for the host helper (lib/settings_helper.sh), which
checks everything again — format, the password against its own hash, the allowlist, each value — before
./stack config apply runs it. The validators here mirror lib/settings.sh (portal/tests/fixtures/settings_cases.tsv is
checked against both) so the page can say what is wrong before anything is sent.

Request file REQUEST_DIR/cfg-<nonce>.req (at most 8 KB, ASCII, one item per line):
    devos-ade-settings 1 / nonce HEX32 / requested_at EPOCH / base HEX64 / origin local|remote /
    auth BASE64(password) / set KEY BASE64(value) … / end
Diagnostics: REQUEST_DIR/act-<nonce>.json = {"action","requested_at","nonce"} (like admin.py's req-*.json).
Project folders (lib/projects.sh): act-<nonce>.json too, every field fixed and none a path — project-pick (a folder
chooser on the computer's screen; only from a local session), project-remove and project-mode-ro (by the project's id).
What DevOS ADE may read of your sessions on this computer (lib/sessions.sh): sessions-revoke, by a project's id (or
all) and a tool — narrowing, from anywhere; consent itself is given only on the computer (its screen, or its terminal).
"""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import tempfile
import time
import unicodedata
from pathlib import Path

from . import brand, hostfiles

# Settings › Voice when Bedrock refuses audio for its speech-to-text models (lib/stt.sh: since October 2026; the stack
# says the same, with the command to use)
STT_REFUSED = ("Bedrock speech-to-text is unavailable: AWS no longer accepts audio for the Voxtral models (since October "
               "2026). Use browser speech, or your own OpenAI/Groq key.")

SNAPSHOT = "settings.json"
BACKUPS = "backups.json"
VERSIONS = "versions.json"
CAPABILITY = "helper-settings.json"
REPORT = "report.txt"
MAX_SNAPSHOT = 512 * 1024
MAX_NOTE = 2000                # a note is the full explanation (the longest, CODE_AUTO_MODE's, is ~1,250 characters)
LAYOUT = "settings-layout.tsv"
MAX_LAYOUT = 64 * 1024
MAX_REPORT = 256 * 1024
MAX_BODY = 12 * 1024           # the JSON the page sends (Caddy caps /api/settings/* at 16 KB)
MAX_REQUEST = 8192             # the file for the helper (lib/settings_helper.sh SETTINGS_REQ_MAX_BYTES)
MAX_KEYS = 20
MAX_VALUE = 2000
CAPABILITY_MAX_AGE_S = 24 * 3600
GROUPS = ("account", "aws", "budgets", "voice", "openrouter", "explabs", "websearch", "files", "updates", "remote", "advanced")
# the page's sections, in catalog/settings-layout.tsv; a row's place in its section; the page's own rows (no .env key)
SECTIONS = ("account", "providers", "aws", "spending", "chat", "code", "files", "remote", "updates", "diagnostics", "advanced", "about")
PLACES = ("main", "more", "with")
OWN_ROWS = ("+devices", "+models", "+backups", "+test", "+check-aws", "+report", "+restart", "+git-hosts", "+project-folders", "+sessions-consent", "+bring-setup",
            "+subscriptions", "+services", "+local-models")
# (a dot between non-empty parts is allowed, as in docs/upgrade-to-0.45.md; never a "/" or an empty part)
DOC = re.compile(r"(README\.md|docs/[a-z0-9-]{1,40}(?:\.[a-z0-9-]{1,40}){0,3}\.md)(#[a-z0-9-]{1,80})?")
EDITABLE = ("edit", "local", "on-only", "widen-local")
REGEN = ("RUSTFS_ACCESS_KEY", "SHARED_MCP_TOKEN")   # what "Regenerate" asks for (the RustFS pair is one action)
SECRET_CODES = ("-", "s", "k", "u", "h", "S")
# What Reveal may hand back (behind the password): values the portal already holds for Home and its own work.
REVEAL = ("LITELLM_UI_PASSWORD", "RUSTFS_ACCESS_KEY", "RUSTFS_SECRET_KEY", "LITELLM_KEY_CLAUDE_CODE",
          "LITELLM_KEY_OPENWEBUI", "LITELLM_KEY_SETUP", "SHARED_MCP_TOKEN")
DIAG_ACTIONS = ("check-aws", "models-recheck", "backup", "test", "report", "restart-litellm", "restart-open-webui",
                "restart-shared-mcp", "restart-stt", "restart-rustfs", "restart-caddy", "restart-searxng")
PROJECT_ACTIONS = ("project-pick", "project-remove", "project-mode-ro")
CODE_PROJECTS = "projects-summary.json"        # the Code page's projects, written by the code container (code/server/projects.mjs summary)
PROJECTS = "projects.json"                     # ./stack's list of project folders (lib/projects.sh)
SESSIONS_ACTIONS = ("sessions-revoke",)
# what the Code page's Import sheet asks of the computer through the portal (ses-<nonce>.json: lib/sessions.sh), and its
# Bring your setup sheet (setup-*: lib/sessions_config.sh)
SESSIONS_REQUESTS = ("sessions-scan", "sessions-fetch", "sessions-suggest", "sessions-copy", "setup-scan", "setup-fetch", "setup-copy") + (
    "git-mirror-add", "git-mirror-sync", "git-mirror-change", "git-mirror-remove")
# the Git hosts dialog's mirrors of the built-in git server (lib/localgit.sh, through the helper): a connected host by its id and a
# repository path there — never an address or a token (the Code page's container holds the token)
MIRROR_REQUESTS = ("git-mirror-add", "git-mirror-sync", "git-mirror-change", "git-mirror-remove")
MIRROR_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
MIRROR_PATH = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:/[A-Za-z0-9][A-Za-z0-9._-]{0,99}){0,4}")
MIRROR_HOST = re.compile(r"h_[0-9a-f]{12}")
MIRROR_INTERVAL = re.compile(r"[1-9][0-9]{1,2}m|[1-9][0-9]{0,2}h|0")   # (10m to 999m, 1h to 999h, or 0: the git server's own floor is 10 minutes)
MIRROR_FIELDS = {"git-mirror-add": ("direction", "repo", "host", "path", "interval", "sync"), "git-mirror-sync": ("direction", "repo"),
                 "git-mirror-change": ("repo", "name", "interval", "sync"), "git-mirror-remove": ("repo", "name")}
SETUP_TOOLS = ("claude", "claude-bedrock", "git")
SETUP_KEY = re.compile(r"s_[0-9a-f]{16}")
SETUP_KEEP = re.compile(r"(v|f[0-9]{1,3})#[0-9a-f]{16}")
# Take back, by tool: the sessions' (a project's id, or all) and your setup's (setup-<tool>, project all)
REVOKE_TOOLS = ("claude", "claude-bedrock", "both", "suggest", "setup-claude", "setup-claude-bedrock", "setup-git", "setup-all")
SESSIONS_REQ_MAX = 8192                # bytes of a ses- request (lib/sessions.sh SESSIONS_REQ_MAX_BYTES)
SESSIONS_KEEP_MAX = 64                 # findings one copy may keep
NONCE32 = re.compile(r"[0-9a-f]{32}")
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
DIGEST_RE = re.compile(r"[0-9a-f]{64}")
KEEP_RE = re.compile(r"(main|(subagents|tool-results)/[A-Za-z0-9][A-Za-z0-9._-]{0,199})#[0-9a-f]{16}")
SESSIONS = "sessions.json"                     # what DevOS ADE may read of your sessions here (lib/sessions.sh)
SESSIONS_TOOLS = ("claude", "claude-bedrock")   # (claude-bedrock: devos-claude's sessions, by its internal name)
# Your AI subscriptions (lib/subscriptions.sh): ask the sandbox again, or a tool's own sign-out — by its id, never more
# (…-chat: the same for Chat's sandbox, its own sign-ins: --chat — of the Chat models with a sign-out command)
LOCAL_SERVER_OPS = ("probe", "save", "models", "key", "remove", "billing")
LOCAL_ACTIONS = ("local-pull", "local-remove")   # (lib/settings_helper.sh LOCAL_HELPER_ACTIONS: Local models, lib/local_models.sh)
SUBS_ACTIONS = ("subscriptions-check", "subscriptions-signout", "subscriptions-check-chat", "subscriptions-signout-chat")
SUBS_SIGNOUT_TOOLS = ("claude", "codex", "cursor", "grok")   # (Gemini CLI and Copilot sign out inside them)
SUBS_SIGNOUT_CHAT_TOOLS = ("claude", "codex", "grok")
SUBS_SIGNOUT = {"subscriptions-signout": SUBS_SIGNOUT_TOOLS, "subscriptions-signout-chat": SUBS_SIGNOUT_CHAT_TOOLS}
MAX_PROJECTS_FILE = 64 * 1024
PROJECT_ID = re.compile(r"p_[0-9a-f]{8}")
CODE_PROJECT_ID = re.compile(r"ws|p_[0-9a-f]{8}")
# a folder of the workspace as the Code page's projects are (1 to 4 names, none starting with "."), or the workspace itself
WORKSPACE_PATH = re.compile(r"/workspace(?:/[^/.\x00-\x1f\x7f][^/\x00-\x1f\x7f]{0,99}){0,4}")
ODD_CATEGORIES = ("Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp")   # (answers.ODD: nothing that could turn or hide a name's text)
MAX_CODE_PROJECTS_FILE = 64 * 1024
MAX_CODE_PROJECTS = 64
PROJECT_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
NAME = re.compile(r"[A-Z][A-Z0-9_]{1,40}")
HEX64 = re.compile(r"[0-9a-f]{64}")
# A model id of Settings › Claude Code › Models — the one rule of lib/code_models.sh valid_code_model_id (and code.py):
# a letter or digit, then letters, digits and . _ : / -, at most 128 characters; never ~, @ or [ ]
MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}")
COMPAT = ("works", "chat-only", "fails", "untested")            # catalog/code-models.tsv


# --- the snapshot ---

def _read_json(path: Path, cap: int) -> dict:
    return hostfiles.read_json(path, cap)   # (a file the host just replaced is read again: hostfiles.py)


def _s(v, n=600) -> str:
    return v[:n] if isinstance(v, str) else ""


def _key_row(k: dict) -> dict | None:
    name = k.get("key")
    if not isinstance(name, str) or not NAME.fullmatch(name):
        return None
    code = k.get("secret") if k.get("secret") in SECRET_CODES else "S"
    row = {"key": name, "group": k.get("group") if k.get("group") in GROUPS else "advanced", "secret": code,
           "policy": _s(k.get("policy"), 20) or "ro", "validator": _s(k.get("validator"), 40) or "-",
           "apply": _s(k.get("apply"), 80), "label": _s(k.get("label"), 120) or name, "note": _s(k.get("note"), MAX_NOTE),
           "cli": _s(k.get("cli"), 200), "set": k.get("set") is True, "present": k.get("present") is True,
           "unknown": k.get("unknown") is True}
    if code in ("-", "s"):  # plain keys only: a value of a secret never leaves this function, whatever the file says
        row["value"] = _s(k.get("value"), MAX_VALUE)
        if isinstance(k.get("default"), str):   # .env.example's value (Settings › "Changed from default")
            row["default"] = _s(k.get("default"), MAX_VALUE)
    elif code in ("k", "h", "u"):
        row["hint"] = _s(k.get("hint"), 120)
    return row


def snapshot(status_dir: Path) -> dict | None:
    """The snapshot ./stack wrote, every field type-checked (None when there is none yet)."""
    d = _read_json(status_dir / SNAPSHOT, MAX_SNAPSHOT)
    if d.get("version") != 1 or not isinstance(d.get("keys"), list):
        return None
    keys = [r for r in (_key_row(k) for k in d["keys"] if isinstance(k, dict)) if r]
    lc = d.get("last_change") if isinstance(d.get("last_change"), dict) else None
    if lc:
        lc = {"at": _s(lc.get("at"), 40), "keys": [k for k in lc.get("keys") or [] if isinstance(k, str) and NAME.fullmatch(k)][:30],
              "via": _s(lc.get("via"), 20), "result": _s(lc.get("result"), 10)}
    ch = d.get("choices") if isinstance(d.get("choices"), dict) else {}
    stt = ch.get("stt_models") if isinstance(ch.get("stt_models"), dict) else {}
    choices = {
        "stt_models": {p: [m for m in stt.get(p) or [] if isinstance(m, str) and re.fullmatch(r"[a-z0-9.-]{1,64}", m)]
                       for p in ("bedrock", "openai", "groq")},
        "stt_bedrock_ready": [m for m in ch.get("stt_bedrock_ready") or [] if isinstance(m, str)][:10],
        # Bedrock models Bedrock refuses audio for (lib/stt.sh, since October 2026): Settings shows them unavailable
        "stt_bedrock_refused": [m for m in ch.get("stt_bedrock_refused") or [] if isinstance(m, str)][:10],
        "restart": [s for s in ch.get("restart") or [] if isinstance(s, str) and f"restart-{s}" in DIAG_ACTIONS],
        "chat_models": [[m[0], _s(m[1], 80) or m[0]] for m in ch.get("chat_models") or []
                        if isinstance(m, list) and len(m) == 2 and isinstance(m[0], str) and re.fullmatch(r"[a-z0-9.-]{1,64}", m[0])],
        # the folder the Code page's sandbox would see (Settings names it before turning the terminal on with it)
        "code_workspace": _s(ch.get("code_workspace"), 1024),
        # Settings › Claude Code › Models: [id, name, provider, vendor, compat, free, listed, price] (lib/code_models.sh;
        # an older snapshot has no price)
        "code_models": [[m[0], _s(m[1], 80) or m[0], _s(m[2], 20), _s(m[3], 40), m[4] if m[4] in COMPAT else "untested",
                         m[5] is True, m[6] is True, _s(m[7], 40) if len(m) == 8 else ""]
                        for m in (ch.get("code_models") or [])[:1500]
                        if isinstance(m, list) and len(m) in (7, 8) and isinstance(m[0], str) and MODEL_ID.fullmatch(m[0])],
        # web search for Claude Code (lib/websearch.sh websearch_json): the backend in use, its check, what to do
        "websearch": _websearch(ch.get("websearch")),
    }
    written = d.get("written_at") if isinstance(d.get("written_at"), int) else None
    base = d.get("base") if isinstance(d.get("base"), str) and HEX64.fullmatch(d.get("base")) else ""
    return {"written_at": written, "base": base, "remote_on": d.get("remote_on") is True, "last_change": lc,
            "choices": choices, "keys": keys}


WS_BACKENDS = ("", "agentcore", "tavily", "brave", "perplexity", "searxng", "builtin")
WS_STATUS = ("ok", "failed", "unverified", "unchecked", "off")
WS_AGENTCORE = ("", "ready", "denied", "no-gateway", "no-target", "unverified")
WS_ENGINE = re.compile(r"[a-z][a-z0-9 ._-]{0,30}")


def _lines(v) -> list:
    return [_s(f, 900) for f in v[:5] if isinstance(f, str)] if isinstance(v, list) else []


def _websearch(w) -> dict | None:
    """Settings › Models & providers' search cards, as ./stack wrote them (lib/websearch.sh websearch_json): the backend
    in use, its check and what to do, the backends set up, and AgentCore's own state — every field checked; None without
    one (an older snapshot)."""
    if not isinstance(w, dict) or w.get("backend") not in WS_BACKENDS or w.get("status") not in WS_STATUS:
        return None
    ac = w.get("agentcore") if isinstance(w.get("agentcore"), dict) else {}
    gw = ac.get("gateway") if isinstance(ac.get("gateway"), str) and _WS_GATEWAY.fullmatch(ac["gateway"]) else ""
    bi = w.get("builtin") if isinstance(w.get("builtin"), dict) else {}
    engines = bi.get("engines") if isinstance(bi.get("engines"), list) else []
    return {"backend": w["backend"], "name": _s(w.get("name"), 80), "status": w["status"], "why": _s(w.get("why"), 300),
            # why that one (auto's order, or WEBSEARCH_BACKEND by name); "" in an older snapshot
            "reason": _s(w.get("reason"), 200),
            "checked_at": _s(w.get("checked_at"), 40), "fix": _lines(w.get("fix")),
            "set_up": [b for b in (w.get("set_up") or []) if b in WS_BACKENDS and b][:6] if isinstance(w.get("set_up"), list) else [],
            # the built-in SearXNG: on or off, and the search engines it asks (by their SearXNG names)
            "builtin": {"state": bi.get("state") if bi.get("state") in ("on", "off") else "",
                        "engines": [e for e in engines if isinstance(e, str) and WS_ENGINE.fullmatch(e)][:12]},
            "agentcore": {"status": ac.get("status") if ac.get("status") in WS_AGENTCORE else "", "gateway": gw,
                          "why": _s(ac.get("why"), 300), "fix": _lines(ac.get("fix"))}}


_layout_cache: dict = {}


def layout(catalog_dir: Path) -> dict:
    """catalog/settings-layout.tsv, every field type-checked: {"sections": [{id, title, lede, doc}], "rows": [{key,
    section, place, parent, summary}]} in the file's order ({"sections": [], "rows": []} without a readable file). Only
    presentation: what may change and how stays in the snapshot (settings.tsv's policy and validator)."""
    p = catalog_dir / LAYOUT
    try:
        st_ = p.stat()
        if p.is_symlink() or not p.is_file() or st_.st_size > MAX_LAYOUT:
            return {"sections": [], "rows": []}
        stamp = (st_.st_mtime_ns, st_.st_size)
        if _layout_cache.get("path") == str(p) and _layout_cache.get("stamp") == stamp:
            return _layout_cache["value"]
        text = p.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return {"sections": [], "rows": []}
    sections, rows, seen_s, seen_k = [], [], set(), set()
    for line in text.splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        c = line.split("\t")
        if c[0].startswith("@"):
            sid = c[0][1:]
            if sid in SECTIONS and sid not in seen_s and len(c) >= 3:
                seen_s.add(sid)
                doc = c[3] if len(c) > 3 and DOC.fullmatch(c[3]) else ""
                sections.append({"id": sid, "title": _s(c[1], 60) or sid, "lede": _s(c[2], 400), "doc": doc})
            continue
        if len(c) < 5 or c[0] in seen_k or not (NAME.fullmatch(c[0]) or c[0] in OWN_ROWS):
            continue
        # (a parent: a key — or, for a setting shown inside it, one of the page's own rows: the Claude plan switch on
        # Claude's row of Your AI subscriptions)
        if c[1] not in seen_s or c[2] not in PLACES or not (c[3] == "-" or NAME.fullmatch(c[3]) or (c[2] == "with" and c[3] in OWN_ROWS)):
            continue
        if c[2] == "with" and c[3] == "-":
            continue
        seen_k.add(c[0])
        rows.append({"key": c[0], "section": c[1], "place": c[2], "parent": "" if c[3] == "-" else c[3],
                     "summary": "" if c[4] == "-" else _s(c[4], 200)})
    value = {"sections": sections, "rows": rows}
    _layout_cache.update(path=str(p), stamp=stamp, value=value)
    return value


def by_key(snap: dict | None) -> dict:
    return {k["key"]: k for k in (snap or {}).get("keys") or []}


def capability(status_dir: Path, now: float | None = None) -> dict:
    """Whether the running helper takes settings and diagnostics requests (lib/settings_helper.sh writes this), which
    project folder actions, and whether it can show a dialog on the computer's screen (the folder chooser)."""
    now = time.time() if now is None else now
    d = _read_json(status_dir / CAPABILITY, 4096)
    at = d.get("written_at") if isinstance(d.get("written_at"), int) else None
    ok = d.get("settings") == 1 and at is not None and now - at <= CAPABILITY_MAX_AGE_S
    acts = [a for a in d.get("diagnostics") or [] if a in DIAG_ACTIONS] if ok else []
    projects = [a for a in d.get("projects") or [] if a in PROJECT_ACTIONS] if ok else []
    sessions = [a for a in d.get("sessions") or [] if a in SESSIONS_ACTIONS + SESSIONS_REQUESTS] if ok else []
    subs = [a for a in d.get("subscriptions") or [] if a in SUBS_ACTIONS] if ok else []
    local = [a for a in d.get("local") or [] if a in LOCAL_ACTIONS + ("local-server", "local-probe", "local-discover", "local-stop",
                                                                      "local-runtime", "local-runtime-stop", "local-server-billing")] if ok else []
    return {"settings": ok, "diagnostics": acts, "projects": projects, "sessions": sessions, "subscriptions": subs, "local": local,
            "screen": ok and d.get("screen") is True}


def sessions_consent(status_dir: Path) -> dict:
    """What DevOS ADE may read of your Claude Code and devos-claude sessions here (lib/sessions.sh): per project
    folder and tool, always (or once, within the hour), and the folder names for suggestions — every field checked."""
    d = _read_json(status_dir / SESSIONS, 64 * 1024)
    folders, suggest = [], []
    for f in d.get("folders") or []:
        if not isinstance(f, dict) or f.get("tool") not in SESSIONS_TOOLS or f.get("scope") not in ("always", "once"):
            continue
        if not isinstance(f.get("project"), str) or not PROJECT_ID.fullmatch(f["project"]) or not isinstance(f.get("name"), str) or not PROJECT_NAME.fullmatch(f["name"]):
            continue
        host = f.get("host")
        if not (isinstance(host, str) and host.startswith("/") and len(host) <= 1024 and not re.search(r"[\x00-\x1f\x7f]", host)):
            continue
        folders.append({"tool": f["tool"], "project": f["project"], "name": f["name"], "host": host, "scope": f["scope"],
                        "at": f["at"] if isinstance(f.get("at"), int) else None})
        if len(folders) >= 64:
            break
    for x in d.get("suggest") or []:
        if isinstance(x, dict) and x.get("tool") in SESSIONS_TOOLS and x.get("scope") in ("always", "once") and len(suggest) < 2:
            suggest.append({"tool": x["tool"], "scope": x["scope"], "at": x["at"] if isinstance(x.get("at"), int) else None})
    # your setup (Bring your setup: lib/sessions_config.sh), by tool
    setup = []
    for x in d.get("setup") or []:
        if isinstance(x, dict) and x.get("tool") in SETUP_TOOLS and x.get("scope") in ("always", "once") and len(setup) < 3:
            setup.append({"tool": x["tool"], "scope": x["scope"], "at": x["at"] if isinstance(x.get("at"), int) else None})
    return {"written_at": d.get("written_at") if isinstance(d.get("written_at"), int) else None, "folders": folders, "suggest": suggest, "setup": setup}


def project_folders(status_dir: Path) -> dict:
    """The project folders ./stack lists (lib/projects.sh): every field checked; a row that does not fit is dropped."""
    d = _read_json(status_dir / PROJECTS, MAX_PROJECTS_FILE)
    out = []
    for f in d.get("folders") or []:
        if not isinstance(f, dict) or not isinstance(f.get("id"), str) or not PROJECT_ID.fullmatch(f["id"]):
            continue
        if not isinstance(f.get("name"), str) or not PROJECT_NAME.fullmatch(f["name"]) or f.get("mode") not in ("rw", "ro"):
            continue
        host, where = f.get("host"), f.get("path")
        if not (isinstance(host, str) and isinstance(where, str) and host.startswith("/") and where.startswith("/")
                and len(host) <= 1024 and len(where) <= 1024 and not re.search(r"[\x00-\x1f\x7f]", host + where)):
            continue
        out.append({"id": f["id"], "name": f["name"], "host": host, "path": where, "mode": f["mode"], "hidden": f.get("hidden") is True,
                    "added": f["added"] if isinstance(f.get("added"), int) else None, "ok": f.get("ok") is not False,
                    "why": _s(f.get("why"), 300) if f.get("ok") is False else "",
                    # what the running sandbox does not have yet as listed, until it restarts (./stack's word: Docker's)
                    "pending": f.get("pending") if f.get("pending") in ("add", "ro", "rw") else None,
                    # a linked worktree, a submodule's checkout, a .git leading elsewhere: git won't work on it in the
                    # sandbox (the repository it belongs to is never shared) — the kind only, never a path
                    "linked": f.get("linked") if f.get("linked") in ("worktree", "submodule", "other") else None})
        if len(out) >= 16:
            break
    # removed (or left out) but still mounted in the running sandbox until it restarts
    leaving = []
    for x in d.get("leaving") or []:
        p = x.get("path") if isinstance(x, dict) else None
        if (isinstance(p, str) and p.startswith("/") and len(p) <= 1024 and not re.search(r"[\x00-\x1f\x7f]", p)
                and x.get("mode") in ("rw", "ro") and len(leaving) < 16):
            leaving.append({"path": p, "mode": x["mode"]})
    return {"written_at": d.get("written_at") if isinstance(d.get("written_at"), int) else None, "max": 16, "folders": out,
            "leaving": leaving, "running": d.get("running") is True}


def _plain(v, n: int) -> bool:
    """A one-line text of 1 to N characters, no control, format, private-use, unassigned or separator character."""
    return isinstance(v, str) and 0 < len(v) <= n and v.strip() == v and not any(unicodedata.category(c) in ODD_CATEGORIES or (c != " " and unicodedata.category(c) == "Zs") for c in v)


def code_projects(code_projects_dir: Path) -> dict:
    """The Code page's projects as the code container lists them (code/server/projects.mjs summary): {"present", "written_at",
    "projects": [{id, name, root, path, host, mode, gone, folder, kept}]}. That container handles the sandbox's output, so the file
    is as untrusted as any: at most 64 rows, every field checked, a row that does not fit dropped (a missing, unreadable, old or
    wrong file: present False, no projects). Secrets are not in it, and are not read from it: only these fields are copied."""
    d = _read_json(code_projects_dir / CODE_PROJECTS, MAX_CODE_PROJECTS_FILE)
    if not isinstance(d.get("projects"), list):
        return {"present": False, "written_at": None, "projects": []}
    out = []
    for p in d["projects"][:MAX_CODE_PROJECTS]:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) or not CODE_PROJECT_ID.fullmatch(p["id"]):
            continue
        name, where, root, host = p.get("name"), p.get("path"), p.get("root"), p.get("host") is True
        if not _plain(name, 80) or not isinstance(where, str) or not isinstance(root, str) or len(where) > 1024 or (not host and len(where.encode("utf-8", "ignore")) > 251):
            continue
        if host:   # (the folders of this computer come from ./stack's own list: answers.folders — never from this file)
            continue
        if p["id"] == "ws":
            if where != "/workspace" or root != "":
                continue
        elif not WORKSPACE_PATH.fullmatch(where) or where == "/workspace" or root != where[len("/workspace/"):] \
                or any(unicodedata.category(c) in ODD_CATEGORIES for c in where):
            continue
        if any(x["id"] == p["id"] or x["path"] == where for x in out):
            continue
        out.append({"id": p["id"], "name": name, "path": where, "host": host, "mode": "ro" if p.get("mode") == "ro" else "rw",
                    "gone": p.get("gone") is True, "folder": "missing" if p.get("folder") == "missing" or p.get("gone") is True else "ok",
                    "kept": p.get("kept") is True})
    return {"present": True, "written_at": d["written_at"] if isinstance(d.get("written_at"), int) else None, "projects": out}


def backups(status_dir: Path) -> dict:
    """The backup list ./stack and the helper write (names, kinds, sizes, times; never contents)."""
    d = _read_json(status_dir / BACKUPS, 256 * 1024)
    out = []
    for b in d.get("backups") or []:
        if not isinstance(b, dict) or not isinstance(b.get("name"), str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", b["name"]):
            continue
        out.append({"name": b["name"], "kind": b.get("kind") if b.get("kind") in ("manual", "auto", "nightly", "portal") else "manual",
                    "bytes": b["bytes"] if isinstance(b.get("bytes"), int) else None,
                    "at": b["at"] if isinstance(b.get("at"), int) else None, "rollback": b.get("rollback") is True})
    n = d.get("nightly") if isinstance(d.get("nightly"), dict) else {}
    return {"written_at": d.get("written_at") if isinstance(d.get("written_at"), int) else None, "backups": out[-200:],
            "nightly": {"on": n.get("on") is True, "hour": n.get("hour") if isinstance(n.get("hour"), int) else 2,
                        "keep": n.get("keep") if isinstance(n.get("keep"), int) else 7}}


def versions(status_dir: Path) -> dict:
    """The core services' versions ./stack writes (lib/versions.sh): what runs, what this release pins, the newest
    upstream the maintainers found when it was made; one sentence per service for the page."""
    d = _read_json(status_dir / VERSIONS, 64 * 1024)
    ver = re.compile(r"[A-Za-z0-9._+-]{1,60}")
    out = []
    for x in d.get("services") or []:
        if not isinstance(x, dict) or not isinstance(x.get("id"), str) or not re.fullmatch(r"[a-z0-9-]{1,40}", x["id"]):
            continue
        v = {k: (x[k] if isinstance(x.get(k), str) and ver.fullmatch(x[k]) else "") for k in ("running", "pinned", "newest")}
        state = x.get("state") if x.get("state") in ("current", "behind", "pending", "stopped") else "current"
        notes = x.get("notes") if isinstance(x.get("notes"), str) and re.fullmatch(r"https://(github\.com|hub\.docker\.com)/[A-Za-z0-9._/~-]{1,200}", x["notes"]) else ""
        name = x.get("name") if isinstance(x.get("name"), str) and len(x["name"]) <= 40 and not re.search(r"[\x00-\x1f\x7f<>]", x["name"]) else x["id"]
        out.append({"id": x["id"], "name": name, **v, "state": state, "notes": notes})
    checked = d.get("checked") if isinstance(d.get("checked"), str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", d["checked"]) else ""
    return {"written_at": d.get("written_at") if isinstance(d.get("written_at"), int) else None, "checked": checked, "services": out[:20]}


def report(status_dir: Path) -> dict:
    p = status_dir / REPORT
    try:
        if p.is_symlink() or not p.is_file() or p.stat().st_size > MAX_REPORT:
            return {"text": "", "written_at": None}
        return {"text": p.read_text(encoding="utf-8", errors="replace"), "written_at": int(p.stat().st_mtime)}
    except OSError:
        return {"text": "", "written_at": None}


# --- validators (lib/settings.sh _sv_*) ---

_CTRL = re.compile(r"[\x00-\x1f\x7f]")
_LITELLM_SYMBOL = re.compile(r"[^A-Za-z0-9]")


def _envsafe(v: str) -> str | None:
    if _CTRL.search(v):
        return "must not contain control characters (tabs, line breaks)"
    if any(c in v for c in "$\"'`\\"):
        return "must not contain $, quotes, backticks or backslashes"
    if " #" in v:
        return "must not contain a space followed by #"
    if v != v.strip(" \t\n\r\f\v"):
        return "must not start or end with a space"
    return None


def _blen(v: str) -> int:
    return len(v.encode("utf-8", "surrogatepass"))


def _portal_password(v, remote_on=False):
    e = _envsafe(v)
    if e:
        return e
    if _blen(v) < 12:
        return "must be at least 12 characters"
    if _blen(v) > 128:
        return "must be at most 128 characters"
    if remote_on and _blen(v) < 16:
        return "must be at least 16 characters while remote access is on"
    return None


def _litellm_password(v, remote_on=False):
    e = _envsafe(v)
    if e:
        return e
    if _blen(v) > 128:
        return "must be at most 128 characters"
    if not (_blen(v) >= 12 and re.search(r"[A-Z]", v) and re.search(r"[a-z]", v) and re.search(r"[0-9]", v)
            and _LITELLM_SYMBOL.search(v)):
        return "needs 12+ characters with an upper- and a lowercase letter, a digit and a symbol (LiteLLM's rule)"
    return None


def _email(v, remote_on=False):
    if _blen(v) > 254:
        return "is too long"
    if not re.fullmatch(r"[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}", v):
        return "must be an email address in lowercase (name@example.com)"
    return None


def _aws_key_id(v, remote_on=False):
    if v.startswith("ASIA"):
        return "is a temporary key (ASIA…), which expires: use a long-lived IAM user key (AKIA…)"
    return None if re.fullmatch(r"AKIA[A-Z0-9]{16}", v) else "must be an IAM user access key ID: AKIA and 16 more letters or digits"


def _aws_secret(v, remote_on=False):
    return None if re.fullmatch(r"[A-Za-z0-9/+]{40}", v) else "must be 40 characters (letters, digits, / and +)"


def _budget(v, remote_on=False):
    ok = re.fullmatch(r"[0-9.]+", v) and v.count(".") <= 1 and v != "." and len(v) <= 12
    if ok:
        try:
            ok = 0 < float(v) <= 100000
        except ValueError:
            ok = False
    return None if ok else "must be a number of USD above 0 and at most 100000 (e.g. 50 or 12.50)"


# private addresses as numbers only (10.attacker.example is a public name)
_PRIVATE = re.compile(r"(localhost|host\.docker\.internal|.*\.(local|lan|internal|home\.arpa)"
                      r"|(10\.[0-9]{1,3}|192\.168|127\.[0-9]{1,3}|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}\.[0-9]{1,3})")


def _webhook(v, remote_on=False):
    if v == "":
        return None
    e = _envsafe(v)
    if e:
        return e
    if len(v) > MAX_VALUE:
        return f"is too long (at most {MAX_VALUE} characters)"
    if not re.fullmatch(r"https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~:/?&=%+,;@!*()-]*)?", v):
        return "must be an https:// URL without spaces, quotes or #"
    if v.startswith("https://"):
        return None
    host = re.split(r"[:/]", v[len("http://"):], maxsplit=1)[0].lower()
    return None if _PRIVATE.fullmatch(host) else "must use https:// (plain http:// only for a host on your own network)"


def _one_of(*allowed, msg):
    return lambda v, remote_on=False: None if v in allowed else msg


def _hour(v, remote_on=False):
    return None if re.fullmatch(r"[0-9]|1[0-9]|2[0-3]", v) else "must be an hour from 0 to 23"


def _stt_key(v, remote_on=False):
    return None if v == "" or (re.fullmatch(r"[A-Za-z0-9_-]+", v) and 20 <= len(v) <= 512) else \
        "must be an API key: 20-512 letters, digits, - and _"


def _stt_model(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[a-z0-9.-]{1,64}", v) else "must be a model name (lowercase letters, digits, . and -)"


def _or_key(v, remote_on=False):
    return None if v == "" or (re.fullmatch(r"[A-Za-z0-9_-]+", v) and len(v) <= 256) else \
        "must be an OpenRouter key (sk-or-…; letters, digits, - and _)"


def _or_mode(v, remote_on=False):
    return None if v == "" or (re.fullmatch(r"[A-Za-z0-9._/:~,-]+", v) and len(v) <= MAX_VALUE) else \
        "must be all, free, paid or a comma list of model ids"


def _xl_key(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[A-Za-z0-9_-]{20,256}", v) else \
        "must be an Experiential Labs key (20-256 letters, digits, - and _)"


_XL_ID = re.compile(r"(?:xl/)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")


def _xl_models(v, remote_on=False):
    ok = v == "" or (len(v) <= MAX_VALUE and all(_XL_ID.fullmatch(m) for m in v.split(",")))
    return None if ok else "must be a comma list of the gateway's model ids (letters, digits, . _ : and -)"


_WS_GATEWAY = re.compile(r"https://[a-z0-9-]{1,100}\.gateway\.bedrock-agentcore\.[a-z0-9-]{1,30}\.amazonaws\.com/mcp")


def _ws_gateway(v, remote_on=False):
    return None if v == "" or _WS_GATEWAY.fullmatch(v) else \
        "must be an AgentCore gateway's MCP URL: https://GATEWAY_ID.gateway.bedrock-agentcore.REGION.amazonaws.com/mcp"


def _ws_key(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[A-Za-z0-9_-]{16,256}", v) else "must be an API key: 16-256 letters, digits, - and _"


def _int_1_5000(v, remote_on=False):
    return None if v == "" or (re.fullmatch(r"[1-9][0-9]{0,3}", v) and int(v) <= 5000) else \
        "must be a whole number from 1 to 5000 (blank = 1000)"


def _login(v, remote_on=False):
    ok = (re.fullmatch(r"[A-Za-z0-9@._+-]+", v) and "@" in v and not v.startswith("@") and not v.endswith("@")
          and len(v) <= 254 and v == v.lower())
    return None if ok else "must be a Tailscale login in lowercase (you@example.com or you@github)"


def _range(lo, hi, msg):
    return lambda v, remote_on=False: None if v == "" or (re.fullmatch(r"[1-9][0-9]?", v) and lo <= int(v) <= hi) else msg


def _model_pin(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[a-z0-9.-]{1,64}", v) else "must be one of the models your key can use (blank = automatic)"


def _code_models(v, remote_on=False):
    ok = v in ("", "all", "anthropic") or (len(v) <= MAX_VALUE and all(MODEL_ID.fullmatch(m) for m in v.split(",")))
    return None if ok else "must be all, anthropic or a comma list of model ids"


def _code_model(v, remote_on=False):
    return None if v == "" or MODEL_ID.fullmatch(v) else "must be a model id (blank = the main model)"


# A Bedrock model or inference-profile id to render beyond the catalog (lib/models.sh valid_bedrock_extra_id): letters,
# digits, . _ : / and -, at most 160, never an ARN.
_BEDROCK_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}")


def _bedrock_models(v, remote_on=False):
    ok = v == "" or (len(v) <= MAX_VALUE and all(not m.startswith("arn:") and _BEDROCK_ID.fullmatch(m) for m in v.split(",")))
    return None if ok else "must be a comma list of Bedrock model or inference-profile ids (letters, digits, . _ : / and -; never an ARN)"


# A registered local model (lib/local_models.sh valid_local_entry): "<runtime>:<id>", at most 24 in a list.
_LOCAL_ENTRY = re.compile(r"(dmr|ollama|mlx|llamacpp|lmstudio|vllm):[A-Za-z0-9][A-Za-z0-9._:/-]{0,125}")


def _local_models(v, remote_on=False):
    ok = v == "" or (len(v) <= MAX_VALUE and len(v.split(",")) <= 24 and all(_LOCAL_ENTRY.fullmatch(m) for m in v.split(",")))
    return None if ok else "must be a comma list of dmr:, mlx:, ollama:, llamacpp:, lmstudio: or vllm:<id> (letters, digits, . _ : / and -; at most 24)"


_MSRV_URL = r"https?://(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:]+\])(?::[0-9]{1,5})?(?:/[A-Za-z0-9._~/-]*)?(?:;trust)?"


def _model_servers(v, remote_on=False):   # (lib/local_models.sh valid_msrv_list)
    items = [x.strip() for x in v.split(",")] if v else []
    ok = len(v) <= MAX_VALUE and len(items) <= 8 and all(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,23}=" + _MSRV_URL, x) for x in items)
    return None if ok else "must be a comma list of name=http(s)://host[:port] (at most 8; no user:password@)"


def _model_server_keys(v, remote_on=False):
    ok = v == "" or all(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,23}=[A-Za-z0-9._~+/=-]{1,200}", x) for x in v.split(","))
    return None if ok else "must be name=key pairs"


def _model_server_models(v, remote_on=False):
    ok = v == "" or all(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,23}:(\*|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})", x) for x in v.split(","))
    return None if ok else "must be name:model-id (or name:* for all) pairs"


def _model_server_kinds(v, remote_on=False):   # (lib/local_models.sh valid_msrv_kinds)
    ok = v == "" or all(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,23}=(self|hosted)", x) for x in v.split(","))
    return None if ok else "must be name=self or name=hosted pairs"


def _model_server_prices(v, remote_on=False):   # (lib/local_models.sh valid_msrv_prices)
    num = r"[0-9]{1,6}(\.[0-9]{1,6})?"
    ok = v == "" or (len(v) <= MAX_VALUE and all(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,23}:(\*|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})=" + num + ";" + num, x) for x in v.split(",")))
    return None if ok else "must be name:model-id=IN;OUT (or name:*=IN;OUT) pairs, US dollars per million tokens"


def _hf_token(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"hf_[A-Za-z0-9]{20,200}", v) else "must be a Hugging Face token (hf_ and letters and digits)"


def _oauth_client_id(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[A-Za-z0-9._-]{1,128}", v) else \
        f"must be an application (client) ID: letters, digits, ., _ and - (blank = {brand.NAME}'s own app)"


def _app_slug(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?", v) else \
        "must be the app's name as its URL has it: lowercase letters, digits and - (github.com/apps/NAME)"


def _gemini_project(v, remote_on=False):
    return None if v == "" or re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", v) else \
        "must be a Google Cloud project ID: 6 to 30 lowercase letters, digits and hyphens, starting with a letter, not ending with a hyphen (blank = not set)"


def _models_list(v, remote_on=False):
    return None if v == "" or (re.fullmatch(r"[a-z0-9.-]+(,[a-z0-9.-]+)*", v) and len(v) <= MAX_VALUE) else \
        "must be a comma list of model names"


def _pw_hash(v, remote_on=False):
    m = re.fullmatch(r"pbkdf2-sha256:([0-9]{6,8}):[0-9a-f]{16}:[0-9a-f]{64}", v)
    return None if m and 100000 <= int(m.group(1)) <= 10000000 else "is not a password hash this version accepts"


VALIDATORS = {
    "portal_password": _portal_password, "litellm_password": _litellm_password, "email": _email,
    "aws_key_id": _aws_key_id, "aws_secret": _aws_secret, "budget": _budget, "webhook": _webhook,
    "bool": _one_of("true", "false", msg="must be true or false"),
    "on_off": _one_of("on", "off", msg="must be on or off"),
    "true_blank": _one_of("true", "", msg="must be true or blank"),
    "egress": _one_of("internet", "host", "off", "", msg="must be internet, host or off (blank = internet)"),
    "hour": _hour,
    "stt_provider": _one_of("bedrock", "openai", "groq", "", msg="must be bedrock, openai, groq or blank (the browser)"),
    "local_runtime": _one_of("", "auto", "mlx", "dmr", "ollama", "llamacpp", "lmstudio", "vllm", msg="must be auto, mlx, dmr, ollama, llamacpp, lmstudio or vllm (blank = auto)"),
    "stt_key": _stt_key, "stt_model": _stt_model, "or_key": _or_key, "or_mode": _or_mode, "int_1_5000": _int_1_5000,
    "xl_key": _xl_key, "xl_models": _xl_models,
    "ws_backend": _one_of("", "auto", "off", "agentcore", "tavily", "brave", "perplexity", "searxng", "builtin",
                          msg="must be auto, off, agentcore, tavily, brave, perplexity, searxng or builtin (blank = auto)"),
    "ws_gateway": _ws_gateway, "ws_key": _ws_key,
    "login": _login,
    "days": _range(1, 90, "must be a whole number of days from 1 to 90 (blank = 30)"),
    "pct": _range(50, 99, "must be a percentage from 50 to 99 (blank = 80)"),
    "keep": _range(1, 60, "must be a whole number from 1 to 60 (blank = 7)"),
    "model_pin": _model_pin, "models_list": _models_list, "pw_hash": _pw_hash,
    "code_models": _code_models, "code_model": _code_model, "bedrock_models": _bedrock_models, "local_models": _local_models, "model_servers": _model_servers, "model_server_keys": _model_server_keys, "model_server_models": _model_server_models, "model_server_kinds": _model_server_kinds, "model_server_prices": _model_server_prices, "hf_token": _hf_token,
    "oauth_client_id": _oauth_client_id, "app_slug": _app_slug, "gemini_project": _gemini_project,
}

_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def validate(validator: str, value: str, remote_on: bool = False) -> str | None:
    fn = VALIDATORS.get(validator)
    if fn is None:
        return "is not a setting you can change"
    if _blen(value) > MAX_VALUE:
        return "is too long"
    if _CONTROL.search(value):   # never a control character, whatever the key (lib/settings.sh: setting_validate)
        return "must not contain control characters (tabs, line breaks)"
    return fn(value, remote_on)


_WEAKEN_WORD = {"BACKUP_KEEP": "lowered", "BACKUP_NIGHTLY": "turned off", "PORTAL_SESSION_DAYS": "made longer", "TERMINAL_EGRESS": "opened further",
                "BUDGET_ALERT_PCT": "raised", "BUDGET_CLAUDE_CODE": "raised", "BUDGET_OPENWEBUI": "raised",
                "BUDGET_SETUP": "raised", "BUDGET_TERMINAL": "raised", "AUTO_UPDATE": "turned off",
                "UPDATE_CHECK": "turned off"}
_BUDGET_DEFAULT = {"BUDGET_CLAUDE_CODE": 200.0, "BUDGET_OPENWEBUI": 50.0, "BUDGET_SETUP": 5.0, "BUDGET_TERMINAL": 50.0}


def _eff_int(v: str, lo: int, hi: int, default: int) -> int:
    """V as the stack reads it: a whole number in LO..HI, else DEFAULT (lib/settings.sh _eff_int)."""
    return int(v) if re.fullmatch(r"[0-9]{1,3}", v or "") and lo <= int(v) <= hi else default


def _eff_budget(key: str, v: str) -> float:
    return float(v) if re.fullmatch(r"[0-9]*\.?[0-9]+|[0-9]+\.", v or "") else _BUDGET_DEFAULT.get(key, 5.0)


_ON = ("true", "1", "yes", "on")
_OFF = ("false", "0", "no", "off")


def egress_mode(v: str) -> str:
    """TERMINAL_EGRESS as the stack reads it (lib/common.sh egress_mode): host; off (false/0/no/off); else internet, the
    default (blank, and the old on values)."""
    v = (v or "").strip().lower()
    return "host" if v == "host" else "off" if v in _OFF else "internet"


_EGRESS_RANK = {"off": 0, "internet": 1, "host": 2}


def _remote_preview_may_be_on(v: str, ctx: dict) -> bool:
    """REMOTE_PREVIEW=v may turn previews over remote access on: true, or anything not false in own-domain mode with a
    REMOTE_PREVIEW_DOMAIN (lib/code.sh code_remote_preview_wanted: blank is on there) — an upper bound, so every change
    that may turn them on counts as less protection. lib/settings.sh _remote_preview_may_be_on is the same."""
    v = (v or "").strip().lower()
    if v in _ON:
        return True
    if v in _OFF:
        return False
    return (ctx.get("REMOTE_MODE") or "") == "domain" and bool(ctx.get("REMOTE_PREVIEW_DOMAIN"))


def weakens(key: str, new: str, old: str, ctx: dict | None = None) -> bool:
    """NEW protects less than OLD, both as they take effect (policy widen-local: that direction only from this
    computer). lib/settings.sh setting_weakens is the same. ctx: the other settings' values ({KEY: value})."""
    if key == "BACKUP_KEEP":
        return _eff_int(new, 1, 60, 7) < _eff_int(old, 1, 60, 7)
    if key == "PORTAL_SESSION_DAYS":
        return _eff_int(new, 1, 90, 30) > _eff_int(old, 1, 90, 30)
    if key == "BUDGET_ALERT_PCT":
        return _eff_int(new, 50, 99, 80) > _eff_int(old, 50, 99, 80)
    if key in _BUDGET_DEFAULT:
        return _eff_budget(key, new) > _eff_budget(key, old)
    if key in ("BACKUP_NIGHTLY", "AUTO_UPDATE"):
        return new != "on" and old == "on"
    if key == "UPDATE_CHECK":
        return new == "false" and old != "false"
    if key == "REMOTE_PREVIEW":
        return _remote_preview_may_be_on(new, ctx or {}) and (old or "").strip().lower() not in _ON
    if key == "TERMINAL_EGRESS":   # off → internet (public addresses) → host (this computer's services too)
        return _EGRESS_RANK[egress_mode(new)] > _EGRESS_RANK[egress_mode(old)]
    return new == "true" and old != "true"


def policy_error(row: dict, value: str, local: bool, ctx: dict | None = None) -> str | None:
    p = row.get("policy")
    if p == "edit":
        return None
    if p == "regen":
        return "can only be regenerated (Regenerate makes a new random value)"
    if p == "local":
        return None if local else f"can only be changed from the computer running {brand.NAME}"
    if p == "on-only":
        return None if value == "true" else "can only be turned on here (turning it off is a terminal step: edit .env)"
    if p == "widen-local":
        if local or not weakens(row.get("key", ""), value, row.get("value") or "", ctx):
            return None
        return f"can only be {_WEAKEN_WORD.get(row.get('key'), 'turned on')} from the computer running {brand.NAME} (the other way works everywhere)"
    return f"is read-only here: {row.get('cli') or 'see ./stack config'}"


# --- request files ---

MAX_AUTH = 300                      # bytes of the password a request carries (the helper's limit: 400 base64 characters)
CONFIRMS = ("other-aws-account",)   # what a change may confirm (the new AWS key belongs to another account)
STALE_REQUEST_S = 150               # the helper takes a request for 2 minutes; then the portal deletes its own file


def sweep_requests(request_dir: Path, now: float | None = None) -> int:
    """Deletes the portal's own settings and diagnostics requests the helper did not take in time (they hold the
    password and new values in base64). -> how many"""
    now = time.time() if now is None else now
    n = 0
    try:
        entries = list(request_dir.iterdir())
    except OSError:
        return 0
    for p in entries:
        if not (re.fullmatch(r"cfg-[0-9a-f]{32}\.req|(act|ses)-[0-9a-f]{32}\.json|\.(cfg|act|ses)-.*\.tmp", p.name)):
            continue
        try:
            st_ = p.lstat()
            if now - st_.st_mtime > STALE_REQUEST_S:
                p.unlink()
                n += 1
        except OSError:
            pass
    return n

def _write_atomic(request_dir: Path, prefix: str, name: str, body: bytes) -> None:
    fd, tmp = tempfile.mkstemp(prefix=f".{prefix}-", suffix=".tmp", dir=request_dir)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(body)
        os.chmod(tmp, 0o640)   # like admin.write_request: the helper reads it through your group on Linux
        os.replace(tmp, request_dir / name)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _b64(v: str) -> str:
    return base64.b64encode(v.encode("utf-8", "surrogatepass")).decode("ascii")


def build_request(nonce: str, base: str, local: bool, password: str, values: dict, now: float | None = None,
                  regen: tuple = (), confirm: tuple = ()) -> bytes:
    lines = ["devos-ade-settings 1", f"nonce {nonce}", f"requested_at {int(time.time() if now is None else now)}",
             f"base {base}", f"origin {'local' if local else 'remote'}", f"auth {_b64(password)}"]
    lines += [f"confirm {c}" for c in confirm if c in CONFIRMS]
    lines += [f"set {k} {_b64(v)}" for k, v in values.items()]
    lines += [f"regen {k}" for k in regen if k in REGEN]
    lines.append("end")
    body = ("\n".join(lines) + "\n").encode("ascii")
    if len(body) > MAX_REQUEST:
        raise ValueError("too large")
    return body


def write_request(request_dir: Path, base: str, local: bool, password: str, values: dict, regen: tuple = (),
                  confirm: tuple = ()) -> str:
    """REQUEST_DIR/cfg-<nonce>.req for the helper. -> nonce"""
    if not (values or regen) or len(values) + len(regen) > MAX_KEYS or not HEX64.fullmatch(base or ""):
        raise ValueError("bad request")
    if any(not NAME.fullmatch(k) for k in values) or any(k not in REGEN for k in regen):
        raise ValueError("bad key")
    nonce = secrets.token_hex(16)
    _write_atomic(request_dir, "cfg", f"cfg-{nonce}.req",
                  build_request(nonce, base, local, password, values, regen=regen, confirm=confirm))
    return nonce


def write_project_action(request_dir: Path, action: str, password: str, when: str, *, project: str | None = None,
                         mode: str = "rw", hide: bool = False, now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: a project folder action for the helper — the folder chooser on the computer's
    screen (project-pick: only written for a local session), or a project named by its id. Never a path. -> nonce"""
    if action not in PROJECT_ACTIONS or when not in ("now", "idle"):
        raise ValueError("action not allowed")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    body = {"action": action, "requested_at": int(time.time() if now is None else now), "nonce": nonce, "auth": _b64(password), "when": when}
    if action == "project-pick":
        if mode not in ("rw", "ro") or not isinstance(hide, bool):
            raise ValueError("bad request")
        body.update({"mode": mode, "hide": hide, "origin": "local"})
    else:
        if not isinstance(project, str) or not PROJECT_ID.fullmatch(project):
            raise ValueError("bad project id")
        body["project"] = project
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    if len(raw) > 768:   # (the helper's limit: lib/settings_helper.sh ACT_MAX_BYTES)
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


def write_sessions_action(request_dir: Path, password: str, project: str, tool: str, now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: what DevOS ADE may read of your sessions here, taken back — by a project's id (or
    all) and a tool (claude, claude-bedrock — devos-claude's, by its internal name —, both, or suggest: the folder
    names). Never a path. -> nonce"""
    if not (project == "all" or (isinstance(project, str) and PROJECT_ID.fullmatch(project))) or tool not in REVOKE_TOOLS \
            or (tool.startswith("setup-") and project != "all"):
        raise ValueError("bad request")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    raw = json.dumps({"action": "sessions-revoke", "requested_at": int(time.time() if now is None else now), "nonce": nonce, "auth": _b64(password),
                      "project": project, "tool": tool}, separators=(",", ":")).encode("ascii")
    if len(raw) > 768:   # (the helper's limit: lib/settings_helper.sh ACT_MAX_BYTES)
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


_LOCAL_REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
_LOCAL_QUANT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
_LOCAL_LICENSE = re.compile(r"[A-Za-z0-9.+-]{1,40}")


def write_local_action(request_dir: Path, password: str, action: str, repo: str, quant: str, *, size: int = 0, tools: str = "unknown",
                       context: int = 0, params_m: int = 0, license: str = "unknown", now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: a local-model download (local-pull: a Hugging Face repo and quant, with the facts the
    page worked out: size, tool use, context, parameters, license) or removal (local-remove: the two names alone) for the
    helper, with the password. Never a URL or a path. -> nonce"""
    if action not in LOCAL_ACTIONS or not _LOCAL_REPO.fullmatch(repo) or not _LOCAL_QUANT.fullmatch(quant):
        raise ValueError("bad request")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    body = {"action": action, "requested_at": int(time.time() if now is None else now), "nonce": nonce, "auth": _b64(password),
            "repo": repo, "quant": quant}
    if action == "local-pull":
        if tools not in ("yes", "no", "unknown") or not _LOCAL_LICENSE.fullmatch(license) or min(size, context, params_m) < 0 \
                or size > 10 ** 13 or context > 10 ** 9 or params_m > 10 ** 9:
            raise ValueError("bad request")
        body.update({"bytes": int(size), "tools": tools, "context": int(context), "params_m": int(params_m), "license": license})
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    if len(raw) > 1280:   # (the helper's limit: lib/settings_helper.sh ACT_MAX_BYTES)
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


def write_local_stop_action(request_dir: Path, op: str, now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: Pause or Cancel of the running local-model download (cancel also deletes a paused or
    stopped one's part). No password: it only ever stops something and spends nothing; the portal writes it behind its
    session, CSRF and origin checks, and the helper rate-limits it. -> nonce"""
    if op not in ("pause", "cancel"):
        raise ValueError("bad request")
    nonce = secrets.token_hex(16)
    raw = json.dumps({"action": "local-stop", "requested_at": int(time.time() if now is None else now), "nonce": nonce, "op": op},
                     separators=(",", ":")).encode("ascii")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


RUNTIME_IDS = ("ollama", "llamacpp", "lmstudio", "vllm")   # (lib/runtimes.sh RUNTIME_IDS)
RUNTIME_OPS_PW = ("install", "start", "uninstall")   # with the password (local-runtime)
RUNTIME_OPS_FREE = ("stop", "cancel", "logs")        # without (local-runtime-stop): a stop, or a read of its log


def write_runtime_action(request_dir: Path, op: str, runtime: str, password: str = "", now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: a model runtime's install, start or removal (local-runtime, with the password), or its
    stop, the running install's cancel or a read of its log (local-runtime-stop: no password — it stops something or
    reads, and spends nothing; the portal writes it behind its session, CSRF and origin checks, the helper rate-limits
    it). The op and the runtime's id only. -> nonce"""
    if runtime not in RUNTIME_IDS or op not in RUNTIME_OPS_PW + RUNTIME_OPS_FREE:
        raise ValueError("bad request")
    nonce = secrets.token_hex(16)
    body = {"action": "local-runtime" if op in RUNTIME_OPS_PW else "local-runtime-stop",
            "requested_at": int(time.time() if now is None else now), "nonce": nonce}
    if op in RUNTIME_OPS_PW:
        if not password or len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
            raise ValueError("bad request")
        body["auth"] = _b64(password)
    body.update({"op": op, "id": runtime})
    _write_atomic(request_dir, "act", f"act-{nonce}.json", json.dumps(body, separators=(",", ":")).encode("ascii"))
    return nonce


_MSRV_NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,23}")
_MSRV_REQ_URL = re.compile(r"https?://[]A-Za-z0-9._:[/~-]{1,200}")
_MSRV_KEY = re.compile(r"[A-Za-z0-9._~+/=-]{1,200}")
_MSRV_KIND = re.compile(r"self|hosted")
# JON-849: id=IN;OUT entries (US dollars per million input / output tokens; id * is the server's default), or "none" to clear
_MSRV_PRICES = re.compile(r"(\*|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})=[0-9]{1,6}(\.[0-9]{1,6})?;[0-9]{1,6}(\.[0-9]{1,6})?"
                          r"(,(\*|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})=[0-9]{1,6}(\.[0-9]{1,6})?;[0-9]{1,6}(\.[0-9]{1,6})?)*|none")
_MSRV_MODELS = re.compile(r"(\*|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})(,(\*|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}))*")


def write_local_server_action(request_dir: Path, password: str, op: str, *, name: str = "", url: str = "", trust: bool = False,
                              key: str = "", models: str = "", ref: str = "", kind: str = "", prices: str = "",
                              now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: one model-server operation for the helper, with the password — probe a candidate
    address (nothing saved), save it with the models to register, change a saved server's models or key (key "" removes
    it), or remove it. The API key travels base64 in this one owner-only file, like the password; it is never echoed
    anywhere. Every field is checked here and again by the helper. -> nonce"""
    if op not in LOCAL_SERVER_OPS or (name and not _MSRV_NAME.fullmatch(name)) or (url and not _MSRV_REQ_URL.fullmatch(url)) \
            or (key and not _MSRV_KEY.fullmatch(key)) or (models and not _MSRV_MODELS.fullmatch(models)) or len(models) > 1600 \
            or not re.fullmatch(r"[0-9a-f]{8,32}", ref) or (kind and not _MSRV_KIND.fullmatch(kind)) \
            or (prices and (not _MSRV_PRICES.fullmatch(prices) or len(prices) > 1600)):
        raise ValueError("bad request")
    if op in ("save", "models", "key", "remove", "billing") and not name or op in ("probe", "save") and not url:
        raise ValueError("bad request")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    body = {"action": "local-server", "requested_at": int(time.time() if now is None else now), "nonce": nonce, "auth": _b64(password),
            "op": op, "name": name, "url": url, "trust": bool(trust), "key": _b64(key) if key else "", "models": models, "ref": ref}
    if kind or prices:   # (what it is billed as, JON-849: the helper's second shape of this request, kind and prices before ref)
        body = {**{k: v for k, v in body.items() if k != "ref"}, "kind": kind, "prices": prices, "ref": ref}
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    if len(raw) > 3072:   # (the helper's limit: lib/settings_helper.sh ACT_MAX_BYTES)
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


def write_local_probe_action(request_dir: Path, *, url: str, trust: bool = False, key: str = "", ref: str = "", now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: the form's "Check server" — ask a candidate address for its model list, nothing
    saved. Read-only for the stack, so it carries NO password (the portal writes it only behind its session, CSRF and
    origin checks; the helper has the same probe and SSRF guards as ever, lib/msrv_target.py). The API key, if one was
    typed, travels base64 in this one owner-only file and is never echoed. -> nonce"""
    if not url or not _MSRV_REQ_URL.fullmatch(url) or (key and not _MSRV_KEY.fullmatch(key)) or not re.fullmatch(r"[0-9a-f]{8,32}", ref):
        raise ValueError("bad request")
    nonce = secrets.token_hex(16)
    body = {"action": "local-probe", "requested_at": int(time.time() if now is None else now), "nonce": nonce,
            "url": url, "trust": bool(trust), "key": _b64(key) if key else "", "ref": ref}
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    if len(raw) > 3072:
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


def write_local_discover_action(request_dir: Path, *, ref: str, now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: the Model servers card's auto-detect (JON-1262) — scan this computer's own common
    ports for a server already running. Read-only and this computer only, so NO password (the portal writes it only
    behind its session, CSRF and origin checks). No address or key is carried: the ports are a fixed allowlist in the
    stack (lib/local_models.sh), only the ref. -> nonce"""
    if not ref or not isinstance(ref, str) or not re.fullmatch(r"[0-9a-f]{8,32}", ref):
        raise ValueError("bad request")
    nonce = secrets.token_hex(16)
    body = {"action": "local-discover", "requested_at": int(time.time() if now is None else now), "nonce": nonce, "ref": ref}
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


def write_subs_action(request_dir: Path, password: str, action: str, tool: str | None = None, now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: your AI subscriptions — ask the sandbox again (subscriptions-check), or one tool's
    own sign-out (subscriptions-signout, by its id); -chat: the same for Chat's sandbox. Never a path, never more than
    these words. -> nonce"""
    if action not in SUBS_ACTIONS or (action in SUBS_SIGNOUT) != (tool is not None) \
            or (tool is not None and tool not in SUBS_SIGNOUT[action]):
        raise ValueError("bad request")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    body = {"action": action, "requested_at": int(time.time() if now is None else now), "nonce": nonce, "auth": _b64(password)}
    if tool is not None:
        body["tool"] = tool
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    if len(raw) > 768:   # (the helper's limit: lib/settings_helper.sh ACT_MAX_BYTES)
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", raw)
    return nonce


def write_sessions_request(request_dir: Path, action: str, password: str, remote: bool, *, project: str | None = None,
                           tool: str = "both", scan: str | None = None, rows: list | None = None, session: str | None = None,
                           digest: str | None = None, thinking: str = "default", outputs: str = "out", keep: list | None = None,
                           units: list | None = None, mode: str = "replace", conflict: str = "leave", mirror: dict | None = None,
                           now: float | None = None) -> str:
    """REQUEST_DIR/ses-<nonce>.json: what the Code page's Import sheet asks of the computer, for the helper — one line,
    its fields in a fixed order, every one checked here and again by the helper (lib/sessions.sh), never a path:
      sessions-scan     {…,"origin","project","tool"}               a look (asks on the computer's screen)
      sessions-fetch    {…,"origin","project","scan","rows"}        rows of that look read in
      sessions-suggest  {…,"origin"}                                the folders your tools kept sessions for
      sessions-copy     {…,"origin","project","session","digest","thinking","outputs","keep"}
                                                                    a copy that keeps the findings named by keep, or
                                                                    brings its tool outputs ("outputs":"in", keep may
                                                                    be empty then) — from another device, only so
      setup-scan        {…,"origin","project","tool"}               a look at your setup (project: a project's id or -)
      setup-fetch       {…,"origin","scan","rows"}                  rows of that look opened
      setup-copy        {…,"origin","units","digest","mode","conflict","keep"}   (keep may be empty: a copy that brings
                                                                   grants, asked from another device)
                                                                    a copy of one unit (its items' keys joined by +) that
                                                                    keeps what keep names
      git-mirror-add    {…,"origin","direction","repo","host","path","interval","sync"}   a mirror of a repository of the built-in
                                                                    server (a connected host's id and a path there)
      git-mirror-sync   {…,"origin","direction","repo"}              a sync now
      git-mirror-change {…,"origin","repo","name","interval","sync"} a push mirror's interval and on-every-push setting
      git-mirror-remove {…,"origin","repo","name"}                   a push mirror removed
    origin: remote when the portal says the request came over remote access. -> nonce"""
    if action not in SESSIONS_REQUESTS:
        raise ValueError("action not allowed")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    body = {"action": action, "requested_at": int(time.time() if now is None else now), "nonce": nonce, "auth": _b64(password),
            "origin": "remote" if remote else "local"}
    pid_ok = isinstance(project, str) and PROJECT_ID.fullmatch(project)
    if action == "sessions-scan":
        if not pid_ok or tool not in ("claude", "claude-bedrock", "both"):
            raise ValueError("bad request")
        body.update({"project": project, "tool": tool})
    elif action == "sessions-fetch":
        if not pid_ok or not isinstance(scan, str) or not NONCE32.fullmatch(scan) or not isinstance(rows, list) or not 1 <= len(rows) <= 50 \
                or not all(isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 4000 for n in rows) or len(set(rows)) != len(rows):
            raise ValueError("bad request")
        body.update({"project": project, "scan": scan, "rows": ",".join(str(n) for n in rows)})
    elif action == "sessions-copy":
        if not pid_ok or not isinstance(session, str) or not UUID_RE.fullmatch(session) or not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest) \
                or thinking not in ("default", "strip", "keep") or outputs not in ("out", "in") or not isinstance(keep, list) \
                or not (0 if outputs == "in" else 1) <= len(keep) <= SESSIONS_KEEP_MAX \
                or not all(isinstance(k, str) and KEEP_RE.fullmatch(k) for k in keep) or len(set(keep)) != len(keep):
            raise ValueError("bad request")
        body.update({"project": project, "session": session, "digest": digest, "thinking": thinking, "outputs": outputs, "keep": ",".join(keep)})
    elif action == "setup-scan":
        if not (project == "-" or pid_ok) or tool not in SETUP_TOOLS + ("all",):
            raise ValueError("bad request")
        body.update({"project": project, "tool": tool})
    elif action == "setup-fetch":
        if not isinstance(scan, str) or not NONCE32.fullmatch(scan) or not isinstance(rows, list) or not 1 <= len(rows) <= 100 \
                or not all(isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 5000 for n in rows) or len(set(rows)) != len(rows):
            raise ValueError("bad request")
        body.update({"scan": scan, "rows": ",".join(str(n) for n in rows)})
    elif action == "setup-copy":
        if not isinstance(units, list) or not 1 <= len(units) <= 4 or not all(isinstance(k, str) and SETUP_KEY.fullmatch(k) for k in units) or len(set(units)) != len(units) \
                or not isinstance(digest, str) or not DIGEST_RE.fullmatch(digest) or mode not in ("replace", "append") or conflict not in ("leave", "replace") \
                or not isinstance(keep, list) or not 0 <= len(keep) <= SESSIONS_KEEP_MAX or not all(isinstance(k, str) and SETUP_KEEP.fullmatch(k) for k in keep) \
                or len(set(keep)) != len(keep):
            raise ValueError("bad request")
        # (no keep at all: a copy from another device of what lets Claude act without asking — it needs the password too)
        body.update({"units": "+".join(units), "digest": digest, "mode": mode, "conflict": conflict, "keep": ",".join(keep)})
    elif action in MIRROR_REQUESTS:
        body.update(_mirror_fields(action, mirror))
    raw = json.dumps(body, separators=(",", ":")).encode("ascii")
    if len(raw) > SESSIONS_REQ_MAX:
        raise ValueError("too large")
    _write_atomic(request_dir, "ses", f"ses-{nonce}.json", raw + b"\n")
    return nonce


def _mirror_fields(action: str, m: dict | None) -> dict:
    """The fixed fields of a mirror request (every one checked; a field not named for the action is refused; none is a URL or a token)."""
    if not isinstance(m, dict) or set(m) - set(MIRROR_FIELDS[action]):
        raise ValueError("bad request")
    def one(key: str, rx: re.Pattern, default: str | None = None) -> str:
        v = m.get(key, default)
        if not isinstance(v, str) or not rx.fullmatch(v):
            raise ValueError("bad request")
        return v
    direction = re.compile(r"push|pull")
    if action == "git-mirror-add":
        d = one("direction", direction)
        iv = m.get("interval", "")
        if iv != "" and not (isinstance(iv, str) and MIRROR_INTERVAL.fullmatch(iv)):
            raise ValueError("bad request")
        sync = one("sync", re.compile(r"yes|no"), "yes")
        if d == "pull" and sync != "yes":
            raise ValueError("bad request")   # (on every push here: a push mirror's)
        return {"direction": d, "repo": one("repo", MIRROR_NAME), "host": one("host", MIRROR_HOST), "path": one("path", MIRROR_PATH), "interval": iv, "sync": sync}
    if action == "git-mirror-sync":
        return {"direction": one("direction", direction, "push"), "repo": one("repo", MIRROR_NAME)}
    if action == "git-mirror-change":
        iv = m.get("interval", "")
        if iv != "" and not (isinstance(iv, str) and MIRROR_INTERVAL.fullmatch(iv)):
            raise ValueError("bad request")
        sync = one("sync", re.compile(r"yes|no|keep"), "keep")
        if iv == "" and sync == "keep":
            raise ValueError("bad request")   # (nothing to change)
        return {"repo": one("repo", MIRROR_NAME), "name": one("name", MIRROR_NAME), "interval": iv, "sync": sync}
    return {"repo": one("repo", MIRROR_NAME), "name": one("name", MIRROR_NAME)}


def write_action(request_dir: Path, action: str, password: str, now: float | None = None) -> str:
    """REQUEST_DIR/act-<nonce>.json: one diagnostic for the helper, with the password (the helper checks it against
    its own hash: each one costs time, disk or money). -> nonce"""
    if action not in DIAG_ACTIONS:
        raise ValueError("action not allowed")
    if len(password.encode("utf-8", "surrogatepass")) > MAX_AUTH:
        raise ValueError("password too long")
    nonce = secrets.token_hex(16)
    body = json.dumps({"action": action, "requested_at": int(time.time() if now is None else now), "nonce": nonce,
                       "auth": _b64(password)}, separators=(",", ":")).encode("ascii")
    if len(body) > 512:
        raise ValueError("too large")
    _write_atomic(request_dir, "act", f"act-{nonce}.json", body)
    return nonce
