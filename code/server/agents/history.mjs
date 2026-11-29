// The record that GitHub Copilot CLI and Gemini CLI keep of a conversation (bn-coded's cli.load: compact entries of each tool's
// own kind) as the page's history events, for a session started in the terminal, which the page shows without starting the
// tool (Grok's is acp.mjs acpHistory: its record is ACP's own). All of it is the sandbox's: every field is checked or capped,
// anything unknown is dropped, and every text is shown as text. A tool call gets the page's own card where its arguments are
// plainly one of them (a command, a read, an edit, a new file), else the tool's own name (never one of the page's own).
import { str, short, plain } from '../validate.mjs';
import { callId, agentToolName, acpCall } from './map.mjs';
import { derivedId, ROLLOUT_EVENTS } from './rollout.mjs';

const TEXT = 200000, RESULT = 100000, PATH = 4096;
const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const strs = (o, keys) => { for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k]; return ''; };

// card(name, args, kinds) -> {name, input} of a tool call by its arguments: an edit (path with old and new text), a new file (path
// with its text), a command, a read, a search; else the tool's own name
function card(tool, argsIn, kind = '') {
  const a = obj(argsIn), p = strs(a, ['file_path', 'path', 'filePath', 'absolute_path']);
  const old = strs(a, ['old_string', 'old_str']), neu = typeof a.new_string === 'string' ? a.new_string : typeof a.new_str === 'string' ? a.new_str : null;
  if (p && old && neu !== null) return { name: 'Edit', input: { file_path: short(p, PATH), old_string: str(old, TEXT), new_string: str(neu, TEXT) } };
  const body = typeof a.file_text === 'string' ? a.file_text : typeof a.content === 'string' && /write|create/i.test(`${tool} ${kind}`) ? a.content : null;
  if (p && body !== null) return { name: 'Write', input: { file_path: short(p, PATH), content: str(body, TEXT) } };
  const cmd = strs(a, ['command', 'cmd']);
  if (cmd && /bash|shell|powershell|exec|command/i.test(`${tool} ${kind}`)) return { name: 'Bash', input: { command: str(cmd, 20000), ...(strs(a, ['description']) ? { description: short(a.description, 200) } : {}) } };
  const k = kind || (/^(view|read|read_file|cat)$/i.test(tool) ? 'read' : /^(grep|glob|search|search_file_content|grep_search|find)$/i.test(tool) ? 'search' : /^(web_fetch|fetch|web_search|google_web_search)$/i.test(tool) ? 'fetch' : '');
  if (k) {
    const c = acpCall({ title: tool, kind: k, rawInput: a });
    if (!c.name.startsWith('Tool: ')) return c;
  }
  return { name: agentToolName(tool), input: plain(Object.keys(a).length ? a : { tool }, 64 << 10) };
}

/** copilotEvents(entries, seed) -> the page's events for Copilot CLI's events (user.message, assistant.message, reasoning, and a
 *  tool's execution_start / execution_complete): at most the last ROLLOUT_EVENTS */
export function copilotEvents(entries, seed = '') {
  const out = [];
  const shown = new Set();
  let n = 0;
  for (const e of arr(entries).slice(-20000)) {
    const type = obj(e).type, d = obj(obj(e).data);
    switch (type) {
      case 'user.message':
        if (typeof d.content === 'string' && d.content.trim()) out.push({ type: 'user', text: str(d.content.trim(), TEXT), uuid: derivedId(`${seed}:user:${n++}`), images: 0 });
        break;
      case 'assistant.reasoning':
        if (typeof d.content === 'string' && d.content) out.push({ type: 'thinking', text: str(d.content, 100000), parent: null });
        break;
      case 'assistant.message':
        if (typeof d.reasoningText === 'string' && d.reasoningText) out.push({ type: 'thinking', text: str(d.reasoningText, 100000), parent: null });
        if (typeof d.content === 'string' && d.content) out.push({ type: 'text', text: str(d.content, TEXT), model: '', parent: null });
        break;
      case 'tool.execution_start': {
        const id = callId(d.toolCallId);
        if (!id || typeof d.toolName !== 'string' || shown.has(id)) break;
        shown.add(id);
        const c = card(d.toolName, d.arguments);
        out.push({ type: 'tool_use', id, name: c.name, input: c.input, parent: null });
        break;
      }
      case 'tool.execution_complete': {
        const id = callId(d.toolCallId);
        if (!id || !shown.has(id)) break;
        out.push({ type: 'tool_result', id, text: str(typeof obj(d.result).content === 'string' ? d.result.content : '', RESULT), is_error: d.success !== true, parent: null });
        break;
      }
      default:
    }
  }
  return out.slice(-ROLLOUT_EVENTS);
}

// Gemini CLI's own tool names and the page's cards for them
const GEMINI_CARDS = { read_file: 'read', run_shell_command: 'execute', replace: 'edit', write_file: 'write', glob: 'search', grep_search: 'search', search_file_content: 'search',
  web_fetch: 'fetch', google_web_search: 'fetch' };
/** geminiEvents(entries, seed) -> the page's events for Gemini CLI's messages (user, and gemini with its thoughts, answer and tool
 *  calls with their results; what Gemini adds to a conversation itself — its session context — and a slash command left out) */
export function geminiEvents(entries, seed = '') {
  const out = [];
  let n = 0;
  for (const e of arr(entries).slice(-20000)) {
    const m = obj(e);
    if (m.type === 'user') {
      const t = typeof m.content === 'string' ? m.content.trim() : '';
      if (t && !t.startsWith('/') && !t.startsWith('?') && !t.startsWith('<session_context>') && !t.startsWith('<hook_context>')) out.push({ type: 'user', text: str(t, TEXT), uuid: derivedId(`${seed}:user:${n++}`), images: 0 });
    } else if (m.type === 'gemini') {
      const thought = arr(m.thoughts).map(obj).map((t) => [t.subject, t.description].filter((x) => typeof x === 'string' && x).join(': ')).filter(Boolean).join('\n\n');
      if (thought) out.push({ type: 'thinking', text: str(thought, 100000), parent: null });
      if (typeof m.content === 'string' && m.content) out.push({ type: 'text', text: str(m.content, TEXT), model: short(m.model, 128), parent: null });
      for (const t of arr(m.toolCalls).slice(0, 100).map(obj)) {
        const id = callId(t.id);
        if (!id || typeof t.name !== 'string') continue;
        const kind = GEMINI_CARDS[t.name] ?? '';
        const c = card(t.name, t.args, kind);
        out.push({ type: 'tool_use', id, name: c.name, input: c.input, parent: null });
        const bad = ['error', 'cancelled'].includes(t.status);
        if (typeof t.result === 'string' && (t.result || t.status === 'success' || bad)) out.push({ type: 'tool_result', id, text: str(t.result, RESULT), is_error: bad, parent: null });
      }
    }
  }
  return out.slice(-ROLLOUT_EVENTS);
}
