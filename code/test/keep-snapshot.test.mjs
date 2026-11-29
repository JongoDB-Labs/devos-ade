// The snapshot of a kept project's uncommitted work (keep.mjs, snapshot.mjs; JON-1014), with stand-ins for the sandbox and the git server:
// a clean tree pushes nothing and says nothing; a changed tree is pushed as a snapshot ref (never a branch, so never a forced branch);
// a credential-named file and a file with a secret in the very commit that would be pushed are left out and named (the commit is
// built again without them, and every blob that is pushed was scanned, whatever happened to the file in between); a diff that cannot be
// read whole fails closed; the same content is not pushed twice; nothing at all while automatic pushes are off, while the repository
// has a push mirror (and the snapshots kept before it are taken off), or while the server cannot say whether it has one; Restore.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GitHosts } from '../server/githosts.mjs';
import { makeGitRemote } from '../server/gitremote.mjs';
import { Projects } from '../server/projects.mjs';
import { makeKeep, urlOf } from '../server/keep.mjs';
import { makeSnapshot } from '../server/snapshot.mjs';
import { tmp } from './helpers.mjs';

const ROOT = tmp('bnsnapkeep');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const CA = fs.readFileSync(path.resolve(import.meta.dirname, '../../tests/fixtures/localgit-ca.pem'), 'utf8');
const LTOK = ['lg', 'tok_', 'S'.repeat(20)].join('');
const sha = (c) => c.repeat(40);
const KEY = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');   // (built here: no token-shaped literal in the source)
const diffOf = (p, ...lines) => ({ repo: true, files: [{ path: p, status: 'added', binary: false, symlink: false, hunks: [{ lines: lines.map((l) => `+${l}`) }], cut: false, bad: false }], truncated: false });
const URL = urlOf('devos', 'app');
let n = 0;

function setup({ mirrored = false, auto = true } = {}) {
  const dir = path.join(ROOT, `s${++n}`);
  const hosts = new GitHosts({ dir });
  hosts.addLocalGit({ ca: CA, token: LTOK, account: 'devos' });
  const projects = new Projects({ dir, hostsFile: path.join(dir, 'none.json') });
  const w = { mirrored, changes: { staged: [], unstaged: [], untracked: [] }, branch: 'main', builds: [], nets: [], files: {}, blobs: {}, restores: [], mirrorFails: false, serverRefs: [], drops: [], syncs: [], calls: [], commitN: 0 };
  const call = async (req) => {
    w.calls.push(req);
    if (req.op === 'git.remote.state') {
      return { result: { repo: true, root: '', branch: w.branch, head: sha('a'), state: null, rewrites: 0, remotes: [{ name: 'origin', urls: [URL], pushUrls: [] }],
        branches: [{ name: 'main', head: sha('a'), upstream: null }], remoteBranches: [], remoteHeads: {} } };
    }
    if (req.op === 'git.net') { w.nets.push(req); if (req.action === 'snapshot' && req.snapshot) w.serverRefs = [`refs/devos/snapshots/${req.branch}`]; return { result: { ok: true, action: req.action, sha: req.snapshot ?? null } }; }
    throw new Error(`unexpected ${req.op}`);
  };
  const remote = makeGitRemote({ call, store: hosts });
  const mirrors = { owner: () => 'devos', hasPushMirror: async () => { if (w.mirrorFails) throw new Error('the server did not answer'); return w.mirrored; }, protect: async () => 'main', defaultBranch: async () => 'main',
    // what the server lists for the repository, all of it taken off (mirrors.mjs dropSnapshots: how many), and the mirror asked to sync
    dropSnapshots: async (name) => { if (w.dropFails) throw new Error('the server refused'); const n = w.serverRefs.length; w.serverRefs = []; w.drops.push(name); return n; },
    sync: async (b) => { if (w.syncFails) throw new Error('no answer'); w.syncs.push(b); return { ok: true }; } };
  const git = { status: async () => ({ repo: true, branch: w.branch, detached: false, state: null, conflicts: [], truncated: false, ...w.changes }) };
  let now = 1_000_000;
  const snap = {
    // the sandbox: the commit holds the paths asked for, each with the blob w.blobs gives it (a content change between two builds is a new blob id)
    build: async (repo, o) => {
      w.builds.push(o);
      const commit = `${(++w.commitN).toString(16)}`.padStart(40, 'c');
      const blobs = Object.fromEntries(o.paths.filter((p) => w.rewritten?.includes(p) || !w.changes.staged.concat(w.changes.unstaged).some((x) => x.path === p && x.code === 'D')).map((p) => [p, w.blobs[p] ?? sha('b')]));
      w.commits ??= new Map();
      w.commits.set(commit, blobs);
      return { ok: true, commit, tree: w.tree ?? sha('7'), head: sha('a'), files: o.paths.length, bytes: 10, left: w.sandboxLeft ?? [], blobs };
    },
    file: async (repo, commit, p) => { const r = w.files[p]; if (r instanceof Error) throw r; return typeof r === 'function' ? r(commit) : r ?? diffOf(p, 'plain text'); },
    restore: async (repo, branch) => { w.restores.push(branch); return { how: 'applied', branch: null }; },
  };
  const logs = [];
  const keep = makeKeep({ store: () => projects, remote: () => remote, mirrors, log: (m) => logs.push(m), git, snap, now: () => now });
  const id = projects.add({ name: 'App', root: 'app' }).id;
  projects.setLocalgit(id, () => ({ state: 'kept', repo: 'devos/app', remote: 'origin', auto, autoCommit: false, made: true, pushedAt: 5, lastError: null, heads: { main: sha('a') }, rejected: {} }));
  return { keep, projects, id, w, logs, tick: (ms) => { now += ms; } };
}
const mod = (...ps) => ps.map((p) => ({ path: p, code: 'M', add: 1, del: 0, binary: false, mtimeMs: 1, size: 5, type: 'file' }));
const fresh = (...ps) => ps.map((p) => ({ path: p, add: 1, mtimeMs: 1, size: 5, type: 'file' }));
const snapNets = (s) => s.w.nets.filter((r) => r.action === 'snapshot');

test('a clean tree pushes nothing and says nothing', async () => {
  const s = setup();
  await s.keep.snapshot(s.id);
  assert.deepEqual([s.w.builds.length, s.w.nets.length], [0, 0]);
  assert.equal(s.projects.localgit(s.id).snaps, undefined);
  const v = await s.keep.view(s.id);
  assert.deepEqual([v.snapshot, v.snapLeft, v.snapOff], [null, [], null]);
  assert.deepEqual(s.logs, []);
});

test('uncommitted work goes to refs/devos/snapshots/<branch> as a snapshot — never as a branch push — and the project says when', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('a.txt'); s.w.changes.untracked = fresh('b.txt');
  await s.keep.snapshot(s.id);
  assert.equal(s.w.nets.length, 1);
  const net = s.w.nets[0];
  assert.deepEqual([net.action, net.branch, net.dst, net.url], ['snapshot', 'main', 'main', URL]);
  assert.match(net.snapshot, /^[0-9a-f]{40}$/);
  assert.ok(!s.w.nets.some((r) => r.action === 'push' || r.action === 'publish'), 'no push of a branch, so none forced');
  const rec = s.projects.localgit(s.id);
  assert.deepEqual([rec.snaps.main.commit, rec.snaps.main.files, rec.snaps.main.left], [net.snapshot, 2, []]);
  assert.deepEqual(rec.heads, { main: sha('a') }, 'the record of the branches pushed is not touched');
  const v = await s.keep.view(s.id);
  assert.deepEqual([v.snapshot.branch, v.snapshot.files, v.snapshot.at > 0], ['main', 2, true]);
  // the same content again: nothing pushed, only the time kept is renewed
  s.tick(180000);
  await s.keep.snapshot(s.id);
  assert.equal(s.w.nets.length, 1, 'not pushed twice');
  assert.equal(s.projects.localgit(s.id).snaps.main.at, rec.snaps.main.at + 180000);
  assert.equal(s.projects.localgit(s.id).snaps.main.commit, net.snapshot);
  // committed meanwhile: the tree is clean, the entry goes, nothing is said
  s.w.changes = { staged: [], unstaged: [], untracked: [] };
  await s.keep.snapshot(s.id);
  assert.equal(s.projects.localgit(s.id).snaps, undefined);
  assert.equal(s.w.nets.length, 1);
});

test('a credential-named file is left out and named; one with a secret in the commit that would be pushed is left out, the commit built again without it', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('ok.txt', 'leak.txt'); s.w.changes.untracked = fresh('.env', 'notes/credentials.json');
  s.w.files['leak.txt'] = diffOf('leak.txt', `token = ${KEY}`);
  await s.keep.snapshot(s.id);
  assert.equal(s.w.builds.length, 2, 'built, scanned, built again without the file that failed');
  assert.deepEqual(s.w.builds[0].paths.sort(), ['leak.txt', 'ok.txt']);
  assert.deepEqual(s.w.builds[1].paths, ['ok.txt']);
  const why = Object.fromEntries(s.projects.localgit(s.id).snaps.main.left.map((l) => [l.path, l.why]));
  assert.match(why['.env'], /credential/);
  assert.match(why['notes/credentials.json'], /credential/);
  assert.match(why['leak.txt'], /secret/);
  assert.ok(!JSON.stringify(s.projects.localgit(s.id)).includes(KEY), 'the secret is in no record');
  assert.equal(snapNets(s).length, 1);
  assert.equal(snapNets(s)[0].snapshot, s.projects.localgit(s.id).snaps.main.commit);
  assert.ok(Object.keys(s.w.commits.get(snapNets(s)[0].snapshot)).every((p) => p === 'ok.txt'), 'the commit pushed holds only the file that passed');
  const v = await s.keep.view(s.id);
  assert.equal(v.snapLeft.length, 3);
  assert.ok(v.snapLeft.some((t) => t.startsWith('leak.txt: ')));
});

test('what is scanned is the blob that is pushed: a file that changes between two builds is scanned again, and never pushed unseen', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('a.txt', 'b.txt');
  // round 1: a.txt has blob 1 (clean); b.txt has a secret. Round 2: a.txt was rewritten meanwhile (blob 2) and holds a secret — the scan must see it
  let builds = 0;
  const realBuild = s.w.blobs;
  s.w.files['b.txt'] = diffOf('b.txt', `x = ${KEY}`);
  s.w.files['a.txt'] = (commit) => (s.w.commits.get(commit)['a.txt'] === sha('2') ? diffOf('a.txt', `y = ${KEY}`) : diffOf('a.txt', 'clean'));
  const origBlobs = s.w.blobs;
  Object.defineProperty(s.w, 'blobs', { get: () => ({ 'a.txt': builds++ === 0 ? sha('1') : sha('2'), 'b.txt': sha('3') }), set: () => {} });
  void realBuild; void origBlobs;
  await s.keep.snapshot(s.id);
  assert.equal(snapNets(s).length, 0, 'nothing pushed: both files were found to hold a secret');
  const left = s.projects.localgit(s.id).snaps.main.left.map((l) => l.path).sort();
  assert.deepEqual(left, ['a.txt', 'b.txt']);
});

test('a diff that cannot be read whole (cut, or the read failed) is left out: fail closed', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('big.txt', 'odd.txt', 'fine.txt');
  s.w.files['big.txt'] = { ...diffOf('big.txt', 'x'), truncated: true };
  s.w.files['odd.txt'] = new Error('git did not answer');
  await s.keep.snapshot(s.id);
  const why = Object.fromEntries(s.projects.localgit(s.id).snaps.main.left.map((l) => [l.path, l.why]));
  assert.match(why['big.txt'], /too large or odd to check/);
  assert.match(why['odd.txt'], /too large or odd to check/);
  assert.deepEqual(Object.keys(s.w.commits.get(snapNets(s)[0].snapshot)), ['fine.txt']);
  // a status cut short, a merge, a detached HEAD: no snapshot at all
  const t = setup();
  t.w.changes.unstaged = mod('a.txt');
  const cut = await makeSnapshot({ git: { status: async () => ({ repo: true, branch: 'main', detached: false, state: null, conflicts: [], truncated: true, staged: [], unstaged: mod('a.txt'), untracked: [] }) }, snap: { build: async () => { throw new Error('built'); } }, repo: '' });
  assert.match(cut.skipped, /too many/);
});

test('off while automatic pushes are off', async () => {
  const s = setup({ auto: false });
  s.w.changes.unstaged = mod('a.txt');
  await s.keep.snapshot(s.id);
  await s.keep.sweep();
  await s.keep.turnEnded('/workspace/app');
  assert.deepEqual([s.w.builds.length, s.w.nets.length], [0, 0]);
  assert.equal((await s.keep.view(s.id)).snapshot, null);
});

test('the sweep and the end of a turn both keep a snapshot, after the push of the branches', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('a.txt');
  await s.keep.sweep();
  assert.equal(snapNets(s).length, 1);
  const t = setup();
  t.w.changes.unstaged = mod('a.txt');
  await t.keep.turnEnded('/workspace/app');
  assert.equal(snapNets(t).length, 1);
});

test('a repository with a push mirror keeps none, says why, and the snapshots kept before it are taken off the server; a server that cannot say keeps none either', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('a.txt');
  await s.keep.snapshot(s.id);
  assert.equal(snapNets(s).length, 1);
  s.w.mirrored = true;
  s.w.changes.unstaged = mod('a.txt', 'c.txt');
  await s.keep.snapshot(s.id);
  assert.equal(s.w.builds.length, 1, 'nothing built once there is a mirror');
  assert.equal(snapNets(s).length, 1, 'no further push');
  assert.deepEqual([s.w.serverRefs, s.w.drops], [[], ['app']], 'the ref kept before is taken off the server');
  assert.deepEqual(s.w.syncs, [{ repo: 'app', direction: 'push' }], 'and the mirror is asked to sync');
  const rec = s.projects.localgit(s.id);
  assert.equal(rec.snaps, undefined);
  assert.match(rec.snapOff, /push mirror/);
  const v = await s.keep.view(s.id);
  assert.match(v.snapOff, /mirror/);
  assert.equal(v.snapshot, null);
  // the mirror goes: snapshots again
  s.w.mirrored = false;
  await s.keep.snapshot(s.id);
  assert.equal(snapNets(s).length, 2);
  assert.equal(s.projects.localgit(s.id).snapOff, undefined);
  // the server does not answer: no snapshot (fail closed)
  const f = setup();
  f.w.changes.unstaged = mod('a.txt');
  f.w.mirrorFails = true;
  await f.keep.snapshot(f.id);
  assert.deepEqual([f.w.builds.length, f.w.nets.length], [0, 0]);
});

test('Restore: the snapshot of the branch checked out is put back by the sandbox; none kept is a plain 409', async () => {
  const s = setup();
  await assert.rejects(s.keep.restore(s.id), (e) => e.status === 409 && /no uncommitted work is kept for main/.test(e.message));
  s.w.changes.unstaged = mod('a.txt');
  await s.keep.snapshot(s.id);
  const v = await s.keep.restore(s.id);
  assert.deepEqual(s.w.restores, ['main']);
  assert.deepEqual(v.restored, { how: 'applied', branch: null });
});

test('Push now renews the snapshot too (with pushes on); with pushes off it does not', async () => {
  const s = setup();
  s.w.changes.unstaged = mod('a.txt');
  await s.keep.pushNow(s.id);
  assert.equal(snapNets(s).length, 1);
  const off = setup({ auto: false });
  off.w.changes.unstaged = mod('a.txt');
  await off.keep.pushNow(off.id);
  assert.equal(snapNets(off).length, 0);
});

test('a file whose text has NUL bytes between its letters (UTF-16) is scanned with them taken out, and left out when it holds a token', async () => {
  const s = setup();
  s.w.changes = { staged: [], unstaged: mod('wide.cfg'), untracked: fresh('ok.txt') };
  s.w.files['wide.cfg'] = diffOf('wide.cfg', [...`token = ${KEY}`].join('\0'));
  await s.keep.snapshot(s.id);
  assert.deepEqual(s.w.builds.at(-1).paths, ['ok.txt'], 'the second build is without it');
  assert.deepEqual(s.projects.localgit(s.id).snaps.main.left.map((l) => l.path), ['wide.cfg']);
});

test('a file reported as deleted that is written again before the build is checked by name in the commit built: left out', async () => {
  const s = setup();
  s.w.changes = { staged: [], unstaged: [{ path: '.env', code: 'D', add: 0, del: 1, binary: false, mtimeMs: 1, size: 0, type: 'missing' }, ...mod('ok.txt')], untracked: [] };
  s.w.rewritten = ['.env'];   // (it is back by the time the sandbox builds)
  await s.keep.snapshot(s.id);
  assert.equal(s.w.builds.length, 2, 'built, found, built again without it');
  assert.deepEqual(s.w.builds[1].paths, ['ok.txt']);
  const why = Object.fromEntries(s.projects.localgit(s.id).snaps.main.left.map((l) => [l.path, l.why]));
  assert.match(why['.env'], /credential/);
  assert.ok(Object.keys(s.w.commits.get(snapNets(s)[0].snapshot)).every((p) => p === 'ok.txt'));
});

test('a mirror found: every snapshot ref the server lists is taken off, even one the record does not know, and the mirror is asked to sync; a failure is logged, never thrown', async () => {
  const s = setup({ mirrored: true });
  s.w.serverRefs = ['refs/devos/snapshots/old-branch'];   // (its entry was cleared when the tree went clean: the record has none)
  s.w.changes.unstaged = mod('a.txt');
  assert.equal(s.projects.localgit(s.id).snaps, undefined);
  await s.keep.snapshot(s.id);
  assert.deepEqual([s.w.serverRefs, s.w.syncs.length, s.w.builds.length], [[], 1, 0]);
  assert.match(s.projects.localgit(s.id).snapOff, /push mirror/);
  // nothing left on the server: no sync to ask for
  await s.keep.snapshot(s.id);
  assert.equal(s.w.syncs.length, 1);
  // the sync fails: logged, nothing thrown, the mode is kept
  const f = setup({ mirrored: true });
  f.w.serverRefs = ['refs/devos/snapshots/x']; f.w.syncFails = true; f.w.changes.unstaged = mod('a.txt');
  await f.keep.snapshot(f.id);
  assert.ok(f.logs.some((l) => /could not be asked to sync/.test(l)), f.logs.join('|'));
  assert.match(f.projects.localgit(f.id).snapOff, /push mirror/);
});

test('plan refuses a snapshot unless the remote is the built-in git server', async () => {
  const hosts = new GitHosts({ dir: path.join(ROOT, `plan${++n}`) });
  hosts.addLocalGit({ ca: CA, token: LTOK, account: 'devos' });
  hosts.add({ kind: 'github', auth: 'token', token: 'x'.repeat(20), username: 'octo' });
  const url = (u) => ({ result: { repo: true, root: '', branch: 'main', head: sha('a'), state: null, rewrites: 0, remotes: [{ name: 'origin', urls: [u], pushUrls: [] }],
    branches: [{ name: 'main', head: sha('a'), upstream: null }], remoteBranches: [], remoteHeads: {} } });
  let u = 'https://github.com/octo/app.git';
  const remote = makeGitRemote({ call: async () => url(u), store: hosts });
  await assert.rejects(remote.plan({ action: 'snapshot', repo: 'app', remote: 'origin', branch: 'main', snapshot: sha('c') }), (e) => e.status === 400 && /built-in git server/.test(e.message));
  u = URL;
  const pl = await remote.plan({ action: 'snapshot', repo: 'app', remote: 'origin', branch: 'main', snapshot: sha('c') });
  assert.equal(pl.host.builtin, 'localgit');
  // an ordinary push to the other host is still planned
  u = 'https://github.com/octo/app.git';
  assert.ok((await remote.plan({ action: 'push', repo: 'app', remote: 'origin', branch: 'main' })).planId);
});

test('snapshot scan depth follows media, not looks: an image is not left out; a text file with a NUL and control bytes holding pw= is; no media: full scan', async () => {
  const { vetted } = await import('../server/autocommit.mjs');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]), Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256))]);
  const ans = (t, media) => ({ media, files: [{ path: 'p.png', status: 'added', binary: false, symlink: false, cut: false, bad: false, hunks: [{ lines: [`+${t}`] }] }] });
  assert.equal(vetted(ans(png.toString('utf8'), 'image'), ['p.png']), null);
  assert.equal(vetted(ans(png.toString('latin1'), 'image'), ['p.png']), null);
  assert.ok(vetted(ans(png.toString('latin1'), null), ['p.png']), 'same bytes, no media: the full scan (left out is accepted)');
  const tok = ['ghp', '_', 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk1Ll2'].join('');
  assert.equal(vetted(ans(`\0\u0001${tok}\0\u0002`, 'image'), ['p.png'])?.kind, 'github-token');
  const ctl = '\0\u0080\u0081\u0082\u0083\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\u0084\u0085\ufffd\ufffddb_password=abc123\u0086\ufffd\u0087\ufffd';
  assert.ok(vetted(ans(ctl, null), ['p.png']), 'a text file with a NUL and many control bytes: full scan finds db_password=abc123');
});
