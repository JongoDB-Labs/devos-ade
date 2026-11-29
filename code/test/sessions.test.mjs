// The session manager (sessions.mjs) with a stand-in SDK: options as the spike found them necessary, prompts with a
// human origin, events into the ring, permission prompts, one process per session, the cap, idle close and resume.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../server/sessions.mjs';
import { PermissionBroker } from '../server/broker.mjs';
import { fakeQuery } from './fake-sdk.mjs';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
function manager(opts = {}) {
  const queries = [], events = [], states = [], asked = [], sent = [];
  const fq = fakeQuery(sent);
  const broker = new PermissionBroker({ onAsk: (p) => asked.push(p) });
  const mgr = new SessionManager({ broker, spawn: () => { throw new Error('not used by the stand-in'); },
    query: (a) => { const q = fq(a); queries.push(q); return q; },
    onEvent: (s, seq, ev) => events.push([s.id, seq, ev]), onState: (s) => states.push([s.id, s.state]), ...opts });
  return { mgr, broker, queries, events, states, asked, sent };
}

test('a new session: the SDK options the spike settled on, a prompt with a human origin, its events', async () => {
  const { mgr, queries, events, sent } = manager();
  const { id, existing } = mgr.open({ model: 'claude-haiku-5-5', mode: 'acceptEdits', effort: 'low' });
  assert.equal(existing, false);
  const o = queries[0].options;
  assert.deepEqual(o.systemPrompt, { type: 'preset', preset: 'claude_code' });
  assert.deepEqual(o.env, {});
  assert.equal(o.permissionMode, 'acceptEdits');
  assert.deepEqual(o.settingSources, ['user', 'project', 'local']);
  assert.equal(o.includePartialMessages, true);
  assert.equal(o.sessionId, id); assert.equal(o.resume, undefined);
  assert.equal(o.model, 'claude-haiku-5-5'); assert.equal(o.effort, 'low');
  assert.equal(o.pathToClaudeCodeExecutable, '/usr/local/bin/claude');
  assert.equal(o.perTaskStopAffordance, undefined, 'without a per-task Stop, an interrupt ends background tasks (fail closed)');
  mgr.open({ taskStop: true });
  assert.equal(queries.at(-1).options.perTaskStopAffordance, true);
  assert.equal(typeof o.spawnClaudeCodeProcess, 'function');
  mgr.get(id).prompt({ text: 'hello', uuid: 'not-a-uuid' });
  await tick();
  assert.equal(sent[0].origin.kind, 'human');
  assert.equal(sent[0].message.content, 'hello');
  assert.match(sent[0].uuid, /^[0-9a-f-]{36}$/);
  assert.deepEqual(events.map(([, , ev]) => ev.type), ['user', 'init', 'delta', 'text', 'result']);
  assert.deepEqual(events.map(([, seq]) => seq), [1, 2, 3, 4, 5]);
  assert.equal(mgr.get(id).state, 'idle');
  const result = events.find(([, , ev]) => ev.type === 'result')[2];
  assert.deepEqual(Object.keys(result).sort(), ['consumed', 'duration', 'is_error', 'subtype', 'text', 'turns', 'type', 'usage'], 'the CLI\'s cost is not passed on');
  mgr.closeAll();
});

test('prompts: images checked, empty and oversized refused; set model/mode/effort reach the SDK', async () => {
  const { mgr, queries, sent } = manager();
  const s = mgr.get(mgr.open({}).id);
  assert.throws(() => s.prompt({ text: '' }), /empty/);
  assert.throws(() => s.prompt({ text: 'x'.repeat(200001) }), /too long/);
  assert.throws(() => s.prompt({ text: 'x', images: [{ media_type: 'image/svg+xml', data: 'AAAA' }] }), /bad image/);
  assert.throws(() => s.prompt({ text: 'x', images: [{ media_type: 'image/png', data: '<script>' }] }), /bad image/);
  assert.throws(() => s.prompt({ text: 'x', images: Array(5).fill({ media_type: 'image/png', data: 'AAAA' }) }), /at most 4/);
  s.prompt({ text: 'look', images: [{ media_type: 'image/png', data: 'iVBORw0KGgo=' }] });
  await tick();
  assert.deepEqual(sent[0].message.content, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }, { type: 'text', text: 'look' }]);
  await s.setModel('claude-sonnet-5-5'); await s.setMode('plan'); await s.setEffort('high');
  await assert.rejects(s.setModel('a b'), /bad model/);
  for (const alias of ['haiku', 'Sonnet', 'opus', 'opusplan', 'opus[1m]', 'default', 'best']) {
    await assert.rejects(s.setModel(alias), /in full/, alias);   // an alias lets Claude Code pick (Plan on Haiku → Sonnet)
    assert.throws(() => mgr.open({ model: alias }), /in full/, alias);
  }
  await assert.rejects(s.setMode('bypassPermissions', { confirmed: true }), /Bypass permissions is off/);
  await assert.rejects(s.setMode('auto'), (e) => e.status === 403 && /Auto mode is off/.test(e.message));   // (CODE_AUTO_MODE unset)
  await assert.rejects(s.setMode('dontAskx'), /bad mode/);
  await assert.rejects(s.setEffort('ultra'), /bad effort/);
  assert.deepEqual(queries[0].calls, [['applyFlagSettings', { disableAutoMode: 'disable' }],
    ['applyFlagSettings', { modelPicker: { options: [{ model: 'claude-sonnet-5-5' }] } }], ['setModel', 'claude-sonnet-5-5'],
    ['setPermissionMode', 'plan'], ['applyFlagSettings', { effortLevel: 'high' }]]);
  assert.deepEqual([s.model, s.mode, s.effort], ['claude-sonnet-5-5', 'plan', 'high']);
  mgr.closeAll();
});

test('open: bad values refused; resuming an open session returns it (never a second process); fork gets a new id', () => {
  const { mgr, queries } = manager();
  // (auto while CODE_AUTO_MODE is off: started in Manual instead, as Claude Code's own apps do — auto.test.mjs)
  for (const bad of [{ mode: 'bypassPermissions' }, { mode: 'manual' }, { model: '-rm' }, { resume: '../../etc' }, { effort: 'x' }, { fork: true }, { at: 'x', resume: undefined }]) {
    assert.throws(() => mgr.open(bad), undefined, JSON.stringify(bad));
  }
  const R = '3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8';
  assert.deepEqual(mgr.open({ resume: R }), { id: R, existing: false });
  assert.equal(queries.at(-1).options.resume, R);
  assert.deepEqual(mgr.open({ resume: R }), { id: R, existing: true });
  assert.equal(queries.length, 1);
  const f = mgr.open({ resume: R, fork: true, at: '00000000-0000-4000-8000-000000000001' });
  assert.notEqual(f.id, R);
  const o = queries.at(-1).options;
  assert.deepEqual([o.resume, o.forkSession, o.sessionId, o.resumeSessionAt], [R, true, f.id, '00000000-0000-4000-8000-000000000001']);
  mgr.closeAll();
});

test('at most 4 processes: the least recently used idle one makes room; busy or waiting ones never do', async () => {
  const { mgr, queries } = manager();
  const ids = [];
  for (let i = 0; i < 4; i++) { ids.push(mgr.open({}).id); await tick(2); }
  mgr.get(ids[1]).prompt({ text: 'ask:rm -rf x' });   // waits for a permission answer
  await tick();
  mgr.get(ids[0]).lastActive = 1;                      // the oldest idle one
  const fifth = mgr.open({}).id;
  assert.equal(mgr.get(ids[0]).open, false);
  assert.equal(mgr.get(ids[0]).state, 'ended');
  assert.ok(queries[0].calls.includes('close'));
  for (const id of [ids[1], ids[2], ids[3], fifth]) assert.equal(mgr.get(id).open, true);
  // all four now busy or waiting: refused
  for (const id of [ids[2], ids[3], fifth]) mgr.get(id).state = 'busy';
  assert.throws(() => mgr.open({}), /4 sessions are working/);
  mgr.closeAll();
});

test('idle close after 30 minutes, then a prompt resumes the same session', async () => {
  const { mgr, queries, events } = manager();
  const id = mgr.open({ model: 'claude-haiku-5-5' }).id;
  const s = mgr.get(id);
  s.prompt({ text: 'one' });
  await tick();
  mgr.sweepIdle(Date.now() + 29 * 60000);
  assert.equal(s.open, true);
  mgr.sweepIdle(Date.now() + 31 * 60000);
  assert.equal(s.open, false);
  assert.match(events.at(-1)[2].text, /idle minutes/);
  s.prompt({ text: 'two' });
  await tick();
  assert.equal(queries.length, 2);
  assert.equal(queries[1].options.resume, id);
  assert.equal(queries[1].options.sessionId, undefined);
  assert.equal(queries[1].options.model, 'claude-haiku-5-5');
  assert.equal(events.at(-2)[2].text, 'pong:two');
  mgr.closeAll();
});

test('permission: canUseTool waits for the page; the answer reaches Claude Code; closing the session denies', async () => {
  const { mgr, broker, asked, events } = manager();
  const id = mgr.open({}).id;
  mgr.get(id).prompt({ text: 'ask:touch a' });
  await tick();
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].session, asked[0].tool, asked[0].input], [id, 'Bash', { command: 'touch a' }]);
  assert.equal(mgr.get(id).info().pending, 1);
  broker.answer(asked[0].id, 'once');
  await tick();
  const result = events.find(([, , ev]) => ev.type === 'tool_result');
  assert.deepEqual(JSON.parse(result[2].text), { behavior: 'allow', updatedInput: { command: 'touch a' } });
  mgr.get(id).prompt({ text: 'ask:touch b' });
  await tick();
  mgr.get(id).close();
  assert.equal(broker.count, 0);
  mgr.closeAll();
});

test('commands etc. need a running process; interrupt reaches the SDK', async () => {
  const { mgr, queries } = manager();
  const s = mgr.get(mgr.open({}).id);
  await s.interrupt();
  assert.deepEqual(queries[0].calls, [['applyFlagSettings', { disableAutoMode: 'disable' }], 'interrupt']);
  s.close();
  assert.throws(() => s.need(), /no running process/);
  mgr.closeAll();
});

test('a session without a transcript is never --resumed: it starts with its id until its first prompt (I3)', async () => {
  const { mgr, queries } = manager();
  const s = mgr.get(mgr.open({ model: 'claude-haiku-5-5' }).id);
  assert.equal(s.hasTranscript, false);
  s.close();
  mgr.open({ resume: s.id });   // reopened before any prompt (a page revived it)
  assert.deepEqual([queries.at(-1).options.sessionId, queries.at(-1).options.resume], [s.id, undefined]);
  s.prompt({ text: 'first' });
  await tick();
  assert.equal(s.hasTranscript, true);
  s.close();
  s.prompt({ text: 'second' });   // resumes: now there is a transcript
  assert.deepEqual([queries.at(-1).options.sessionId, queries.at(-1).options.resume], [undefined, s.id]);
  // resuming an id this backend does not know: Claude Code's transcript is assumed
  const R = '3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8';
  mgr.open({ resume: R });
  assert.equal(queries.at(-1).options.resume, R);
  // fork at a message: resume + fork + resumeSessionAt, a new id
  const f = mgr.open({ resume: R, fork: true, at: '00000000-0000-4000-8000-000000000002' });
  const o = queries.at(-1).options;
  assert.deepEqual([o.resume, o.forkSession, o.sessionId, o.resumeSessionAt], [R, true, f.id, '00000000-0000-4000-8000-000000000002']);
  assert.equal(mgr.get(f.id).hasTranscript, true);
  mgr.closeAll();
});

test('epoch: every process of a session has its own (a page tells a restart from a stale count)', async () => {
  const { mgr } = manager();
  const s = mgr.get(mgr.open({}).id);
  const e1 = s.epoch;
  assert.match(e1, /^[0-9a-f]{8}$/);
  s.close();
  s.prompt({ text: 'again' });
  assert.notEqual(s.epoch, e1);
  assert.equal(s.ring.first, 1);
  mgr.closeAll();
});

test('switches on a session without a process are kept for its next start; Claude Code\'s own mode changes are followed', async () => {
  const { mgr, queries } = manager();
  const s = mgr.get(mgr.open({ model: 'claude-haiku-5-5' }).id);
  s.close();
  await s.setModel('claude-sonnet-5-5'); await s.setMode('plan'); await s.setEffort('high');
  assert.deepEqual([s.model, s.mode, s.effort], ['claude-sonnet-5-5', 'plan', 'high']);
  s.prompt({ text: 'hi' });
  const o = queries.at(-1).options;
  assert.deepEqual([o.model, o.permissionMode, o.effort], ['claude-sonnet-5-5', 'plan', 'high']);
  await tick();
  s.prompt({ text: 'mode:acceptEdits' });   // e.g. a plan approved with "accept edits"
  await tick();
  assert.equal(s.mode, 'acceptEdits');
  mgr.closeAll();
});

test('a new conversation (conversation_reset): after the turn the old process ends, a session for the new id takes over', async () => {
  const resets = [], exists = [];
  const { mgr, queries, events } = manager({ onReset: (a, b) => resets.push([a.id, b.id]), transcriptExists: async (id) => { exists.push(id); return false; } });
  const s = mgr.get(mgr.open({ model: 'claude-haiku-5-5', mode: 'acceptEdits', taskStop: true }).id);
  const N = '00000000-0000-4000-8000-0000000000aa';
  s.prompt({ text: `reset:${N}` });
  await tick(60);
  assert.deepEqual(resets, [[s.id, N]]);
  assert.equal(s.open, false);
  assert.ok(events.some(([id, , ev]) => id === s.id && ev.type === 'local' && /new session/.test(ev.text)));
  const ns = mgr.get(N);
  assert.deepEqual([ns.model, ns.mode, ns.taskStop, ns.open, ns.hasTranscript], ['claude-haiku-5-5', 'acceptEdits', true, true, false]);
  assert.deepEqual([queries.at(-1).options.sessionId, queries.at(-1).options.resume], [N, undefined]);
  assert.deepEqual(exists, [N]);
  assert.throws(() => { s.resetTo = N; s.prompt({ text: 'x' }); }, /new session/);
  s.resetTo = null;
  mgr.closeAll();
});

test('a new conversation in a plan session on another account: its folder\'s settings are decided on that account (JON-1057)', async () => {
  const seen = [];
  const none = { state: 'none', sources: ['user'], strictMcp: false, project: null, hash: null };
  const decideSettings = async (cwd, account) => { seen.push([cwd, account ?? null]); return { ...none, plan: { ...none } }; };
  const { mgr } = manager({ planAllowed: true, decideSettings, transcriptExists: async () => false });
  const s = mgr.get(mgr.open({ harness: 'claude', account: 'work', cwd: '/workspace/app' }).id);
  assert.equal(s.account, 'work');
  seen.length = 0;
  s.prompt({ text: 'reset:00000000-0000-4000-8000-0000000000ab' });
  await tick(60);
  assert.equal(mgr.get('00000000-0000-4000-8000-0000000000ab')?.account, 'work');
  // (every decision for the new process: on that account, never the first account's)
  assert.ok(seen.length >= 1 && seen.every(([cwd, account]) => cwd === '/workspace/app' && account === 'work'), JSON.stringify(seen));
  mgr.closeAll();
});

test('a new conversation under the id of a session here is not taken over', async () => {
  const resets = [];
  const { mgr, events } = manager({ onReset: (a, b) => resets.push([a.id, b.id]), transcriptExists: async () => true });
  const other = mgr.get(mgr.open({ model: 'claude-haiku-5-5' }).id);
  const s = mgr.get(mgr.open({ model: 'claude-haiku-5-5' }).id);
  s.prompt({ text: `reset:${other.id}` });
  await tick(60);
  assert.deepEqual(resets, []);
  assert.equal(s.open, true);
  assert.equal(s.resetTo, null);
  assert.ok(events.some(([id, , ev]) => id === s.id && ev.type === 'local' && /another session/.test(ev.text)));
  // (and a handover finds one that came to exist meanwhile: the old process goes on)
  s.resetTo = other.id;
  await mgr.handover(s);
  assert.deepEqual([resets.length, s.open], [0, true]);
  mgr.closeAll();
});

test('file checkpoints: a session whose process ended starts one (no prompt) to restore; never during a turn', async () => {
  const { mgr, queries, sent } = manager();
  const s = mgr.get(mgr.open({ model: 'claude-haiku-5-5' }).id);
  const M = '00000000-0000-4000-8000-0000000000c1';
  await assert.rejects(() => { s.close(); return s.rewindFiles(M, { dryRun: true }); }, /no prompts yet/);
  s.prompt({ text: 'one' });
  await tick();
  s.close();
  assert.equal(s.open, false);
  const n = sent.length;
  const r = await s.rewindFiles(M, { dryRun: true });
  assert.equal(r.canRewind, true);
  assert.equal(s.open, true);
  assert.deepEqual([queries.at(-1).options.resume, queries.at(-1).options.sessionId], [s.id, undefined], 'resumed under its id');
  assert.deepEqual(queries.at(-1).calls.at(-1), ['rewindFiles', M, { dryRun: true }]);
  assert.equal(sent.length, n, 'no prompt was sent');
  s.state = 'busy';
  await assert.rejects(() => s.rewindFiles(M, { dryRun: false }), /Claude is working/);
  await s.rewindFiles(M, { dryRun: true });   // a dry run is fine
  s.state = 'idle';
  await s.rewindFiles(M, { dryRun: false });
  assert.deepEqual(queries.at(-1).calls.at(-1), ['rewindFiles', M, { dryRun: false }]);
  mgr.closeAll();
});

test('Claude Code\'s new command list is passed on (commands_changed)', async () => {
  const reloads = [];
  const { mgr } = manager({ onReload: (s, r) => reloads.push(r) });
  const s = mgr.get(mgr.open({}).id);
  s.prompt({ text: 'cmds' });
  await tick();
  assert.deepEqual(reloads, [{ commands: [{ name: 'new-skill', description: 'found' }] }]);
  mgr.closeAll();
});

test('stderr: at most 20 lines per session every 10 s in the log, then how many were left out', () => {
  const lines = [];
  const { mgr } = manager({ log: (l) => lines.push(l) });
  for (let i = 0; i < 50; i++) mgr.logStderr('s1', `line ${i}`, 1000);
  assert.equal(lines.length, 20);
  mgr.logStderr('s1', 'later', 20000);
  assert.deepEqual(lines.slice(-2), ['(30 more stderr lines of s1 not logged)', 'later']);
  mgr.closeAll();
});

test('auto mode is off before Claude Code reads the first prompt (Plan asks again); a refusal is logged, the prompt goes on', async () => {
  for (const refuse of [false, true]) {
    const logs = [];
    let release;
    const { mgr, queries, sent } = manager({
      log: (l) => logs.push(l),
      query: (a) => {
        const q = fakeQuery(sent)(a);
        q.applyFlagSettings = (x) => { q.calls.push(['applyFlagSettings', x]); return new Promise((r, j) => { release = refuse ? () => j(new Error('unknown control request')) : r; }); };
        queries.push(q);
        return q;
      },
    });
    const s = mgr.get(mgr.open({ model: 'claude-haiku-5-5', mode: 'plan' }).id);
    assert.deepEqual(queries[0].calls[0], ['applyFlagSettings', { disableAutoMode: 'disable' }]);
    s.prompt({ text: 'make a plan' });
    await tick(50);
    assert.equal(sent.length, 0, 'the prompt waits for the settings');
    release();
    await tick(50);
    assert.equal(sent.length, 1);
    assert.equal(logs.some((l) => /start settings not applied \(auto mode off\)/.test(l)), refuse);
    mgr.closeAll();
  }
});

// Cancel a queued message (JON-626): withdrawn where it still waits here, else Claude Code's own queue drops it.
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222';
test('unqueue: a prompt still waiting for the watch snapshot is withdrawn and never reaches Claude Code; the session is not left busy', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = { snapshot: async () => { await gate; return { files: [] }; }, restore: async () => ({}) };
  const { mgr, events, sent } = manager({ watcher: w });
  const s = mgr.get(mgr.open({}).id);
  s.prompt({ text: 'first', uuid: U1 });
  assert.equal(s.state, 'busy');
  assert.deepEqual(await s.unqueue({ uuid: U1.toUpperCase() }), { cancelled: true });
  assert.deepEqual(events.filter(([, , e]) => e.type === 'unqueued').map(([, , e]) => e), [{ type: 'unqueued', uuid: U1 }]);
  assert.equal(s.state, 'idle', 'nothing is running: not busy');
  release();
  await tick(60);
  assert.equal(sent.length, 0, 'never delivered');
  assert.deepEqual(await s.unqueue({ uuid: U1 }), { cancelled: false }, 'already gone');
  // the next prompt works as usual
  s.prompt({ text: 'second', uuid: U2 });
  await tick(80);
  assert.deepEqual(sent.map((m) => m.uuid), [U2]);
  mgr.closeAll();
});

test('unqueue: a prompt behind another one waiting for the snapshot is withdrawn alone, the first one is still sent and the state stays busy', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = { snapshot: async () => { await gate; return { files: [] }; }, restore: async () => ({}) };
  const { mgr, sent } = manager({ watcher: w });
  const s = mgr.get(mgr.open({}).id);
  s.prompt({ text: 'first', uuid: U1 });
  s.prompt({ text: 'second', uuid: U2 });
  assert.deepEqual(await s.unqueue({ uuid: U2 }), { cancelled: true });
  assert.equal(s.state, 'busy', 'the first still runs');
  release();
  await tick(80);
  assert.deepEqual(sent.map((m) => m.uuid), [U1]);
  mgr.closeAll();
});

test('unqueue: a prompt in the feed the SDK has not read is taken out of it', async () => {
  const { mgr, sent } = manager();
  const s = mgr.get(mgr.open({}).id);
  s.feed.ready = new Promise(() => {});   // (the process is not reading yet)
  s.prompt({ text: 'held', uuid: U1 });
  assert.equal(s.feed.inbox.length, 1);
  assert.deepEqual(await s.unqueue({ uuid: U1 }), { cancelled: true });
  assert.equal(s.feed.inbox.length, 0);
  assert.equal(s.state, 'idle');
  assert.equal(sent.length, 0);
  mgr.closeAll();
});

test('unqueue: a prompt Claude Code holds in its own queue is cancelled through the SDK; false (taken into a turn) leaves it and emits nothing', async () => {
  const { mgr, queries, events, sent } = manager();
  const s = mgr.get(mgr.open({}).id);
  s.prompt({ text: 'ping', uuid: U1 });
  await tick(60);
  assert.equal(sent.length, 1);
  const n = events.length;
  queries[0].cancelResult = false;
  assert.deepEqual(await s.unqueue({ uuid: U1 }), { cancelled: false });
  assert.equal(events.length, n, 'no event');
  queries[0].cancelThrows = true;
  assert.deepEqual(await s.unqueue({ uuid: U1 }), { cancelled: false }, 'a failed request is not a cancel');
  queries[0].cancelThrows = false; queries[0].cancelResult = true;
  assert.deepEqual(await s.unqueue({ uuid: U1 }), { cancelled: true });
  assert.deepEqual(queries[0].calls.filter((c) => c[0] === 'cancelAsyncMessage'), [['cancelAsyncMessage', U1], ['cancelAsyncMessage', U1], ['cancelAsyncMessage', U1]]);
  assert.deepEqual(events.at(-1)[2], { type: 'unqueued', uuid: U1 });
  assert.equal(s.state, 'idle', 'a cancel in Claude Code\'s queue does not change the state');
  assert.rejects(s.unqueue({ uuid: 'nope' }), /bad message id/);
  mgr.closeAll();
});

// a Claude Code that reads none of its prompts: they stay in the session's feed
const deaf = () => {
  const m = manager({ query: (a) => { const q = fakeQuery([])({ ...a, prompt: (async function* () { await new Promise(() => {}); })() }); m.queries.push(q); return q; } });
  return m;
};
test('unqueue: a cancel ends "busy" only when the prompts that made an idle session busy reached nothing', async () => {
  // Claude Code runs a prompt it took earlier (it says so): a later prompt cancelled in the feed leaves it running
  {
    const { mgr, queries } = deaf();
    const s = mgr.get(mgr.open({}).id);
    queries[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'running' });
    await tick(20);
    assert.equal(s.state, 'busy');
    s.prompt({ text: 'later', uuid: U2 });
    assert.deepEqual(await s.unqueue({ uuid: U2 }), { cancelled: true });
    assert.equal(s.state, 'busy', 'Claude Code still runs the earlier prompt');
    mgr.closeAll();
  }
  // Claude Code said idle while a prompt still sat in the feed: that cancel, then a new prompt's, end busy each time
  {
    const { mgr, queries } = deaf();
    const s = mgr.get(mgr.open({}).id);
    s.prompt({ text: 'one', uuid: U1 });
    queries[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
    await tick(20);
    assert.equal(s.state, 'idle');
    assert.deepEqual(await s.unqueue({ uuid: U1 }), { cancelled: true });
    assert.equal(s.state, 'idle');
    s.prompt({ text: 'two', uuid: U2 });
    assert.equal(s.state, 'busy');
    assert.deepEqual(await s.unqueue({ uuid: U2 }), { cancelled: true });
    assert.equal(s.state, 'idle', 'never stuck busy');
    mgr.closeAll();
  }
});

test('a prompt sent again with the same id while the first still waits for the snapshot: both reach Claude Code', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = { snapshot: async () => { await gate; return { files: [] }; }, restore: async () => ({}) };
  const { mgr, sent } = manager({ watcher: w });
  const s = mgr.get(mgr.open({}).id);
  s.prompt({ text: 'one', uuid: U1 });
  s.prompt({ text: 'two', uuid: U1 });
  release();
  await tick(80);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].uuid, U1);
  assert.notEqual(sent[1].uuid, U1, 'the second gets an id of its own');
  mgr.closeAll();
});

test('unqueue: no process, or an SDK without cancelAsyncMessage: cancelled false', async () => {
  const { mgr, queries } = manager();
  const s = mgr.get(mgr.open({}).id);
  s.prompt({ text: 'ping', uuid: U1 });
  await tick(60);
  delete queries[0].cancelAsyncMessage;
  assert.deepEqual(await s.unqueue({ uuid: U2 }), { cancelled: false });
  s.close();
  assert.deepEqual(await s.unqueue({ uuid: U2 }), { cancelled: false });
  mgr.closeAll();
});

// JON-449: an agent's session taken up again where it ran — a folder that is no project's own — is refused (its settings
// not applied) with the folder named and what to do there, never sent to a project's dialog that cannot trust it
test('an agent refused in a folder that is no project\'s own says which folder, and to add it as a project', async () => {
  const untrusted = (project) => async () => ({ state: 'untrusted', project, agents: { state: 'untrusted', part: 'claude' } });
  const loose = manager({ decideSettings: untrusted(null) }).mgr;
  await assert.rejects(loose.agentSettingsCheck('/workspace/a/deeper', 'Codex'), (e) => e.status === 409
    && /This session runs in \/workspace\/a\/deeper, which is no project's own folder: add that folder as a project/.test(e.message)
    && !/the project's ⋯/.test(e.message));
  loose.closeAll();
  const filed = manager({ decideSettings: untrusted('p_0000aaaa') }).mgr;
  await assert.rejects(filed.agentSettingsCheck('/workspace/a', 'Codex'), (e) => e.status === 409
    && /Review and trust them first: the project's ⋯ › Claude Code settings…/.test(e.message) && !/no project's own folder/.test(e.message));
  filed.closeAll();
  // (not checked at all: nothing said of whose folder it is; a folder's name is shown without control characters)
  const unchecked = manager({ decideSettings: async () => ({ state: 'unchecked', project: null, agents: { state: 'unchecked', part: 'claude' } }) }).mgr;
  await assert.rejects(unchecked.agentSettingsCheck('/workspace/a', 'Codex'), (e) => e.status === 409 && !/no project's own folder/.test(e.message));
  unchecked.closeAll();
  const odd = manager({ decideSettings: untrusted(null) }).mgr;
  await assert.rejects(odd.agentSettingsCheck('/workspace/a\nb', 'Codex'), (e) => e.status === 409 && /runs in \/workspace\/a b,/.test(e.message));
  odd.closeAll();
});
