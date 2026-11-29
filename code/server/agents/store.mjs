// The Code page's record of its sessions with your subscriptions' agents (Codex, Copilot, Cursor, Grok): which tool,
// its own session (or thread) id, the folder, a title — and what the page showed of each (its finished blocks: your
// prompts, the answers, the tool cards; never the streaming pieces), so its history opens without starting the tool.
// The tool keeps its own record of the conversation in the sandbox (its resume uses that); this one is the page's.
// Kept in this container's own volume (code-state: /var/lib/bn-code/agents/, a folder of mode 700, files of mode 600),
// at most MAX_SESSIONS sessions (the oldest go) and MAX_BYTES of events each (the oldest go).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STATE_DIR } from '../githosts.mjs';
import { isUuid, short } from '../validate.mjs';
import { harnessOk } from './tools.mjs';

export const MAX_SESSIONS = 300, MAX_BYTES = 2 << 20, MAX_FORGOTTEN = 2000;
const KEPT = new Set(['user', 'text', 'thinking', 'tool_use', 'tool_result', 'result', 'local', 'error', 'watch']);
const REF = /^[\x21-\x7e]{1,200}$/;

export class AgentStore {
  constructor({ dir = path.join(STATE_DIR, 'agents'), now = () => Date.now() } = {}) {
    this.dir = dir; this.now = now;
    this.index = null;   // id -> row, read on first use
    this.forgotten = null;
  }

  load() {
    if (this.index) return this.index;
    this.index = new Map();
    let rows = [];
    try { rows = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')); } catch { rows = []; }
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r && isUuid(r.id) && harnessOk(r.harness) && r.harness !== 'bedrock' && (r.ref === null || REF.test(r.ref)) && typeof r.cwd === 'string') {
        this.index.set(r.id, { id: r.id, harness: r.harness, ...(typeof r.account === 'string' && /^[a-z0-9][a-z0-9-]{0,19}$/.test(r.account) ? { account: r.account } : {}), ref: r.ref, cwd: r.cwd, title: short(r.title, 200), model: short(r.model, 200) || null,
          created: Number(r.created) || 0, modified: Number(r.modified) || 0, size: Number(r.size) || 0 });
      }
    }
    return this.index;
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, `.index-${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFileSync(tmp, JSON.stringify([...this.load().values()]), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, path.join(this.dir, 'index.json'));
  }

  // Codex threads the page's menu deleted (forgotten.json beside the index, mode 600, written whole: tmp then rename): Codex
  // keeps the rollout, so the terminal listing leaves these out. Newest MAX_FORGOTTEN kept; read once.
  loadForgotten() {
    if (this.forgotten) return this.forgotten;
    this.forgotten = [];
    let rows = [];
    try { rows = JSON.parse(fs.readFileSync(path.join(this.dir, 'forgotten.json'), 'utf8')); } catch { rows = []; }
    for (const k of Array.isArray(rows) ? rows : []) if (typeof k === 'string' && REF.test(k) && !this.forgotten.includes(k)) this.forgotten.push(k);
    this.forgotten = this.forgotten.slice(-MAX_FORGOTTEN);
    return this.forgotten;
  }
  // (Codex's key stays `account:ref` as installs since v0.81.0 persisted it; the other tools' are `tool:account:ref`, so one tool's delete
  // never hides another's session of the same id)
  forgottenKey(account, ref, tool = 'codex') { return tool === 'codex' ? `${account ?? ''}:${ref}` : `${tool}:${account ?? ''}:${ref}`; }
  isForgotten(account, ref, tool = 'codex') { return this.loadForgotten().includes(this.forgottenKey(account, ref, tool)); }
  forgetThread(account, ref, tool = 'codex') {
    if (typeof ref !== 'string' || !REF.test(ref) || typeof tool !== 'string') return;
    const k = this.forgottenKey(account, ref, tool), list = this.loadForgotten();
    if (list.includes(k)) return;
    list.push(k);
    if (list.length > MAX_FORGOTTEN) list.splice(0, list.length - MAX_FORGOTTEN);
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = path.join(this.dir, `.forgotten-${crypto.randomBytes(6).toString('hex')}`);
      fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, path.join(this.dir, 'forgotten.json'));
    } catch { /* best effort: forgotten until the next restart */ }
  }

  list() { return [...this.load().values()].sort((a, b) => b.modified - a.modified); }
  get(id) { return isUuid(id) ? this.load().get(id) ?? null : null; }

  /** a session's row, made or changed (fields: harness, ref, cwd, title, model) */
  put(id, fields) {
    if (!isUuid(id)) return null;
    const idx = this.load();
    const now = this.now();
    const row = { ...(idx.get(id) ?? { id, created: now, size: 0, title: '', model: null, ref: null }), ...fields, modified: now };
    idx.set(id, row);
    // the oldest go (and their events)
    if (idx.size > MAX_SESSIONS) for (const r of [...idx.values()].sort((a, b) => a.modified - b.modified).slice(0, idx.size - MAX_SESSIONS)) this.remove(r.id, { save: false });
    try { this.save(); } catch { /* best effort: the next change writes it again */ }
    return row;
  }

  file(id) { return path.join(this.dir, `${id}.jsonl`); }

  /** one finished event of the page's, kept for the session's history */
  append(id, ev) {
    if (!isUuid(id) || !ev || !KEPT.has(ev.type)) return;
    const row = this.load().get(id);
    if (!row) return;
    const line = `${JSON.stringify(ev)}\n`;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      // (a copy of this volume (./stack backup) made while a line was being written ends in a torn line: a new line starts
      // after it, so a later event is never glued onto it — see lib/code.sh)
      const lead = this.tornTail(id) ? '\n' : '';
      fs.appendFileSync(this.file(id), lead + line, { mode: 0o600 });
      row.size += lead.length + line.length;
      if (row.size > MAX_BYTES) this.trim(id, row);
    } catch { /* best effort */ }
  }

  /** whether the file is non-empty and does not end in a newline (one fstat and a one-byte read) */
  tornTail(id) {
    let fd;
    try {
      fd = fs.openSync(this.file(id), 'r');
      const { size } = fs.fstatSync(fd);
      if (size === 0) return false;
      const b = Buffer.alloc(1);
      return fs.readSync(fd, b, 0, 1, size - 1) === 1 && b[0] !== 0x0a;
    } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* gone */ } }
  }

  // the oldest events go until the file is at most three quarters of MAX_BYTES
  trim(id, row) {
    const lines = fs.readFileSync(this.file(id), 'utf8').split('\n').filter(Boolean);
    let size = lines.reduce((n, l) => n + l.length + 1, 0);
    while (lines.length && size > (MAX_BYTES * 3) / 4) size -= lines.shift().length + 1;
    const tmp = path.join(this.dir, `.trim-${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFileSync(tmp, lines.map((l) => `${l}\n`).join(''), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, this.file(id));
    row.size = size;
    row.truncated = true;
  }

  /** -> {events, truncated} (the page's history of it) */
  events(id) {
    const row = this.get(id);
    if (!row) return null;
    let text = '';
    try { text = fs.readFileSync(this.file(id), 'utf8'); } catch { text = ''; }
    const events = [];
    for (const l of text.split('\n')) {
      if (!l) continue;
      try { const e = JSON.parse(l); if (e && typeof e === 'object' && KEPT.has(e.type)) events.push(e); } catch { /* a cut line */ }
    }
    return { events, truncated: row.truncated === true };
  }

  remove(id, { save = true } = {}) {
    if (!isUuid(id)) return;
    this.load().delete(id);
    try { fs.unlinkSync(this.file(id)); } catch { /* none */ }
    if (save) { try { this.save(); } catch { /* best effort */ } }
  }
}
