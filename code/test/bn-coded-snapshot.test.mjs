// bn-coded's snapshot of uncommitted work (git.snapshot, git.snapshot.restore; JON-1014): the commit it makes holds the files it was
// given — a modified one, a new one, a deleted one — on top of HEAD, and builds it so that HEAD, the real index, the stash, the branches
// and the working tree are exactly as they were (compared byte for byte before and after); the caps (500 files, 1 MiB a file, 8 MiB in
// all), a file written after the check began, a file in a repository of its own, a merge in progress, another branch than the one checked out;
// and Restore: a clean tree gets the work back unstaged, anything else gets a new branch and nothing in the tree moves.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseGitDiff } from '../server/api.mjs';
import { vetted } from '../server/autocommit.mjs';
import { tmp, talk, open, result, stdout, TERMINAL_DIR } from './helpers.mjs';

const ROOT = tmp('bnsnap');
const WS = path.join(ROOT, 'ws'), SOCKDIR = path.join(ROOT, 'sock'), HOME = path.join(ROOT, 'home');
for (const d of [WS, HOME]) fs.mkdirSync(d);
Object.assign(process.env, { BN_CODE_WORKSPACE: WS, BN_CODE_SOCK_DIR: SOCKDIR, BN_CODE_CHILDREN: path.join(ROOT, 'children'), HOME, BN_GIT_TMP: path.join(ROOT, 'g') });
const coded = await import(path.join(TERMINAL_DIR, 'bin/bn-coded.mjs'));
const which = (n) => ['/usr/bin', '/usr/local/bin', '/bin', '/opt/homebrew/bin'].map((d) => path.join(d, n)).find((f) => fs.existsSync(f));
const GIT = which('git');
let server;
const SOCK = path.join(SOCKDIR, 'coded.sock');
before(async () => {
  server = coded.start();
  await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
});
after(() => { server.close(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const PLAIN = { PATH: process.env.PATH, HOME, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' };   // (no optional lock: a plain `git status` here must not rewrite the index it is comparing)
const ID = ['-c', 'user.email=e2e@example.invalid', '-c', 'user.name=e2e', '-c', 'core.hooksPath=/dev/null'];
const git = (...a) => execFileSync(GIT, a, { cwd: WS, env: PLAIN }).toString();
const write = (p, t) => { fs.mkdirSync(path.dirname(path.join(WS, p)), { recursive: true }); fs.writeFileSync(path.join(WS, p), t); };
const op = async (req) => result(await talk(SOCK, [open(req)], { timeoutMs: 60000 }));
// everything the snapshot must leave alone, as one string: HEAD, the branches, the index (with its stat data), the stash, the status, every file
const state = () => [git('rev-parse', 'HEAD'), git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/stash'), git('ls-files', '-s', '--debug'), fs.readFileSync(path.join(WS, '.git', 'index')).toString('hex'),
  git('stash', 'list'), git('status', '--porcelain=v2', '--untracked-files=all'),
  ...git('ls-files', '-co', '--exclude-standard').split('\n').filter((f) => f && fs.existsSync(path.join(WS, f))).map((f) => `${f}=${fs.readFileSync(path.join(WS, f), 'utf8')}`)].join('\n--\n');
const NOW = () => Date.now() + 5000;   // (a time after every file written here)
function base() {
  for (const f of fs.readdirSync(WS)) fs.rmSync(path.join(WS, f), { recursive: true, force: true });
  git('init', '-q', '-b', 'main');
  write('a.txt', 'one\ntwo\n'); write('c.md', 'c\n'); write('keep.txt', 'kept\n');
  git('add', '.');
  git(...ID, 'commit', '-qm', 'base');
}
const show = (commit, p) => { try { return git('show', `${commit}:${p}`); } catch { return null; } };

test('a snapshot holds the modified, the new and the deleted file on top of HEAD, and changes nothing else', async () => {
  base();
  write('a.txt', 'one\nTWO\n');          // modified (unstaged)
  write('new/b.txt', 'new file\n');       // untracked
  fs.rmSync(path.join(WS, 'c.md'));       // deleted
  write('staged.txt', 's\n'); git('add', 'staged.txt');   // staged only
  write('left.txt', 'not asked for\n');   // untracked, not in the list
  git('stash', 'list');
  const before = state();
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt', 'new/b.txt', 'c.md', 'staged.txt'], since: NOW() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(state(), before, 'HEAD, branches, index, stash, status and every file are as they were');
  assert.equal(git('rev-parse', `${r.commit}^`).trim(), git('rev-parse', 'HEAD').trim(), 'on top of HEAD');
  assert.equal(r.head, git('rev-parse', 'HEAD').trim());
  assert.equal(show(r.commit, 'a.txt'), 'one\nTWO\n');
  assert.equal(show(r.commit, 'new/b.txt'), 'new file\n');
  assert.equal(show(r.commit, 'staged.txt'), 's\n');
  assert.equal(show(r.commit, 'c.md'), null, 'the deleted file is gone from it');
  assert.equal(show(r.commit, 'keep.txt'), 'kept\n', 'what was not touched is HEAD\'s');
  assert.equal(show(r.commit, 'left.txt'), null, 'a file that was not in the list is not in it');
  assert.equal(r.files, 4);
  assert.deepEqual(r.left, []);
  assert.match(git('log', '-1', '--format=%B', r.commit), /DevOS-ADE-Snapshot: uncommitted/);
  assert.equal(git('for-each-ref', 'refs/devos').trim(), '', 'nothing points to it yet');
});

test('a branch that is not the one checked out, a bad path, a merge in progress', async () => {
  base();
  write('a.txt', 'x\n');
  assert.match((await op({ op: 'git.snapshot', branch: 'other', paths: ['a.txt'], since: NOW() })).error, /not the one asked for/);
  assert.match((await op({ op: 'git.snapshot', branch: 'main', paths: ['../etc/passwd'], since: NOW() })).error, /not a path/);
  assert.match((await op({ op: 'git.snapshot', branch: 'main', paths: [], since: NOW() })).error, /paths/);
  assert.match((await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt'] })).error, /since/);
  fs.writeFileSync(path.join(WS, '.git', 'MERGE_HEAD'), `${git('rev-parse', 'HEAD').trim()}\n`);
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt'], since: NOW() });
  assert.match(r.skipped, /merge/);
  assert.equal(r.commit, undefined);
  fs.rmSync(path.join(WS, '.git', 'MERGE_HEAD'));
});

test('the caps: a file over 1 MiB, the 8 MiB total, a file written after the check began, a folder, a repository of its own — each left out and named', async () => {
  base();
  write('big.bin', 'x'.repeat((1 << 20) + 1));
  for (let i = 0; i < 9; i++) write(`m${i}.dat`, 'y'.repeat(1 << 20));   // 9 x 1 MiB: the ninth is over the 8 MiB total
  write('small.txt', 'ok\n');
  write('inner/.git/HEAD', 'ref: refs/heads/x\n'); write('inner/f.txt', 'in a repo of its own\n');
  const since = Date.now() - 60000;   // every file above was written after it ...
  let r = await op({ op: 'git.snapshot', branch: 'main', paths: ['big.bin', 'small.txt', 'inner/f.txt'], since });
  assert.equal(r.empty, true, 'all of them are newer than `since`, so none is kept');
  assert.ok(r.left.some((l) => l.path === 'small.txt' && /changed while/.test(l.why)), JSON.stringify(r.left));
  const paths = ['big.bin', 'small.txt', 'inner/f.txt', ...Array.from({ length: 9 }, (_, i) => `m${i}.dat`)];
  r = await op({ op: 'git.snapshot', branch: 'main', paths, since: NOW() });
  assert.equal(r.ok, true, JSON.stringify(r));
  const why = Object.fromEntries(r.left.map((l) => [l.path, l.why]));
  assert.match(why['big.bin'], /larger than 1 MiB/);
  assert.match(why['inner/f.txt'], /repository of its own/);
  assert.match(why['m7.dat'], /8 MiB at most/);   // (small.txt and m0 to m6 fill it)
  assert.match(why['m8.dat'], /8 MiB at most/);
  assert.equal(Object.keys(why).length, 4, JSON.stringify(why));
  assert.equal(show(r.commit, 'small.txt'), 'ok\n');
  assert.equal(show(r.commit, 'm0.dat') !== null, true);
  assert.equal(show(r.commit, 'big.bin'), null);
  // a folder, and a path git does not know that is not there (a deletion of nothing): neither breaks it
  fs.mkdirSync(path.join(WS, 'dir'));
  r = await op({ op: 'git.snapshot', branch: 'main', paths: ['dir', 'small.txt', 'nothing-here.txt'], since: NOW() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.left.some((l) => l.path === 'dir' && /not a plain file/.test(l.why)));
});

test('nothing but HEAD\'s own content: empty, and no commit', async () => {
  base();
  write('a.txt', 'one\nTWO\n');
  write('a.txt', 'one\ntwo\n');   // changed and changed back
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt'], since: NOW() });
  assert.equal(r.empty, true, JSON.stringify(r));
});

test('a repository with no commit yet: the snapshot is a root commit', async () => {
  for (const f of fs.readdirSync(WS)) fs.rmSync(path.join(WS, f), { recursive: true, force: true });
  git('init', '-q', '-b', 'main');
  write('first.txt', 'hello\n');
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['first.txt'], since: NOW() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.head, null);
  assert.equal(show(r.commit, 'first.txt'), 'hello\n');
  assert.equal(git('rev-list', '--parents', '-n1', r.commit).trim(), r.commit, 'no parent');
});

const keepRef = (b, commit) => git('update-ref', `refs/devos/snapshots/${b}`, commit);
test('Restore in a clean tree on the same commit: the work is back, unstaged, and the index is HEAD\'s', async () => {
  base();
  write('a.txt', 'one\nTWO\n'); write('new/b.txt', 'new file\n'); fs.rmSync(path.join(WS, 'c.md'));
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt', 'new/b.txt', 'c.md'], since: NOW() });
  keepRef('main', r.commit);
  git('checkout', '-q', '--', '.'); fs.rmSync(path.join(WS, 'new'), { recursive: true });   // (a clean tree again)
  assert.equal(git('status', '--porcelain').trim(), '');
  const head = git('rev-parse', 'HEAD');
  const d = await op({ op: 'git.snapshot.restore', branch: 'main' });
  assert.deepEqual(d, { ok: true, how: 'applied' });
  assert.equal(fs.readFileSync(path.join(WS, 'a.txt'), 'utf8'), 'one\nTWO\n');
  assert.equal(fs.readFileSync(path.join(WS, 'new/b.txt'), 'utf8'), 'new file\n');
  assert.equal(fs.existsSync(path.join(WS, 'c.md')), false);
  assert.equal(git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort().join('|'), ' D c.md| M a.txt|?? new/b.txt', 'unstaged, as they were');
  assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'nothing staged');
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('Restore when the tree has changes, another branch is checked out, or the branch moved: a new branch, and nothing in the tree moves', async () => {
  base();
  write('a.txt', 'one\nTWO\n');
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt'], since: NOW() });
  keepRef('main', r.commit);
  // 1. the tree is not clean (a.txt is still changed, and so is another file)
  write('mine.txt', 'my own edit\n');
  const before = state();
  let d = await op({ op: 'git.snapshot.restore', branch: 'main' });
  assert.equal(d.how, 'branch');
  assert.match(d.branch, /^restored\/\d{8}-\d{4}-main$/);
  assert.equal(state().replace(/refs\/heads\/restored[^\n]*\n?/g, ''), before.replace(/refs\/heads\/restored[^\n]*\n?/g, ''), 'the tree, the index and HEAD are as they were');
  assert.equal(git('rev-parse', d.branch).trim(), r.commit);
  assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'main', 'not checked out');
  // 2. asked again in the same minute: another name
  const d2 = await op({ op: 'git.snapshot.restore', branch: 'main' });
  assert.equal(d2.how, 'branch');
  assert.notEqual(d2.branch, d.branch);
  // 3. a clean tree, but the branch moved since the snapshot
  git('stash', '-u', '-q'); git('stash', 'drop', '-q');
  write('moved.txt', 'x\n'); git('add', 'moved.txt'); git(...ID, 'commit', '-qm', 'moved on');
  const d3 = await op({ op: 'git.snapshot.restore', branch: 'main' });
  assert.equal(d3.how, 'branch');
  assert.equal(git('status', '--porcelain').trim(), '');
  // 4. no snapshot kept: said
  assert.match((await op({ op: 'git.snapshot.restore', branch: 'feature' })).error, /no snapshot/);
});

// git.snapshot answers the blob each changed file has in the commit, and git.file's snapshot scope reads that very content back from the
// commit: what the code container scans is what is pushed, even when the file is rewritten (with a secret, say) right after the build
test('blobs, and the snapshot scope of git.file: the content scanned is the commit\'s, not whatever the file holds a moment later', async () => {
  base();
  write('a.txt', 'one\nclean line\n'); write('new.txt', 'brand new\n');
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['a.txt', 'new.txt', 'keep.txt'], since: NOW() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(Object.keys(r.blobs).sort(), ['a.txt', 'new.txt'], 'only what changed (keep.txt is HEAD\'s own)');
  for (const [p, oid] of Object.entries(r.blobs)) assert.equal(git('rev-parse', `${r.commit}:${p}`).trim(), oid, p);
  // the race: the file is rewritten after the build and before the scan
  write('a.txt', `one\ntoken = ${['gh', 'p_'].join('')}SECRETSECRETSECRET\n`);
  const f = await talk(SOCK, [open({ op: 'git.file', scope: 'snapshot', commit: r.commit, path: 'a.txt' })], { timeoutMs: 30000 });
  const text = stdout(f).toString('utf8');
  assert.match(text, /\+clean line/);
  assert.ok(!text.includes('SECRETSECRET'), 'the later write is not in what is scanned');
  // refusals: no commit, a commit that is not here, a path outside
  assert.match((await op({ op: 'git.file', scope: 'snapshot', path: 'a.txt' })).error, /commit/);
  assert.match((await op({ op: 'git.file', scope: 'snapshot', commit: 'f'.repeat(40), path: 'a.txt' })).error, /no such snapshot commit/);
  assert.match((await op({ op: 'git.file', scope: 'snapshot', commit: r.commit, path: '../x' })).error, /not a path/);
});

// a file git would call binary (a NUL in its first 8 KiB: UTF-16 text; or `-diff` in .gitattributes) is still shown as text in the
// snapshot scope, so what it holds is scanned before it is pushed
test('the snapshot scope shows a UTF-16 file and a file marked -diff as text, and the secret scan finds the token in both', async () => {
  base();
  const token = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
  write('.gitattributes', 'marked.cfg -diff\n');
  fs.writeFileSync(path.join(WS, 'wide.cfg'), Buffer.from(`\ufefftoken = ${token}\n`, 'utf16le'));
  write('marked.cfg', `token = ${token}\n`);
  const r = await op({ op: 'git.snapshot', branch: 'main', paths: ['wide.cfg', 'marked.cfg'], since: NOW() });
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const p of ['wide.cfg', 'marked.cfg']) {
    const f = await talk(SOCK, [open({ op: 'git.file', scope: 'snapshot', commit: r.commit, path: p })], { timeoutMs: 30000 });
    const parsed = parseGitDiff(stdout(f).toString('utf8')).get(p);
    assert.ok(parsed, p);
    assert.equal(parsed.binary, false, `${p} is shown as text`);
    const v = vetted({ files: [parsed], truncated: false }, [p]);
    assert.ok(v && v.secret === p, `${p}: ${JSON.stringify(v)}`);
  }
});
