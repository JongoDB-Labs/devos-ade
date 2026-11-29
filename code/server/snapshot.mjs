// The snapshot of a kept project's uncommitted work (JON-1014): what was edited since the last commit, saved on the built-in git
// server as a commit of its own — never on a branch — so hours of work are not only in the sandbox's volume. keep.mjs asks for it
// every 10 minutes and at the end of an agent turn, and pushes the result to refs/devos/snapshots/<branch> (one ref a branch, each
// snapshot replaces the last: the one forced update there is, and it is of that ref alone).
// This file decides WHAT goes in. The same fail-closed check the end-of-turn auto-commit makes (autocommit.mjs: credentialPath for
// the name, secrets.mjs by way of vetted() for what the file holds) is made of every file, but where the auto-commit pauses for
// all of them, a snapshot leaves out the file that fails and names it, with why — the rest is kept. A file that cannot be seen whole
// (a diff cut for size, too many files, a status cut short) counts as failed: nothing is ever kept unchecked.
// What is checked is what is kept, by construction: the sandbox (bn-coded's git.snapshot) builds the commit first, in a temporary index
// (so the HEAD, the index, the stash and the branches of the project are never touched; it applies its own caps: 500 files, 1 MiB a
// file, 8 MiB in all), and answers the blob id each changed file has in it; the files are then read from that commit (git.file's
// snapshot scope: the git objects, which cannot change under the check) and scanned, and only a commit all of whose blobs were scanned
// is returned. A file that fails is left out and the commit built again without it; a blob that is not one already scanned (the file
// was written between the two builds) is scanned too — a few rounds at most, then nothing is kept this time. Nothing the scan did not
// see is ever pushed, whatever the clock or the file times say. A clean tree is {clean: true}: nothing to keep, nothing to say.
import { credentialPath, vetted } from './autocommit.mjs';

export const MAX_CHECKED = 200;   // files looked at in one snapshot (as the auto-commit's MAX_SCANNED); the rest are named as left out
const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');

/** leftText(l) -> "path: why" */
export const leftText = (l) => `${l.path}: ${l.why}`;

/** makeSnapshot({git, snap, repo, now}) -> one of
 *    {clean: true}                                  nothing is changed (or not a repository)
 *    {skipped: text}                                not now: a merge, rebase or conflict, a detached HEAD, a status that was cut short, files that kept changing
 *    {branch, empty: true, left}                    changes there are, but none could be kept (all left out, or only what HEAD has)
 *    {branch, commit, tree, files, bytes, left}     the snapshot commit made (git objects only; nothing points to it yet), every blob in it scanned
 *  git: {status(repo)}; snap: {build(repo, {branch, paths, since}), file(repo, commit, path)} (api.mjs gitSnapshot, gitSnapshotFile). left:
 *  [{path, why}] — every file left out, and why. */
export const ROUNDS = 4;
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
  const left = [];
  let paths = [];
  for (const p of pending) {
    if (credentialPath(p) && !isGone(st, p)) left.push({ path: ascii(p), why: 'its name says it holds a credential' });
    else if (paths.length >= MAX_CHECKED) left.push({ path: ascii(p), why: 'too many changed files to check' });
    else paths.push(p);
  }
  const vettedBlob = new Map();   // path -> the blob id that was scanned and found clean
  for (let round = 0; round < ROUNDS; round++) {
    if (!paths.length) return { branch: st.branch, empty: true, left };
    const made = await snap.build(repo, { branch: st.branch, paths, since });
    if (made.skipped) return { skipped: made.skipped };
    const sandboxLeft = Array.isArray(made.left) ? made.left : [];
    if (!made.ok) return { branch: st.branch, empty: true, left: [...left, ...sandboxLeft] };
    // every blob of the commit that is not one scanned already is read back from the commit itself and scanned
    const failed = [];
    for (const [p, oid] of Object.entries(made.blobs || {})) {
      // the name is looked at again, in what was built: a file git reported as deleted (so its name was not checked) may have been
      // written again before the build (a .env, say)
      if (credentialPath(p)) { failed.push({ path: ascii(p), why: 'its name says it holds a credential' }); continue; }
      if (vettedBlob.get(p) === oid) continue;
      let v;
      try { v = vetted(await snap.file(repo, made.commit, p), [p]); } catch { v = { unchecked: p }; }
      if (!v) vettedBlob.set(p, oid);
      else failed.push({ path: ascii(p), why: v.secret !== undefined ? `it looks like it holds a secret (${v.kind})` : 'it is too large or odd to check for secrets' });
    }
    if (!failed.length) {   // (every blob of the commit is in vettedBlob now: it was scanned, here or in an earlier round)
      return { branch: st.branch, commit: made.commit, tree: made.tree, files: made.files, bytes: made.bytes, left: [...left, ...sandboxLeft] };
    }
    left.push(...failed);
    const out = new Set(failed.map((f) => f.path));
    paths = paths.filter((p) => !out.has(ascii(p)));
  }
  return { skipped: 'the files kept changing while they were checked' };
}
// a path git reports as deleted needs no look at its name: it carries no content
const isGone = (st, p) => [...st.staged, ...st.unstaged].some((x) => x.path === p && x.code === 'D') && !st.untracked.some((x) => x.path === p);
