"""Layout: nothing collides or is cut off at the window sizes people use (layout_sweep.py's fast run).

browser/layout-no-overlap measures the main pages and states — sign-in, Home (its folds open; the sidebar collapsed),
More, Activity, search, Settings' Models & providers and Claude Code sections (every fold and info panel open), the
walkthrough's first steps (and beside a collapsed sidebar), the Chat and Terminal tabs' chrome (and a phone's Code tab),
the Code page (as it opens, its model picker, its menu, the Explorer with a file open, Search, Git, Projects, the
terminal panel) — at 320,
360, 390, 600, 768, 820, 1024, 1100, 1280, 1366, 1440 and 1920 px wide (800 high), in light and dark, phones and tablets
with touch. It fails on any finding not in layout-allowlist.json (each entry reviewed, with its reason). Results:
OUT/browser/layout/summary.txt, findings.json and a cropped screenshot per finding.

E2E_LAYOUT=full runs the release sweep instead: every 40 px from 320 to 1920, heights 600 and 1000, every Settings
section and walkthrough step, the update card (about 20 minutes; tests/e2e/ui-sweep.sh --layout full runs it with the
Code page's mock-backend session as well)."""

from __future__ import annotations

import os
from pathlib import Path

import layout_sweep
from checks_browser import login
from checks_code import unlock_page
from common import ENV, OUT, check, expect, origin

# Home's "New session in <project>" names the project the Code page last reported for this sign-in (the portal keeps that
# in memory). A check that ran before in the same lane (a journey) may have left a long-named project there, and a fresh
# browser's Code page picks it up again (its waiting session); the label then ellipsizes, which is right, so the layout is
# measured from the default: the Code page opened on the Workspace (layout_sweep.CODE_WS) reports it.
_REPORT_JS = """async () => {
  const r = await fetch('/api/continue', { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'devos-ade' } });
  if (!r.ok) return 'HTTP ' + r.status;
  const j = await r.json();
  const rep = j && j.code && j.code.report;
  return rep ? (rep.project ? rep.project.id : '') : null;
}"""


def _default_project(ctx):
    """The Code page reports the Workspace (no project named) before anything is measured."""
    page, _rec = ctx.page("layout-default-project")
    portal = None
    try:
        login(page)
        code = origin("code")
        page.goto(code + layout_sweep.CODE_WS)
        unlock_page(page)
        page.goto(code + layout_sweep.CODE_WS)   # (after the unlock, whose answer may drop the query)
        page.wait_for_function("() => { const c = document.querySelector('[data-testid=conn]'); return c && /Connected/.test(c.textContent) }",
                               timeout=40000)
        # the Code page stays open (it reports a moment after it loads: 2.5 s, then every 30 s while it changes); the
        # portal's /api/continue is read from a second tab of the same sign-in
        portal = page.context.new_page()
        portal.goto(origin() + "/")
        last = None
        for _ in range(60):
            last = portal.evaluate(_REPORT_JS)
            if last in ("ws", ""):
                return
            portal.wait_for_timeout(500)
        expect(False, f"the Code page did not report the Workspace as its project (the portal has {last!r})")
    finally:
        if portal is not None:
            portal.close()
        page.close()


# JON-952: two cards piled in one grid cell (their areas named, none defined: Home's tablet pile at 768 to 960 px),
# inside a scrolling pane as Home's is: on screen and below the pane's fold, both reported (the measuring code reported
# only the first, so a full stage's Home, a Continue card above its cards, hid the pile from browser/layout-no-overlap);
# where no one can scroll to them, not reported: past the bottom of a box that scrolls only sideways, and in a drawer
# moved off the window.
_PILE_PAGE = """<!doctype html><html><head><style>
html, body { margin: 0; }
body { position: fixed; inset: 0; height: 800px; overflow: hidden; display: grid; grid-template-columns: 76px minmax(0, 1fr); font: 16px/1.5 sans-serif; }
.stage { position: relative; min-width: 0; height: 100%; overflow: hidden; }
.pane { height: 100%; overflow-y: auto; padding: 24px; box-sizing: border-box; }
.strip { height: 120px; overflow-x: auto; overflow-y: hidden; }
.drawer { position: fixed; left: 0; top: 0; width: 300px; height: 800px; overflow-y: auto; transform: translateX(-110%); background: #fff; }
.grid { display: grid; grid-template-columns: minmax(0, 1fr); }
.a { grid-area: a; } .b { grid-area: b; }
section { background: #fff; border: 1px solid #ccc; border-radius: 12px; padding: 16px; }
</style></head><body><nav></nav>DRAWER<div class="stage"><main class="pane">
<div style="height: SPACERpx"></div>
PANE
<div style="height: 1200px"></div></main></div></body></html>"""
_CARDS = ('<div class="grid"><section class="a"><h2>Maintenance</h2><p>One-click updates are off</p></section>'
          '<section class="b"><h2>Claude Code in your terminal</h2><p>Copy the command to start it</p></section></div>')
_PILE_CASES = (
    # (what, spacer, where the cards are, the cards' place to check, what must be reported)
    ("on screen", 0, "pane", "top < 800", ["text over text"]),
    ("below a scrolling pane's fold", 900, "pane", "top >= 800", ["text over text"]),
    ("hidden by a box that scrolls only sideways", 0, "strip", "top >= strip", []),
    ("in a drawer moved off the window", 0, "drawer", "right <= 0", []),
)


def _pile_page(spacer: int, where: str) -> str:
    pane = {"pane": _CARDS, "strip": '<div class="strip"><div style="height: 200px"></div>' + _CARDS + "</div>", "drawer": ""}[where]
    drawer = '<div class="drawer">' + _CARDS + '<div style="height: 1200px"></div></div>' if where == "drawer" else ""
    return _PILE_PAGE.replace("SPACER", str(spacer)).replace("DRAWER", drawer).replace("PANE", pane)


@check("browser", "layout-measure-below-fold")
def layout_measure_below_fold(ctx):
    c = ctx.browser.new_context(viewport={"width": 768, "height": 800}, device_scale_factor=1)
    try:
        p = c.new_page()
        for what, spacer, where, place, want in _PILE_CASES:
            p.set_content(_pile_page(spacer, where))
            top, right, sb = p.evaluate("() => { const a = document.querySelector('.a').getBoundingClientRect(), s = document.querySelector('.strip'); "
                                        "return [Math.round(a.top), Math.round(a.right), s ? Math.round(s.getBoundingClientRect().bottom) : null]; }")
            laid = {"top < 800": top < 800, "top >= 800": top >= 800, "top >= strip": sb is not None and top >= sb, "right <= 0": right <= 0}[place]
            expect(laid, f"the page did not lay out as meant ({what}): the cards' top is at {top} px and right edge at {right} px, want {place}"
                   f" (the strip ends at {sb})")
            d = p.evaluate(layout_sweep.MEASURE, {"vw": 768, "vh": 800})
            got = sorted({o["kind"] for o in d["overlaps"]})
            expect(got == want, f"two piled cards {what}: {got or 'nothing'} reported (want {want or 'nothing'}: an overlap counts where a "
                   "person can scroll to it)")
        return "two piled cards are reported on screen and below a scrolling pane's fold, not where a box hides them"
    finally:
        c.close()


@check("browser", "layout-no-overlap")
def layout_no_overlap(ctx):
    mode = "full" if os.environ.get("E2E_LAYOUT", "fast") == "full" else "fast"
    out = OUT / "layout"
    code_on = ENV.get("CODE_ENABLED", "true").strip().lower() not in ("false", "0", "off", "no")
    if code_on:
        _default_project(ctx)
    cfg = layout_sweep.Cfg(origin=origin(), password=ENV["PORTAL_PASSWORD"], out=out, code=origin("code") if code_on else None,
                           mode=mode, state_dir=Path("/state") if Path("/state/update-check").is_dir() else None)
    res = layout_sweep.run(ctx.browser, cfg)
    bad = layout_sweep.write(out, res)
    lost = [n for n in res["notes"] if n["what"] == "state not reached"]
    cut = [n for n in res["notes"] if n["what"] in ("state ended by a resize", "restore failed")]
    expect(res["counts"].get("measurements", 0) > 0, "nothing was measured: " + "; ".join(n["detail"] for n in res["notes"][:3]))
    # (a state the check could not reach is a gap in what it covers: said, and a failure; so is one that a resize ended at
    # a width, not measured there — JON-1744: the Code page's terminal panel, in a desktop window 1024 px wide — and a
    # layout the sweep changed and could not put back, which the states and checks after it would see)
    expect(not lost, "state(s) not reached: " + "; ".join(n["detail"] for n in lost)[:600])
    expect(not cut, "state(s) not measured at every width, or not put back: " + "; ".join(f"{n['what']}: {n['detail']}" for n in cut)[:600])
    expect(not bad, f"{len(bad)} layout finding(s) not in layout-allowlist.json: "
           + "; ".join(f"{f['check']}: {f['detail']} at {f['widths'][0]}–{f['widths'][-1]} px ({f['states'][0]})" for f in bad[:4])
           + (" …" if len(bad) > 4 else "") + " — browser/layout/summary.txt and shots/")
    allowed = sum(1 for f in res["findings"] if f["allowed"])
    return (f"{res['counts']['measurements']} measurements of {res['counts']['states']} states in {res['secs']} s: no finding "
            f"beyond the {allowed} allowed")
