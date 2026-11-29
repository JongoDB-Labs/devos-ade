// JON-449: a prompt to a closed session that never had a prompt, and /clear, keep the session's own harness and
// account (an agent's, or Claude on your plan) — never a silent start on Bedrock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendPrompt, store } from '../src/app';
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
