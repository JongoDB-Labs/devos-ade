// bn-coded's codex.sessions / codex.load (JON-1063): Codex's own rollouts (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl, the
// format of the Codex version the image pins) listed for the Code page's history and read one at a time. The sandbox's
// folder is untrusted: no link is followed, every bound holds, only sessions/ is read (never auth.json), and a thread is
// found by its id and account, never by a path from a request.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { tmp, talk, open, result, TERMINAL_DIR } from './helpers.mjs';

const ROOT = tmp('bncodex');
const WS = path.join(ROOT, 'ws'), HOME = path.join(ROOT, 'home'), SOCKDIR = path.join(ROOT, 'sock'), SUBS = path.join(HOME, '.subscriptions');
for (const d of [path.join(WS, 'app'), HOME, SUBS]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { BN_CODE_WORKSPACE: WS, BN_CODE_SOCK_DIR: SOCKDIR, BN_CODE_CHILDREN: path.join(ROOT, 'children'), HOME, BN_CODE_ROOTS: JSON.stringify([WS]),
  BN_CHAT_DIR: path.join(HOME, '.bn-chat') });
const coded = await import(path.join(TERMINAL_DIR, 'bin/bn-coded.mjs'));
let server;
const SOCK = path.join(SOCKDIR, 'coded.sock');
before(async () => { server = coded.start(); await new Promise((r) => (server.listening ? r() : server.once('listening', r))); });
after(() => { server.close(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const opts = { home: HOME, root: SUBS };
const list = (o = {}) => coded.codexSessions({ ...opts, ...o });
const uuid7 = () => { const h = crypto.randomBytes(16).toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
let ago = 0;
const home = (account) => (account ? path.join(SUBS, 'codex', account) : path.join(HOME, '.codex'));
const meta = (id, cwd, extra = {}) => ({ timestamp: '2026-11-28T10:00:00.000Z', type: 'session_meta',
  payload: { id, timestamp: '2026-11-28T10:00:00.000Z', cwd, originator: 'codex_cli_rs', cli_version: '0.164.0', source: 'cli', base_instructions: { text: 'x' }, ...extra } });
const said = (text) => ({ timestamp: '2026-11-28T10:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
const answered = (text) => ({ timestamp: '2026-11-28T10:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
// rollout({account, id, day, cwd, lines, ageS}) -> {id, file}: a rollout in the account's sessions folder
function rollout({ account = null, id = uuid7(), day = '2026/11/28', cwd = path.join(WS, 'app'), lines = null, ageS = ++ago, name = null } = {}) {
  const dir = path.join(home(account), 'sessions', day);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name ?? `rollout-${day.replace(/\//g, '-')}T10-00-00-${id}.jsonl`);
  fs.writeFileSync(file, `${(lines ?? [meta(id, cwd), said('Add a README'), answered('Done.')]).map((l) => JSON.stringify(l)).join('\n')}\n`);
  const t = new Date(Date.now() - ageS * 1000);
  fs.utimesSync(file, t, t);
  return { id, file };
}
const wipe = () => { fs.rmSync(path.join(HOME, '.codex'), { recursive: true, force: true }); fs.rmSync(path.join(SUBS, 'codex'), { recursive: true, force: true }); };

test('a rollout is listed with its thread id, folder, originator, first and last prompts; the newest first; the workspace\'s folders placed as Claude\'s rows are', () => {
  wipe();
  const a = rollout();
  fs.writeFileSync(a.file, `${[meta(a.id, path.join(WS, 'app')), said('<environment_context>x</environment_context>'), said('# AGENTS.md instructions for /x'), said('First prompt'), answered('ok'), said('Last prompt')].map((l) => JSON.stringify(l)).join('\n')}\n`);
  const b = rollout({ cwd: WS, ageS: 1000 });
  const rows = list();
  assert.deepEqual(rows.map((r) => r.id), [a.id, b.id]);
  assert.deepEqual([rows[0].account, rows[0].cwd, rows[0].originator, rows[0].firstPrompt, rows[0].lastPrompt, rows[0].createdAt, rows[0].outside],
    [null, path.join(WS, 'app'), 'codex_cli_rs', 'First prompt', 'Last prompt', '2026-11-28T10:00:00.000Z', undefined]);
  assert.equal(rows[1].cwd, WS);
  assert.ok(rows[0].mtimeMs > rows[1].mtimeMs && rows[0].size > 0);
});

test('a folder outside the workspace is listed as outside (read only); Chat\'s folders, sub-agents\' threads and a bad or missing session_meta are not listed', () => {
  wipe();
  const out = rollout({ cwd: '/elsewhere/project' });
  const chat = rollout({ cwd: path.join(HOME, '.bn-chat', 'a'.repeat(32)) });
  const sub = rollout({ lines: null, id: uuid7() });
  fs.writeFileSync(sub.file, `${JSON.stringify(meta(sub.id, path.join(WS, 'app'), { source: { subagent: { thread_spawn: { parent_thread_id: uuid7(), depth: 1 } } } }))}\n`);
  const child = rollout({ id: uuid7() });
  fs.writeFileSync(child.file, `${JSON.stringify(meta(child.id, path.join(WS, 'app'), { parent_thread_id: uuid7() }))}\n`);
  const noMeta = rollout({ lines: [said('no session_meta first'), answered('x')] });
  const wrongId = rollout({ lines: [meta(uuid7(), path.join(WS, 'app')), said('another thread\'s meta')] });
  const relative = rollout({ lines: [meta('x', 'relative/dir')] });
  const noCwd = rollout({ lines: [{ type: 'session_meta', payload: { id: 'x' } }] });
  const garbage = rollout({ lines: null });
  fs.writeFileSync(garbage.file, 'not json at all\n{"half":');
  const ok = rollout();
  const rows = list();
  assert.deepEqual(rows.map((r) => r.id).sort(), [out.id, ok.id].sort());
  assert.equal(rows.find((r) => r.id === out.id).outside, true);
  assert.equal(rows.find((r) => r.id === ok.id).outside, undefined);
  for (const x of [chat, sub, child, noMeta, wrongId, relative, noCwd, garbage]) assert.ok(!rows.some((r) => r.id === x.id));
});

test('two accounts: the first account\'s ~/.codex and each real folder of ~/.subscriptions/codex; names come from the folders there', () => {
  wipe();
  const first = rollout({ account: null });
  const work = rollout({ account: 'work' });
  const same = uuid7();
  rollout({ account: null, id: same, ageS: 500 });
  rollout({ account: 'work', id: same, ageS: 600 });
  rollout({ account: 'Bad_Name' });                                     // (not an account's name)
  fs.mkdirSync(path.join(SUBS, 'codex'), { recursive: true });
  fs.writeFileSync(path.join(SUBS, 'codex', 'afile'), 'x');             // (a file, not a folder)
  const rows = list();
  assert.deepEqual(rows.map((r) => [r.id, r.account]).sort(), [[first.id, null], [work.id, 'work'], [same, null], [same, 'work']].sort());
  assert.ok(!rows.some((r) => r.account === 'Bad_Name'));
});

test('no link is followed: a rollout, a day folder, sessions/, an account folder or ~/.codex that is a link is left out', () => {
  wipe();
  const real = rollout({ account: 'real' });
  const other = path.join(ROOT, 'other');
  const planted = (dir, id = uuid7()) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `rollout-2026-11-28T10-00-00-${id}.jsonl`); fs.writeFileSync(f, `${JSON.stringify(meta(id, path.join(WS, 'app')))}\n`); return { id, file: f }; };
  // a rollout file that is a link to a good one elsewhere
  const target = planted(path.join(other, 'a'));
  fs.mkdirSync(path.join(home('real'), 'sessions/2026/11/27'), { recursive: true });
  fs.symlinkSync(target.file, path.join(home('real'), 'sessions/2026/11/27', path.basename(target.file)));
  // a day folder, a month folder that are links to folders elsewhere
  const day = planted(path.join(other, 'b'));
  fs.symlinkSync(path.join(other, 'b'), path.join(home('real'), 'sessions/2026/11/26'));
  const mon = planted(path.join(other, 'c', '25'));
  fs.symlinkSync(path.join(other, 'c'), path.join(home('real'), 'sessions/2026/10'));
  // sessions/ itself, an account folder, and ~/.codex as links
  const s = planted(path.join(other, 'd', 'sessions', '2026/11/28'));
  fs.mkdirSync(path.join(SUBS, 'codex', 'linked-sessions'), { recursive: true });
  fs.symlinkSync(path.join(other, 'd', 'sessions'), path.join(SUBS, 'codex', 'linked-sessions', 'sessions'));
  const acct = planted(path.join(other, 'e', 'sessions', '2026/11/28'));
  fs.symlinkSync(path.join(other, 'e'), path.join(SUBS, 'codex', 'linked-account'));
  const dot = planted(path.join(other, 'f', 'sessions', '2026/11/28'));
  fs.symlinkSync(path.join(other, 'f'), path.join(HOME, '.codex'));
  const ids = list().map((r) => r.id);
  assert.deepEqual(ids, [real.id]);
  for (const x of [target, day, mon, s, acct, dot]) assert.ok(!ids.includes(x.id));
  // and a read finds none of them either
  assert.deepEqual(coded.codexLoad(target.id, 'real', opts), { entries: null });
  assert.deepEqual(coded.codexLoad(day.id, 'real', opts), { entries: null });
  assert.throws(() => coded.codexLoad(dot.id, null, opts), /no such account/);
  assert.throws(() => coded.codexLoad(acct.id, 'linked-account', opts), /no such account/);
  fs.rmSync(path.join(HOME, '.codex'), { force: true });
  fs.rmSync(other, { recursive: true, force: true });
});

test('what is not a rollout is not listed: other names, a .zst that is not zstd, a folder, a file of a year or day folder\'s level', () => {
  wipe();
  const ok = rollout();
  const dir = path.join(home(null), 'sessions/2026/11/28');
  const id = uuid7();
  for (const n of ['notes.jsonl', `rollout-${id}.jsonl`, `rollout-2026-11-28T10-00-00-${id}.jsonl.zst`, `rollout-2026-11-28T10-00-00-${id}.json`, `xrollout-2026-11-28T10-00-00-${id}.jsonl`, 'auth.json', `rollout-2026-11-28T10-00-00-NOT-A-UUID.jsonl`]) {
    fs.writeFileSync(path.join(dir, n), `${JSON.stringify(meta(id, path.join(WS, 'app')))}\n`);
  }
  fs.mkdirSync(path.join(dir, `rollout-2026-11-28T10-00-00-${uuid7()}.jsonl`));
  fs.writeFileSync(path.join(home(null), 'sessions/2026/11/rollout-2026-11-28T10-00-00-' + uuid7() + '.jsonl'), 'x');
  fs.mkdirSync(path.join(home(null), 'sessions/not-a-year/11/28'), { recursive: true });
  assert.deepEqual(list().map((r) => r.id), [ok.id]);
  // a reverted thread's second file (<thread>_<rollout>) is one thread, listed once
  const r2 = uuid7();
  fs.writeFileSync(path.join(dir, `rollout-2026-11-28T11-00-00-${ok.id}_${r2}.jsonl`), `${JSON.stringify(meta(ok.id, path.join(WS, 'app')))}\n${JSON.stringify(said('after the revert'))}\n`);
  assert.deepEqual(list().map((r) => r.id), [ok.id]);
});

test('bounded: date folders, files and rows looked at; 64 KiB read from each end of a file (a session_meta line longer than that is not listed)', () => {
  wipe();
  const days = ['2026/11/28', '2026/11/27', '2026/11/26', '2026/10/31', '2025/12/31'];
  const made = days.map((day, i) => [rollout({ day, ageS: 10 + i }), rollout({ day, ageS: 20 + i })]).flat();
  assert.equal(list().length, 10);
  assert.deepEqual(list({ dirs: 2 }).map((r) => r.id), [made[0], made[2], made[1], made[3]].map((r) => r.id));                       // (the newest two days)
  assert.equal(list({ files: 3 }).length, 3);
  assert.equal(list({ rows: 2 }).length, 2);
  assert.deepEqual(list({ rows: 2 }).map((r) => r.id), [made[0].id, made[2].id]);   // (the newest: day by day, then each by its time)
  // a long conversation: the first prompt from the head, the last from the tail; a prompt in the middle is never read
  const id = uuid7();
  const filler = Array.from({ length: 400 }, (_, i) => answered(`line ${i} ${'y'.repeat(600)}`));
  const long = rollout({ id, lines: [meta(id, path.join(WS, 'app')), said('The first'), ...filler.slice(0, 200), said('MIDDLE prompt'), ...filler.slice(200), said('The last')], ageS: 1 });
  const row = list().find((r) => r.id === id);
  assert.deepEqual([row.firstPrompt, row.lastPrompt], ['The first', 'The last']);
  assert.ok(row.size > 256 << 10);
  // (its text is cut at 500 characters)
  const wide = rollout({ lines: null, ageS: 0 });
  fs.writeFileSync(wide.file, `${[meta(wide.id, path.join(WS, 'app')), said('w'.repeat(3000))].map((l) => JSON.stringify(l)).join('\n')}\n`);
  assert.equal(list().find((r) => r.id === wide.id).firstPrompt.length, 500);
  // the session_meta line itself longer than the 64 KiB read of the head: not placed, so not listed
  const big = rollout({ lines: null, ageS: 0 });
  fs.writeFileSync(big.file, `${JSON.stringify(meta(big.id, path.join(WS, 'app'), { base_instructions: { text: 'z'.repeat(70 << 10) } }))}\n${JSON.stringify(said('hi'))}\n`);
  assert.ok(!list().some((r) => r.id === big.id));
});

test('only sessions/ is read: auth.json and the rest of CODEX_HOME are never opened, listed or answered', () => {
  wipe();
  const ok = rollout();
  const ok2 = rollout({ account: 'work' });
  const secret = `sk-secret-${crypto.randomBytes(8).toString('hex')}`;
  for (const a of [null, 'work']) {
    fs.writeFileSync(path.join(home(a), 'auth.json'), JSON.stringify({ OPENAI_API_KEY: secret, tokens: { refresh_token: secret } }));
    fs.writeFileSync(path.join(home(a), 'config.toml'), `token = "${secret}"\n`);
    fs.mkdirSync(path.join(home(a), 'history'), { recursive: true });
    fs.writeFileSync(path.join(home(a), 'history.jsonl'), `${secret}\n`);
  }
  const opened = [], listed = [];
  const orig = { openSync: fs.openSync, readFileSync: fs.readFileSync, readdirSync: fs.readdirSync };
  fs.openSync = (p, ...r) => { opened.push(String(p)); return orig.openSync(p, ...r); };
  fs.readFileSync = (p, ...r) => { opened.push(String(p)); return orig.readFileSync(p, ...r); };
  fs.readdirSync = (p, ...r) => { listed.push(String(p)); return orig.readdirSync(p, ...r); };
  let rows, loaded;
  try { rows = list(); loaded = [coded.codexLoad(ok.id, null, opts), coded.codexLoad(ok2.id, 'work', opts)]; } finally { Object.assign(fs, orig); }
  assert.deepEqual(rows.map((r) => r.id).sort(), [ok.id, ok2.id].sort());
  assert.ok(opened.length >= 4 && opened.every((p) => p.includes('/sessions/') && p.endsWith('.jsonl')), opened.join('\n'));
  assert.ok(listed.every((p) => /\/sessions(\/|$)/.test(p) || p.endsWith('/.subscriptions/codex')), listed.join('\n'));
  assert.ok(!JSON.stringify([rows, loaded]).includes(secret));
});

test('codex.load: one rollout by thread id and account, its response items only; a bad id, an unknown account or no such thread is refused or empty', () => {
  wipe();
  const id = uuid7();
  const call = { type: 'function_call', name: 'shell', arguments: '{"command":["bash","-lc","ls"]}', call_id: 'call_1' };
  rollout({ id, lines: [meta(id, path.join(WS, 'app')), { type: 'turn_context', payload: { cwd: '/x' } }, said('Hello'), { type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } },
    { timestamp: 't', type: 'response_item', payload: call }, answered('Bye')] });
  const r = coded.codexLoad(id, null, opts);
  assert.deepEqual(r.entries.map((e) => [e.type, e.payload.type]), [['response_item', 'message'], ['response_item', 'function_call'], ['response_item', 'message']]);
  assert.equal(r.entries[1].payload.call_id, 'call_1');
  assert.equal(r.truncated, false);
  assert.equal(r.cwd, path.join(WS, 'app'));
  assert.deepEqual(coded.codexLoad(uuid7(), null, opts), { entries: null });
  assert.throws(() => coded.codexLoad('../../etc/passwd', null, opts), /bad session id/);
  assert.throws(() => coded.codexLoad(id, '../x', opts), /no such account/);
  assert.throws(() => coded.codexLoad(id, 'nobody', opts), /no such account/);
  rollout({ account: 'work' });
  assert.deepEqual(coded.codexLoad(id, 'work', opts), { entries: null });   // (the thread is the first account's)
});

test('codex.load is bounded: the last 3 MiB of a long rollout, whole lines only, truncated says so', () => {
  wipe();
  const id = uuid7();
  const lines = [meta(id, path.join(WS, 'app')), said('the very first')];
  for (let i = 0; i < 80; i++) lines.push(answered(`answer ${i} ${'z'.repeat(60000)}`));
  rollout({ id, lines });
  const r = coded.codexLoad(id, null, opts);
  assert.equal(r.truncated, true);
  assert.ok(JSON.stringify(r.entries).length <= 3 << 20);
  assert.ok(r.entries.at(-1).payload.content[0].text.startsWith('answer 79 '));
  assert.ok(!r.entries.some((e) => e.payload.content?.[0]?.text === 'the very first'));
  assert.equal(r.cwd, undefined);
});

test('the ops: codex.sessions and codex.load over the socket, as the code container asks them (an account named by a request is checked against the folders)', async () => {
  wipe();
  const a = rollout(), w = rollout({ account: 'work' });
  const call = async (req) => result(await talk(SOCK, [open(req)]));
  const listed = (await call({ op: 'codex.sessions' })).sessions;
  assert.deepEqual(listed.map((r) => [r.id, r.account]).sort(), [[a.id, null], [w.id, 'work']].sort());
  assert.equal((await call({ op: 'codex.load', id: w.id, account: 'work' })).entries.length, 2);
  assert.match((await call({ op: 'codex.load', id: a.id, account: '../..' })).error, /no such account/);
  assert.match((await call({ op: 'codex.load', id: a.file })).error, /bad session id/);
});

// --- compressed rollouts (.jsonl.zst: what Codex makes of a rollout after a week) ---
// zrollout(...) -> a rollout written compressed, made here (never a checked-in binary)
function zrollout(o = {}) {
  const id = o.id ?? uuid7(), day = o.day ?? '2026/11/04';
  const { file } = rollout({ ...o, id, day });
  const zf = `${file}.zst`;
  fs.writeFileSync(zf, zlib.zstdCompressSync(fs.readFileSync(file)));
  fs.unlinkSync(file);
  const t = new Date(Date.now() - (o.ageS ?? ++ago) * 1000);
  fs.utimesSync(zf, t, t);
  return { id, file: zf };
}

test('a compressed rollout is listed and placed like a plain one (head only: its last prompt is the last of the head); opened like one', () => {
  wipe();
  const id = uuid7(), out = uuid7(), ch = uuid7();
  zrollout({ id, account: 'work', lines: [meta(id, path.join(WS, 'app')), said('<environment_context>x</environment_context>'), said('First prompt'), answered('ok'), said('Second prompt')] });
  zrollout({ id: out, cwd: '/elsewhere/project' });
  zrollout({ id: ch, cwd: path.join(HOME, '.bn-chat', 'a'.repeat(32)) });
  const plain = rollout({ ageS: 5000 });
  const rows = list();
  assert.deepEqual(rows.map((r) => r.id).sort(), [id, out, plain.id].sort(), 'Chat\'s not listed');
  const r = rows.find((x) => x.id === id);
  assert.deepEqual([r.account, r.cwd, r.originator, r.firstPrompt, r.lastPrompt, r.createdAt, r.outside], ['work', path.join(WS, 'app'), 'codex_cli_rs', 'First prompt', 'Second prompt', '2026-11-28T10:00:00.000Z', undefined]);
  assert.equal(rows.find((x) => x.id === out).outside, true);
  const o = coded.codexLoad(id, 'work', opts);
  return Promise.resolve(o).then((got) => {
    assert.deepEqual(got.entries.map((e) => [e.payload.role, e.payload.content[0].text]).slice(-2), [['assistant', 'ok'], ['user', 'Second prompt']]);
    assert.deepEqual([got.truncated, got.cwd], [false, path.join(WS, 'app')]);
  });
});

test('a compressed rollout: the head of a long one is enough to list it; opened, only the last 3 MiB of whole lines are kept', async () => {
  wipe();
  const id = uuid7();
  const lines = [meta(id, path.join(WS, 'app')), said('the very first')];
  for (let i = 0; i < 120; i++) lines.push(answered(`answer ${i} ${crypto.randomBytes(30000).toString('base64')}`));   // (about 5 MiB, hard to compress)
  zrollout({ id, lines });
  assert.equal(list()[0].firstPrompt, 'the very first');
  const r = await coded.codexLoad(id, null, opts);
  assert.equal(r.truncated, true);
  assert.ok(JSON.stringify(r.entries).length <= 3 << 20);
  assert.ok(r.entries.at(-1).payload.content[0].text.startsWith('answer 119 '));
  assert.ok(!r.entries.some((e) => e.payload.content?.[0]?.text === 'the very first'));
  assert.equal(r.cwd, undefined);
});

test('a compressed rollout that is a bomb, not zstd, cut or oversized is left out of the list and refused when opened; a link is not followed', async () => {
  wipe();
  const good = zrollout({});
  // a bomb: a few bytes that expand to far more than is read (listing: cut, nothing readable first: left out; opened: refused past the bound)
  const bomb = uuid7();
  const dir = path.dirname(good.file);
  const bombFile = path.join(dir, `rollout-2026-11-04T10-00-00-${bomb}.jsonl.zst`);
  fs.writeFileSync(bombFile, zlib.zstdCompressSync(Buffer.alloc(40 << 20, 0x20)));
  assert.ok(fs.statSync(bombFile).size < 4096);
  // not zstd, and zstd cut off inside its first block
  const junk = uuid7(), cut = uuid7();
  fs.writeFileSync(path.join(dir, `rollout-2026-11-04T10-00-00-${junk}.jsonl.zst`), `${JSON.stringify(meta(junk, path.join(WS, 'app')))}\n`);
  const full = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(meta(cut, path.join(WS, 'app')))}\n${'x'.repeat(300000)}`));
  fs.writeFileSync(path.join(dir, `rollout-2026-11-04T10-00-00-${cut}.jsonl.zst`), full.subarray(0, 12));
  // oversized: over 16 MiB (a sparse file)
  const big = uuid7();
  const bigFile = path.join(dir, `rollout-2026-11-04T10-00-00-${big}.jsonl.zst`);
  fs.writeFileSync(bigFile, zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(meta(big, path.join(WS, 'app')))}\n`)));
  fs.truncateSync(bigFile, (16 << 20) + 1);
  // a link to a good one elsewhere
  const link = uuid7(), other = path.join(ROOT, 'zother');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'x.zst'), zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(meta(link, path.join(WS, 'app')))}\n`)));
  fs.symlinkSync(path.join(other, 'x.zst'), path.join(dir, `rollout-2026-11-04T10-00-00-${link}.jsonl.zst`));
  assert.deepEqual(list().map((r) => r.id), [good.id]);
  // opened: the bomb is refused (the bound lowered for the test: the real one is 512 MiB), junk and a cut file are errors, big and the link are none
  await assert.rejects(async () => coded.codexLoad(bomb, null, { ...opts, outMax: 1 << 20 }), /cannot be opened: it expands to too much/);
  await assert.rejects(async () => coded.codexLoad(junk, null, opts), /cannot be opened/);
  assert.deepEqual(await coded.codexLoad(big, null, opts), { entries: null });
  assert.deepEqual(await coded.codexLoad(link, null, opts), { entries: null });
  fs.rmSync(other, { recursive: true, force: true });
});

test('the op over the socket opens a compressed rollout, and answers a refused one with an error (never hangs)', async () => {
  wipe();
  const z = zrollout({});
  const junk = uuid7();
  fs.writeFileSync(path.join(path.dirname(z.file), `rollout-2026-11-04T10-00-00-${junk}.jsonl.zst`), 'not zstd');
  const call = async (req) => result(await talk(SOCK, [open(req)]));
  assert.equal((await call({ op: 'codex.load', id: z.id })).entries.length, 2);
  assert.match((await call({ op: 'codex.load', id: junk })).error, /cannot be opened/);
  assert.deepEqual((await call({ op: 'codex.sessions' })).sessions.map((r) => r.id), [z.id]);
});

test('a compressed rollout is read through one descriptor with one owner: closed once, however many opens run at once', async () => {
  wipe();
  const a = zrollout({}), b = zrollout({});
  const opened = [], closed = [];
  const o = { openSync: fs.openSync, closeSync: fs.closeSync, close: fs.close };
  fs.openSync = (f, ...r) => { const fd = o.openSync(f, ...r); if (String(f).endsWith('.jsonl.zst')) opened.push(fd); return fd; };
  fs.closeSync = (fd, ...r) => { closed.push(fd); return o.closeSync(fd, ...r); };
  fs.close = (fd, ...r) => { closed.push(fd); return o.close(fd, ...r); };
  try {
    const got = await Promise.all([coded.codexLoad(a.id, null, opts), coded.codexLoad(b.id, null, opts)]);
    assert.deepEqual(got.map((g) => g.entries.length), [2, 2]);
    // a refused one too (a bomb), and one read after them
    await assert.rejects(async () => coded.codexLoad(a.id, null, { ...opts, outMax: 10 }), /cannot be opened/);
    await coded.codexLoad(b.id, null, opts);
  } finally { Object.assign(fs, o); }
  assert.ok(opened.length >= 4);
  for (const fd of new Set(opened)) assert.equal(closed.filter((c) => c === fd).length, opened.filter((c) => c === fd).length, `descriptor ${fd}: closed as often as opened`);
});

// --- codex.running: is a process of the sandbox holding the rollout open (a Codex still running it in the Terminal)? ---
test('codex.running: a process with the thread\'s rollout among its open files; not other files, not bn-coded\'s own children, not other users\'', () => {
  wipe();
  const a = rollout(), other = rollout({ account: 'work' });
  const proc = path.join(ROOT, 'proc');
  fs.rmSync(proc, { recursive: true, force: true });
  const mk = (pid, links) => { fs.mkdirSync(path.join(proc, String(pid), 'fd'), { recursive: true }); links.forEach((l, i) => fs.symlinkSync(l, path.join(proc, String(pid), 'fd', String(i + 3)))); };
  mk(100, ['/dev/null', other.file]);                       // (another thread's rollout, another account's)
  assert.deepEqual(coded.codexRunning(a.id, null, { ...opts, procDir: proc }), { running: false });
  mk(101, ['/dev/pts/0', a.file]);
  assert.deepEqual(coded.codexRunning(a.id, null, { ...opts, procDir: proc }), { running: true, pid: 101 });
  assert.deepEqual(coded.codexRunning(other.id, 'work', { ...opts, procDir: proc }), { running: true, pid: 100 });
  assert.equal(coded.codexRunning(other.id, null, { ...opts, procDir: proc }).running, false, 'its account is part of it');
  // the path the process holds may be a link to the rollout (compared as real paths)
  fs.rmSync(path.join(proc, '101'), { recursive: true });
  fs.symlinkSync(a.file, path.join(ROOT, 'viaLink'));
  mk(102, [path.join(ROOT, 'viaLink')]);
  assert.equal(coded.codexRunning(a.id, null, { ...opts, procDir: proc }).running, true);
  fs.rmSync(path.join(ROOT, 'viaLink'));
  // bn-coded's own children (the page's own Codex) do not count
  fs.mkdirSync(path.join(ROOT, 'children'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'children', '102'), '1');
  assert.equal(coded.codexRunning(a.id, null, { ...opts, procDir: proc }).running, false);
  fs.rmSync(path.join(ROOT, 'children', '102'));
  // only the sandbox user's own processes are looked at
  assert.equal(coded.codexRunning(a.id, null, { ...opts, procDir: proc, uid: process.getuid() + 1 }).running, false);
  // an unknown thread or account, a bad id; no /proc
  assert.deepEqual(coded.codexRunning(uuid7(), null, { ...opts, procDir: proc }), { running: false });
  assert.throws(() => coded.codexRunning('../x', null, opts), /bad session id/);
  assert.throws(() => coded.codexRunning(a.id, 'nobody', opts), /no such account/);
  assert.deepEqual(coded.codexRunning(a.id, null, { ...opts, procDir: path.join(ROOT, 'no-proc') }), { running: false, checked: false });
  fs.rmSync(proc, { recursive: true, force: true });
});

test('codex.running: a real process that has the rollout open (Linux), over the socket; none once it has ended', async (t) => {
  if (!fs.existsSync('/proc/self/fd')) return t.skip('needs /proc');
  wipe();
  const a = rollout();
  const { spawn } = await import('node:child_process');
  const child = spawn('/bin/sh', ['-c', `exec 3<"${a.file}"; echo up; read x`], { stdio: ['pipe', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  const call = async (req) => result(await talk(SOCK, [open(req)]));
  try { assert.equal((await call({ op: 'codex.running', id: a.id })).running, true); } finally { child.stdin.end(); await new Promise((r) => child.once('close', r)); }
  assert.equal((await call({ op: 'codex.running', id: a.id })).running, false);
  assert.match((await call({ op: 'codex.running', id: a.id, account: '../..' })).error, /no such account/);
});
