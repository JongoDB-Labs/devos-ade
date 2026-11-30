// Who answers: one picker, above the Terminal tab and the Chat tab (and the same JSON in the Code page's terminal
// panel): Claude Code on Bedrock, your own AI subscriptions' tools — each the provider's own client in the sandbox,
// signed in there with its own flow — and, in Chat, the models of Bedrock, OpenRouter and Experiential Labs (your own
// API keys next).
// GET /api/answers (answers.py): the tools of catalog/ai-tools.tsv with what each said of its own login at ./stack's
// last check (never a login), the chat models, the project folders. Built with el()/textContent only.
//   Terminal tab: "Open" makes (or selects) a window of that tool in the terminal's tmux session — on that click the
//   portal makes a launch token for exactly those words (POST /api/terminal/launch) and the terminal frame loads
//   ?arg=open&arg=TOOL&arg=TOKEN, which ttyd hands to bn-session (it checks the words again). An address with words and
//   no valid token starts nothing (the terminal host asks "Open … here?").
//   Chat tab: a model keeps Open WebUI (?models=ID: a new chat with it); a subscription's tool replaces Open WebUI's
//   frame with the tool's own screen — the terminal frame with ?arg=chat&…: a session of its own grouped with the
//   terminal's, in the folder chosen beside it. You type into the real, unmodified client. "Open WebUI" brings it back.
// Greyed items (catalog/setup-links.tsv, served as the answers' `setup`): each is a choice of its own whose words say
// where it is turned on — Settings at that row (the Settings address of its key: settings.js goTo), Chat's sign-in row,
// or the tool in the terminal. No choice in these menus acts on a change of the menu (arrowing through a closed menu
// changes it on some systems): a choice only sets the button beside it — Open, Use this model, Open it here, Go to
// Settings (named after where: "Go to Settings › …") — and that button acts; a greyed item's menu then goes back to
// what it was. Only a reason the table has: else greyed, as before.
// The choice is a per-browser convenience in localStorage (bn.answers). Loaded after app.js, mobile.js and terminal.js.
"use strict";

(function (root) {
  const KEY = "bn.answers";

  // --- pure parts (portal/tests/js/answers.test.mjs runs these in Node) ---

  // setupOf(DATA, REASON) -> {reason, target, where, says} of the answers' table (catalog/setup-links.tsv), or null
  // (where: "" when the table has none — a button is then named by its words alone)
  function setupOf(d, reason) {
    const s = d && d.setup && typeof d.setup === "object" && typeof reason === "string" && Object.hasOwn(d.setup, reason) ? d.setup[reason] : null;
    return s && typeof s.says === "string" && typeof s.target === "string" && /^(setting:([A-Z][A-Z0-9_]{1,60}|\+[a-z-]{2,20})|signin:(terminal|chat))$/.test(s.target)
      ? { reason, target: s.target, where: typeof s.where === "string" ? s.where : "", says: s.says } : null;
  }
  // toolState(TOOL, TERMINAL_HERE, TERMINAL_REASON) -> {ok, word, why, reason}: whether the tool can open here, a short
  // state for its option, and why not with its reason (setup-links: where it is turned on)
  function toolState(t, here, termReason) {
    if (!here) return { ok: false, word: "terminal off here", why: "The browser terminal is off on this site (remote access: REMOTE_TERMINAL=true).", reason: termReason === "terminal-off" ? "terminal-off" : "terminal-remote-off" };
    if (t.installed === false) return { ok: false, word: "not in the sandbox", why: "TERMINAL_AI_TOOLS in .env leaves it out (Settings › Claude Code › More).", reason: "tool-left-out" };
    if (t.installed === null || t.installed === undefined) return { ok: true, word: "not checked yet", why: "" };
    if (t.signed_in === "yes") return { ok: true, word: t.kind_words ? `signed in · ${t.kind_words}` : "signed in", why: "" };
    if (t.signed_in === "no") return { ok: true, word: "sign in first", why: "" };
    return { ok: true, word: t.id === "copilot" ? "/user in it says who" : "sign-in not known here", why: "" };
  }
  // greyed(DATA, REASON, TOOL, NAME, item) -> a greyed item as the choice that goes where it is turned on (value
  // setup:REASON:TOOL; its words: NAME — what the table says), or ITEM greyed as before when the table has no such reason
  function greyed(d, reason, tool, name, item) {
    const s = setupOf(d, reason);
    if (!s) return { ...item, disabled: true };
    return { value: `setup:${reason}:${/^[a-z]{2,10}$/.test(tool || "") ? tool : ""}`, label: `${name} — ${s.says}`, disabled: false, title: s.says, setup: s };
  }
  const MAX_ACCOUNTS = 8;   // (accounts a tool may have: terminal/bin/subscriptions, answers.py)
  const termReasonOf = (d) => (d && d.terminal && typeof d.terminal.reason === "string" ? d.terminal.reason : "");
  // terminalOptions(DATA) -> [{label, items: [{value, label, disabled, title}]}] for the Terminal tab
  function terminalOptions(d) {
    const here = Boolean(d && d.terminal && d.terminal.here);
    const off = toolState({}, false, termReasonOf(d));
    const basics = (d && Array.isArray(d.basics) ? d.basics : []).map((b) => {
      const item = { value: b.id, label: `${b.name} — ${b.command}`, disabled: false, title: "" };
      return here ? item : greyed(d, off.reason, "", b.name, item);
    });
    // one entry for each account of a tool (the first is the tool's own id; another is TOOL:NAME), then "Add an account…"
    // (value add:TOOL: it opens `subscriptions add TOOL` in the terminal)
    const tools = [];
    for (const t of d && Array.isArray(d.tools) ? d.tools : []) {
      const accts = Array.isArray(t.accounts) && t.accounts.length ? t.accounts : [{ name: "", signed_in: t.signed_in, kind_words: t.kind_words }];
      const probe = toolState(t, here, termReasonOf(d));
      accts.forEach((a, i) => {
        const s = toolState({ ...t, signed_in: a.signed_in, kind_words: a.kind_words }, here, termReasonOf(d));
        const who = a.name ? ` · ${a.name}` : "";
        const item = { value: i === 0 ? t.id : `${t.id}:${a.name}`, label: `${t.name}${who} (${t.command}) · ${s.word}`, disabled: false, title: s.why || `${t.provider}: ${t.plan}` };
        tools.push(s.ok ? item : greyed(d, s.reason, t.id, `${t.name}${who} (${t.command})`, item));
      });
      if (probe.ok && t.installed !== null && t.installed !== undefined && accts.length < MAX_ACCOUNTS) {
        tools.push({ value: `add:${t.id}`, label: `Add an account… — ${t.name}`, disabled: false, title: `Another ${t.name} account, with its own sign-in: ${t.id === "gemini" ? "a window of its own asks for its name" : "a window of its own in the terminal asks for its name, then signs it in"}.` });
      }
    }
    return [{ label: "Claude Code on Bedrock, and a shell", items: basics },
      { label: "Your AI subscriptions — each signs in with its own flow", items: tools }].filter((g) => g.items.length);
  }
  // chatOptions(DATA) -> the Chat tab's groups: Open WebUI, Bedrock, OpenRouter and Experiential Labs models (either,
  // without its key: the choice that goes where it goes in), your API keys (next), the tools themselves (they open here),
  // and the subscriptions as Chat models (each while it can answer; else greyed, saying why)
  function chatOptions(d) {
    const here = Boolean(d && d.terminal && d.terminal.here);
    const models = d && Array.isArray(d.models) ? d.models : [];
    const tools = d && Array.isArray(d.tools) ? d.tools : [];
    const by = (p) => models.filter((m) => m.provider === p).map((m) => ({ value: `model:${m.id}`, label: m.label, disabled: false, title: m.id }));
    // (no OpenRouter key: where it goes in, in place of its models)
    const or = by("OpenRouter");
    if (!or.length && d && d.openrouter === false && setupOf(d, "openrouter-off")) or.push(greyed(d, "openrouter-off", "", "OpenRouter models", {}));
    // (no Experiential Labs key: the same, where its key goes in)
    const xl = by("Experiential Labs");
    if (!xl.length && d && d.explabs === false && setupOf(d, "explabs-off")) xl.push(greyed(d, "explabs-off", "", "Experiential Labs models", {}));
    return [
      { label: "", items: [{ value: "owui", label: "Open WebUI — its own model menu", disabled: false, title: "" }] },
      { label: "Bedrock", items: by("Bedrock") },
      { label: "OpenRouter", items: or },
      { label: "Experiential Labs", items: xl },
      { label: "Your API keys", items: [{ value: "keys", label: "Your own OpenAI, Anthropic, xAI, Google or Mistral key — coming next", disabled: true, title: "Billed by each provider, with budgets, through LiteLLM (as OpenRouter is)." }] },
      { label: "Your AI subscriptions — the tool itself, here", items: tools.map((t) => {
        const s = toolState(t, here, termReasonOf(d));
        const item = { value: `tool:${t.id}`, label: `${t.name} · ${s.word}`, disabled: false, title: s.why || `${t.provider}: ${t.plan}. You type into ${t.name} itself.` };
        return s.ok ? item : greyed(d, s.reason, t.id, t.name, item);
      }) },
      { label: "Your AI subscriptions as Chat models", items: [
        // (one that only lacks Chat's own sign-in: "Sign in for Chat…", which goes to Settings' row for it; one that is
        // off for another reason: the choice that goes where that is turned on)
        ...(d && Array.isArray(d.plan_models) ? d.plan_models : []).map((m) => (m.signin === true && /^[a-z]{2,10}$/.test(m.tool || "")
          ? { value: `signin:${m.tool}`, label: `${m.label} — Sign in for Chat…`, disabled: false, title: (setupOf(d, "chat-signin") || {}).says || "Chat has sign-ins of its own, apart from the terminal's: Settings › Models & providers › Your AI subscriptions shows how, from the computer running DevOS ADE." }
          : m.ok ? { value: `model:${m.id}`, label: m.label, disabled: false, title: "A model in Open WebUI's list too; it answers in the same chat, on your plan (no $)." }
            : greyed(d, m.reason, m.tool, m.label, { value: `model:${m.id}`, label: `${m.label} — ${m.why}`, title: m.why }))),
        ...tools.filter((t) => t.chat_model !== "yes").map((t) => (
          { value: `as-model:${t.id}`, label: `${t.name} — not a Chat model`, disabled: true, title: t.chat_why || "" })),
      ] },
    ].filter((g) => g.items.length);
  }
  const bare = (base) => String(base).split(/[?#]/)[0];
  // chatSrc(BASE, ID) -> Open WebUI's address for a new chat with that model preselected
  const chatSrc = (base, id) => (id ? `${bare(base)}?models=${encodeURIComponent(id)}` : bare(base));
  // parseSaved(TEXT) -> {chat, folder}: the saved choice, each field checked
  function parseSaved(text) {
    let raw = null;
    try { raw = JSON.parse(text || "null"); } catch (_) { raw = null; }
    const out = { chat: "owui", folder: "" };
    if (!raw || typeof raw !== "object") return out;
    if (typeof raw.chat === "string" && /^(owui|model:[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}|tool:[a-z]{2,10})$/.test(raw.chat)) out.chat = raw.chat;
    if (typeof raw.folder === "string" && raw.folder.length <= 512 && /^\/[^\u0000-\u001f\u007f]*$/.test(raw.folder)) out.folder = raw.folder;
    return out;
  }
  // setupPlace(SETUP, TOOL) -> where a greyed item goes: {hash: "#settings/…", chat: TOOL (Chat's sign-in row)} or
  // {open: TOOL} (the tool itself in the terminal: its own sign-in starts there), or null
  function setupPlace(s, tool) {
    if (!s || typeof s.target !== "string") return null;
    const okTool = /^[a-z]{2,10}$/.test(tool || "") ? tool : "";
    if (s.target.startsWith("setting:")) return { hash: `#settings/${s.target.slice(8)}` };
    if (s.target === "signin:chat") return { hash: "#settings/+subscriptions", chat: okTool };
    if (s.target === "signin:terminal" && okTool) return { open: okTool };
    return null;
  }
  // goLabelOf(DATA, VALUE) -> the words of the button beside a menu for a greyed item (setup:REASON:TOOL) or a sign-in
  // for Chat (signin:TOOL): "Go to Settings", or "Open it to sign in" (the tool itself in the terminal); "" for any
  // other choice. goNameOf(DATA, VALUE) -> that button's name for a screen reader: where it goes, from the table
  // ("Go to Settings › Models & providers › Claude Code › Use my Claude plan"), "" when the table does not say (its
  // words name it then)
  function goLabelOf(d, v) {
    const m = /^setup:([a-z][a-z-]{1,40}):([a-z]{0,10})$/.exec(v || "");
    if (/^signin:[a-z]{2,10}$/.test(v || "")) return "Go to Settings";
    if (!m) return "";
    const where = setupPlace(setupOf(d, m[1]), m[2]);
    return where && where.open ? "Open it to sign in" : "Go to Settings";
  }
  function goNameOf(d, v) {
    const m = /^setup:([a-z][a-z-]{1,40}):/.exec(v || "");
    const s = m ? setupOf(d, m[1]) : /^signin:[a-z]{2,10}$/.test(v || "") ? setupOf(d, "chat-signin") : null;
    return s && s.where ? `${goLabelOf(d, v) === "Open it to sign in" ? "Open it to sign in:" : "Go to"} ${s.where}` : "";
  }
  // shortLabel(TEXT) -> what a phone shows of a choice in the closed menu (its name: the words before " — " or " · ";
  // the menu itself lists the whole of each): "Open WebUI — its own model menu" -> "Open WebUI"
  function shortLabel(text) {
    const t = String(text || "");
    // (an account's entry keeps its name: "Claude Code · work (claude-sub) · …" -> "Claude Code · work")
    const acct = /^(.+?) · ([a-z0-9][a-z0-9-]{0,19}) \(/.exec(t);
    if (acct) return `${acct[1]} · ${acct[2]}`.slice(0, 60);
    const cut = [" — ", " · "].map((sep) => t.indexOf(sep)).filter((i) => i > 0);
    return (cut.length ? t.slice(0, Math.min(...cut)) : t).trim().slice(0, 60);
  }
  root.bnAnswers = { _pure: { toolState, terminalOptions, chatOptions, chatSrc, parseSaved, setupOf, setupPlace, goLabelOf, goNameOf, shortLabel } };
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return;

  let data = null, loadedAt = 0, loading = null;
  let saved = parseSaved((() => { try { return localStorage.getItem(KEY); } catch (_) { return null; } })());
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (_) { /* storage blocked: this page only */ } };

  // launch(MODE, TOOL, FOLDER) -> the terminal's address with those words and a launch token the portal made now, on
  // this click (its own page's request: X-Requested-With, its Origin); throws with what to say
  async function launch(mode, tool, folder) {
    const r = await fetch("/api/terminal/launch", { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { ...API_HEADERS, "Content-Type": "application/json" }, body: JSON.stringify({ mode, tool, folder: folder || "" }) });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { location.assign("/login"); throw new Error("signed out"); }
    if (!r.ok || typeof d.url !== "string" || !d.url.startsWith(appUrl("terminal").split(/[?#]/)[0])) throw new Error(d.error || `HTTP ${r.status}`);
    return d.url;
  }
  const failed = (e) => { if (e.message !== "signed out") toast(`Could not open it: ${e.message}`); };
  root.bnAnswers.launch = launch;
  root.bnAnswers.load = (force) => load(force);   // (the Terminal page's Projects: the folders the pickers know)

  async function load(force) {
    if (!force && data && Date.now() - loadedAt < 30000) return data;
    if (loading) return loading;
    loading = api("/api/answers").then((d) => { data = d; loadedAt = Date.now(); return d; })
      .catch(() => data).finally(() => { loading = null; });
    return loading;
  }

  function fill(select, groups, value) {
    select.replaceChildren();
    for (const g of groups) {
      const parent = g.label ? el("optgroup", { label: g.label }) : select;
      for (const it of g.items) {
        const o = el("option", { value: it.value, text: it.label });
        if (it.disabled) o.disabled = true;
        if (it.title) o.title = it.title;
        if (it.setup) o.dataset.setup = it.setup.reason;   // (a greyed item: it goes where that is turned on)
        parent.append(o);
      }
      if (parent !== select) select.append(parent);
    }
    if ([...select.options].some((o) => o.value === value && !o.disabled)) select.value = value;
  }

  // --- the bar above the frames (one at a time: the Terminal's or Chat's) ---
  const bar = el("div", { class: "answers-bar", id: "answers-bar", role: "toolbar", "aria-label": "Who answers" });
  bar.hidden = true;

  // Terminal tab: Open [tool ▾] [Open]
  const tSelect = el("select", { id: "answers-terminal", "aria-label": "What to open in the terminal" });
  const tOpen = el("button", { type: "button", class: "action", id: "answers-terminal-open", text: "Open" });
  const tNote = el("span", { class: "answers-note", text: "A window of its own; each tool signs in with its own flow there." });
  // (on a phone, as Chat's: the choice's name with a chevron, the menu over it — with Customize beside Open there is no
  // room for the menu's own width)
  const tPickText = el("span", { class: "answers-pick-text", "aria-hidden": "true" });
  const tPick = el("span", { class: "answers-pick" }, tPickText, tSelect);
  const tWrap = el("span", { class: "answers-group answers-term" }, el("label", { for: "answers-terminal", text: "Open" }), tPick, tOpen, tNote);
  // goSetup(VALUE) — a greyed item's button pressed (setup:REASON:TOOL): where it is turned on (Settings at that row;
  // Chat's sign-in row with its Sign in open; the tool itself in the terminal). -> whether it was one
  // goLabel(VALUE) -> the button's words for a greyed item (or a sign-in for Chat), "" for any other choice
  // (and goName(VALUE): its name for a screen reader — where it goes, "Go to Settings › Claude Code › …": goNameOf)
  const goLabel = (v) => goLabelOf(data, v);
  const goName = (v) => goNameOf(data, v);
  function goSetup(v) {
    const m = /^setup:([a-z][a-z-]{1,40}):([a-z]{0,10})$/.exec(v || "");
    if (!m) return false;
    const where = setupPlace(setupOf(data, m[1]), m[2]);
    if (!where) return true;
    if (where.open) {
      launch("open", where.open).then((url) => {
        root.showTab("terminal");
        const f = document.querySelector('#frames iframe[data-app="terminal"]');
        if (f) { f.src = url; f.focus(); }
      }, failed);
      return true;
    }
    if (where.chat !== undefined) root.bnSubsChatSignin = where.chat;
    goHash(where.hash);
    return true;
  }
  // (an address already shown: the tab shown again, as a change of it would — app.js's hashchange)
  function goHash(hash) {
    if (location.hash === hash && typeof root.showTab === "function") root.showTab(hash.slice(1));
    else location.hash = hash;
  }
  root.bnAnswers.goSetup = goSetup;
  let tLast = "bedrock";
  // (a greyed item chosen: the button says where it goes — nothing moves until it is pressed)
  const tLabel = () => {
    const go = goLabel(tSelect.value);
    tOpen.textContent = go || "Open";
    if (go) tOpen.setAttribute("aria-label", goName(tSelect.value) || go); else tOpen.removeAttribute("aria-label");
    return go;
  };
  // (a phone's closed menu: the choice's name, whole in its title)
  const tPickSync = () => { const o = tSelect.selectedOptions[0]; tPickText.textContent = o ? shortLabel(o.textContent) : ""; tPick.title = o ? o.textContent : ""; };
  // ("Add an account…" is an action, not a place to stay: the menu goes back to the last real entry)
  tSelect.addEventListener("change", () => { tPickSync(); if (!tLabel() && !tSelect.value.startsWith("add:")) tLast = tSelect.value; });
  tOpen.addEventListener("click", () => {
    if (goSetup(tSelect.value)) { tSelect.value = tLast; tLabel(); tPickSync(); return; }
    const f = document.querySelector('#frames iframe[data-app="terminal"]');
    if (!f || !tSelect.value || tSelect.selectedOptions[0]?.disabled) return;
    tOpen.disabled = true;
    // ("Add an account…" is add:TOOL: `subscriptions add TOOL` in a window of its own; the menu goes back to what it was)
    const add = /^add:([a-z]{2,10})$/.exec(tSelect.value);
    if (add) tSelect.value = tLast, tLabel(), tPickSync();
    launch(add ? "add" : "open", add ? add[1] : tSelect.value).then((url) => { f.src = url; f.focus(); }, failed).finally(() => { tOpen.disabled = false; });
  });

  // Chat tab: Who answers [▾]  in [folder ▾]. On a phone the closed menu shows the choice's name only ("Open WebUI ▾":
  // the menu itself is over it, transparent, so a tap opens the system's picker with every choice in full) beside a
  // visible "Who answers".
  const cSelect = el("select", { id: "answers-chat", "aria-label": "Who answers in Chat" });
  const cPickText = el("span", { class: "answers-pick-text", "aria-hidden": "true" });
  const cPick = el("span", { class: "answers-pick" }, cPickText, cSelect);
  const syncPick = () => { const o = cSelect.selectedOptions[0]; cPickText.textContent = o ? shortLabel(o.textContent) : ""; };
  const cFolder = el("select", { id: "answers-folder", "aria-label": "Folder the tool works in" });
  const cFolderWrap = el("span", { class: "answers-group answers-folder" }, el("label", { for: "answers-folder", text: "in" }), cFolder);
  const cNote = el("span", { class: "answers-note", id: "answers-chat-note" });
  // a tool chosen before this page loaded is not started again by itself: "Reopen …" (a click, as everything that starts)
  const cReopen = el("button", { type: "button", class: "action", id: "answers-chat-reopen" });
  cReopen.hidden = true;
  // a choice made: this button acts on it — a model, Open WebUI, a tool here, or a greyed item's (or a sign-in's) way to
  // Settings — never the change itself
  const cGo = el("button", { type: "button", class: "action", id: "answers-chat-go", "aria-describedby": "answers-chat-go-says" });
  const cGoSays = el("span", { class: "answers-note", id: "answers-chat-go-says" });
  cGo.hidden = true; cGoSays.hidden = true;
  const cWrap = el("span", { class: "answers-group answers-chat" }, el("label", { for: "answers-chat", text: "Who answers" }), cPick, cGo, cReopen, cFolderWrap, cGoSays, cNote);
  bar.append(tWrap, cWrap);

  function toolFrame() {
    let f = document.querySelector('#frames iframe[data-app="chat-tool"]');
    if (!f) {
      f = el("iframe", { "data-app": "chat-tool", title: "A tool of yours, in Chat", allow: "clipboard-read; clipboard-write" });
      f.hidden = true;
      $("#frames").append(f);
    }
    return f;
  }
  // what the Chat tab shows: Open WebUI, or the tool's own screen
  function showChat() {
    const tf = document.querySelector('#frames iframe[data-app="chat-tool"]');
    // (the tool's screen only once it was opened in this page: after a reload, Open WebUI and "Reopen …")
    const tool = saved.chat.startsWith("tool:") && Boolean(tf) && data && data.terminal && data.terminal.here;
    const owui = document.querySelector('#frames iframe[data-app="chat"]');
    if (owui) owui.hidden = Boolean(tool);
    if (tf) tf.hidden = !tool;
    cFolderWrap.hidden = !tool;
    const t = tool && data.tools.find((x) => `tool:${x.id}` === saved.chat);
    cNote.textContent = t ? `${t.name} itself, on ${t.plan}: you type into it. Its own sign-in; DevOS ADE never sees it. As a Chat model: ${t.chat_model === "yes" ? "yes — in Who answers and in Open WebUI's model menu while it is signed in" : t.chat_why || "planned"}`
      : saved.chat.startsWith("model:") ? "A new chat with this model in Open WebUI." : "";
    syncPick();
  }
  function openTool(id) {
    launch("chat", id, saved.folder || "").then((url) => { toolFrame().src = url; showChat(); }, (e) => {
      failed(e);
      saved.chat = "owui"; save(); cSelect.value = "owui"; showChat();
    });
  }
  cReopen.addEventListener("click", () => {
    const id = cReopen.dataset.tool;
    if (!id) return;
    cReopen.hidden = true;
    saved.chat = `tool:${id}`; save(); cSelect.value = saved.chat;
    openTool(id);
  });
  // (Go: a greyed item — where it is turned on; Sign in for Chat… — Settings' row for that tool's Chat sign-in; then the
  // menu goes back to what it was)
  const goHide = () => { cGo.hidden = true; cGoSays.hidden = true; };
  cGo.addEventListener("click", () => {
    const v = cSelect.value;
    goHide();
    if (goLabel(v)) {
      cSelect.value = saved.chat;
      syncPick();
      if (goSetup(v)) return;
      if (/^signin:[a-z]{2,10}$/.test(v)) { root.bnSubsChatSignin = v.slice(7); goHash("#settings/+subscriptions"); }
      return;
    }
    useChat(v);
  });
  // (a change only names the button: what it will do, and for a greyed item where it goes)
  cSelect.addEventListener("change", () => {
    const v = cSelect.value;
    syncPick();
    if (v === saved.chat) { goHide(); return; }
    const go = goLabel(v);
    cGo.textContent = go || (v.startsWith("model:") ? "Use this model" : v.startsWith("tool:") ? "Open it here" : "Use Open WebUI");
    if (go) cGo.setAttribute("aria-label", goName(v) || go); else cGo.removeAttribute("aria-label");
    cGoSays.textContent = go ? cSelect.selectedOptions[0]?.title || "" : "";
    cGo.hidden = false; cGoSays.hidden = !cGoSays.textContent;
  });
  // useChat(VALUE) — the choice made: a model (a new chat with it in Open WebUI), a tool here, or Open WebUI
  function useChat(v) {
    cReopen.hidden = true;
    if (v.startsWith("model:")) {
      saved.chat = v; save();
      const owui = document.querySelector('#frames iframe[data-app="chat"]');
      if (owui) owui.src = chatSrc(appUrl("chat"), v.slice(6));
      showChat();
    } else if (v.startsWith("tool:")) {
      saved.chat = v; save(); openTool(v.slice(5));
    } else {
      saved.chat = "owui"; save(); showChat();
    }
  }
  // (another folder: the open tool starts again there on its button — "Open it in …" —, not on the change)
  cFolder.addEventListener("change", () => {
    saved.folder = cFolder.value === "/workspace" ? "" : cFolder.value; save();
    if (!saved.chat.startsWith("tool:")) return;
    cReopen.dataset.tool = saved.chat.slice(5);
    cReopen.textContent = `Open it in ${cFolder.selectedOptions[0]?.textContent || "this folder"}`;
    cReopen.title = cReopen.textContent;   // (a long folder's name: the button may be cut short, app.css)
    cReopen.hidden = false;
  });

  function folders(d) {
    cFolder.replaceChildren(el("option", { value: "/workspace", text: "the workspace" }));
    for (const f of (d && Array.isArray(d.folders) ? d.folders : [])) cFolder.append(el("option", { value: f.path, text: f.name }));
    cFolder.value = [...cFolder.options].some((o) => o.value === saved.folder) ? saved.folder : "/workspace";
  }

  let current = "";
  async function onTab(tab) {
    current = tab;
    const want = tab === "terminal" || tab === "chat";
    bar.hidden = !want;
    $("#frames").classList.toggle("answers-on", want);
    tWrap.hidden = tab !== "terminal";
    cWrap.hidden = tab !== "chat";
    if (!want) return;
    if (tab === "chat" && data) showChat();   // (at once, from what this page knows: no flash of Open WebUI)
    const d = await load(false);
    if (current !== tab) return;
    if (tab === "terminal") {
      fill(tSelect, terminalOptions(d), tLast);
      tLabel();   // (its words and its name: a greyed item's "Go to …", else Open — never one left from before)
      tPickSync();
    } else {
      fill(cSelect, chatOptions(d), saved.chat);
      goHide();
      // (a choice this page no longer offers — a model turned off, a tool left out — is Open WebUI again)
      if (d && cSelect.value !== saved.chat) { saved.chat = cSelect.value || "owui"; save(); }
      folders(d);
      // a tool chosen earlier is offered again, never started by itself: Reopen … (its window is still in the terminal)
      if (saved.chat.startsWith("tool:") && !document.querySelector('#frames iframe[data-app="chat-tool"]') && cSelect.value === saved.chat) {
        const id = saved.chat.slice(5), t = d && d.tools.find((x) => x.id === id);
        cReopen.dataset.tool = id;
        cReopen.textContent = `Reopen ${t ? t.name : id}`;
        cReopen.title = cReopen.textContent;
        cReopen.hidden = false;
        cSelect.value = "owui";
      }
      showChat();
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const stage = $(".stage");
    if (stage) stage.append(bar);
  });
  document.addEventListener("bn:tab", (e) => { onTab(e.detail); });
  // Settings' Check again: the next look asks again
  root.bnAnswers.refresh = () => load(true).then(() => onTab(current));
})(typeof window !== "undefined" ? window : globalThis);
