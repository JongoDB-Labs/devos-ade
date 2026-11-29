// bn-coded's cli.sessions / cli.load / cli.running (JON-1499): the sessions that GitHub Copilot CLI, Grok Build and Gemini CLI keep of
// their own (formats as the pinned tools write them: Copilot CLI 1.0.107 and 1.0.116, Grok Build 1.0.67, Gemini CLI 0.65.0), listed for the Code
// page's history and read one at a time. The sandbox's folder is untrusted: no link is followed, every bound holds, only the session
// files are read (never a login), and a session is found by its id and account, never by a path from a request. The fixtures are small
// records of each tool's own shape (no system prompt, no tool definitions).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tmp, talk, open, result, TERMINAL_DIR } from './helpers.mjs';

const ROOT = tmp('bncli');
const WS = path.join(ROOT, 'ws'), HOME = path.join(ROOT, 'home'), SOCKDIR = path.join(ROOT, 'sock'), SUBS = path.join(HOME, '.subscriptions');
for (const d of [path.join(WS, 'app'), HOME, SUBS]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { BN_CODE_WORKSPACE: WS, BN_CODE_SOCK_DIR: SOCKDIR, BN_CODE_CHILDREN: path.join(ROOT, 'children'), HOME, BN_CODE_ROOTS: JSON.stringify([WS]),
  BN_CHAT_DIR: path.join(HOME, '.bn-chat') });
for (const k of ['COPILOT_HOME', 'GROK_HOME', 'GEMINI_CLI_HOME']) delete process.env[k];
const coded = await import(path.join(TERMINAL_DIR, 'bin/bn-coded.mjs'));
let server;
const SOCK = path.join(SOCKDIR, 'coded.sock');
before(async () => { server = coded.start(); await new Promise((r) => (server.listening ? r() : server.once('listening', r))); });
after(() => { server.close(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const opts = { home: HOME, root: SUBS, env: {} };
const list = (tool, o = {}) => coded.cliSessions(tool, { ...opts, ...o });
const load = (tool, id, account = null, o = {}) => coded.cliLoad(tool, id, account, { ...opts, ...o });
const uuid = () => crypto.randomUUID();
const APP = path.join(WS, 'app');
let ago = 0;
const touch = (file, ageS) => { const t = new Date(Date.now() - ageS * 1000); fs.utimesSync(file, t, t); };
const jl = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
const wipe = () => {
  for (const d of ['.copilot', '.grok', '.gemini', '.subscriptions', '.bn-chat']) fs.rmSync(path.join(HOME, d), { recursive: true, force: true });
  fs.mkdirSync(SUBS, { recursive: true });
};
// where each tool keeps one account's sessions
const dirOf = (tool, account) => {
  const base = account ? path.join(SUBS, tool, account) : path.join(HOME, tool === 'copilot' ? '.copilot' : tool === 'grok' ? '.grok' : '.gemini');
  return path.join(account && tool === 'gemini' ? path.join(base, '.gemini') : base, tool === 'copilot' ? 'session-state' : tool === 'grok' ? 'sessions' : 'tmp');
};

// --- Copilot: session-state/<id>/workspace.yaml + events.jsonl ---
const cpStart = (id, cwd) => ({ type: 'session.start', data: { sessionId: id, version: 1, copilotVersion: '1.0.116', startTime: '2026-11-29T00:48:39.571Z', context: { cwd } }, timestamp: '2026-11-29T00:48:39.593Z' });
const cpUser = (text) => ({ type: 'user.message', data: { content: text, transformedContent: `<current_datetime>x</current_datetime>\n\n${text}`, messageId: 'm1' }, timestamp: '2026-11-29T00:48:39.655Z' });
const cpAnswer = (text, requests = []) => ({ type: 'assistant.message', data: { messageId: 'a1', content: text, toolRequests: requests, turnId: '0' }, timestamp: '2026-11-29T00:48:39.703Z' });
function copilot({ account = null, id = uuid(), cwd = APP, lines = null, yaml = null, ageS = ++ago, noEvents = false } = {}) {
  const dir = path.join(dirOf('copilot', account), id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'workspace.yaml'), yaml ?? `id: ${id}\ncwd: ${cwd}\nclient_name: github/cli\nname: Say hello\nuser_named: false\ncreated_at: 2026-11-29T00:48:39.571Z\nupdated_at: 2026-11-29T00:48:39.649Z\n`);
  const file = path.join(dir, 'events.jsonl');
  if (!noEvents) {
    fs.writeFileSync(file, jl(lines ?? [cpStart(id, cwd), { type: 'instruction.update', data: { content: 'x' } }, cpUser('Say hello'),
      { type: 'system.message', data: { role: 'system', content: 'SYSTEM PROMPT PLACEHOLDER' } }, cpAnswer('Hello there.')]));
    touch(file, ageS);
  }
  return { id, file, dir };
}
// --- Grok: sessions/<URL-encoded folder>/<id>/summary.json + updates.jsonl ---
const gkUser = (id, text) => ({ timestamp: 1795913320, method: 'session/update', params: { sessionId: id, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, _meta: { promptIndex: 0 } } } });
const gkText = (id, text) => ({ timestamp: 1795913321, method: 'session/update', params: { sessionId: id, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const gkX = (id) => ({ timestamp: 1795913322, method: '_x.ai/session/update', params: { sessionId: id, update: { sessionUpdate: 'turn_completed' } } });
function grok({ account = null, id = uuid(), cwd = APP, lines = null, summary = {}, ageS = ++ago, folderName = null } = {}) {
  const dir = path.join(dirOf('grok', account), folderName ?? encodeURIComponent(cwd), id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ info: { id, cwd }, session_summary: 'Say hello', created_at: '2026-11-29T00:48:40.047324578Z', generated_title: 'Say hello', session_kind: 'headless', ...summary }));
  const file = path.join(dir, 'updates.jsonl');
  fs.writeFileSync(file, jl(lines ?? [gkUser(id, 'Say hello'), gkText(id, 'Hello there.'), gkX(id)]));
  touch(file, ageS); touch(path.join(dir, 'summary.json'), ageS);
  return { id, file, dir };
}
// --- Gemini: tmp/<short id>/{.project_root, chats/session-*.jsonl} ---
const hash = (root) => crypto.createHash('sha256').update(root).digest('hex');
const gmUser = (text, id = uuid()) => ({ id, timestamp: '2026-11-29T00:49:49.072Z', type: 'user', content: [{ text }] });
const gmAnswer = (text, extra = {}, id = uuid()) => ({ id, timestamp: '2026-11-29T00:49:49.145Z', type: 'gemini', content: text, thoughts: [], tokens: { input: 10 }, model: 'gemini-2.5-flash', ...extra });
const CONTEXT = '<session_context>\nThis is the Gemini CLI.\n</session_context>';
function gemini({ account = null, id = uuid(), cwd = APP, short = null, lines = null, meta = {}, name = null, ageS = ++ago, root = true } = {}) {
  const sd = path.join(dirOf('gemini', account), short ?? `p${id.slice(0, 6)}`);
  fs.mkdirSync(path.join(sd, 'chats'), { recursive: true });
  if (root) fs.writeFileSync(path.join(sd, '.project_root'), cwd);
  const file = path.join(sd, 'chats', name ?? `session-2026-11-29T00-49-${id.slice(0, 8)}.jsonl`);
  fs.writeFileSync(file, jl(lines ?? [{ sessionId: id, projectHash: hash(cwd), startTime: '2026-11-29T00:49:49.052Z', lastUpdated: '2026-11-29T00:49:49.052Z', kind: 'main', ...meta },
    gmUser(CONTEXT), { $set: { lastUpdated: 'x' } }, gmUser('Say hello'), gmAnswer('Hello there.'), { $set: { lastUpdated: 'y' } }]));
  touch(file, ageS);
  return { id, file, sd };
}
const makers = { copilot, grok, gemini };

test('Copilot: listed with its id, folder, title, first and last prompts; a start with no conversation, another id inside, no folder or a system prompt-only file is not', () => {
  wipe();
  const a = copilot({ lines: [cpStart('x', APP), cpUser('First prompt'), cpAnswer('ok'), cpUser('Last prompt')] });
  // (its session.start names this folder's id)
  fs.writeFileSync(a.file, jl([cpStart(a.id, APP), cpUser('First prompt'), cpAnswer('ok'), cpUser('Last prompt')]));
  const out = copilot({ cwd: '/elsewhere/project', ageS: 1000 });
  copilot({ noEvents: true });                                                             // (workspace.yaml alone: no conversation)
  const wrong = copilot(); fs.writeFileSync(wrong.file, jl([cpStart(uuid(), APP), cpUser('another id')]));
  const bare = copilot(); fs.writeFileSync(bare.file, jl([cpStart(bare.id, APP), { type: 'system.message', data: { content: 'SYSTEM PROMPT PLACEHOLDER' } }]));
  const nocwd = copilot({ yaml: 'name: x\n', lines: [{ type: 'session.start', data: { sessionId: 'z' } }] });
  const rows = list('copilot');
  assert.deepEqual(rows.map((r) => r.id), [a.id, out.id]);
  assert.deepEqual([rows[0].account, rows[0].cwd, rows[0].firstPrompt, rows[0].lastPrompt, rows[0].title, rows[0].createdAt, rows[0].outside],
    [null, APP, 'First prompt', 'Last prompt', 'Say hello', '2026-11-29T00:48:39.571Z', undefined]);
  assert.equal(rows[1].outside, true);
  assert.ok(rows[0].mtimeMs > rows[1].mtimeMs && rows[0].size > 0);
  for (const x of [wrong, bare, nocwd]) assert.ok(!rows.some((r) => r.id === x.id));
  assert.ok(!JSON.stringify(rows).includes('SYSTEM PROMPT PLACEHOLDER'));
  // (a folder from session.start when workspace.yaml has none)
  const fallback = copilot({ yaml: `id: ${a.id}\n` });
  fs.writeFileSync(fallback.file, jl([cpStart(fallback.id, APP), cpUser('Via start')]));
  fs.writeFileSync(path.join(fallback.dir, 'workspace.yaml'), `id: ${fallback.id}\n`);
  assert.equal(list('copilot').find((r) => r.id === fallback.id).cwd, APP);
});

test('Grok: listed from summary.json (the folder it records, never the folder\'s name) and the prompts of updates.jsonl; its _x.ai lines, sub-agents and other ids are not', () => {
  wipe();
  const a = grok({ lines: [gkUser('x', 'First '), gkUser('x', 'prompt'), gkText('x', 'ok'), gkX('x'), gkUser('x', 'Last prompt')] });
  // a folder named for another place than the summary records: the summary's wins
  const misnamed = grok({ folderName: encodeURIComponent('/somewhere/else') });
  const out = grok({ cwd: '/elsewhere/project' });
  const sub = grok({ summary: { parent_session_id: uuid() } });
  const other = grok(); fs.writeFileSync(path.join(other.dir, 'summary.json'), JSON.stringify({ info: { id: uuid(), cwd: APP } }));
  const empty = grok({ lines: [gkText('x', 'no user prompt'), gkX('x')] });
  const bad = grok(); fs.writeFileSync(path.join(bad.dir, 'summary.json'), '{"half":');
  const rows = list('grok');
  assert.deepEqual(rows.map((r) => r.id).sort(), [a.id, misnamed.id, out.id].sort());
  const ra = rows.find((r) => r.id === a.id);
  assert.deepEqual([ra.account, ra.cwd, ra.firstPrompt, ra.lastPrompt, ra.title, ra.createdAt], [null, APP, 'First prompt', 'Last prompt', 'Say hello', '2026-11-29T00:48:40.047324578Z']);
  assert.equal(rows.find((r) => r.id === misnamed.id).cwd, APP);
  assert.equal(rows.find((r) => r.id === out.id).outside, true);
  for (const x of [sub, other, empty, bad]) assert.ok(!rows.some((r) => r.id === x.id));
});

test('Gemini: listed from its chat file and the folder of .project_root (checked against projectHash); its session context, slash commands, sub-agents and chats of an unplaced project are not', () => {
  wipe();
  const a = gemini({ lines: null });
  fs.writeFileSync(a.file, jl([{ sessionId: a.id, projectHash: hash(APP), startTime: '2026-11-29T00:49:49.052Z', kind: 'main' }, gmUser(CONTEXT), gmUser('/help'), gmUser('First prompt'),
    gmAnswer('ok'), { $set: { lastUpdated: 'z', summary: 'A title' } }, gmUser('Last prompt')]));
  const out = gemini({ cwd: '/elsewhere/project' });
  const sub = gemini({ meta: { kind: 'subagent' } });
  const wrongHash = gemini(); fs.writeFileSync(path.join(wrongHash.sd, '.project_root'), '/not/this/project');
  const noRoot = gemini({ root: false });
  const empty = gemini({ lines: [] }); fs.writeFileSync(empty.file, jl([{ sessionId: empty.id, projectHash: hash(APP) }, gmUser(CONTEXT), gmAnswer('hi')]));
  const rows = list('gemini');
  assert.deepEqual(rows.map((r) => r.id).sort(), [a.id, out.id].sort());
  const ra = rows.find((r) => r.id === a.id);
  assert.deepEqual([ra.account, ra.cwd, ra.firstPrompt, ra.lastPrompt, ra.title, ra.createdAt], [null, APP, 'First prompt', 'Last prompt', 'A title', '2026-11-29T00:49:49.052Z']);
  assert.equal(rows.find((r) => r.id === out.id).outside, true);
  for (const x of [sub, wrongHash, noRoot, empty]) assert.ok(!rows.some((r) => r.id === x.id));
  // a subagent's chat in chats/<parent>/ is not even looked at
  const nested = path.join(a.sd, 'chats', a.id);
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'session-sub.jsonl'), fs.readFileSync(a.file));
  assert.equal(list('gemini').filter((r) => r.id === a.id).length, 1);
  // a legacy whole-file chat (.json) is listed too
  const legacyId = uuid(), sd = path.join(dirOf('gemini', null), 'legacy');
  fs.mkdirSync(path.join(sd, 'chats'), { recursive: true });
  fs.writeFileSync(path.join(sd, '.project_root'), APP);
  fs.writeFileSync(path.join(sd, 'chats', 'session-2026-01-01T00-00-abcd1234.json'), JSON.stringify({ sessionId: legacyId, projectHash: hash(APP), startTime: 's', lastUpdated: 'l', messages: [gmUser(CONTEXT), gmUser('Old prompt'), gmAnswer('old')] }));
  assert.equal(list('gemini').find((r) => r.id === legacyId).firstPrompt, 'Old prompt');
  assert.equal(load('gemini', legacyId).entries.length, 3);
});

for (const tool of ['copilot', 'grok', 'gemini']) {
  test(`${tool}: Chat's folders are not listed; the first account and each real folder of ~/.subscriptions/${tool}; names come from the folders there; a session is read on its account`, () => {
    wipe();
    const make = makers[tool];
    const chat = make({ cwd: path.join(HOME, '.bn-chat', 'a'.repeat(32)) });
    const first = make({ account: null }), work = make({ account: 'work' });
    const same = uuid(); make({ account: null, id: same, ageS: 500 }); make({ account: 'work', id: same, ageS: 600 });
    make({ account: 'Bad_Name' });                                                // (not an account's name)
    fs.mkdirSync(path.join(SUBS, tool), { recursive: true });
    fs.writeFileSync(path.join(SUBS, tool, 'afile'), 'x');                          // (a file, not a folder)
    const rows = list(tool);
    assert.deepEqual(rows.map((r) => [r.id, r.account]).sort(), [[first.id, null], [work.id, 'work'], [same, null], [same, 'work']].sort());
    assert.ok(!rows.some((r) => r.id === chat.id));
    assert.equal(load(tool, work.id, 'work').entries.length > 0, true);
    assert.deepEqual(load(tool, work.id, null), { entries: null }, 'the session is the other account\'s');
    assert.throws(() => load(tool, first.id, 'nobody'), /no such account/);
    assert.throws(() => load(tool, first.id, '../x'), /no such account/);
    assert.throws(() => load(tool, '../../etc/passwd'), /bad session id/);
    assert.deepEqual(load(tool, uuid()), { entries: null });
    assert.throws(() => coded.cliSessions('claude', opts), /no such tool/);
  });

  test(`${tool}: the tool's own folder variable moves the first account's store`, () => {
    wipe();
    const make = makers[tool];
    const moved = path.join(ROOT, 'moved');
    fs.rmSync(moved, { recursive: true, force: true });
    const sub = tool === 'copilot' ? 'session-state' : tool === 'grok' ? 'sessions' : 'tmp';
    // (the variable's folder: Copilot's and Grok's own, Gemini's home which keeps .gemini in it)
    const target = tool === 'gemini' ? path.join(moved, '.gemini', sub) : path.join(moved, sub);
    const a = make({});
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(dirOf(tool, null), target);
    fs.rmSync(path.join(HOME, tool === 'copilot' ? '.copilot' : tool === 'grok' ? '.grok' : '.gemini'), { recursive: true, force: true });
    const env = { [tool === 'copilot' ? 'COPILOT_HOME' : tool === 'grok' ? 'GROK_HOME' : 'GEMINI_CLI_HOME']: moved };
    assert.deepEqual(list(tool).map((r) => r.id), []);
    assert.deepEqual(list(tool, { env }).map((r) => r.id), [a.id]);
    assert.deepEqual(list(tool, { env: { ...env, [Object.keys(env)[0]]: 'relative/dir' } }).map((r) => r.id), [], 'a variable that is not an absolute path is not used');
    fs.rmSync(moved, { recursive: true, force: true });
  });

  test(`${tool}: no link is followed — a session, its folder, the store or the tool's folder that is a link is left out`, () => {
    wipe();
    const make = makers[tool];
    const real = make({ account: 'real' });
    const other = path.join(ROOT, 'other');
    fs.rmSync(other, { recursive: true, force: true });
    // a session folder that is a link, a store that is a link, an account folder that is a link, the tool's own folder that is a link
    const planted = make({ account: 'planted' });
    const store = dirOf(tool, 'planted');
    const moved = path.join(other, 'a');
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.renameSync(store, moved);
    fs.symlinkSync(moved, store);
    const acct = make({ account: 'acctlink' });
    const accountFolder = path.join(SUBS, tool, 'acctlink');
    fs.renameSync(accountFolder, path.join(other, 'b'));
    fs.symlinkSync(path.join(other, 'b'), accountFolder);
    const dot = make({ account: null });
    const first = path.join(HOME, tool === 'copilot' ? '.copilot' : tool === 'grok' ? '.grok' : '.gemini');
    fs.renameSync(first, path.join(other, 'c'));
    fs.symlinkSync(path.join(other, 'c'), first);
    assert.deepEqual(list(tool).map((r) => r.id), [real.id]);
    for (const [x, acc] of [[planted, 'planted'], [acct, 'acctlink'], [dot, null]]) {
      let got;
      try { got = load(tool, x.id, acc); } catch (e) { got = /no such account/.test(e.message) ? 'refused' : 'other'; }
      assert.ok(got === 'refused' || (got && got.entries === null), `${tool} ${acc}: ${JSON.stringify(got)}`);
    }
    fs.rmSync(first, { force: true });
    fs.rmSync(other, { recursive: true, force: true });
  });
}

test('no link on the way below an account folder: a linked .gemini, a Grok folder per working folder or a Copilot session folder that is a link is left out', () => {
  wipe();
  const other = path.join(ROOT, 'other3');
  fs.rmSync(other, { recursive: true, force: true });
  fs.mkdirSync(other, { recursive: true });
  // Gemini: the account's .gemini is a link to a real store elsewhere
  const g = gemini({ account: 'linked' });
  const gem = path.join(SUBS, 'gemini', 'linked', '.gemini');
  fs.renameSync(gem, path.join(other, 'g'));
  fs.symlinkSync(path.join(other, 'g'), gem);
  const gok = gemini({ account: 'good' });
  assert.deepEqual(list('gemini').map((r) => r.id), [gok.id]);
  assert.throws(() => load('gemini', g.id, 'linked'), /no such account/);
  assert.deepEqual(load('gemini', gok.id, 'good') && 'ok', 'ok');
  // Grok: a cwd folder that is a link; Copilot: a session folder that is a link
  const gr = grok({ account: 'a' }), gr2 = grok({ account: 'a', cwd: path.join(WS, 'x') });
  const cwdDir = path.dirname(gr.dir);
  fs.renameSync(cwdDir, path.join(other, 'k'));
  fs.symlinkSync(path.join(other, 'k'), cwdDir);
  assert.deepEqual(list('grok').map((r) => r.id), [gr2.id]);
  const c = copilot({ account: 'a' }), c2 = copilot({ account: 'a' });
  fs.renameSync(c.dir, path.join(other, 'c'));
  fs.symlinkSync(path.join(other, 'c'), c.dir);
  assert.deepEqual(list('copilot').map((r) => r.id), [c2.id]);
  fs.rmSync(other, { recursive: true, force: true });
});

test('one call opens at most CLI_OPENED files over every account (accepted or not), the newest first; Copilot\'s folders are the newest by time, not the first in the folder\'s order', () => {
  wipe();
  // 3 accounts x 2 sessions, each pair different ages; 4 candidates opened (two files each) = the newest two of each ordering
  const mk = (acct, ageS) => copilot({ account: acct, ageS });
  const all = [mk(null, 10), mk('a', 20), mk('a', 30), mk('b', 40), mk('b', 50), mk('b', 60)];
  assert.equal(list('copilot').length, 6);
  assert.deepEqual(list('copilot', { opened: 6 }).map((r) => r.id), all.slice(0, 3).map((x) => x.id));
  assert.deepEqual(list('copilot', { opened: 2 }).map((r) => r.id), [all[0].id]);
  // a left-out candidate (no prompt) still counts
  wipe();
  const idl = uuid();
  const bare = copilot({ id: idl, lines: [cpStart(idl, APP)], ageS: 5 });
  const good = copilot({ ageS: 15 });
  assert.deepEqual(list('copilot', { opened: 2 }).map((r) => r.id), [], `${bare.id} used the only open`);
  assert.deepEqual(list('copilot', { opened: 4 }).map((r) => r.id), [good.id]);
  // Copilot: files caps the newest, whatever the order of the folder's own listing (ids are random)
  wipe();
  const many = Array.from({ length: 12 }, (_, i) => copilot({ ageS: 100 + i * 10 }));
  assert.deepEqual(list('copilot', { files: 3 }).map((r) => r.id), many.slice(0, 3).map((x) => x.id));
  for (const t of [['grok', grok], ['gemini', gemini]]) void t;
});

test('a link to a good file elsewhere in place of events.jsonl, summary.json, updates.jsonl, the chat file or .project_root is not read', () => {
  wipe();
  const other = path.join(ROOT, 'other2');
  fs.rmSync(other, { recursive: true, force: true });
  fs.mkdirSync(other, { recursive: true });
  const swap = (file, body = null) => { const t = path.join(other, path.basename(file) + crypto.randomBytes(3).toString('hex')); fs.writeFileSync(t, body ?? fs.readFileSync(file)); fs.rmSync(file); fs.symlinkSync(t, file); };
  const c = copilot(); swap(c.file);
  const g = grok(); swap(g.file);
  const gs = grok(); swap(path.join(gs.dir, 'summary.json'));
  const m = gemini(); swap(m.file);
  const mr = gemini(); swap(path.join(mr.sd, '.project_root'));
  assert.deepEqual([list('copilot'), list('grok'), list('gemini')], [[], [], []]);
  for (const [t, x] of [['copilot', c], ['grok', g], ['gemini', m]]) assert.deepEqual(load(t, x.id), { entries: null });
  fs.rmSync(other, { recursive: true, force: true });
});

test('bounded: folders, files and rows looked at; 64 KiB read from each end of a file; a bigger legacy chat or summary is not read', () => {
  wipe();
  const made = [copilot({ ageS: 10 }), copilot({ ageS: 20 }), copilot({ ageS: 30 }), copilot({ ageS: 40 })];
  assert.equal(list('copilot').length, 4);
  assert.deepEqual(list('copilot', { files: 2 }).map((r) => r.id), [made[0].id, made[1].id]);
  assert.equal(list('copilot', { rows: 3 }).length, 3);
  assert.deepEqual(list('copilot', { rows: 2 }).map((r) => r.id), [made[0].id, made[1].id]);
  // grok: the newest folders first (dirs), files overall; gemini the same
  wipe();
  const gs = [grok({ cwd: path.join(WS, 'a'), ageS: 10 }), grok({ cwd: path.join(WS, 'b'), ageS: 20 }), grok({ cwd: path.join(WS, 'c'), ageS: 30 })];
  assert.equal(list('grok').length, 3);
  assert.equal(list('grok', { dirs: 2 }).length, 2);
  assert.equal(list('grok', { files: 1 }).length, 1);
  void gs;
  wipe();
  gemini({ ageS: 10 }); gemini({ ageS: 20 }); gemini({ ageS: 30 });
  assert.equal(list('gemini', { dirs: 2 }).length, 2);
  assert.equal(list('gemini', { files: 2 }).length, 2);
  // a long conversation: the first prompt from the head, the last from the tail; a prompt in the middle is never read
  wipe();
  const id = uuid();
  const filler = Array.from({ length: 400 }, () => cpAnswer(`line ${'y'.repeat(600)}`));
  const long = copilot({ id, lines: [cpStart(id, APP), cpUser('The first'), ...filler.slice(0, 200), cpUser('MIDDLE prompt'), ...filler.slice(200), cpUser('The last')] });
  const row = list('copilot').find((r) => r.id === id);
  assert.deepEqual([row.firstPrompt, row.lastPrompt], ['The first', 'The last']);
  assert.ok(row.size > 256 << 10);
  void long;
  const wide = copilot(); fs.writeFileSync(wide.file, jl([cpStart(wide.id, APP), cpUser('w'.repeat(3000))]));
  assert.equal(list('copilot').find((r) => r.id === wide.id).firstPrompt.length, 500);
  // a summary.json over 64 KiB: not read, not listed
  wipe();
  const big = grok({ summary: { pad: 'z'.repeat(70 << 10) } });
  assert.ok(!list('grok').some((r) => r.id === big.id));
  // a legacy Gemini chat over 1 MiB: not listed
  wipe();
  const sd = path.join(dirOf('gemini', null), 'legacy');
  fs.mkdirSync(path.join(sd, 'chats'), { recursive: true });
  fs.writeFileSync(path.join(sd, '.project_root'), APP);
  const lid = uuid();
  fs.writeFileSync(path.join(sd, 'chats', 'session-big.json'), JSON.stringify({ sessionId: lid, projectHash: hash(APP), messages: [gmUser('hi'), gmAnswer('x'.repeat(1100000))] }));
  assert.ok(!list('gemini').some((r) => r.id === lid));
});

test('only the session files are read: logins and settings of each tool\'s folder are never opened, listed or answered', () => {
  wipe();
  const c = copilot(), g = grok(), m = gemini();
  const secret = `sk-secret-${crypto.randomBytes(8).toString('hex')}`;
  const plant = (dir, names) => { fs.mkdirSync(dir, { recursive: true }); for (const n of names) fs.writeFileSync(path.join(dir, n), `${secret}\n`); };
  plant(path.join(HOME, '.copilot'), ['config.json', 'settings.json', 'session-store.db']);
  plant(path.join(HOME, '.grok'), ['auth.json', 'config.toml', 'agent_id']);
  plant(path.join(HOME, '.gemini'), ['oauth_creds.json', 'settings.json', 'projects.json', 'google_accounts.json']);
  const opened = [];
  const orig = { openSync: fs.openSync, readFileSync: fs.readFileSync };
  fs.openSync = (p, ...r) => { opened.push(String(p)); return orig.openSync(p, ...r); };
  fs.readFileSync = (p, ...r) => { opened.push(String(p)); return orig.readFileSync(p, ...r); };
  let got;
  try { got = [list('copilot'), list('grok'), list('gemini'), load('copilot', c.id), load('grok', g.id), load('gemini', m.id)]; } finally { Object.assign(fs, orig); }
  assert.ok(opened.length >= 8);
  const allowed = /(\/session-state\/[0-9a-f-]{36}\/(events\.jsonl|workspace\.yaml)|\/\.grok\/sessions\/[^/]+\/[0-9a-f-]{36}\/(summary\.json|updates\.jsonl)|\/\.gemini\/tmp\/[^/]+\/(\.project_root|chats\/session-[^/]+\.jsonl))$/;
  assert.ok(opened.every((p) => allowed.test(p)), opened.filter((p) => !allowed.test(p)).join('\n'));
  assert.ok(!JSON.stringify(got).includes(secret));
});

test('cli.load: Copilot — user, assistant and tool records only, trimmed; its system prompt and usage are never in the answer', () => {
  wipe();
  const id = uuid();
  const req = [{ toolCallId: 'call_1', name: 'view', arguments: { path: `${APP}/README.md` }, type: 'function', intentionSummary: 'x' }];
  c1(id, req);
  function c1(i, r) {
    copilot({ id: i, lines: [cpStart(i, APP), { type: 'instruction.update', data: { content: 'i' } }, cpUser('LIST the readme'), { type: 'system.message', data: { role: 'system', content: 'SYSTEM PROMPT PLACEHOLDER' } },
      { type: 'session.usage_record', data: { usage: { inputTokens: 1 } } }, cpAnswer('', r),
      { type: 'tool.execution_start', data: { toolCallId: 'call_1', toolName: 'view', arguments: { path: `${APP}/README.md` }, turnId: '0' }, timestamp: 't' },
      { type: 'tool.execution_complete', data: { toolCallId: 'call_1', success: true, result: { content: 'readme\n', detailedContent: 'diff…' }, toolTelemetry: { properties: {} } }, timestamp: 't' },
      cpAnswer('Done.'), { type: 'session.shutdown', data: { accountingSnapshot: {} } }] });
  }
  const r = load('copilot', id);
  assert.deepEqual(r.entries.map((e) => e.type), ['user.message', 'assistant.message', 'tool.execution_start', 'tool.execution_complete', 'assistant.message']);
  assert.deepEqual(r.entries[1].data.toolRequests, [{ toolCallId: 'call_1', name: 'view', arguments: { path: `${APP}/README.md` } }]);
  assert.deepEqual(r.entries[3].data, { toolCallId: 'call_1', success: true, result: { content: 'readme\n' } });
  assert.equal(r.entries[0].data.content, 'LIST the readme');
  assert.ok(!('transformedContent' in r.entries[0].data));
  assert.ok(!JSON.stringify(r).includes('SYSTEM PROMPT PLACEHOLDER'));
  assert.equal(r.truncated, false);
});

test('cli.load: Grok — the session updates as sent (its _x.ai lines and _meta left out); Gemini — messages after $patch, $rewindTo and legacy $set records', () => {
  wipe();
  const gid = uuid();
  grok({ id: gid, lines: [gkUser(gid, 'LIST it'), { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'read_file', rawInput: { target_file: 'a' }, _meta: { big: 'x' } } } },
    gkX(gid), gkText(gid, 'Done')] });
  const g = load('grok', gid);
  assert.deepEqual(g.entries.map((e) => e.update.sessionUpdate), ['user_message_chunk', 'tool_call', 'agent_message_chunk']);
  assert.ok(!JSON.stringify(g).includes('_meta') && !JSON.stringify(g).includes('turn_completed'));
  const id = uuid(), u1 = gmUser('one', 'u1'), a1 = gmAnswer('first answer', { toolCalls: [{ id: 't1', name: 'read_file', args: { file_path: 'a' }, status: 'success', result: [{ functionResponse: { id: 't1', name: 'read_file', response: { output: 'file text' } } }], timestamp: 't' }] }, 'a1');
  gemini({ id, lines: [{ sessionId: id, projectHash: hash(APP), startTime: 's', kind: 'main' }, gmUser(CONTEXT, 'ctx'), u1, a1,
    { $patch: { updates: [{ id: 'a1', content: [{ text: 'patched answer' }] }] } }, gmUser('two', 'u2'), gmAnswer('second', {}, 'a2'),
    { $rewindTo: 'u2' }, gmUser('two again', 'u3'), gmAnswer('third', { thoughts: [{ subject: 'Plan', description: 'think', timestamp: 't' }] }, 'a3'),
    { id: 'info1', type: 'info', content: 'not a conversation', timestamp: 't' }] });
  const r = load('gemini', id);
  assert.deepEqual(r.entries.map((e) => [e.type, e.content]).filter((x) => x[0] === 'user').map((x) => x[1]), [CONTEXT, 'one', 'two again']);
  const a = r.entries.find((e) => e.id === 'a1');
  assert.equal(a.content, 'patched answer');
  assert.deepEqual(a.toolCalls, [{ id: 't1', name: 'read_file', args: { file_path: 'a' }, status: 'success', result: 'file text' }]);
  assert.ok(!r.entries.some((e) => e.id === 'a2' || e.id === 'info1'), 'a rewound message and a notice are not in it');
  assert.deepEqual(r.entries.at(-1).thoughts, [{ subject: 'Plan', description: 'think' }]);
  assert.equal(r.cwd, APP);
});

test('cli.load is bounded: the last 3 MiB of a long record, whole lines only, truncated says so', () => {
  wipe();
  const cid = uuid(), lines = [cpStart(cid, APP), cpUser('the very first')];
  for (let i = 0; i < 80; i++) lines.push(cpAnswer(`answer ${i} ${'z'.repeat(60000)}`));
  copilot({ id: cid, lines });
  const c = load('copilot', cid);
  assert.equal(c.truncated, true);
  assert.ok(JSON.stringify(c.entries).length <= 3 << 20);
  assert.ok(c.entries.at(-1).data.content.startsWith('answer 79 '));
  assert.ok(!c.entries.some((e) => e.data.content === 'the very first'));
  const gid = uuid(), glines = [gkUser(gid, 'the very first')];
  for (let i = 0; i < 80; i++) glines.push(gkText(gid, `answer ${i} ${'z'.repeat(60000)}`));
  grok({ id: gid, lines: glines });
  const g = load('grok', gid);
  assert.equal(g.truncated, true);
  assert.ok(JSON.stringify(g.entries).length <= 3 << 20);
  assert.ok(g.entries.at(-1).update.content.text.startsWith('answer 79 '));
  // one record over a quarter of a megabyte (a tool's output) is left out, never half of it
  const hid = uuid();
  grok({ id: hid, lines: [gkUser(hid, 'a'), { method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'x', rawOutput: 'q'.repeat(300000) } } }, gkText(hid, 'b')] });
  assert.deepEqual(load('grok', hid).entries.map((e) => e.update.sessionUpdate), ['user_message_chunk', 'agent_message_chunk']);
});

test('the ops over the socket: cli.sessions, cli.load and cli.running as the code container asks them; a tool or account that is not one is refused', async () => {
  wipe();
  const c = copilot(), w = copilot({ account: 'work' });
  const call = async (req) => result(await talk(SOCK, [open(req)]));
  assert.deepEqual((await call({ op: 'cli.sessions', tool: 'copilot' })).sessions.map((r) => [r.id, r.account]).sort(), [[c.id, null], [w.id, 'work']].sort());
  assert.equal((await call({ op: 'cli.load', tool: 'copilot', id: w.id, account: 'work' })).entries.length, 2);
  assert.match((await call({ op: 'cli.load', tool: 'copilot', id: c.id, account: '../..' })).error, /no such account/);
  assert.match((await call({ op: 'cli.load', tool: 'copilot', id: c.file })).error, /bad session id/);
  assert.match((await call({ op: 'cli.sessions', tool: 'claude' })).error, /no such tool/);
  assert.match((await call({ op: 'cli.sessions', tool: '../x' })).error, /no such tool/);
  assert.equal((await call({ op: 'cli.running', tool: 'gemini', id: uuid() })).checked, false);
});

// --- cli.running: is a process of the sandbox holding the session's files open (the tool still running it in the Terminal)? ---
test('cli.running: a process with a file of the session\'s folder open (Copilot\'s inuse hold, Grok\'s events); not other sessions\', not bn-coded\'s own children, not other users\'; Gemini is not told', () => {
  wipe();
  const c = copilot(), other = copilot({ account: 'work' }), g = grok(), m = gemini();
  const proc = path.join(ROOT, 'proc');
  fs.rmSync(proc, { recursive: true, force: true });
  const mk = (pid, links) => { fs.mkdirSync(path.join(proc, String(pid), 'fd'), { recursive: true }); links.forEach((l, i) => fs.symlinkSync(l, path.join(proc, String(pid), 'fd', String(i + 3)))); };
  const hold = path.join(c.dir, 'inuse.15.hold');
  fs.writeFileSync(hold, '');
  const grokEvents = path.join(g.dir, 'events.jsonl');
  fs.writeFileSync(grokEvents, '');
  mk(100, ['/dev/null', path.join(other.dir, 'events.jsonl')]);              // (another session's file, another account's)
  const o = { ...opts, procDir: proc };
  assert.deepEqual(coded.cliRunning('copilot', c.id, null, o), { running: false });
  mk(101, ['/dev/pts/0', hold]);
  mk(103, [grokEvents]);
  assert.deepEqual(coded.cliRunning('copilot', c.id, null, o), { running: true, pid: 101 });
  assert.deepEqual(coded.cliRunning('grok', g.id, null, o), { running: true, pid: 103 });
  assert.deepEqual(coded.cliRunning('copilot', other.id, 'work', o), { running: true, pid: 100 });
  assert.equal(coded.cliRunning('copilot', other.id, null, o).running, false, 'its account is part of it');
  // (the path a process holds may be a link to the file: compared as real paths)
  fs.rmSync(path.join(proc, '101'), { recursive: true });
  fs.symlinkSync(hold, path.join(ROOT, 'viaLink'));
  mk(102, [path.join(ROOT, 'viaLink')]);
  assert.equal(coded.cliRunning('copilot', c.id, null, o).running, true);
  fs.rmSync(path.join(ROOT, 'viaLink'));
  // bn-coded's own children (the page's own Copilot) do not count
  fs.mkdirSync(path.join(ROOT, 'children'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'children', '102'), '1');
  assert.equal(coded.cliRunning('copilot', c.id, null, o).running, false);
  fs.rmSync(path.join(ROOT, 'children', '102'));
  assert.equal(coded.cliRunning('copilot', c.id, null, { ...o, uid: process.getuid() + 1 }).running, false);
  assert.deepEqual(coded.cliRunning('copilot', uuid(), null, o), { running: false });
  assert.throws(() => coded.cliRunning('copilot', '../x', null, opts), /bad session id/);
  assert.throws(() => coded.cliRunning('copilot', c.id, 'nobody', opts), /no such account/);
  assert.deepEqual(coded.cliRunning('copilot', c.id, null, { ...o, procDir: path.join(ROOT, 'no-proc') }), { running: false, checked: false });
  // Gemini CLI keeps no file open between its writes: not told, whatever a process holds
  mk(104, [m.file]);
  assert.deepEqual(coded.cliRunning('gemini', m.id, null, o), { running: false, checked: false });
  fs.rmSync(proc, { recursive: true, force: true });
});

test('cli.running: a real process that has a file of the session\'s folder open (Linux), over the socket; none once it has ended', async (t) => {
  if (!fs.existsSync('/proc/self/fd')) return t.skip('needs /proc');
  wipe();
  const g = grok();
  const f = path.join(g.dir, 'events.jsonl');
  fs.writeFileSync(f, '');
  const { spawn } = await import('node:child_process');
  const child = spawn('/bin/sh', ['-c', `exec 3>>"${f}"; echo up; read x`], { stdio: ['pipe', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  const call = async (req) => result(await talk(SOCK, [open(req)]));
  try { assert.equal((await call({ op: 'cli.running', tool: 'grok', id: g.id })).running, true); } finally { child.stdin.end(); await new Promise((r) => child.once('close', r)); }
  assert.equal((await call({ op: 'cli.running', tool: 'grok', id: g.id })).running, false);
});
