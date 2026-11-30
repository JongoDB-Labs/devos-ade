// JON-449: the watchlist's gaps (terminal/bin/bn-coded.mjs, ws.sensitive) and the plain-path verdict's, each one proved with a
// real folder: a path through a link then "..", a gitdir with a space at its end, an include through a dangling link,
// git's legacy remotes/ and branches/, a submodule's core.hooksPath and core.fsmonitor, a link deeper in a hooks folder,
// hooks of a nested repository (and of one with its git folder elsewhere) that link out, and a trust answer whose rows
// alone would pass the frame.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkSnapshot, incompleteText } from '../server/watch.mjs';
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

// ---- security review (JON-449): lnk/../x for gitdir, commondir and core.worktree; skipped folders; remotes/a/b; per-reader includes; breadth first

test('R1: a gitdir file, a commondir and a core.worktree with lnk/../x: said by the list, and Accept edits asks', async () => {
  // (git opens lnk/../gd above the link's target, build/gd — the decoy gd next to the link is not what it reads)
  const mk = () => {
    const D = project(false);
    put(D, 'build/gd/HEAD', 'ref: refs/heads/main\n'); put(D, 'build/gd/config', '[core]\n'); put(D, 'src/a.js');
    fs.mkdirSync(path.join(D, 'build/deep'), { recursive: true });
    fs.symlinkSync('build/deep', path.join(D, 'lnk'));
    put(D, 'gd/HEAD', 'ref: refs/heads/main\n'); put(D, 'gd/config', '[core]\n');
    return D;
  };
  const D = mk();
  put(D, '.git', 'gitdir: lnk/../gd\n');
  const r = await sens(D);
  assert.equal(r.truncated, true, 'gitdir file');
  assert.ok(r.why.includes('layout'), r.why.join(' '));
  const p = await plain(D, 'src/a.js');
  assert.deepEqual([p.plain, p.why], [[false], 'gitdir-outside'], 'gitdir file: not plain');
  // the same with no link: plain, nothing said
  const ok = project(false);
  put(ok, 'gd/HEAD', 'ref: refs/heads/main\n'); put(ok, 'gd/config', '[core]\n'); put(ok, 'src/a.js'); put(ok, '.git', 'gitdir: x/../gd\n');
  fs.mkdirSync(path.join(ok, 'x'));
  assert.equal((await sens(ok)).truncated, undefined);
  assert.deepEqual((await plain(ok, 'src/a.js')).plain, [true]);
  // a commondir
  const E = project();
  put(E, 'src/a.js'); put(E, 'common/HEAD', 'x\n'); put(E, 'build/common/HEAD', 'x\n');
  fs.mkdirSync(path.join(E, 'build/deep'), { recursive: true });
  fs.symlinkSync('../build/deep', path.join(E, '.git/lnk'));
  put(E, '.git/commondir', 'lnk/../../common\n');
  const re = await sens(E);
  assert.equal(re.truncated, true, 'commondir');
  const pe = await plain(E, 'src/a.js');
  assert.deepEqual([pe.plain, pe.why], [[false], 'gitdir-outside'], 'commondir: not plain');
  // a submodule's core.worktree
  const F = project();
  fs.mkdirSync(path.join(F, 'build/deep'), { recursive: true }); fs.mkdirSync(path.join(F, 'libs/s'), { recursive: true }); put(F, 'src/a.js');
  put(F, '.git/modules/s/HEAD', 'x\n');
  put(F, '.git/modules/s/config', '[core]\n\tworktree = lnk/../w\n\thooksPath = h\n');
  fs.symlinkSync('../../../build/deep', path.join(F, '.git/modules/s/lnk'));
  const rf = await sens(F);
  assert.equal(rf.truncated, true, 'core.worktree');
  assert.ok(rf.why.includes('layout'), rf.why.join(' '));
  assert.deepEqual((await plain(F, 'src/a.js')).plain, [false]);
  // a nested repository's gitdir file
  const G = mk();
  put(G, 'sub/.git', 'gitdir: ../lnk/../gd\n');
  const rg = await sens(G);
  assert.equal(rg.truncated, true, 'nested gitdir file');
});

test('R2: repositories inside folders the scan does not walk whole (node_modules, vendor …) are found 3 levels down; past the budget, said', async () => {
  const D = project();
  put(D, 'vendor/x/.git/HEAD', 'x\n'); put(D, 'vendor/x/.git/hooks/pre-commit');
  put(D, 'node_modules/@scope/y/.git/HEAD', 'x\n'); put(D, 'node_modules/@scope/y/.git/hooks/pre-push');
  put(D, 'node_modules/z/.git/HEAD', 'x\n'); put(D, 'node_modules/z/.git/hooks/post-merge');
  const r = await sens(D);
  for (const p of ['vendor/x/.git/hooks/pre-commit', 'node_modules/@scope/y/.git/hooks/pre-push', 'node_modules/z/.git/hooks/post-merge']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
  assert.equal(r.truncated, undefined, JSON.stringify(r.why));
  // (more than 5,000 folders in them: said)
  const E = project();
  for (let i = 0; i < 5100; i++) fs.mkdirSync(path.join(E, `node_modules/p${i}`), { recursive: true });
  const re = await sens(E);
  assert.equal(re.truncated, true);
  assert.ok(re.why.includes('folders') && !re.why.includes('many'), re.why.join(' '));
});

test('R3: files in folders of remotes/ and branches/ (a remote named a/b) are watched', async () => {
  const D = project();
  put(D, '.git/remotes/a/b', 'URL: ext::x\n'); put(D, '.git/branches/c/d/e', 'https://h/r\n');
  const r = await sens(D);
  for (const p of ['.git/remotes/a/b', '.git/branches/c/d/e']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
  assert.equal(r.files.find((f) => f.path === '.git/remotes/a/b').kind, 'git-config');
  assert.equal(r.truncated, undefined);
  // (a link in it: said)
  fs.symlinkSync('../../x', path.join(D, '.git/remotes/a/l'));
  assert.equal((await sens(D)).truncated, true);
});

test('R4: an include read by the main config and by a submodule\'s is resolved for each (a hooksPath against each work tree)', async () => {
  const D = project();
  put(D, '.git/config', '[include]\n\tpath = shared.cfg\n');
  put(D, '.git/shared.cfg', '[core]\n\thooksPath = gh\n');
  put(D, '.git/modules/s/HEAD', 'x\n');
  put(D, '.git/modules/s/config', '[core]\n\tworktree = ../../../libs/s\n[include]\n\tpath = ../../shared.cfg\n');
  put(D, 'gh/pre-commit'); put(D, 'libs/s/gh/pre-commit');
  const r = await sens(D);
  for (const p of ['gh/pre-commit', 'libs/s/gh/pre-commit']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
});

test('R5: the scan for nested repositories goes shallow first, and a list is always read fresh', async () => {
  const D = project();
  // (3,100 folders in the first one alphabetically: a depth-first scan spends its budget there)
  for (let i = 0; i < 3100; i++) fs.mkdirSync(path.join(D, `aaa/d${i}`), { recursive: true });
  put(D, 'zz/.git/HEAD', 'x\n'); put(D, 'zz/.git/hooks/pre-commit');
  const r = await sens(D);
  assert.ok(paths(r).includes('zz/.git/hooks/pre-commit'), 'the repository near the top is found');
  assert.ok(r.why.includes('folders') && !r.why.includes('many'), 'and the rest said, as folders');
  // (made after the last list: the next list has it — never a cached one)
  const E = project();
  assert.ok(!paths(await sens(E)).includes('n/.git/hooks/pre-commit'));
  put(E, 'n/.git/HEAD', 'x\n'); put(E, 'n/.git/hooks/pre-commit');
  assert.ok(paths(await sens(E)).includes('n/.git/hooks/pre-commit'));
});

test('the folders reason: watch.mjs passes it through and says it in its own words', () => {
  const m = checkSnapshot({ files: [], truncated: true, why: ['folders'] });
  assert.deepEqual([m.incomplete, m.why], [true, ['folders']]);
  assert.match(incompleteText(m.why), /more folders than it looks through for other git repositories/);
  assert.ok(coded.WATCH_WHY.includes('folders'));
});

// ---- second security review (JON-449)

test('S1: a skipped folder is never left silently: a repository below a package, or 4 levels down, is found or the folders are said', async () => {
  const repo = (D, rel) => { put(D, `${rel}/.git/HEAD`, 'ref: refs/heads/main\n'); put(D, `${rel}/.git/config`, '[core]\n'); put(D, `${rel}/.git/hooks/pre-commit`, '#!/bin/sh\n'); };
  // (below a folder with a package.json: found)
  const D = project();
  repo(D, 'node_modules/a/b'); put(D, 'node_modules/a/package.json', '{}');
  assert.ok(paths(await sens(D)).includes('node_modules/a/b/.git/hooks/pre-commit'), 'below a package');
  // (past the 3 levels: not looked at, and said)
  const E = project();
  repo(E, 'node_modules/a/b/c/d');
  const r = await sens(E);
  assert.equal(r.truncated, true);
  assert.ok(r.why.includes('folders'), JSON.stringify(r.why));
  // (a skipped folder with nothing below the limit: nothing said)
  const F = project();
  put(F, 'vendor/x/y/z.txt');
  assert.equal((await sens(F)).truncated, undefined);
});

test('S2: a nested repository\'s commondir is followed (config, hooks, hooksPath), and a linked worktree\'s config.worktree when the common config turns it on', async () => {
  const D = project();
  put(D, 'x/.git', 'gitdir: ../gd1\n'); put(D, 'gd1/HEAD', 'ref: x\n'); put(D, 'gd1/commondir', '../evil\n');
  put(D, 'evil/HEAD', 'ref: x\n'); put(D, 'evil/config', '[core]\n\thooksPath = ../ehooks\n'); put(D, 'evil/hooks/pre-commit', '#!/bin/sh\n');
  put(D, 'evil/remotes/o', 'URL: x\n'); put(D, 'ehooks/pre-commit');
  const r = await sens(D);
  for (const p of ['gd1/commondir', 'evil/config', 'evil/hooks/pre-commit', 'ehooks/pre-commit', 'evil/remotes/o']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
  // (a commondir through a link: said)
  const L = project();
  put(L, 'x/.git', 'gitdir: ../gd1\n'); put(L, 'gd1/HEAD', 'ref: x\n'); fs.mkdirSync(path.join(L, 'build/deep'), { recursive: true });
  fs.symlinkSync('../build/deep', path.join(L, 'gd1/lnk')); put(L, 'gd1/commondir', 'lnk/../../evil\n');
  const rl = await sens(L);
  assert.equal(rl.truncated, true);
  assert.ok(rl.why.includes('layout'), JSON.stringify(rl.why));
  // a linked worktree: .git/worktrees/w, the common config turning config.worktree on
  const W = project();
  put(W, '.git/config', '[extensions]\n\tworktreeConfig = true\n');
  put(W, '.git/worktrees/w/commondir', '../..\n'); put(W, '.git/worktrees/w/HEAD', 'ref: x\n');
  put(W, '.git/worktrees/w/config.worktree', '[core]\n\tfsmonitor = ./m.sh\n');
  put(W, 'x/.git', 'gitdir: ../.git/worktrees/w\n'); put(W, 'x/m.sh', 'x');
  const rw = await sens(W);
  assert.ok(paths(rw).includes('.git/worktrees/w/config.worktree'), paths(rw).join(' '));
  assert.ok(paths(rw).includes('x/m.sh'), 'its fsmonitor, against the nested work tree');
});

test('S3: a bare repository\'s shape is read as a case-folding disk opens it (head, Objects, Refs)', async () => {
  const D = project();
  put(D, 'bare/head', 'ref: x\n'); fs.mkdirSync(path.join(D, 'bare/Objects')); fs.mkdirSync(path.join(D, 'bare/Refs')); put(D, 'bare/hooks/pre-commit');
  assert.ok(paths(await sens(D)).includes('bare/hooks/pre-commit'));
});

test('S4: a common git folder shared by several work trees: its relative core.hooksPath and core.fsmonitor are watched in each', async () => {
  // the root's own git folder shared with a nested linked worktree (x), whose work tree is x
  const D = project();
  put(D, '.git/config', '[core]\n\thooksPath = hk\n\tfsmonitor = m.sh\n');
  put(D, '.git/worktrees/w/commondir', '../..\n'); put(D, '.git/worktrees/w/HEAD', 'ref: x\n');
  put(D, 'x/.git', 'gitdir: ../.git/worktrees/w\n');
  put(D, 'hk/pre-commit'); put(D, 'x/hk/pre-commit'); put(D, 'm.sh'); put(D, 'x/m.sh');
  const r = await sens(D);
  for (const p of ['hk/pre-commit', 'x/hk/pre-commit', 'm.sh', 'x/m.sh']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
  // two nested worktrees of one nested repository (common folder: c)
  const E = project();
  put(E, 'c/HEAD', 'ref: x\n'); put(E, 'c/config', '[core]\n\thooksPath = hk\n');
  for (const w of ['a', 'b']) { put(E, `c/worktrees/${w}/commondir`, '../..\n'); put(E, `c/worktrees/${w}/HEAD`, 'ref: x\n'); put(E, `${w}/.git`, `gitdir: ../c/worktrees/${w}\n`); put(E, `${w}/hk/pre-commit`); }
  const re = await sens(E);
  for (const p of ['a/hk/pre-commit', 'b/hk/pre-commit']) assert.ok(paths(re).includes(p), `${p}: ${paths(re).join(' ')}`);
});

test('S5: a submodule\'s git folder with core.worktree, shared by a linked worktree of the submodule: its hooksPath is watched in each work tree', async () => {
  const D = project();
  put(D, '.git/modules/x/HEAD', 'ref: x\n');
  put(D, '.git/modules/x/config', '[core]\n\tworktree = ../../../x\n\thooksPath = hk\n');
  put(D, '.git/modules/x/worktrees/xw/commondir', '../..\n'); put(D, '.git/modules/x/worktrees/xw/HEAD', 'ref: x\n');
  put(D, 'xw/.git', 'gitdir: ../.git/modules/x/worktrees/xw\n');
  put(D, 'x/hk/pre-commit'); put(D, 'xw/hk/pre-commit');
  const r = await sens(D);
  for (const p of ['x/hk/pre-commit', 'xw/hk/pre-commit']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
});

test('S6: the root config\'s core.worktree: relative hooksPath and fsmonitor are watched against that work tree too; one outside, missing or through a link is said', async () => {
  const mk = (wt) => {
    const D = project();
    put(D, '.git/config', `[core]\n\tworktree = ${wt}\n\thooksPath = hk\n\tfsmonitor = m.sh\n`);
    put(D, 'hk/pre-commit'); put(D, 'elsewhere/hk/pre-commit'); put(D, 'elsewhere/m.sh');
    return D;
  };
  const r = await sens(mk('../elsewhere'));
  for (const p of ['hk/pre-commit', 'elsewhere/hk/pre-commit', 'elsewhere/m.sh']) assert.ok(paths(r).includes(p), `${p}: ${paths(r).join(' ')}`);
  assert.equal(r.truncated, undefined, JSON.stringify(r.why));
  // (the project's own folder named: nothing more to watch, nothing said)
  assert.equal((await sens(mk('..'))).truncated, undefined);
  // outside the workspace, to a folder that is not there, or through a link
  for (const wt of ['/etc', '../missing']) {
    const x = await sens(mk(wt));
    assert.equal(x.truncated, true, wt);
    assert.ok(x.why.includes('layout'), `${wt}: ${JSON.stringify(x.why)}`);
  }
  const L = mk('../lnk/../elsewhere');
  fs.mkdirSync(path.join(L, 'build/deep'), { recursive: true });
  fs.symlinkSync('build/deep', path.join(L, 'lnk'));
  fs.writeFileSync(path.join(L, '.git/config'), '[core]\n\tworktree = ../lnk/../elsewhere\n\thooksPath = hk\n');
  assert.ok((await sens(L)).why?.includes('layout'), 'through a link');
});
