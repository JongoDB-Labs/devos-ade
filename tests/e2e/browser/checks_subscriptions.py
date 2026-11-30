"""Your AI subscriptions (README "Your AI subscriptions"; portal/portal/answers.py, static/answers.js): the pickers'
JSON lists the six tools of the sandbox, none signed in, and never a login; Settings › Models & providers › Your AI
subscriptions lists them, a card each; the walkthrough's step renders. With E2E_SUBSCRIPTIONS=1 (tests/e2e/run.sh --subscriptions)
also: the Terminal tab's Open menu starts Codex in a window of its own — at its own device-code sign-in, which prints its
link and code and is never completed — and Chat's Who answers shows Grok Build itself in place of Open WebUI (at its
own sign-in: a link and a code, never completed), then Open WebUI again. No sign-in is ever finished here."""

from __future__ import annotations

import base64
import json
import os
import re
import socket
import time

from playwright.sync_api import expect as see

import layout_sweep

from common import ENV, HOST, PORT, TARGET_IP, Skip, check, expect, http
from checks_browser import login, shot
from checks_terminal import TERM, LOCKED_OK, terminal_frame, unlock_cookie, unlock_in, wait_text, wait_xterm

ON = ENV.get("TERMINAL_ENABLED") == "true"
FULL = os.environ.get("E2E_SUBSCRIPTIONS") == "1"
TOOLS = ["claude", "codex", "gemini", "copilot", "cursor", "grok"]
H = {"X-Requested-With": "devos-ade"}
# the device-code sign-in a tool not signed in starts with (its own text)
CODEX_SIGNIN = r"auth\.openai\.com/codex/device"
GROK_SIGNIN = r"x\.ai/oauth2/device"


def need_on():
    if not ON:
        raise Skip("the terminal is off in this throwaway: no AI tools")


@check("http", "subscriptions-answers")
def answers_api(ctx):
    need_on()
    expect(http("GET", None, "/api/answers", H).status == 401, "/api/answers without a session")
    r = http("GET", None, "/api/answers", H, cookie=ctx.session())
    expect(r.status == 200, f"/api/answers: HTTP {r.status}")
    d = json.loads(r.body)
    expect([t["id"] for t in d["tools"]] == TOOLS, f"tools {[t['id'] for t in d['tools']]}")
    expect(d["terminal"] == {"enabled": True, "here": True, "reason": None}, f"terminal {d['terminal']}")
    # (what greyed items say and where they go: catalog/setup-links.tsv, each a setting or a sign-in)
    setup = d.get("setup") or {}
    expect(len(setup) >= 10 and all(re.fullmatch(r"setting:([A-Z][A-Z0-9_]+|\+[a-z-]{2,20})|signin:(terminal|chat)", x["target"]) and x["says"] for x in setup.values()),
           f"setup links: {setup}")
    expect(all(t["signed_in"] != "yes" for t in d["tools"]), "a tool says it is signed in in a fresh throwaway")
    # (several accounts a tool: the first account first — its own name, "" when it has none —, at most 8; in a fresh
    # throwaway only the first)
    for t in d["tools"]:
        accts = t.get("accounts")
        expect(isinstance(accts, list) and 1 <= len(accts) <= 8 and "first_name" in t, f"{t['id']}: accounts {accts!r}")
        expect(all(re.fullmatch(r"|[a-z0-9][a-z0-9-]{0,19}", a["name"]) for a in accts), f"{t['id']}: account names {accts!r}")
    if d["checked_at"]:
        expect(all(t["installed"] is True and t["version"] for t in d["tools"]), f"not every tool is in the sandbox: {d['tools']}")
    body = r.body.decode("utf-8", "replace")
    for bad in ("sk-ant-", "sk-proj-", "gho_", "ghp_", "refresh_token", "access_token"):
        expect(bad not in body, f"{bad} in /api/answers")
    return f"{len(d['tools'])} tools, checked {'yes' if d['checked_at'] else 'not yet'}: " + \
        ", ".join(f"{t['id']} {t['version'] or '?'} {t['signed_in']}" for t in d["tools"])


@check("browser", "subscriptions-settings-row")
def settings_row(ctx):
    need_on()
    page, rec = ctx.page("subscriptions-settings")
    login(page)
    page.goto(page.url.split("#")[0] + "#settings/+subscriptions")
    row = page.locator("#set-row-subscriptions")
    row.wait_for(timeout=20000)
    items = page.locator("#set-subscriptions li.set-prov[data-tool]")
    expect(items.count() == len(TOOLS), f"{items.count()} tools listed")
    text = row.inner_text()
    for words in ("Your AI subscriptions", "Codex", "Grok Build", "Check again", "DevOS ADE never opens it", "./stack subscriptions"):
        expect(words in text, f"the row lacks {words!r}")
    # two rows for each Chat model — the terminal's and the Code page's sign-in, and Chat's own — none for the others
    for t in ("claude", "codex", "gemini", "copilot", "grok"):
        expect(page.locator(f"#set-subscriptions li[data-tool={t}] [data-where=chat]").count() == 1, f"{t}: no Chat row")
    for t in ("cursor",):
        expect(page.locator(f"#set-subscriptions li[data-tool={t}] [data-where=chat]").count() == 0, f"{t}: a Chat row")
    # (each tool's card: its accounts with their own Sign in / Sign out / Rename / Remove, Add an account; Chat says one account a tool)
    expect(page.locator("#set-subscriptions [data-act=subscriptions-account-add]").count() >= 1, "no Add an account… in the cards")
    expect("one account a tool" in text, "Settings does not say Chat uses one account a tool")
    page.locator("#set-subs-chat-codex [data-act=subscriptions-chat-signin]").click()
    cmd = page.locator("#set-subs-chat-codex .set-cli")
    cmd.wait_for(state="visible", timeout=5000)
    expect("./stack subscriptions login codex --chat" in cmd.inner_text(), f"Chat's sign-in command: {cmd.inner_text()!r}")
    shot(page, "s1-settings-subscriptions")
    probs = rec.problems()
    rec.save()
    expect(not probs, f"errors: {probs[:6]}")
    return "Settings › Models & providers › Your AI subscriptions: six tools (a card each), a Chat row each for the four Chat models (its own sign-in: ./stack subscriptions login TOOL --chat), Check again, ./stack subscriptions"


@check("browser", "walkthrough-subscriptions")
def walkthrough_step(ctx):
    page, rec = ctx.page("walkthrough-subscriptions", tour=True)
    login(page)
    page.wait_for_selector("#tour-btn:not([hidden])", timeout=15000)
    page.evaluate("() => window.bnTour.open('subscriptions')")
    page.locator("#tour .tour-step.cur", has_text="Your AI subscriptions and keys").wait_for(timeout=10000)
    card = page.inner_text("#tour .tour-step.cur")
    for words in ("claude-sub", "Codex", "Copilot", "Cursor", "Grok", "Gemini CLI", "device code login", "DevOS ADE never sees it",
                  "backups leave it out", "Who answers", "a model in Open WebUI's menu", "API keys",
                  "Greyed out?", "Its words say where it is turned on", "then Go to Settings beside the menu",
                  "A menu never acts by itself", "the one place to connect them"):
        expect(words in card, f"the step lacks {words!r}")
    shot(page, "s2-walkthrough-subscriptions")
    probs = rec.problems()
    rec.save()
    expect(not probs, f"errors: {probs[:6]}")
    return "the walkthrough's Your AI subscriptions and keys step"


@check("browser", "subscriptions-terminal-open")
def terminal_open(ctx):
    need_on()
    if not FULL:
        raise Skip("only with tests/e2e/run.sh --subscriptions (it starts Codex's own sign-in: a request to OpenAI)")
    page, rec = ctx.page("subscriptions-terminal")
    login(page)
    page.click(".tab[data-tab=terminal]")
    f = terminal_frame(page)
    unlock_in(f, ENV["PORTAL_PASSWORD"])
    wait_xterm(terminal_frame(page))
    bar = page.locator("#answers-bar")
    bar.wait_for(timeout=10000)
    values = page.eval_on_selector_all("#answers-terminal option", "os => os.map(o => o.value)")
    # (an entry for each account, and "Add an account…" for each tool that is there: add:TOOL)
    expect([v for v in values if not v.startswith("add:")] == ["bedrock", "shell"] + TOOLS, f"the Open menu offers {values}")
    expect(set(v for v in values if v.startswith("add:")) <= {f"add:{t}" for t in TOOLS}, f"the Open menu's Add entries {values}")
    expect(len([v for v in values if v.startswith("add:")]) >= 1, f"no Add an account… in the Open menu {values}")
    # (the windows' names — bedrock first, a tool's after what runs in it — are checked by tmux's own list: run.sh's picker-windows;
    # the status line drops the leftmost windows when the session has many)
    page.select_option("#answers-terminal", "codex")
    page.click("#answers-terminal-open")
    # (a launch token the portal made on this click: <iat>-<16 hex>-<32 hex>)
    page.wait_for_function("() => /[?&]arg=open&arg=codex&arg=[0-9]{10}-[0-9a-f]{16}-[0-9a-f]{32}$/.test(document.querySelector('iframe[data-app=terminal]').src)", timeout=15000)
    f = terminal_frame(page)
    # (the iframe's src changes on the click, but its old page stays, xterm and all, until the new one arrives: a read
    # then has the page go away under it — "Execution context was destroyed", the v0.68.15 matrix; as checks_terminal.py's
    # Open a shell waits)
    t0 = time.time()
    while "arg=codex" not in f.url and time.time() - t0 < 15:
        page.wait_for_timeout(200)
    expect("arg=codex" in f.url, f"the terminal never went to Codex's window: {f.url[:80]}")
    wait_xterm(f)
    screen = wait_text(f, CODEX_SIGNIN, 60)
    expect(re.search(r"\bcodex\b", screen), "no codex window in tmux's status line")
    shot(page, "s3-terminal-open-codex")
    probs = rec.problems(allow=LOCKED_OK)
    rec.save()
    expect(not probs, f"errors: {probs[:6]}")
    return "Open › Codex: a window of its own, at Codex's own device-code sign-in (its link shown, never completed)"


def tool_frame(page, timeout_s=30):
    """The Chat tab's frame of the tool, once it has the terminal's address with the Chat words (answers.js sets its src
    and unhides it in one go: for a moment it is still about:blank)."""
    for _ in range(timeout_s * 5):
        f = next((fr for fr in page.frames if fr.url.startswith(TERM) and "arg=chat" in fr.url), None)
        if f is not None:
            return f
        page.wait_for_timeout(200)
    raise AssertionError(f"no frame of the tool at the terminal's address: {[fr.url[:80] for fr in page.frames]}")


@check("browser", "subscriptions-chat-embed")
def chat_embed(ctx):
    need_on()
    if not FULL:
        raise Skip("only with tests/e2e/run.sh --subscriptions (it starts Grok Build's own sign-in: a request to xAI)")
    page, rec = ctx.page("subscriptions-chat")
    login(page)
    page.click(".tab[data-tab=chat]")
    page.locator("#answers-chat").wait_for(timeout=15000)
    # (the menu is shown at once and filled once /api/answers has answered: its entries, not just the menu)
    page.wait_for_function("() => document.querySelectorAll('#answers-chat option').length > 0", timeout=20000)
    opts = page.eval_on_selector_all("#answers-chat option", "os => os.map(o => [o.value, o.disabled])")
    vals = dict(opts)
    expect(vals.get("owui") is False, "no Open WebUI entry")
    expect(any(v.startswith("model:") and not d for v, d in opts), "no Bedrock model entry")
    expect(all(vals.get(f"tool:{t}") is False for t in TOOLS), f"the tools are not all offered: {opts}")
    # as Chat models: each the catalog offers as one — one not signed in for Chat (its own sign-in, apart from the
    # terminal's) as "Sign in for Chat…", Claude greyed (its switch off), Copilot, which cannot say, listed; Cursor (no
    # switch that turns its tools off) not a Chat model; Gemini CLI (JON-1424) one, as Codex
    for t in ("codex", "grok", "gemini"):
        expect(vals.get(f"signin:{t}") is False, f"{t}: no 'Sign in for Chat…' entry: {opts}")
    # (greyed out: a choice that goes where it is turned on — catalog/setup-links.tsv)
    expect(vals.get("setup:claude-plan-off:claude") is False and "model:plan-claude" not in vals,
           f"Claude as a Chat model is not a link to its switch (its switch off): {opts}")
    expect(vals.get("model:plan-copilot") is False, f"Copilot as a Chat model is not listed: {opts}")
    expect(vals.get("as-model:cursor") is True and "as-model:gemini" not in vals, f"Cursor offered as a Chat model, or Gemini CLI not: {opts}")
    # Sign in for Chat…: choosing it moves nothing (a menu's change never does); its button goes to Settings' row for
    # it, its command shown, its Sign in focused
    page.select_option("#answers-chat", "signin:codex")
    page.wait_for_timeout(500)
    expect(page.evaluate("location.hash") == "" or not page.evaluate("location.hash").startswith("#settings"), "a change of the menu moved")
    see(page.locator("#answers-chat-go")).to_have_text("Go to Settings")
    expect((page.get_attribute("#answers-chat-go", "aria-label") or "").startswith("Go to Settings › Models & providers › Your AI subscriptions"), "the button's name says where")
    page.click("#answers-chat-go")
    page.locator("#set-subs-chat-codex .set-cli").wait_for(state="visible", timeout=15000)
    page.wait_for_function("() => document.activeElement && document.activeElement.matches('#set-subs-chat-codex [data-act=subscriptions-chat-signin]')", timeout=10000)
    # the greyed Claude-plan item: Settings, at the switch on Claude's card in Your AI subscriptions, focused — or, with no
    # switch to press there (no update helper: its words say so), that block itself; never Chat's sign-in left from above
    page.click(".tab[data-tab=chat]")
    page.locator("#answers-chat").wait_for(timeout=15000)
    page.wait_for_function("() => [...document.querySelectorAll('#answers-chat option')].some((o) => o.value === 'setup:claude-plan-off:claude')", timeout=20000)
    page.select_option("#answers-chat", "setup:claude-plan-off:claude")
    page.click("#answers-chat-go")
    page.wait_for_function("""() => {
      const a = document.activeElement, b = document.querySelector('[data-for=CODE_CLAUDE_PLAN]');
      if (!a || !b) return false;
      const sw = b.querySelector('button[role=switch]:not(:disabled)');
      return sw ? a === sw : a === b;
    }""", timeout=15000)
    expect(page.evaluate("location.hash") == "#settings/CODE_CLAUDE_PLAN", "not Settings' address for it")
    page.click(".tab[data-tab=chat]")
    page.locator("#answers-chat").wait_for(timeout=15000)
    # (every choice acts on its button, never on the menu's change)
    page.select_option("#answers-chat", "tool:grok")
    see(page.locator("#answers-chat-go")).to_have_text("Open it here")
    page.click("#answers-chat-go")
    page.wait_for_selector("iframe[data-app=chat-tool]:not([hidden])", timeout=10000)
    expect(page.locator("iframe[data-app=chat]").is_hidden(), "Open WebUI still shows with a tool chosen")
    f = tool_frame(page)
    unlock_in(f, ENV["PORTAL_PASSWORD"])
    f = tool_frame(page)
    f.locator(".xterm").wait_for(timeout=30000)
    wait_text(f, GROK_SIGNIN, 60)
    note = page.inner_text("#answers-chat-note")
    expect("Grok Build itself" in note and "never sees it" in note, f"the note says {note!r}")
    shot(page, "s4-chat-embedded-grok")
    # (the bar with the tool open — its folder menu and its note — and then with another choice waiting on its button, at
    # desktop, tablet and phone width: nothing in it drawn over anything else, past its edge or squeezed; the layout
    # sweep never opens a tool here, JON-1689)
    see(page.locator("#answers-folder")).to_be_visible()
    bar_fits(page, "Grok Build open", "s4-chat-embedded-grok")
    page.select_option("#answers-chat", "owui")
    see(page.locator("#answers-chat-go")).to_be_visible()
    bar_fits(page, "Open WebUI chosen, its button not yet pressed", "s4b-chat-choice-waiting")
    page.click("#answers-chat-go")
    page.wait_for_selector("iframe[data-app=chat]:not([hidden])", timeout=10000)
    expect(page.locator("iframe[data-app=chat-tool]").is_hidden(), "the tool still shows after choosing Open WebUI")
    probs = rec.problems(allow=LOCKED_OK + [r"^401 GET " + re.escape(TERM) + r"/\?arg="])
    rec.save()
    expect(not probs, f"errors: {probs[:6]}")
    return ("Chat › Who answers › Grok Build: the tool itself in place of Open WebUI (unlocked in place, at its own device-code sign-in), "
            "its bar whole at desktop, tablet and phone width (the tool open, and a choice waiting), then Open WebUI again")


BAR_FITS = """() => {
  const bar = document.querySelector('.answers-bar').getBoundingClientRect(), out = [];
  for (const e of document.querySelectorAll('.answers-bar select, .answers-bar button')) {
    const r = e.getBoundingClientRect();
    if (!r.width || !e.getClientRects().length) continue;
    const name = e.id || e.textContent.trim().slice(0, 30);
    if (r.left < bar.left - 0.5 || r.right > bar.right + 0.5) out.push(`${name} past the bar's edge (${Math.round(r.left)}-${Math.round(r.right)}, the bar ${Math.round(bar.left)}-${Math.round(bar.right)})`);
    if (r.width < 44) out.push(`${name} only ${Math.round(r.width)} px wide`);
  }
  return out;
}"""


def bar_problems(page, w: int, h: int) -> list[str]:
    """What is wrong in the Who answers bar as it is laid out now: anything drawn over anything else there, by the layout
    sweep's own measure (layout_measure.js), and a menu or a button past the bar's edge or under 44 px wide. The sweep
    has no state with a tool open in Chat, so the check that opens one asks here (JON-1689)."""
    d = page.evaluate(layout_sweep.MEASURE, {"vw": w, "vh": h})
    pairs = [[o["a"]["id"], o["b"]["id"]] for o in d["overlaps"]]
    ins = page.evaluate("ps => ps.map(([a, b]) => Boolean(window.__lay[a]?.closest('.answers-bar') || window.__lay[b]?.closest('.answers-bar')))", pairs)
    return [f"{o['kind']}: {o['a']['path']} ({o['a']['text']!r}) / {o['b']['path']} ({o['b']['text']!r})"
            for o, i in zip(d["overlaps"], ins) if i] + page.evaluate(BAR_FITS)


def bar_fits(page, state: str, shot_name: str) -> None:
    """The Who answers bar in STATE at the page's own width, a tablet's and a phone's: bar_problems finds nothing (each
    narrower width shot as SHOT_NAME-WIDTH); the page's size is put back."""
    size = page.viewport_size or {"width": 1400, "height": 900}
    try:
        for w, h in ((size["width"], size["height"]), (834, 1112), (390, 844)):
            page.set_viewport_size({"width": w, "height": h})
            see(page.locator("#answers-bar .answers-chat > .answers-pick")).to_be_visible()   # (the Terminal's group has one too, hidden here)
            page.wait_for_timeout(300)
            bad = bar_problems(page, w, h)
            expect(not bad, f"{state}, at {w} px, in the Who answers bar: " + "; ".join(bad[:3]))
            if w != size["width"]:
                shot(page, f"{shot_name}-{w}")
    finally:
        page.set_viewport_size(size)


def ws_status(cookie: str, path: str) -> int:
    """ttyd's WebSocket handshake at PATH through Caddy, from the terminal's own Origin: the HTTP status only."""
    key = base64.b64encode(os.urandom(16)).decode()
    lines = [f"GET {path} HTTP/1.1", f"Host: terminal.{HOST}:{PORT}", "Upgrade: websocket", "Connection: Upgrade",
             "Sec-WebSocket-Version: 13", f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Protocol: tty", f"Cookie: {cookie}",
             f"Origin: {TERM}"]
    s = socket.create_connection((TARGET_IP, PORT), timeout=15)
    try:
        s.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
        head = s.recv(1024).decode("latin-1")
    finally:
        s.close()
    m = re.match(r"HTTP/1\.[01] (\d{3})", head)
    return int(m.group(1)) if m else 0


@check("http", "subscriptions-a-link-alone-starts-nothing")
def link_alone(ctx):
    """An address with the pickers' words and no launch token made on a click — a link from anywhere — starts nothing:
    the terminal host asks "Open … here?" (its own form), and the WebSocket that would start the tool is refused."""
    need_on()
    sess = ctx.session()
    unlock = unlock_cookie(sess).split(";", 1)[0]
    cookie = f"{sess}; {unlock}"
    fake = "1792760000-0123456789abcdef-" + "0" * 32
    r = http("GET", "terminal", f"/?arg=open&arg=shell&arg={fake}", {"Accept": "text/html"}, cookie=cookie)
    expect(r.status == 403 and "Open A shell here?" in r.text and 'action="/.bn/launch"' in r.text, f"HTTP {r.status}: {r.text[:200]!r}")
    for path in (f"/ws?arg=open&arg=shell&arg={fake}", f"/ws?x=1;arg=open;arg=shell;arg={fake}", "/ws?arg%3Dopen&arg%3Dshell&arg%3D" + fake):
        expect(ws_status(cookie, path) == 403, f"WebSocket {path}: not refused")
    expect(ws_status(cookie, "/ws") == 101, "the plain WebSocket no longer opens")
    # a token made on a click (the portal's own page): its words open
    r = http("POST", None, "/api/terminal/launch", {"X-Requested-With": "devos-ade", "Content-Type": "application/json", "Origin": origin_portal()},
             json.dumps({"mode": "open", "tool": "shell"}), cookie=sess)
    expect(r.status == 200, f"/api/terminal/launch: HTTP {r.status}")
    url = json.loads(r.body)["url"]
    expect(ws_status(cookie, "/ws" + url.split(TERM, 1)[1][1:]) == 101, "a launch token made on a click does not open")
    return "a link alone: the question page, its WebSockets refused (also ;-separated and %-encoded words); with a token from a click: open"


def origin_portal() -> str:
    from common import origin
    return origin()


@check("browser", "subscriptions-code-harness")
def code_harness(ctx):
    """The Code page's Who answers: the subscriptions listed with whether each can start (none signed in here); a Copilot
    session started for real — Copilot's own ACP mode in the sandbox, in the project's folder — ends at its sign-in
    ("not signed in", its own sign-in in the terminal); Claude on your plan refused while its switch is off; the picker
    shows them greyed with why."""
    need_on()
    if not FULL:
        raise Skip("only with tests/e2e/run.sh --subscriptions (it starts the tools' own agents in the sandbox)")
    if ENV.get("CODE_ENABLED") != "true":
        raise Skip("the Code page is off in this throwaway")
    from checks_code import Code, ui_page
    c = Code(ctx, "subscriptions-code-harness")
    r = c.api("GET", "/api/harnesses?fresh=1")
    expect(r["status"] == 200, f"/api/harnesses: {r}")
    hs = {h["id"]: h for h in r["json"]["harnesses"]}
    expect(list(hs) == ["claude", "codex", "gemini", "copilot", "cursor", "grok"], f"harnesses {list(hs)}")
    expect(hs["gemini"]["signed"] == "no", f"Gemini CLI: {hs['gemini']}")
    expect(hs["codex"]["signed"] == "no" and hs["copilot"]["signed"] == "unknown" and hs["claude"]["allowed"] is False, f"{hs}")
    r = c.api("POST", "/api/sessions", {"harness": "claude", "mode": "default"})
    expect(r["status"] == 409 and "Claude on your plan is off" in json.dumps(r["json"]), f"Claude on your plan: {r}")
    r = c.api("POST", "/api/sessions", {"harness": "copilot", "mode": "default"})
    expect(r["status"] == 200, f"a Copilot session: {r}")
    sid = r["json"]["id"]
    c.send({"type": "attach", "session": sid, "since": 0})
    st = c.wait(lambda m: m.get("type") == "session_state" and m.get("session") == sid and m.get("state") == "ended", "the Copilot session's end", 120)
    expect("GitHub Copilot is not signed in in the sandbox" in (st.get("error") or ""), f"its state: {st}")
    expect(st.get("harness") == "copilot", f"its harness: {st}")
    # Gemini CLI (the real pinned binary: gemini --acp --approval-mode default, with the Code page's system settings): no
    # sign-in here, so its session/new fails — not signed in, quickly (never a wait for a code on its stdin)
    t0 = time.time()
    r = c.api("POST", "/api/sessions", {"harness": "gemini", "mode": "default"})
    expect(r["status"] == 200, f"a Gemini CLI session: {r}")
    gid = r["json"]["id"]
    c.send({"type": "attach", "session": gid, "since": 0})
    st = c.wait(lambda m: m.get("type") == "session_state" and m.get("session") == gid and m.get("state") == "ended", "the Gemini CLI session's end", 90)
    expect("Gemini CLI is not signed in in the sandbox" in (st.get("error") or ""), f"its state: {st}")
    expect(st.get("harness") == "gemini" and time.time() - t0 < 60, f"its state: {st} after {time.time() - t0:.0f} s")
    # the picker: Who answers, each subscription with whether it can start
    page, rec = ui_page(ctx, "subscriptions-code-picker")
    page.get_by_test_id("model-picker").click()
    group = page.get_by_test_id("who-answers")
    see(group).to_be_visible(timeout=10000)
    # (after the models; the ones to sign in to folded under one row that opens them)
    see(page.get_by_test_id("harness-codex")).to_have_count(0)
    page.get_by_test_id("harness-more").click()
    # (one that cannot start: a link to where that is turned on, saying where — catalog/setup-links.tsv)
    see(page.get_by_test_id("harness-codex")).to_contain_text("Not signed in: it opens in the terminal")
    see(page.get_by_test_id("harness-claude")).to_contain_text("Off: Settings › Models & providers › Claude Code › Use my Claude plan")
    shot(page, "s5-code-who-answers")
    page.keyboard.press("Escape")
    return "Who answers: six subscriptions listed (none signed in); Copilot's and Gemini CLI's real ACP agents started and ended at \"not signed in\" (Gemini CLI within a minute); Claude on your plan off (409)"


# --- the terminal's way out the direct one (TERMINAL_EGRESS=host: tests/e2e/run.sh --host-egress, its own throwaway
# --- bne2e-hostegress): Chat's sandbox goes out through a proxy of its own, so your subscriptions stay Chat models ---
HOST_EGRESS = (ENV.get("TERMINAL_EGRESS") or "").strip().lower() == "host"


def need_host_egress():
    need_on()
    if not HOST_EGRESS:
        raise Skip("needs TERMINAL_EGRESS=host (tests/e2e/run.sh --host-egress, project bne2e-hostegress)")
    if ENV.get("CODE_ENABLED") != "true":
        raise Skip("needs the Code page (it runs your subscriptions' agents)")


@check("http", "subscriptions-chat-host-egress")
def chat_host_egress(ctx):
    """With the terminal on the internet directly: no Chat model is "off" for it (chat-egress-off) — one not signed in
    for Chat says so (Sign in for Chat…), Claude on your plan is off by its own switch, the terminal is here."""
    need_host_egress()
    r = http("GET", None, "/api/answers", H, cookie=ctx.session())
    expect(r.status == 200, f"/api/answers: HTTP {r.status}")
    d = json.loads(r.body)
    expect(d["terminal"] == {"enabled": True, "here": True, "reason": None}, f"terminal {d['terminal']}")
    expect(d.get("chat_checked_at"), "Chat's own sign-ins were not checked (subs-chat's status): nothing to tell signed in from not")
    pm = {m["tool"]: m for m in d["plan_models"]}
    expect(set(pm) == {"claude", "codex", "copilot", "gemini", "grok"}, f"Chat models {sorted(pm)}")
    off = [t for t, m in pm.items() if m.get("reason") == "chat-egress-off" or "no internet" in (m.get("why") or "")]
    expect(not off, f"greyed as off with host egress: {off}")
    for t in ("codex", "gemini", "grok"):
        expect(pm[t]["reason"] == "chat-signin" and pm[t]["signin"] is True and pm[t]["why"].startswith("Sign in for Chat"),
               f"{t}: {pm[t]}")
    expect(pm["claude"]["reason"] == "claude-plan-off", f"claude: {pm['claude']}")
    return "with TERMINAL_EGRESS=host: codex, gemini and grok \"Sign in for Chat\" (not \"off\"), claude off by its switch, copilot " + \
        ("listed" if pm["copilot"]["ok"] else pm["copilot"]["why"])


@check("browser", "subscriptions-chat-host-egress-picker")
def chat_host_egress_picker(ctx):
    """The same in Chat's Who answers: Sign in for Chat… for Codex, Gemini CLI and Grok, never a greyed "no internet" item."""
    need_host_egress()
    page, rec = ctx.page("subscriptions-chat-host-egress")
    login(page)
    page.click(".tab[data-tab=chat]")
    page.locator("#answers-chat").wait_for(timeout=15000)
    page.wait_for_function("() => document.querySelectorAll('#answers-chat option').length > 0", timeout=20000)
    vals = dict(page.eval_on_selector_all("#answers-chat option", "os => os.map(o => [o.value, o.disabled])"))
    for t in ("codex", "gemini", "grok"):
        expect(vals.get(f"signin:{t}") is False, f"{t}: no 'Sign in for Chat…' entry: {sorted(vals)}")
    expect(not any(v.startswith("setup:chat-egress-off:") for v in vals), f"a greyed 'no internet' item: {sorted(vals)}")
    shot(page, "s6-chat-host-egress")
    probs = rec.problems()
    rec.save()
    expect(not probs, f"errors: {probs[:6]}")
    return "Chat's Who answers with host egress: Sign in for Chat… for Codex, Gemini CLI and Grok, no \"no internet\" item"
