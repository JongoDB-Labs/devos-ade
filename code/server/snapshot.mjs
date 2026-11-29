// The snapshot of a kept project's uncommitted work (JON-1014): what was edited since the last commit, saved on the built-in git
// server as a commit of its own — never on a branch — so hours of work are not only in the sandbox's volume. keep.mjs asks for it
// every 10 minutes and at the end of an agent turn, and pushes the result to refs/devos/snapshots/<branch> (one ref a branch, each
// snapshot replaces the last: the one forced update there is, and it is of that ref alone).
// This file decides WHAT goes in. The same fail-closed check the end-of-turn auto-commit makes (autocommit.mjs: credentialPath for
// the name, secrets.mjs by way of vetted() for what the file holds) is made of every file, but where the auto-commit pauses for
// all of them, a snapshot leaves out the file that fails and names it, with why — the rest is kept. A file that cannot be seen whole
// (a diff or a file cut for size, too many files, a status cut short) counts as failed: nothing is ever kept unchecked. The sandbox
// (bn-coded's git.snapshot) builds the commit in a temporary index from the paths allowed here, and applies its own caps (500 files,
// 1 MiB a file, 8 MiB in all; a file that was written after the check began is left for the next one), so the HEAD, the index, the
// stash and the branches of the project are never touched. A clean tree is {clean: true}: nothing to keep, nothing to say.
import { credentialPath, vetted } from './autocommit.mjs';

export const MAX_CHECKED = 200;   // files looked at in one snapshot (as the auto-commit's MAX_SCANNED); the rest are named as left out
const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');

/** leftText(l) -> "path: why" */
export const leftText = (l) => `${l.path}: ${l.why}`;

/** makeSnapshot({git, snap, repo, now}) -> one of
 *    {clean: true}                                  nothing is changed (or not a repository)
 *    {skipped: text}                                not now: a merge, rebase or conflict, a detached HEAD, a status that was cut short
 *    {branch, empty: true, left}                    changes there are, but none could be kept (all left out, or only what HEAD has)
 *    {branch, commit, tree, files, bytes, left}     the snapshot commit made (git objects only; nothing points to it yet)
 *  git: {status(repo), file(repo, {scope, path})} (api.mjs); snap: {build(repo, {branch, paths, since})} (api.mjs gitSnapshot). left:
 *  [{path, why}] — every file left out, and why. */
export async function makeSnapshot({ git, snap, repo, now = () => Date.now() }) {
  const since = now();
  const st = await git.status(repo);
  if (!st.repo) return { clean: true };
  if (st.state || st.conflicts.length) return { skipped: 'a merge, rebase or conflict is in progress' };
  if (st.detached || !st.branch) return { skipped: 'no branch is checked out' };
  const pending = [...new Set([...st.staged, ...st.unstaged, ...st.untracked].map((x) => x.path))];
  if (!pending.length) return { clean: true, branch: st.branch };
  // (a list cut short cannot be checked whole: fail closed, nothing is kept this time)
  if (st.truncated) return { skipped: 'too many changed files to check' };
  const removed = new Set([...st.staged, ...st.unstaged].filter((x) => x.code === 'D').map((x) => x.path));
  const scopes = new Map();
  for (const [scope, list] of [['staged', st.staged], ['unstaged', st.unstaged], ['untracked', st.untracked]]) {
    for (const x of list) {
      if (removed.has(x.path) && scope !== 'untracked') continue;   // (a deleted file written again is a new file: checked)
      if (!scopes.has(x.path)) scopes.set(x.path, []);
      scopes.get(x.path).push(scope);
    }
  }
  const left = [];
  const allowed = pending.filter((p) => removed.has(p) && !scopes.has(p));   // (a deletion carries no content: kept as it is)
  let looked = 0;
  for (const [p, sc] of scopes) {
    if (credentialPath(p)) { left.push({ path: ascii(p), why: 'its name says it holds a credential' }); continue; }
    if (++looked > MAX_CHECKED) { left.push({ path: ascii(p), why: 'too many changed files to check' }); continue; }
    let why = null;
    for (const scope of sc) {
      let v;
      try { v = vetted(await git.file(repo, { scope, path: p }), [p]); } catch { v = { unchecked: p }; }
      if (v?.secret !== undefined) { why = `it looks like it holds a secret (${v.kind})`; break; }
      if (v) { why = 'it is too large or odd to check for secrets'; break; }
    }
    if (why) left.push({ path: ascii(p), why }); else allowed.push(p);
  }
  if (!allowed.length) return { branch: st.branch, empty: true, left };
  const made = await snap.build(repo, { branch: st.branch, paths: allowed, since });
  const sandboxLeft = Array.isArray(made.left) ? made.left : [];
  if (made.skipped) return { skipped: made.skipped };
  if (!made.ok) return { branch: st.branch, empty: true, left: [...left, ...sandboxLeft] };
  return { branch: st.branch, commit: made.commit, tree: made.tree, files: made.files, bytes: made.bytes, left: [...left, ...sandboxLeft] };
}
