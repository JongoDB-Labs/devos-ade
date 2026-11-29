// The end-of-turn commit of a kept project (autocommit.mjs, keep.mjs; JON-1139): nothing on a clean tree, one commit marked
// by a trailer otherwise, never a secret (by name or by content) — and then nothing at all — never an ignored file, and the
// push that follows is keep.mjs's own. The sandbox's git is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoCommit, credentialPath, scanText, TRAILER, PAUSED } from '../server/autocommit.mjs';
import { scan } from '../server/secrets.mjs';
import { makeKeep } from '../server/keep.mjs';
import { localgitRecord } from '../server/projects.mjs';

// fake secrets are built here, never written whole
const GH = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const ent = (path, extra = {}) => ({ path, code: 'M', ...extra });
const entry = (path, lines = [], extra = {}) => ({ path, status: 'modified', binary: false, symlink: false, cut: false, bad: false, hunks: [{ lines: lines.map((l) => `+${l}`) }], ...extra });

// a stand-in for the sandbox's git: lines — path -> the added lines of its diff; binary — paths git calls binary; answer(o) — a
// test's own answer to a git.file call (undefined: the usual one); beforeCommit() — something that happens after the staging
function fakeGit({ unstaged = [], untracked = [], staged = [], lines = {}, binary = [], answer = null, extra = {}, stageFails = false, beforeCommit = null } = {}) {
  const calls = { stage: [], unstage: [], commit: [], file: [] };
  const index = new Set(staged.map((x) => x.path));
  const mk = (p, text = false) => entry(p, lines[p] ?? [], binary.includes(p) && !text ? { binary: true, hunks: [] } : {});
  const git = {
    calls, index,
    status: async () => ({ repo: true, branch: 'feat', detached: false, state: null, conflicts: [], truncated: false, staged, unstaged, untracked, ...extra }),
    file: async (repo, o) => {
      calls.file.push(o);
      const a = answer?.(o);
      if (a !== undefined) return a;
      return { files: o.scope === 'staged' && !o.path ? [...index].map((p) => mk(p)) : [mk(o.path, o.text === true)] };
    },
    stage: async (repo, paths) => {
      calls.stage.push(paths);
      if (stageFails && calls.stage.length === 2) throw new Error('index.lock exists');
      for (const p of paths) index.add(p);
      return { ok: true };
    },
    unstage: async (repo, paths) => { calls.unstage.push(paths); for (const p of paths) index.delete(p); return { ok: true }; },
    commit: async (repo, message) => { if (beforeCommit) beforeCommit(); calls.commit.push(message); return { ok: true, head: 'a'.repeat(40) }; },
  };
  return git;
}

test('a clean tree is no commit', async () => {
  const git = fakeGit();
  assert.deepEqual(await autoCommit({ git, repo: '' }), { committed: false, clean: true });
  assert.equal(git.calls.commit.length, 0);
  assert.equal(git.calls.stage.length, 0);
});

test('a dirty tree: the files staged by name, one commit with the trailer, nothing amended', async () => {
  const git = fakeGit({ unstaged: [ent('src/a.js')], untracked: [{ path: 'src/new.js' }], lines: { 'src/a.js': ['const a = 1;'] } });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, true);
  assert.deepEqual(git.calls.stage, [['src/a.js', 'src/new.js']]);
  assert.equal(git.calls.commit.length, 1);
  assert.match(git.calls.commit[0], new RegExp(`\\n\\n${TRAILER}\\n$`));
  assert.match(git.calls.commit[0], /src\/a\.js, src\/new\.js/);
});

test('files that are staged already are committed too, and scanned', async () => {
  const ok = fakeGit({ staged: [ent('x.txt')], lines: { 'x.txt': ['fine'] } });
  assert.equal((await autoCommit({ git: ok, repo: '' })).committed, true);
  assert.equal(ok.calls.stage.length, 0);
  const bad = fakeGit({ staged: [ent('x.txt')], lines: { 'x.txt': [`token = "${GH}"`] } });
  const out = await autoCommit({ git: bad, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.paused, /x\.txt/);
  assert.equal(bad.calls.commit.length, 0);
});

test('a .env by name: no commit at all, not even of the other files, and the notice says which', async () => {
  const git = fakeGit({ unstaged: [ent('src/a.js')], untracked: [{ path: '.env' }] });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, false);
  assert.ok(out.paused.startsWith(PAUSED));
  assert.match(out.paused, /\.env/);
  assert.match(out.paused, /commit manually/);
  assert.equal(git.calls.stage.length, 0);
  assert.equal(git.calls.commit.length, 0);
});

test('credential file names', () => {
  for (const p of ['.env', '.env.local', 'app/.env.production', 'k.pem', 'a/b.key', 'x.p12', 'x.pfx', 'x.keystore', 'id_rsa', 'id_ed25519', '.netrc', 'h/.ssh/config', 'aws-credentials', 'credentials.json', 'my-secret-token.json', '.ENV', '.Env.local', '.envrc', 'prod.tfvars', 'terraform.tfstate', 'secrets.yml', 'config/secrets.json', '.pgpass', 'k.p8', 'a.jks', 'a.ppk', '.htpasswd', 'kubeconfig', 'server.key.bak', 'cert.pem~', '.env.orig', 'id_rsa.bak']) {
    assert.equal(credentialPath(p), true, p);
  }
  for (const p of ['.env.example', '.env.sample', '.env.template', 'id_rsa.pub', 'package.json', '.npmrc', 'src/token.ts', 'README.md', 'tsconfig.json', 'keyboard.js', '.env.example.bak', 'id_rsa.pub', 'app.jsx']) {
    assert.equal(credentialPath(p), false, p);
  }
});

test('a deleted .env is not a secret being committed', async () => {
  const git = fakeGit({ unstaged: [{ path: '.env', code: 'D' }] });
  assert.equal((await autoCommit({ git, repo: '' })).committed, true);
});

test('a source file with a secret-shaped token (by content): no commit, the value is not in the notice', async () => {
  const git = fakeGit({ unstaged: [ent('src/a.js'), ent('src/cfg.js')], lines: { 'src/cfg.js': [`const token = "${GH}";`] } });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.paused, /src\/cfg\.js/);
  assert.ok(!out.paused.includes(GH));
  assert.equal(git.calls.stage.length, 0);
  assert.equal(git.calls.commit.length, 0);
  const keyBlock = fakeGit({ untracked: [{ path: 'notes.txt' }], lines: { 'notes.txt': ['-----BEGIN RSA PRIVATE KEY-----', 'MIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu', '-----END RSA PRIVATE KEY-----'] } });
  assert.equal((await autoCommit({ git: keyBlock, repo: '' })).committed, false);
});

test('a clean package.json edit and .npmrc are committed (not blocked by name)', async () => {
  const git = fakeGit({ unstaged: [ent('package.json'), ent('.npmrc')],
    lines: { 'package.json': ['  "version": "1.2.4",', '  "scripts": { "test": "node --test" }'], '.npmrc': ['registry=https://registry.npmjs.org/'] } });
  assert.equal((await autoCommit({ git, repo: '' })).committed, true);
});

test('a token in an .npmrc is caught by content', async () => {
  const git = fakeGit({ unstaged: [ent('.npmrc')], lines: { '.npmrc': [`//registry.npmjs.org/:_authToken=${['npm', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('')}`] } });
  assert.equal((await autoCommit({ git, repo: '' })).committed, false);
});

test('an ignored file is not in the status, so it is never staged; binaries are not scanned', async () => {
  const git = fakeGit({ unstaged: [ent('logo.png')], binary: ['logo.png'] });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, true);
  assert.deepEqual(git.calls.stage.flat(), ['logo.png']);
});

test('a merge in progress, a detached head, conflicts, or too many files: paused, nothing committed', async () => {
  for (const extra of [{ state: 'merge' }, { detached: true }, { conflicts: [{ path: 'a', code: 'UU' }] }, { truncated: true }]) {
    const git = fakeGit({ unstaged: [ent('a.js')], extra });
    const out = await autoCommit({ git, repo: '' });
    assert.equal(out.committed, false);
    assert.ok(out.paused, JSON.stringify(extra));
    assert.equal(git.calls.commit.length, 0);
  }
});

test('150 files are staged in groups', async () => {
  const many = Array.from({ length: 150 }, (_, i) => ent(`f${i}.txt`));
  const git = fakeGit({ unstaged: many });
  assert.equal((await autoCommit({ git, repo: '' })).committed, true);
  assert.deepEqual(git.calls.stage.map((g) => g.length), [100, 50]);
});

const KEY = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu', '-----END RSA PRIVATE KEY-----'];

test('fails closed: a file git.file could not give whole is a pause, never a commit', async () => {
  const big = (o) => (o.path === 'big.txt' ? { files: [], truncated: true } : undefined);   // (an untracked file over 256 KiB, a key inside)
  const g1 = fakeGit({ untracked: [{ path: 'big.txt' }, { path: 'ok.txt' }], answer: big });
  const o1 = await autoCommit({ git: g1, repo: '' });
  assert.equal(o1.committed, false);
  assert.match(o1.paused, /big\.txt could not be checked/);
  assert.equal(g1.calls.stage.length, 0);
  assert.equal(g1.calls.commit.length, 0);
  // a line over 10,000 characters: the key after the cut is not seen
  const g2 = fakeGit({ unstaged: [ent('long.js')], answer: () => ({ files: [entry('long.js', ['x'.repeat(10001)], { cut: true })] }) });
  const o2 = await autoCommit({ git: g2, repo: '' });
  assert.equal(o2.committed, false);
  assert.match(o2.paused, /long\.js/);
  assert.equal(g2.calls.commit.length, 0);
  // a patch over 2 MiB
  const g3 = fakeGit({ unstaged: [ent('a.js')], answer: () => ({ files: [entry('a.js', ['x'])], truncated: true }) });
  assert.equal((await autoCommit({ git: g3, repo: '' })).committed, false);
  // a file git.file gave no entry for (a wanted path that is not a deletion or a binary)
  const g4 = fakeGit({ unstaged: [ent('lost.js')], answer: () => ({ files: [] }) });
  assert.equal((await autoCommit({ git: g4, repo: '' })).committed, false);
  // malformed
  const g5 = fakeGit({ unstaged: [ent('odd.js')], answer: () => ({ files: [entry('odd.js', [], { bad: true })] }) });
  assert.equal((await autoCommit({ git: g5, repo: '' })).committed, false);
  // a staged diff cut
  const g6 = fakeGit({ staged: [ent('s.js')], answer: () => ({ files: [], truncated: true }) });
  assert.equal((await autoCommit({ git: g6, repo: '' })).committed, false);
  // a real binary stays allowed, and so does a deletion
  const g7 = fakeGit({ unstaged: [ent('logo.png'), { path: 'old.js', code: 'D' }], binary: ['logo.png'] });
  assert.equal((await autoCommit({ git: g7, repo: '' })).committed, true);
});

test('the staged files are checked once more, whole, before the commit: a file staged meanwhile with a secret is caught', async () => {
  const g = fakeGit({ unstaged: [ent('a.js')], lines: { 'a.js': ['ok'], 'late.txt': KEY } });
  g.stage = ((stage) => async (repo, paths) => { const r = await stage(repo, paths); g.index.add('late.txt'); return r; })(g.stage);
  const out = await autoCommit({ git: g, repo: '' });
  assert.equal(out.committed, false);
  assert.ok(out.paused);
  assert.equal(g.calls.commit.length, 0);
  assert.ok(!g.index.has('a.js'), 'what was staged here is put back');
});

test('the staged set that is not the vetted set is a pause (an extra clean file too), and the final scan must be whole', async () => {
  const g = fakeGit({ unstaged: [ent('a.js')], lines: { 'a.js': ['ok'] } });
  g.stage = ((stage) => async (repo, paths) => { const r = await stage(repo, paths); g.index.add('extra.txt'); return r; })(g.stage);
  const out = await autoCommit({ git: g, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.paused, /not what was checked/);
  const g2 = fakeGit({ unstaged: [ent('a.js')], answer: (o) => (o.scope === 'staged' ? { files: [entry('a.js')], truncated: true } : undefined) });
  assert.equal((await autoCommit({ git: g2, repo: '' })).committed, false);
  assert.equal(g2.calls.commit.length, 0);
});

test('a stage that fails midway puts back what was staged, says why, and commits nothing', async () => {
  const many = Array.from({ length: 150 }, (_, i) => ent(`f${i}.txt`));
  const g = fakeGit({ unstaged: many, stageFails: true });
  const out = await autoCommit({ git: g, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.error, /could not stage.*index\.lock/);
  assert.equal(g.index.size, 0, 'nothing is left staged');
  assert.equal(g.calls.commit.length, 0);
  // a file you staged yourself stays staged
  const g2 = fakeGit({ staged: [ent('mine.txt')], unstaged: many, stageFails: true });
  await autoCommit({ git: g2, repo: '' });
  assert.deepEqual([...g2.index], ['mine.txt']);
});

test('a throw in finding the project folder is told on the record, and the push step still runs', async () => {
  const k = keepWith({ git: fakeGit({ unstaged: [ent('a.js')] }) });
  const store = k.store;
  store.rootOf = () => { throw new Error('no such project'); };
  let looked = 0;
  const localgit = store.localgit;
  store.localgit = (...a) => { looked++; return localgit(...a); };
  await k.keep.turnEnded('/w');
  assert.match(k.rec().lastError, /Auto-sync could not commit/);
  assert.ok(looked >= 3, 'trigger (the push) still ran after the commit step failed');
});

// --- keep.mjs: the toggle, and the turn's end ---
function keepWith({ git, rec = {}, onPush = () => {} } = {}) {
  let r = localgitRecord({ state: 'kept', repo: 'me/proj', remote: 'origin', autoCommit: true, heads: {}, rejected: {}, ...rec });
  const logs = [];
  const store = {
    localgit: () => r, get: () => ({ id: 'ws', name: 'p' }), keptIds: () => ['ws'], folderOf: () => ({ id: 'ws' }), rootOf: () => ({ rel: '', mode: 'rw' }),
    setLocalgit: (id, fn) => { r = localgitRecord(fn(r)); return r; },
  };
  const pushes = [];
  const remote = { state: async () => { pushes.push('look'); return { repo: false }; } };
  const keep = makeKeep({ store: () => store, remote: () => remote, mirrors: { owner: () => 'me' }, git, log: (m) => logs.push(m) });
  return { keep, store, pushes, logs, rec: () => r };
}

test('the record: autoCommit is false unless it is true', () => {
  assert.equal(localgitRecord({ state: 'kept', repo: 'me/p', remote: 'origin' }).autoCommit, false);
  assert.equal(localgitRecord({ state: 'kept', repo: 'me/p', remote: 'origin', autoCommit: 'yes' }).autoCommit, false);
  assert.equal(localgitRecord({ state: 'kept', repo: 'me/p', remote: 'origin', autoCommit: true }).autoCommit, true);
});

test('setAutoCommit: set, persisted, checked', async () => {
  const k = keepWith({ git: fakeGit(), rec: { autoCommit: false } });
  assert.equal(k.rec().autoCommit, false);
  assert.equal((await k.keep.setAutoCommit('ws', true)).autoCommit, true);
  assert.equal(k.rec().autoCommit, true);
  await assert.rejects(k.keep.setAutoCommit('ws', 'on'), /true or false/);
  assert.equal((await k.keep.setAutoCommit('ws', false)).autoCommit, false);
});

test('turn ended, on, dirty: one commit, then the push look; clean: no second commit', async () => {
  const git = fakeGit({ unstaged: [ent('a.js')] });
  const k = keepWith({ git });
  await k.keep.turnEnded('/w');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(git.calls.commit.length, 1);
  assert.ok(k.pushes.length >= 1, 'the push run follows');
  const clean = fakeGit();
  const k2 = keepWith({ git: clean });
  await k2.keep.turnEnded('/w');
  assert.equal(clean.calls.commit.length, 0);
});

test('turn ended, off: nothing is committed', async () => {
  const git = fakeGit({ unstaged: [ent('a.js')] });
  const k = keepWith({ git, rec: { autoCommit: false } });
  await k.keep.turnEnded('/w');
  assert.equal(git.calls.commit.length, 0);
  assert.equal(git.calls.file.length, 0);
});

test('a pause is told on the record, and taken off by a later good turn; a .env turn does not push', async () => {
  const git = fakeGit({ untracked: [{ path: '.env' }] });
  const k = keepWith({ git });
  await k.keep.turnEnded('/w');
  assert.match(k.rec().lastError, /^Auto-sync paused this turn/);
  assert.equal(git.calls.commit.length, 0);
  git.status = async () => ({ repo: true, branch: 'm', detached: false, state: null, conflicts: [], truncated: false, staged: [], unstaged: [ent('a.js')], untracked: [] });
  await k.keep.turnEnded('/w');
  assert.equal(k.rec().lastError, null);
  assert.equal(git.calls.commit.length, 1);
});

test('two turns ending at once make one commit each in turn, never at the same time', async () => {
  let live = 0, max = 0;
  const git = fakeGit({ unstaged: [ent('a.js')] });
  const commit = git.commit;
  git.commit = async (...a) => { live++; max = Math.max(max, live); await new Promise((r) => setTimeout(r, 10)); live--; return commit(...a); };
  const k = keepWith({ git });
  await Promise.all([k.keep.turnEnded('/w'), k.keep.turnEnded('/w')]);
  assert.equal(max, 1);
});

// JON-1149: a file git calls binary (a NUL in its first 8000 bytes: UTF-16 text) is asked for again as text and scanned
test('a binary file holding a token (a UTF-16 config) under an ordinary name: paused, naming the file, nothing committed', async () => {
  const git = fakeGit({ unstaged: [ent('conf/app.cfg')], binary: ['conf/app.cfg'], lines: { 'conf/app.cfg': [`t\0o\0k\0e\0n\0=\0${GH}`] } });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.paused, /conf\/app\.cfg/);
  assert.equal(git.calls.commit.length, 0);
  assert.equal(git.calls.stage.length, 0);
  // the letters apart by NULs (as UTF-16 writes them) are caught too
  const spread = [...GH].join('\0');
  const g2 = fakeGit({ untracked: [{ path: 'u16.ini' }], binary: ['u16.ini'], lines: { 'u16.ini': [`k\0=\0${spread}`] } });
  const o2 = await autoCommit({ git: g2, repo: '' });
  assert.equal(o2.committed, false);
  assert.match(o2.paused, /u16\.ini/);
});

test('a small ordinary binary (an icon) is scanned and committed', async () => {
  const git = fakeGit({ unstaged: [ent('logo.png')], binary: ['logo.png'], lines: { 'logo.png': ['\x89PNG\r\n\x1a\n\0\0\0\rIHDR\x01\x02\x03'] } });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, true);
  assert.deepEqual(git.calls.stage, [['logo.png']]);
});

test('a binary file that cannot be read whole as text: paused "could not be checked", nothing committed', async () => {
  for (const cut of [{ truncated: true }, { cutFile: true }, { missing: true }]) {
    const git = fakeGit({ unstaged: [ent('big.bin')], binary: ['big.bin'],
      answer: (o) => (o.text !== true ? undefined
        : cut.truncated ? { files: [], truncated: true } : cut.cutFile ? { files: [entry('big.bin', ['x'], { cut: true })] } : { files: [] }) });
    const out = await autoCommit({ git, repo: '' });
    assert.equal(out.committed, false, JSON.stringify(cut));
    assert.match(out.paused, /big\.bin could not be checked for secrets/);
    assert.equal(git.calls.commit.length, 0);
  }
});

test('git.file is asked with text: true only for the binary path, never for a text file', async () => {
  const git = fakeGit({ unstaged: [ent('a.js'), ent('b.bin')], untracked: [{ path: 'new.txt' }], binary: ['b.bin'], lines: { 'a.js': ['x'], 'new.txt': ['y'] } });
  assert.equal((await autoCommit({ git, repo: '' })).committed, true);
  const asked = git.calls.file.filter((o) => o.text === true);
  assert.ok(asked.length >= 2, 'once in step 2, once in the final recheck');
  assert.ok(asked.every((o) => o.path === 'b.bin'));
  assert.ok(git.calls.file.filter((o) => o.path === 'a.js' || o.path === 'new.txt').every((o) => o.text === undefined));
});

test('the staged scope and the final recheck both cover a binary file', async () => {
  // staged already: step 2's whole-staged answer lists it as binary
  const g1 = fakeGit({ staged: [ent('s.cfg')], binary: ['s.cfg'], lines: { 's.cfg': [`k=${GH}`] } });
  const o1 = await autoCommit({ git: g1, repo: '' });
  assert.equal(o1.committed, false);
  assert.match(o1.paused, /s\.cfg/);
  assert.deepEqual(g1.calls.file.at(-1), { scope: 'staged', path: 's.cfg', text: true });
  // changed after the first looks (the final recheck sees it): the text answer of the recheck is what pauses
  let n = 0;
  const g2 = fakeGit({ unstaged: [ent('late.cfg')], binary: ['late.cfg'], answer: (o) => (o.text === true && ++n > 1 ? { files: [entry('late.cfg', [`k=${GH}`])] } : undefined) });
  const o2 = await autoCommit({ git: g2, repo: '' });
  assert.equal(o2.committed, false);
  assert.match(o2.paused, /late\.cfg/);
  assert.equal(g2.calls.commit.length, 0);
  assert.deepEqual(g2.calls.unstage, [['late.cfg']], 'what was staged here is put back');
});

// JON-1149 (2): real binary data is told from wide text, and only fixed-shape tokens are looked for in it
const pngLike = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]), Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256))]);
const jpegLike = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]), Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 101 + 7) % 256))]);
const u16le = (t) => Buffer.from(t, 'utf16le');
const GHT = ['ghp', '_', 'Qw1Er2Ty3Ui4Op5As6Df7Gh8Jk9Lz0Xc1Vb2'].join('');

test('the url-password probe: findings in a PNG-like text by the plain scan, none as real binary; a fixed-shape token inside it is still found', () => {
  const t = pngLike().toString('latin1');
  assert.ok(scan(t).filter((f) => f.kind === 'url-password').length > 0, 'the plain scan flags it (the cause)');
  assert.deepEqual(scanText(t, 'image'), []);
  assert.deepEqual(scanText(pngLike().toString('utf8'), 'image'), []);
  assert.ok(scanText(t).length > 0, 'the same bytes with no media get the full scan (a false positive: it pauses, never passes)');
  const hidden = Buffer.concat([pngLike(), Buffer.from(` ${GHT} `), jpegLike()]).toString('latin1');
  assert.equal(scanText(hidden, 'image')[0]?.kind, 'github-token');
});

test('wide text is scanned in full: a UTF-16 password line is found (a heuristic kind)', () => {
  const pw = ['Zx9', 'Qw8', 'Er7', 'Ty6', 'Ui5', 'Op4'].join('') + '!kL3';
  const t = u16le(`database password = ${pw}\n`).toString('latin1');
  assert.ok(scanText(t).length > 0);
});

test('a real-binary image whose text answer is cut: committed; with a token in its head: paused', async () => {
  const head = pngLike().toString('latin1');
  const cutAns = (extra = '', media = 'image') => (o) => (o.text === true ? { files: [entry('pic.png', [head + extra], { cut: true })], truncated: true, media } : undefined);
  const ok = fakeGit({ untracked: [{ path: 'pic.png' }], binary: ['pic.png'], answer: cutAns() });
  assert.equal((await autoCommit({ git: ok, repo: '' })).committed, true);
  const bad = fakeGit({ untracked: [{ path: 'pic.png' }], binary: ['pic.png'], answer: cutAns(` ${GHT} `) });
  const out = await autoCommit({ git: bad, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.paused, /pic\.png/);
});

test('wide text cut, nothing read, a bad file, or a text answer still marked binary: paused "could not be checked"', async () => {
  const wide = u16le('a = 1\n'.repeat(50)).toString('latin1');
  const cases = {
    wide: { files: [entry('w.cfg', [wide], { cut: true })], truncated: true },
    nothing: { files: [], truncated: true },
    bad: { files: [entry('w.cfg', [], { bad: true })] },
    stillBinary: { files: [entry('w.cfg', [], { binary: true })] },
  };
  for (const [name, ans] of Object.entries(cases)) {
    const git = fakeGit({ unstaged: [ent('w.cfg')], binary: ['w.cfg'], answer: (o) => (o.text === true ? ans : undefined) });
    const out = await autoCommit({ git, repo: '' });
    assert.equal(out.committed, false, name);
    assert.match(out.paused, /w\.cfg could not be checked for secrets/, name);
  }
});

test('a real binary not read whole is committed only when its own first bytes say it is media', async () => {
  const head = pngLike().toString('latin1');
  for (const [media, committed] of [['image', true], ['font', true], ['audio', true], ['video', true], [null, false], [undefined, false], ['database', false]]) {
    const git = fakeGit({ untracked: [{ path: 'pic.png' }], binary: ['pic.png'], answer: (o) => (o.text === true ? { files: [entry('pic.png', [head], { cut: true })], truncated: true, media } : undefined) });
    const out = await autoCommit({ git, repo: '' });
    assert.equal(out.committed, committed, String(media));
    if (!committed) assert.match(out.paused, /pic\.png/);
  }
});

test('printable runs: probe images and random bytes give no finding; a database with text past 64 Ki, and a UTF-16 one, do', () => {
  let x = 0x9e3779b9;
  const rnd = Buffer.alloc(1 << 20);
  for (let i = 0; i < rnd.length; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; rnd[i] = x & 255; }
  for (const enc of ['latin1', 'utf8']) {
    assert.deepEqual(scanText(pngLike().toString(enc), 'image'), [], `png ${enc}`);
    assert.deepEqual(scanText(rnd.toString(enc), 'image'), [], `random ${enc}`);
  }
  const pw = ['Zx9', 'Qw8', 'Er7', 'Ty6', 'Ui5', 'Op4'].join('') + '!kL3';
  const rows = `row: password = ${pw}\nlink https://user:pass${'w'}ord@db.example.invalid/x\n`;
  const db = (mid) => Buffer.concat([Buffer.from('SQLite format 3\0'), rnd.subarray(0, 70000), mid, rnd.subarray(70000, 90000)]);
  const found = scanText(db(Buffer.from(rows)).toString('latin1'), 'image');
  assert.ok(found.length > 0 && found.every((f) => f.kind !== 'url-password' || true));
  assert.ok(found.some((f) => f.kind === 'url-password') || found.some((f) => f.kind === 'assignment' || f.kind === 'named'), JSON.stringify(found.map((f) => f.kind)));
  assert.ok(scanText(db(u16le(rows)).toString('latin1'), 'image').length > 0, 'UTF-16 region');
});

// JON-1149 round 4: the scan depth is decided by media, not by how printable the content looks; a big untracked image is committed
const big = (head, n = 300 << 10) => Buffer.concat([head, Buffer.alloc(n, 0x41)]);
// a stand-in for bn-coded on an untracked file over the cap: nothing (truncated) without text, the head + media + truncated with it
// (once staged, the whole-staged answer lists it as a binary, and its text answer is cut at the patch cap)
const overCap = (path, bytes, media) => (o) => (o.text === true
  ? { files: [entry(path, [bytes.subarray(0, 256 << 10).toString('latin1')], { cut: true })], truncated: true, media }
  : o.scope === 'staged' ? { files: [entry(path, [], { binary: true })] } : { files: [], truncated: true });
test('an untracked file over the cap: an image is committed; a database or a text file pauses', async () => {
  const png = big(pngLike());
  for (const [name, bytes, media, committed] of [['pic.png', png, 'image', true], ['db.sqlite3', big(Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(50, 1)])), null, false],
    ['notes.txt', Buffer.alloc(300 << 10, 0x61), null, false]]) {
    const git = fakeGit({ untracked: [{ path: name }], answer: overCap(name, bytes, media) });
    const out = await autoCommit({ git, repo: '' });
    assert.equal(out.committed, committed, name);
    if (!committed) assert.match(out.paused, new RegExp(`${name.replace('.', '\\.')} could not be checked for secrets`));
  }
});
test('a whole small file: a non-media binary with a short heuristic secret pauses; a mostly-0xFF image with media is committed', async () => {
  const sec = 'API_KEY=short1';
  const bad = fakeGit({ untracked: [{ path: 'x.dat' }], binary: ['x.dat'], lines: { 'x.dat': [`\0\u0001\u0002\ufffd\ufffd\ufffd\ufffd${sec}\0\u0003\ufffd\ufffd`] } });
  const o1 = await autoCommit({ git: bad, repo: '' });
  assert.equal(o1.committed, false);
  assert.match(o1.paused, /x\.dat/);
  const ff = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), Buffer.alloc(3000, 0xff), Buffer.from('a:b@c')]).toString('latin1');
  const ok = fakeGit({ untracked: [{ path: 'ff.png' }], binary: ['ff.png'], lines: { 'ff.png': [ff] }, answer: (o) => (o.text === true ? { files: [entry('ff.png', [ff])], media: 'image' } : undefined) });
  assert.equal((await autoCommit({ git: ok, repo: '' })).committed, true);
});

test('an untracked text file over the cap that starts like a weak media signature ("BMW,") pauses: no NUL in what was read', async () => {
  const csv = Buffer.from('BMW,make,model\n'.repeat(20000));
  const git = fakeGit({ untracked: [{ path: 'cars.csv' }], answer: (o) => (o.text === true
    ? { files: [entry('cars.csv', csv.subarray(0, 256 << 10).toString('latin1').split('\n'), { cut: true })], truncated: true, media: 'image' }
    : o.scope === 'staged' ? { files: [entry('cars.csv', [], { binary: true })] } : { files: [], truncated: true }) });
  const out = await autoCommit({ git, repo: '' });
  assert.equal(out.committed, false);
  assert.match(out.paused, /cars\.csv could not be checked for secrets/);
});
