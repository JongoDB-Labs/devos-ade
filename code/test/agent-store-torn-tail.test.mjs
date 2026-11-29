// JON-1559: ./stack backup copies the code-state volume while the page runs, and a session's history (agents/<id>.jsonl) is
// appended in place, so a copy can end in a torn line. A later append then must not glue onto it: the torn event is the
// only one lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AgentStore } from '../server/agents/store.mjs';
import { tmp } from './helpers.mjs';

const ID = '22222222-2222-4222-8222-22222222222a';
const mk = () => {
  const dir = tmp('bnt');
  const s = new AgentStore({ dir });
  s.put(ID, { harness: 'codex', ref: null, cwd: '/workspace', title: 't', model: null });
  return { s, f: path.join(dir, `${ID}.jsonl`) };
};

test('an append after a torn last line starts a new line: only the torn event is lost', () => {
  const { s, f } = mk();
  s.append(ID, { type: 'text', text: 'one' });
  fs.appendFileSync(f, '{"type":"text","text":"to');   // a copy cut in the middle of an event
  s.append(ID, { type: 'text', text: 'three' });
  assert.deepEqual(s.events(ID).events.map((e) => e.text), ['one', 'three']);
});

test('an append after a whole last line adds no blank line', () => {
  const { s, f } = mk();
  s.append(ID, { type: 'text', text: 'one' });
  s.append(ID, { type: 'text', text: 'two' });
  assert.equal(fs.readFileSync(f, 'utf8').split('\n').length, 3);
  assert.deepEqual(s.events(ID).events.map((e) => e.text), ['one', 'two']);
});
