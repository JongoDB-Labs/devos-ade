// Copilot CLI, Grok Build and Gemini CLI sessions started in the terminal (JON-1499), as Codex's are (codex-terminal.test.mjs):
// bn-coded's cli.sessions lists each tool's own record; the Code page's history shows them with their tool's tag in their project,
// opens one without starting the tool (its record as the page's events), and takes one up on resume — the page's own record (ref =
// the tool's own session id) from then on — through the same ACP start path as its own agent sessions (a stand-in agent), on the
// account it ran on. The merge shows a session once, never lets the sandbox name an id of the page's, never lists what Chat started or
// a folder that is not a project's, and a deleted one stays gone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createServer } from '../server/main.mjs';
import { Projects } from '../server/projects.mjs';
import { AgentStore } from '../server/agents/store.mjs';
import { derivedId } from '../server/agents/rollout.mjs';
import { copilotEvents, geminiEvents } from '../server/agents/history.mjs';
import { acpHistory } from '../server/agents/acp.mjs';
import { SandboxError } from '../server/spawn-client.mjs';
import { fakeQuery } from './fake-sdk.mjs';
import { fakeProc } from './fake-agent-proc.mjs';
import { tmp, stubDist } from './helpers.mjs';

const SECRET = 'ab'.repeat(16);
const NOW = 1_800_000_000_000;
const CLAUDE = crypto.randomUUID();
const row = (id, cwd, extra = {}) => ({ id, account: null, mtimeMs: NOW, size: 500, createdAt: '2026-11-28T10:00:00.000Z', cwd, firstPrompt: `in ${cwd}`, lastPrompt: 'last', ...extra });
const ID = { copilot: '7a1f0000-0000-4000-8000-000000000001', grok: '01984a00-0000-7000-8000-000000000001', gemini: '9b2e0000-0000-4000-8000-000000000001' };
// (one prompt of each: Gemini's first record is its own session context, which is not one)
const ONE = (tool) => (tool === 'gemini' ? RECORD.gemini.slice(1, 2) : RECORD[tool].slice(0, 1));
const idn = (tool, n) => ID[tool].replace(/1$/, String(n));
const idOf = (tool, account, thread) => derivedId(`${tool}-terminal:${account ?? ''}:${thread}`);

// each tool's record of one conversation: a prompt, a tool call with its result, an answer
const RECORD = {
  copilot: [
    { type: 'user.message', timestamp: 't', data: { content: 'List the <b>readme</b>' } },
    { type: 'assistant.message', timestamp: 't', data: { content: '', toolRequests: [{ toolCallId: 'call_1', name: 'view', arguments: { path: '/workspace/README.md' } }] } },
    { type: 'tool.execution_start', timestamp: 't', data: { toolCallId: 'call_1', toolName: 'view', arguments: { path: '/workspace/README.md' } } },
    { type: 'tool.execution_complete', timestamp: 't', data: { toolCallId: 'call_1', success: true, result: { content: 'readme\n' } } },
    { type: 'assistant.message', timestamp: 't', data: { content: 'It says readme.', toolRequests: [] } },
  ],
  grok: [
    { timestamp: 1, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'List the <b>readme</b>' } } },
    { timestamp: 1, update: { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'read_file', rawInput: { target_file: '/workspace/README.md' } } },
    { timestamp: 1, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', kind: 'read', title: 'Read `/workspace/README.md`', locations: [{ path: '/workspace/README.md' }], rawInput: { target_file: '/workspace/README.md' } } },
    { timestamp: 1, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '1→readme\n' } }] } },
    { timestamp: 1, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It says ' } } },
    { timestamp: 1, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'readme.' } } },
  ],
  gemini: [
    { id: 'u0', type: 'user', content: '<session_context>\nThis is the Gemini CLI.\n</session_context>' },
    { id: 'u1', type: 'user', content: 'List the <b>readme</b>' },
    { id: 'a1', type: 'gemini', content: 'It says readme.', model: 'gemini-2.5-flash', thoughts: [],
      toolCalls: [{ id: 't1', name: 'read_file', args: { file_path: '/workspace/README.md' }, status: 'success', result: 'readme\n' }] },
  ],
};
const TYPES = { copilot: ['user', 'tool_use', 'tool_result', 'text'], grok: ['user', 'tool_use', 'tool_result', 'text'], gemini: ['user', 'text', 'tool_use', 'tool_result'] };

const state = { scenario: 'remembers', rows: { copilot: [], grok: [], gemini: [], codex: [] }, loads: {}, claude: [], running: false };
const calls = [];
const answers = {
  'sessions.list': () => ({ result: { sessions: state.claude } }),
  'sessions.load': () => ({ result: { entries: [] } }),
  'codex.sessions': () => ({ result: { sessions: state.rows.codex } }),
  'cli.sessions': (req) => ({ result: { sessions: state.rows[req.tool] } }),
  'cli.load': (req) => ({ result: state.loads[`${req.tool}:${req.account ?? ''}:${req.id}`] ?? { entries: null } }),
  'cli.running': () => (state.running === 'old' ? Promise.reject(new SandboxError('unknown op', 'refused')) : { result: { running: state.running } }),
  'ws.sensitive': () => ({ result: { files: [] } }),
};
const call = async (req) => { calls.push(req); const a = answers[req.op]; if (!a) throw new SandboxError('unknown op', 'refused'); return a(req); };

let srv, base, dirs, store;
const spawns = [];
before(async () => {
  dirs = [tmp('bncts'), tmp('bnctsa')];
  const dist = stubDist('bnctsd');
  store = new AgentStore({ dir: dirs[1] });
  srv = createServer({ secret: SECRET, query: fakeQuery(), spawn: () => {}, call, distDir: dist, logger: () => {}, projects: new Projects({ dir: dirs[0] }), agentStore: store,
    spawnAgent: (o) => { spawns.push(o); return fakeProc('acp', state.scenario, o.tool); } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.server.address().port}`;
  fs.rmSync(dist, { recursive: true, force: true });
  process.env.FAKE_DEFAULT_MODES = '1';
});
after(() => {
  delete process.env.FAKE_DEFAULT_MODES;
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
const reset = () => { state.rows = { copilot: [], grok: [], gemini: [], codex: [] }; state.claude = []; state.running = false; };
const idle = async (id) => { const t0 = Date.now(); while (srv.mgr.get(id)?.state !== 'idle' && Date.now() - t0 < 6000) await new Promise((x) => setTimeout(x, 20)); assert.equal(srv.mgr.get(id)?.state, 'idle'); };

test('the history lists each tool\'s terminal sessions in their folder with that tool\'s tag; accounts, outside folders, Chat\'s and bad rows', async () => {
  reset();
  state.claude = [{ id: CLAUDE, mtimeMs: NOW - 5000, size: 1, cwd: '/workspace', firstPrompt: 'a Claude one', created: 1 }];
  for (const tool of ['copilot', 'grok', 'gemini']) {
    state.rows[tool] = [row(idn(tool, 1), '/workspace', { title: `${tool} named it` }), row(idn(tool, 2), '/workspace/app', { account: 'work', mtimeMs: NOW + 10 }),
      row(idn(tool, 3), '/elsewhere/proj'),                                         // (outside the workspace: not placed, not listed)
      row(idn(tool, 4), '/home/claude/.bn-chat/' + 'a'.repeat(32)),                  // (Chat's folder, should the sandbox send one)
      row('../escape', '/workspace'), row(idn(tool, 5), '/workspace', { account: '../x' }), { id: idn(tool, 6), cwd: 5 }, null];
  }
  const rows = await listed();
  for (const tool of ['copilot', 'grok', 'gemini']) {
    const mine = rows.filter((r) => r.harness === tool);
    assert.deepEqual(mine.map((r) => [r.id, r.account ?? null, r.cwd, r.title]), [[idOf(tool, 'work', idn(tool, 2)), 'work', '/workspace/app', 'in /workspace/app'], [idOf(tool, null, idn(tool, 1)), null, '/workspace', `${tool} named it`]], tool);
    assert.ok(mine.every((r) => r.id !== idn(tool, 1) && r.project && typeof r.modified === 'number'));
  }
  assert.ok(rows.some((r) => r.id === CLAUDE && r.harness === 'bedrock'));
  assert.equal(rows.filter((r) => ['copilot', 'grok', 'gemini'].includes(r.harness)).length, 6);
  // the tool's tag is its own: the same text in two tools' records is two rows, with different ids
  state.rows.copilot = [row('same-id', '/workspace')]; state.rows.grok = [row('same-id', '/workspace')];
  const same = (await listed()).filter((r) => r.harness === 'copilot' || r.harness === 'grok');
  assert.equal(new Set(same.map((r) => r.id)).size, 2);
});

test('a session of the page\'s own record is shown once, as the page\'s row; the sandbox cannot name an id of the page\'s', async () => {
  reset();
  for (const tool of ['copilot', 'grok', 'gemini']) {
    const mine = crypto.randomUUID();
    store.put(mine, { harness: tool, ref: idn(tool, 1), cwd: '/workspace', title: `the page's own ${tool}` });
    const taken = idOf(tool, null, idn(tool, 6));
    store.put(taken, { harness: 'codex', ref: 'x', cwd: '/workspace', title: 'codex\'s' });
    state.rows[tool] = [row(idn(tool, 1), '/workspace'), row(idn(tool, 6), '/workspace')];
    const rows = (await listed()).filter((r) => r.harness === tool);
    assert.deepEqual(rows.map((r) => [r.id, r.title]), [[mine, `the page's own ${tool}`]], 'the page\'s record only (a derived id of the page\'s own is not shadowed)');
    assert.equal((await listed()).filter((r) => r.id === taken).length, 1);
    store.remove(mine); store.remove(taken);
  }
});

for (const tool of ['copilot', 'grok', 'gemini']) {
  test(`${tool}: opening one shows the conversation as the page's events without starting the tool; pages of it; gone when the tool no longer has it`, async () => {
    reset();
    state.rows[tool] = [row(idn(tool, 1), '/workspace')];
    state.loads[`${tool}::${idn(tool, 1)}`] = { entries: RECORD[tool], truncated: false };
    const before = spawns.length;
    const r = await req('GET', `/api/sessions/${idOf(tool, null, idn(tool, 1))}/messages`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const ev = r.json.events;
    assert.deepEqual(ev.map((e) => e.type), TYPES[tool]);
    assert.equal(ev.find((e) => e.type === 'user').text, 'List the <b>readme</b>', 'what the person wrote, as text (never markup; the session context left out)');
    const use = ev.find((e) => e.type === 'tool_use'), res = ev.find((e) => e.type === 'tool_result');
    assert.deepEqual([use.name, use.input.file_path, res.id === use.id, res.is_error], ['Read', '/workspace/README.md', true, false]);
    assert.match(res.text, /readme/);
    assert.equal(ev.find((e) => e.type === 'text').text, 'It says readme.');
    assert.deepEqual([r.json.total, r.json.truncated, r.json.more], [4, false, false]);
    assert.equal(spawns.length, before, 'the tool was not started');
    assert.ok(calls.some((c) => c.op === 'cli.load' && c.tool === tool && c.id === idn(tool, 1) && !('account' in c)));
    const t = await req('GET', `/api/sessions/${idOf(tool, null, idn(tool, 1))}/messages?tail=2`);
    assert.deepEqual([t.json.events.length, t.json.more, t.json.offset], [2, true, 2]);
    state.loads[`${tool}::${idn(tool, 1)}`] = undefined;
    const gone = await req('GET', `/api/sessions/${idOf(tool, null, idn(tool, 1))}/messages`);
    assert.equal(gone.status, 404);
    assert.match(gone.json.error, new RegExp(`no such session \\(.* no longer has its record\\)`));
  });

  test(`${tool}: resume takes it up (its record: ref = the tool's session id, its account, its conversation) and starts the tool through ACP session/load on that id`, async () => {
    reset();
    const seen = tmp('bnctseen') + '/seen';
    Object.assign(process.env, { FAKE_SEEN: seen });
    state.rows[tool] = [row(idn(tool, 2), '/workspace', { account: 'work' })];
    state.loads[`${tool}:work:${idn(tool, 2)}`] = { entries: RECORD[tool], truncated: false };
    const id = idOf(tool, 'work', idn(tool, 2));
    await listed();
    const before = spawns.length;
    assert.equal((await req('POST', '/api/sessions', { resume: id, account: 'other' })).status, 409, 'another account than the one it ran on: refused');
    const r = await req('POST', '/api/sessions', { resume: id });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.id, r.json.existing], [id, false]);
    assert.equal(spawns.length, before + 1);
    assert.deepEqual([spawns.at(-1).tool, spawns.at(-1).account, spawns.at(-1).cwd, spawns.at(-1).mode], [tool, 'work', '/workspace', 'code']);
    const rec = store.get(id);
    assert.deepEqual([rec.harness, rec.account, rec.ref, rec.cwd], [tool, 'work', idn(tool, 2), '/workspace']);
    await idle(id);
    assert.equal(srv.mgr.get(id).ref, idn(tool, 2));
    assert.match(fs.readFileSync(seen, 'utf8'), new RegExp(`acp load ${idn(tool, 2)} in /workspace`));
    const h = await req('GET', `/api/sessions/${id}/messages`);
    assert.equal(h.json.events[0].text, 'List the <b>readme</b>');
    assert.equal(h.json.total, 4, 'the page\'s record of it: the conversation seeded from the tool\'s own');
    assert.equal((await listed()).filter((s) => s.id === id).length, 1);
    assert.equal(store.list().filter((a) => a.ref === idn(tool, 2)).length, 1);
    assert.deepEqual((await req('POST', '/api/sessions', { resume: id })).json, { id, existing: true });
    srv.mgr.get(id).close();
    store.remove(id);
  });

  test(`${tool}: a session the tool still runs in the Terminal is refused (409) before any record or process; an older sandbox, or none running: allowed`, async () => {
    reset();
    Object.assign(process.env, { FAKE_SEEN: tmp('bnctseen') + '/seen' });
    state.rows[tool] = [row(idn(tool, 3), '/workspace')];
    state.loads[`${tool}::${idn(tool, 3)}`] = { entries: ONE(tool) };
    const id = idOf(tool, null, idn(tool, 3));
    await listed();
    const spawned = spawns.length;
    state.running = true;
    const r = await req('POST', '/api/sessions', { resume: id });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /is still running this session in the Terminal: end it there, then continue it here/);
    assert.equal(store.get(id), null, 'no record made');
    assert.equal(spawns.length, spawned);
    assert.ok(calls.some((c) => c.op === 'cli.running' && c.tool === tool && c.id === idn(tool, 3)));
    state.running = 'old';
    const ok = await req('POST', '/api/sessions', { resume: id });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    await idle(id);
    srv.mgr.get(id).close();
    state.running = false;
    store.remove(id);
  });

  test(`${tool}: deleting is refused for a terminal session (the tool keeps it); once taken up and deleted it stays gone, also for a stale tab`, async () => {
    reset();
    state.rows[tool] = [row(idn(tool, 4), '/workspace')];
    state.loads[`${tool}::${idn(tool, 4)}`] = { entries: ONE(tool) };
    const id = idOf(tool, null, idn(tool, 4));
    await listed();
    const d = await req('POST', `/api/sessions/${id}/delete`, { confirm: id });
    assert.equal(d.status, 409);
    assert.match(d.json.error, /keeps this session/);
    assert.ok(!calls.some((c) => c.op === 'sessions.delete'));
    assert.equal((await req('POST', `/api/sessions/${id}/title`, { title: 'Mine' })).status, 200);
    assert.deepEqual([store.get(id).harness, store.get(id).ref, store.get(id).title], [tool, idn(tool, 4), 'Mine']);
    assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 200);
    assert.equal(store.get(id), null);
    assert.equal(store.isForgotten(null, idn(tool, 4), tool), true);
    assert.ok(!(await listed()).some((r) => r.id === id), 'not back as a terminal row');
    const spawned = spawns.length;
    assert.equal((await req('POST', `/api/sessions/${id}/title`, { title: 'Again' })).status, 404);
    assert.notEqual((await req('POST', '/api/sessions', { resume: id })).status, 200);
    assert.equal(store.get(id), null);
    assert.equal(spawns.length, spawned);
    assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 404);
    // a session the page started (its record): deleted, its terminal row does not come back either
    const mine = crypto.randomUUID();
    store.put(mine, { harness: tool, ref: idn(tool, 5), cwd: '/workspace', title: 'mine' });
    state.rows[tool] = [row(idn(tool, 5), '/workspace')];
    assert.equal((await req('POST', `/api/sessions/${mine}/delete`, { confirm: mine })).status, 200);
    assert.ok(!(await listed()).some((r) => r.harness === tool));
  });
}

test('a resume that fell back to a new session forgets the old one, so it is not listed as a second terminal session (Copilot)', async () => {
  reset();
  const tool = 'copilot';
  state.rows[tool] = [row(idn(tool, 7), '/workspace')];
  state.loads[`${tool}::${idn(tool, 7)}`] = { entries: RECORD[tool].slice(0, 1) };
  const id = idOf(tool, null, idn(tool, 7));
  await listed();
  state.scenario = 'ok';   // (a stand-in that has no such session: session/load fails, a new one is made)
  try {
    const r = await req('POST', '/api/sessions', { resume: id });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await idle(id);
  } finally { state.scenario = 'remembers'; }
  assert.notEqual(store.get(id).ref, idn(tool, 7), 'the record follows the new session');
  assert.equal(store.isForgotten(null, idn(tool, 7), tool), true);
  assert.equal((await listed()).filter((x) => x.id === id).length, 1);
  srv.mgr.get(id).close();
  assert.equal((await req('POST', `/api/sessions/${id}/delete`, { confirm: id })).status, 200);
  assert.ok(!(await listed()).some((x) => x.harness === tool));
});

test('a session whose folder is no longer added is read only: opened as history, never resumed (every tool)', async () => {
  const { makeApi } = await import('../server/api.mjs');
  const api = makeApi({ call: async (r) => answers[r.op](r), sessions: { list: () => [], get: () => null }, agentStore: new AgentStore({ dir: tmp('bnctsh') }),
    projects: { placer: () => () => 'ws', archivedIds: () => new Set(), shortTitles: () => null, list: () => [{ gone: true, root: '/home/me/old' }] } });
  reset();
  for (const tool of ['copilot', 'grok', 'gemini']) {
    state.rows[tool] = [row(idn(tool, 1), '/home/me/old/app')];
    state.loads[`${tool}::${idn(tool, 1)}`] = { entries: ONE(tool) };
  }
  const rows = (await api.listSessions('')).sessions;
  assert.deepEqual(rows.map((r) => [r.harness, r.gone]).sort(), [['copilot', true], ['gemini', true], ['grok', true]]);
  for (const r of rows) {
    assert.equal((await api.messages(r.id)).events.length, 1);
    await assert.rejects(() => api.adoptTerminal(r.id), (e) => e.status === 409 && /read only/.test(e.message));
  }
});

test('an older sandbox without cli.sessions: the list is the same as before, and nothing is logged as a failure', async () => {
  reset();
  const saved = answers['cli.sessions'];
  delete answers['cli.sessions'];
  try {
    state.rows.codex = [row('01984a00-0000-7000-8000-0000000000aa', '/workspace')];
    const rows = await listed();
    assert.deepEqual(rows.map((r) => r.harness), ['codex']);
  } finally { answers['cli.sessions'] = saved; }
});

// --- the readers of each tool's record ---
test('Copilot\'s reader: user, answer, reasoning, tool cards by their arguments (edit, create, command, read); checked, bounded, never markup', () => {
  const ev = copilotEvents([
    { type: 'user.message', data: { content: '  hello <script>  ' } }, { type: 'user.message', data: { content: '   ' } },
    { type: 'assistant.message', data: { content: 'x'.repeat(250000), reasoningText: 'thinking it over', toolRequests: [] } },
    { type: 'assistant.reasoning', data: { content: 'more thought' } },
    { type: 'tool.execution_start', data: { toolCallId: 'e/1', toolName: 'edit', arguments: { path: '/w/a.js', old_str: 'a', new_str: 'b' } } },
    { type: 'tool.execution_complete', data: { toolCallId: 'e/1', success: false, result: { content: 'no match' } } },
    { type: 'tool.execution_start', data: { toolCallId: 'c1', toolName: 'create', arguments: { path: '/w/new.txt', file_text: 'hi' } } },
    { type: 'tool.execution_start', data: { toolCallId: 'b1', toolName: 'bash', arguments: { command: 'ls -la', description: 'list' } } },
    { type: 'tool.execution_complete', data: { toolCallId: 'b1', success: true, result: { content: 'a\nb' } } },
    { type: 'tool.execution_start', data: { toolCallId: 'm1', toolName: 'mystery', arguments: 'not an object' } },
    { type: 'tool.execution_complete', data: { toolCallId: 'orphan', success: true, result: { content: 'no card' } } },
    { type: 'system.message', data: { content: 'SYSTEM PROMPT PLACEHOLDER' } }, { type: 'session.usage_record', data: {} }, null, 5, { data: 7 },
  ], 'seed');
  assert.deepEqual(ev.map((e) => e.type), ['user', 'thinking', 'text', 'thinking', 'tool_use', 'tool_result', 'tool_use', 'tool_use', 'tool_result', 'tool_use']);
  assert.equal(ev[0].text, 'hello <script>');
  assert.ok(ev[2].text.length < 201000 && ev[2].text.includes('more characters'));
  assert.deepEqual([ev[4].name, ev[4].input.old_string, ev[5].is_error, ev[6].name, ev[6].input.content, ev[7].name, ev[7].input.command, ev[8].is_error], ['Edit', 'a', true, 'Write', 'hi', 'Bash', 'ls -la', false]);
  assert.match(ev[9].name, /^Tool: mystery$/);
  assert.ok(ev[4].id.length > 20, 'a call id with a "/" is made one the page keys');
  assert.ok(!JSON.stringify(ev).includes('SYSTEM PROMPT PLACEHOLDER'));
  const many = Array.from({ length: 6000 }, (_, i) => ({ type: 'user.message', data: { content: `p${i}` } }));
  const a = copilotEvents(many, 's'), b = copilotEvents(many, 's');
  assert.equal(a.length, 5000);
  assert.deepEqual(a.slice(-2).map((e) => e.uuid), b.slice(-2).map((e) => e.uuid));
  assert.notEqual(a.at(-1).uuid, copilotEvents(many, 't').at(-1).uuid);
});

test('Gemini\'s reader: user, thoughts, answer, tool calls with their results (its own tool names as the page\'s cards); its context and slash commands are not prompts', () => {
  const ev = geminiEvents([
    { type: 'user', content: '<session_context>x</session_context>' }, { type: 'user', content: '/memory show' }, { type: 'user', content: '? help' }, { type: 'user', content: 'Run it' },
    { type: 'gemini', content: 'Running.', model: 'gemini-2.5-flash', thoughts: [{ subject: 'Plan', description: 'do it' }],
      toolCalls: [{ id: 's1', name: 'run_shell_command', args: { command: 'npm test' }, status: 'success', result: 'ok' },
        { id: 's2', name: 'replace', args: { file_path: '/w/a', old_string: 'a', new_string: 'b' }, status: 'error', result: 'failed' },
        { id: 's3', name: 'write_file', args: { file_path: '/w/b', content: 'hi' }, status: 'cancelled', result: '' },
        { id: 's4', name: 'save_memory', args: { fact: 'x' }, status: 'success', result: 'saved' }] },
    { type: 'info', content: 'notice' }, null, 5,
  ], 'seed');
  assert.deepEqual(ev.map((e) => e.type), ['user', 'thinking', 'text', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'tool_use', 'tool_result']);
  assert.deepEqual([ev[0].text, ev[1].text, ev[3].name, ev[3].input.command, ev[5].name, ev[5].input.new_string, ev[6].is_error, ev[7].name, ev[8].is_error, ev[9].name], ['Run it', 'Plan: do it', 'Bash', 'npm test', 'Edit', 'b', true, 'Write', true, 'Tool: save_memory']);
});

test('Grok\'s reader maps its session updates with the live ACP code: a prompt is a run of chunks, the message a run of chunks, a tool call and its update one card; nothing live runs', () => {
  const upd = (u) => ({ update: u });
  const ev = acpHistory('grok', [
    upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Run ' } }), upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'it' } }),
    upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }),
    upd({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'run', kind: 'execute', rawInput: { command: 'npm test' } }),
    upd({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'boom' } }] }),
    upd({ sessionUpdate: 'plan', entries: [{ content: 'step', status: 'pending' }] }),
    upd({ sessionUpdate: 'current_mode_update', currentModeId: 'yolo' }), upd({ sessionUpdate: 'available_commands_update', availableCommands: [] }),
    upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done ' } }), upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'now' } }),
    upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Second' } }), upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'last' } }),
    null, 5, { update: 7 },
  ], 'seed');
  assert.deepEqual(ev.map((e) => e.type), ['user', 'thinking', 'tool_use', 'tool_result', 'tool_use', 'text', 'user', 'text']);
  assert.deepEqual([ev[0].text, ev[2].name, ev[2].input.command, ev[3].is_error, ev[3].text, ev[4].name, ev[5].text, ev[6].text, ev[7].text], ['Run it', 'Bash', 'npm test', true, 'boom', 'TodoWrite', 'Done now', 'Second', 'last']);
  assert.equal(ev[0].uuid, acpHistory('grok', [upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'x' } })], 'seed')[0].uuid);
  assert.ok(!ev.some((e) => e.type === 'delta' || e.type === 'thinking_delta' || e.type === 'local'));
});

test('a deleted session is forgotten by tool: an old Codex entry (account:ref, as v0.81.0 kept it) still hides its session; a Copilot delete hides no other tool\'s session of the same id', () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR || '/tmp'}/forgot-`);
  try {
    const id = '0f6b2c52-4d6e-4a1b-8e0c-5a1f4b9d7c11';
    fs.writeFileSync(`${dir}/forgotten.json`, JSON.stringify([`:${id}`, `work:${id}`]));
    const s = new AgentStore({ dir });
    assert.equal(s.isForgotten(null, id), true, 'the old Codex key');
    assert.equal(s.isForgotten(null, id, 'codex'), true);
    assert.equal(s.isForgotten('work', id, 'codex'), true);
    for (const t of ['copilot', 'grok', 'gemini']) assert.equal(s.isForgotten(null, id, t), false, `${t} is not hidden by Codex's`);
    s.forgetThread(null, id, 'copilot');
    assert.equal(s.isForgotten(null, id, 'copilot'), true);
    assert.equal(s.isForgotten(null, id, 'grok'), false);
    assert.equal(s.isForgotten(null, id, 'gemini'), false);
    assert.equal(s.isForgotten('x', id, 'copilot'), false, 'the account is part of it');
    s.forgetThread(null, id, 'codex');
    assert.deepEqual(JSON.parse(fs.readFileSync(`${dir}/forgotten.json`, 'utf8')).filter((k) => k.endsWith(id)), [`:${id}`, `work:${id}`, `copilot::${id}`], 'Codex keeps its key and is not written twice');
    assert.equal(new AgentStore({ dir }).isForgotten(null, id, 'copilot'), true, 'after a restart');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
