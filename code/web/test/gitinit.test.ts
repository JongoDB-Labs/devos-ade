// JON-1865: a project's git init on its way (it can wait up to 30 s for another git change, JON-1841) is marked in the
// store, so its Start git buttons show it; a second Start git here for the same project sends nothing more; the mark
// goes when the answer comes, whatever it is. Connect a git repository asked meanwhile, or twice at once, sends no
// second git init: it waits for the one on its way, then opens the remote's dialog (the review of JON-1865).
// (The buttons themselves: e2e/ui_check.py, projects.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectGitRepo, startGitHere, store } from '../src/app';

const inits: string[] = [];
const waiting = new Map<string, (r: { status: number; body: unknown }) => void>();
// (the folder the panel shows: a repository once a git init of it answered, as in the sandbox)
let made = false;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init: RequestInit) => {
  const m = /^\/api\/projects\/([^/]+)\/git-init$/.exec(String(url));
  if (m && init.method === 'POST') {
    inits.push(m[1]);
    const r = await new Promise<{ status: number; body: unknown }>((done) => waiting.set(m[1], done));
    if (r.status === 200 || r.status === 409) made = true;
    return reply(r.body, r.status);
  }
  if (String(url).startsWith('/api/git/status')) return reply({ repo: made, reason: made ? null : 'not a git repository', root: '', branch: 'main', staged: [], unstaged: [], untracked: [], conflicts: [] });
  if (String(url).startsWith('/api/git/log')) return reply({ repo: true, commits: [] });
  // (GET /api/projects: an older backend's 404, the Workspace alone)
  return new Response(JSON.stringify({ error: 'not here' }), { status: 404, headers: { 'content-type': 'application/json' } });
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const answer = (id: string, status: number, body: unknown) => {
  const done = waiting.get(id);
  assert.ok(done, `a git init of ${id} is waiting`);
  waiting.delete(id);
  done({ status, body });
};
const lastToast = () => store.get().toasts.at(-1);

test('a git init on its way is marked; a second Start git here sends nothing more; the mark goes with the answer', async () => {
  inits.length = 0;
  const first = startGitHere('p_00000001');
  await tick();
  assert.deepEqual(store.get().gitIniting, ['p_00000001']);
  await startGitHere('p_00000001');   // (returns at once: the one on its way is the one asked for)
  assert.deepEqual(inits, ['p_00000001']);
  assert.deepEqual(store.get().gitIniting, ['p_00000001'], 'still marked while the first waits');
  answer('p_00000001', 200, { ok: true });
  await first;
  assert.deepEqual(store.get().gitIniting, []);
  assert.equal(lastToast()?.level, 'ok');
  assert.match(lastToast()?.text ?? '', /git init/);
});

test("another project's git init is not held up by this one's, and each mark goes with its own answer", async () => {
  inits.length = 0;
  const a = startGitHere('p_0000000a');
  const b = startGitHere('p_0000000b');
  await tick();
  assert.deepEqual(inits, ['p_0000000a', 'p_0000000b']);
  assert.deepEqual([...store.get().gitIniting].sort(), ['p_0000000a', 'p_0000000b']);
  answer('p_0000000b', 200, { ok: true });
  await b;
  assert.deepEqual(store.get().gitIniting, ['p_0000000a']);
  answer('p_0000000a', 200, { ok: true });
  await a;
  assert.deepEqual(store.get().gitIniting, []);
});

test('a git init that fails after its wait: the mark goes, the reason is said, and Start git here can be pressed again', async () => {
  inits.length = 0;
  const first = startGitHere('p_00000001');
  await tick();
  answer('p_00000001', 429, { error: 'busy: another git change is on its way' });
  await first;
  assert.deepEqual(store.get().gitIniting, []);
  assert.equal(lastToast()?.level, 'error');
  assert.match(lastToast()?.text ?? '', /busy: another git change is on its way/);
  const again = startGitHere('p_00000001');
  await tick();
  assert.deepEqual(inits, ['p_00000001', 'p_00000001']);
  // (already a repository: said by nobody, the mark goes all the same)
  const before = store.get().toasts.length;
  answer('p_00000001', 409, { error: 'it is a git repository already' });
  await again;
  assert.deepEqual(store.get().gitIniting, []);
  assert.equal(store.get().toasts.length, before);
});

// (the panel shows the project's own folder, no repository yet; no dialog open)
function panel() {
  inits.length = 0;
  made = false;
  store.set((s) => ({ ...s, git: { ...s.git, found: 'self', status: null, dialog: null } }));
}
async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok(), what);
}

test("Connect a git repository asked twice at once sends one git init, and its remote's dialog opens", async () => {
  panel();
  const first = connectGitRepo('p_0000000c');
  await connectGitRepo('p_0000000c');   // (returns at once: the first is on its way)
  await until(() => inits.length > 0, 'a git init sent');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inits, ['p_0000000c']);
  answer('p_0000000c', 200, { ok: true });
  await first;
  assert.deepEqual(inits, ['p_0000000c']);
  assert.equal(store.get().git.dialog, 'remote');
  assert.deepEqual(store.get().gitIniting, []);
});

test("Connect a git repository while Start git here's git init is on its way waits for it, sends none, then opens the remote's dialog", async () => {
  panel();
  const start = startGitHere('p_0000000d');
  await tick();
  assert.deepEqual(inits, ['p_0000000d']);
  const connect = connectGitRepo('p_0000000d');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inits, ['p_0000000d'], 'no second git init while the first waits');
  assert.equal(store.get().git.dialog, null);
  answer('p_0000000d', 200, { ok: true });
  await start;
  await connect;
  assert.deepEqual(inits, ['p_0000000d']);
  assert.equal(store.get().git.dialog, 'remote');
});

test('Connect a git repository after a Start git here that failed asks git init itself, once', async () => {
  panel();
  const start = startGitHere('p_0000000e');
  await tick();
  const connect = connectGitRepo('p_0000000e');
  await new Promise((r) => setTimeout(r, 20));
  answer('p_0000000e', 429, { error: 'busy: another git change is on its way' });
  await start;
  await until(() => inits.length === 2, "Connect's own git init");
  answer('p_0000000e', 200, { ok: true });
  await connect;
  assert.deepEqual(inits, ['p_0000000e', 'p_0000000e']);
  assert.equal(store.get().git.dialog, 'remote');
});
