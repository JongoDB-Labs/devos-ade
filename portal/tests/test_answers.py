"""Who answers (answers.py): your AI subscriptions' tools from catalog/ai-tools.tsv joined with ./stack's last check
(STATUS_DIR/subscriptions.json, which the sandbox fills: only its words are kept), the pickers' JSON (/api/answers, and
/.bn/answers for the Code page), the terminal's words that survive the unlock and the Code page's hand-off (the same rules
as bn-session's), and Settings' two actions for the update helper (Check again, a tool's own Sign out)."""

import json
import os
import re
import shutil
import types
from dataclasses import replace
from pathlib import Path
from urllib.parse import quote

import httpx
import pytest
from starlette.testclient import TestClient

from portal import answers
from portal import settings as st
from portal.app import create_app
from portal.security import CODE_COOKIE, COOKIE

PW = "correct horse"
PORTAL = "http://devos-ade.localhost"
TERM_HOST = "terminal.devos-ade.localhost"
TERM = f"http://{TERM_HOST}"
CODE_HOST = "code.devos-ade.localhost"
CODE = f"http://{CODE_HOST}"
# (the repository's, or the copy the image's test stage gets: portal/Dockerfile, BN_REPO_DIR)
CATALOG = Path(os.environ.get("BN_REPO_DIR") or Path(__file__).resolve().parents[2]) / "catalog" / "ai-tools.tsv"
SETUP = CATALOG.parent / "setup-links.tsv"
# The tests that read the real catalog's tools: in a checkout, or in the test image when portal/test.sh passes the
# repository in (portal/Dockerfile: BN_REPO_DIR); a plain `docker build --target test portal` has none and skips them
need_catalog = pytest.mark.skipif(not CATALOG.exists(), reason="the repository's catalog/ai-tools.tsv is not here: portal/test.sh passes it")
H = {"X-Requested-With": "devos-ade"}


def offline(request):
    raise httpx.ConnectError("offline in tests")


@pytest.fixture
def s(settings, tmp_path):
    status = tmp_path / "status"; status.mkdir()
    req = tmp_path / "requests"; req.mkdir()
    if CATALOG.exists():
        shutil.copy(CATALOG, settings.catalog_dir / "ai-tools.tsv")
    if SETUP.exists():
        shutil.copy(SETUP, settings.catalog_dir / "setup-links.tsv")
    return replace(settings, terminal=True, code=True, status_dir=status, request_dir=req)


def _client(s):
    return TestClient(create_app(s, transport=httpx.MockTransport(offline)), base_url=PORTAL, follow_redirects=False)


def session(c):
    r = c.post("/login", data={"password": PW, "next": "/"}, headers={"Origin": PORTAL})
    assert r.status_code == 303, r.text
    return r


def _status(s, body):
    (s.status_dir / "subscriptions.json").write_text(json.dumps(body) if not isinstance(body, str) else body)


@need_catalog
def test_the_catalog_lists_six_tools_each_checked(s):
    rows = answers.read_tools(s.catalog_dir)
    assert [r["id"] for r in rows] == ["claude", "codex", "gemini", "copilot", "cursor", "grok"]
    assert {r["signout"] for r in rows} == {"cli", "inside"}
    assert all(r["terms"].startswith("https://") and r["chat_why"] for r in rows)
    # a row with an unknown id, a bad terms link or a field too many is dropped
    (s.catalog_dir / "ai-tools.tsv").write_text(
        "evil\tE\tP\tp\tc\tcli\tno\twhy\thttps://x.example/\n"
        "codex\tCodex\tOpenAI\tplan\tcodex\tcli\tno\twhy\tjavascript:alert(1)\n"
        "grok\tGrok\txAI\tplan\tgrok\tcli\tno\twhy\thttps://x.ai/\textra\n"
        "cursor\tCursor\tCursor\tplan\tcursor-agent\tcli\tno\twhy\thttps://cursor.com/terms-of-service\n")
    assert [r["id"] for r in answers.read_tools(s.catalog_dir)] == ["cursor"]


@need_catalog
def test_only_the_sandboxs_words_are_kept(s):
    tok = "sk-ant-oat01-" + "x" * 40
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": [
        {"id": "claude", "installed": True, "version": "2.1.309", "signed_in": "yes", "kind": "claude-max", "how": "command"},
        {"id": "codex", "installed": True, "version": "<script>", "signed_in": "maybe", "kind": tok, "how": "rm -rf"},
        {"id": "claude", "installed": True, "version": "9", "signed_in": "no", "kind": "", "how": "command"},
        {"id": "../etc", "installed": True},
        {"id": "grok", "installed": False, "version": "1.0.67", "signed_in": "yes", "kind": "xai", "how": "file"},
        "garbage"]})
    t = {r["id"]: r for r in answers.tools(s.catalog_dir, s.status_dir)["tools"]}
    assert t["claude"]["signed_in"] == "yes" and t["claude"]["kind_words"] == "Claude Max" and t["claude"]["version"] == "2.1.309"
    # (how a tool tells is its own — Codex: its status command — whatever the sandbox wrote)
    assert t["codex"] | {} == {**t["codex"], "version": "", "signed_in": "unknown", "kind": "", "kind_words": "", "how": "command"}
    assert t["grok"]["installed"] is False and t["grok"]["signed_in"] == "no" and t["grok"]["version"] == "" and t["grok"]["how"] == "none"
    # a kind another tool would say is not this one's: dropped (Google for Copilot, ChatGPT for Grok)
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": [
        {"id": "copilot", "installed": True, "version": "1.0.103", "signed_in": "yes", "kind": "google", "how": "none"},
        {"id": "grok", "installed": True, "version": "1.0.67", "signed_in": "yes", "kind": "chatgpt", "how": "file"}]})
    st = answers.read_status(s.status_dir)["tools"]
    assert st["copilot"]["kind"] == "" and st["grok"]["kind"] == "" and st["grok"]["how"] == "file"
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": [
        {"id": "claude", "installed": True, "version": "2.1.309", "signed_in": "yes", "kind": "claude-max", "how": "command"},
        {"id": "codex", "installed": True, "version": "<script>", "signed_in": "maybe", "kind": tok, "how": "rm -rf"},
        {"id": "grok", "installed": False, "version": "1.0.67", "signed_in": "yes", "kind": "xai", "how": "file"}]})
    assert t["gemini"]["installed"] is None          # not in the file: not checked yet
    assert tok not in json.dumps(answers.tools(s.catalog_dir, s.status_dir))
    # not JSON, a link, too large: nothing
    _status(s, "{nope")
    assert answers.read_status(s.status_dir) == {"written_at": None, "sandbox": None, "tools": {}}
    _status(s, json.dumps({"terminal": "running", "tools": [], "pad": "x" * 20000}))
    assert answers.read_status(s.status_dir)["sandbox"] is None


@need_catalog
def test_api_answers_needs_a_session_and_says_where_the_terminal_is(s):
    _status(s, {"written_at": 1, "terminal": "running", "tools": [{"id": "codex", "installed": True, "version": "0.163.0", "signed_in": "no", "kind": "", "how": "command"}]})
    with _client(s) as c:
        assert c.get("/api/answers", headers=H).status_code == 401
        session(c)
        d = c.get("/api/answers", headers=H).json()
        assert d["terminal"] == {"enabled": True, "here": True, "reason": None} and d["sandbox"] == "running"
        assert [b["id"] for b in d["basics"]] == ["bedrock", "shell"]
        assert next(t for t in d["tools"] if t["id"] == "codex")["signed_in"] == "no"
        assert d["models"] == [] and d["folders"] == []
    with _client(replace(s, terminal=False, code=False)) as c:
        session(c)
        assert c.get("/api/answers", headers=H).json()["terminal"] == {"enabled": False, "here": False, "reason": "terminal-off"}


TOK = "1792760000-0123456789abcdef-" + "0" * 32   # a launch token's form (not a valid one)


@pytest.mark.parametrize("words,ok", [
    (["open", "codex", TOK], True),
    (["chat", "claude", TOK], True),
    (["open", "shell", TOK, "/workspace/app"], True),
    (["open", "codex", TOK, "/workspace/a/b/c/d"], True),
    (["open", "codex", TOK, "/home/me/src/app"], False),      # (a project folder of this computer only when it is one: below)
    (["open", "codex", TOK, "/workspace/a/b/c/d/e"], False),
    (["open", "codex", TOK, "/workspace/.git"], False),
    (["open", "codex", TOK, "/workspace/" + "x" * 300], False),
    # (251 bytes: what ttyd still hands on — "arg=" and the folder in its 256-byte buffer; 252: dropped there, refused here)
    (["open", "codex", TOK, "/workspace/" + "a" * 100 + "/" + "b" * 100 + "/" + "c" * 38], True),
    (["open", "codex", TOK, "/workspace/" + "a" * 100 + "/" + "b" * 100 + "/" + "c" * 39], False),
    (["open", "codex", TOK, "/workspace/" + "a" * 100 + "/" + "b" * 100 + "/" + "é" * 19], True),
    (["open", "codex", TOK, "/workspace/" + "a" * 100 + "/" + "b" * 100 + "/" + "é" * 20], False),
    (["open", "codex", TOK, "/workspace/a\u202egnp.exe"], False),
    (["open", "codex", TOK, "/workspace/a\u200bb"], False),
    (["open", "codex", TOK, "/workspace/a\ud800"], False),
    # the Terminal tab's views: N 2 to 4 in the tool's place, no folder
    (["view", "2", TOK], True),
    (["view", "3", TOK], True),
    (["view", "4", TOK], True),
    (["view", "1", TOK], False),
    (["view", "5", TOK], False),
    (["view", "0", TOK], False),
    (["view", "22", TOK], False),
    (["view", "codex", TOK], False),
    (["view", "2", TOK, "/workspace/app"], False),
    # an account of a tool (TOOL:NAME: lowercase letters, digits and -, 1 to 20, the first not a -); add takes a bare tool, no folder
    (["open", "claude:work", TOK], True),
    # (Chat stays at one account a tool: no word for another account of it)
    (["chat", "codex:personal-2", TOK, "/workspace/app"], False),
    (["chat", "claude:work", TOK], False),
    (["chat", "codex", TOK, "/workspace/app"], True),
    (["open", "grok:a", TOK], True),
    (["open", "cursor:" + "a" * 20, TOK], True),
    (["add", "codex", TOK], True),
    (["add", "claude", TOK], True),
    (["open", "bedrock:x", TOK], False),
    (["open", "shell:x", TOK], False),
    (["open", "claude:", TOK], False),
    (["open", "claude:Work", TOK], False),
    (["open", "claude:-w", TOK], False),
    (["open", "claude:a_b", TOK], False),
    (["open", "claude:a.b", TOK], False),
    (["open", "claude:a b", TOK], False),
    (["open", "claude:a:b", TOK], False),
    (["open", "claude:" + "a" * 21, TOK], False),
    (["open", "claude:../x", TOK], False),
    (["open", "evil:work", TOK], False),
    (["open", ":work", TOK], False),
    (["add", "claude:work", TOK], False),
    (["add", "shell", TOK], False),
    (["add", "bedrock", TOK], False),
    (["add", "evil", TOK], False),
    (["add", "codex", TOK, "/workspace/app"], False),
    (["remove", "claude:work", TOK], True),
    (["logout", "grok:a", TOK], True),
    (["rename", "codex:work", TOK], True),
    (["rename", "codex", TOK], True),
    (["remove", "codex", TOK], False),
    (["logout", "codex", TOK], False),
    (["remove", "bedrock", TOK], False),
    (["rename", "shell", TOK], False),
    (["rename", "codex:Work", TOK], False),
    (["remove", "codex:work", TOK, "/workspace/app"], False),
    (["open", "2", TOK], False),
    (["chat", "3", TOK], False),
    (["run", "codex", TOK], False),
    (["open", "evil", TOK], False),
    (["open", "codex", "0123456789abcdef"], False),
    (["open", "codex", TOK.upper()], False),
    (["open", "codex", TOK, "relative"], False),
    (["open", "codex", TOK, "/workspace/../etc"], False),
    (["open", "codex", TOK, "/workspace/./x"], False),
    (["open", "codex", TOK, "/work\nspace"], False),
])
def test_the_terminals_words_follow_bn_sessions_rules(words, ok):
    assert (answers.terminal_args(*words) is not None) is ok
    try:
        link = "/?" + "&".join(f"arg={quote(w, safe='')}" for w in words)
    except UnicodeEncodeError:   # (a lone surrogate: no address can carry it)
        return
    assert (answers.terminal_next(link) is not None) is ok


def test_a_view_is_words_like_the_others_with_a_token_made_on_the_click():
    assert answers.terminal_link(answers.terminal_args("view", "3", TOK)) == f"/?arg=view&arg=3&arg={TOK}"
    got = answers.parse_terminal_uri(f"/?arg=view&arg=3&arg={TOK}")
    assert got == ("/", ["view", "3", TOK])
    assert answers.parse_terminal_uri(f"/ws?arg=view&arg=5&arg={TOK}") == ("/ws", None)
    # (the token is for exactly those words: a view 2's is no view 3's, nor a shell's)
    L = answers.Launches("s" * 64, "fp", clock=lambda: 1_792_760_000.0)
    t = L.issue("me@example.com", ["view", "2"])
    assert L.valid(t, "me@example.com", ["view", "2"])
    assert not L.valid(t, "me@example.com", ["view", "3"]) and not L.valid(t, "me@example.com", ["open", "shell"])


def test_a_project_folder_of_this_computer_is_one_the_pickers_may_name():
    # (a project folder too: at most 251 bytes)
    long251, long252 = "/home/me/" + "p" * 242, "/home/me/" + "p" * 243
    assert answers.terminal_args("open", "codex", TOK, long251, (long251,)) is not None
    assert answers.terminal_args("open", "codex", TOK, long252, (long252,)) is None
    roots = ("/home/me/src/app",)
    assert answers.terminal_args("open", "codex", TOK, "/home/me/src/app", roots) is not None
    assert answers.terminal_args("open", "codex", TOK, "/home/me/src/app/inner", roots) is None
    assert answers.terminal_next(f"/?arg=open&arg=codex&arg={TOK}&arg=%2Fhome%2Fme%2Fsrc%2Fapp", roots) is not None
    assert answers.terminal_next(f"/?arg=open&arg=codex&arg={TOK}&arg=%2Fhome%2Fme%2Fsrc%2Fapp") is None


def test_the_words_are_read_only_as_written_one_way():
    good = f"/?arg=open&arg=codex&arg={TOK}&arg=%2Fworkspace%2Fapp"
    assert answers.terminal_next(good) == good
    for other in (f"/?arg=open&arg=codex&arg={TOK}&arg=%2fworkspace%2fapp", f"/?arg=open&arg=codex&arg={TOK}&arg=/workspace/app",
                  f"/?arg=open;arg=codex;arg={TOK}", f"/?arg=open&arg=codex&arg={TOK}&arg=%2Fworkspace%2Fa%20b",
                  f"/?arg=%6Fpen&arg=codex&arg={TOK}"):
        assert answers.parse_terminal_uri(other) == ("/", None), other


def test_terminal_next_keeps_nothing_else():
    assert answers.terminal_next(f"/?arg=open&arg=codex&arg={TOK}") == f"/?arg=open&arg=codex&arg={TOK}"
    for bad in (f"/x?arg=open&arg=codex&arg={TOK}", f"/?arg=open&arg=codex&arg={TOK}&next=//evil",
                "/?arg=open&arg=codex", f"/?arg=open&arg=codex&arg={TOK}&arg=/w&arg=x", "https://evil/?arg=open",
                "/?session=1", None, "/?" + "a" * 5000):
        assert answers.terminal_next(bad) is None, bad


def test_launch_tokens_are_bound_fresh_and_remembered_once_used():
    clock = {"t": 1_792_760_000.0}
    L = answers.Launches("s" * 64, "fp", clock=lambda: clock["t"])
    w = ["open", "codex"]
    t = L.issue("me@example.com", w)
    assert answers.TOKEN.fullmatch(t)
    assert L.valid(t, "me@example.com", w)
    assert not L.valid(t, "other@example.com", w)                    # another login
    assert not L.valid(t, "me@example.com", ["open", "grok"])         # other words
    assert not L.valid(t, "me@example.com", ["chat", "codex"])
    assert not L.valid(t, "me@example.com", ["open", "codex", "/workspace/x"])
    assert not answers.Launches("s" * 64, "new-password", clock=lambda: clock["t"]).valid(t, "me@example.com", w)
    assert not L.valid(t, "me@example.com", w, not_before=clock["t"] + 1)   # signed out everywhere since
    forged = t[:-1] + ("1" if t[-1] != "1" else "2")
    assert not L.valid(forged, "me@example.com", w)
    # fresh for 10 minutes to start something; a token that started its terminal keeps reconnecting it
    t2 = L.issue("me@example.com", w)
    clock["t"] += answers.FRESH_S + 1
    assert not L.valid(t2, "me@example.com", w, use=True)
    clock["t"] -= answers.FRESH_S + 1
    assert L.valid(t, "me@example.com", w, use=True)
    clock["t"] += 3 * 3600
    assert L.valid(t, "me@example.com", w) and not L.valid(t2, "me@example.com", w)
    clock["t"] += answers.LAUNCH_MAX_S
    assert not L.valid(t, "me@example.com", w)


def _login_unlock(c):
    r = c.post("/login", data={"password": PW, "next": "/"}, headers={"Origin": PORTAL})
    tok = r.cookies.get(COOKIE)
    c.cookies.clear()
    r = c.post("/auth/terminal-unlock", data={"password": PW}, headers={"Host": TERM_HOST, "Origin": TERM, "Cookie": f"{COOKIE}={tok}"})
    ut = r.cookies.get("bn_terminal")
    c.cookies.clear()
    return tok, ut


def _verify(c, tok, ut, uri, ws=False, accept="text/html", method="GET"):
    h = {"X-Forwarded-Method": method, "X-Forwarded-Host": TERM_HOST, "X-Forwarded-Uri": uri, "Cookie": f"{COOKIE}={tok}; bn_terminal={ut}"}
    if ws:
        h.update({"Upgrade": "websocket", "Connection": "Upgrade", "Origin": TERM})
    else:
        h["Accept"] = accept
    return c.get("/auth/verify?app=terminal", headers=h)


@need_catalog
def test_nothing_starts_from_an_address_alone(s):
    with _client(s) as c:
        tok, ut = _login_unlock(c)
        assert _verify(c, tok, ut, "/").status_code == 200
        # a link with words and no token, a forged one: the question, on the terminal host's own page — nothing runs
        for t in (TOK, "1792760000-0123456789abcdef-" + "f" * 32):
            r = _verify(c, tok, ut, f"/?arg=open&arg=codex&arg={t}")
            assert r.status_code == 403 and "Open Codex here?" in r.text and 'action="/.bn/launch"' in r.text, r.text[:300]
            assert 'name="tool" value="codex"' in r.text and t not in r.text
            assert "frame-ancestors" in r.headers["content-security-policy"] and "form-action 'self'" in r.headers["content-security-policy"]
            # its WebSocket — what would start the tool — refused
            assert _verify(c, tok, ut, f"/ws?arg=open&arg=codex&arg={t}", ws=True).status_code == 403
        # other words, other paths: the terminal as it is / refused; words hidden in a spelling ttyd decodes, too
        r = _verify(c, tok, ut, "/?arg=open&arg=evil&arg=x")
        assert r.status_code == 303 and r.headers["location"] == "/"
        assert _verify(c, tok, ut, f"/token?arg=open&arg=codex&arg={TOK}", accept="*/*").status_code == 403
        for q in (f"/ws?x=1&arg=open&arg=codex&arg={TOK}", "/ws?arg%3Dopen&arg%3Dshell&arg%3D" + TOK, "/ws?%61rg=open&arg=shell&arg=" + TOK,
                  f"/ws?x=1;arg=open;arg=shell;arg={TOK}", f"/ws?arg=open;arg=shell;arg={TOK}"):
            assert _verify(c, tok, ut, q, ws=True).status_code == 403, q
        # a query without words: ttyd ignores it, nothing to check
        assert _verify(c, tok, ut, "/ws?x=1", ws=True).status_code == 200
        assert answers.carries_words("x=1&ar%67=1") and answers.carries_words("x;arg=1") and answers.carries_words("arg+=1") is False
        # the question's Open: same origin only, then a token for exactly those words
        form = {"mode": "open", "tool": "codex", "folder": ""}
        hdr = {"Host": TERM_HOST, "Cookie": f"{COOKIE}={tok}; bn_terminal={ut}"}
        assert c.post("/auth/terminal-launch", data=form, headers={**hdr, "Origin": "http://evil.example"}).status_code == 403
        assert c.post("/auth/terminal-launch", data=form, headers={**hdr, "Origin": PORTAL}).status_code == 403
        assert c.post("/auth/terminal-launch", data=form, headers={**hdr, "Origin": TERM, "Sec-Fetch-Site": "same-site"}).status_code == 403
        assert c.post("/auth/terminal-launch", data={**form, "tool": "evil"}, headers={**hdr, "Origin": TERM}).status_code == 400
        r = c.post("/auth/terminal-launch", data=form, headers={**hdr, "Origin": TERM, "Sec-Fetch-Site": "same-origin"})
        assert r.status_code == 303
        link = r.headers["location"]
        assert link.startswith("/?arg=open&arg=codex&arg=")
        assert _verify(c, tok, ut, link).status_code == 200
        assert _verify(c, tok, ut, "/ws" + link[1:], ws=True).status_code == 200
        # without the unlock: the unlock first (no token made)
        r = c.post("/auth/terminal-launch", data=form, headers={"Host": TERM_HOST, "Cookie": f"{COOKIE}={tok}", "Origin": TERM})
        assert r.status_code == 303 and r.headers["location"] == "/"


def test_the_portals_own_page_gets_a_token_on_a_click(s):
    with _client(s) as c:
        tok, ut = _login_unlock(c)
        post = lambda body, h=None: c.post("/api/terminal/launch", json=body, headers={**H, "Origin": PORTAL, "Cookie": f"{COOKIE}={tok}", **(h or {})})
        assert c.post("/api/terminal/launch", json={"mode": "open", "tool": "codex"}, headers={"Origin": PORTAL, "Cookie": f"{COOKIE}={tok}"}).status_code == 400
        assert post({"mode": "open", "tool": "codex"}, {"Origin": "http://evil.example"}).status_code == 403
        assert post({"mode": "open", "tool": "rm"}).status_code == 400
        assert post({"mode": "chat", "tool": "grok", "folder": "/workspace/../x"}).status_code == 400
        assert post({"mode": "chat", "tool": "grok", "folder": "/workspace/a\u202eb"}).status_code == 400
        r = c.post("/api/terminal/launch", content=b'{"mode": "chat", "tool": "grok", "folder": "/workspace/\\ud800"}',
                   headers={**H, "Origin": PORTAL, "Cookie": f"{COOKIE}={tok}", "Content-Type": "application/json"})
        assert r.status_code == 400   # (a lone surrogate: refused, never a server error)
        r = post({"mode": "chat", "tool": "grok", "folder": "/workspace/app"})
        assert r.status_code == 200
        url = r.json()["url"]
        assert url.startswith(f"{TERM}/?arg=chat&arg=grok&arg=") and url.endswith("&arg=%2Fworkspace%2Fapp")
        assert _verify(c, tok, ut, url[len(TERM):]).status_code == 200
        # a view of the Terminal tab (2 to 4): a token of its own, the page asks for a new one on a reload
        r = post({"mode": "view", "tool": "3"})
        assert r.status_code == 200 and r.json()["url"].startswith(f"{TERM}/?arg=view&arg=3&arg=")
        v = r.json()["url"]
        assert _verify(c, tok, ut, v[len(TERM):]).status_code == 200
        assert _verify(c, tok, ut, "/ws" + v[len(TERM) + 1:], ws=True).status_code == 200
        assert _verify(c, tok, ut, v[len(TERM):].replace("arg=3", "arg=2")).status_code == 403
        assert _verify(c, tok, ut, v[len(TERM):].replace("arg=3", "arg=5")).status_code == 303   # (words that are none: the plain terminal)
        assert post({"mode": "view", "tool": "5"}).status_code == 400
        assert post({"mode": "view", "tool": "1"}).status_code == 400
        assert post({"mode": "view", "tool": "2", "folder": "/workspace/app"}).status_code == 400
        # the token is for exactly those words: another tool or folder with it starts nothing
        t = url.split("&arg=")[2]
        assert _verify(c, tok, ut, f"/?arg=chat&arg=codex&arg={t}&arg=%2Fworkspace%2Fapp").status_code == 403
        assert _verify(c, tok, ut, f"/?arg=chat&arg=grok&arg={t}").status_code == 403
    with _client(replace(s, terminal=False, code=False)) as c:
        r = c.post("/login", data={"password": PW, "next": "/"}, headers={"Origin": PORTAL})
        t2 = r.cookies.get(COOKIE)
        c.cookies.clear()
        assert c.post("/api/terminal/launch", json={"mode": "open", "tool": "codex"}, headers={**H, "Origin": PORTAL, "Cookie": f"{COOKIE}={t2}"}).status_code == 404


def test_the_unlock_keeps_the_pickers_words_and_nothing_else(s):
    with _client(s) as c:
        r = c.post("/login", data={"password": PW, "next": "/"}, headers={"Origin": PORTAL})
        tok = r.cookies.get(COOKIE)
        c.cookies.clear()
        # bn_su: the loop-guard fallback shows the password form (local SSO redirects to it otherwise — JON-1140)
        nav = {"Accept": "text/html", "X-Forwarded-Method": "GET", "X-Forwarded-Host": TERM_HOST, "Cookie": f"{COOKIE}={tok}; bn_su=1"}
        r = c.get("/auth/verify?app=terminal", headers={**nav, "X-Forwarded-Uri": f"/?arg=open&arg=codex&arg={TOK}"})
        assert r.status_code == 401 and f'name="next" value="/?arg=open&amp;arg=codex&amp;arg={TOK}"' in r.text
        r = c.get("/auth/verify?app=terminal", headers={**nav, "X-Forwarded-Uri": f"/?arg=open&arg=evil&arg={TOK}"})
        assert r.status_code == 401 and 'name="next"' not in r.text
        r = c.post("/auth/terminal-unlock", data={"password": PW, "next": f"/?arg=chat&arg=grok&arg={TOK}"},
                   headers={"Host": TERM_HOST, "Origin": TERM, "Cookie": f"{COOKIE}={tok}"})
        assert r.status_code == 303 and r.headers["location"] == f"/?arg=chat&arg=grok&arg={TOK}"
        r = c.post("/auth/terminal-unlock", data={"password": PW, "next": "//evil.example/?arg=chat"},
                   headers={"Host": TERM_HOST, "Origin": TERM, "Cookie": f"{COOKIE}={tok}"})
        assert r.status_code == 303 and r.headers["location"] == "/"


@need_catalog
def test_the_code_pages_open_menu_goes_through_the_hand_off(s):
    with _client(s) as c:
        r = c.post("/login", data={"password": PW, "next": "/"}, headers={"Origin": PORTAL})
        tok = r.cookies.get(COOKIE)
        c.cookies.clear()
        r = c.post("/auth/code-unlock", data={"password": PW}, headers={"Host": CODE_HOST, "Origin": CODE, "Cookie": f"{COOKIE}={tok}"})
        ut = r.cookies.get(CODE_COOKIE)
        c.cookies.clear()
        hdr = {"Host": CODE_HOST, "Cookie": f"{COOKIE}={tok}; {CODE_COOKIE}={ut}", "Sec-Fetch-Site": "same-origin"}

        def hand_off(params):
            r = c.get("/auth/code-terminal", params=params, headers=hdr)
            assert r.status_code == 303
            loc = r.headers["location"]
            assert loc.startswith(f"{TERM}/.bn/unlock-callback?t=") and "&next=%2F%3Farg%3Dopen%26arg%3Dcodex%26arg%3D" in loc
            r = c.get(f"/auth/terminal-unlock-callback?{loc.split('?', 1)[1]}", headers={"Host": TERM_HOST, "Cookie": f"{COOKIE}={tok}"})
            assert r.status_code == 303 and r.headers["location"].startswith("/?arg=open&arg=codex&arg=") \
                and r.headers["location"].endswith("&arg=%2Fworkspace%2Fapp")
            return r.cookies.get("bn_terminal"), r.headers["location"]

        # an address alone (a link in an answer, a preview — a same-origin GET too): no token is made, the terminal
        # asks "Open … here?" (its page), and nothing starts
        term_ut, link = hand_off({"open": "codex", "dir": "/workspace/app", "t": "1"})
        assert f"&arg={answers.ASK_TOKEN}&" in link
        page = _verify(c, tok, term_ut, link)
        assert page.status_code == 403 and "Open" in page.text
        assert _verify(c, tok, term_ut, link.replace("/?", "/ws?"), ws=True).status_code == 403
        # the panel's own request makes one (its Origin and X-Requested-With), and the hand-off carries it
        mint = lambda body, **h: c.post("/auth/code-terminal-launch", json=body,
                                        headers={"Host": CODE_HOST, "Cookie": hdr["Cookie"], "Origin": CODE, "X-Requested-With": "bn-code", **h})
        r = mint({"tool": "codex", "dir": "/workspace/app"})
        assert r.status_code == 200
        url = r.json()["url"]
        assert url.startswith("/.bn/terminal?open=codex&dir=%2Fworkspace%2Fapp&launch=")
        from urllib.parse import parse_qsl
        term_ut, link = hand_off(dict(parse_qsl(url.split("?", 1)[1])) | {"t": "2"})
        assert answers.ASK_TOKEN not in link
        assert _verify(c, tok, term_ut, link).status_code == 200   # its token: valid for those words
        # another tool's or folder's token, a forged one: the question again
        other = dict(parse_qsl(mint({"tool": "grok"}).json()["url"].split("?", 1)[1]))
        _, link = hand_off({"open": "codex", "dir": "/workspace/app", "launch": other["launch"]})
        assert f"&arg={answers.ASK_TOKEN}&" in link
        # not the panel's own request: refused
        assert mint({"tool": "codex"}, **{"X-Requested-With": "devos-ade"}).status_code == 403
        assert mint({"tool": "codex"}, Origin=PORTAL).status_code == 403
        assert mint({"tool": "codex"}, **{"Sec-Fetch-Site": "cross-site"}).status_code == 403
        assert c.post("/auth/code-terminal-launch", json={"tool": "codex"}, headers={"Host": CODE_HOST, "Origin": CODE, "X-Requested-With": "bn-code"}).status_code == 401
        assert mint({"tool": "evil"}).status_code == 400
        assert mint({"tool": "codex", "dir": "/etc"}).status_code == 400
        # an account of a tool, and "Add an account…" (mode add: a bare tool, no folder), through the same hand-off
        url = mint({"tool": "codex:work"}).json()["url"]
        assert url.startswith("/.bn/terminal?open=codex%3Awork&launch=")
        url = mint({"tool": "codex", "mode": "add"}).json()["url"]
        assert url.startswith("/.bn/terminal?add=codex&launch=")
        r = c.get("/auth/code-terminal", params=dict(parse_qsl(url.split("?", 1)[1])) | {"t": "4"}, headers=hdr)
        assert r.status_code == 303 and f"&arg={answers.ASK_TOKEN}&" not in r.headers["location"]
        r = c.get("/auth/code-terminal", params={"add": "codex", "t": "5"}, headers=hdr)   # (no token: the question)
        assert r.status_code == 303
        for body in ({"tool": "codex:work", "mode": "add"}, {"tool": "shell", "mode": "add"}, {"tool": "codex", "mode": "run"},
                     {"tool": "bedrock:x"}, {"tool": "codex", "mode": "add", "dir": "/workspace"}):
            assert mint(body).status_code == 400, body
        assert c.get("/auth/code-terminal", params={"add": "claude:x"}, headers=hdr).status_code == 400
        r = c.post("/auth/code-terminal-launch", content=b'{"tool": "codex", "dir": "/workspace/\\ud800"}',
                   headers={"Host": CODE_HOST, "Cookie": hdr["Cookie"], "Origin": CODE, "X-Requested-With": "bn-code", "Content-Type": "application/json"})
        assert r.status_code == 400
        # only from the Code page itself
        assert c.get("/auth/code-terminal", params={"open": "codex"}, headers={**hdr, "Sec-Fetch-Site": "same-site"}).status_code == 403
        assert c.get("/auth/code-terminal", params={"open": "evil"}, headers=hdr).status_code == 400
        assert c.get("/auth/code-terminal", params={"open": "codex", "dir": "/w/../etc"}, headers=hdr).status_code == 400
        # the Code page's own answers: after its own check only
        assert c.get("/auth/code-answers", headers={"Host": CODE_HOST}).status_code == 401
        d = c.get("/auth/code-answers", headers={"Host": CODE_HOST, "Cookie": f"{COOKIE}={tok}; {CODE_COOKIE}={ut}"}).json()
        assert [t["id"] for t in d["tools"]][:2] == ["claude", "codex"]


def _cap(s, subs=("subscriptions-check", "subscriptions-signout")):
    import time
    (s.status_dir / "helper-settings.json").write_text(json.dumps({"settings": 1, "diagnostics": [], "projects": [], "sessions": [],
                                                                  "subscriptions": list(subs), "written_at": int(time.time())}))
    (s.status_dir / "helper.json").write_text(json.dumps({"heartbeat": int(time.time()), "pid": 1}))


@need_catalog
def test_settings_sends_check_and_sign_out_by_tool_only(s):
    _cap(s)
    with _client(s) as c:
        session(c)
        post = lambda body: c.post("/api/settings/subscriptions", json={"password": PW, **body}, headers={**H, "Origin": PORTAL})
        d = c.get("/api/settings", headers=H).json()
        assert [t["id"] for t in d["subscriptions"]["tools"]][0] == "claude"
        assert post({"action": "subscriptions-signout", "tool": "copilot"}).status_code == 400
        assert post({"action": "subscriptions-signout", "tool": "../x"}).status_code == 400
        assert post({"action": "subscriptions-wipe"}).status_code == 400
        r = post({"action": "subscriptions-signout", "tool": "codex"})
        assert r.status_code == 202, r.text
        files = list(s.request_dir.glob("act-*.json"))
        assert len(files) == 1
        body = json.loads(files[0].read_text())
        assert set(body) == {"action", "requested_at", "nonce", "auth", "tool"} and body["tool"] == "codex"


def test_write_subs_action_is_exact(tmp_path):
    n = st.write_subs_action(tmp_path, "pw", "subscriptions-check", now=1792760000)
    raw = (tmp_path / f"act-{n}.json").read_text()
    assert raw == '{"action":"subscriptions-check","requested_at":1792760000,"nonce":"%s","auth":"cHc="}' % n
    n = st.write_subs_action(tmp_path, "pw", "subscriptions-signout", "grok", now=1)
    assert json.loads((tmp_path / f"act-{n}.json").read_text())["tool"] == "grok"
    # (Chat's own sign-ins: the same words, for Chat's sandbox — of the Chat models with a sign-out command)
    n = st.write_subs_action(tmp_path, "pw", "subscriptions-check-chat", now=1)
    assert json.loads((tmp_path / f"act-{n}.json").read_text())["action"] == "subscriptions-check-chat"
    n = st.write_subs_action(tmp_path, "pw", "subscriptions-signout-chat", "codex", now=1)
    assert json.loads((tmp_path / f"act-{n}.json").read_text())["tool"] == "codex"
    for bad in (("subscriptions-check", "codex"), ("subscriptions-signout", None), ("subscriptions-signout", "gemini"), ("x", None),
                ("subscriptions-check-chat", "codex"), ("subscriptions-signout-chat", None), ("subscriptions-signout-chat", "cursor"),
                ("subscriptions-signout-chat", "copilot")):
        with pytest.raises(ValueError):
            st.write_subs_action(tmp_path, "pw", *bad)


@need_catalog
def test_your_subscriptions_as_chat_models_while_they_can_answer(s):
    # (the terminal's sign-ins: every one in; Chat's own, apart — what a Chat model goes by)
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": [
        {"id": "claude", "installed": True, "version": "2.1.309", "signed_in": "yes", "kind": "claude-max", "how": "command"},
        {"id": "codex", "installed": True, "version": "0.163.0", "signed_in": "yes", "kind": "chatgpt", "how": "command"},
        {"id": "copilot", "installed": True, "version": "1.0.103", "signed_in": "unknown", "kind": "", "how": "none"},
        {"id": "cursor", "installed": True, "version": "1", "signed_in": "yes", "kind": "cursor", "how": "command"},
        {"id": "grok", "installed": False, "version": "", "signed_in": "no", "kind": "", "how": "none"},
        {"id": "gemini", "installed": True, "version": "0.65.0", "signed_in": "yes", "kind": "google", "how": "file"}]})
    (s.status_dir / "subscriptions-chat.json").write_text(json.dumps({"version": 1, "written_at": 1792760001, "terminal": "running", "tools": [
        {"id": "claude", "installed": True, "version": "2.1.309", "signed_in": "no", "kind": "", "how": "command"},
        {"id": "codex", "installed": True, "version": "0.163.0", "signed_in": "yes", "kind": "chatgpt", "how": "command"},
        {"id": "gemini", "installed": True, "version": "0.65.0", "signed_in": "yes", "kind": "google", "how": "file"},
        {"id": "copilot", "installed": True, "version": "1.0.103", "signed_in": "unknown", "kind": "", "how": "none"},
        {"id": "grok", "installed": False, "version": "", "signed_in": "no", "kind": "", "how": "none"}]}))
    t = answers.tools(s.catalog_dir, s.status_dir)
    rows = t["tools"]
    assert t["chat_checked_at"] == 1792760001 and t["chat_sandbox"] == "running"
    by = {r["id"]: r for r in rows}
    assert by["codex"]["chat"]["signed_in"] == "yes" and by["claude"]["chat"]["signed_in"] == "no" and "chat" not in by["cursor"]
    pm = {m["tool"]: m for m in answers.plan_models(s, False, rows)}
    # (Cursor: no switch that turns its tools off; Gemini CLI is one, with its tools off)
    assert list(pm) == ["claude", "codex", "gemini", "copilot", "grok"]
    assert pm["gemini"]["ok"] and pm["gemini"]["id"] == "plan-gemini"
    assert pm["codex"]["ok"] and pm["codex"]["id"] == "plan-codex" and pm["copilot"]["ok"]
    assert not pm["claude"]["ok"] and "Use my Claude plan" in pm["claude"]["why"]
    assert not pm["grok"]["ok"] and pm["grok"]["why"] == "not in the sandbox"
    # signed in in the terminal, not for Chat: Chat's own sign-in is what is missing — said so, and where
    on = answers.plan_models(replace(s, claude_plan=True), False, rows)
    assert not on[0]["ok"] and on[0]["signin"] is True and on[0]["why"].startswith("Sign in for Chat")
    assert not any(m["ok"] for m in answers.plan_models(replace(s, code=False), False, rows))
    # the sandbox with no internet: none, saying why; on the internet directly (host), Chat's own proxy: as with internet
    off = answers.plan_models(replace(s, terminal_egress="off"), False, rows)
    assert not any(m["ok"] for m in off) and all("has no internet" in m["why"] for m in off)
    host = answers.plan_models(replace(s, terminal_egress="host"), False, rows)
    assert [(m["ok"], m["why"]) for m in host] == [(m["ok"], m["why"]) for m in answers.plan_models(s, False, rows)]
    assert any(m["ok"] for m in host)
    # Chat's own check not made yet: not known — a Chat model not offered as signed out, nor as signed in for Claude
    (s.status_dir / "subscriptions-chat.json").unlink()
    rows = answers.tools(s.catalog_dir, s.status_dir)["tools"]
    pm = {m["tool"]: m for m in answers.plan_models(replace(s, claude_plan=True), False, rows)}
    assert pm["codex"]["ok"] and not pm["claude"]["ok"] and pm["claude"]["signin"]


# --- what greyed items say and where they go (catalog/setup-links.tsv) ---

def _keys_and_layout():
    cat = CATALOG.parent
    keys = {l.split("\t")[0] for l in (cat / "settings.tsv").read_text(encoding="utf-8").splitlines() if l and not l.startswith("#")}
    layout = {}
    for l in (cat / "settings-layout.tsv").read_text(encoding="utf-8").splitlines():
        if l and not l.startswith("#") and not l.startswith("@"):
            f = l.split("\t")
            layout[f[0]] = f
    return keys, layout


@pytest.mark.skipif(not SETUP.exists(), reason="the repository's catalog is not here")
def test_every_greyed_reason_has_a_live_target():
    links = answers.setup_links(SETUP.parent)
    keys, layout = _keys_and_layout()
    policy = {l.split("\t")[0]: l.split("\t")[3] for l in (CATALOG.parent / "settings.tsv").read_text(encoding="utf-8").splitlines()
              if l and not l.startswith("#") and len(l.split("\t")) > 3}
    assert links, "the table is there and read"
    for reason, l in links.items():
        kind, _, what = l["target"].partition(":")
        if kind == "setting":
            # (a key of settings.tsv the Settings page shows: its own row, or inside a row that is shown — goTo finds it;
            # or one of the page's own rows, +project-folders …)
            assert what in keys or what.startswith("+"), (reason, what)
            row = layout.get(what)
            assert row is not None, (reason, what)
            if row[2] == "with":
                assert row[3] in layout and layout[row[3]][2] != "with", (reason, row)
        else:
            assert kind == "signin" and what in ("terminal", "chat"), (reason, l)
        # (what it says names where it goes: a setting by its place in Settings, a sign-in by where it starts; a button's
        # name the same)
        assert "Settings ›" in l["says"] or "terminal" in l["says"], (reason, l["says"])
        assert l["where"].startswith("Settings ›") or "terminal" in l["where"], (reason, l["where"])
        if l["where"].startswith("Settings ›"):
            assert l["where"].split(" › ")[1] in l["says"], (reason, l["where"])
        # (a read-only row shows how, never "turns it on"; whatever only the computer running DevOS ADE may do — a
        # read-only row's step, a local setting, one turned on only there, Chat's sign-in command — says so, the same
        # words each time)
        pol = policy.get(what) if kind == "setting" else None
        if pol == "ro":
            assert "shows how" in l["says"] and "turns it on" not in l["says"], (reason, l["says"])
        if pol in ("ro", "local", "widen-local") or l["target"] == "signin:chat":
            assert ", from the computer running DevOS ADE." in l["says"], (reason, l["says"])
        assert "on the computer running" not in l["says"], (reason, l["says"])
    # every reason the portal gives is in the table: plan_models' and the terminal's (answers.js's: tests/js)
    s = types.SimpleNamespace
    rows = [{"id": "claude", "name": "Claude", "plan": "p", "chat_model": "yes", "installed": True, "chat": {"installed": True, "signed_in": "no"}},
            {"id": "codex", "name": "Codex", "plan": "p", "chat_model": "yes", "installed": False, "chat": {"installed": True, "signed_in": "no"}},
            {"id": "grok", "name": "Grok", "plan": "p", "chat_model": "yes", "installed": True, "chat": {"installed": True, "signed_in": "no"}}]
    seen = set()
    for code, terminal, egress, plan in [(False, True, "internet", False), (True, True, "off", False), (True, True, "internet", False),
                                         (True, True, "internet", True)]:
        st = s(code=code, terminal=terminal, terminal_egress=egress, claude_plan=plan, code_on=lambda r, c=code: c)
        for m in answers.plan_models(st, False, rows, links):
            if m["reason"]:
                seen.add(m["reason"])
                assert m["why"] == links[m["reason"]]["says"]
    st = s(terminal=True, code=True, terminal_egress="internet", claude_plan=False, code_on=lambda r: not r)
    seen |= {m["reason"] for m in answers.plan_models(st, True, rows, links) if m["reason"]}
    for st, rem in [(s(terminal=False, terminal_on=lambda r: False), False), (s(terminal=True, terminal_on=lambda r: not r), True)]:
        seen.add(answers.terminal_reason(st, rem))
    assert seen == {"code-off", "terminal-remote-off", "chat-egress-off", "tool-left-out", "claude-plan-off", "chat-signin", "terminal-off"}, seen
    assert seen <= set(links)


def test_setup_links_reads_only_plain_rows(tmp_path):
    zw = chr(0x200b)
    (tmp_path / "setup-links.tsv").write_text(
        "# a comment\nok-one\tsetting:CODE_ENABLED\tSettings › Code page\tSays.\nBad\tsetting:X_Y\tw\tx\nno-target\tsetting:lower\tw\tx\n"
        "bad-kind\tsignin:portal\tw\tx\nthree\tsetting:A_B\tx\nfive\tsetting:A_B\tw\tx\textra\nok-one\tsignin:chat\tw\tagain\n"
        f"empty\tsignin:chat\tw\t{zw}\nnowhere\tsignin:chat\t{zw}\tx\nchat\tsignin:chat\tSettings › Chat\tSign in \u0007for Chat.\n"
        "own\tsetting:+project-folders\tSettings › Project folders\tRead-only.\n", encoding="utf-8")
    assert answers.setup_links(tmp_path) == {"ok-one": {"target": "setting:CODE_ENABLED", "where": "Settings › Code page", "says": "Says."},
                                             "chat": {"target": "signin:chat", "where": "Settings › Chat", "says": "Sign in for Chat."},
                                             "own": {"target": "setting:+project-folders", "where": "Settings › Project folders", "says": "Read-only."}}
    assert answers.setup_links(tmp_path / "none") == {}


@pytest.mark.skipif(not SETUP.exists(), reason="the repository's catalog is not here")
def test_the_portals_own_setup_links_go_where_the_table_says():
    # every link of the portal's pages marked with a reason (data-setup) goes where catalog/setup-links.tsv sends it
    links = answers.setup_links(SETUP.parent)
    static = Path(__file__).resolve().parents[1] / "portal" / "static"
    found = []
    for f in ("app.js", "code.js", "settings.js", "terminal.js"):
        found += re.findall(r'href: "#settings/([A-Za-z_+-]+)",\s*"data-act": "[a-z-]+",\s*"data-setup": "([a-z-]+)"|href: "#settings/([A-Za-z_+-]+)", "data-setup": "([a-z-]+)"',
                            (static / f).read_text(encoding="utf-8"))
    pairs = [(a or c, b or d) for a, b, c, d in found]
    assert len(pairs) >= 7, pairs
    for place, reason in pairs:
        assert links[reason]["target"] == f"setting:{place}", (reason, place)


@need_catalog
def test_chat_models_follow_the_sandboxs_way_out_as_env_has_it_now(s):
    # (a change from Settings writes ./stack's snapshot at once; the portal is not restarted: /api/answers reads it)
    _status(s, {"written_at": 1, "terminal": "running", "tools": [{"id": "codex", "installed": True, "version": "1", "signed_in": "yes", "kind": "chatgpt", "how": "command"}]})
    (s.status_dir / "subscriptions-chat.json").write_text(json.dumps({"version": 1, "written_at": 1, "terminal": "running", "tools": [
        {"id": "codex", "installed": True, "version": "1", "signed_in": "yes", "kind": "chatgpt", "how": "command"}]}))
    snap = lambda v: (s.status_dir / "settings.json").write_text(json.dumps({"version": 1, "keys": [
        {"key": "TERMINAL_EGRESS", "group": "advanced", "secret": "-", "policy": "widen-local", "validator": "egress", "apply": "terminal-egress",
         "label": "Sandbox internet access", "note": "n", "cli": "", "present": True, "set": True, "value": v}]}))
    codex = lambda: next(m for m in answers.build(s, False)["plan_models"] if m["tool"] == "codex")
    assert s.terminal_egress == "internet" and codex()["ok"], "as the portal started"
    snap("off")
    assert codex()["reason"] == "chat-egress-off", "turned off from Settings: said at once"
    snap("host")
    assert codex()["ok"], "host: Chat's own proxy"


@need_catalog
def test_accounts_are_read_per_tool_the_first_first_and_only_as_words(s):
    rows = [
        {"id": "claude", "account": "", "first_name": "max", "installed": True, "version": "2.1.309", "signed_in": "yes", "kind": "claude-max", "how": "command"},
        {"id": "claude", "account": "work", "first_name": "", "installed": True, "version": "2.1.309", "signed_in": "yes", "kind": "claude-team", "how": "command"},
        {"id": "claude", "account": "work", "first_name": "", "installed": True, "version": "2.1.309", "signed_in": "no", "kind": "", "how": "command"},
        {"id": "claude", "account": "Bad Name", "installed": True, "signed_in": "yes", "kind": "claude-pro", "how": "command"},
        {"id": "claude", "account": "../x", "installed": True},
        {"id": "claude", "account": 7, "installed": True},
        {"id": "claude", "account": "max", "installed": True, "signed_in": "yes", "kind": "claude-pro"},   # (the first's name)
        {"id": "claude", "account": "home", "installed": True, "version": "2.1.309", "signed_in": "no", "kind": "<b>", "how": "rm"},
        {"id": "codex", "installed": True, "version": "0.164.0", "signed_in": "yes", "kind": "chatgpt", "how": "command", "first_name": "<script>"},
        {"id": "codex", "account": "x", "installed": True, "version": "0.164.0", "signed_in": "yes", "kind": "claude-max", "how": "command"},
        {"id": "evil", "account": "x", "installed": True},
        # (an account of a tool that is not here: not listed)
        {"id": "grok", "account": "", "installed": False}, {"id": "grok", "account": "y", "installed": True, "signed_in": "yes", "kind": "xai"},
    ]
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": rows})
    t = answers.read_status(s.status_dir)["tools"]
    # (the first account first, with its own name; its fields are the tool's own, as before)
    assert t["claude"]["accounts"] == [{"name": "max", "signed_in": "yes", "kind": "claude-max"},
                                       {"name": "work", "signed_in": "yes", "kind": "claude-team"},
                                       {"name": "home", "signed_in": "no", "kind": ""}]
    assert t["claude"]["signed_in"] == "yes" and t["claude"]["kind"] == "claude-max" and t["claude"]["first_name"] == "max"
    # (a first name that is not a word is none; a kind another tool would say is dropped)
    assert t["codex"]["first_name"] == "" and t["codex"]["accounts"] == [{"name": "", "signed_in": "yes", "kind": "chatgpt"},
                                                                         {"name": "x", "signed_in": "yes", "kind": ""}]
    assert t["grok"]["accounts"] == [{"name": "", "signed_in": "no", "kind": ""}]
    # a file that is a first account's row only (an older image): one account, no name
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": [
        {"id": "codex", "installed": True, "version": "0.164.0", "signed_in": "no", "kind": "", "how": "command"}]})
    assert answers.read_status(s.status_dir)["tools"]["codex"]["accounts"] == [{"name": "", "signed_in": "no", "kind": ""}]
    # at most 8 accounts a tool, the first among them
    many = [{"id": "codex", "installed": True, "version": "1", "signed_in": "no", "how": "command"}] + [
        {"id": "codex", "account": f"a{i}", "installed": True, "version": "1", "signed_in": "no", "how": "command"} for i in range(12)]
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": many})
    assert [a["name"] for a in answers.read_status(s.status_dir)["tools"]["codex"]["accounts"]] == [""] + [f"a{i}" for i in range(7)]
    # /api/answers' rows carry them (the pickers' entries, phase 2): kind words, never the sandbox's text
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": rows})
    row = {r["id"]: r for r in answers.tools(s.catalog_dir, s.status_dir)["tools"]}["claude"]
    assert row["accounts"][1] == {"name": "work", "signed_in": "yes", "kind": "claude-team", "kind_words": "Claude Team"}
    assert row["first_name"] == "max"
    # a tool not checked yet has none
    _status(s, {"version": 1, "written_at": 1792760000, "terminal": "running", "tools": []})
    assert {r["id"]: r for r in answers.tools(s.catalog_dir, s.status_dir)["tools"]}["claude"]["accounts"] == []


@need_catalog
def test_an_account_or_an_add_needs_a_token_for_exactly_its_words(s):
    L = answers.Launches("s" * 64, "fp", clock=lambda: 1_792_760_000.0)
    t = L.issue("me@example.com", ["open", "claude:work"])
    assert L.valid(t, "me@example.com", ["open", "claude:work"])
    # (claude:work's is no claude's, no claude:home's, no add's)
    assert not L.valid(t, "me@example.com", ["open", "claude"]) and not L.valid(t, "me@example.com", ["open", "claude:home"])
    assert not L.valid(t, "me@example.com", ["add", "claude"])
    assert answers.terminal_link(answers.terminal_args("add", "codex", TOK)) == f"/?arg=add&arg=codex&arg={TOK}"
    assert answers.parse_terminal_uri(f"/?arg=add&arg=codex&arg={TOK}") == ("/", ["add", "codex", TOK])
    assert answers.parse_terminal_uri(f"/?arg=open&arg=claude%3Awork&arg={TOK}") == ("/", ["open", "claude:work", TOK])
    # the page that asks first names the account / the add
    with _client(s) as c:
        tok, ut = _login_unlock(c)
        r = _verify(c, tok, ut, f"/?arg=open&arg=claude%3Awork&arg={TOK}")
        assert r.status_code == 403 and "Open Claude Code · work here?" in r.text and 'name="tool" value="claude:work"' in r.text, r.text[:400]
        r = _verify(c, tok, ut, f"/?arg=add&arg=codex&arg={TOK}")
        assert r.status_code == 403 and "a new Codex account" in r.text and 'name="mode" value="add"' in r.text, r.text[:400]
        assert _verify(c, tok, ut, f"/ws?arg=add&arg=codex&arg={TOK}", ws=True).status_code == 403
        # the question's Open makes a token for exactly those words, and they pass the gate
        hdr = {"Host": TERM_HOST, "Cookie": f"{COOKIE}={tok}; bn_terminal={ut}", "Origin": TERM, "Sec-Fetch-Site": "same-origin"}
        for form, start in (({"mode": "add", "tool": "codex", "folder": ""}, "/?arg=add&arg=codex&arg="),
                            ({"mode": "open", "tool": "claude:work", "folder": ""}, "/?arg=open&arg=claude%3Awork&arg=")):
            r = c.post("/auth/terminal-launch", data=form, headers=hdr)
            assert r.status_code == 303 and r.headers["location"].startswith(start), r.headers
            link = r.headers["location"]
            assert _verify(c, tok, ut, link).status_code == 200
            assert _verify(c, tok, ut, "/ws" + link[1:], ws=True).status_code == 200
        # words the rules refuse: not made
        for form in ({"mode": "add", "tool": "claude:work", "folder": ""}, {"mode": "add", "tool": "shell", "folder": ""},
                     {"mode": "add", "tool": "codex", "folder": "/workspace"}, {"mode": "open", "tool": "bedrock:x", "folder": ""},
                     {"mode": "open", "tool": "claude:Work", "folder": ""}):
            assert c.post("/auth/terminal-launch", data=form, headers=hdr).status_code == 400, form


# --- the Code page's projects on the Terminal page (JON-1158): the code container's summary, read as untrusted ---

def _summary(s, rows, name="projects-summary.json", raw=None):
    d = s.code_projects_dir
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_text(raw if raw is not None else json.dumps({"written_at": 1700000000, "projects": rows}))


def _row(i="p_0123abcd", name="App", root="app", **o):
    return {"id": i, "name": name, "root": root, "path": "/workspace/" + root if root else "/workspace", "host": False, "mode": "rw",
            "gone": False, "folder": "ok", "kept": False, **o}


@pytest.fixture
def cs(s, tmp_path):
    return replace(s, code_projects_dir=tmp_path / "code-projects")


def test_code_projects_rows_are_copied_field_by_field(cs):
    _summary(cs, [_row(kept=True), _row("ws", "Workspace", ""), _row("p_89abcdef", "src", "/projects/src", host=True, mode="ro", path="/projects/src"),
                  _row("p_00000001", "Gone", "old", folder="missing", extra="x", token="ghp_nope")])
    d = st.code_projects(cs.code_projects_dir)
    assert d["present"] and d["written_at"] == 1700000000
    assert [p["id"] for p in d["projects"]] == ["p_0123abcd", "ws", "p_00000001"]   # (a host row is ignored: ./stack's list has those)
    assert d["projects"][0] == {"id": "p_0123abcd", "name": "App", "path": "/workspace/app", "host": False, "mode": "rw", "gone": False, "folder": "ok", "kept": True}
    assert not any(p["host"] for p in d["projects"])
    assert d["projects"][2]["folder"] == "missing"
    assert "ghp_nope" not in json.dumps(d)


def test_code_projects_untrusted_rows_are_dropped(cs):
    bad = [_row("../etc"), _row("p_XYZ"), _row("p_00000001", "a\nb"), _row("p_000000f1", "nb\u00a0sp"), _row("p_00000002", "x‮y"), _row("p_00000003", ""), _row("p_00000004", "n" * 81),
           _row("p_00000005", "ok", "a", path="/etc/passwd"), _row("p_00000006", "ok", "a", path="/workspace/../x"),
           _row("p_00000007", "ok", ".hid"), _row("p_00000008", "ok", "a", path="/workspace/b"),
           _row("p_00000009", "ok", "a\x00b"),
           _row("p_0000000a", "ok", "z" * 100 + "/" + "z" * 100 + "/" + "z" * 60),
           _row("p_0000000b", "ok", "x", host=True, path="/workspace/x"), _row("p_0000000c", "ok", "rel", host=True, path="rel"),
           _row("p_0000000d", "ok", "/etc", host=True, path="/etc"), _row("p_0000000f", "ok", "/root/.ssh", host=True, path="/root/.ssh"), _row("ws", "W", "", path="/workspace/x"), "nope", 7, None,
           _row("p_0000000e", "ok", "e", path=["/workspace/e"]), _row(5)]
    _summary(cs, bad + [_row("p_0123abcd")])
    assert [p["id"] for p in st.code_projects(cs.code_projects_dir)["projects"]] == ["p_0123abcd"]


def test_code_projects_duplicates_and_cap(cs):
    _summary(cs, [_row("p_0123abcd"), _row("p_0123abcd", "Again", "again"), _row("p_00000001", "Other", "other2")])
    assert [p["id"] for p in st.code_projects(cs.code_projects_dir)["projects"]] == ["p_0123abcd", "p_00000001"]   # (the repeated id goes; a second path does not)
    _summary(cs, [_row(f"p_{i:08x}", f"n{i}", f"d{i}") for i in range(200)])
    assert len(st.code_projects(cs.code_projects_dir)["projects"]) == 64


def test_code_projects_tolerates_a_missing_corrupt_or_wrong_file(cs):
    assert st.code_projects(cs.code_projects_dir) == {"present": False, "written_at": None, "projects": []}   # no folder at all
    for raw in ("{not json", "[]", '{"projects": "x"}', '{"written_at": 1}', "\xff\xfe", "x" * (70 * 1024)):
        _summary(cs, [], raw=raw)
        assert st.code_projects(cs.code_projects_dir)["present"] is False, raw
    _summary(cs, [])
    assert st.code_projects(cs.code_projects_dir) == {"present": True, "written_at": 1700000000, "projects": []}
    (cs.code_projects_dir / "projects-summary.json").write_text(json.dumps({"projects": [_row()], "written_at": "soon"}))
    assert st.code_projects(cs.code_projects_dir)["written_at"] is None


def test_code_projects_symlink_is_not_followed(cs, tmp_path):
    real = tmp_path / "real.json"
    real.write_text(json.dumps({"projects": [_row()]}))
    cs.code_projects_dir.mkdir()
    (cs.code_projects_dir / "projects-summary.json").symlink_to(real)
    assert st.code_projects(cs.code_projects_dir)["present"] is False


def test_build_has_projects_only_with_code_on_and_a_summary(cs):
    _summary(cs, [_row(), _row("p_89abcdef", "src", "/projects/src", host=True, path="/projects/src")])
    d = answers.build(cs, False)
    assert [p["name"] for p in d["projects"]] == ["App"]
    assert d["folders"] == []   # (the host folders stay ./stack's own list)
    assert "projects" not in answers.build(replace(cs, code=False), False)
    assert "projects" not in answers.build(replace(cs, terminal=False), False)
    (cs.code_projects_dir / "projects-summary.json").unlink()
    assert "projects" not in answers.build(cs, False)
    _summary(cs, [], raw="{broken")
    assert "projects" not in answers.build(cs, False)
    _summary(cs, [])
    assert answers.build(cs, False)["projects"] == []


def test_a_code_project_with_an_odd_name_still_passes_folder_ok(cs):
    _summary(cs, [_row("p_0123abcd", "My App é 日本", "my app é 日本"), _row("p_00000001", "Deep", "a/b/c/d")])
    for p in st.code_projects(cs.code_projects_dir)["projects"]:
        assert answers.folder_ok(p["path"]), p


# --- where a new Code session can start, for Home's New session in… and Settings' Project folders (JON-1158 G2) ---

def _host_folders(s, rows):
    (s.status_dir / "projects.json").write_text(json.dumps({"version": 1, "written_at": 1, "max": 16, "folders": rows}))


def _host(i="p_aaaa0001", name="src", path="/Volumes/me/src", ok=True, pending=None):
    return {"id": i, "name": name, "host": path, "path": path, "mode": "rw", "hidden": False, "added": 1, "ok": ok, "why": "" if ok else "gone",
            **({"pending": pending} if pending else {})}


def test_session_projects_lists_the_workspace_its_projects_then_this_computers_folders(cs):
    _summary(cs, [_row("ws", "Workspace", ""), _row(), _row("p_00000001", "Old", "old", gone=True), _row("p_00000002", "Lost", "lost", folder="missing"),
                  _row("p_89abcdef", "src", "/projects/src", host=True, path="/projects/src")])
    _host_folders(cs, [_host(), _host("p_aaaa0002", "later", "/Volumes/me/later", pending="add"), _host("p_aaaa0003", "broken", "/Volumes/me/b", ok=False)])
    d = answers.session_projects(cs, False)
    assert d["listed"] is True
    assert [(p["id"], p["where"], p["ok"]) for p in d["projects"]] == [
        ("ws", "workspace", True), ("p_0123abcd", "workspace", True), ("p_00000002", "workspace", False),
        ("p_aaaa0001", "computer", True), ("p_aaaa0002", "computer", False)]
    assert d["projects"][0] == {"id": "ws", "name": "Workspace", "path": "/workspace", "where": "workspace", "ok": True, "why": ""}
    assert d["projects"][2]["why"] == "its folder is not there"
    assert d["projects"][4]["why"] == "the sandbox sees it once it restarts"
    # (a gone project, a folder ./stack says is broken and a host row of the summary: not listed)
    assert "Old" not in json.dumps(d) and "broken" not in json.dumps(d)


def test_session_projects_a_summary_row_never_takes_one_of_this_computers_folders(cs):
    # (the code container's file is untrusted: a row with the id of a folder ./stack lists is left out; ./stack's row stays)
    _summary(cs, [_row("p_aaaa0001", "Spoof", "spoof")])
    _host_folders(cs, [_host()])
    d = answers.session_projects(cs, False)
    assert [(p["id"], p["where"], p["name"], p["path"]) for p in d["projects"]] == [
        ("ws", "workspace", "Workspace", "/workspace"), ("p_aaaa0001", "computer", "src", "/Volumes/me/src")]


def test_session_projects_without_a_list_from_code_is_the_workspace_and_this_computers_folders(cs):
    _host_folders(cs, [_host()])
    d = answers.session_projects(cs, False)
    assert d["listed"] is False
    assert [p["id"] for p in d["projects"]] == ["ws", "p_aaaa0001"]
    _summary(cs, [], raw="{broken")
    assert answers.session_projects(cs, False)["listed"] is False


def test_session_projects_is_none_while_code_is_off_here(cs):
    _summary(cs, [_row()])
    assert answers.session_projects(replace(cs, code=False), False) is None
    assert answers.session_projects(replace(cs, terminal=False), False) is None
    assert answers.session_projects(cs, True) is None   # (remotely: the terminal is not allowed there by default)


def test_continue_and_settings_carry_the_session_projects(cs):
    _summary(cs, [_row()])
    h = {"X-Requested-With": "devos-ade"}
    with _client(cs) as c:
        session(c)
        d = c.get("/api/continue", headers=h).json()
        assert [p["id"] for p in d["code"]["projects"]["projects"]] == ["ws", "p_0123abcd"]
        assert [p["name"] for p in c.get("/api/settings", headers=h).json()["code_projects"]["projects"]] == ["Workspace", "App"]
    with _client(replace(cs, code=False)) as off:
        session(off)
        assert off.get("/api/continue", headers=h).json()["code"]["projects"] is None
        assert off.get("/api/settings", headers=h).json()["code_projects"] is None
