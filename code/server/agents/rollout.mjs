// Codex's own record of a conversation (its rollout file, read by bn-coded's codex.load: the "response_item" lines, as
// Codex 0.164.0 writes them — codex-rs/protocol's ResponseItem), as the page's history events: what you wrote, its answers
// and reasoning, its commands and its patches with their results. For a session started in the terminal, which the page
// shows without starting Codex. All of it is the sandbox's: every field is checked or capped, anything unknown is
// dropped, and every text is shown as text.
import crypto from 'node:crypto';
import { str, short, plain } from '../validate.mjs';
import { callId, agentToolName } from './map.mjs';

const TEXT = 200000, RESULT = 100000, PATH = 4096;
export const ROLLOUT_EVENTS = 5000;   // the last events kept of a long rollout
const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);

/** derivedId(seed) -> a UUID made of the seed (a SHA-256, version and variant bits set): the page's id for a thing of
 *  Codex's, so that nothing the sandbox writes can name an id of the page's own */
export function derivedId(seed) {
  const h = crypto.createHash('sha256').update(String(seed)).digest();
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

// a user's words: not what Codex adds to a conversation itself (the environment, AGENTS.md: they start with a tag or a heading)
function userText(p) {
  if (p.role !== 'user') return '';
  const t = arr(p.content).map(obj).filter((b) => b.type === 'input_text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
  return t && !t.startsWith('<') && !t.startsWith('# AGENTS.md instructions') ? t : '';
}
const answerText = (p) => (p.role === 'assistant'
  ? arr(p.content).map(obj).filter((b) => b.type === 'output_text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');
const thoughtText = (p) => [...arr(p.summary), ...arr(p.content)].map(obj).filter((b) => typeof b.text === 'string' && b.text).map((b) => b.text).join('\n\n');

// the command of a shell call: a list as one string (bash -lc "…": the script itself)
function commandOf(a) {
  const c = a.command ?? a.cmd;
  if (typeof c === 'string') return c;
  if (Array.isArray(c) && c.length && c.every((x) => typeof x === 'string')) {
    if (c.length === 3 && /^(?:\/[^/\0]+)*\/?(?:ba|z|da)?sh$/.test(c[0]) && /^-[a-z]*c$/.test(c[1])) return c[2];
    return c.join(' ');
  }
  return '';
}
const SHELLS = new Set(['shell', 'container.exec', 'shell_command', 'exec_command', 'local_shell', 'unified_exec']);
const argsOf = (s) => { try { return obj(JSON.parse(s)); } catch { return {}; } };

// patchFiles(text) -> [{kind: 'add'|'update'|'delete', path, lines}] of an apply_patch's text ("*** Update File: path" …)
export function patchFiles(text) {
  const files = [];
  let cur = null;
  for (const line of String(text ?? '').split('\n').slice(0, 20000)) {
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (m) {
      if (files.length >= 50) break;
      cur = { kind: m[1].toLowerCase(), path: short(m[2].trim(), PATH), lines: [] };
      files.push(cur);
      continue;
    }
    if (!cur || /^\*\*\* /.test(line)) continue;
    if (/^[ +-]/.test(line) && cur.lines.length < 5000) cur.lines.push(line.slice(0, 4000));
  }
  return files.filter((f) => f.path);
}
function patchCards(id, patch) {
  const files = patchFiles(patch);
  const uses = files.map((f, i) => ({ type: 'tool_use', id: callId(`${id}_${i}`), name: f.kind === 'add' ? 'Write' : 'Edit',
    input: { file_path: f.path, ...(f.kind === 'add' ? { content: '' } : {}) }, parent: null }));
  return { files, uses };
}
// the text of a call's output: a string, or a list of items with text
function outputText(o) {
  if (typeof o === 'string') return o;
  if (Array.isArray(o)) return o.map(obj).filter((x) => typeof x.text === 'string').map((x) => x.text).join('\n');
  const x = obj(o);
  return typeof x.text === 'string' ? x.text : typeof x.content === 'string' ? x.content : '';
}
// a command's output as Codex writes it: JSON {output, metadata: {exit_code}}, or "Exit code: N … Output: …"
function shellResult(raw) {
  let text = raw, code = null;
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === 'object' && !Array.isArray(j) && typeof j.output === 'string') {
      text = j.output;
      const c = obj(j.metadata).exit_code;
      if (Number.isInteger(c)) code = c;
    }
  } catch { /* plain text */ }
  const m = /^Exit code: (-?[0-9]{1,6})\n/.exec(text);
  if (code === null && m) code = Number(m[1]);
  return { text, err: code !== null && code !== 0, code };
}

/** codexEvents(entries) -> the page's events for a rollout's response_item lines (bn-coded's codex.load): user, text, thinking, and
 *  tool_use / tool_result for commands and patches; at most the last ROLLOUT_EVENTS. seed: names this conversation's
 *  user prompts' ids (the same ones each time it is read) */
export function codexEvents(entries, seed = '') {
  const out = [];
  const calls = new Map();   // call id -> {kind: 'shell'|'patch'|'other', cards}
  let n = 0;
  for (const e of arr(entries).slice(-20000)) {
    const p = obj(obj(e).payload);
    switch (p.type) {
      case 'message': {
        const u = userText(p);
        if (u) { out.push({ type: 'user', text: str(u, TEXT), uuid: derivedId(`${seed}:user:${n++}`), images: 0 }); break; }
        const a = answerText(p);
        if (a) out.push({ type: 'text', text: str(a, TEXT), model: '', parent: null });
        break;
      }
      case 'reasoning': {
        const t = thoughtText(p);
        if (t) out.push({ type: 'thinking', text: str(t, 100000), parent: null });
        break;
      }
      case 'local_shell_call': {
        const id = callId(p.call_id ?? p.id);
        const cmd = commandOf(obj(p.action));
        if (!id || !cmd) break;
        calls.set(id, { kind: 'shell' });
        out.push({ type: 'tool_use', id, name: 'Bash', input: { command: str(cmd, 20000), ...(typeof obj(p.action).working_directory === 'string' ? { description: `in ${short(p.action.working_directory, 300)}` } : {}) }, parent: null });
        break;
      }
      case 'function_call':
      case 'custom_tool_call': {
        const id = callId(p.call_id);
        if (!id || typeof p.name !== 'string') break;
        const raw = p.type === 'function_call' ? p.arguments : p.input;
        if (p.name === 'apply_patch') {
          const patch = p.type === 'custom_tool_call' ? String(raw ?? '') : typeof argsOf(raw).input === 'string' ? argsOf(raw).input : String(raw ?? '');
          const { files, uses } = patchCards(id, patch);
          if (!uses.length) break;
          calls.set(id, { kind: 'patch', files, uses });
          out.push(...uses);
          break;
        }
        const a = argsOf(raw);
        const cmd = SHELLS.has(p.name) ? commandOf(a) : '';
        if (cmd) {
          const dir = typeof a.workdir === 'string' ? a.workdir : typeof a.working_directory === 'string' ? a.working_directory : '';
          calls.set(id, { kind: 'shell' });
          out.push({ type: 'tool_use', id, name: 'Bash', input: { command: str(cmd, 20000), ...(dir ? { description: `in ${short(dir, 300)}` } : {}) }, parent: null });
        } else {
          calls.set(id, { kind: 'other' });
          out.push({ type: 'tool_use', id, name: agentToolName(p.name), input: plain(Object.keys(a).length ? a : { input: typeof raw === 'string' ? raw : '' }, 64 << 10), parent: null });
        }
        break;
      }
      case 'function_call_output':
      case 'custom_tool_call_output': {
        const id = callId(p.call_id);
        const c = id ? calls.get(id) : null;
        if (!c) break;
        const text = outputText(p.output);
        if (c.kind === 'patch') {
          const bad = /^(?:apply_patch verification failed|error)/i.test(text.trim());
          c.files.forEach((f, i) => {
            const plus = f.lines.filter((l) => l[0] === '+').length, minus = f.lines.filter((l) => l[0] === '-').length, same = f.lines.length - plus - minus;
            out.push({ type: 'tool_result', id: c.uses[i].id, text: bad ? str(text, 2000) : '', is_error: bad, parent: null,
              edit: { path: f.path, original: null, hunks: bad ? [] : [{ oldStart: 1, oldLines: same + minus, newStart: 1, newLines: same + plus, lines: f.lines.map((l) => str(l, 4000)) }],
                complete: true, created: f.kind === 'add' } });
          });
        } else if (c.kind === 'shell') {
          const r = shellResult(text);
          out.push({ type: 'tool_result', id, text: str(r.text, RESULT), is_error: r.err, parent: null });
        } else out.push({ type: 'tool_result', id, text: str(text, RESULT), is_error: false, parent: null });
        break;
      }
      default:
    }
  }
  return out.slice(-ROLLOUT_EVENTS);
}
