// Mirroring of the built-in git server's repositories (Forgejo's own repository mirroring; lib/localgit.sh, JON-810) to the
// remote git hosts you connected (GitHub, GitLab, any https server with an access token), driven from this container —
// the one that holds those hosts' credentials — through Caddy's internal site for it (caddy/localgit-on.caddy, :8099: a
// few API paths of one service, no sign-in header), with the built-in host's repository-scoped token. Two kinds, never
// mixed up:
//   push   the local repository is the source of truth and the remote a copy: Forgejo pushes all of its branches and tags
//          to the remote on every push here (sync_on_commit) and at an interval, and force-updates the remote's refs — what
//          is only there is overwritten. A normal collaborative remote (origin, fetch, pull, push) is a different thing.
//   pull   the remote is the source: a read-only local copy that Forgejo fetches at an interval (a new repository).
// The remote credential — a connected host's access token — is handed to Forgejo, which keeps it (encrypted with its own
// secret, in the gitdata volume) because it pushes and fetches on its own, later, whether or not this page is open. That is
// why only an access token is used (a sign-in's token lasts hours and cannot be renewed in there), and why a mirror is made
// only from the computer running DevOS ADE (./stack git-server mirror …, never the page). Forgejo reaches the remote only
// through a network of its own that exists while a mirror does (lib/localgit.sh), and only to the hosts named for it.
// Everything Forgejo answers is data: checked and cut before it goes anywhere.
import { GitHosts, HostError, LOCALGIT, httpsAuth } from './githosts.mjs';
import { parseRemoteUrl } from './gitremote.mjs';
import { short } from './validate.mjs';

export const API = process.env.LOCALGIT_API || 'http://caddy:8099';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// (a plain branch name: no glob characters, which would make a rule that matches more than one branch)
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/;
const INTERVAL = /^(?:[1-9][0-9]{0,2})(?:m|h)$|^0$/;   // 10m … 999h (Forgejo's minimum is 10m); 0: only on a push here (push mirrors)
const err = (status, m) => new HostError(status, m);
const ago = (t) => (typeof t === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(t) ? t : null);
const GO_ZERO = /^0001-01-01/;

// toInterval('8h') -> Forgejo's duration text ('8h0m0s'); '0' -> '0s' (no schedule)
export function toInterval(v) {
  if (v === undefined || v === null || v === '') return '8h0m0s';
  const s = String(v).trim();
  if (!INTERVAL.test(s)) throw err(400, 'an interval of 10m to 999h (8h, 30m), or 0 for a push mirror to push only when something is pushed here');
  if (s === '0') return '0s';
  const n = Number(s.slice(0, -1));
  if (s.endsWith('m')) { if (n < 10) throw err(400, 'an interval of at least 10 minutes (Forgejo\'s own minimum)'); return `${Math.floor(n / 60)}h${n % 60}m0s`; }
  return `${n}h0m0s`;
}

export function makeMirrors({ store = new GitHosts(), fetchImpl = globalThis.fetch, base = API, now = () => Date.now() } = {}) {
  // clean(text, max) -> the server's words, cut, on one line, with every credential this store holds (and any user:password@ in an
  // address) taken out: what Forgejo or a remote says can echo a token, and these words reach the page and the helper's record
  // (JON-970: nothing a connected host's token is in may leave this container)
  function clean(text, max = 300) {
    let t = typeof text === 'string' ? text : '';
    try {
      for (const h of store.read().hosts) {
        const sec = GitHosts.secret(h);
        if (typeof sec !== 'string' || sec.length < 4) continue;
        // (as sent, URL-encoded, and as a Basic header carries it: user:token in base64, or the token alone)
        const b64 = (x) => Buffer.from(x).toString('base64');
        for (const form of [sec, encodeURIComponent(sec), b64(`${h.username || 'x-access-token'}:${sec}`), b64(`x-access-token:${sec}`), b64(sec)]) t = t.split(form).join('…');
      }
    } catch { /* (an unreadable store: the address rule below still holds) */ }
    return short(t.replace(/\/\/[^/@\s]*@/g, '//'), max);
  }
  // the built-in host's token (repository scope): what Forgejo's API gets
  function local() {
    const h = store.read().hosts.find((x) => x.builtin === LOCALGIT.id);
    const tok = h ? GitHosts.secret(h) : null;
    if (!h || !tok) throw err(409, 'the built-in git server is not connected as a Git host yet: ./stack up connects it');
    return { token: tok, owner: h.username };
  }
  async function api(method, path, body) {
    const { token } = local();
    let res;
    try {
      res = await fetchImpl(`${base}/api/v1${path}`, { method, headers: { Authorization: `token ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000), redirect: 'error' });
    } catch { throw err(502, 'the built-in git server did not answer (./stack logs forgejo; is the Code page running?)'); }
    let json = null;
    const text = await res.text().catch(() => '');
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) throw err(res.status === 404 ? 404 : res.status === 401 || res.status === 403 ? 502 : 400, `the git server refused: ${clean(json?.message || `HTTP ${res.status}`, 300)}`);
    return json;
  }
  // the remote host and credential a mirror uses: a connected git host with an access token, for the URL's host
  function remoteFor(url) {
    let p;
    try { p = parseRemoteUrl(url); } catch (e) { throw err(400, e.message); }
    if (p.scheme !== 'https') throw err(400, 'a mirror needs an https:// remote (with a connected host\'s access token)');
    const h = store.match(p);
    if (!h) throw err(400, `${p.host}${p.port ? `:${p.port}` : ''} is not a connected git host: connect it (Git hosts) with an access token first`);
    return remoteWith(h, p);
  }
  function remoteWith(h, p) {
    if (h.builtin === LOCALGIT.id) throw err(400, 'that is the built-in git server itself');
    if (h.auth === 'oauth') throw err(400, `${h.label} is connected with a sign-in, whose token lasts hours and cannot be renewed inside the git server: connect it with an access token to mirror to it`);
    if (!httpsAuth(h.auth)) throw err(400, 'a mirror needs an access token');
    const secret = GitHosts.secret(h);
    if (!secret) throw err(400, `${h.label} has no access token`);
    const web = `https://${p.host}${p.port ? `:${p.port}` : ''}/${p.path.replace(/^~?\/*/, '').replace(/\.git\/?$/, '')}.git`;
    return { p, h, secret, web };
  }
  // a connected host named by its id and a repository path there (what the page sends: never an address or a credential)
  const REPO_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}){0,4}$/;
  function remoteByHost(hostId, repoPath) {
    const h = typeof hostId === 'string' ? store.read().hosts.find((x) => x.id === hostId) : null;
    if (!h) throw err(400, 'that is not a connected git host: connect it (Git hosts) with an access token first');
    if (h.builtin === LOCALGIT.id) throw err(400, 'that is the built-in git server itself');
    const bare = typeof repoPath === 'string' ? repoPath.replace(/\.git$/, '') : '';
    if (!REPO_PATH.test(bare) || bare.split('/').some((x) => x === '.' || x === '..')) throw err(400, 'the repository on the other host: owner/name (letters, digits, . _ -)');
    return remoteWith(h, { host: h.host, port: h.port && h.port !== 443 ? h.port : null, path: bare });
  }
  // resolve({host, path} | {remote}) -> {host, label, remote}: the host name (for the git server's way out) and the https address —
  // no credential (./stack git-server mirror asks this before it opens the way out)
  function resolve(b) {
    const r = b?.host !== undefined || b?.path !== undefined ? remoteByHost(b.host, b.path) : remoteFor(b?.remote);
    return { host: r.p.host, label: r.h.label, remote: r.web };
  }
  const view = (owner, repo, m) => ({ direction: 'push', repo: `${owner}/${repo}`, name: short(m.remote_name, 100), remote: short(String(m.remote_address || '').replace(/\/\/[^/@]*@/, '//'), 300),
    interval: short(m.interval, 20), syncOnCommit: m.sync_on_commit === true, createdAt: ago(m.created), lastSync: m.last_update && !GO_ZERO.test(m.last_update) ? ago(m.last_update) : null,
    lastError: m.last_error ? clean(m.last_error, 300) : null, force: true });
  const pullView = (r) => ({ direction: 'pull', repo: short(r.full_name, 140), name: null, remote: short(String(r.original_url || '').replace(/\/\/[^/@]*@/, '//'), 300), interval: short(r.mirror_interval, 20),
    syncOnCommit: false, createdAt: ago(r.created_at), lastSync: ago(r.mirror_updated), lastError: null, force: false });

  // list() -> every mirror of the owner: push mirrors of each repository, and the repositories that are pull mirrors
  async function list() {
    const { owner } = local();
    const out = [];
    const repos = [];
    for (let page = 1; page <= 20; page++) {
      const data = await api('GET', `/user/repos?limit=50&page=${page}`);
      if (!Array.isArray(data)) break;
      for (const x of data) if (x && x.owner?.login === owner && NAME.test(x.name || '')) repos.push(x);
      if (data.length < 50) break;
    }
    for (const r of repos) {
      if (r.mirror === true) out.push(pullView(r));
      let ms = [];
      try { ms = await api('GET', `/repos/${owner}/${r.name}/push_mirrors`); } catch { ms = []; }
      for (const m of Array.isArray(ms) ? ms.slice(0, 20) : []) out.push(view(owner, r.name, m));
    }
    return out;
  }

  // --- no uncommitted-work snapshot reaches a mirror (JON-1014) ---
  // keep.mjs keeps refs/devos/snapshots/<branch> in a kept repository (uncommitted work, secret-checked, but never meant to leave this
  // computer). A Forgejo push mirror pushes every ref of the repository, force, so a mirror made while those refs exist would carry
  // them to GitHub or wherever it points. Every way a mirror is made here (./stack git-server mirror … by way of mirror-host.mjs, and
  // the Code page's own calls) ends in add() or change() below, which take every such ref off the server first — and refuse the
  // mirror, with a plain error, when one cannot be taken off or the server cannot be asked — and once more after it is made, for a
  // snapshot that was on its way meanwhile. (A mirror made in the git server's own web page does not pass here: keep.mjs's rule — no
  // snapshot of a repository that has a mirror, those already there taken off — meets it at the next snapshot.)
  const SNAP_REFS = 'devos/snapshots';
  const pkt = (t) => `${(t.length + 4).toString(16).padStart(4, '0')}${t}`;
  // snapshotRefs(name) -> [{ref, sha}]: the snapshot refs the server holds for the repository (none: [])
  async function snapshotRefs(name) {
    const { owner: o } = local();
    let data;
    try { data = await api('GET', `/repos/${o}/${name}/git/refs/${SNAP_REFS}`); } catch (e) { if (e.status === 404) return []; throw e; }
    if (!Array.isArray(data)) throw err(502, 'the git server did not list the uncommitted-work snapshots of the repository');
    return data.map((x) => ({ ref: x?.ref, sha: x?.object?.sha })).filter((x) => typeof x.ref === 'string' && x.ref.startsWith(`refs/${SNAP_REFS}/`) && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(x.sha ?? ''));
  }
  // dropSnapshots(name) — every snapshot ref of the repository deleted, by a receive-pack request that holds nothing but delete commands (the
  // same route Caddy's internal site lets through for create()); then the server is asked again: one that is still there is an error
  async function dropSnapshots(name) {
    const { token, owner: o } = local();
    const refs = await snapshotRefs(name);
    if (!refs.length) return 0;
    const cmds = refs.map((r, i) => pkt(`${r.sha} ${'0'.repeat(r.sha.length)} ${r.ref}${i === 0 ? '\0 report-status' : ''}\n`)).join('');
    let res, text = '';
    try {
      res = await fetchImpl(`${base}/${o}/${name}.git/git-receive-pack`, { method: 'POST', body: `${cmds}0000`, redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { Authorization: `Basic ${Buffer.from(`${o}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-git-receive-pack-request', Accept: 'application/x-git-receive-pack-result' } });
      text = await res.text().catch(() => '');
    } catch { /* below: the refs are looked at again */ }
    let left = [];
    try { left = await snapshotRefs(name); } catch (e) { throw err(502, `no mirror was made: the uncommitted-work snapshots of ${o}/${name} could not be checked (${e?.message ?? e})`); }
    if (left.length) throw err(409, `no mirror was made: ${o}/${name} holds ${left.length} snapshot${left.length === 1 ? '' : 's'} of uncommitted work (${left.slice(0, 3).map((x) => x.ref).join(', ')}) that a mirror would copy to the other host, and they could not be taken off${res && !res.ok ? ` (HTTP ${res.status})` : ''}`);
    return refs.length;
  }

  // dropAfter(repo, made) — every snapshot ref taken off once more AFTER a mirror was made (one may have landed between the first look and the
  // mirror): when that fails, or refs remain, the mirror just made is removed again and the call fails with that plain error — a mirror that may
  // carry a snapshot is never left behind and never reported as made
  async function dropAfter(repo, made) {
    const { owner: o } = local();
    try { await dropSnapshots(repo); } catch (e) {
      const fresh = made?.remote_name;
      let undone = '';
      try {
        if (!NAME.test(String(fresh || ''))) throw err(502, 'the git server did not name the new mirror');
        await api('DELETE', `/repos/${o}/${repo}/push_mirrors/${fresh}`);
      } catch (e2) { undone = `; the new mirror ${short(String(fresh || '?'), 100)} could not be removed either (${e2?.message ?? e2}): remove it (./stack git-server mirror remove ${repo} ${short(String(fresh || '?'), 100)})`; }
      throw err(e?.status === 409 ? 409 : 502, `${/^no mirror was made/.test(e?.message ?? '') ? '' : 'no mirror was made: the uncommitted-work snapshots could not be taken off (' }${e?.message ?? e}${/^no mirror was made/.test(e?.message ?? '') ? '' : ')'}${undone}`);
    }
  }

  // add({direction, repo, remote, interval, syncOnCommit}) -> the mirror (as list shows it)
  async function add(b) {
    const { owner } = local();
    const direction = b?.direction;
    if (direction !== 'push' && direction !== 'pull') throw err(400, 'direction: push or pull');
    const repo = String(b?.repo || '');
    if (!NAME.test(repo)) throw err(400, 'the repository on the built-in server (its name: letters, digits, . _ -)');
    if (b?.host !== undefined && b?.remote !== undefined) throw err(400, 'name the remote by one of: a connected host and a path, or an address');
    const r = b?.host !== undefined || b?.path !== undefined ? remoteByHost(b.host, b.path) : remoteFor(b?.remote);
    const interval = toInterval(b?.interval);
    if (direction === 'push') {
      if (interval !== '0s' && Number.parseInt(interval, 10) < 0) throw err(400, 'interval');
      try { await api('GET', `/repos/${owner}/${repo}`); } catch (e) { throw e.status === 404 ? err(404, `no repository ${owner}/${repo} on the built-in server: push to it first (a push creates it)`) : e; }
      await dropSnapshots(repo);   // (before: a mirror made with one there would carry it)
      const m = await api('POST', `/repos/${owner}/${repo}/push_mirrors`, { remote_address: r.web, remote_username: r.h.username || 'x-access-token', remote_password: r.secret,
        interval, sync_on_commit: b?.syncOnCommit !== false });
      await dropAfter(repo, m);   // (and after: one that was on its way is taken off, and the mirror's next push takes it off the other host)
      return view(owner, repo, m);
    }
    const created = await api('POST', '/repos/migrate', { clone_addr: r.web, auth_username: r.h.username || 'x-access-token', auth_password: r.secret, mirror: true, private: true,
      mirror_interval: interval === '0s' ? '8h0m0s' : interval, repo_name: repo, repo_owner: owner, service: 'git', issues: false, pull_requests: false, releases: false, labels: false, milestones: false, wiki: false });
    return pullView(created);
  }

  async function sync(b) {
    const { owner } = local();
    const repo = String(b?.repo || '');
    if (!NAME.test(repo)) throw err(400, 'the repository on the built-in server');
    const direction = b?.direction === 'pull' ? 'pull' : 'push';
    await api('POST', `/repos/${owner}/${repo}/${direction === 'pull' ? 'mirror-sync' : 'push_mirrors-sync'}`);
    return { ok: true, repo: `${owner}/${repo}`, direction, at: now() };
  }

  // change({repo, name, interval?, syncOnCommit?}) -> the mirror (as list shows it): Forgejo has no call to edit a push mirror, so the
  // new one is made first (the connected host's token is read here, as add does) and the old one deleted after; a new one the server
  // refuses leaves the old as it was. What is left out keeps the old mirror's value.
  async function change(b) {
    let made = null;
    try { made = await changeMake(b); } catch (e) { throw err(e?.status ?? 400, `not changed: ${e?.message ?? e}`); }
    const { owner, repo, name, r } = made;
    try {
      await api('DELETE', `/repos/${owner}/${repo}/push_mirrors/${name}`);
    } catch (e) {
      // the old one stays: take the new one away again, so one mirror pushes, as before; if that fails too, say both
      const first = e?.message ?? String(e);
      const fresh = made.mirror?.remote_name;
      try {
        if (!NAME.test(String(fresh || ''))) throw err(502, 'the git server did not name the new mirror');
        await api('DELETE', `/repos/${owner}/${repo}/push_mirrors/${fresh}`);
      } catch (e2) {
        throw err(502, `a new mirror ${short(String(fresh || '?'), 100)} was made, but the old one ${name} could not be removed (${first}; ${e2?.message ?? e2}): both push to ${r.web} now: remove ${name} (Remove in the list, or ./stack git-server mirror remove ${repo} ${name})`);
      }
      throw err(e?.status ?? 502, `not changed: the old mirror ${name} could not be removed (${first}), so the new one was removed again`);
    }
    return view(owner, repo, made.mirror);
  }
  // (change, up to the new mirror made: -> what the old one's delete needs)
  async function changeMake(b) {
    const { owner } = local();
    const repo = String(b?.repo || '');
    if (!NAME.test(repo)) throw err(400, 'the repository on the built-in server');
    const name = String(b?.name || '');
    if (!NAME.test(name)) throw err(400, 'the mirror\'s name (./stack git-server mirror list)');
    const interval = b?.interval === undefined || b?.interval === null || b?.interval === '' ? null : toInterval(b.interval);
    if (b?.syncOnCommit !== undefined && typeof b.syncOnCommit !== 'boolean') throw err(400, 'syncOnCommit: true or false');
    const ms = await api('GET', `/repos/${owner}/${repo}/push_mirrors`);
    const old = Array.isArray(ms) ? ms.find((m) => m && m.remote_name === name) : null;
    if (!old) throw err(404, `no mirror ${name} of ${owner}/${repo} (./stack git-server mirror list)`);
    const r = remoteFor(String(old.remote_address || '').replace(/\/\/[^/@]*@/, '//'));
    await dropSnapshots(repo);
    const made = await api('POST', `/repos/${owner}/${repo}/push_mirrors`, { remote_address: r.web, remote_username: r.h.username || 'x-access-token', remote_password: r.secret,
      interval: interval ?? (typeof old.interval === 'string' && /^[0-9hms]{2,20}$/.test(old.interval) ? old.interval : '8h0m0s'), sync_on_commit: b?.syncOnCommit ?? old.sync_on_commit === true });
    await dropAfter(repo, made);   // (the new mirror is removed again, the old one untouched, when a snapshot landed meanwhile and cannot be taken off)
    return { owner, repo, name, r, mirror: made };
  }

  async function remove(b) {
    const { owner } = local();
    const repo = String(b?.repo || '');
    if (!NAME.test(repo)) throw err(400, 'the repository on the built-in server');
    if (b?.direction === 'pull') throw err(400, 'a pull mirror is a repository: delete it in the git server\'s web UI (Settings › Danger zone), or convert it there');
    const name = String(b?.name || '');
    if (!NAME.test(name)) throw err(400, 'the mirror\'s name (./stack git-server mirror list)');
    await api('DELETE', `/repos/${owner}/${repo}/push_mirrors/${name}`);
    return { ok: true };
  }

  // owner() -> the built-in server's account, or null while it is not connected as a Git host (no error: the page asks)
  function owner() {
    try { return local().owner; } catch { return null; }
  }
  // nameFree(name) -> {owner, name, repo}: the owner has no repository of that name (keep.mjs: Keep it on your local git server; the
  // first push makes it). One that exists is a plain 409.
  async function nameFree(name) {
    const { owner: o } = local();
    if (typeof name !== 'string' || !NAME.test(name)) throw err(400, 'a repository name of letters, digits, . _ and - (at most 100)');
    try { await api('GET', `/repos/${o}/${name}`); } catch (e) {
      if (e.status === 404) return { owner: o, name, repo: `${o}/${name}` };
      throw e;
    }
    throw err(409, `${o}/${name} is on the git server already, so pick another name`);
  }

  // create(name) -> {owner, name, repo}: the owner's new repository of that name, empty and private (keep.mjs: the project is in the Git
  // tab from the moment it is kept; the first push then fills it). Only after nameFree said the name is free. Made the way a push to a
  // repository that does not exist yet makes one (the server's push-to-create, private, as the sandbox's own push does through the
  // terminal's gateway): a git receive-pack request with no commands, which asks for nothing to be changed and makes the repository.
  // (Forgejo's own "create a repository" call needs the write:user scope, which the built-in host's token — repository scope only,
  // never shown — does not have, and is not widened for this.) What the server then says is looked at: the repository must be there.
  async function create(name) {
    const { token, owner: o } = local();
    if (typeof name !== 'string' || !NAME.test(name)) throw err(400, 'a repository name of letters, digits, . _ and - (at most 100)');
    let res;
    try {
      res = await fetchImpl(`${base}/${o}/${name}.git/git-receive-pack`, { method: 'POST', body: '0000', redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { Authorization: `Basic ${Buffer.from(`${o}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-git-receive-pack-request', Accept: 'application/x-git-receive-pack-result' } });
    } catch { throw err(502, 'the built-in git server did not answer (./stack logs forgejo; is the Code page running?)'); }
    await res.text().catch(() => '');
    if (!res.ok) throw err(res.status === 401 || res.status === 403 ? 502 : 400, `the git server would not make ${o}/${name} (HTTP ${res.status})`);
    try { await api('GET', `/repos/${o}/${name}`); } catch (e) { throw err(502, `the git server did not make ${o}/${name}: ${e.message}`); }
    return { owner: o, name, repo: `${o}/${name}` };
  }

  // protect(name) -> the branch protected: the repository's default branch (what the server says it is just now: "main" while it is
  // empty, the branch of the first push after that) gets a protection rule that refuses a force-push and a deletion of it (Forgejo
  // 17.0.1: any protected branch refuses both in its pre-receive hook, for every account, an admin's too; the rule has no field for
  // that, so none is sent). Ordinary pushes stay allowed: enable_push on, no allow-list, so the token that pushes today still can.
  // A rule by plain branch name may exist before the branch does (checked in Forgejo's CreateBranchProtection: the branch is looked
  // up only to set a flag), so an empty repository is protected from its first push. One that exists already is a 403 "already exist"
  // and counts as done. The token needs write:repository and the account to own the repository (the route asks for its admin), both
  // true of the built-in host; the call is the one POST Caddy's internal site lets through for it (caddy/localgit-on.caddy @protect).
  // defaultBranch(name) -> the repository's default branch as the server says it, or null while it says none (an empty repository before
  // its first push); a name that is not a plain branch name is an error, never a guess: a rule for another branch would pass for this one's.
  async function defaultBranch(name) {
    const { owner: o } = local();
    if (typeof name !== 'string' || !NAME.test(name)) throw err(400, 'a repository name of letters, digits, . _ and - (at most 100)');
    const repo = await api('GET', `/repos/${o}/${name}`);
    const b = repo?.default_branch;
    if (b === undefined || b === null || b === '') return null;
    if (typeof b !== 'string' || !BRANCH.test(b)) throw err(502, `the default branch of ${o}/${name} is not a plain branch name, so it was not protected`);
    return b;
  }
  async function protect(name) {
    const { owner: o } = local();
    // (BRANCH has no glob characters, so the rule name is one branch and can never become a pattern that matches several)
    const branch = (await defaultBranch(name)) ?? 'main';   // (none yet: "main" is the branch the first push is expected to make; the caller checks later)
    try {
      await api('POST', `/repos/${o}/${name}/branch_protections`, { rule_name: branch, enable_push: true, enable_push_whitelist: false, enable_merge_whitelist: false,
        enable_status_check: false, required_approvals: 0 });
    } catch (e) { if (!/already exist/i.test(e.message)) throw e; }
    return branch;
  }

  // hasPushMirror(name) -> whether the repository has a push mirror (Forgejo pushes with `git push --mirror` and force: every ref of the
  // repository goes to the remote, which would carry refs/devos/snapshots/* — uncommitted work — to GitHub or wherever the mirror
  // points; keep.mjs keeps no snapshot of such a repository, JON-1014). A server that does not answer is an error, never "no mirror".
  async function hasPushMirror(name) {
    const { owner: o } = local();
    if (typeof name !== 'string' || !NAME.test(name)) throw err(400, 'a repository name of letters, digits, . _ and - (at most 100)');
    const ms = await api('GET', `/repos/${o}/${name}/push_mirrors`);
    if (!Array.isArray(ms)) throw err(502, 'the git server did not say whether the repository has a mirror');
    return ms.length > 0;
  }

  // branchRecorded(name, branch) -> whether Forgejo's list of the repository's branches (read from its database, unlike the one-branch call,
  // which reads git and answers as soon as the push lands) has the branch: its own record of a push is made a moment after the push
  // returns, and a repository page opened before that makes Forgejo record the branch itself, alongside the push's (JON-1421). Forgejo
  // 17.0.1's list is the only API call that reads the table; with 0 rows on a non-empty repository it records them itself, so a call that
  // loses that race answers 500 to us (an error here is "not yet"), never to a page. Any error, a 404 included, is false.
  async function branchRecorded(name, branch) {
    const { owner: o } = local();
    if (typeof name !== 'string' || !NAME.test(name) || typeof branch !== 'string') return false;
    try {
      const bs = await api('GET', `/repos/${o}/${name}/branches?limit=50`);
      return Array.isArray(bs) && bs.some((b) => b?.name === branch);
    } catch { return false; }
  }

  // hosts() -> the host names the mirrors reach (the egress the git server gets is limited to them)
  async function hosts() {
    const set = new Set();
    for (const m of await list()) { try { set.add(new URL(m.remote).hostname); } catch { /* not a URL */ } }
    return [...set].sort();
  }
  return { list, add, change, resolve, sync, remove, hosts, owner, nameFree, create, protect, defaultBranch, branchRecorded, hasPushMirror, snapshotRefs, dropSnapshots };
}
