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
const SAMPLE = 64 << 10, WIDE = 0.9;
/** textKind(text) -> 'text' (no NUL: git's own rule for text), 'wide' (a NUL, but with the NULs out nearly all printable: UTF-16 text,
 *  mostly ASCII) or 'binary' (a NUL and not printable: an image, an archive). Printable: tab, newline, return, 0x20-0x7e, and from 0xa0
 *  except U+FFFD. Measured on the first 64 Ki characters. */
export function textKind(text) {
  if (!text.includes('\0')) return 'text';
  const s = text.replaceAll('\0', '').slice(0, SAMPLE);
  if (!s.length) return 'binary';
  let ok = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c !== 0xfffd)) ok++;
  }
  return ok / s.length >= WIDE ? 'wide' : 'binary';
}
// the printable runs of at least 16 characters anywhere in a text, joined: a text region inside binary data (a database row, a config)
// (ASCII only: with the 0xa0-0xff of a latin1 reading, 1 MiB of random bytes holds runs of 16 that the heuristic kinds then take for secrets)
const RUN = /[\t\r\n\x20-\x7e]{16,}/g;
const printableRuns = (t) => (t.match(RUN) ?? []).join('\n');
/** scanText(text) -> the findings: text without a NUL, and wide text (UTF-16), are scanned in full, as it is and with its NULs taken out
 *  (never more lenient than before). Real binary data: the fixed-shape kinds over all of it, and every kind over its printable runs of 16
 *  characters or more (as it is and with NULs out, so UTF-16 regions count): a text region later in a database is checked as text. */
export function scanText(text) {
  const kind = textKind(text);
  if (kind !== 'binary') {
    const found = scan(text);
    return found.length || kind === 'text' ? found : scan(text.replaceAll('\0', ''));
  }
  const s = text.replaceAll('\0', '');
  const fixed = scan(text, { kinds: FIXED });
  if (fixed.length) return fixed;
  const fixed2 = scan(s, { kinds: FIXED });
  if (fixed2.length) return fixed2;
  const runs = scan(printableRuns(text));
  return runs.length ? runs : scan(printableRuns(s));
}
const scanAdded = (f) => scanText(addedText(f));
const unchecked = (what) => ({ committed: false, paused: pausedText(`${what} could not be checked for secrets`) });
/** vetted(answer, want) -> null when what git.file answered holds nothing secret-shaped and was seen WHOLE, else {unchecked: path} (a cut
 *  diff (truncated), a cut or odd file (cut, bad), or a wanted path with no entry) or {secret: path, kind}. Fails closed: only a file git
 *  itself calls binary (or a symlink, or a deletion) is passed over. want: the paths that must be in the answer. The snapshot of
 *  uncommitted work (snapshot.mjs, JON-1014) uses this very check, file by file, on answers asked for with text (git.file {text: true}).
 *  A file the answer calls binary is passed over HERE: the auto-commit asks for it again as text (checkedFile below), so a token in a
 *  file git calls binary (a UTF-16 config) is never committed unscanned. */
export function vetted(answer, want = []) {
  const files = Array.isArray(answer?.files) ? answer.files : [];
  if (answer?.truncated === true) return { unchecked: want.length === 1 ? ascii(want[0]) : 'a large change' };
  const seen = new Set();
  for (const f of files) {
    seen.add(f.path);
    if (f.cut || f.bad) return { unchecked: ascii(f.path) };
    if (f.binary || f.symlink || f.status === 'deleted') continue;
    const found = scanAdded(f);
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
// link, not a deletion) is asked for again on its own as text (git.file {scope, path, text: true}: git hands over its bytes as lines) and
// that answer is vetted too: a secret is a pause naming the file; one still binary, or text (or wide text) not read whole, could not be checked;
// real binary data not read whole is scanned as far as it was read, and committed only when media (git.file's, from the file's own first bytes) says it is an image, font, audio or video.
const MEDIA = ['image', 'font', 'audio', 'video'];
const isBinary = (f) => f.binary && !f.symlink && f.status !== 'deleted';
async function checkedFile(git, repo, req, want = [], first = null) {
  const answer = first ?? await git.file(repo, req);
  const r = secretIn(answer, want);
  if (r) return r;
  for (const f of Array.isArray(answer?.files) ? answer.files : []) {
    if (!isBinary(f)) continue;
    const text = await git.file(repo, { scope: req.scope, path: f.path, text: true });
    const files = Array.isArray(text?.files) ? text.files : [];
    if (files.some(isBinary)) return unchecked(ascii(f.path));
    const v = vetted(text, [f.path]);
    if (!v) continue;
    if (v.secret !== undefined) return hit(v.secret, v.kind);
    // not read whole: what WAS read is scanned; real binary data is then committed (its rest unscanned, as every binary was before),
    // wide text, text, or nothing read at all could not be checked
    const got = files.find((x) => x.path === f.path);
    if (!got || got.bad) return unchecked(ascii(f.path));
    const found = scanAdded(got);
    if (found.length) return hit(ascii(f.path), found[0].kind);
    // (its unread part is never scanned: only a file whose own first bytes say it is media is committed so — an image, a font, audio, video;
    // not a database, an archive or a dump. bn-coded reads those bytes from the real content, as a patch's decoded text cannot say them)
    if (textKind(addedText(got)) !== 'binary' || !MEDIA.includes(text.media)) return unchecked(ascii(f.path));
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
