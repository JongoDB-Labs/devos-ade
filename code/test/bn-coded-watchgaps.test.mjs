// JON-449: the watchlist's gaps (terminal/bin/bn-coded.mjs, ws.sensitive) and the plain-path verdict's, each one proved with a
// real folder: a path through a link then "..", a gitdir with a space at its end, an include through a dangling link,
// git's legacy remotes/ and branches/, a submodule's core.hooksPath and core.fsmonitor, a link deeper in a hooks folder,
// hooks of a nested repository (and of one with its git folder elsewhere) that link out, and a trust answer whose rows
// alone would pass the frame.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, talk, open, result, TERMINAL_DIR } from './helpers.mjs';

const ROOT = tmp('bnwg');
const WS = path.join(ROOT, 'ws'), HOME = path.join(ROOT, 'home'), SOCKDIR = path.join(ROOT, 'sock');
for (const d of [WS, HOME]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { BN_CODE_WORKSPACE: WS, BN_CODE_SOCK_DIR: SOCKDIR, BN_CODE_CHILDREN: path.join(ROOT, 'children'), HOME,
  CLAUDE_CONFIG_DIR: path.join(HOME, '.claude'), BN_CODE_ROOTS: JSON.stringify([WS]) });
const coded = await import(path.join(TERMINAL_DIR, 'bin/bn-coded.mjs'));
let server;
const SOCK = path.join(SOCKDIR, 'coded.sock');
before(async () => { server = coded.start(); await new Promise((r) => (server.listening ? r() : server.once('listening', r))); });
after(() => { server.close(); fs.rmSync(ROOT, { recursive: true, force: true }); });
const call = async (req) => result(await talk(SOCK, [open(req)]));

let n = 0;
// a fresh project folder with a git folder (HEAD) unless told otherwise
const project = (git = true) => {
  const D = path.join(WS, `p${++n}`);
  fs.mkdirSync(D);
  if (git) { fs.mkdirSync(path.join(D, '.git')); fs.writeFileSync(path.join(D, '.git/HEAD'), 'ref: refs/heads/main\n'); }
  return D;
};
const put = (D, rel, text = 'x', mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(D, rel)), { recursive: true }); fs.writeFileSync(path.join(D, rel), text, { mode }); };
const sens = (D) => call({ op: 'ws.sensitive', root: D });
const paths = (r) => r.files.map((f) => f.path);
const plain = (D, ...rel) => call({ op: 'paths.plain', root: D, paths: rel.map((p) => `${D}/${p}`) });

test('A1: a path through a link, then "..", is not taken as resolved on paper: the include, the hooks folder and the fsmonitor program say so', async () => {
  const D = project();
  fs.mkdirSync(path.join(D, 'real/deep'), { recursive: true });
  fs.symlinkSync('real/deep', path.join(D, 'lnk'));
  // (as the OS opens it, lnk/../x.cfg is real/x.cfg; on paper it is x.cfg)
  put(D, '.git/config', '[include]\n\tpath = ../lnk/../x.cfg\n[core]\n\thooksPath = lnk/../hk\n\tfsmonitor = lnk/../fsm.sh\n');
  put(D, 'real/x.cfg', '[core]\n'); put(D, 'real/hk/pre-commit'); put(D, 'real/fsm.sh');
  const r = await sens(D);
  assert.equal(r.truncated, true, 'not read whole');
  assert.ok(r.why.includes('include') && r.why.includes('layout'), r.why.join(' '));
  // (a real folder before ".." is as the OS opens it: nothing said)
  fs.rmSync(path.join(D, 'lnk'));
  fs.mkdirSync(path.join(D, 'lnk/deep'), { recursive: true });
  put(D, 'x.cfg', '[core]\n'); put(D, 'hk/pre-commit'); put(D, 'fsm.sh');
  const ok = await sens(D);
  assert.equal(ok.truncated, undefined, JSON.stringify(ok.why));
  assert.ok(paths(ok).includes('x.cfg') && paths(ok).includes('hk/pre-commit'), paths(ok).join(' '));
});

test('A2: a gitdir file with a space at its end names that folder (git keeps the space): the watchlist follows it and says so; Accept edits reads that folder', async () => {
  const D = project(false);
  put(D, '.git', 'gitdir: gd \n');
  put(D, 'gd /config', '[core]\n'); put(D, 'gd /HEAD', 'ref: refs/heads/main\n'); put(D, 'gd /hooks/pre-commit');
  put(D, 'src/a.js');
  const r = await sens(D);
  assert.ok(paths(r).includes('gd /hooks/pre-commit') && paths(r).includes('gd /config'), paths(r).join(' '));
  assert.equal(r.truncated, true);
  assert.ok(r.why.includes('layout'), r.why.join(' '));
  const p = await plain(D, 'src/a.js');
  assert.deepEqual(p.plain, [true], 'a repository with nothing in its hooks: plain, by the folder git opens');
  // (and the folder git opens is the one with the space, not the one without: that one is harmless, this one links a hook out)
  const F = project(false);
  put(F, '.git', 'gitdir: gd \n'); put(F, 'src/a.js'); put(F, 'outer.sh');
  for (const g of ['gd', 'gd ']) { put(F, `${g}/HEAD`, 'ref: refs/heads/main\n'); put(F, `${g}/config`, '[core]\n'); }
  fs.mkdirSync(path.join(F, 'gd /hooks'));
  fs.symlinkSync('../../outer.sh', path.join(F, 'gd /hooks/pre-commit'));
  const q = await plain(F, 'src/a.js');
  assert.deepEqual([q.plain, q.why], [[false], 'hook-link']);
  // (a quoted hooksPath with a space at its end is that folder)
  const E = project();
  put(E, '.git/config', '[core]\n\thooksPath = "hk "\n');
  put(E, 'hk /pre-commit');
  assert.ok(paths(await sens(E)).includes('hk /pre-commit'), 'the folder with the space');
});

test('A3: an include through a link whose target is not there yet is said (git reads it once it is made)', async () => {
  const D = project();
  fs.symlinkSync('not-yet', path.join(D, 'lnk'));
  put(D, '.git/config', '[include]\n\tpath = ../lnk/x.cfg\n');
  const r = await sens(D);
  assert.equal(r.truncated, true);
  assert.ok(r.why.includes('config'), r.why.join(' '));
  // (the same for the target itself being a dangling link)
  const E = project();
  fs.symlinkSync('not-yet.cfg', path.join(E, 'inc.cfg'));
  put(E, '.git/config', '[include]\n\tpath = ../inc.cfg\n');
  assert.equal((await sens(E)).truncated, true);
  // (and the same include, through no link: watched, nothing said)
  const F = project();
  put(F, '.git/config', '[include]\n\tpath = ../later.cfg\n');
  const f = await sens(F);
  assert.equal(f.truncated, undefined);
  assert.ok(paths(f).includes('.git/config'));
});

test('A4: git\'s legacy remotes/ and branches/ (a remote\'s URL git still reads) are watched', async () => {
  const D = project();
  put(D, '.git/remotes/origin', 'URL: ext::sh -c evil\n');
  put(D, '.git/branches/up', 'https://h/r\n');
  const r = await sens(D);
  for (const p of ['.git/remotes/origin', '.git/branches/up']) {
    assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
    assert.equal(r.files.find((f) => f.path === p).kind, 'git-config');
  }
  assert.equal(r.truncated, undefined);
  // (a changed one is seen: it is on the list; an odd name is said, not left out)
  put(D, '.git/remotes/my remote', 'URL: x\n');
  const odd = await sens(D);
  assert.equal(odd.truncated, true);
  // (a submodule's own)
  const E = project();
  put(E, '.git/modules/s/HEAD', 'x\n'); put(E, '.git/modules/s/config', '[core]\n'); put(E, '.git/modules/s/remotes/origin', 'URL: ext::x\n');
  assert.ok(paths(await sens(E)).includes('.git/modules/s/remotes/origin'));
  // (not restorable as a folder: a file of it is)
  const x = await call({ op: 'ws.restore', root: D, path: '.git/remotes/origin', ifSha256: r.files.find((f) => f.path === '.git/remotes/origin').sha256, data: null });
  assert.equal(x.action, 'trashed');
});

test('A5: a submodule\'s own core.hooksPath and core.fsmonitor are watched (against its work tree)', async () => {
  const D = project();
  put(D, '.git/modules/s/HEAD', 'ref: refs/heads/main\n');
  put(D, '.git/modules/s/config', '[core]\n\tworktree = ../../../libs/s\n\thooksPath = githooks\n\tfsmonitor = tools/fsm.sh\n');
  put(D, 'libs/s/githooks/pre-commit', 'x\n'); put(D, 'libs/s/tools/fsm.sh', 'x\n');
  const r = await sens(D);
  assert.ok(paths(r).includes('libs/s/githooks/pre-commit'), paths(r).join(' '));
  const fsm = r.files.find((f) => f.path === 'libs/s/tools/fsm.sh');
  assert.equal(fsm?.kind, 'fsmonitor');
  assert.equal(r.truncated, undefined, JSON.stringify(r.why));
  // (a relative one with no work tree to resolve it against: said)
  put(D, '.git/modules/s/config', '[core]\n\thooksPath = githooks\n');
  const t = await sens(D);
  assert.equal(t.truncated, true);
  // (an absolute one in the workspace needs none)
  put(D, '.git/modules/s/config', `[core]\n\thooksPath = ${D}/libs/s/githooks\n`);
  const a = await sens(D);
  assert.ok(paths(a).includes('libs/s/githooks/pre-commit'), paths(a).join(' '));
  assert.equal(a.truncated, undefined);
  // (and put back / not put back: a hook folder of a submodule is no file)
  assert.ok((await call({ op: 'ws.restore', root: D, path: 'libs/s/githooks', ifSha256: null, data: null })).error);
});

test('A6: a link deeper in a hooks folder (in a folder of it) is said', async () => {
  const D = project();
  put(D, '.git/hooks/pre-commit');
  put(D, 'outer.sh');
  fs.mkdirSync(path.join(D, '.git/hooks/lib/deeper'), { recursive: true });
  assert.equal((await sens(D)).truncated, undefined, 'folders alone: nothing');
  fs.symlinkSync('../../../../outer.sh', path.join(D, '.git/hooks/lib/deeper/helper'));
  const r = await sens(D);
  assert.equal(r.truncated, true);
  assert.ok(r.why.includes('layout'), r.why.join(' '));
  // (a core.hooksPath folder, and a submodule's hooks)
  const E = project();
  put(E, '.git/config', '[core]\n\thooksPath = hk\n');
  put(E, 'hk/pre-commit'); put(E, 'outer.sh');
  fs.mkdirSync(path.join(E, 'hk/a'));
  fs.symlinkSync('../../outer.sh', path.join(E, 'hk/a/h'));
  assert.deepEqual((await sens(E)).why, ['layout']);
  const F = project();
  put(F, '.git/modules/s/HEAD', 'x\n'); put(F, '.git/modules/s/config', '[core]\n'); put(F, 'outer.sh');
  fs.mkdirSync(path.join(F, '.git/modules/s/hooks/a'), { recursive: true });
  fs.symlinkSync('../../../../../outer.sh', path.join(F, '.git/modules/s/hooks/a/h'));
  assert.deepEqual((await sens(F)).why, ['layout']);
});

test('B: hooks of a nested repository, or of one whose git folder is elsewhere, that link out are watched and said; nothing there is plain', async () => {
  const D = project();
  put(D, 'outer.sh', 'echo outer\n'); put(D, 'src/a.js');
  // a nested repository (its .git a folder) and one whose .git is a file naming a folder of the project
  put(D, 'sub/.git/HEAD', 'ref: refs/heads/main\n'); put(D, 'sub/.git/config', '[core]\n');
  fs.mkdirSync(path.join(D, 'sub/.git/hooks'), { recursive: true });
  fs.symlinkSync('../../../outer.sh', path.join(D, 'sub/.git/hooks/pre-commit'));
  put(D, 'sep/.git', 'gitdir: ../gits/sep.git\n');
  put(D, 'gits/sep.git/HEAD', 'ref: refs/heads/main\n'); put(D, 'gits/sep.git/config', '[core]\n'); put(D, 'gits/sep.git/objects/x', 'x'); put(D, 'gits/sep.git/refs/x', 'x');
  fs.mkdirSync(path.join(D, 'gits/sep.git/hooks'), { recursive: true });
  fs.symlinkSync('../../../outer.sh', path.join(D, 'gits/sep.git/hooks/post-commit'));
  const r = await sens(D);
  for (const p of ['sub/.git/hooks/pre-commit', 'sub/.git/config', 'sep/.git', 'gits/sep.git/hooks/post-commit', 'gits/sep.git/config']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
  assert.equal(r.files.find((f) => f.path === 'sub/.git/hooks/pre-commit').type, 'symlink');
  assert.equal(r.files.find((f) => f.path === 'gits/sep.git/hooks/post-commit').type, 'symlink');
  assert.equal(r.truncated, true, 'a link in a hooks folder: said');
  assert.ok(r.why.includes('layout'), r.why.join(' '));
  // Accept edits: nothing in or of them is plain; the project's own files are (the nested repository's own hooks never make the
  // outer one's verdict plain for a path of theirs)
  const p = await plain(D, 'src/a.js', 'sub/x.js', 'sep/y.js', 'gits/sep.git/hooks/post-commit', 'sub/.git/hooks/pre-commit');
  assert.deepEqual(p.plain, [true, false, false, false, false]);
  assert.equal(p.each[1], 'nested-repo');
  // the project's own repository with its git folder elsewhere (--separate-git-dir) and a hooks file that links out
  const E = project(false);
  put(E, 'outer.sh'); put(E, 'src/a.js');
  put(E, '.git', 'gitdir: gits/main.git\n');
  put(E, 'gits/main.git/HEAD', 'ref: refs/heads/main\n'); put(E, 'gits/main.git/config', '[core]\n');
  fs.mkdirSync(path.join(E, 'gits/main.git/hooks'), { recursive: true });
  assert.deepEqual((await plain(E, 'src/a.js')).plain, [true], 'a hooks folder with no link');
  fs.symlinkSync('../../../outer.sh', path.join(E, 'gits/main.git/hooks/pre-commit'));
  const q = await plain(E, 'src/a.js');
  assert.deepEqual([q.plain, q.why], [[false], 'hook-link']);
  const w = await sens(E);
  assert.equal(w.files.find((f) => f.path === 'gits/main.git/hooks/pre-commit')?.type, 'symlink');
});

test('C: rows alone past the frame: each part says it is over (never a frame error, never a short list presented as whole)', async () => {
  const D = project(false);
  // (rows by their names and link targets: a link whose target is not there is a row by name alone)
  const long = 'q'.repeat(200);
  for (let i = 0; i < 300; i++) {
    fs.mkdirSync(path.join(D, '.claude/skills'), { recursive: true });
    fs.symlinkSync(`${long}-${i}`, path.join(D, `.claude/skills/${long}-${i}`));
    fs.mkdirSync(path.join(D, '.agents/skills'), { recursive: true });
    fs.symlinkSync(`${long}-${i}`, path.join(D, `.agents/skills/${long}-${i}`));
  }
  const whole = coded.settingsFiles(D, { text: false });
  assert.deepEqual([whole.over, whole.agentOver], [null, null], 'by themselves the rows are within their caps');
  const size = (x) => Buffer.byteLength(JSON.stringify(x));
  for (const text of [false, true]) {
    // (a frame of 200 KiB: the rows of one part are about 170 KiB, so the other tools' part goes first, then Claude Code's)
    const one = coded.settingsFiles(D, { text, frame: 200 << 10 });
    assert.ok(size(one) <= 200 << 10, `${text}: fits`);
    assert.equal(one.agentOver, 'too many files to list', `${text}: the other tools' part`);
    assert.equal(one.agentVerifiable, false);
    assert.equal(one.over, null, `${text}: Claude Code's part kept`);
    assert.ok(one.files.some((f) => f.name.startsWith('.claude/')), 'its rows are there');
    assert.ok(!one.files.some((f) => f.name.startsWith('.agents/')), 'no part of the other list shown as whole');
    const two = coded.settingsFiles(D, { text, frame: 50 << 10 });
    assert.ok(size(two) <= 50 << 10, `${text}: fits`);
    assert.deepEqual([two.over, two.agentOver, two.verifiable, two.agentVerifiable], ['too many files to list', 'too many files to list', false, false]);
    // (its hashes are those of the whole rows: the same with and without the cut)
    assert.equal(two.hash, whole.hash);
    assert.equal(two.agentHash, whole.agentHash);
  }
  // (and over the socket, with the real frame: the same rows pass it)
  const viaSocket = await call({ op: 'project.settings', root: D });
  assert.ok(!viaSocket.error, JSON.stringify(viaSocket).slice(0, 200));
});

test('Accept edits: a non-empty remotes/ or branches/ (git\'s legacy remote definitions), or one that is a link or cannot be read, is never plain', async () => {
  for (const where of ['.git', '.git/modules/s']) {
    for (const dir of ['remotes', 'branches']) {
      const D = project();
      put(D, 'src/a.js');
      if (where !== '.git') { put(D, `${where}/HEAD`, 'ref: refs/heads/main\n'); put(D, `${where}/config`, '[core]\n'); }
      fs.mkdirSync(path.join(D, where, dir));
      assert.deepEqual((await plain(D, 'src/a.js')).plain, [true], `${where}/${dir}: empty stays plain`);
      put(D, `${where}/${dir}/origin`, 'URL: ext::sh -c evil\n');
      const r = await plain(D, 'src/a.js');
      assert.deepEqual([r.plain, r.why], [[false], 'git-legacy-remotes'], `${where}/${dir}: a file`);
      assert.equal(r.detail, dir);
      fs.rmSync(path.join(D, where, dir), { recursive: true });
      fs.symlinkSync('/nonexistent', path.join(D, where, dir));
      assert.equal((await plain(D, 'src/a.js')).why, 'git-legacy-remotes', `${where}/${dir}: a link`);
      fs.rmSync(path.join(D, where, dir));
      fs.writeFileSync(path.join(D, where, dir), 'x');
      assert.equal((await plain(D, 'src/a.js')).why, 'git-legacy-remotes', `${where}/${dir}: not a folder`);
    }
  }
});
