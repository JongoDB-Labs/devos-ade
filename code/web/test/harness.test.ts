import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { harnessOf, launchUrlOk, normAnswers, normEvent, normPlan, normServerMsg } from '../src/api';
import { planText, harnessState, answerers, claudePlanModels } from '../src/components/Pickers';
import { SETUP_LINKS, settingsRoute, setupTarget, type SetupReason } from '../src/setuplinks';
import { applyEvent, newView } from '../src/session';
import { store, toolName, type AppState } from '../src/app';

const S = '3f2a7c1e-9b4d-4e8a-a1c2-0d9e8f7a6b5c';

test('who answers: only the known harnesses (anything else is Claude Code on Bedrock)', () => {
  for (const h of ['bedrock', 'claude', 'codex', 'copilot', 'cursor', 'grok', 'gemini']) assert.equal(harnessOf(h), h);
  for (const h of ['gem', 'toString', '<b>', null, 3]) assert.equal(harnessOf(h), 'bedrock');
});

test('a plan\'s usage: tokens and turns only, its limits checked; never a dollar figure', () => {
  assert.deepEqual(normPlan({ input: 1200, output: 30.7, cached: -5, turns: 2, usd: 9, limits: [{ label: '5-hour', usedPercent: 42.4, resetsAt: 1792800000000 }, { label: 7 }, 'x'] }),
    { input: 1200, output: 30, cached: 0, turns: 2, limits: [{ label: '5-hour', usedPercent: 42, resetsAt: 1792800000000 }] });
  assert.equal(normPlan(null), null);
  const t = planText({ input: 1000, output: 200, cached: 500, turns: 3, limits: [{ label: 'weekly', usedPercent: 80, resetsAt: null }] }, 'your ChatGPT plan');
  assert.equal(t.short, '1.5k in · 200 out');
  assert.match(t.long, /^On your ChatGPT plan: .* 3 turns in this session\. No dollars/);
  assert.match(t.long, /weekly: 80% used/);
  assert.doesNotMatch(t.long + t.short, /\$/);
});

test('an agent\'s init says who answers and its models; the session view takes them; a state message carries its plan', () => {
  const ev = normEvent({ type: 'init', model: 'gpt-x', harness: 'codex', models: [{ id: 'gpt-x', name: 'GPT X' }, { id: '<script>', name: 'bad' }, { id: 'o3', name: '<b>' }] });
  assert.equal(ev?.kind, 'init');
  if (ev?.kind !== 'init') return;
  assert.equal(ev.init.harness, 'codex');
  assert.deepEqual(ev.init.models?.map((m) => m.id), ['gpt-x', 'o3']);
  const v = applyEvent(newView(S), ev);
  assert.equal(v.harness, 'codex');
  const m = normServerMsg(JSON.stringify({ type: 'session_state', session: S, state: 'idle', model: 'gpt-x', mode: 'default', harness: 'copilot', plan: { input: 1, output: 2, cached: 0, turns: 1, limits: [] } }));
  assert.equal(m?.kind === 'session_state' && m.harness, 'copilot');
  assert.deepEqual(m?.kind === 'session_state' && m.plan, { input: 1, output: 2, cached: 0, turns: 1, limits: [] });
});

test('the picker: a subscription that can start, and why one cannot', () => {
  const h = { id: 'codex' as const, name: 'Codex', provider: 'OpenAI', plan: 'your ChatGPT plan', installed: true, signed: 'yes' as const, allowed: true, accounts: [] };
  assert.deepEqual(harnessState(h), { ok: true, says: 'signed in' });
  assert.deepEqual(harnessState({ ...h, signed: 'unknown' }), { ok: true, says: 'sign-in not known here' });
  // (one that cannot start: why, as setuplinks.ts says it — its item goes where that is turned on)
  assert.deepEqual(harnessState({ ...h, signed: 'no' }), { ok: false, says: SETUP_LINKS['tool-signin'].says, reason: 'tool-signin' });
  assert.deepEqual(harnessState({ ...h, installed: false }), { ok: false, says: SETUP_LINKS['tool-left-out'].says, reason: 'tool-left-out' });
  assert.deepEqual(harnessState({ ...h, allowed: false }), { ok: false, says: SETUP_LINKS['claude-plan-off'].says, reason: 'claude-plan-off' });
  assert.match(harnessState({ ...h, allowed: false }).says, /Settings › Models & providers › Claude Code › Use my Claude plan/);
});

test('the picker: the subscriptions you can use shown, the ones to sign in to folded under one row (UX-06)', () => {
  const h = (id: 'claude' | 'codex' | 'copilot' | 'cursor' | 'grok' | 'gemini', signed: 'yes' | 'no' | 'unknown', more: { installed?: boolean; allowed?: boolean } = {}) =>
    ({ id, name: id, provider: id, plan: `your ${id} plan`, installed: more.installed ?? true, signed, allowed: more.allowed ?? true, accounts: [] });
  // the audit's stack: none signed in, Copilot's sign-in not known, Claude on your plan off
  const list = [h('claude', 'yes', { allowed: false }), h('codex', 'no'), h('copilot', 'unknown'), h('cursor', 'no'), h('grok', 'no', { installed: false }), h('gemini', 'no')];
  const a = answerers(list, 'bedrock');
  assert.deepEqual(a.ready.map((x) => x.id), ['copilot']);
  assert.deepEqual(a.signIn.map((x) => x.id), ['claude', 'codex', 'cursor', 'grok', 'gemini']);
  // the one answering now is always shown; one signed in is shown
  assert.deepEqual(answerers(list, 'codex').ready.map((x) => x.id), ['codex', 'copilot']);
  assert.deepEqual(answerers([h('codex', 'yes'), h('cursor', 'no')], 'bedrock'), { ready: [h('codex', 'yes')], signIn: [h('cursor', 'no')] });
  assert.deepEqual(answerers([], 'bedrock'), { ready: [], signIn: [] });
});

test('greyed items: every reason has a target, none dead — a setting of the portal or a sign-in; and how Settings is reached', () => {
  for (const [r, l] of Object.entries(SETUP_LINKS)) {
    assert.match(l.target, /^(setting:([A-Z][A-Z0-9_]{1,60}|\+[a-z-]{2,20})|signin:(terminal|chat))$/, r);
    assert.ok(l.says.length > 10 && l.says.length <= 300 && /Settings ›|terminal/.test(l.says), r);
    const t = setupTarget(r as SetupReason);
    assert.ok('setting' in t ? l.target === `setting:${t.setting}` : l.target === `signin:${t.signin}`, r);
  }
  // the ones this page gives
  for (const r of ['tool-left-out', 'claude-plan-off', 'tool-signin', 'auto-off', 'bypass-off', 'models-scope', 'terminal-remote-off', 'remote-preview', 'folder-read-only']) assert.ok(Object.hasOwn(SETUP_LINKS, r), r);
  // (framed: the reason alone goes to the portal — never a place; a tab of its own: the place's address)
  assert.deepEqual(settingsRoute('auto-off', 'http://devos-ade.localhost:80/x?y', true), { post: { type: 'bn-code-setup', reason: 'auto-off' }, to: 'http://devos-ade.localhost' });
  assert.deepEqual(settingsRoute('auto-off', 'https://p.example', false), { open: 'https://p.example/#settings/CODE_AUTO_MODE' });
  assert.deepEqual(settingsRoute('folder-read-only', 'https://p.example', false), { open: 'https://p.example/#settings/+project-folders' });
  assert.equal(settingsRoute('tool-signin', 'https://p.example', true), null, 'a sign-in: no Settings place');
  for (const origin of [null, 'javascript:alert(1)', 'not a url']) assert.equal(settingsRoute('auto-off', origin, true), null, String(origin));
});

test("the terminal panel's Open…: every choice acts on the button beside it, never on the menu's change", () => {
  const src = readFileSync(new URL('../src/components/Shell.tsx', import.meta.url), 'utf8');
  const menu = src.split('function ToolMenu(')[1].split('\nfunction ')[0];
  // (the change only keeps the choice: arrowing through a closed menu changes it on some systems)
  const change = /onChange=\{\(e\) => ([^\n]+)\}\n/.exec(menu.split('<select')[1])?.[1] ?? '';
  assert.equal(change, 'setChoice((e.currentTarget as HTMLSelectElement).value)');
  // the buttons act: Open (a launch) or Go to Settings (where it is turned on), each named for what it does
  const act = menu.split('const act = () => {')[1].split('\n  };')[0];
  assert.match(act, /goSetup\(s\.reason, s\.tool\)/);
  assert.match(act, /terminalLaunch\(add \? id\.slice\(4\) : id,/);
  assert.match(act, /add \? 'add' : 'open'/);
  assert.equal((menu.match(/onClick=\{act\}/g) ?? []).length, 2);
  assert.match(menu, /aria-label=\{`Go to \$\{SETUP_LINKS\[setup\.reason\]\.where\}`\}/);
  assert.match(menu, /aria-label=\{`Open \$\{named\(choice\)\} in the terminal`\}/);
});

test('a read-only project folder links where that is changed: the file tree, the Git panel, an open file, a gone project', () => {
  for (const [file, id] of [['FileTree', 'tree-read-only-setup'], ['GitPanel', 'git-read-only-setup'], ['EditorArea', 'file-read-only-setup'], ['Projects', 'project-gone-setup']]) {
    const src = readFileSync(new URL(`../src/components/${file}.tsx`, import.meta.url), 'utf8');
    const at = src.indexOf(`data-testid="${id}"`);
    assert.ok(at > 0, `${file}: ${id}`);
    assert.match(src.slice(at - 200, at + 400), /onClick=\{\(\) => goSetup\('folder-read-only'\)\}/, file);
  }
  assert.equal(SETUP_LINKS['folder-read-only'].target, 'setting:+project-folders');
});

test("WebSearch's result without a search backend links where one is set up (Settings › Models & providers › Web search)", () => {
  const src = readFileSync(new URL('../src/components/ToolCard.tsx', import.meta.url), 'utf8');
  const at = src.indexOf('data-testid="websearch-off"');
  assert.ok(at > 0, 'ToolCard: websearch-off');
  assert.match(src.slice(at, at + 500), /onClick=\{\(\) => goSetup\('websearch-off'\)\}/);
  assert.equal(SETUP_LINKS['websearch-off'].target, 'setting:WEBSEARCH_BACKEND');
  const re = new RegExp(/export const WEB_SEARCH_OFF = \/(.+)\/;/.exec(src)?.[1] ?? '^$');
  assert.ok(re.test("Web search isn't available for gpt-6-luna in DevOS ADE. Use WebFetch with a URL."));
  assert.ok(!re.test('Web search results for query: "x"'));
});

test('Claude on your plan: the models Claude Code reports for it; its four aliases when it reported none', () => {
  const m = (value: string, displayName: string) => ({ value, displayName, resolved: '', efforts: [] });
  assert.deepEqual(claudePlanModels([m('default', 'Default (recommended)'), m('sonnet[1m]', 'Sonnet (1M context)'), m('opus', ''), m('opus', 'again'), m('', 'x')]),
    [{ id: 'default', name: 'Default (recommended)' }, { id: 'sonnet[1m]', name: 'Sonnet (1M context)' }, { id: 'opus', name: 'opus' }]);
  assert.deepEqual(claudePlanModels([]).map((x) => x.id), ['default', 'opus', 'sonnet', 'haiku']);
});

test('the terminal menu: one entry per account (the first, then the others by name), and Add an account', () => {
  const a = normAnswers({ terminal: { here: true }, tools: [
    { id: 'claude', name: 'Claude', command: 'claude', plan: 'p', installed: true, signed_in: 'yes', kind_words: 'Max', first_name: 'max',
      accounts: [{ name: 'max', signed_in: 'yes', kind_words: 'Max' }, { name: 'work', signed_in: 'no', kind_words: '' }, { name: 'Bad/../x', signed_in: 'yes' }, { name: 'team-2', signed_in: 'yes', kind_words: 'Team' }] },
    { id: 'codex', name: 'Codex', command: 'codex', plan: 'p', installed: true, signed_in: 'yes', kind_words: '' }] });
  assert.deepEqual(a.tools[0].accounts.map((x) => [x.name, x.signedIn]), [['work', 'no'], ['team-2', 'yes']]);
  assert.equal(a.tools[0].firstName, 'max');
  assert.deepEqual([a.tools[1].firstName, a.tools[1].accounts], ['', []]);
  const menu = readFileSync(new URL('../src/components/Shell.tsx', import.meta.url), 'utf8');
  assert.match(menu, /value=\{`add:\$\{t\.id\}`\}/);
  assert.match(menu, /value=\{`\$\{t\.id\}:\$\{a\.name\}`\}/);
});

test("the portal's launch address: a tool, an account of it (the colon encoded, as the portal writes it) or add; nothing else", () => {
  const L = 'launch=1792760000-0123456789abcdef-0123456789abcdef0123456789abcdef';
  for (const ok of [`open=codex&${L}`, `open=codex%3Awork&${L}`, `open=codex:work&${L}`, `open=claude%3Ateam-2&dir=%2Fworkspace%2Fapp&${L}`, `add=grok&${L}`]) {
    assert.equal(launchUrlOk(`/.bn/terminal?${ok}`), true, ok);
  }
  for (const bad of [`open=codex%3A&${L}`, `open=codex%3AWork&${L}`, `open=codex%3A-x&${L}`, `open=codexwork&${L}x`, `open=codex%3Awork%3Aa&${L}`, `bad=codex&${L}`,
    `open=codex%3A${'a'.repeat(21)}&${L}`, `open=codex&launch=1`]) {
    assert.equal(launchUrlOk(`/.bn/terminal?${bad}`), false, bad);
  }
  assert.equal(launchUrlOk(`https://evil.example/.bn/terminal?open=codex&${L}`), false);
});

test('the message box names the tool that answers: Claude for Claude Code, else the tool\'s own name', () => {
  const s = { ...store.get(), harnesses: [{ id: 'grok', name: 'Grok' }, { id: 'copilot', name: 'GitHub Copilot' }, { id: 'codex', name: 'Codex' }] } as unknown as AppState;
  assert.equal(toolName('bedrock', s), 'Claude');
  assert.equal(toolName('claude', s), 'Claude');
  assert.equal(toolName('grok', s), 'Grok');
  assert.equal(toolName('copilot', s), 'GitHub Copilot');
  assert.equal(toolName('codex', s), 'Codex');
});
