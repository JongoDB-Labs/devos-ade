// Commit a kept project's pending work at the end of an agent turn (JON-1139). The push is keep.mjs's own, after it.
// One commit on the branch checked out, made of the files that are safe to commit: nothing is committed at all (not a
// part of it) when the changes hold a credential file by name or something secret-shaped by content (secrets.mjs), and
// the reason is said. A clean tree is no commit. Files git ignores are never in the status, so never staged; they are
// staged by name, never `add -A`. Nothing is amended, rewritten or forced.
import { isSecretName, scan } from './secrets.mjs';

export const TRAILER = 'DevOS-ADE-Auto-Commit: end-of-turn';
export const PAUSED = 'Auto-sync paused this turn';
const EXAMPLE = /^\.env\.(example|sample|template)$/i;
const KEY_EXT = /\.(pem|key|p12|pfx|keystore|p8|jks|ppk|tfvars)$/i;
const SSH_KEY = /^id_(rsa|ed25519|ecdsa|dsa)(?!.*\.pub$)/i;
const NAMED = /^(\.envrc|\.netrc|\.pgpass|\.htpasswd|kubeconfig|terraform\.tfstate(\.backup)?|secrets\.(json|ya?ml))$/i;
const BACKUP = /(\.bak|\.orig|~)$/i;
const STAGE_AT_ONCE = 100;
const MAX_SCANNED = 200;

/** credentialPath(path) -> whether a file's name says it holds a credential (case does not matter, and a backup suffix
 *  .bak, .orig or ~ is looked through): .env and .env.* (not .env.example, .sample or .template), .envrc, *.pem, *.key,
 *  *.p12, *.pfx, *.keystore, *.p8, *.jks, *.ppk, *.tfvars, terraform.tfstate, secrets.json/.yml/.yaml, ssh private keys,
 *  .netrc, .pgpass, .htpasswd, kubeconfig, anything in .ssh/, *credentials*, and a .json file whose name secrets.mjs calls
 *  a secret's (service-account keys). Not .npmrc or package.json: their content is scanned, so a clean one is committed. */
export function credentialPath(p) {
  const parts = String(p).split('/');
  while (BACKUP.test(parts[parts.length - 1])) parts[parts.length - 1] = parts[parts.length - 1].replace(BACKUP, '');
  const base = parts[parts.length - 1];
  if (parts.slice(0, -1).includes('.ssh')) return true;
  if (base.toLowerCase() === '.env' || (/^\.env\./i.test(base) && !EXAMPLE.test(base))) return true;
  if (KEY_EXT.test(base) || SSH_KEY.test(base) || NAMED.test(base)) return true;
  if (/credentials?/i.test(base)) return true;
  return /\.json$/i.test(base) && isSecretName(base.slice(0, -5));
}

const pausedText = (what) => `${PAUSED}: ${what}. Review and commit manually.`;
const hit = (path, why) => ({ committed: false, paused: pausedText(`a possible secret or credential in your changes (${path}: ${why})`) });
const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');

// the added lines of one file of a diff (git.file's parsed hunks), joined, with NUL bytes taken out: a file in UTF-16 (a config saved by
// a Windows editor) has a NUL between its letters, which would hide a token from every pattern; so the text is scanned as it is AND
// with its NULs taken out (never more lenient than before)
const addedText = (f) => f.hunks.flatMap((h) => h.lines.filter((l) => l[0] === '+').map((l) => l.slice(1))).join('\n');
// The fixed-shape kinds: a token with a set prefix and length. Only these are looked for in real binary data (an image read as text is full
// of ':' and '@' and runs of letters that the heuristic kinds -- a password in a URL, a value under a secret's name -- take for secrets).
// Not too-long (a text over 8 MiB: a patch is never that big) or too-many (more than 1,000 findings, or of one kind): looking for these kinds
// only, they cannot be said by a heuristic one; one of these kinds overflowing is still a finding of the whole text, so it still pauses.
const FIXED = new Set(['private-key', 'aws-key-id', 'aws-secret', 'bedrock-api-key', 'github-token', 'gitlab-token', 'slack-token', 'slack-webhook',
  'anthropic-key', 'openai-key', 'google-api-key', 'google-oauth', 'stripe-key', 'sendgrid-key', 'azure-key', 'digitalocean-token', 'shopify-token',
  'linear-key', 'atlassian-token', 'age-key', 'base64-key', 'npm-token', 'pypi-token', 'huggingface-token', 'jwt']);
const MEDIA = ['image', 'font', 'audio', 'video'];
// the printable runs of at least 16 characters anywhere in a text, joined: a text region inside binary data (a database row, a config)
// (ASCII only: with the 0xa0-0xff of a latin1 reading, 1 MiB of random bytes holds runs of 16 that the heuristic kinds then take for secrets)
const RUN = /[\t\r\n\x20-\x7e]{16,}/g;
const printableRuns = (t) => (t.match(RUN) ?? []).join('\n');
/** scanText(text, media) -> the findings. Content without a NUL, or a file whose own first bytes do not say it is media (media: image, font,
 *  audio or video, from bn-coded's git.file), is scanned in full, as it is and with its NULs taken out (UTF-16 text has a NUL between its
 *  letters): as a text file always was. Media with a NUL in it (an image read as text is full of ':' and '@' that the heuristic kinds take for
 *  secrets): the fixed-shape kinds over all of it, and every kind over its printable ASCII runs of 16 characters or more (as it is and with
 *  NULs out), so a text region inside it is still checked as text. Whether a file is media is decided by its first bytes, never by how
 *  printable its content looks (a text file with a NUL and many control bytes gets the full scan). */
export function scanText(text, media = null) {
  if (!text.includes('\0')) return scan(text);
  const s = text.replaceAll('\0', '');
  if (!MEDIA.includes(media)) {
    const found = scan(text);
    return found.length ? found : scan(s);
  }
  const fixed = scan(text, { kinds: FIXED });
  if (fixed.length) return fixed;
  const fixed2 = scan(s, { kinds: FIXED });
  if (fixed2.length) return fixed2;
  const runs = scan(printableRuns(text));
  return runs.length ? runs : scan(printableRuns(s));
}
const scanAdded = (f, media = null) => scanText(addedText(f), media);
const unchecked = (what) => ({ committed: false, paused: pausedText(`${what} could not be checked for secrets`) });
/** vetted(answer, want) -> null when what git.file answered holds nothing secret-shaped and was seen WHOLE, else {unchecked: path} (a cut
 *  diff (truncated), a cut or odd file (cut, bad), or a wanted path with no entry) or {secret: path, kind}. Fails closed: only a file git
 *  itself calls binary (or a symlink, or a deletion) is passed over. want: the paths that must be in the answer. answer.media (image, font,
 *  audio, video: bn-coded's, from the file's own first bytes) decides how deep content with a NUL is scanned (scanText); no media: in full.
 *  The snapshot of uncommitted work (snapshot.mjs, JON-1014) uses this very check, file by file, on the snapshot commit's diff, which
 *  git makes with --text (so a file git calls binary is read as lines there). A file the answer calls binary is passed over HERE: the auto-commit asks for it again as text (checkedFile below), so a token in a
 *  file git calls binary (a UTF-16 config) is never committed unscanned. */
export function vetted(answer, want = []) {
  const files = Array.isArray(answer?.files) ? answer.files : [];
  if (answer?.truncated === true) return { unchecked: want.length === 1 ? ascii(want[0]) : 'a large change' };
  const seen = new Set();
  for (const f of files) {
    seen.add(f.path);
    if (f.cut || f.bad) return { unchecked: ascii(f.path) };
    if (f.binary || f.symlink || f.status === 'deleted') continue;
    const found = scanAdded(f, answer?.media);
    if (found.length) return { secret: ascii(f.path), kind: found[0].kind };
  }
  for (const p of want) if (!seen.has(p)) return { unchecked: ascii(p) };
  return null;
}
/** secretIn(answer, want) -> null when what git.file answered is fine (see vetted), else the pause. */
function secretIn(answer, want = []) {
  const v = vetted(answer, want);
  if (!v) return null;
  return v.secret !== undefined ? hit(v.secret, v.kind) : unchecked(v.unchecked);
}
// checkedFile(git, repo, req, want) -> null when what git.file answered for req is fine, else the pause. A file the answer calls binary (not a
// link, not a deletion), and an untracked file too big to be shown at all, is asked for again on its own as text (git.file {scope, path, text:
// true}: git hands over its bytes as lines, with media) and that answer is vetted too: a secret is a pause naming the file; one still binary,
// or not read whole, could not be checked -- except a file whose own first bytes say it is media (an image, font, audio or video): what was
// read of it is scanned, and it is committed. Accepted risk: a file that starts with a media signature is committed with what lies past the
// read cap unscanned (a crafted file could hide a token there; this gate guards against accidents, not a hostile author).
const isBinary = (f) => f.binary && !f.symlink && f.status !== 'deleted';
async function asText(git, repo, scope, path) {
  const text = await git.file(repo, { scope, path, text: true });
  const files = Array.isArray(text?.files) ? text.files : [];
  if (files.some(isBinary)) return unchecked(ascii(path));
  const v = vetted(text, [path]);
  if (!v) return null;
  if (v.secret !== undefined) return hit(v.secret, v.kind);
  const got = files.find((x) => x.path === path);
  if (!got || got.bad) return unchecked(ascii(path));
  const found = scanAdded(got, text.media);
  if (found.length) return hit(ascii(path), found[0].kind);
  // (media committed unread needs real binary data in what WAS read: a NUL; a text file with a weak signature, a CSV starting "BMW,", pauses)
  return MEDIA.includes(text.media) && addedText(got).includes('\0') ? null : unchecked(ascii(path));
}
async function checkedFile(git, repo, req, want = [], first = null) {
  const answer = first ?? await git.file(repo, req);
  if (req.scope === 'untracked' && req.path && answer?.truncated === true) return asText(git, repo, 'untracked', req.path);
  const r = secretIn(answer, want);
  if (r) return r;
  for (const f of Array.isArray(answer?.files) ? answer.files : []) {
    if (!isBinary(f)) continue;
    const t = await asText(git, repo, req.scope, f.path);
    if (t) return t;
  }
  return null;
}
const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/** autoCommit({git, repo, now}) -> {committed: false, clean: true} | {committed: false, paused: text} | {committed: false, error: text}
 *  | {committed: true, head, paths}. git: {status(repo), file(repo, {scope, path}), stage(repo, paths), commit(repo, message)}
 *  (api.mjs's gitStatus, gitFile, gitStage, gitCommit). */
export async function autoCommit({ git, repo }) {
  const st = await git.status(repo);
  if (!st.repo) return { committed: false, clean: true };
  if (st.state || st.detached || st.conflicts.length) return { committed: false, paused: pausedText('a merge, rebase or detached HEAD is in progress, or files are in conflict') };
  const unstaged = [...st.unstaged, ...st.untracked];
  const pending = [...new Set([...st.staged, ...unstaged].map((x) => x.path))];
  if (!pending.length) return { committed: false, clean: true };
  if (st.truncated) return { committed: false, paused: pausedText('too many changed files to check') };
  const removed = new Set([...st.staged, ...st.unstaged].filter((x) => x.code === 'D').map((x) => x.path));
  // 1. the names
  for (const p of pending) if (!removed.has(p) && credentialPath(p)) return hit(ascii(p), 'a credential file');
  // 2. the content of what would be committed (the added lines)
  const toScan = [...st.unstaged.filter((x) => x.code !== 'D').map((x) => ['unstaged', x.path]), ...st.untracked.map((x) => ['untracked', x.path])];
  if (toScan.length > MAX_SCANNED) return { committed: false, paused: pausedText('too many changed files to check') };
  if (st.staged.length) {
    const r = await checkedFile(git, repo, { scope: 'staged' }, st.staged.map((x) => x.path));
    if (r) return r;
  }
  for (const [scope, path] of toScan) {
    const r = await checkedFile(git, repo, { scope, path }, [path]);
    if (r) return r;
  }
  // 3. stage what is not staged (by name, 100 at a time); a failure puts back what was staged here
  const stage = [...new Set(unstaged.map((x) => x.path))];
  const mine = stage.filter((p) => !st.staged.some((x) => x.path === p));   // (a path staged by you before stays staged whatever happens)
  const putBack = async () => {
    for (let i = 0; i < mine.length; i += STAGE_AT_ONCE) { try { await git.unstage?.(repo, mine.slice(i, i + STAGE_AT_ONCE)); } catch { /* the error told is the first */ } }
  };
  for (let i = 0; i < stage.length; i += STAGE_AT_ONCE) {
    let ok = false, why = 'could not stage the changes';
    try { ok = (await git.stage(repo, stage.slice(i, i + STAGE_AT_ONCE))).ok === true; } catch (e) { why = `could not stage the changes: ${ascii(String(e?.message ?? e)).slice(0, 150)}`; }
    if (!ok) { await putBack(); return { committed: false, error: why }; }
  }
  // 4. what is staged now is checked once more, whole: exactly the files vetted above, with nothing secret-shaped in them (a file
  // staged or changed meanwhile is caught here). The few milliseconds between this look and the commit are not closed: a single
  // user's local tool, an accepted limit.
  // (a file git calls binary is asked for again as text here too, as in step 2)
  let last, verdict;
  try {
    last = await git.file(repo, { scope: 'staged' });
    verdict = await checkedFile(git, repo, { scope: 'staged' }, pending, last);
  } catch (e) { await putBack(); return { committed: false, error: ascii(String(e?.message ?? e)).slice(0, 200) }; }
  const got = new Set((Array.isArray(last?.files) ? last.files : []).map((f) => f.path));
  if (verdict || !same(got, new Set(pending))) {
    await putBack();
    return verdict ?? { committed: false, paused: pausedText('what is staged is not what was checked') };
  }
  const shown = pending.slice(0, 10).map(ascii).join(', ') + (pending.length > 10 ? ` (+${pending.length - 10} more)` : '');
  let done;
  try { done = await git.commit(repo, `Auto-sync: save work after an agent turn\n\nChanged: ${shown}\n\n${TRAILER}\n`); } catch (e) { await putBack(); throw e; }
  if (!done.ok) { await putBack(); return { committed: false, error: 'the commit did not go through' }; }
  return { committed: true, head: done.head, paths: pending };
}
