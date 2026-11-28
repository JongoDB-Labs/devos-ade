// Codex sessions started in the terminal (JON-1063): bn-coded's codex.sessions lists Codex's own rollouts; the Code page's
// history shows them with the Codex tag in their project, opens one without starting Codex (its rollout as the page's
// events), and takes one up on resume — the page's own record (ref = the thread id) from then on — through the same
// start path as its own agent sessions (a stand-in app-server), on the account it ran on. The merge shows a thread once
// (a rollout of the page's own session is that session's), never lets the sandbox name an id of the page's, and never lists
// what Chat started or a folder that is not a project's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createServer } from '../server/main.mjs';
import { Projects } from '../server/projects.mjs';
import { AgentStore, MAX_FORGOTTEN } from '../server/agents/store.mjs';
import { derivedId, codexEvents, patchFiles } from '../server/agents/rollout.mjs';
import { SandboxError } from '../server/spawn-client.mjs';
import { fakeQuery } from './fake-sdk.mjs';
import { fakeProc } from './fake-agent-proc.mjs';
import { tmp, stubDist } from './helpers.mjs';

const SECRET = 'ab'.repeat(16);
const T1 = '01984a00-0000-7000-8000-000000000001', T2 = '01984a00-0000-7000-8000-000000000002', T3 = '01984a00-0000-7000-8000-000000000003';
const T4 = '01984a00-0000-7000-8000-000000000004', T5 = '01984a00-0000-7000-8000-000000000005', T6 = '01984a00-0000-7000-8000-000000000006';
const CLAUDE = crypto.randomUUID();
const NOW = 1_800_000_000_000;
const row = (id, cwd, extra = {}) => ({ id, account: null, mtimeMs: NOW, size: 500, createdAt: '2026-11-28T10:00:00.000Z', cwd, originator: 'codex_cli_rs', firstPrompt: `in ${cwd}`, lastPrompt: 'last', ...extra });
const msg = (role, type, text) => ({ type: 'response_item', timestamp: 't', payload: { type: 'message', role, content: [{ type, text }] } });
const item = (payload) => ({ type: 'response_item', timestamp: 't', payload });
const ROLLOUT = [
  msg('user', 'input_text', '<environment_context>\n  <cwd>/workspace</cwd>\n</environment_context>'),
  msg('user', 'input_text', 'Add a README <b>now</b>'),
  item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'plan it' }], content: null, encrypted_content: 'AAAA' }),
  item({ type: 'function_call', name: 'shell', call_id: 'call_1', arguments: JSON.stringify({ command: ['bash', '-lc', 'ls -la'], workdir: '/workspace' }) }),
  item({ type: 'function_call_output', call_id: 'call_1', output: JSON.stringify({ output: 'README.md\n', metadata: { exit_code: 0, duration_seconds: 0.1 } }) }),
  item({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'call_2', input: '*** Begin Patch\n*** Add File: README.md\n+# Title\n+Hello\n*** Update File: app.js\n@@\n-old\n+new\n*** End Patch' }),
  item({ type: 'custom_tool_call_output', call_id: 'call_2', output: 'Success. Updated the following files:\nA README.md\nM app.js' }),
  item({ type: 'function_call', name: 'shell', call_id: 'call_3', arguments: JSON.stringify({ command: 'false' }) }),
  item({ type: 'function_call_output', call_id: 'call_3', output: 'Exit code: 1\nWall time: 0.0 seconds\nOutput:\nboom' }),
  item({ type: 'function_call', name: 'update_plan', call_id: 'call_4', arguments: '{"plan":[]}' }),
  item({ type: 'function_call_output', call_id: 'call_4', output: 'Plan updated' }),
  msg('assistant', 'output_text', 'I added it.'),
];
const state = { codex: [], loads: {}, claude: [], running: false };
const calls = [];
const answers = {
  'sessions.list': () => ({ result: { sessions: state.claude } }),
  'sessions.load': () => ({ result: { entries: [] } }),
  'codex.sessions': () => ({ result: { sessions: state.codex } }),
  'codex.load': (req) => {
    const r = state.loads[`${req.account ?? ''}:${req.id}`];
    return { result: r ?? { entries: null } };
  },
  'codex.running': () => (state.running === 'old' ? Promise.reject(new SandboxError('unknown op', 'refused')) : { result: { running: state.running } }),
  'ws.sensitive': () => ({ result: { files: [] } }),
};
const call = async (req) => { calls.push(req); const a = answers[req.op]; if (!a) throw new SandboxError('unknown op', 'refused'); return a(req); };

let srv, base, dirs, store;
const spawns = [];
before(async () => {
  dirs = [tmp('bncxs'), tmp('bncxa')];
  const dist = stubDist('bncxd');
  store = new AgentStore({ dir: dirs[1] });
  srv = createServer({ secret: SECRET, query: fakeQuery(), spawn: () => {}, call, distDir: dist, logger: () => {}, projects: new Projects({ dir: dirs[0] }), agentStore: store,
    spawnAgent: (o) => { spawns.push(o); return fakeProc('codex', 'ok', 'codex'); } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.server.address().port}`;
  fs.rmSync(dist, { recursive: true, force: true });
});
after(() => {
  srv.mgr.closeAll();
  for (const c of srv.wss.clients) c.terminate();
  srv.wss.close(); srv.server.closeAllConnections?.(); srv.server.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
async function req(method, p, body) {
  const r = await fetch(base + p, { method, headers: { 'X-Bn-Code-Proxy': SECRET, ...(body !== undefined ? { 'Content-Type': 'application/json', Origin: base } : method !== 'GET' ? { Origin: base } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json };
}
const listed = async () => (await req('GET', '/api/sessions')).json.sessions;
const idOf = (account, thread) => derivedId(`codex-terminal:${account ?? ''}:${thread}`);

test('the history lists a terminal Codex session in its folder with the Codex tag; its account, outside folders, Chat\'s and bad rows', async () => {
  state.claude = [{ id: CLAUDE, mtimeMs: NOW - 5000, size: 1, cwd: '/workspace', firstPrompt: 'a Claude one', created: 1 }];
  state.codex = [row(T1, '/workspace'), row(T2, '/workspace/app', { account: 'work', mtimeMs: NOW + 10 }),
    row(T3, '/elsewhere/proj'),                                  // (a folder outside the workspace: not placed, not listed)
    row(T4, '/home/claude/.bn-chat/' + 'a'.repeat(32)),          // (a Chat conversation's folder, should the sandbox send one)
    row('not-a-thread', '/workspace'), row(T5, '/workspace', { account: '../x' }), { id: T6, cwd: 5 }, null];
  const rows = await listed();
  const codex = rows.filter((r) => r.harness === 'codex');
  assert.deepEqual(codex.map((r) => [r.id, r.account ?? null, r.cwd, r.title]), [[idOf('work', T2), 'work', '/workspace/app', 'in /workspace/app'], [idOf(null, T1), null, '/workspace', 'in /workspace']]);
  assert.ok(rows.some((r) => r.id === CLAUDE && r.harness === 'bedrock'));
  assert.ok(codex.every((r) => /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(r.id) && r.id !== T1 && r.id !== T2 && typeof r.modified === 'number' && r.project));
  // the search finds one by its words
  assert.deepEqual((await req('GET', '/api/sessions?q=%2Fworkspace%2Fapp')).json.sessions.map((s) => s.id), [idOf('work', T2)]);
});

test('a thread of the page\'s own record is shown once, as the page\'s row; the sandbox cannot name an id of the page\'s', async () => {
  const mine = crypto.randomUUID();
  store.put(mine, { harness: 'codex', ref: T1, cwd: '/workspace', title: 'the page\'s own' });
  // (a thread whose derived id the page's record has: the record's)
  const taken = idOf(null, T6);
  store.put(taken, { harness: 'copilot', ref: 'x', cwd: '/workspace', title: 'copilot\'s' });
  state.codex = [row(T1, '/workspace'), row(T6, '/workspace'), row(mine, '/workspace')];
  const rows = await listed();
  assert.deepEqual(rows.filter((r) => r.harness === 'codex').map((r) => [r.id, r.title]).sort(), [[mine, 'the page\'s own'], [idOf(null, mine), 'in /workspace']].sort());
  assert.equal(rows.filter((r) => r.id === taken).length, 1);
  assert.equal(rows.find((r) => r.id === taken).harness, 'copilot');
  assert.ok(!rows.some((r) => r.id === idOf(null, T1)), 'a thread the page\'s record names is not listed again');
  store.remove(mine); store.remove(taken);
});

test('opening one shows the conversation as the page\'s events, without starting Codex', async () => {
  state.codex = [row(T1, '/workspace')];
  state.loads[`:${T1}`] = { entries: ROLLOUT, truncated: false };
  const before = spawns.length;
  const r = await req('GET', `/api/sessions/${idOf(null, T1)}/messages`);
  assert.equal(r.status, 200);
  const ev = r.json.events;
  assert.deepEqual(ev.map((e) => e.type), ['user', 'thinking', 'tool_use', 'tool_result', 'tool_use', 'tool_use', 'tool_result', 'tool_result', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'text']);
  assert.equal(ev[0].text, 'Add a README <b>now</b>', 'what the person wrote, as text (never markup; the environment note left out)');
  assert.deepEqual([ev[2].name, ev[2].input.command, ev[3].text, ev[3].is_error], ['Bash', 'ls -la', 'README.md\n', false]);
  assert.deepEqual([ev[4].name, ev[4].input.file_path, ev[5].name, ev[5].input.file_path], ['Write', 'README.md', 'Edit', 'app.js']);
  assert.equal(ev[6].edit.created, true);
  assert.deepEqual(ev[7].edit.hunks[0].lines, ['-old', '+new']);
  assert.deepEqual([ev[8].input.command, ev[9].is_error, ev[9].text.includes('boom')], ['false', true, true]);
  assert.match(ev[10].name, /^Tool: update_plan$/);
  assert.equal(ev[12].text, 'I added it.');
  assert.deepEqual([r.json.total, r.json.truncated, r.json.more], [13, false, false]);
  assert.equal(spawns.length, before, 'Codex was not started');
  assert.ok(calls.some((c) => c.op === 'codex.load' && c.id === T1 && !('account' in c)));
  // pages of it, and a tail
  const t = await req('GET', `/api/sessions/${idOf(null, T1)}/messages?tail=2`);
  assert.deepEqual([t.json.events.length, t.json.more, t.json.offset], [2, true, 11]);
  // one the sandbox no longer has a rollout for: 404; an id the page never listed: as any other (no such transcript)
  state.loads[`:${T1}`] = undefined;
  assert.equal((await req('GET', `/api/sessions/${idOf(null, T1)}/messages`)).status, 404);
});

test('a Codex session of the terminal is renamed through the page\'s own record, and not deleted (Codex keeps it)', async () => {
  state.codex = [row(T3, '/workspace/app')];
  state.loads[`:${T3}`] = { entries: ROLLOUT.slice(1, 2) };
  const id = idOf(null, T3);
  await listed();
  const d = await req('POST', `/api/sessions/${id}/delete`, { confirm: id });
  assert.equal(d.status, 409);
  assert.match(d.json.error, /Codex keeps this session/);
  assert.ok(!calls.some((c) => c.op === 'sessions.delete'));
  const t = await req('POST', `/api/sessions/${id}/title`, { title: 'Mine' });
  assert.equal(t.status, 200);
  assert.equal(store.get(id).title, 'Mine');
  assert.equal(store.get(id).ref, T3);
  store.remove(id);
});

test('resume: the page takes it up (its record: ref = the thread id, its account, its conversation) and starts Codex on that thread through the app-server', async () => {
  const seen = tmp('bncxseen') + '/seen';
  Object.assign(process.env, { FAKE_THREAD: T2, FAKE_SEEN: seen });
  state.codex = [row(T2, '/workspace', { account: 'work' })];
  state.loads[`work:${T2}`] = { entries: ROLLOUT, truncated: false };
  const id = idOf('work', T2);
  await listed();
  const before = spawns.length;
  // (the page names another account than the one it ran on: refused, as for any session)
  const bad = await req('POST', '/api/sessions', { resume: id, account: 'other' });
  assert.equal(bad.status, 409);
  const r = await req('POST', '/api/sessions', { resume: id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.id, r.json.existing], [id, false]);
  assert.equal(spawns.length, before + 1);
  assert.deepEqual([spawns.at(-1).tool, spawns.at(-1).account, spawns.at(-1).cwd, spawns.at(-1).mode], ['codex', 'work', '/workspace', 'code']);
  const rec = store.get(id);
  assert.deepEqual([rec.harness, rec.account, rec.ref, rec.cwd], ['codex', 'work', T2, '/workspace']);
  const t0 = Date.now();
  while (srv.mgr.get(id)?.state !== 'idle' && Date.now() - t0 < 5000) await new Promise((x) => setTimeout(x, 20));
  assert.equal(srv.mgr.get(id).state, 'idle');
  assert.equal(srv.mgr.get(id).ref, T2);
  assert.match(fs.readFileSync(seen, 'utf8') || '', new RegExp(`codex resume ${T2} in /workspace`));
  // from then on the page's record has the conversation, and the row is the page's, shown once
  const h = await req('GET', `/api/sessions/${id}/messages`);
  assert.equal(h.json.events[0].text, 'Add a README <b>now</b>');
  assert.equal(h.json.total, 13, 'the page\'s record of it: the conversation seeded from the rollout');
  assert.equal((await listed()).filter((s) => s.id === id).length, 1);
  assert.equal(store.list().filter((a) => a.ref === T2).length, 1);
  // another prompt goes to that thread, and the same id again is the same open session
  assert.deepEqual((await req('POST', '/api/sessions', { resume: id })).json, { id, existing: true });
  srv.mgr.get(id).close();
});

test('a Codex session whose folder is no longer added is read only: opened as history, never resumed', async () => {
  const gone = new Projects({ dir: tmp('bncxg') });
  const { makeApi } = await import('../server/api.mjs');
  const calls2 = [];
  const api = makeApi({ call: async (r) => { calls2.push(r); return answers[r.op](r); }, sessions: { list: () => [], get: () => null }, agentStore: new AgentStore({ dir: tmp('bncxh') }),
    projects: { placer: () => () => 'ws', archivedIds: () => new Set(), shortTitles: () => null, list: () => [{ gone: true, root: '/home/me/old' }] } });
  void gone;
  state.claude = []; state.codex = [row(T4, '/home/me/old/app')];
  state.loads[`:${T4}`] = { entries: ROLLOUT.slice(1, 2) };
  const rows = (await api.listSessions('')).sessions;
  assert.deepEqual(rows.map((r) => [r.harness, r.gone, r.cwd]), [['codex', true, '/home/me/old/app']]);
  assert.equal((await api.messages(rows[0].id)).events.length, 1);
  await assert.rejects(() => api.adoptTerminalCodex(rows[0].id), (e) => e.status === 409 && /read only/.test(e.message));
});

test('the rollout reader: what Codex writes, as the page\'s events — bounded, checked, never markup', () => {
  // an old shell call, a local_shell_call, patches by function_call, a list of output items, a call without a result
  const ev = codexEvents([
    item({ type: 'local_shell_call', call_id: 'ls_1', status: 'completed', action: { type: 'exec', command: ['git', 'status'], working_directory: '/workspace' } }),
    item({ type: 'function_call_output', call_id: 'ls_1', output: [{ type: 'input_text', text: 'clean' }] }),
    item({ type: 'function_call', name: 'exec_command', call_id: 'e/1', arguments: '{"cmd":"npm test","workdir":"/workspace/app"}' }),
    item({ type: 'function_call_output', call_id: 'e/1', output: 'Exit code: 2\nOutput:\nfail' }),
    item({ type: 'function_call', name: 'apply_patch', call_id: 'p1', arguments: JSON.stringify({ input: '*** Begin Patch\n*** Delete File: old.txt\n*** End Patch' }) }),
    item({ type: 'function_call_output', call_id: 'p1', output: 'apply_patch verification failed: nope' }),
    item({ type: 'function_call', name: 'mystery', call_id: 'm1', arguments: 'not json' }),
    item({ type: 'function_call_output', call_id: 'unknown-call', output: 'orphan: no card' }),
    item({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'instructions' }] }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /workspace' }] }),
    item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(250000) }] }),
    { type: 'event_msg', payload: { type: 'user_message', message: 'not read' } }, null, 5, { payload: 7 },
  ], 'seed');
  assert.deepEqual(ev.map((e) => e.type), ['tool_use', 'tool_result', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'tool_use', 'text']);
  assert.deepEqual([ev[0].input.command, ev[1].text, ev[3].is_error, ev[4].name, ev[5].is_error], ['git status', 'clean', true, 'Edit', true]);
  assert.ok(ev[7].text.length < 201000 && ev[7].text.includes('more characters'));
  assert.equal(ev.find((e) => e.type === 'tool_use' && e.input.command === 'npm test').id.length > 20, true, 'a call id with a "/" is made one the page keys');
  assert.deepEqual(patchFiles('*** Add File: a\n+x\n*** Move to: b\n*** Update File: c\n x\n'), [{ kind: 'add', path: 'a', lines: ['+x'] }, { kind: 'update', path: 'c', lines: [' x'] }]);
  // at most the last events; the same prompts' ids each time it is read
  const many = Array.from({ length: 6000 }, (_, i) => msg('user', 'input_text', `p${i}`));
  const a = codexEvents(many, 's'), b = codexEvents(many, 's');
  assert.equal(a.length, 5000);
  assert.deepEqual(a.slice(-2).map((e) => e.uuid), b.slice(-2).map((e) => e.uuid));
  assert.notEqual(a.at(-1).uuid, codexEvents(many, 't').at(-1).uuid);
});

const T7 = '01984a00-0000-7000-8000-000000000007', T8 = '01984a00-0000-7000-8000-000000000008';

test('a deleted Codex session stays gone: its rollout stays in Codex\'s store, the page forgets the thread (also after a restart)', async () => {
  // a session the page started (its record, ref = T7): its rollout is listed by the sandbox too
  const mine = crypto.randomUUID();
  store.put(mine, { harness: 'codex', ref: T7, cwd: '/workspace', title: 'mine' });
  state.claude = []; state.codex = [row(T7, '/workspace')];
  assert.ok(!(await listed()).some((r) => r.id === idOf(null, T7)), 'one row at most: the page\'s');
  assert.equal((await req('POST', `/api/sessions/${mine}/delete`, { confirm: mine })).status, 200);
  assert.equal(store.get(mine), null);
  assert.ok(!(await listed()).some((r) => r.id === idOf(null, T7) || r.id === mine), 'not back as a Terminal row');
  // a restart: a fresh store over the same folder reads the file (mode 600), the listing leaves the thread out
  const f = `${dirs[1]}/forgotten.json`;
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), [`:${T7}`]);
  assert.equal(new AgentStore({ dir: dirs[1] }).isForgotten(null, T7), true);
  assert.equal(new AgentStore({ dir: dirs[1] }).isForgotten('work', T7), false, 'the account is part of it');
  assert.ok(!fs.readdirSync(dirs[1]).some((n) => n.startsWith('.forgotten-')), 'written whole: no temporary file left');
  // a Terminal row taken up (adopted) and then deleted: gone too, on its account
  state.codex = [row(T8, '/workspace', { account: 'work' })];
  state.loads[`work:${T8}`] = { entries: ROLLOUT.slice(1, 2) };
  const id = idOf('work', T8);
  await listed();
  assert.equal((await req('POST', `/api/sessions/${id}/title`, { title: 'Mine' })).status, 200);
  assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 200);
  assert.ok(!(await listed()).some((r) => r.id === id));
  assert.ok(!calls.some((c) => c.op === 'sessions.delete'), 'Codex\'s own file is never touched');
});

test('the forgotten threads are bounded: the newest MAX_FORGOTTEN', () => {
  const d = tmp('bncxf');
  const s = new AgentStore({ dir: d });
  const th = (i) => `01984a00-0000-7000-8000-${String(i).padStart(12, '0')}`;
  for (let i = 0; i < MAX_FORGOTTEN + 5; i++) s.forgetThread(null, th(i));
  assert.equal(s.isForgotten(null, th(0)), false);
  assert.equal(s.isForgotten(null, th(4)), false);
  assert.equal(s.isForgotten(null, th(5)), true);
  assert.equal(s.isForgotten(null, th(MAX_FORGOTTEN + 4)), true);
  const again = new AgentStore({ dir: d });
  assert.equal(again.loadForgotten().length, MAX_FORGOTTEN);
  s.forgetThread(null, 'bad ref with spaces');
  assert.equal(s.loadForgotten().length, MAX_FORGOTTEN);
  fs.rmSync(d, { recursive: true, force: true });
});

const T9 = '01984a00-0000-7000-8000-000000000009';
test('adopt, delete, then a stale tab renames, resumes or deletes the same id: nothing is made again', async () => {
  state.claude = []; state.codex = [row(T9, '/workspace')];
  state.loads[`:${T9}`] = { entries: ROLLOUT.slice(1, 2) };
  const id = idOf(null, T9);
  await listed();
  assert.equal((await req('POST', `/api/sessions/${id}/title`, { title: 'Mine' })).status, 200);   // (adopted)
  assert.equal(store.get(id).ref, T9);
  assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 200);
  assert.equal(store.get(id), null);
  // the sandbox still lists the rollout (Codex keeps it), and a tab still has the id
  const spawned = spawns.length;
  assert.equal((await req('POST', `/api/sessions/${id}/title`, { title: 'Again' })).status, 404);
  assert.equal(store.get(id), null, 'a rename does not make the record again');
  const r = await req('POST', '/api/sessions', { resume: id });
  assert.notEqual(r.status, 200);
  assert.equal(store.get(id), null, 'a resume does not make it again');
  assert.equal(spawns.length, spawned);
  assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 404, 'a second delete: no such session, not "Codex keeps it"');
  assert.ok(!(await listed()).some((x) => x.id === id));
});

const T10 = '01984a00-0000-7000-8000-00000000000a';
test('resume that falls back to a new thread: the old thread is forgotten, so its rollout is not a second Terminal row', async () => {
  const seen = tmp('bncxseen2') + '/seen';
  Object.assign(process.env, { FAKE_THREAD: T2, FAKE_SEEN: seen });   // (Codex has no rollout for T10: its resume fails, a new thread starts)
  state.claude = []; state.codex = [row(T10, '/workspace')];
  state.loads[`:${T10}`] = { entries: ROLLOUT.slice(1, 2) };
  const id = idOf(null, T10);
  await listed();
  const r = await req('POST', '/api/sessions', { resume: id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const t0 = Date.now();
  while (srv.mgr.get(id)?.state !== 'idle' && Date.now() - t0 < 5000) await new Promise((x) => setTimeout(x, 20));
  assert.notEqual(store.get(id).ref, T10, 'the record follows the new thread');
  assert.equal(store.isForgotten(null, T10), true);
  assert.equal((await listed()).filter((x) => x.id === id).length, 1);
  // deleted from the page: the old thread's rollout (Codex keeps it) does not come back as a Terminal row, nor does the new one
  srv.mgr.get(id).close();
  assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 200);
  assert.ok(!(await listed()).some((x) => x.id === id));
  assert.ok(!(await listed()).some((x) => x.harness === 'codex' && x.title === 'in /workspace' && x.id === idOf(null, T10)));
});

const T11 = '01984a00-0000-7000-8000-00000000000b';
test('a Codex still running a Terminal session in the Terminal: resuming it here is refused (409) before any record or process; an older sandbox, or none running: allowed', async () => {
  Object.assign(process.env, { FAKE_THREAD: T11, FAKE_SEEN: tmp('bncxseen3') + '/seen' });
  state.claude = []; state.codex = [row(T11, '/workspace')];
  state.loads[`:${T11}`] = { entries: ROLLOUT.slice(1, 2) };
  const id = idOf(null, T11);
  await listed();
  const spawned = spawns.length;
  state.running = true;
  const r = await req('POST', '/api/sessions', { resume: id });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /Codex is still running this session in the Terminal: end it there, then continue it here/);
  assert.equal(store.get(id), null, 'no record made');
  assert.equal(spawns.length, spawned);
  assert.ok(calls.some((c) => c.op === 'codex.running' && c.id === T11 && !('account' in c)));
  // (a rename only makes the page's own record: no second process, so it is not refused)
  assert.equal((await req('POST', `/api/sessions/${id}/title`, { title: 'Mine' })).status, 200);
  // the record's resume, too: the page's own record of it, closed here, is still run by the Terminal
  const again = await req('POST', '/api/sessions', { resume: id });
  assert.equal(again.status, 409);
  assert.equal(spawns.length, spawned);
  // an older sandbox (unknown op): allowed, as the other new ops degrade
  state.running = 'old';
  const ok = await req('POST', '/api/sessions', { resume: id });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const t0 = Date.now();
  while (srv.mgr.get(id)?.state !== 'idle' && Date.now() - t0 < 5000) await new Promise((x) => setTimeout(x, 20));
  srv.mgr.get(id).close();
  state.running = false;
});
