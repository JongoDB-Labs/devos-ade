// Keep a project on the built-in git server (Forgejo; lib/localgit.sh, JON-1005): the Code page asks once per project, and
// when you say yes it makes a private repository for it on the server (Forgejo's API, through the mirrors.mjs route to Caddy's
// internal site), adds it as a remote of the project's repository and pushes — then keeps pushing by itself: after a commit
// made in the Git panel, after a session's turn in the project, within about 10 seconds of a commit made anywhere else (the
// Terminal, any git: a light look at each kept project's branch and commit, from files, no git process; JON-1430), and every
// 10 minutes for what moved meanwhile.
// The pushes are the Git panel's own (gitremote.mjs plan and run: the same URL rules, credential and CA as Publish), one
// branch at a time to the branch of that name, never forced. A branch the server would not take — it has commits the project
// does not — is noted and left alone until it moves; nothing on the server is ever overwritten. One push run per project at
// a time, and a run with nothing to push says nothing. The answer (kept, or not for this project) is in the project
// records (projects.mjs), by project id: the project's folder itself is the repository kept — its record names the
// repository, the remote, the commit each branch had when last pushed, and the branches the server refused.
// Uncommitted work (JON-1014): with automatic pushes on, the sweep and the end of an agent turn also keep a snapshot of what was
// edited since the last commit (snapshot.mjs: the files that pass the auto-commit's secret check; the sandbox builds it in a temporary
// index, so the person's branches, index, working tree and stash are never touched) at refs/devos/snapshots/<branch> of the kept
// repository — one ref a branch, each snapshot replacing the last. That ref is the only forced update there is; a branch never is.
// A clean tree pushes nothing and says nothing. A repository with a push mirror keeps none (Forgejo's push mirror force-pushes with
// `git push --mirror`, every ref of the repository, so a snapshot would reach the other host): the record says why, and the snapshots
// kept before the mirror are taken off the server.
import { HostError, LOCALGIT } from './githosts.mjs';
import { short } from './validate.mjs';
import { autoCommit, PAUSED } from './autocommit.mjs';
import { makeSnapshot, leftText } from './snapshot.mjs';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const RESERVED = /\.(git|wiki|rss|atom)$/i;
const HEX = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
export const SWEEP_MS = 10 * 60000;
export const LOOK_MS = 10000;
const LOOK_MAX = 100;   // (bn-coded's git.heads takes at most this many repositories)
const PER_RUN = 20;
const err = (status, m) => new HostError(status, m);

/** repoSlug(name) -> a repository name Forgejo takes (letters, digits, . _ -; at most 100; starting with a letter or digit; not
 *  ending in .git, .wiki, .rss or .atom) made of a project's name: other characters become one dash. */
export function repoSlug(name) {
  const trim = (t) => t.replace(/^[^A-Za-z0-9]+/, '').replace(/[-.]+$/, '');
  let s = trim(String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/-{2,}/g, '-')).slice(0, 100);
  s = trim(s);
  while (RESERVED.test(s)) s = trim(s.replace(RESERVED, ''));
  return s || 'project';
}
/** nameOk(v) -> whether v is a repository name Forgejo takes (as repoSlug makes them). */
export const nameOk = (v) => typeof v === 'string' && NAME.test(v) && !RESERVED.test(v);
/** urlOf(owner, name) -> the repository's address as the sandbox reaches it (the gateway's git listener: githosts.mjs LOCALGIT) */
export const urlOf = (owner, name) => `https://${LOCALGIT.host}:${LOCALGIT.port}/${owner}/${name}.git`;
/** pointsHome(rm, owner, name) -> whether a remote of the project's repository (as git.remote.state lists it) is the one made here, and
 *  nothing else: exactly one URL, the repository's address, and no push URL or the same one. An automatic push confirms nothing with
 *  anybody, so it goes only where this says so. */
export function pointsHome(rm, owner, name) {
  const url = urlOf(owner, name);
  const push = Array.isArray(rm?.pushUrls) ? rm.pushUrls : [];
  return !!rm && Array.isArray(rm.urls) && rm.urls.length === 1 && rm.urls[0] === url && (push.length === 0 || (push.length === 1 && push[0] === url));
}
/** astrayText(remote) -> what the panel says when a remote does not point at the local git server any more */
export const astrayText = (remote) => `the remote ${remote} no longer points at your local git server, so automatic pushes stopped: check it, then turn them on again`;
/** rejectedText(branch) -> what the panel says of a branch the server would not take */
export const rejectedText = (branch) => `${branch}: the local git server has commits this project doesn't — pull first`;

// makeKeep({store, remote, mirrors}) -> the API of keeping (main.mjs routes): store() — the project records (projects.mjs);
// remote() — gitremote.mjs's API (state, remoteSet, remoteRemove, plan, run); mirrors — mirrors.mjs (owner, nameFree);
// heads(repos) -> bn-coded's git.heads answer {heads: [{repo, branch, head} | {repo, error}]} (the look; none: no look);
// git — the Git panel's calls (status, file …, the auto-commit's); snap — {build(repo, {branch, paths, since}), restore(repo, branch)}, the sandbox's
// snapshot of uncommitted work (none: no snapshots)
export function makeKeep({ store, remote, mirrors, git = null, snap = null, heads = null, now = () => Date.now(), log = () => {}, branchWait = { ms: 10000, every: 400 }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const running = new Map();   // project id -> the run in progress
  const complained = new Set();   // repositories whose failed protection was logged already
  const guarded = new Map();   // 'owner/name' -> the branches known to be protected on the server (this start's memory: a restart looks again)
  const again = new Set();     // project ids asked to push again while a run was in progress
  let timer = null, lookTimer = null;
  let looking = false, noLook = false;
  const lookSaid = new Set();   // the texts a failed look said already
  const tried = new Map();      // project id -> 'branch@head' the look last started a push for
  const rootOf = (id) => {
    const r = store().rootOf(id);
    if (!r) throw err(404, 'no such project (it was removed?)');
    return r;
  };
  const failText = (e) => (e?.said ? `${short(e.message, 200)}: ${short(e.said, 300)}` : short(e?.message || String(e), 300));

  // view(id) -> what the Git panel shows: whether keeping is possible and what the answer was; for a kept project, where it is,
  // when it was last pushed, which branches have not been, and which the server refused (git read just now; null: not said)
  async function view(id) {
    const p = store().get(id);
    if (!p) throw err(404, 'no such project (it was removed?)');
    const owner = mirrors.owner();
    const rec = store().localgit(id);
    const out = { available: owner !== null, owner, suggested: repoSlug(p.name), state: rec?.state ?? null };
    if (rec?.state !== 'kept') return out;
    Object.assign(out, { repo: rec.repo, made: rec.made || !!rec.pushedAt || Object.keys(rec.heads).length > 0, remote: rec.remote, auto: rec.auto, autoCommit: rec.autoCommit === true, pushedAt: rec.pushedAt, lastError: rec.lastError, busy: running.has(id), unpushed: null,
      rejected: Object.keys(rec.rejected).map(rejectedText), snapshot: null, snapLeft: [], snapOff: rec.auto ? rec.snapOff ?? null : null });
    try {
      const st = await remote().state(rootOf(id).rel);
      if (st.repo) {
        const moved = st.branches.filter((b) => b.head && rec.heads[b.name] !== b.head);
        out.unpushed = moved.map((b) => b.name);
        out.rejected = moved.filter((b) => rec.rejected[b.name] === b.head).map((b) => rejectedText(b.name));
        // (uncommitted work kept of the branch checked out: when, and what was left out of it; nothing while pushes are off)
        const e = rec.auto && !rec.snapOff && st.branch ? rec.snaps?.[st.branch] : null;
        if (e) {
          if (e.commit) out.snapshot = { at: e.at, branch: st.branch, files: e.files };
          out.snapLeft = e.left.map(leftText);
        }
      }
    } catch { /* not said: the record's word stands */ }
    return out;
  }

  // protect(repo) — the repository's default branch refuses a force-push and a deletion on the server (mirrors.protect). Never fatal:
  // a refusal is logged and the next start, the next sweep or the next keep tries again; what is known to be done is not asked twice.
  async function protect(repo) {
    if (typeof mirrors.protect !== 'function' || typeof repo !== 'string') return;
    try {
      const branch = await mirrors.protect(repo.split('/')[1]);
      if (!guarded.has(repo)) guarded.set(repo, new Set());
      guarded.get(repo).add(branch);
      complained.delete(repo);
    } catch (e) {
      // (said once per repository until it works: a sweep every 10 minutes does not repeat it)
      if (!complained.has(repo)) { complained.add(repo); log(`keep: could not protect the default branch of ${repo}: ${short(e?.message, 200)}`); }
    }
  }
  // ensure(repo) — protect again when the server's default branch now is not one known to be protected (the first push of an empty
  // repository picks it, and it can be changed on the server); a default branch that cannot be read is protect's to say
  async function ensure(repo) {
    if (typeof mirrors.protect !== 'function' || typeof repo !== 'string') return;
    let want;
    try { want = (await mirrors.defaultBranch?.(repo.split('/')[1])) ?? 'main'; } catch { want = null; }
    if (want === null || !guarded.get(repo)?.has(want)) await protect(repo);
  }

  // keep(id, {name, auto}) -> the view: the name checked (on the server already, or held by another kept project: 409, nothing
  // changed), the empty private repository made on the server at once (so the project is in the Git tab from the start, before
  // any commit), its remote added (origin when the project has none, else local), and what it has pushed. A project without commits
  // is kept with its repository empty; its first commit fills it. A repository that could not be made leaves nothing changed.
  // (one keep of a project at a time: the terminal's `project new --keep` and the automatic projects' keeping, autoproj.mjs, can ask for
  // the same project at once — the second waits for the first, then finds it kept: 409 "keeps this project already")
  const keeping = new Map();   // project id -> the keep in progress
  function keep(id, b = {}) {
    tried.delete(id);   // (the look's memory of a push that did not go: a new keep starts afresh)
    const run = (keeping.get(id) || Promise.resolve()).catch(() => {}).then(() => keepOnce(id, b));
    keeping.set(id, run);
    run.finally(() => { if (keeping.get(id) === run) keeping.delete(id); }).catch(() => {});
    return run;
  }
  async function keepOnce(id, b = {}) {
    const owner = mirrors.owner();
    if (owner === null) throw err(409, 'the built-in git server is not connected as a Git host yet: ./stack up connects it');
    const had = store().localgit(id);
    if (had?.state === 'kept') throw err(409, `${had.repo} keeps this project already`);
    const root = rootOf(id);
    if (root.mode === 'ro') throw err(400, 'a read-only folder cannot be kept: git has to add a remote to it');
    const p = store().get(id);
    const name = b.name === undefined || b.name === null || b.name === '' ? repoSlug(p.name) : b.name;
    if (!nameOk(name)) throw err(400, 'a repository name of letters, digits, . _ and - (at most 100, starting with a letter or digit, not ending in .git or .wiki)');
    const st = await remote().state(root.rel);
    if (!st.repo) throw err(409, 'it is not a git repository yet: start one first (Connect a git repository)');
    const remoteName = st.remotes.length ? 'local' : 'origin';
    if (st.remotes.some((r) => r.name === remoteName)) throw err(409, `this repository has a remote named ${remoteName} already: rename it in the terminal first`);
    const made = await mirrors.nameFree(name);
    for (const other of store().keptIds()) if (other !== id && store().localgit(other)?.repo === made.repo) throw err(409, `${made.repo} is on the git server already, so pick another name`);
    const url = urlOf(made.owner, made.name);
    await remote().remoteSet({ repo: root.rel, name: remoteName, url });
    try { await mirrors.create(made.name); } catch (e) {
      // (the remote just added goes again: nothing is kept, nothing changed, and the same name can be tried once the server answers)
      await remote().remoteRemove({ repo: root.rel, name: remoteName, url }).catch(() => {});
      throw e;
    }
    store().setLocalgit(id, () => ({ state: 'kept', repo: made.repo, remote: remoteName, auto: b.auto !== false, autoCommit: false, made: true, pushedAt: null, lastError: null, heads: {}, rejected: {} }));
    log(`keep: ${p.name} is kept as ${made.repo} (remote ${remoteName})`);
    // (before the first push, so the default branch is guarded from its first commit; the server's default branch is the branch of that push
    // when the repository was empty, so it is asked again after it)
    await protect(made.repo);
    await sync(id, { manual: true });
    await protect(made.repo);
    return view(id);
  }

  // sync(id, {manual}) -> {pushed: [branch…], error?}: the branches that moved since their last push, each pushed to the branch of
  // that name. While a run is in progress another asked for is one more look when it ends, not a second push at once.
  function sync(id, opts = {}) {
    if (running.has(id)) { again.add(id); return running.get(id); }
    const run = (async () => {
      try {
        const out = await syncOnce(id, opts);
        for (let n = 0; again.delete(id) && n < 3; n++) out.pushed.push(...(await syncOnce(id, {})).pushed);
        return out;
      } finally { running.delete(id); again.delete(id); }
    })();
    running.set(id, run);
    return run;
  }
  // (a failure to look is noted on the record only when you asked for the push: an automatic one stays quiet about it, in the log)
  function note(id, rec, text, manual) {
    if (manual && rec.lastError !== text) store().setLocalgit(id, (cur) => (cur?.state === 'kept' && cur.repo === rec.repo ? { ...cur, lastError: text } : cur));
    return { pushed: [], error: text };
  }
  // astray(id, rec) — the remote is not the repository made here any more: nothing is pushed, automatic pushes are turned off (the
  // project stays kept, and the panel says why), and the push you ask for by hand is the Git panel's own, which shows the URL
  function astray(id, rec) {
    const text = astrayText(rec.remote);
    store().setLocalgit(id, (cur) => (cur?.state === 'kept' && cur.repo === rec.repo ? { ...cur, auto: false, lastError: text } : cur));
    log(`keep ${id}: ${text}`);
    return { pushed: [], error: text };
  }
  async function syncOnce(id, { manual = false } = {}) {
    const rec = store().localgit(id);
    if (rec?.state !== 'kept') return { pushed: [] };
    let root, st;
    try {
      root = rootOf(id);
      st = await remote().state(root.rel);
    } catch (e) {
      log(`keep ${id}: ${short(e?.message, 200)}`);
      return note(id, rec, failText(e), manual);
    }
    if (!st.repo) return note(id, rec, 'this folder is not a git repository any more', manual);
    const rm = st.remotes.find((r) => r.name === rec.remote);
    if (!rm) return note(id, rec, `the remote ${rec.remote} is gone: stop keeping it here, then keep it again`, manual);
    // (nothing is confirmed with anybody here: the remote must still be exactly the repository made on the built-in server — one URL,
    // no other push URL, and no URL rewrite in the repository's configuration, which could send a push elsewhere)
    const owner = mirrors.owner() ?? rec.repo.split('/')[0];
    const name = rec.repo.split('/')[1];
    if (!pointsHome(rm, owner, name) || st.rewrites > 0) return astray(id, rec);
    // (a branch the server refused is left alone until it moves — or until you push now)
    const moved = st.branches.filter((b) => b.head && rec.heads[b.name] !== b.head && (manual || rec.rejected[b.name] !== b.head));
    if (!moved.length) {
      if (manual && rec.lastError) store().setLocalgit(id, (cur) => (cur?.state === 'kept' && cur.repo === rec.repo ? { ...cur, lastError: null } : cur));
      return { pushed: [] };
    }
    moved.sort((a, c) => (c.name === st.branch) - (a.name === st.branch));
    const heads = {}, rejected = {}, pushed = [];
    let error = null;
    for (const b of moved.slice(0, PER_RUN)) {
      // (the branch checked out, to origin: it tracks that one too; every other branch goes without tracking)
      const action = rec.remote === 'origin' && b.name === st.branch ? 'publish' : 'push';
      try {
        const pl = await remote().plan({ action, repo: root.rel, remote: rec.remote, branch: b.name });
        // (the remote may have changed since it was read: the plan names the URL the push goes to, and the host whose credential it gets)
        if (pl.url !== urlOf(owner, name) || pl.host?.builtin !== LOCALGIT.id) return astray(id, rec);
        const r = await remote().run({ planId: pl.planId });
        if (r?.ok !== true) throw new Error('the push did not go through');
        heads[b.name] = HEX.test(r.sha ?? '') ? r.sha : b.head;
        pushed.push(b.name);
      } catch (e) {
        if (/has commits this branch does not have/.test(`${e?.said ?? ''} ${e?.message ?? ''}`)) { rejected[b.name] = b.head; continue; }
        error = failText(e);
        log(`keep ${id}: ${error}`);
        break;
      }
    }
    // (the repository's first push only, JON-1421: Forgejo records the pushed branch in its database a moment after the push returns, and a
    // page opened before that races the record and can show its 500 page; so the project is not reported as pushed until the list of
    // branches has it. Bounded: after branchWait.ms the flow goes on as it always did. A later push waits for nothing.)
    if (pushed.length && !rec.pushedAt && !Object.keys(rec.heads).length) await branchRecorded(name, pushed[0]);
    const here = new Map(st.branches.map((b) => [b.name, b.head]));
    store().setLocalgit(id, (cur) => {
      if (cur?.state !== 'kept' || cur.repo !== rec.repo) return cur;
      const all = { ...cur.heads, ...heads };
      const keepHeads = Object.fromEntries(Object.entries(all).filter(([k]) => here.has(k)));
      // (a refusal stands while the branch is still at the commit it was refused at)
      const refused = Object.fromEntries(Object.entries({ ...cur.rejected, ...rejected }).filter(([k, c]) => here.get(k) === c && !pushed.includes(k)));
      return { ...cur, heads: keepHeads, rejected: refused, pushedAt: pushed.length ? now() : cur.pushedAt, lastError: error };
    });
    return error ? { pushed, error } : { pushed };
  }

  async function branchRecorded(name, branch) {
    if (typeof mirrors.branchRecorded !== 'function') return;
    const end = now() + branchWait.ms;
    for (;;) {
      try { if (await mirrors.branchRecorded(name, branch)) return; } catch { /* not yet */ }
      if (now() >= end) { log(`keep: the git server had not listed ${branch} of ${name} after ${branchWait.ms / 1000} s; going on`); return; }
      await sleep(branchWait.every);
    }
  }

  // --- the snapshot of uncommitted work (JON-1014; snapshot.mjs) ---
  const snapping = new Map();   // project id -> the snapshot in progress
  const snapSaid = new Set();   // repositories whose failed look for a mirror was logged already
  const SNAP_MIRRORED = 'Uncommitted work is not kept for this project: its repository has a push mirror to another host, and a mirror copies every ref there, snapshots included.';
  // one at a time per project (the sweep and the end of a turn can ask together: the second waits for the first)
  function snapshot(id) {
    const run = (snapping.get(id) || Promise.resolve()).catch(() => {}).then(() => snapshotOnce(id));
    snapping.set(id, run);
    run.finally(() => { if (snapping.get(id) === run) snapping.delete(id); }).catch(() => {});
    return run;
  }
  const setSnap = (id, rec, branch, entry) => store().setLocalgit(id, (cur) => {
    if (cur?.state !== 'kept' || cur.repo !== rec.repo) return cur;
    const snaps = { ...(cur.snaps || {}) };
    if (entry) snaps[branch] = entry; else delete snaps[branch];
    const next = { ...cur, snaps };
    if (!Object.keys(snaps).length) delete next.snaps;
    delete next.snapOff;
    return next;
  });
  // the plan and run of one push of a snapshot ref (commit: the snapshot, or null: the ref taken off), to the repository made here only
  async function pushSnap(rec, root, branch, commit, owner, name) {
    const pl = await remote().plan({ action: 'snapshot', repo: root.rel, remote: rec.remote, branch, snapshot: commit });
    if (pl.url !== urlOf(owner, name) || pl.host?.builtin !== LOCALGIT.id) throw new Error(`the remote ${rec.remote} no longer points at your local git server`);
    const r = await remote().run({ planId: pl.planId });
    if (r?.ok !== true) throw new Error('the push did not go through');
  }
  // a push mirror exists: no snapshot, and EVERY snapshot ref the server lists for the repository is taken off (not only the ones the record
  // knows: a ref whose entry was cleared when the tree went clean is still on the server, and a mirror made in the git server's own web page
  // would carry it); then the mirror is asked to sync at once, so the deletion reaches the other host now. Neither failure throws.
  async function dropSnaps(id, rec, root, owner, name) {
    const gone = [];
    try {
      const n = await mirrors.dropSnapshots(name);
      gone.push(...Object.keys(rec.snaps || {}));
      if (n > 0) {
        try { await mirrors.sync({ repo: name, direction: 'push' }); } catch (e) { log(`keep ${id}: the snapshots were taken off the server, but the mirror could not be asked to sync: ${failText(e)}`); }
      }
    } catch (e) { log(`keep ${id}: could not take the snapshots off the server: ${failText(e)}`); }
    store().setLocalgit(id, (cur) => {
      if (cur?.state !== 'kept' || cur.repo !== rec.repo) return cur;
      const snaps = Object.fromEntries(Object.entries(cur.snaps || {}).filter(([k]) => !gone.includes(k)));
      const next = { ...cur, snaps, snapOff: SNAP_MIRRORED };
      if (!Object.keys(snaps).length) delete next.snaps;
      return next;
    });
  }
  async function snapshotOnce(id) {
    const rec = store().localgit(id);
    if (rec?.state !== 'kept' || !rec.auto || !git || !snap) return null;
    try {
      const root = rootOf(id);
      if (root.mode === 'ro') return null;
      const name = rec.repo.split('/')[1];
      // (the mirror rule first, and fail closed: a server that does not say whether there is a mirror is no reason to push a snapshot)
      let mirrored;
      try { mirrored = await mirrors.hasPushMirror(name); } catch (e) {
        if (!snapSaid.has(rec.repo)) { snapSaid.add(rec.repo); log(`keep ${id}: no snapshot of uncommitted work: could not tell whether ${rec.repo} has a mirror: ${short(e?.message, 200)}`); }
        return null;
      }
      snapSaid.delete(rec.repo);
      const owner = mirrors.owner() ?? rec.repo.split('/')[0];
      if (mirrored) { await dropSnaps(id, rec, root, owner, name); return null; }
      if (rec.snapOff) setSnap(id, rec, '', null);
      // (the remote must still be exactly the repository made here: the same rule as the push of the branches)
      const stt = await remote().state(root.rel);
      const rm = stt.repo ? stt.remotes.find((r) => r.name === rec.remote) : null;
      if (!rm || !pointsHome(rm, owner, name) || stt.rewrites > 0) return null;
      const out = await makeSnapshot({ git, snap, repo: root.rel, now });
      if (out.skipped) { log(`keep ${id}: no snapshot of uncommitted work now: ${out.skipped}`); return out; }
      if (out.clean || (out.empty && !out.left.length)) {
        if (out.branch && rec.snaps?.[out.branch]) setSnap(id, rec, out.branch, null);   // (committed: the snapshot of it is no longer news)
        return out;
      }
      if (out.empty) { setSnap(id, rec, out.branch, { at: now(), commit: null, tree: null, files: 0, left: out.left }); return out; }
      const prev = store().localgit(id)?.snaps?.[out.branch];
      // (the same content as the snapshot kept: nothing to push, only the time it was last found so)
      if (!(prev?.commit && prev.tree === out.tree)) await pushSnap(rec, root, out.branch, out.commit, owner, name);
      setSnap(id, rec, out.branch, { at: now(), commit: prev?.commit && prev.tree === out.tree ? prev.commit : out.commit, tree: out.tree, files: out.files, left: out.left });
      return out;
    } catch (e) { log(`keep ${id}: no snapshot of uncommitted work: ${failText(e)}`); return null; }
  }
  // restore(id) -> the view and what was done {how: 'applied' | 'branch', branch}: the snapshot kept of the branch checked out, put back in a
  // clean tree, or (changes in the tree, or the branch moved) opened as a new branch, which is not checked out
  async function restore(id) {
    const rec = asKept(id, (r) => r);
    if (!snap) throw err(409, 'this server keeps no uncommitted work');
    const root = rootOf(id);
    const st = await remote().state(root.rel);
    if (!st.repo || !st.branch) throw err(409, 'no branch is checked out');
    if (!rec.snaps?.[st.branch]?.commit) throw err(409, `no uncommitted work is kept for ${st.branch}`);
    let done;
    try { done = await snap.restore(root.rel, st.branch); } catch (e) { throw err(409, `could not restore it: ${failText(e)}`); }
    log(`keep ${id}: uncommitted work of ${st.branch} restored (${done.how}${done.branch ? ` ${done.branch}` : ''})`);
    return { ...(await view(id)), restored: done };
  }

  const asKept = (id, fn) => {
    const rec = store().localgit(id);
    if (rec?.state !== 'kept') throw err(409, 'this project is not kept on the local git server');
    return fn(rec);
  };
  // pushNow(id) -> the view after a push of everything that moved (the branches the server refused tried again too, the snapshot of uncommitted work renewed)
  async function pushNow(id) {
    asKept(id, () => null);
    await sync(id, { manual: true });
    await snapshot(id);   // (with automatic pushes on: what is not committed too — the same snapshot the sweep and the end of a turn make)
    return view(id);
  }
  // setAuto(id, on) -> the view: automatic pushes on or off (on: one push at once)
  async function setAuto(id, on) {
    if (typeof on !== 'boolean') throw err(400, 'on: true or false');
    asKept(id, () => store().setLocalgit(id, (cur) => (cur?.state === 'kept' ? { ...cur, auto: on } : cur)));
    if (on) trigger(id);
    return view(id);
  }
  // setAutoCommit(id, on) -> the view: the end-of-turn commit on or off (off by default; see autocommit.mjs)
  async function setAutoCommit(id, on) {
    if (typeof on !== 'boolean') throw err(400, 'on: true or false');
    asKept(id, () => store().setLocalgit(id, (cur) => (cur?.state === 'kept' ? { ...cur, autoCommit: on, lastError: !on && cur.lastError?.startsWith(PAUSED) ? null : cur.lastError } : cur)));
    return view(id);
  }
  // decline(id) -> the view: not for this project, and not asked again (it can still be kept from the Git panel's menu)
  async function decline(id) {
    store().setLocalgit(id, (cur) => {
      if (cur?.state === 'kept') throw err(409, `${cur.repo} keeps this project: stop keeping it first`);
      return { state: 'declined' };
    });
    return view(id);
  }
  // stop(id) -> {ok, repo, removed}: the remote goes from the project's repository (when it is still the one made here) and the
  // project is not kept any more — and not asked about again. The repository stays on the server, with everything pushed.
  async function stop(id) {
    tried.delete(id);
    const rec = store().localgit(id);
    if (rec?.state !== 'kept') throw err(409, 'this project is not kept on the local git server');
    await running.get(id)?.catch(() => {});
    const root = rootOf(id);
    const st = await remote().state(root.rel);
    const rm = st.repo ? st.remotes.find((r) => r.name === rec.remote) : null;
    let removed = false;
    const owner = mirrors.owner() ?? rec.repo.split('/')[0];
    if (pointsHome(rm, owner, rec.repo.split('/')[1])) {
      await remote().remoteRemove({ repo: root.rel, name: rec.remote, url: rm.urls[0] });
      removed = true;
    }
    store().setLocalgit(id, () => ({ state: 'declined' }));
    log(`keep: ${rec.repo} no longer keeps ${id}`);
    return { ok: true, repo: rec.repo, removed };
  }

  // --- the automatic pushes ---
  function trigger(id) {
    let rec = null;
    try { rec = store().localgit(id); } catch { return; }
    if (rec?.state === 'kept' && rec.auto) sync(id).catch((e) => log(`keep ${id}: ${short(e?.message, 200)}`));
  }
  /** committed(repo) — a commit was made from the Git panel in this repository folder of the workspace */
  function committed(repo) {
    try { for (const id of store().keptIds()) if (store().rootOf(id)?.rel === (repo ?? '')) trigger(id); } catch (e) { log(`keep: ${short(e?.message, 200)}`); }
  }
  // the end-of-turn commit (autocommit.mjs), one at a time per project; what it could not do is told on the record (lastError)
  // — a pause (secrets) or a failure — and taken off again when a later turn has nothing wrong
  const committing = new Map();   // project id -> the commit in progress
  function commitTurn(id) {
    const run = (committing.get(id) || Promise.resolve()).catch(() => {}).then(() => commitOnce(id));
    committing.set(id, run);
    run.finally(() => { if (committing.get(id) === run) committing.delete(id); }).catch(() => {});
    return run;
  }
  async function commitOnce(id) {
    const rec = store().localgit(id);
    if (rec?.state !== 'kept' || rec.autoCommit !== true || !git) return null;
    let out;
    try {
      const root = rootOf(id);
      if (root.mode === 'ro') return null;
      out = await autoCommit({ git, repo: root.rel });
    } catch (e) { out = { committed: false, error: failText(e) }; }
    const text = out.paused ?? (out.error ? `Auto-sync could not commit: ${out.error}` : null);
    if (text) log(`keep ${id}: ${text}`);
    store().setLocalgit(id, (cur) => {
      if (cur?.state !== 'kept' || cur.repo !== rec.repo) return cur;
      if (text) return { ...cur, lastError: short(text, 300) };
      return cur.lastError?.startsWith(PAUSED) || cur.lastError?.startsWith('Auto-sync could not') ? { ...cur, lastError: null } : cur;
    });
    return out;
  }
  /** turnEnded(cwd) — a session's turn ended in this working folder: its pending work committed first when the project asks
   *  for that, then what moved is pushed */
  async function turnEnded(cwd) {
    try {
      if (typeof cwd !== 'string') return;
      const p = store().folderOf(cwd);
      if (!p?.id) return;
      if (store().localgit(p.id)?.autoCommit === true) await commitTurn(p.id).catch((e) => log(`keep ${p.id}: ${short(e?.message, 200)}`));
      trigger(p.id);
      // (the push of the branches first, then the snapshot of what is not committed: the sandbox does one git change at a time)
      if (store().localgit(p.id)?.auto) { await running.get(p.id)?.catch(() => {}); await snapshot(p.id); }
    } catch (e) { log(`keep: ${short(e?.message, 200)}`); }
  }
  /** keptRepo(cwd) -> 'owner/name' when the project a working folder is in is kept (automatic pushes on), else null — for Claude's git note */
  function keptRepo(cwd) {
    try {
      const rec = store().localgit(store().folderOf(cwd)?.id);
      return rec?.state === 'kept' && rec.auto ? rec.repo : null;
    } catch { return null; }
  }
  // sweep() — every kept project with automatic pushes on, one after another: what moved since its last push goes
  async function sweep() {
    let ids = [];
    try { ids = store().keptIds(); } catch { return; }
    for (const id of ids) {
      try {
        const rec = store().localgit(id);
        // (a project kept before default branches were protected gets its rule here, and so does one whose default branch moved; a failed one is tried again)
        if (rec?.state === 'kept') await ensure(rec.repo);
        if (rec?.state === 'kept' && rec.auto) { await sync(id); await snapshot(id); }
      } catch (e) { log(`keep ${id}: ${short(e?.message, 200)}`); }
    }
  }
  // look() — the light look (JON-1430): one git.heads call for every kept project with automatic pushes on that is not pushing now;
  // a project whose branch has a commit that is neither the one last pushed nor one the server refused is pushed at once. Nothing
  // else runs when nothing moved. One look at a time; no kept project, no call. A commit that did not go (a failed push) is not
  // tried again by the look — the sweep does that. An older sandbox that does not know the op ends the looks until the next start.
  async function look() {
    if (typeof heads !== 'function' || noLook || looking) return;
    looking = true;
    try {
      const asked = [];
      for (const id of store().keptIds()) {
        const rec = store().localgit(id);
        if (rec?.state !== 'kept' || !rec.auto || running.has(id)) continue;
        try { asked.push({ id, rel: rootOf(id).rel }); } catch { /* no such project any more */ }
      }
      for (const id of [...tried.keys()]) if (!asked.some((a) => a.id === id)) tried.delete(id);
      for (let i = 0; i < asked.length; i += LOOK_MAX) {
        const part = asked.slice(i, i + LOOK_MAX);
        const out = await heads(part.map((a) => a.rel));
        part.forEach((a, k) => {
          const h = out?.heads?.[k];
          if (!h || h.error || typeof h.branch !== 'string' || !HEX.test(h.head ?? '')) return;
          const rec = store().localgit(a.id);
          if (rec?.state !== 'kept' || !rec.auto) return;
          // (pushed, or refused: nothing to do — and a later move back to this same commit is a new one to push)
          if (rec.heads[h.branch] === h.head || rec.rejected[h.branch] === h.head) { tried.delete(a.id); return; }
          const mark = `${h.branch}@${h.head}`;
          if (tried.get(a.id) === mark && !running.has(a.id)) return;
          tried.set(a.id, mark);
          trigger(a.id);
        });
      }
      lookSaid.clear();   // (answered: a failure after this is said again)
    } catch (e) {
      const text = short(e?.message || String(e), 200);
      if (/unknown op/i.test(text)) {
        noLook = true;
        log('keep: this sandbox does not know git.heads (an older one): commits made outside the panel are pushed by the 10-minute sweep until it restarts');
      } else if (!lookSaid.has(text)) { lookSaid.add(text); log(`keep: the look at the kept projects failed: ${text}`); }
    } finally { looking = false; }
  }
  async function guardAll() {
    let ids = [];
    try { ids = store().keptIds(); } catch { return; }
    for (const id of ids) { try { const rec = store().localgit(id); if (rec?.state === 'kept') await ensure(rec.repo); } catch (e) { log(`keep ${id}: ${short(e?.message, 200)}`); } }
  }
  function start(ms = SWEEP_MS, lookMs = LOOK_MS) {
    clearInterval(timer);
    clearInterval(lookTimer);
    noLook = false;
    void guardAll();   // (at once, not after the first interval: the repositories kept before this version get their protection when the Code page starts)
    timer = setInterval(() => { void sweep(); }, ms);
    timer.unref?.();
    if (typeof heads === 'function' && lookMs > 0) { lookTimer = setInterval(() => { void look(); }, lookMs); lookTimer.unref?.(); }
  }
  const close = () => { clearInterval(timer); timer = null; clearInterval(lookTimer); lookTimer = null; };

  return { view, keep, pushNow, restore, snapshot, setAuto, setAutoCommit, commitTurn, decline, stop, sync, committed, turnEnded, keptRepo, sweep, look, guardAll, start, close };
}
