// JON-449: a prompt to a closed session that never had a prompt, and /clear, keep the session's own harness and
// account (an agent's, or Claude on your plan) — never a silent start on Bedrock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resumeSession, sendPrompt, store } from '../src/app';
import { newView } from '../src/session';

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const opened: Record<string, unknown>[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init: RequestInit) => {
  if (String(url) === '/api/sessions' && init.method === 'POST') {
    opened.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ id: NEW, existing: false }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};

function show(harness: 'bedrock' | 'claude' | 'codex' | 'gemini', account: string | null, state: 'closed' | 'idle') {
  opened.length = 0;
  store.set((s) => ({ ...s, opening: false, active: OLD, views: { [OLD]: { ...newView(OLD), state, model: 'm-1', mode: 'default', harness, account } } }));
}

test('a prompt to a closed agent session with no prompt yet opens a session of the same agent and account', async () => {
  show('codex', 'work', 'closed');
  await sendPrompt('hello', []).catch(() => undefined);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].harness, 'codex');
  assert.equal(opened[0].account, 'work');
});

test('/clear in an agent session opens a session of the same agent and account', async () => {
  show('gemini', null, 'idle');
  await sendPrompt('/clear', []).catch(() => undefined);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].harness, 'gemini');
});

test('/clear and a first prompt on your Claude plan stay on your plan, on its account', async () => {
  show('claude', 'second', 'idle');
  await sendPrompt('/clear', []).catch(() => undefined);
  assert.equal(opened[0].harness, 'claude');
  assert.equal(opened[0].account, 'second');
});

test('a Bedrock session still starts a Bedrock one (no harness in the request)', async () => {
  show('bedrock', null, 'idle');
  await sendPrompt('/clear', []).catch(() => undefined);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].harness, undefined);
});

test('an agent\'s /clear in a project whose settings it cannot read or use: the settings dialog first, never a refused start', async () => {
  show('gemini', null, 'idle');
  const P = 'p_0000aaaa', was = store.get().project;
  store.set((s) => ({ ...s, project: P, projects: [{ id: P, name: 'P', root: 'p' } as unknown as (typeof s.projects)[number]], projectDialog: null }));
  await sendPrompt('/clear', []).catch(() => undefined);
  assert.equal(opened.length, 0, 'no start the backend would refuse');
  const d = store.get().projectDialog as { kind: string; id: string; start?: { harness?: string } } | null;
  assert.deepEqual([d?.kind, d?.id, d?.start?.harness], ['settings', P, 'gemini']);
  // (Claude on your plan starts without them, said in its session: never held — as Bedrock)
  store.set((s) => ({ ...s, projectDialog: null }));
  show('claude', null, 'idle');
  await sendPrompt('/clear', []).catch(() => undefined);
  assert.equal(opened.length, 1);
  assert.equal(store.get().projectDialog, null);
  store.set((s) => ({ ...s, project: was, projects: [] }));
});

test('a closed agent session that had a prompt is taken up again (resumed by its id), not replaced', async () => {
  show('codex', 'work', 'closed');
  store.set((s) => ({ ...s, views: { [OLD]: { ...s.views[OLD], items: [{ t: 'user', text: 'earlier' } as unknown as (typeof s.views)[string]['items'][number]] } } }));
  await sendPrompt('hello', []).catch(() => undefined);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].resume, OLD);
});

// JON-449: a session filed under one project but running in another's folder is held by the settings of the folder it
// runs in (the ones the backend decides on) — the dialog of that folder's project, never the filed one's; a folder that
// is no project's own has no dialog: the backend decides, and says why
test('an agent session filed under one project but running in another\'s folder: the dialog of the folder it runs in', async () => {
  type P = ReturnType<typeof store.get>['projects'][number];
  type I = ReturnType<typeof store.get>['sessions'][number];
  const A = 'p_0000aaaa', B = 'p_0000bbbb', was = store.get().project;
  const proj = (id: string, root: string) => ({ id, name: root, root, path: `/workspace/${root}`, workspace: false }) as unknown as P;
  const at = (cwd: string) => {
    opened.length = 0;
    store.set((s) => ({ ...s, opening: false, active: null, project: A, projectDialog: null, views: {},
      projects: [proj(A, 'a'), proj(B, 'b')],
      sessions: [{ id: OLD, cwd, project: A, harness: 'codex', title: 't', mtime: 1 } as unknown as I],
      where: { [OLD]: { project: A, cwd } } }));
  };
  at('/workspace/b');
  await resumeSession(OLD).catch(() => undefined);
  assert.equal(opened.length, 0, 'no start the backend would refuse');
  const d = store.get().projectDialog as { kind: string; id: string; start?: { resume?: { session?: string } } } | null;
  assert.deepEqual([d?.kind, d?.id, d?.start?.resume?.session], ['settings', B, OLD]);
  // a folder that is no project's own: no dialog (none could trust it); the backend answers the start
  at('/workspace/b/deeper/still');
  await resumeSession(OLD).catch(() => undefined);
  assert.equal(store.get().projectDialog, null);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].resume, OLD);
  store.set((s) => ({ ...s, project: was, projects: [], sessions: [], where: {}, projectDialog: null }));
});
