#!/usr/bin/env node
// bn-coded: the Code page's spawn server inside the sandbox (compose.terminal.yaml; the page: ./stack code enable,
// compose.code.yaml). bn-terminal always starts it (and restarts it when it exits); without the code container it
// has no client and does nothing. It listens on a UNIX socket in the code-socket volume, which only the code
// container shares — as a client: this side connects nowhere of its own accord (git does, for the remote operations
// you start; net.tunnel, for the code container's own requests to a Git host). Per connection it does exactly one
// allowlisted thing:
//   claude          Claude Code in stream-json mode (the Agent SDK's arguments, checked against an allowlist), with
//                   this container's environment (LiteLLM through the gateway, the terminal key) and the shared MCP
//                   server (~/.config/devos-ade/mcp.json, written by bn-terminal)
//                   — or, plan: true, Claude on your plan: claude-sub's folder and none of the stack's variables (planEnv)
//   cli             a plugin / marketplace / MCP listing or change (`claude plugin …`, `claude mcp …`: fixed shapes)
//   agent           a tool of your subscriptions (Codex, Copilot, Cursor, Grok) on its interface for other apps
//                   (AGENTS: fixed arguments, through its launcher), in a folder of the workspace (code) or in an empty
//                   folder of Chat's (chat), without the stack's variables (agentEnv)
//   subscriptions.status  which of those tools are here and signed in (words only)
// Chat's conversations (claude with chat, agent with mode chat) run in Chat's own sandbox only: the same program as
// subs-chat's spawn server (BN_CODED_ROLE=chat, its socket in the chat-socket volume; compose.code.yaml), a container
// of this image with the same home — the tools' sign-ins — and no workspace or project folder. There it does nothing
// else (subscriptions.status aside); here it never runs one of them (roleOf).
// Roots: a project of the Code page is a folder the sandbox sees — /workspace itself, or a folder of it. Every op that
// takes a path takes a `root` too ("/workspace" or "/workspace/<folder>", checked here: a real folder of the workspace,
// never through a link; none: /workspace): a relative path is relative to it, and what comes back is relative to it.
// Paths stay confined to the workspace (a link from one project into another resolves; one out of it does not).
//   fs.list / fs.read / fs.write / fs.mkdir / fs.rename / fs.delete
//                   files under /workspace (the code container mounts no folder of yours). Paths are resolved here,
//                   in the sandbox's own view, so a symlink can only lead somewhere this container sees anyway. A
//                   delete moves into the root's trash (<root>/.devos-ade-trash)
//   fs.find         paths under the root whose name matches (a bounded walk: the @-picker over the whole folder)
//   fs.zip          the root's files as a zip, streamed (Export to Files): what git keeps (or a bounded walk without
//                   dependency folders), size-capped; dry: only how many files and bytes
//   fs.grep         a text (or a ripgrep regex) searched in the files of the root: ripgrep with fixed arguments, or
//                   a bounded walk (literal text only); caps on hits, file size and time
//   project.link    the terminal's `project` command to the code container (a folder registered as a project, or kept on the
//                   built-in git server): a socket here that relays checked requests; the code container decides
//   project.create / project.check / project.trash / project.settings
//                   a new project's folder (and `git init`, no template: no hook); whether the project folders the code
//                   container names are there (a real folder, a git repository; where they lead); a project's folder
//                   itself into the workspace trash (Remove from Code, named again:
//                   never through a link); a folder's own Claude Code configuration (everything under .claude/, and
//                   .mcp.json), as Claude Code would read it (the page shows it before it applies)
//   git.diff        what changed in /workspace since its last commit (the Review pane): read-only git with fixed
//                   arguments and an environment of its own, so that no program a repository's configuration names runs
//   git.status / git.log / git.file / git.stage / git.unstage / git.commit / git.discard
//                   the Git panel: the branch and its changes, the last 20 commits, a file's diff; staging, a commit
//                   (message on stdin), discarding a file's changes (its current version to the workspace trash) — the
//                   same hardening, and no hook, signing program or editor ever runs; in /workspace or a repository
//                   folder of it (repo)
//   git.snapshot / git.snapshot.restore
//                   uncommitted work kept apart from the branches (JON-1014): a commit made of the changed files the code
//                   container vetted, built in a temporary index — HEAD, the index, the stash and every branch stay as they are —
//                   and, on a request, put back (a clean tree) or opened as a new branch; the push of it is git.net's `snapshot`
//   git.heads       the branch checked out and its commit, for up to 100 repositories, read from the files under each .git
//                   (no git process, no link followed): the look that tells the automatic pushes a commit was made
//   git.repos / git.remote.state / git.branch / git.remote.set / git.remote.remove / git.init / git.net / git.clone / git.test / git.broker
//                   its remotes: the repositories in a project, the remotes and branches (no network), a branch
//                   switched or made, a remote's URL, a folder made a repository (git init, no template); fetch, pull (a
//                   fast-forward), push, publish, clone and a test of
//                   a Git host's credential — which the code container gives for that one operation (ASK frames), never
//                   kept here; and Claude's own git's credential, only while the code container allows it (git.broker)
//   net.tunnel      a TCP connection to a Git host's https port through this sandbox's way out (the egress proxy while
//                   HTTPS_PROXY names it, else directly), for the code container's sign-in and its renewal: it runs TLS
//                   over it itself (the certificate checked there), so only bytes this side cannot read pass here
//   memory.read / memory.write
//                   your user memory for Claude Code in the sandbox (~/.claude/CLAUDE.md): that one fixed file
//   sessions.list / sessions.search / sessions.load / sessions.title / sessions.delete / sessions.running
//                   this sandbox's Claude Code transcripts of the workspace and its folders (~/.claude/projects/
//                   -workspace*/*.jsonl, each placed by the working folder it records — the folder names are lossy),
//                   and whether a process other than this one's children runs a session now (the terminal, after Open
//                   in the terminal: the page then does not resume it a second time)
//   codex.sessions / codex.load / codex.running
//                   Codex's own rollouts (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl, or .jsonl.zst once Codex compressed it
//                   after a week: at most 16 MiB, expanded bounded and streamed), the first account's ~/.codex and
//                   each ~/.subscriptions/codex/NAME that is a folder): listed for the Code page's history, and one read by
//                   its thread id and account — never a path from a request, never through a link, and nothing else in
//                   CODEX_HOME (its login is never opened). codex.running: whether a process of the sandbox's user has that
//                   thread's rollout open (Codex still running it in the terminal)
//   cli.sessions / cli.load / cli.running  (tool: copilot, grok or gemini)
//                   the same for Copilot CLI's, Grok Build's and Gemini CLI's own sessions (~/.copilot/session-state, ~/.grok/sessions,
//                   ~/.gemini/tmp, or the tool's own folder variable, and each ~/.subscriptions/TOOL/NAME): listed, one read by its id and
//                   account, and whether a process of the sandbox's user has one open (the tool running it in the terminal); bounded,
//                   no link followed, nothing else of the tool's folder read (its login is never opened)
//   sessions.import / sessions.export
//                   a transcript the code container copies into the store (one of yours from the computer, checked on
//                   the Code page; or a fork for Continue in this project): into the store folder of a working folder
//                   the sandbox has, a checked id, at most 32 MiB, never over another nor an id another folder has; and
//                   one read whole (at most 32 MiB) for such a fork
//   setup.read / setup.write / setup.git / setup.which / setup.trash
//                   Bring your setup: items of your Claude Code setup on the computer, checked on the Code page, copied
//                   into this sandbox's own ~/.claude — a fixed set of destinations (CLAUDE.md, settings.json,
//                   keybindings.json, agents/, commands/, output-styles/, skills/<name>/), never through a link, only while
//                   each is as the page showed it, what it replaces moved to ~/.claude/.devos-ade-trash/; the sandbox's
//                   Git name and email; which programs the sandbox has (looked up, never run)
//   ports.list / ports.stop
//                   the servers listening on the sandbox's loopback or all addresses (/proc/net/tcp, tcp6) with their
//                   process, for the page's previews (bn-preview); stop: SIGTERM/SIGKILL to such a server's process only
//   launch.list / launch.start
//                   the workspace's .claude/launch.json (the Claude Code desktop app's dev-server list): its entries,
//                   and one of them started by name in a new window of the terminal's tmux session — the command is the
//                   file's, never the page's, and only while it is still what the page showed (its digest), in an
//                   environment made here (never tmux's global one: windowCommand, taskEnv below)
//   ws.sensitive / ws.restore
//                   the watchlist: the files of /workspace that run on your computer later (git hooks and config,
//                   husky hooks, .envrc, VS Code tasks and settings, Claude Code's workspace settings, .mcp.json,
//                   package.json, dev container files) with their SHA-256 and a copy up to 1 MiB (truncated, and why:
//                   gitLayout's WATCH_WHY, when it could not list them all); and one of them put
//                   back as a turn's start saw it, only while it is still as its end saw it (the code container decides
//                   what changed: code/server/watch.mjs)
//   perm.read / perm.remove
//                   the permission rules Claude Code applies here: the sandbox's user settings (~/.claude/settings.json,
//                   where "Always" writes), and /workspace/.claude/settings.json and settings.local.json (read only); one
//                   rule taken out of the user settings — that one fixed file, only while it is as the page saw it, every
//                   other key kept, written to a temporary file and renamed
//   terminal.resume a session continued in the terminal: a new window of the terminal's tmux session, in the
//                   session's folder, with `devos-claude --resume <id>` typed into its shell (a checked UUID of a
//                   transcript that is there; nothing else is ever typed)
//   terminal.window a new window of the terminal's tmux session in a project's folder (a shell; nothing typed)
//   terminal.capture
//                   the last lines (≤ 2,000, ≤ 64 KiB) of the terminal panel's current tmux pane as plain text — the
//                   Code page's @terminal: `capture-pane -p -J` with fixed arguments and a checked pane id, escapes and
//                   controls taken out here; read only (nothing typed, no window, no session made)
//   run.list / run.start / run.results / run.show
//                   Run & test: the workspace's tasks read from its files (package.json's scripts, the Makefile's
//                   targets, pyproject.toml's entry points — nothing runs to list them), one started by name through a
//                   fixed wrapper (npm run -- <name>, make -- <target>, python3 with a fixed loader: the image's own
//                   programs) in a new window of the terminal's tmux session, in an environment made here, only while
//                   it is still what the page showed (its digest); each run's
//                   exit status and last 64 KiB of output (this file's runner, --run-task, keeps them); a run's window
//                   made the terminal's current one
// Frames, both ways: 1 byte type, 4 bytes big-endian length, payload (JSON for control frames, raw bytes for data).
// Nothing here is a secret boundary for the sandbox (anything in it can run claude itself); the allowlist keeps the
// socket from being a general "run anything" primitive, and keeps paths inside /workspace. The code container treats
// every byte that comes back as untrusted (code/server/spawn-client.mjs).
// Node built-ins only: the image has no node_modules for this.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import dns from 'node:dns';

export const SOCK_DIR = process.env.BN_CODE_SOCK_DIR || '/run/bn-code';
export const SOCK = path.join(SOCK_DIR, 'coded.sock');
export const WORKSPACE = process.env.BN_CODE_WORKSPACE || '/workspace';
const CLAUDE = process.env.BN_CLAUDE_BIN || '/usr/local/bin/claude';
// The PIDs of the claude processes started here (with their start time), so that the next bn-coded can end the ones
// a killed bn-coded left behind (§ orphans below). In /tmp: a container restart ends them all anyway.
const CHILDREN = process.env.BN_CODE_CHILDREN || '/tmp/bn-coded/children';
const MCP_CONFIG = path.join(os.homedir(), '.config/devos-ade/mcp.json');
const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
// Claude on your plan (Settings › Your AI subscriptions › the switch; the code container asks for it only while the
// switch is on): Claude Code with claude-sub's folder — its own login, its own transcripts — and none of the stack's
// variables (planEnv). Nothing here opens that folder beyond its projects/ (the Code page's list of those sessions).
const PLAN_DIR = process.env.BN_PLAN_CONFIG_DIR || path.join(os.homedir(), '.claude-subscription');
// Chat's conversations with your subscriptions' agents (agent op, mode chat): an empty folder each, made here
const CHAT_DIR = process.env.BN_CHAT_DIR || path.join(os.homedir(), '.bn-chat');
// The tools of your subscriptions as the Code page and Chat run them: each one's own interface for other apps, through
// its launcher in /usr/local/bin (its own config folder, updates off: terminal/bin/<name>). Fixed argument lists, none
// of which approves anything by itself (--yolo, --always-approve, --allow-all-tools, --force are never passed).
// chat: for Chat's conversations (Chat's own sandbox, subs-chat: no workspace, no project folder), with every switch
// the tool has that turns its tools off — Codex: no shell, no MCP server, no web search, no apps, plugins, skills,
// browser or images, no AGENTS.md; Copilot: an empty list of available tools, no MCP server of its own, no
// instructions files, no temp folder, shell, writes and URLs denied; Grok: an empty list of tools, no web search, no
// subagents; Gemini CLI: its asking mode, and a system settings file that gives it no tool at all (tools.core: [], no
// hook, no MCP server, no discovery command: terminal/tools/gemini-chat-settings.json). Cursor is not in Chat: it has no switch that turns its tools off (its Ask mode is a mode, which an agent
// can leave), so chat: null. What a tool still reaches for, the code container stops at once (code/server/agents: the
// process killed, nothing it says after reaching the answer, the session dropped).
const CODEX_CHAT_OFF = ['shell_tool', 'unified_exec', 'shell_snapshot', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'computer_use',
  'in_app_browser', 'image_generation', 'view_image', 'skill_search', 'skill_mcp_dependency_install', 'tool_suggest', 'goals', 'code_mode_host', 'sleep_tool'];
export const AGENTS = Object.freeze({
  codex: { bin: 'codex', code: ['app-server'],
    chat: ['app-server', ...CODEX_CHAT_OFF.flatMap((f) => ['--disable', f]), '-c', 'web_search="disabled"', '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0'] },
  copilot: { bin: 'copilot', code: ['--acp', '--stdio'],
    chat: ['--acp', '--stdio', '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--disallow-temp-dir', '--available-tools=',
      '--deny-tool=shell', '--deny-tool=write', '--deny-tool=url'] },
  cursor: { bin: 'cursor-agent', code: ['acp'], chat: null },
  // Gemini CLI: ACP, starting in its asking mode, in Chat too (never --yolo). Its two variables are set in agentEnv.
  gemini: { bin: 'gemini', code: ['--acp', '--approval-mode', 'default'], chat: ['--acp', '--approval-mode', 'default'] },
  grok: { bin: 'grok', code: ['agent', '--no-leader', 'stdio'], chat: ['--tools=', '--disable-web-search', '--no-subagents', 'agent', '--no-leader', 'stdio'] },
});
// This spawn server's role: the terminal's (everything here: the Code page's sessions in the workspace) or Chat's
// (BN_CODED_ROLE=chat: the subs-chat container — the same image and home, the tools' sign-ins; no workspace, no
// project folder mounted): Chat's conversations and which tools are signed in, nothing else. Each refuses the other's.
export const roleOf = (env = process.env) => (env.BN_CODED_ROLE === 'chat' ? 'chat' : 'terminal');
const AGENT_BIN_DIR = process.env.BN_AGENT_BIN_DIR || '/usr/local/bin';
const CHAT_ID = /^[0-9a-f]{32}$/;

export const MAX_FRAME = 4 << 20;          // one frame from the code container
const MAX_READ = 25 << 20;                 // fs.read: at most this much (the code side asks for less: 2 MiB for text)
const MAX_WRITE = 25 << 20;                // fs.write: a file (upload or editor save) of at most this much
// processes at once: Claude Code sessions, plugin/MCP listings or changes, and your subscriptions' agents (the Code
// page's sessions and Chat's conversations with them) — a slow listing never keeps a session from starting, nor the
// other way
const MAX_PROCS = { claude: 6, cli: 4, agent: 8 };
const MAX_CONNECTIONS = 32;
const MAX_LIST = 5000;                     // directory entries
const MAX_SESSIONS = 300;                  // sessions.list rows (the most recent, of every folder)
const SESSION_DIRS = 200, SESSION_FILES = 20000;   // sessions.list: store folders looked at, transcripts stat'ed
const MAX_TRANSCRIPT = 3 << 20;            // sessions.load: a transcript's last 3 MiB
const CODEX_DIRS = 400, CODEX_FILES = 5000, CODEX_ACCOUNTS = 8;   // codex.sessions: date folders looked at and rollouts stat'ed (each account), accounts
// ASK (out) / ANSWER (in): a remote git operation asks the code container for its credential while it runs (a token
// for git's credential helper, an SSH agent's signature) — the one case where this side asks and the other answers
export const T = { OPEN: 1, STDIN: 2, STDIN_END: 3, SIGNAL: 4, ANSWER: 5, STDOUT: 0x12, STDERR: 0x13, EXIT: 0x14, RESULT: 0x15, ERROR: 0x16, ASK: 0x17 };

export function frame(type, payload) {
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload ?? {}));
  const h = Buffer.alloc(5);
  h[0] = type; h.writeUInt32BE(b.length, 1);
  return Buffer.concat([h, b]);
}

// FrameParser: push(chunk) -> complete frames, in order. Chunks are kept as a list until a frame is complete (one copy
// per frame, not one per chunk). A header announcing more than max bytes throws: the caller ends the connection.
export class FrameParser {
  constructor(max = MAX_FRAME) { this.max = max; this.chunks = []; this.size = 0; }
  push(chunk) {
    this.chunks.push(chunk); this.size += chunk.length;
    const out = [];
    for (;;) {
      if (this.size < 5) break;
      if (this.chunks[0].length < 5) { const all = Buffer.concat(this.chunks); this.chunks = [all]; }
      const head = this.chunks[0];
      const type = head[0], len = head.readUInt32BE(1);
      if (len > this.max) throw new Error('frame too large');
      if (this.size < 5 + len) break;
      const all = this.chunks.length === 1 ? head : Buffer.concat(this.chunks);
      out.push([type, all.subarray(5, 5 + len)]);
      const rest = all.subarray(5 + len);
      this.chunks = rest.length ? [rest] : []; this.size = rest.length;
    }
    return out;
  }
}

// --- Claude Code's arguments: the SDK's fixed prefix, then only --name=value / flags from this list ---
export const FIXED = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'];
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;
const RULES = /^[\x20-\x7e]{1,4000}$/;   // tool rules (Bash(npm test:*) …): printable ASCII, one line
const oneOf = (...v) => (x) => v.includes(x);
// --allow-dangerously-skip-permissions: the code container passes it while CODE_ALLOW_BYPASS is on, so the page can switch a
// session to Bypass permissions (Claude Code refuses that switch otherwise); it changes no other mode. A process still
// starts in one of --permission-mode's modes below.
// --no-session-persistence and --tools= (empty: no built-in tool at all) only take away: the Git panel's "Write message"
// helper runs with them (code/server/gitdraft.mjs) — no transcript, no tool. --strict-mcp-config only takes away too:
// a session in a folder whose .mcp.json you have not trusted gets only the stack's own MCP server (--mcp-config).
const FLAGS = new Set(['--include-partial-messages', '--fork-session', '--include-hook-events', '--allow-dangerously-skip-permissions', '--no-session-persistence',
  '--strict-mcp-config']);
// Refused on purpose (tests: code/test/bn-coded.test.mjs): --settings, --mcp-config, --plugin-dir, --debug-file,
// --betas (Bedrock refuses beta headers), --task-budget (adds one), --managed-settings, --add-dir,
// --dangerously-skip-permissions and the starting modes bypassPermissions / auto (a session is switched to Bypass
// permissions over the control channel, after the page's confirmation; auto likewise, while CODE_AUTO_MODE allows it).
const VALUED = {
  '--model': (v) => MODEL.test(v),
  '--fallback-model': (v) => MODEL.test(v),
  '--permission-prompt-tool': oneOf('stdio'),
  '--permission-mode': oneOf('default', 'acceptEdits', 'plan', 'dontAsk'),
  '--setting-sources': (v) => v === '' || v.split(',').every(oneOf('user', 'project', 'local')),
  '--session-id': (v) => UUID.test(v),
  '--resume': (v) => UUID.test(v),
  '--resume-session-at': (v) => UUID.test(v),
  '--thinking': oneOf('adaptive', 'disabled'),
  '--effort': oneOf('low', 'medium', 'high', 'xhigh', 'max'),
  '--max-turns': (v) => /^[1-9][0-9]{0,3}$/.test(v),
  '--max-budget-usd': (v) => /^[0-9]{1,3}(\.[0-9]{1,6})?$/.test(v),
  '--allowedTools': (v) => RULES.test(v),
  '--disallowedTools': (v) => RULES.test(v),
  '--tools': (v) => v === '',
  // the folder a session runs in (it only narrows what Claude Code reads: open() requires it, once, as the process's cwd)
  '--project-config-root': (v) => cwdOk(v),
};
export function checkClaudeArgs(args) {
  if (!Array.isArray(args) || args.length > 64 || FIXED.some((a, i) => args[i] !== a)) return 'the stream-json prefix is missing';
  const seen = new Set();
  for (const a of args.slice(FIXED.length)) {
    if (typeof a !== 'string') return 'not a string';
    if (FLAGS.has(a)) continue;
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (!Object.hasOwn(VALUED, name) || eq < 0 || !VALUED[name](a.slice(eq + 1))) return `argument refused: ${printable(name, 40)}`;
    // (each valued option once: a second one could win in Claude Code's own parser)
    if (seen.has(name)) return `argument given twice: ${printable(name, 40)}`;
    seen.add(name);
  }
  return null;
}

// --- plugin / marketplace / MCP management: these shapes only ---
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(@[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$/;
const SOURCE = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}|https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?\/[\x21-\x7e]{1,400})$/;
// a marketplace in a folder of the workspace (an absolute /workspace/… path to a folder that is there, resolved here)
const workspaceDir = (v) => {
  if (!v.startsWith(`${WORKSPACE}/`) || v.length > 1000 || /[\x00-\x1f\x7f]/.test(v)) return false;
  const real = confine(v);
  try { return real !== null && real !== WORKSPACE && fs.statSync(real).isDirectory(); } catch { return false; }
};
const marketplaceSource = (v) => SOURCE.test(v) || workspaceDir(v);
// MCP servers the page adds or removes (user scope only): a name, and for add-json a configuration of one fixed shape —
// stdio {command, args, env} (it runs here, in the sandbox, like every stdio server) or http/sse {url, headers}.
// bedrock-shared is the stack's own (--mcp-config): never added or removed this way.
export const MCP_NAME = /^(?!bedrock-shared$)[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const LINE = /^[^\x00-\x1f\x7f]*$/;
export function mcpConfigOk(json) {
  if (typeof json !== 'string' || json.length > 32 << 10) return false;
  let c;
  try { c = JSON.parse(json); } catch { return false; }
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
  const pairs = (o, key, max, len) => o === undefined || (o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length <= max
    && Object.entries(o).every(([k, v]) => key.test(k) && typeof v === 'string' && v.length <= len && LINE.test(v)));
  const keys = Object.keys(c);
  if (c.type === 'stdio') {
    return keys.every((k) => ['type', 'command', 'args', 'env'].includes(k))
      && typeof c.command === 'string' && c.command.length >= 1 && c.command.length <= 500 && LINE.test(c.command)
      && (c.args === undefined || (Array.isArray(c.args) && c.args.length <= 64 && c.args.every((x) => typeof x === 'string' && x.length <= 2000 && LINE.test(x))))
      && pairs(c.env, /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 32, 4000);
  }
  if (c.type === 'http' || c.type === 'sse') {
    return keys.every((k) => ['type', 'url', 'headers'].includes(k))
      && typeof c.url === 'string' && /^https?:\/\/[\x21-\x7e]{1,2000}$/.test(c.url)
      && pairs(c.headers, /^[A-Za-z0-9-]{1,100}$/, 16, 4000);
  }
  return false;
}
// command -> [positional checks (none: no positional), allowed options, required options]. Never -y/--yes: a
// marketplace-declared install command is shown in the page first and accepted by its sha256 (--accept-command), as
// `claude plugin install` asks.
const SCOPE = /^--scope=(user|project|local)$/, ACCEPT = /^--accept-command=[0-9a-f]{64}$/;
const CLI = {
  'plugin list': [[], ['--json', '--available']],
  'plugin marketplace list': [[], ['--json']],
  'plugin install': [[NAME], ['--json', SCOPE, ACCEPT]],
  'plugin update': [[NAME], ['--json', SCOPE, ACCEPT]],
  'plugin uninstall': [[NAME], ['--json', SCOPE]],
  'plugin enable': [[NAME], ['--json', SCOPE]],
  'plugin disable': [[NAME], ['--json', SCOPE]],
  'plugin details': [[NAME], []],
  'plugin marketplace add': [[marketplaceSource], ['--json', SCOPE]],
  'plugin marketplace remove': [[NAME], ['--json']],
  'plugin marketplace update': [[NAME], ['--json']],
  'mcp list': [[], []],
  'mcp get': [[NAME], []],
  'mcp add-json': [[MCP_NAME, mcpConfigOk], ['--scope=user'], ['--scope=user']],
  'mcp remove': [[MCP_NAME], ['--scope=user'], ['--scope=user']],
};
const test1 = (ok, v) => (typeof ok === 'function' ? ok(v) : ok.test(v));
export function checkCliArgs(a) {
  if (!Array.isArray(a) || a.length > 8 || a.some((x) => typeof x !== 'string')) return 'bad arguments';
  const n = a[1] === 'marketplace' ? 3 : 2;
  const spec = CLI[a.slice(0, n).join(' ')];
  if (!spec) return 'command refused';
  const [posSpec, optSpec, required = []] = spec;
  const rest = a.slice(n), pos = rest.filter((x) => !x.startsWith('-')), opts = rest.filter((x) => x.startsWith('-'));
  if (pos.length !== posSpec.length || !pos.every((p, i) => test1(posSpec[i], p))) return 'argument refused';
  if (!opts.every((o) => optSpec.some((ok) => (typeof ok === 'string' ? ok === o : ok.test(o))))) return 'option refused';
  if (!required.every((r) => opts.includes(r))) return 'option missing';
  if (new Set(opts).size !== opts.length) return 'option repeated';
  return null;
}

// The environment Claude Code gets: this container's (gateway, terminal key, models), never the MCP token (it is
// in mcp.json), plus the few variables the SDK sets for its CLI (checked), plus LiteLLM's session tag — built here
// from a checked UUID, so spend in LiteLLM's logs is per Code-page session (code-<uuid>) — plus, for a session on a
// model that is not one of Bedrock's Claude models, its background model (backgroundEnv), plus Auto mode's reviewer
// on Claude Haiku (reviewerModel).
const SDK_ENV = /^(CLAUDE_CODE_ENTRYPOINT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_SDK_READS_SESSION_STATE|CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING|CLAUDE_CODE_QUESTION_PREVIEW_FORMAT)$/;
// Auto mode's reviewer (Claude Code's classifier: CLAUDE_CODE_AUTO_MODE_MODEL, which Claude Code 2.1.309 takes for any
// model but Sonnet 5.5 and the Opus 5 models) runs on this container's Haiku, whatever the session's model: a safety
// check, so always a Claude model, at a twentieth of Sonnet 5.5's price. reviewerModel(HAIKU) -> HAIKU when it is a
// Claude Haiku, else null (Claude Code's default then: claude-sonnet-5, which the catalog maps to Sonnet 5.5).
export const reviewerModel = (haiku) => (typeof haiku === 'string' && MODEL.test(haiku) && /^claude-haiku-/i.test(haiku) ? haiku : null);
// Claude Code does work of its own beside the session's model — titles and summaries, its Explore subagent — on its
// "haiku" model (ANTHROPIC_DEFAULT_HAIKU_MODEL; ANTHROPIC_SMALL_FAST_MODEL before), and subagents on their own model.
// For a session on a model that is not one of Bedrock's Claude models (OpenRouter's or/…, Experiential Labs' xl/…,
// another vendor's on Bedrock) all of that runs on whichever of the session's model and the container's Haiku costs
// less per token (input plus output, LiteLLM's prices: modelPrices): a free one is always the session's own (a session
// on a free model never spends on Haiku behind it), a paid one cheaper than Haiku too; a dearer one, or one whose price
// is not known, leaves it on Haiku. A Claude model, one of Claude Code's aliases or none: as the container says (Haiku).
const CLAUDE_ALIAS = /^(haiku|sonnet|opus|fable|opusplan|best|default)(\[1m\])?$/i;
// followsSession(MODEL, PRICES, HAIKU) -> true when MODEL (not a Claude model) does Claude Code's own work too
export function followsSession(model, prices, haiku) {
  if (/:free$/i.test(model)) return true;   // a free tier, whatever the list says
  if (typeof haiku !== 'string' || !haiku) return true;   // no Haiku here: nothing else to run it on
  const own = prices && Object.hasOwn(prices, model) ? prices[model] : null;
  const h = prices && Object.hasOwn(prices, haiku) ? prices[haiku] : null;
  if (own === 0) return true;
  return own !== null && h !== null && own < h;
}
export function backgroundEnv(model, prices = null, haiku = undefined) {
  if (typeof model !== 'string' || !MODEL.test(model) || /^claude-/i.test(model) || CLAUDE_ALIAS.test(model)) return {};
  const m = model.replace(/\[1m\]$/i, '');
  if (!followsSession(m, prices, haiku)) return {};
  return { ANTHROPIC_DEFAULT_HAIKU_MODEL: m, ANTHROPIC_SMALL_FAST_MODEL: m, CLAUDE_CODE_SUBAGENT_MODEL: m };
}
// The prices LiteLLM serves, {model: input + output USD per token} (GET /model/info through the gateway, with this
// container's key, as devos-claude here reads them), read at the start and again in the background when a session
// starts and they are older than PRICES_TTL_MS: a session never waits for them (before the first answer, a paid model
// that is not one of Claude's leaves its own work on Haiku; a free tier, "…:free", follows anyway).
const PRICES_TTL_MS = 10 * 60 * 1000;
let modelPrices = null, pricesAt = 0, pricesBusy = false;
export function parsePrices(body) {
  const out = {};
  for (const d of Array.isArray(body?.data) ? body.data.slice(0, 5000) : []) {
    const id = d?.model_name, mi = d?.model_info;
    if (typeof id !== 'string' || !MODEL.test(id) || !mi || typeof mi !== 'object' || Object.hasOwn(out, id)) continue;
    const i = mi.input_cost_per_token, o = mi.output_cost_per_token;
    if ([i, o].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) out[id] = i + o;
  }
  return out;
}
export function refreshPrices(env = process.env) {
  if (pricesBusy || (modelPrices && Date.now() - pricesAt < PRICES_TTL_MS)) return;
  const base = env.ANTHROPIC_BASE_URL, key = env.ANTHROPIC_AUTH_TOKEN;
  if (typeof base !== 'string' || !/^https?:\/\/[^\s]+$/.test(base) || typeof key !== 'string' || !key) return;
  pricesBusy = true;
  fetch(`${base.replace(/\/+$/, '')}/model/info`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((b) => { if (b) { modelPrices = parsePrices(b); pricesAt = Date.now(); } })
    .catch(() => {})
    .finally(() => { pricesBusy = false; });
}
// modelArg(args) -> the --model=… of Claude Code's (checked) arguments, or null
export const modelArg = (args) => {
  const a = Array.isArray(args) ? args.find((x) => typeof x === 'string' && x.startsWith('--model=')) : undefined;
  return a ? a.slice('--model='.length) : null;
};
export function childEnv(extra, litellmSession, base = process.env, model = null, prices = modelPrices) {
  const env = { ...base };
  for (const k of Object.keys(env)) if (k === 'SHARED_MCP_TOKEN' || k.startsWith('BN_CODE') || k === 'BN_CLAUDE_BIN') delete env[k];
  for (const [k, v] of Object.entries(extra && typeof extra === 'object' ? extra : {})) {
    if (SDK_ENV.test(k) && typeof v === 'string' && /^[\x20-\x7e]{0,200}$/.test(v)) env[k] = v;
  }
  if (typeof litellmSession === 'string' && UUID.test(litellmSession)) {
    env.ANTHROPIC_CUSTOM_HEADERS = `x-litellm-session-id: code-${litellmSession}\nx-litellm-tags: claude-bedrock,code`;
  } else delete env.ANTHROPIC_CUSTOM_HEADERS;
  // (the container's Haiku, before backgroundEnv may give its slot to the session's model)
  const reviewer = reviewerModel(base.ANTHROPIC_DEFAULT_HAIKU_MODEL);
  if (reviewer) env.CLAUDE_CODE_AUTO_MODE_MODEL = reviewer;
  return Object.assign(env, backgroundEnv(model, prices, base.ANTHROPIC_DEFAULT_HAIKU_MODEL));
}
// The stack's variables a tool of your subscriptions never gets: its gateway, keys and models, Claude Code's switches
// for Bedrock (those that keep it off a Claude account too: /login hidden, a plan's commands and connectors), the MCP
// token (in mcp.json), this server's own — what claude-sub leaves out too, and AWS's
const STACK_VAR = /^(ANTHROPIC_[A-Z0-9_]*|CLAUDE_CODE_USE_[A-Z0-9_]*|CLAUDE_CODE_OAUTH_[A-Z0-9_]*|CLAUDE_BEDROCK_[A-Z0-9_]*|CLAUDE_CODE_SIMPLE|CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC|CLAUDE_CONFIG_DIR|DISABLE_LOGIN_COMMAND|DISABLE_UPGRADE_COMMAND|DISABLE_EXTRA_USAGE_COMMAND|ENABLE_CLAUDEAI_MCP_SERVERS|SHARED_MCP_TOKEN|BN_MCP_URL|BN_[A-Z0-9_]*|AWS_[A-Z0-9_]*)$/;
// The accounts of a subscription tool: ~/.subscriptions/TOOL/NAME (mode 700, real folders, never links). A request names an
// account; this checks it against the folders that are there and gives back the folder's path — never a path from the request.
const SUBS_ROOT = path.join(os.homedir(), '.subscriptions');
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,19}$/;
export function accountDir(tool, name, root = SUBS_ROOT) {
  if (typeof tool !== 'string' || !/^[a-z]{3,10}$/.test(tool) || typeof name !== 'string' || !ACCOUNT_NAME.test(name)) return null;
  try {
    const top = fs.lstatSync(path.join(root, tool));
    const st = fs.lstatSync(path.join(root, tool, name));
    return top.isDirectory() && !top.isSymbolicLink() && st.isDirectory() && !st.isSymbolicLink() ? path.join(root, tool, name) : null;
  } catch { return null; }
}
// planEnv(extra, base, account) -> the environment of Claude on your plan: this container's without the stack's variables
// (STACK_VAR: no LiteLLM, no Bedrock, no terminal key, no spend tag), plus the SDK's few (checked), and claude-sub's
// folder — Claude Code then uses its own stored login there, which nothing here reads
export function planEnv(extra, base = process.env, account = null, root = SUBS_ROOT) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!STACK_VAR.test(k)) env[k] = v;
  for (const [k, v] of Object.entries(extra && typeof extra === 'object' ? extra : {})) {
    if (SDK_ENV.test(k) && typeof v === 'string' && /^[\x20-\x7e]{0,200}$/.test(v)) env[k] = v;
  }
  // (another account: its own folder, checked here against the folders that are there; BN_SUBS_ROOT is never passed)
  const adir = account ? accountDir('claude', account, root) : null;
  if (account && !adir) throw new Error('no such account');
  env.CLAUDE_CONFIG_DIR = adir || PLAN_DIR;
  env.DISABLE_AUTOUPDATER = '1';
  return env;
}
// Gemini CLI's system settings for a Code page session (terminal/tools/gemini-code-settings.json): they outrank the
// project's and yours — no YOLO mode, and .env files read only from the home folder
export const GEMINI_CODE_SETTINGS = '/etc/gemini-cli/code-settings.json';
// ... and for one of Chat's conversations (terminal/tools/gemini-chat-settings.json): no tool of any kind. A system
// settings file outranks the user's and the folder's, so nothing in the sandbox's home can add one back.
export const GEMINI_CHAT_SETTINGS = '/etc/gemini-cli/chat-settings.json';
// agentEnv(base) -> a subscription agent's environment (Codex, Copilot, Cursor, Grok): this container's without the
// stack's variables; nothing added (each launcher sets its tool's own folder and switches). Gemini CLI's Code page
// session gets two more, from here and never from the project: its system settings file, and whether it trusts the
// folder (GEMINI_CLI_TRUST_WORKSPACE decides that outright: untrusted, it ignores the project's .gemini/settings.json) —
// trust only when the code container said the folder's own settings are trusted. A Chat session of Gemini CLI gets the
// Chat settings file and never trusts its folder, whatever the request said.
export function agentEnv(base = process.env, account = null, tool = null, root = SUBS_ROOT, { code = false, trust = false, chat = false } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!STACK_VAR.test(k) && !/^(CLAUDECODE|CLAUDE_CODE_[A-Z0-9_]*|CLAUDE_AGENT_SDK_VERSION)$/.test(k)) env[k] = v;
  // another account of the tool: its launcher takes BN_SUB_ACCOUNT (checked there too); only a name that is a folder here
  // goes on, and never BN_SUBS_ROOT
  if (account) {
    if (!accountDir(tool, account, root)) throw new Error('no such account');
    env.BN_SUB_ACCOUNT = account;
  }
  if (tool === 'gemini' && code) {
    env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = GEMINI_CODE_SETTINGS;
    env.GEMINI_CLI_TRUST_WORKSPACE = trust === true ? 'true' : 'false';
  }
  if (tool === 'gemini' && chat && !code) {
    env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = GEMINI_CHAT_SETTINGS;
    env.GEMINI_CLI_TRUST_WORKSPACE = 'false';
  }
  return env;
}
// chatFolder(id) -> Chat's folder for one conversation (CHAT_DIR/<32 hex>), made (mode 700) when not there yet: a real
// folder, never through a link
export function chatFolder(id, root = CHAT_DIR) {
  if (!CHAT_ID.test(String(id))) throw new Error('bad conversation id');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const top = fs.lstatSync(root);
  if (!top.isDirectory() || top.isSymbolicLink()) throw new Error('the conversations folder is not a folder');
  const dir = path.join(root, id);
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('that conversation\'s folder is not a folder');
  return dir;
}
// The environment of a `claude plugin|mcp …` run: the same, and never a Claude Code session's own markers — the CLI
// ignores --accept-command inside a session (an agent must not accept a command for itself); here a person accepted
// it in the page, by its sha256.
export function cliEnv(base = process.env) {
  const env = childEnv({}, null, base);
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_PID|AI_AGENT|CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|CHILD_SESSION|SESSION_ATTENDED|EXECPATH|MESSAGING_[A-Z_]+|SDK_[A-Z_]+))$/.test(k)) delete env[k];
  }
  return env;
}

const printable = (s, n) => String(s).replace(/[^\x20-\x7e]/g, '?').slice(0, n);
const TRASH = '.devos-ade-trash';

// --- the folders of this computer mounted beside the workspace (./stack project; lib/projects.sh): BN_CODE_ROOTS,
// --- a JSON list of their paths here, set by the generated compose file — each a top of its own, like /workspace.
// --- Taken only when it is one: absolute, plain, a real folder here (never through a link), not around or inside the
// --- workspace, another top or a folder of the sandbox's own. bn-coded is not the boundary (the mounts are); this keeps
// --- the paths it works on to the folders it was given. ---
// fold(name) -> a name as a case-insensitive disk may match it: compatibility-normalized (NFKC: ſ is s, ﬁ is fi …) and
// case-folded in full (ß is ss) — more than one disk folds rather than less: every name here is compared folded, so a
// spelling the Mac's disk opens as .cursor or lsp.json is read as that (code/server/trust.mjs fold: the same) — to a fixpoint (ẞ is ss)
export const fold = (name) => {
  // (again until nothing changes — ẞ lowers to ß, which folds to ss only on the next round —, at most 8 rounds)
  let s = String(name), prev = null;
  for (let i = 0; i < 8 && s !== prev; i++) { prev = s; s = s.replace(/\u1E9E/g, 'ss').normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC'); }
  return s;
};
const SANDBOX_OWN = ['/home', '/workspace', '/tmp', '/run', '/etc', '/usr', '/opt', '/proc', '/sys', '/dev', '/var', '/srv', '/root', '/bin', '/sbin',
  '/lib', '/lib32', '/lib64', '/libx32', '/boot'];
// claudePartsOk(p) -> false when a part of p is .claude (any case, folded) other than as …/.claude/worktrees/<name>[/…] (a
// worktree Claude Code made: not a configuration folder) — as ./stack project's rule (lib/projects.sh)
export function claudePartsOk(p) {
  const parts = String(p).split('/');
  return parts.every((c, i) => fold(c) !== '.claude' || (fold(parts[i + 1] ?? '') === 'worktrees' && !!parts[i + 2]));
}
export function hostTops(env = process.env.BN_CODE_ROOTS, workspace = WORKSPACE, own = workspace === '/workspace' ? SANDBOX_OWN : []) {
  let list = [];
  try { list = env ? JSON.parse(env) : []; } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out = [];
  const around = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  for (const t of list.slice(0, 16)) {
    if (typeof t !== 'string' || !t.startsWith('/') || t === '/' || t.length > 1024 || path.posix.normalize(t) !== t || t.endsWith('/') || /[\x00-\x1f\x7f]/.test(t)) continue;
    if (around(t, workspace) || out.some((o) => around(t, o))) continue;
    // (never a .claude folder or one in it: Claude Code reads it as configuration of the folders below it — ./stack
    // refuses such a folder too; but a worktree Claude Code made, .claude/worktrees/<name>, each .claude judged alone)
    if (!claudePartsOk(t)) continue;
    // (in the sandbox: never one of its own folders — a test's workspace elsewhere has none of them)
    if (own.some((o) => t === o || (o !== '/home' && t.startsWith(`${o}/`))) || (own.length && (t === '/home/claude' || t.startsWith('/home/claude/')))) continue;
    try { if (!fs.lstatSync(t).isDirectory() || fs.realpathSync(t) !== t) continue; } catch { continue; }
    out.push(t);
  }
  return out;
}
export const HOST_TOPS = Object.freeze(hostTops());
const TOPS = [WORKSPACE, ...HOST_TOPS];
// topOf(abs) -> the top (/workspace or a folder of this computer) a path is in, or null
const topOf = (abs) => TOPS.find((t) => abs === t || abs.startsWith(`${t}/`)) ?? null;
// inside(real) -> whether a real path is in the workspace or one of the folders of this computer
const inside = (real) => typeof real === 'string' && topOf(real) !== null;
// pageOf(abs) -> a path as the page names it: relative to the workspace for one there, absolute in a folder of this
// computer (its top's path is its own; nothing else is ever answered)
const pageOf = (abs) => (abs === WORKSPACE ? '' : abs.startsWith(`${WORKSPACE}/`) ? abs.slice(WORKSPACE.length + 1) : abs);
// pageAbs(p) -> {top, rest} for a page's path: relative to the workspace, or absolute in a folder of this computer;
// null otherwise
function pageAbs(p) {
  if (typeof p !== 'string') return null;
  if (!p.startsWith('/')) return { top: WORKSPACE, rest: p };
  const top = HOST_TOPS.find((t) => p === t || p.startsWith(`${t}/`));
  return top ? { top, rest: p === top ? '' : p.slice(top.length + 1) } : null;
}
// pageJoin(p) -> the absolute path of a page's path (pageAbs), or null
const pageJoin = (p) => { const a = pageAbs(p); return a ? (a.rest ? path.join(a.top, a.rest) : a.top) : null; };

// --- roots (see the head of this file): {abs, rel, top} — rel is relative to its top: the workspace itself is {abs:
// --- WORKSPACE, rel: '', top: WORKSPACE}; a folder of this computer is its own top ({abs: t, rel: '', top: t}) ---
export const WS_ROOT = Object.freeze({ abs: WORKSPACE, rel: '', top: WORKSPACE });
// atTop(root) -> whether a root is a top itself (the workspace, or a folder of this computer)
const atTop = (root) => !root.rel;
// pageRoot(root) -> a root as the page names it: its workspace-relative folder, or a folder of this computer's path
const pageRoot = (root) => (root.top === WORKSPACE ? root.rel : root.rel ? `${root.top}/${root.rel}` : root.top);
export const ROOT_DEPTH = 8;
// rootRel(rel) -> whether a workspace-relative folder may be a root: a path git can name (no "", "." or ".." part, no
// NUL), no .git part, not the trash, at most ROOT_DEPTH levels
const rootRel = (r) => typeof r === 'string' && gitPathOk(r) && r.split('/').length <= ROOT_DEPTH && !r.split('/').includes(TRASH);
// rootArg(v) -> {abs, rel, top} of a project folder the code container names ("/workspace", "/workspace/<folder>", or
// a folder of this computer's path here — BN_CODE_ROOTS; none: the workspace), or throws: anything else, a folder
// that is not there, a link on its way or at its end
export function rootArg(v) {
  if (v === undefined || v === null || v === '' || v === WORKSPACE) return WS_ROOT;
  if (typeof v === 'string' && HOST_TOPS.includes(v)) {
    if (!isDirHere(v)) throw new Error('that folder of this computer is not here (the sandbox restarts to see it)');
    return { abs: v, rel: '', top: v };
  }
  if (typeof v !== 'string' || v.length > 1024 || !v.startsWith(`${WORKSPACE}/`)) throw new Error('not a project folder of the workspace');
  const r = v.slice(WORKSPACE.length + 1);
  if (!rootRel(r)) throw new Error('not a project folder of the workspace');
  if (statRel(r)?.type !== 'dir') throw new Error('no such project folder in the workspace (or a link on its way)');
  return { abs: path.join(WORKSPACE, r), rel: r, top: WORKSPACE };
}
const inRoot = (abs, root) => abs === root.abs || abs.startsWith(root.abs + '/');
// isDirHere(abs) -> a real folder at that path (not a link)
const isDirHere = (abs) => { try { return fs.lstatSync(abs).isDirectory(); } catch { return false; } };

// confine(p, {mustExist, root}) -> the real path when it is in /workspace or a folder of this computer (symlinks
// resolved here, in the sandbox), else null. An absolute path in one of them as given; anything else is relative to
// the root ("", "/" and "." are the root itself; no root: /workspace) and may not leave it by its "..". A link may
// lead from one project into another (all of them are the sandbox's to see); never out of them all. mustExist false:
// the last part may be missing (a file to create); its folder must exist and be inside.
export function confine(p, { mustExist = true, root = WS_ROOT } = {}) {
  const abs = asked(p, root);
  if (!abs) return null;
  let real;
  try { real = fs.realpathSync(abs); } catch {
    if (mustExist) return null;
    const base = path.basename(abs);
    if (!base || base === '.' || base === '..') return null;
    try { real = path.join(fs.realpathSync(path.dirname(abs)), base); } catch { return null; }
  }
  return inside(real) ? real : null;
}
// asked(p, root) -> the absolute path a path names, as confine reads it (before any link is resolved), or null when it
// is not one or leaves the root by its ".."
function asked(p, root = WS_ROOT) {
  if (typeof p !== 'string' || p.length > 4096 || p.includes('\0')) return null;
  const named = topOf(p) !== null;
  const abs = named ? path.resolve(p) : path.resolve(root.abs, p.replace(/^\/+/, ''));
  return named || inRoot(abs, root) ? abs : null;
}
// missingInside(p, root) -> whether a path that is not there (nor, perhaps, its folders) would be in the workspace: the
// nearest folder above it that is there, its links resolved, and the rest of the path
function missingInside(p, root = WS_ROOT) {
  const abs = asked(p, root);
  if (!abs) return false;
  let rest = path.basename(abs);
  for (let up = path.dirname(abs); up !== path.dirname(up); up = path.dirname(up)) {
    let real = null;
    try { real = fs.realpathSync(up); } catch { /* not there either: the folder above it */ }
    if (real !== null) return inside(path.join(real, rest));
    rest = path.join(path.basename(up), rest);
  }
  return false;
}
// rel(real, root) -> what an answer names: relative to the root; a path in another project (through a link): its
// absolute path in the workspace
const rel = (real, root = WS_ROOT) => (inRoot(real, root) ? path.relative(root.abs, real) || '.' : real);
// existing(p) -> the real path of something that exists in the workspace; ENOENT when it would be inside but is not
// there (a file in a folder not made yet too: Claude Code's file the page waits for), "not in the workspace" when it
// is outside (or not a path)
function existing(p, root = WS_ROOT) {
  const real = confine(p, { root });
  if (real) return real;
  if (missingInside(p, root)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  throw new Error('not in the workspace');
}
// trashFor(real, root) -> the trash a deleted entry goes to: its root's (<root>/.devos-ade-trash) when it is in the
// root, else its top's (the workspace's, or a folder of this computer's)
const trashFor = (real, root) => path.join(real.startsWith(root.abs + '/') ? root.abs : topOf(real) ?? WORKSPACE, TRASH);
// newTrashDir(trash) -> a fresh <trash>/<time>-<random> (the trash made with a .gitignore of "*": git leaves it alone)
function newTrashDir(trash) {
  const dir = path.join(trash, `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(path.join(trash, '.gitignore'), '*\n', { flag: 'wx', mode: 0o644 }); } catch { /* there already */ }
  return dir;
}

// --- Claude Code's transcripts: ~/.claude/projects/<folder>/<id>.jsonl, the folder named after the session's working
// --- folder with every non-alphanumeric a "-" (the SDK's naming) — lossy: /workspace/a-b and /workspace/a/b share
// --- -workspace-a-b, so a transcript is placed by the working folder it records, never by its folder's name ---
// (past 200 characters: the first 200, "-" and a hash of the path — Java's String.hashCode, absolute, base 36 — as
// Claude Code names a long folder's; code/server/harness/claude.mjs has the same, tested against the same vectors)
export const encodeCwd = (cwd) => {
  const n = cwd.replace(/[^A-Za-z0-9]/g, '-');
  if (n.length <= 200) return n;
  let h = 0;
  for (let i = 0; i < cwd.length; i++) h = ((h << 5) - h + cwd.charCodeAt(i)) | 0;
  return `${n.slice(0, 200)}-${Math.abs(h).toString(36)}`;
};
// store: 'plan' — Claude on your plan's transcripts (PLAN_DIR); else the stack's Claude Code's (CONFIG_DIR)
const PROJECTS = (store) => {
  if (typeof store === 'string' && store.startsWith('plan:')) {
    const d = accountDir('claude', store.slice(5));
    if (!d) throw new Error('bad store');
    return path.join(d, 'projects');
  }
  return path.join(store === 'plan' ? PLAN_DIR : CONFIG_DIR, 'projects');
};
export const storeArg = (v) => { if (v === undefined || v === null || v === 'bedrock') return 'bedrock'; if (v === 'plan') return 'plan'; if (typeof v === 'string' && /^plan:[a-z0-9][a-z0-9-]{0,19}$/.test(v)) return v; throw new Error('bad store'); };
// cwdOk(v): a working folder a session may have — in the workspace or a folder of this computer; absolute,
// normalized, one line (it need not exist)
export const cwdOk = (v) => typeof v === 'string' && v.length <= 1024 && topOf(v) !== null
  && path.posix.normalize(v) === v && !v.endsWith('/') && !/[\x00-\x1f\x7f]/.test(v);
// storeCwdOk(v): a working folder a transcript may record — absolute, normalized, one line, anywhere (a folder of this
// computer no longer added is not a top any more: its sessions are still read, never resumed)
const storeCwdOk = (v) => typeof v === 'string' && v.length <= 1024 && v.startsWith('/') && v !== '/' && path.posix.normalize(v) === v && !v.endsWith('/')
  && !/[\x00-\x1f\x7f]/.test(v);
// transcriptFile(id, cwd, {any}) -> the path of a session's transcript in the store folder of its working folder (none:
// the workspace), or null when that folder is not a real folder; throws for a bad id or folder (any: a folder outside
// every top too — reading only)
function transcriptFile(id, cwd, { any = false, store } = {}) {
  if (!UUID.test(String(id))) throw new Error('bad session id');
  const c = cwd === undefined || cwd === null || cwd === '' ? WORKSPACE : cwd;
  if (!(any ? storeCwdOk(c) : cwdOk(c))) throw new Error('bad session folder');
  const dir = path.join(PROJECTS(store), encodeCwd(c));
  try { if (!fs.lstatSync(dir).isDirectory()) return null; } catch { return null; }
  return path.join(dir, `${id}.jsonl`);
}

function readSlice(fd, start, n) {
  const b = Buffer.alloc(n);
  const got = fs.readSync(fd, b, 0, n, start);
  return b.subarray(0, got);
}
function lines(buf) {
  const out = [];
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue;
    try { const e = JSON.parse(line); if (e && typeof e === 'object' && !Array.isArray(e)) out.push(e); } catch { /* a partial line */ }
  }
  return out;
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? ((c.find((b) => b && b.type === 'text') || {}).text || '') : '');
const humanPrompt = (e) => {
  if (e.type !== 'user' || e.isMeta || e.isSidechain || !e.message) return '';
  const t = textOf(e.message.content);
  return typeof t === 'string' && t && !t.startsWith('<') ? t : '';
};

// transcriptStats(store) -> [[store folder, file name, stat]] of the transcripts of the workspace and its folders, the most
// recent first (the folders and files looked at are bounded: SESSION_DIRS, SESSION_FILES; none through a link)
function transcriptStats(store) {
  const own = encodeCwd(WORKSPACE);
  // the store folders of the workspace and its folders, of the folders of this computer (their own names), and any
  // other (a folder of this computer no longer added: its sessions marked outside — read, never resumed)
  const mine = (n) => n === own || n.startsWith(`${own}-`) || HOST_TOPS.some((t) => n === encodeCwd(t) || n.startsWith(`${encodeCwd(t)}-`));
  let dirs = [];
  try {
    const all = fs.readdirSync(PROJECTS(store), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith('-')).map((d) => d.name).sort();
    dirs = [...all.filter(mine), ...all.filter((n) => !mine(n))].slice(0, SESSION_DIRS);
  } catch { return { own, stats: [] }; }
  const stats = [];
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(path.join(PROJECTS(store), dir)).filter((n) => /^[0-9a-f-]{36}\.jsonl$/.test(n) && UUID.test(n.slice(0, 36))); } catch { continue; }
    for (const n of names) {
      if (stats.length >= SESSION_FILES) break;
      try { const st = fs.lstatSync(path.join(PROJECTS(store), dir, n)); if (st.isFile()) stats.push([dir, n, st]); } catch { /* gone */ }
    }
  }
  stats.sort((a, b) => b[2].mtimeMs - a[2].mtimeMs);
  return { own, stats };
}
// sessionsList -> the most recent transcripts of the workspace and its folders, with what a list shows: their head
// (first prompt, start, branch, working folder) and tail (titles, last prompt, branch) read here — at most 64 KiB of
// each end per file. The store's folders of the workspace (-workspace) and of folders in it (-workspace-…), never
// through a link; each transcript's `cwd` is the working folder it records at its start — kept only when it is a folder
// of the workspace whose store folder is the one the transcript is in (two folders' sessions sharing a store folder are
// told apart this way); the workspace's own folder's are the workspace's.
export function sessionsList(store) {
  const { own, stats } = transcriptStats(store);
  const rows = [];
  for (const [dir, n, st] of stats) {
    if (rows.length >= MAX_SESSIONS) break;
    let fd;
    try {
      fd = fs.openSync(path.join(PROJECTS(store), dir, n), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const size = fs.fstatSync(fd).size, span = 64 << 10;
      const head = lines(readSlice(fd, 0, Math.min(size, span)));
      const tail = size > span ? lines(readSlice(fd, Math.max(span, size - span), Math.min(span, size - span))) : [];
      const row = { id: n.slice(0, 36), mtimeMs: st.mtimeMs, size };
      let said = null;
      for (const e of head) {
        if (!row.createdAt && typeof e.timestamp === 'string') row.createdAt = e.timestamp;
        if (said === null && typeof e.cwd === 'string') said = e.cwd;
        if (!row.firstPrompt && humanPrompt(e)) row.firstPrompt = humanPrompt(e);
        if (e.isSidechain === true) row.sidechain = true;
      }
      if (dir === own) row.cwd = WORKSPACE;
      else if (cwdOk(said) && said !== WORKSPACE && encodeCwd(said) === dir) row.cwd = said;
      else if (storeCwdOk(said) && encodeCwd(said) === dir && said !== WORKSPACE) { row.cwd = said; row.outside = true; }
      else continue;   // (a folder it does not name: not placed)
      for (const e of head.concat(tail)) {
        if (e.type === 'custom-title' && typeof e.customTitle === 'string') row.customTitle = e.customTitle;
        if (e.type === 'ai-title' && typeof e.aiTitle === 'string') row.aiTitle = e.aiTitle;
        if (e.type === 'summary' && typeof e.summary === 'string') row.summary = e.summary;
        if (e.type === 'tag' && typeof e.tag === 'string') row.tag = e.tag;
        if (typeof e.gitBranch === 'string') row.gitBranch = e.gitBranch;
        if (humanPrompt(e)) row.lastPrompt = humanPrompt(e);
      }
      for (const k of ['firstPrompt', 'lastPrompt', 'customTitle', 'aiTitle', 'summary']) if (row[k]) row[k] = row[k].slice(0, 500);
      rows.push(row);
    } catch { /* unreadable: left out */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return rows;
}

// sessions.search {q, store}: the sessions whose conversation holds the words q — what the person typed and what Claude
// answered (text only: no tool call, tool result or thinking). A plain, case-insensitive substring (never a pattern), in
// the most recent transcripts first, bounded three ways: at most SEARCH_SESSIONS transcripts, SEARCH_BYTES of each (its
// first and last half when it is longer: Claude Code's transcripts are appended), SEARCH_MS in all. -> {ids, scanned, cut}
// (cut: a bound stopped it short — the ids are what it found). The code container matches them with the sessions it lists.
export const SEARCH_SESSIONS = 80, SEARCH_BYTES = 256 << 10, SEARCH_MS = 2500, SEARCH_NEEDLE = 200;
const bodyText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');
export function conversationText(entries) {
  const out = [];
  for (const e of entries) {
    if (!e || e.isSidechain === true || e.isMeta === true || !e.message || typeof e.message !== 'object') continue;
    if (e.type === 'user' || e.type === 'assistant') { const t = bodyText(e.message.content); if (t) out.push(t); }
  }
  return out.join('\n');
}
export function sessionsSearch(q, store, { sessions = SEARCH_SESSIONS, bytes = SEARCH_BYTES, ms = SEARCH_MS, now = Date.now } = {}) {
  if (typeof q !== 'string') throw new Error('words to look for: 1 to 200 characters');
  const needle = q.trim().toLowerCase().slice(0, SEARCH_NEEDLE);
  if (!needle) throw new Error('words to look for: 1 to 200 characters');
  const { stats } = transcriptStats(store);
  const t0 = now();
  const ids = [];
  let scanned = 0, cut = stats.length > sessions;
  for (const [dir, n, st] of stats.slice(0, sessions)) {
    if (now() - t0 > ms) { cut = true; break; }
    let fd;
    try {
      fd = fs.openSync(path.join(PROJECTS(store), dir, n), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const size = fs.fstatSync(fd).size, half = Math.floor(bytes / 2);
      let entries;
      if (size <= bytes) entries = lines(readSlice(fd, 0, size));
      else { cut = true; entries = lines(readSlice(fd, 0, half)).concat(lines(readSlice(fd, size - half, half))); }
      scanned++;
      if (conversationText(entries).toLowerCase().includes(needle)) ids.push(n.slice(0, 36));
    } catch { /* unreadable: not a match */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return { ids, scanned, cut };
}

// --- Codex's rollouts: <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl (codex-rs/rollout, v0.164.0, the
// --- version this image pins), one JSON object per line: {timestamp, type, payload}. The first line is
// --- type "session_meta" (payload: id = the thread id, timestamp, cwd, originator, source …); the conversation is the
// --- "response_item" lines (payload.type message / reasoning / function_call / local_shell_call / custom_tool_call and
// --- their *_output). CODEX_HOME is ~/.codex (the first account) or ~/.subscriptions/codex/NAME (terminal/bin/codex).
// --- Only the sessions/ folder is read here — never auth.json or anything else of CODEX_HOME. A rollout that is cold
// --- (a week) is compressed to .jsonl.zst by Codex: listed (head only) and opened, both bounded (ZST_MAX, ZST_OUT_MAX). ---
const ROLLOUT = /^rollout-([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\.jsonl(\.zst)?$/;
const ZST_MAX = 16 << 20, ZST_OUT_MAX = 512 << 20, ZST_MS = 20000;   // a compressed rollout: its size, what it may expand to when opened, the time it may take
// (the reasons a compressed rollout is refused: only ever inside "this rollout cannot be opened: …", which carries them apart)
const ZST_WHY = { big: 'it expands to too much', slow: 'it takes too long to expand' };
const isRealDir = (p) => { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
// codexHomes({home, root}) -> [{account, dir}]: the first account's ~/.codex, then each folder of ~/.subscriptions/codex that
// is a real folder with an account's name (the names come from the folders that are there, never from a request)
function codexHomes({ home = os.homedir(), root = SUBS_ROOT } = {}) {
  const out = [];
  if (isRealDir(path.join(home, '.codex'))) out.push({ account: null, dir: path.join(home, '.codex') });
  let names = [];
  try { if (isRealDir(path.join(root, 'codex'))) names = fs.readdirSync(path.join(root, 'codex')).filter((n) => ACCOUNT_NAME.test(n)).sort(); } catch { names = []; }
  for (const n of names) {
    const d = accountDir('codex', n, root);
    if (d) out.push({ account: n, dir: d });
  }
  return out.slice(0, CODEX_ACCOUNTS + 1);
}
// codexRollouts(sessionsDir) -> [[path, thread id, stat, compressed?]] newest day first: the date folders (year, month, day: real
// folders only) and files looked at are bounded (CODEX_DIRS, CODEX_FILES); none through a link
function codexRollouts(sdir, { dirs: maxDirs = CODEX_DIRS, files: maxFiles = CODEX_FILES } = {}) {
  const out = [];
  if (!isRealDir(sdir)) return out;
  let dirs = 0;
  const sub = (d, re) => {
    try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && re.test(e.name)).map((e) => e.name).sort().reverse(); } catch { return []; }
  };
  for (const y of sub(sdir, /^[0-9]{4}$/)) for (const m of sub(path.join(sdir, y), /^[0-9]{2}$/)) for (const d of sub(path.join(sdir, y, m), /^[0-9]{2}$/)) {
    if (dirs++ >= maxDirs || out.length >= maxFiles) return out;
    const day = path.join(sdir, y, m, d);
    if (!isRealDir(day)) continue;
    let names = [];
    try { names = fs.readdirSync(day); } catch { continue; }
    for (const n of names) {
      const mm = n.match(ROLLOUT);
      if (!mm || out.length >= maxFiles) continue;
      try { const st = fs.lstatSync(path.join(day, n)); if (st.isFile() && !(mm[3] && st.size > ZST_MAX)) out.push([path.join(day, n), mm[2], st, !!mm[3]]); } catch { /* gone */ }
    }
  }
  return out;
}
// zstHead(fd, size, n) -> the first n bytes (at most) of what a compressed rollout expands to, from a growing prefix of the
// file (16 KiB, 64 KiB, … — each cut prefix expanded as far as it goes, finishFlush: ZSTD_e_flush, at most 4 MiB at a time, so a
// small file that expands to a great deal is cut, never read whole). Throws when a bomb leaves nothing readable, or on a bad file.
function zstHead(fd, size, n) {
  let out = Buffer.alloc(0), ok = false;
  for (let k = 16 << 10; ; k *= 4) {
    const take = Math.min(k, size);
    let got;
    try { got = zlib.zstdDecompressSync(readSlice(fd, 0, take), { finishFlush: zlib.constants.ZSTD_e_flush, maxOutputLength: 4 << 20 }); } catch (e) {
      if (ok && e && e.code === 'ERR_BUFFER_TOO_LARGE') break;     // (more than there is room for: what was read before is kept)
      throw e;
    }
    out = got; ok = true;
    if (out.length >= n || take >= size) break;
  }
  return out.subarray(0, n);
}
// zstTail(fd, outMax) -> Promise<{buf (the last MAX_TRANSCRIPT bytes of what the file expands to), cut}>: the file read here, 64 KiB
// at a time with fs.readSync, and fed to the decompressor; only the end kept. fd has one owner (the caller, who closes it):
// it is never handed to a stream, since a stream closes the descriptor it is given when it is destroyed. Refused (rejected)
// when it expands past outMax or takes longer than ZST_MS, or is not zstd.
async function zstTail(fd, outMax = ZST_OUT_MAX) {
  const dec = zlib.createZstdDecompress();
  const chunks = []; let kept = 0, total = 0, failed = null;
  const finished = new Promise((r) => dec.once('close', r));
  const fail = (e) => { failed ??= e; dec.destroy(); };
  const timer = setTimeout(() => fail(new Error(ZST_WHY.slow)), ZST_MS);
  const deadline = Date.now() + ZST_MS;
  dec.on('error', fail);
  dec.on('data', (c) => {
    total += c.length;
    if (total > outMax) return fail(new Error(ZST_WHY.big));
    chunks.push(c); kept += c.length;
    while (chunks.length > 1 && kept - chunks[0].length >= MAX_TRANSCRIPT) kept -= chunks.shift().length;
  });
  try {
    const buf = Buffer.alloc(64 << 10);
    for (let at = 0; !failed && !dec.destroyed;) {
      const n = fs.readSync(fd, buf, 0, buf.length, at);
      if (n <= 0) break;
      at += n;
      if (Date.now() > deadline) { fail(new Error(ZST_WHY.slow)); break; }
      if (!dec.write(Buffer.from(buf.subarray(0, n)))) await Promise.race([once(dec, 'drain').catch(() => {}), finished]);
    }
    if (!failed && !dec.destroyed) dec.end();
    await finished;
  } catch (e) { fail(e); await finished; } finally { clearTimeout(timer); }
  if (failed) throw failed;
  const all = Buffer.concat(chunks);
  return { buf: all.subarray(Math.max(0, all.length - MAX_TRANSCRIPT)), cut: total > MAX_TRANSCRIPT };
}
// a user's words in a rollout: a response_item message of the user, not what Codex adds to the conversation itself (the
// environment, AGENTS.md's instructions: they start with a tag or a heading of their own)
const codexUserText = (e) => {
  const p = e && e.type === 'response_item' && e.payload;
  if (!p || p.type !== 'message' || p.role !== 'user' || !Array.isArray(p.content)) return '';
  const t = p.content.filter((b) => b && b.type === 'input_text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
  return t && !t.startsWith('<') && !t.startsWith('# AGENTS.md instructions') ? t : '';
};
// Chat's conversations: Codex in Chat's folder for each (CHAT_DIR/<id>; the code container names itself the same to Codex,
// as the Code page does: the folder is what tells them apart)
const inChatDir = (cwd) => [CHAT_DIR, '/home/claude/.bn-chat'].some((c) => cwd === c || cwd.startsWith(`${c}/`));
/** codexSessions({home, root}) -> the most recent rollouts of every Codex account, with what a list shows: [{id (thread id),
 *  account (null: the first), mtimeMs, size, createdAt, cwd, outside?, originator, firstPrompt, lastPrompt}] — each read for at
 *  most 64 KiB of each end (its session_meta line is the first), placed by the folder it records as sessionsList places
 *  Claude's (a folder of the workspace or of this computer; outside: any other, read only), Chat's and a sub-agent's left
 *  out, a thread once (the newest of its files) */
export function codexSessions(opts = {}) {
  const stats = [];
  const rowsMax = opts.rows ?? MAX_SESSIONS;
  for (const { account, dir } of codexHomes(opts)) for (const [file, id, st, z] of codexRollouts(path.join(dir, 'sessions'), opts)) stats.push([account, file, id, st, z]);
  stats.sort((a, b) => b[3].mtimeMs - a[3].mtimeMs);
  const rows = [], seen = new Set();
  for (const [account, file, id, st, z] of stats) {
    if (rows.length >= rowsMax) break;
    if (seen.has(`${account}:${id}`)) continue;
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const size = fs.fstatSync(fd).size, span = 64 << 10;
      // (a compressed rollout: only its head — the first 64 KiB of what it expands to; its tail would need all of it
      // expanded, so its last prompt is the last one of the head: a long compressed session may show an earlier one)
      const head = lines(z ? zstHead(fd, size, span) : readSlice(fd, 0, Math.min(size, span)));
      const tail = !z && size > span ? lines(readSlice(fd, Math.max(span, size - span), Math.min(span, size - span))) : [];
      const meta = head.find((e) => e.type === 'session_meta');
      const m = meta && meta.payload && typeof meta.payload === 'object' ? meta.payload : null;
      if (!m || m.id !== id || typeof m.cwd !== 'string' || !storeCwdOk(m.cwd)) continue;   // (no session_meta, or not this file's thread: not listed)
      if (typeof m.source === 'object' && m.source !== null) continue;      // (a sub-agent's thread, or an internal one)
      if (m.parent_thread_id !== undefined && m.parent_thread_id !== null) continue;
      if (inChatDir(m.cwd)) continue;
      const row = { id, account, mtimeMs: st.mtimeMs, size, cwd: m.cwd, originator: typeof m.originator === 'string' ? m.originator.slice(0, 80) : '' };
      if (typeof m.timestamp === 'string') row.createdAt = m.timestamp;
      if (!cwdOk(m.cwd)) row.outside = true;
      for (const e of head) { const t = codexUserText(e); if (t) { row.firstPrompt = t.slice(0, 500); break; } }
      for (const e of head.concat(tail)) { const t = codexUserText(e); if (t) row.lastPrompt = t.slice(0, 500); }
      seen.add(`${account}:${id}`);
      rows.push(row);
    } catch { /* unreadable: left out */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return rows;
}
/** codexLoad(id, account, {home, root}) -> {entries, truncated, cwd}: the "response_item" lines of one rollout (the last 3 MiB of
 *  it), found by its thread id in the account's sessions folder — never by a path from the request. Each line is kept
 *  as {type, timestamp, payload} with the payload as Codex wrote it; the code container reads them with its own checks. */
export function codexLoad(id, account, opts = {}) {
  if (!UUID.test(String(id))) throw new Error('bad session id');
  if (account !== null && (typeof account !== 'string' || !ACCOUNT_NAME.test(account))) throw new Error('no such account');
  const home = codexHomes(opts).find((h) => h.account === account);
  if (!home) throw new Error('no such account');
  const found = codexRollouts(path.join(home.dir, 'sessions')).filter(([, tid]) => tid === id).sort((a, b) => b[2].mtimeMs - a[2].mtimeMs)[0];
  if (!found) return { entries: null };
  let fd;
  try { fd = fs.openSync(found[0], fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return { entries: null }; }
  // the response_item lines of what was read, the last 3 MiB of them (whole lines, so that the answer stays in one frame)
  const shape = (all, whole, cut) => {
    const first = whole ? all.find((e) => e.type === 'session_meta') : null;
    const entries = all.filter((e) => e.type === 'response_item' && e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload))
      .map((e) => ({ type: 'response_item', timestamp: typeof e.timestamp === 'string' ? e.timestamp.slice(0, 40) : null, payload: e.payload }));
    let room = MAX_TRANSCRIPT, from = entries.length;
    while (from > 0 && (room -= JSON.stringify(entries[from - 1]).length) >= 0) from--;
    return { entries: entries.slice(from), truncated: cut || from > 0, ...(first && typeof first.payload?.cwd === 'string' ? { cwd: first.payload.cwd } : {}) };
  };
  let st;
  try {
    st = fs.fstatSync(fd);
    if (!st.isFile() || (found[3] && st.size > ZST_MAX)) { fs.closeSync(fd); return { entries: null }; }
  } catch (e) { fs.closeSync(fd); throw e; }
  if (found[3]) {
    // (compressed: streamed, the end kept — a Promise; a bad or too large one is refused with a reason)
    return zstTail(fd, opts.outMax).then(({ buf, cut }) => shape(lines(buf), !cut, cut), (e) => { throw new Error(`this rollout cannot be opened: ${printable(e.message, 100)}`); })
      .finally(() => { try { fs.closeSync(fd); } catch { /* closed */ } });
  }
  try {
    const n = Math.min(st.size, MAX_TRANSCRIPT);
    return shape(lines(readSlice(fd, st.size - n, n)), n === st.size, st.size > n);
  } finally { fs.closeSync(fd); }
}

/** codexRunning(id, account, {home, root, procDir, uid}) -> {running, pid?} | {running: false, checked: false}: whether a process of
 *  this sandbox's user other than bn-coded's own children has a rollout of that Codex thread open — a Codex still running it in the
 *  Terminal: resumed here as well, two Codex processes would write one thread. Found as codexLoad finds the rollout (by thread id
 *  and account, never a path from a request); each process's open files (/proc/<pid>/fd, links only read, never followed or
 *  opened; no memory, environment or command line) compared as real paths. Bounded: processes, files per process, in all. */
export function codexRunning(id, account, opts = {}) {
  if (!UUID.test(String(id))) throw new Error('bad session id');
  if (account !== null && account !== undefined && (typeof account !== 'string' || !ACCOUNT_NAME.test(account))) throw new Error('no such account');
  const home = codexHomes(opts).find((h) => h.account === (account ?? null));
  if (!home) throw new Error('no such account');
  const want = new Set();
  for (const [file, tid] of codexRollouts(path.join(home.dir, 'sessions'))) if (tid === id) { try { want.add(fs.realpathSync(file)); } catch { /* gone */ } }
  if (!want.size) return { running: false };
  const procDir = opts.procDir ?? '/proc', uid = opts.uid ?? process.getuid();
  const mine = new Set();
  try { for (const n of fs.readdirSync(CHILDREN)) mine.add(n); } catch { /* none */ }
  let pids = [];
  try { pids = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return { running: false, checked: false }; }
  let budget = 262144;
  for (const n of pids.slice(0, 16384)) {
    if (mine.has(n) || Number(n) === process.pid) continue;
    try { if (fs.statSync(path.join(procDir, n)).uid !== uid) continue; } catch { continue; }
    let fds = [];
    try { fds = fs.readdirSync(path.join(procDir, n, 'fd')).slice(0, 4096); } catch { continue; }
    for (const f of fds) {
      if (--budget < 0) return { running: false };
      let to;
      try { to = fs.readlinkSync(path.join(procDir, n, 'fd', f)); } catch { continue; }
      if (!to.startsWith('/')) continue;
      let real = to;
      try { real = fs.realpathSync(to); } catch { /* (deleted: "… (deleted)": not the file) */ }
      if (want.has(real) || want.has(to)) return { running: true, pid: Number(n) };
    }
  }
  return { running: false };
}

// --- The sessions that Copilot CLI, Grok Build and Gemini CLI keep of their own (JON-1499), the same use as Codex's: listed for the
// --- Code page's history, one read by its id and account, and whether one still runs. Formats as the pinned tools write them
// --- (checked against real sessions of Copilot CLI 1.0.107 and 1.0.116, Grok Build 1.0.67, Gemini CLI 0.65.0):
// ---   copilot  <COPILOT_HOME>/session-state/<id>/workspace.yaml (id, cwd, name) + events.jsonl ({type, data, timestamp}: session.start,
// ---            user.message, assistant.message, tool.execution_start / _complete …; system.message is its system prompt: never read on)
// ---   grok     <GROK_HOME>/sessions/<URL-encoded folder>/<id>/summary.json (info.id, info.cwd, generated_title …) + updates.jsonl
// ---            (ACP session/update notifications as Grok sent them; its "_x.ai/…" lines are left out)
// ---   gemini   <GEMINI_CLI_HOME>/.gemini/tmp/<short id>/chats/session-*.jsonl (a metadata line {sessionId, projectHash, kind}, message
// ---            records, "$set" / "$patch" / "$rewindTo" lines; legacy session-*.json whole) and tmp/<short id>/.project_root, which
// ---            is checked against projectHash (sha256 of the folder) — the folder is never taken from a folder name
// --- Each tool's folder is its own variable's (COPILOT_HOME, GROK_HOME, GEMINI_CLI_HOME) or the default, then each account's
// --- ~/.subscriptions/TOOL/NAME. Only the session files are read — never a login, a setting or anything else of the tool's folder. ---
const CLI_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const CLI_TOOLS = Object.freeze(['copilot', 'grok', 'gemini']);
const CLI_DIRS = 400, CLI_FILES = 5000, CLI_ACCOUNTS = 8, CLI_SMALL = 64 << 10;
// CLI_FILES bounds what one store contributes; CLI_OPENED bounds one cli.sessions call over every account: files opened and read (two for each
// candidate looked at — its session file and the one that places it — whether the session is then accepted or left out), the newest first.
// CODEX_FILES is 5000 per account and a Codex rollout is opened once; 2000 candidates keep a History list in the same range of work.
// CLI_SCAN bounds the entries of one folder looked at when choosing the newest.
const CLI_OPENED = 4000, CLI_SCAN = 20000;
const absPath = (v) => typeof v === 'string' && v.length > 1 && v.length <= 1024 && v.startsWith('/') && path.posix.normalize(v) === v && !v.endsWith('/') && !/[\x00-\x1f\x7f]/.test(v);
const oneLine = (v, n) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, n) : '');
// cliHomes(tool, {home, root, env}) -> [{account, store}]: the folder each account keeps its sessions in
function cliHomes(tool, { home = os.homedir(), root = SUBS_ROOT, env = process.env } = {}) {
  if (!CLI_TOOLS.includes(tool)) throw new Error('no such tool');
  const own = (name, fallback) => (absPath(env[name]) ? env[name] : fallback);
  const first = tool === 'copilot' ? own('COPILOT_HOME', path.join(home, '.copilot'))
    : tool === 'grok' ? own('GROK_HOME', path.join(home, '.grok')) : path.join(own('GEMINI_CLI_HOME', home), '.gemini');
  const sub = tool === 'copilot' ? 'session-state' : tool === 'grok' ? 'sessions' : 'tmp';
  const out = [];
  if (isRealDir(first) && isRealDir(path.join(first, sub))) out.push({ account: null, store: path.join(first, sub) });
  let names = [];
  try { if (isRealDir(path.join(root, tool))) names = fs.readdirSync(path.join(root, tool)).filter((n) => ACCOUNT_NAME.test(n)).sort(); } catch { names = []; }
  for (const n of names) {
    const d = accountDir(tool, n, root);
    // (every folder on the way below the account's own is a real one: Gemini keeps its folder in `.gemini` there)
    const base = d && (tool === 'gemini' ? path.join(d, '.gemini') : d);
    if (base && isRealDir(base) && isRealDir(path.join(base, sub))) out.push({ account: n, store: path.join(base, sub) });
  }
  return out.slice(0, CLI_ACCOUNTS + 1);
}
const realNames = (dir, max, re) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && re.test(e.name)).map((e) => e.name).slice(0, max); } catch { return []; }
};
const lstatFile = (p, maxSize = Infinity) => { try { const st = fs.lstatSync(p); return st.isFile() && st.size <= maxSize ? st : null; } catch { return null; } };
// the folders of a store, the newest first, at most max (a Grok store folder per working folder, a Gemini one per project)
function newestDirs(dir, max, re) {
  const rows = [];
  for (const n of realNames(dir, CLI_SCAN, re)) { try { rows.push([n, fs.lstatSync(path.join(dir, n)).mtimeMs]); } catch { /* gone */ } }
  return rows.sort((a, b) => b[1] - a[1]).slice(0, max).map((r) => r[0]);
}
// openRead(file) -> a descriptor of a plain file (never through a link), or null
function openRead(file) {
  try { return fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
}
// cliSmallFile(file, max) -> a file's text (at most max bytes; a bigger one is not read), or null
function cliSmallFile(file, max = CLI_SMALL) {
  const fd = openRead(file);
  if (fd === null) return null;
  try { const st = fs.fstatSync(fd); return st.isFile() && st.size <= max ? readSlice(fd, 0, st.size).toString('utf8') : null; } catch { return null; } finally { fs.closeSync(fd); }
}
// headTail(fd, size) -> the parsed lines of the first and of the last 64 KiB of a file (the tail empty for a short one)
function headTail(fd, size) {
  const span = 64 << 10;
  return { head: lines(readSlice(fd, 0, Math.min(size, span))), tail: size > span ? lines(readSlice(fd, Math.max(span, size - span), Math.min(span, size - span))) : [] };
}
// workspace.yaml of Copilot: flat "key: value" lines, a value as is or in quotes
function flatYaml(text) {
  const out = {};
  for (const line of String(text ?? '').split('\n').slice(0, 200)) {
    const m = line.match(/^([a-z_]{1,40}): ?(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (/^(["']).*\1$/.test(v) && v.length >= 2) { try { v = v[0] === '"' ? JSON.parse(v) : v.slice(1, -1).replace(/''/g, "'"); } catch { v = v.slice(1, -1); } }
    out[m[1]] = v;
  }
  return out;
}
// the words of a user's message, by tool: Copilot's data.content, Grok's user_message_chunk, Gemini's parts (not what Gemini adds
// itself: its own resume list passes over a message that is empty or starts with /, ?, <session_context> or <hook_context>)
const geminiIgnored = (t) => !t || t.startsWith('/') || t.startsWith('?') || t.startsWith('<session_context>') || t.startsWith('<hook_context>');
const partsText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p && typeof p.text === 'string').map((p) => p.text).join('') : '');
const copilotPrompt = (e) => (e.type === 'user.message' && e.data && typeof e.data.content === 'string' ? e.data.content.trim() : '');
const geminiPrompt = (e) => { if (e.type !== 'user') return ''; const t = partsText(e.content).trim(); return geminiIgnored(t) ? '' : t; };
// Grok's prompt: consecutive user_message_chunk lines are one prompt (a prompt is all of a run of them)
function grokPrompts(list) {
  const out = []; let run = null;
  for (const e of list) {
    const u = e.method === 'session/update' && e.params && e.params.update;
    if (u && u.sessionUpdate === 'user_message_chunk' && u.content && u.content.type === 'text' && typeof u.content.text === 'string') { run = (run ?? '') + u.content.text; continue; }
    if (run !== null) { out.push(run.trim()); run = null; }
  }
  if (run !== null) out.push(run.trim());
  return out.filter(Boolean);
}
// cliCandidates(tool, home) -> [[path to date by, id (null: read from the file), stat, extra]] the files of one account's store looked at,
// bounded (CLI_DIRS folders, CLI_FILES files); none through a link
function cliCandidates(tool, store, { dirs = CLI_DIRS, files = CLI_FILES } = {}) {
  const out = [];
  if (!isRealDir(store)) return out;
  if (tool === 'copilot') {
    // (the newest by the transcript's time, at most files: not the first of the folder's own order)
    for (const id of realNames(store, CLI_SCAN, UUID)) {
      const st = lstatFile(path.join(store, id, 'events.jsonl'));
      if (st) out.push([path.join(store, id, 'events.jsonl'), id, st, { dir: path.join(store, id) }]);
    }
    out.sort((a, b) => b[2].mtimeMs - a[2].mtimeMs);
    out.length = Math.min(out.length, files);
  } else if (tool === 'grok') {
    for (const cwdDir of newestDirs(store, dirs, /^[^/\0]{1,1000}$/)) {
      for (const id of realNames(path.join(store, cwdDir), files, UUID)) {
        if (out.length >= files) return out;
        const dir = path.join(store, cwdDir, id), st = lstatFile(path.join(dir, 'summary.json'), CLI_SMALL);
        if (st) out.push([path.join(dir, 'updates.jsonl'), id, st, { dir, summary: path.join(dir, 'summary.json') }]);
      }
    }
  } else {
    for (const short of newestDirs(store, dirs, /^[A-Za-z0-9._-]{1,100}$/)) {
      const chats = path.join(store, short, 'chats');
      if (!isRealDir(chats)) continue;
      let names = [];
      try { names = fs.readdirSync(chats).filter((n) => /^session-[A-Za-z0-9._:-]{1,150}\.jsonl?$/.test(n)); } catch { continue; }
      for (const n of names) {
        const st = lstatFile(path.join(chats, n), n.endsWith('.json') ? 1 << 20 : Infinity);
        if (st && out.length < files) out.push([path.join(chats, n), null, st, { dir: path.join(store, short) }]);
      }
    }
  }
  return out;
}
// the folder a Gemini project is in: tmp/<short id>/.project_root, which must hash to the chat's projectHash
function geminiRoot(dir, hash) {
  const t = cliSmallFile(path.join(dir, '.project_root'), 2048);
  const root = typeof t === 'string' ? t.trim() : '';
  return absPath(root) && typeof hash === 'string' && crypto.createHash('sha256').update(root).digest('hex') === hash ? root : null;
}
// geminiRecords(fd, size) -> {meta, messages, whole}: a Gemini chat file read as Gemini reads it (a metadata line, message records, $set,
// $patch and $rewindTo lines; a legacy .json whole): the last 3 MiB of a long file
function geminiRecords(fd, size, legacy) {
  const n = Math.min(size, MAX_TRANSCRIPT);
  const buf = readSlice(fd, size - n, n);
  let list;
  if (legacy) { try { const j = JSON.parse(buf.toString('utf8')); list = j && typeof j === 'object' && !Array.isArray(j) ? [{ ...j, messages: undefined }, ...(Array.isArray(j.messages) ? j.messages : [])] : []; } catch { list = []; } } else list = lines(buf);
  let meta = {};
  const messages = new Map();
  const patch = (u) => {
    const m = u && typeof u.id === 'string' ? messages.get(u.id) : null;
    if (!m) return;
    if (u.content !== undefined) m.content = u.content;
    if (Array.isArray(u.toolCalls) && Array.isArray(m.toolCalls)) for (const t of u.toolCalls) { const c = m.toolCalls.find((x) => x && t && x.id === t.id); if (c && 'result' in t) c.result = t.result; }
  };
  for (const e of list) {
    if (typeof e.$rewindTo === 'string') {
      let found = false;
      for (const id of [...messages.keys()]) { if (id === e.$rewindTo) found = true; if (found) messages.delete(id); }
      if (!found) messages.clear();
    } else if (e.$patch && typeof e.$patch === 'object') {
      if (typeof e.$patch.id === 'string') patch(e.$patch);
      for (const u of Array.isArray(e.$patch.updates) ? e.$patch.updates.slice(0, 5000) : []) patch(u);
      for (const id of Array.isArray(e.$patch.removeIds) ? e.$patch.removeIds.slice(0, 5000) : []) messages.delete(id);
    } else if (e.$set && typeof e.$set === 'object') {
      const { messages: legacyMsgs, ...rest } = e.$set;
      meta = { ...meta, ...rest };
      if (Array.isArray(legacyMsgs)) { messages.clear(); for (const m of legacyMsgs.slice(0, 20000)) if (m && typeof m.id === 'string') messages.set(m.id, m); }
    } else if (typeof e.id === 'string' && typeof e.type === 'string') {
      messages.set(e.id, e);
      if (messages.size > 20000) messages.delete(messages.keys().next().value);
    } else if (typeof e.sessionId === 'string' && typeof e.projectHash === 'string') meta = { ...meta, ...e };
  }
  return { meta, messages: [...messages.values()], whole: n === size };
}
/** cliSessions(tool, {home, root, env, …}) -> the most recent sessions of every account of the tool, with what a list shows: [{id (the
 *  tool's own session id), account (null: the first), mtimeMs, size, createdAt, cwd, outside?, title?, firstPrompt, lastPrompt}] — each
 *  read for at most 64 KiB of each end, placed by the folder it records (a folder of the workspace or of this computer; outside: any
 *  other, read only), Chat's folders, sub-agents' sessions and ones without a prompt left out, a session once (the newest of its files) */
export function cliSessions(tool, opts = {}) {
  const stats = [];
  const rowsMax = opts.rows ?? MAX_SESSIONS;
  let opened = 0;
  const openedMax = opts.opened ?? CLI_OPENED;
  for (const { account, store } of cliHomes(tool, opts)) for (const c of cliCandidates(tool, store, opts)) stats.push([account, ...c]);
  stats.sort((a, b) => b[3].mtimeMs - a[3].mtimeMs);
  const rows = [], seen = new Set();
  for (const [account, file, id0, st, extra] of stats) {
    if (rows.length >= rowsMax) break;
    if (id0 !== null && seen.has(`${account}:${id0}`)) continue;
    if (opened >= openedMax) break;
    opened += 2;
    let fd = null;
    try {
      fd = openRead(file);
      let row = null;
      if (tool === 'copilot') {
        if (fd === null) continue;
        const size = fs.fstatSync(fd).size, { head, tail } = headTail(fd, size);
        const y = flatYaml(cliSmallFile(path.join(extra.dir, 'workspace.yaml'), 16 << 10));
        const start = head.find((e) => e.type === 'session.start' && e.data && typeof e.data === 'object');
        if (!start || start.data.sessionId !== id0 || (y.id !== undefined && y.id !== id0)) continue;
        const cwd = storeCwdOk(y.cwd) ? y.cwd : start.data.context && storeCwdOk(start.data.context.cwd) ? start.data.context.cwd : null;
        if (!cwd) continue;
        const ps = head.concat(tail).map(copilotPrompt).filter(Boolean);
        if (!ps.length) continue;
        row = { id: id0, size, cwd, firstPrompt: ps[0], lastPrompt: ps[ps.length - 1], title: oneLine(y.name, 200), createdAt: oneLine(y.created_at || start.data.startTime, 40) };
      } else if (tool === 'grok') {
        const sum = cliSmallFile(extra.summary, CLI_SMALL);
        let s = null;
        try { s = JSON.parse(sum); } catch { s = null; }
        const info = s && typeof s === 'object' ? s.info : null;
        if (!info || info.id !== id0 || !storeCwdOk(info.cwd) || fd === null) continue;
        if ([s.parent_session_id, s.parent_id, info.parent_session_id, info.parent_id].some((p) => p !== undefined && p !== null && p !== '')) continue;
        const size = fs.fstatSync(fd).size, { head, tail } = headTail(fd, size);
        const first = grokPrompts(head), last = tail.length ? grokPrompts(tail) : first;
        if (!first.length) continue;
        row = { id: id0, size, cwd: info.cwd, firstPrompt: first[0], lastPrompt: (last.length ? last : first)[last.length ? last.length - 1 : first.length - 1], title: oneLine(s.generated_title || s.session_summary, 200), createdAt: oneLine(s.created_at, 40) };
      } else {
        if (fd === null) continue;
        const legacy = file.endsWith('.json');
        const size = fs.fstatSync(fd).size;
        let meta, prompts;
        if (legacy) { const r = geminiRecords(fd, size, true); meta = r.meta; prompts = r.messages.map(geminiPrompt).filter(Boolean); } else {
          const { head, tail } = headTail(fd, size);
          meta = {};
          for (const e of head.concat(tail)) { if (e.$set && typeof e.$set === 'object') { const { messages: _m, ...rest } = e.$set; meta = { ...meta, ...rest }; } else if (typeof e.sessionId === 'string' && typeof e.projectHash === 'string' && !('id' in e)) meta = { ...meta, ...e }; }
          prompts = head.map(geminiPrompt).filter(Boolean).concat(tail.map(geminiPrompt).filter(Boolean));
        }
        if (typeof meta.sessionId !== 'string' || !CLI_ID.test(meta.sessionId) || meta.kind === 'subagent' || !prompts.length) continue;
        const cwd = geminiRoot(extra.dir, meta.projectHash);
        if (!cwd || seen.has(`${account}:${meta.sessionId}`)) continue;
        row = { id: meta.sessionId, size, cwd, firstPrompt: prompts[0], lastPrompt: prompts[prompts.length - 1], title: oneLine(meta.summary, 200), createdAt: oneLine(meta.startTime, 40) };
      }
      if (!row || !storeCwdOk(row.cwd) || inChatDir(row.cwd)) continue;
      const out = { id: row.id, account, mtimeMs: st.mtimeMs, size: row.size, cwd: row.cwd, firstPrompt: row.firstPrompt.slice(0, 500), lastPrompt: row.lastPrompt.slice(0, 500) };
      if (row.createdAt) out.createdAt = row.createdAt;
      if (row.title) out.title = row.title;
      if (!cwdOk(row.cwd)) out.outside = true;
      seen.add(`${account}:${row.id}`);
      rows.push(out);
    } catch { /* unreadable: left out */ } finally { if (fd !== null) fs.closeSync(fd); }
  }
  return rows;
}
// what is kept of one record, by tool: the fields the page reads and no others (a system prompt, usage and settings are left behind)
const cliCap = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const plainJson = (v, n) => { try { const s = JSON.stringify(v ?? {}); return s.length <= n ? JSON.parse(s) : { cut: true }; } catch { return {}; } };
const COPILOT_KEPT = new Set(['user.message', 'assistant.message', 'assistant.reasoning', 'tool.execution_start', 'tool.execution_complete']);
function copilotEntry(e) {
  if (!e || !COPILOT_KEPT.has(e.type) || !e.data || typeof e.data !== 'object') return null;
  const d = e.data, out = { type: e.type, timestamp: cliCap(e.timestamp, 40), data: {} };
  if (e.type === 'user.message') out.data.content = cliCap(d.content, 200000);
  else if (e.type === 'assistant.message') {
    out.data.content = cliCap(d.content, 200000);
    if (typeof d.reasoningText === 'string') out.data.reasoningText = cliCap(d.reasoningText, 100000);
    out.data.toolRequests = (Array.isArray(d.toolRequests) ? d.toolRequests.slice(0, 50) : []).filter((t) => t && typeof t.toolCallId === 'string')
      .map((t) => ({ toolCallId: cliCap(t.toolCallId, 200), name: cliCap(t.name, 200), arguments: plainJson(t.arguments, 64 << 10) }));
  } else if (e.type === 'assistant.reasoning') out.data.content = cliCap(d.content, 100000);
  else if (e.type === 'tool.execution_start') Object.assign(out.data, { toolCallId: cliCap(d.toolCallId, 200), toolName: cliCap(d.toolName, 200), arguments: plainJson(d.arguments, 64 << 10) });
  else {
    const r = d.result && typeof d.result === 'object' ? d.result : {};
    Object.assign(out.data, { toolCallId: cliCap(d.toolCallId, 200), success: d.success === true, result: { content: cliCap(r.content, 100000) } });
  }
  return out;
}
const grokEntry = (e) => {
  const u = e && e.method === 'session/update' && e.params && e.params.update;
  if (!u || typeof u !== 'object' || typeof u.sessionUpdate !== 'string') return null;
  const { _meta, ...rest } = u;
  const s = JSON.stringify(rest);
  return s.length > 256 << 10 ? null : { timestamp: typeof e.timestamp === 'number' ? e.timestamp : null, update: rest };
};
function geminiText(parts) {
  if (typeof parts === 'string') return parts;
  return (Array.isArray(parts) ? parts : parts ? [parts] : []).map((p) => (p && typeof p.text === 'string' ? p.text : p && p.functionResponse ? partResponse(p.functionResponse) : '')).filter(Boolean).join('\n');
}
function partResponse(fr) {
  const r = fr && fr.response && typeof fr.response === 'object' ? fr.response : {};
  return typeof r.output === 'string' ? r.output : typeof r.error === 'string' ? r.error : '';
}
function geminiEntry(m) {
  if (!m || (m.type !== 'user' && m.type !== 'gemini')) return null;
  const out = { id: cliCap(m.id, 200), timestamp: cliCap(m.timestamp, 40), type: m.type, content: cliCap(m.type === 'user' ? partsText(m.content) : geminiText(m.content), 200000) };
  if (m.type === 'gemini') {
    out.model = cliCap(m.model, 128);
    out.thoughts = (Array.isArray(m.thoughts) ? m.thoughts.slice(0, 200) : []).filter((t) => t && typeof t === 'object').map((t) => ({ subject: cliCap(t.subject, 300), description: cliCap(t.description, 20000) }));
    out.toolCalls = (Array.isArray(m.toolCalls) ? m.toolCalls.slice(0, 100) : []).filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string').map((t) => ({
      id: cliCap(t.id, 200), name: cliCap(t.name, 200), args: plainJson(t.args, 64 << 10), status: cliCap(t.status, 40), result: cliCap(geminiText(t.result), 100000) }));
  }
  return out;
}
// the entries of the last 3 MiB, whole lines, as many as fit in one answer
function fit(entries, cut) {
  let room = MAX_TRANSCRIPT, from = entries.length;
  while (from > 0 && (room -= JSON.stringify(entries[from - 1]).length) >= 0) from--;
  return { entries: entries.slice(from), truncated: cut || from > 0 };
}
/** cliLoad(tool, id, account, {home, root, env}) -> {entries, truncated, cwd?}: one session's record (the last 3 MiB of it), found by its
 *  id in the account's store — never by a path from the request — as compact entries of the tool's own kind: Copilot's events
 *  ({type, timestamp, data}), Grok's session updates ({timestamp, update}), Gemini's messages (after its $patch / $rewindTo lines) */
export function cliLoad(tool, id, account, opts = {}) {
  if (!CLI_TOOLS.includes(tool)) throw new Error('no such tool');
  if (!CLI_ID.test(String(id))) throw new Error('bad session id');
  if (account !== null && account !== undefined && (typeof account !== 'string' || !ACCOUNT_NAME.test(account))) throw new Error('no such account');
  const home = cliHomes(tool, opts).find((h) => h.account === (account ?? null));
  if (!home) throw new Error('no such account');
  let found = null;
  for (const [file, cid, st, extra] of cliCandidates(tool, home.store, opts).sort((a, b) => b[2].mtimeMs - a[2].mtimeMs)) {
    if (cid !== null) { if (cid === id) { found = [file, st, extra]; break; } continue; }
    const fd = openRead(file);
    if (fd === null) continue;
    try { const legacy = file.endsWith('.json'), size = fs.fstatSync(fd).size, r = geminiRecords(fd, legacy ? size : Math.min(size, CLI_SMALL), legacy); if (r.meta.sessionId === id) { found = [file, st, extra]; break; } } catch { /* next */ } finally { fs.closeSync(fd); }
  }
  if (!found) return { entries: null };
  const fd = openRead(found[0]);
  if (fd === null) return { entries: null };
  try {
    const size = fs.fstatSync(fd).size, n = Math.min(size, MAX_TRANSCRIPT);
    if (tool === 'gemini') {
      const r = geminiRecords(fd, size, found[0].endsWith('.json'));
      const cwd = geminiRoot(found[2].dir, r.meta.projectHash);
      return { ...fit(r.messages.map(geminiEntry).filter(Boolean), !r.whole), ...(cwd ? { cwd } : {}) };
    }
    const all = lines(readSlice(fd, size - n, n));
    const entries = all.map(tool === 'copilot' ? copilotEntry : grokEntry).filter(Boolean);
    return fit(entries, n < size);
  } finally { fs.closeSync(fd); }
}
/** cliRunning(tool, id, account, {home, root, env, procDir, uid}) -> {running, pid?} | {running: false, checked: false}: whether a process
 *  of this sandbox's user other than bn-coded's own children has the session's files open — the tool still running it in the
 *  Terminal (Copilot keeps inuse.PID.hold in the session's folder, Grok its events.jsonl there; Gemini CLI holds nothing open
 *  between writes: not told, checked false). Found as cliLoad finds it; links of /proc/<pid>/fd only read, never opened. */
export function cliRunning(tool, id, account, opts = {}) {
  if (!CLI_TOOLS.includes(tool)) throw new Error('no such tool');
  if (!CLI_ID.test(String(id))) throw new Error('bad session id');
  if (account !== null && account !== undefined && (typeof account !== 'string' || !ACCOUNT_NAME.test(account))) throw new Error('no such account');
  if (tool === 'gemini') return { running: false, checked: false };
  const home = cliHomes(tool, opts).find((h) => h.account === (account ?? null));
  if (!home) throw new Error('no such account');
  const dirs = [];
  for (const [, cid, , extra] of cliCandidates(tool, home.store, opts)) if (cid === id) { try { dirs.push(fs.realpathSync(extra.dir)); } catch { /* gone */ } }
  if (!dirs.length) return { running: false };
  const procDir = opts.procDir ?? '/proc', uid = opts.uid ?? process.getuid();
  const mine = new Set();
  try { for (const n of fs.readdirSync(CHILDREN)) mine.add(n); } catch { /* none */ }
  let pids = [];
  try { pids = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return { running: false, checked: false }; }
  let budget = 262144;
  for (const n of pids.slice(0, 16384)) {
    if (mine.has(n) || Number(n) === process.pid) continue;
    try { if (fs.statSync(path.join(procDir, n)).uid !== uid) continue; } catch { continue; }
    let fds = [];
    try { fds = fs.readdirSync(path.join(procDir, n, 'fd')).slice(0, 4096); } catch { continue; }
    for (const f of fds) {
      if (--budget < 0) return { running: false };
      let to;
      try { to = fs.readlinkSync(path.join(procDir, n, 'fd', f)); } catch { continue; }
      if (!to.startsWith('/')) continue;
      let real = to;
      try { real = fs.realpathSync(to); } catch { /* (deleted: "… (deleted)": not the file) */ }
      if (dirs.some((d) => to.startsWith(`${d}/`) || real.startsWith(`${d}/`))) return { running: true, pid: Number(n) };
    }
  }
  return { running: false };
}

// One transcript's entries (the SDK's SessionStore.load shape): no symlink, at most its last 3 MiB. cwd: the session's
// working folder (its store folder; none: the workspace's)
export function sessionsLoad(id, cwd, store) {
  const file = transcriptFile(id, cwd, { any: true, store });
  if (!file) return { entries: null };
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return { entries: null }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { entries: null };
    const n = Math.min(st.size, MAX_TRANSCRIPT);
    return { entries: lines(readSlice(fd, st.size - n, n)), truncated: st.size > n };
  } finally { fs.closeSync(fd); }
}

// A title for a session (what /rename writes): one custom-title line appended (O_APPEND: a single small write, so
// it never interleaves with Claude Code's own lines).
export function sessionsTitle(id, title, cwd, store) {
  const file = transcriptFile(id, cwd, { store });
  if (typeof title !== 'string' || !/^[^\x00-\x1f\x7f]{1,200}$/u.test(title)) throw new Error('bad title');
  if (!file) throw new Error('no such session');
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a transcript');
    const lastByte = st.size ? readSlice(fd, st.size - 1, 1)[0] : 10;
    const line = JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id }) + '\n';
    fs.writeSync(fd, lastByte === 10 ? line : `\n${line}`);
  } finally { fs.closeSync(fd); }
  return { ok: true };
}

// sessions.delete {id, cwd, store}: a session's transcript (<id>.jsonl, a regular file: never through a link) and its own
// folder of subagents' and tool results' files (<id>/, a real folder) leave the store. Nothing else: the files a session
// changed in a project stay as they are. The code container asks only after its own checks (no turn running, not
// running in the terminal) and a confirmed request; it refuses a session it does not list.
export function sessionsDelete(id, cwd, store) {
  const file = transcriptFile(id, cwd, { store });
  if (!file) throw new Error('no such session');
  let st;
  try { st = fs.lstatSync(file); } catch { throw new Error('no such session'); }
  if (!st.isFile()) throw new Error('not a transcript');
  fs.unlinkSync(file);
  const dir = file.slice(0, -'.jsonl'.length);
  let sub = false;
  try { if (fs.lstatSync(dir).isDirectory()) { fs.rmSync(dir, { recursive: true, force: true }); sub = true; } } catch { /* none */ }
  return { ok: true, folder: sub };
}

// --- sessions.import / sessions.export: a transcript copied into this sandbox's store by the code container (a session
// --- of Claude Code or devos-claude on the computer, which you picked and checked on the Code page; or Continue in
// --- this project: a fork written into another project's folder), and one read whole for that fork. The code container
// --- decides what the copy says; here only where it goes: the store folder of a working folder the sandbox has (a top
// --- or a folder in one), never through a link, a checked id, at most 32 MiB in all, a temporary file renamed (linked,
// --- for a new one: never over another), and never an id another folder of the store has (Claude Code's --resume
// --- searches every folder and finds none when two hold it) ---
export const IMPORT_MAX = 32 << 20, IMPORT_PARTS = 512;
const IMPORT_PART = /^(subagents|tool-results)\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;
// realDir(p): p is a folder itself (lstat: never a link to one); made (mode 700) when missing and make is set
function realDir(p, make = false) {
  try {
    const st = fs.lstatSync(p);
    if (!st.isDirectory()) throw new Error('a folder on its way is a link');
    return;
  } catch (e) {
    if (e.code !== 'ENOENT' || !make) throw e.code === 'ENOENT' ? new Error('ENOENT') : e;
  }
  fs.mkdirSync(p, { mode: 0o700 });
  if (!fs.lstatSync(p).isDirectory()) throw new Error('a folder on its way is a link');
}
// fileSha256(p) -> the SHA-256 of a regular file (never through a link), or null when it is not there
function fileSha256(p) {
  let fd;
  try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error('not a transcript');
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > 2 * IMPORT_MAX) throw new Error('not a transcript');
    const h = crypto.createHash('sha256');
    for (let pos = 0; pos < st.size;) {
      const b = readSlice(fd, pos, Math.min(1 << 20, st.size - pos));
      if (!b.length) break;
      h.update(b); pos += b.length;
    }
    return h.digest('hex');
  } finally { fs.closeSync(fd); }
}
// elsewhere(id, here) -> another store folder that holds <id>.jsonl
function elsewhere(id, here) {
  let names = [];
  try { names = fs.readdirSync(PROJECTS(), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return null; }
  return names.find((n) => n !== here && (() => { try { fs.lstatSync(path.join(PROJECTS(), n, `${id}.jsonl`)); return true; } catch { return false; } })()) ?? null;
}
/** sessions.import: OPEN {id, cwd, parts: [{part: 'main' | 'subagents/<name>' | 'tool-results/<name>', size}],
 *  replace: the SHA-256 the transcript there must have to be replaced (re-importing a copy not continued here) | null},
 *  then STDIN frames with the parts' bytes in that order, then STDIN_END. -> a writer ({chunk, end, abort}) */
export function sessionsImportBegin(req) {
  if (!UUID.test(String(req.id))) throw new Error('bad session id');
  if (!cwdOk(req.cwd)) throw new Error('bad session folder');
  if (!isDirHere(req.cwd)) throw new Error("the session's folder is not in the workspace any more");
  const list = Array.isArray(req.parts) ? req.parts : [];
  if (!list.length || list.length > IMPORT_PARTS + 1 || list[0]?.part !== 'main') throw new Error('bad data');
  let total = 0;
  const seen = new Set();
  for (const p of list) {
    if (!p || typeof p !== 'object' || !Number.isInteger(p.size) || p.size < 0) throw new Error('bad size');
    if (p !== list[0] && (!IMPORT_PART.test(String(p.part)) || seen.has(p.part))) throw new Error('bad data');
    seen.add(p.part);
    total += p.size;
  }
  if (total > IMPORT_MAX) throw new Error('that session is too large to copy (more than 32 MiB)');
  const replace = req.replace === null || req.replace === undefined ? null : String(req.replace);
  if (replace !== null && !SHA256.test(replace)) throw new Error('bad data');
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  realDir(CONFIG_DIR);
  realDir(PROJECTS(), true);
  const name = encodeCwd(req.cwd), dir = path.join(PROJECTS(), name);
  realDir(dir, true);
  if (elsewhere(req.id, name)) throw new Error('that session id is in another folder of the sandbox already');
  const final = path.join(dir, `${req.id}.jsonl`);
  const now = fileSha256(final);
  if (now !== null && replace === null) throw new Error('that session is in the sandbox already');
  if (now !== null && now !== replace) throw new Error('that session changed in the sandbox since it was copied');
  if (now === null && replace !== null) throw new Error('that session is not in the sandbox (any more)');
  const tmp = path.join(dir, `.bn-import-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(tmp, { mode: 0o700 });
  let i = 0, got = 0, fd = null;
  const files = list.map((p, k) => ({ ...p, tmp: path.join(tmp, `p${k}`) }));
  const openNext = () => {
    while (i < files.length) {
      if (fd === null) fd = fs.openSync(files[i].tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      if (got < files[i].size) return;
      fs.closeSync(fd); fd = null; got = 0; i++;
    }
  };
  const abort = () => {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } fd = null; }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* gone */ }
  };
  openNext();
  return {
    abort,
    chunk(b) {
      let at = 0;
      while (at < b.length) {
        if (i >= files.length) throw new Error('more bytes than announced');
        const n = Math.min(b.length - at, files[i].size - got);
        fs.writeSync(fd, b, at, n); got += n; at += n;
        openNext();
      }
    },
    end() {
      try {
        openNext();
        if (i < files.length) throw new Error('fewer bytes than announced');
        // every file is here, in the temporary folder. Where the files beside it go (<id>/subagents/…,
        // <id>/tool-results/…) is checked first — no link on the way, no folder where a file goes — without changing
        // anything; then the transcript itself (refused: nothing of the copy goes in); only then the files beside it
        const dests = files.slice(1).map((f) => { const [sub, base] = f.part.split('/'); return { f, sub, dest: path.join(dir, req.id, sub, base) }; });
        const there = (p) => { try { if (!fs.lstatSync(p).isDirectory()) throw new Error('a folder on its way is a link'); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
        if (dests.length && there(path.join(dir, req.id))) {
          for (const d of dests) {
            if (!there(path.join(dir, req.id, d.sub))) continue;
            try { if (!fs.lstatSync(d.dest).isFile()) throw new Error('a folder is there now'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
          }
        }
        if (replace === null) fs.linkSync(files[0].tmp, final);   // (never over one that came meanwhile)
        else {
          if (fileSha256(final) !== replace) throw new Error('that session changed in the sandbox since it was copied');
          fs.renameSync(files[0].tmp, final);
        }
        for (const d of dests) {
          realDir(path.join(dir, req.id), true);
          realDir(path.join(dir, req.id, d.sub), true);
          try { if (!fs.lstatSync(d.dest).isFile()) throw new Error('a folder is there now'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
          fs.renameSync(d.f.tmp, d.dest);
        }
        return { ok: true, size: files[0].size, parts: files.length - 1, replaced: replace !== null };
      } catch (e) {
        if (e.code === 'EEXIST') throw new Error('that session is in the sandbox already');
        throw e;
      } finally { abort(); }
    },
  };
}
/** sessions.export: a session's whole transcript (never through a link, at most 32 MiB) as STDOUT frames, then RESULT
 *  {size, sha256} — read for Continue in this project (the code container forks it into another project's folder) */
export function sessionsExport(send, id, cwd) {
  const file = transcriptFile(id, cwd, { any: true });
  if (!file) throw new Error('no such session');
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { throw new Error('no such session'); }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a transcript');
    if (st.size > IMPORT_MAX) throw new Error('that session is too large to copy (more than 32 MiB)');
    const h = crypto.createHash('sha256');
    let pos = 0;
    while (pos < st.size) {
      const b = readSlice(fd, pos, Math.min(1 << 20, st.size - pos));
      if (!b.length) break;
      h.update(b); send(T.STDOUT, b); pos += b.length;
    }
    return { size: pos, sha256: h.digest('hex') };
  } finally { fs.closeSync(fd); }
}

// --- setup.read / setup.write / setup.git / setup.which / setup.trash: Bring your setup — items of your Claude Code setup on the
// --- computer (read there, checked and shown on the Code page) copied into this sandbox's own configuration. The code
// --- container decides what a copy says; here only where it goes: a fixed set of destinations in ~/.claude (CLAUDE.md,
// --- settings.json, keybindings.json, agents/, commands/, output-styles/ and skills/<name>/), never through a link, only
// --- while the destination is still as the page showed it (its SHA-256, or a folder's digest), a temporary file or
// --- folder renamed into place — what it replaces moved to ~/.claude/.devos-ade-trash/ first, never deleted; the
// --- sandbox's Git name and email (git config --file ~/.gitconfig, only while they are as shown); and which programs the
// --- sandbox has (a name looked up in PATH, a path looked at: nothing is ever run). MCP servers go through the `cli`
// --- op (claude mcp add-json); plugins through Claude Code's own install. ---
const SETUP_PLAIN = '[A-Za-z0-9][A-Za-z0-9._-]{0,99}';
export const SETUP_DEST = new RegExp(`^(CLAUDE\\.md|settings\\.json|keybindings\\.json|(agents|commands)/(${SETUP_PLAIN}/){0,3}${SETUP_PLAIN}\\.md|output-styles/${SETUP_PLAIN}\\.md|skills/${SETUP_PLAIN})$`);
const SETUP_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;
export const SETUP_LIMITS = Object.freeze({ file: 1 << 20, dirFiles: 300, dirBytes: 8 << 20, depth: 8, dests: 20, which: 50, global: 32 << 20, servers: 200 });
const SETUP_TMP = () => path.join(CONFIG_DIR, '.devos-ade-tmp');
const SETUP_TRASH = () => path.join(CONFIG_DIR, '.devos-ade-trash');
// the sandbox's global Claude Code configuration (its MCP servers of user scope): as Claude Code finds it
const GLOBAL_CONFIG = () => (process.env.CLAUDE_CONFIG_DIR ? path.join(CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json'));
const isSkillDest = (d) => d.startsWith('skills/');
// setupPath(dest, make) -> the destination's absolute path, every folder on the way a real folder (made, mode 755, when
// make is set and it is missing); throws when one is a link or not a folder
function setupPath(dest, make = false) {
  if (typeof dest !== 'string' || !SETUP_DEST.test(dest)) throw new Error('not a destination of the setup');
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  realDir(CONFIG_DIR);
  const parts = dest.split('/');
  let d = CONFIG_DIR;
  for (const p of parts.slice(0, -1)) {
    d = path.join(d, p);
    try { realDir(d, make); } catch (e) { if (e.message === 'ENOENT') return null; throw e; }
  }
  return path.join(d, parts[parts.length - 1]);
}
// setupTree(dir) -> {files: [{path, sha256, size, exec}], other, digest} of a folder (never through a link: a link or
// anything not a file or folder is counted in other — and changes the digest)
export function setupTree(dir) {
  const files = [];
  let other = 0, bytes = 0;
  const walk = (d, prefix, level) => {
    let es = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { other++; return; }
    for (const e of es.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory() && level + 1 < SETUP_LIMITS.depth + 2 && files.length < 2 * SETUP_LIMITS.dirFiles) { walk(path.join(d, e.name), rel, level + 1); continue; }
      if (!e.isFile() || files.length >= 2 * SETUP_LIMITS.dirFiles || bytes > 4 * SETUP_LIMITS.dirBytes) { other++; continue; }
      const b = readRegular(path.join(d, e.name), 4 * SETUP_LIMITS.dirBytes);
      if (!b) { other++; continue; }
      let st = null;
      try { st = fs.lstatSync(path.join(d, e.name)); } catch { /* gone */ }
      files.push({ path: rel, sha256: sha256(b), size: b.length, exec: Boolean(st && (st.mode & 0o111)) });
      bytes += b.length;
    }
  };
  walk(dir, '', 0);
  const digest = sha256(`${files.map((f) => `${f.path}\0${f.sha256}\0${f.exec ? 1 : 0}`).join('\n')}\n${other}`);
  return { files, other, digest };
}
// setupState(dest) -> {dest, exists, type, sha256 | digest, size, text?, files?} of a destination as it is now
function setupState(dest, { text = true } = {}) {
  const abs = setupPath(dest);
  if (abs === null) return { dest, exists: false };
  let st;
  try { st = fs.lstatSync(abs); } catch (e) { if (e.code === 'ENOENT') return { dest, exists: false }; throw e; }
  if (isSkillDest(dest)) {
    if (!st.isDirectory()) return { dest, exists: true, type: 'other', digest: 'other' };
    const t = setupTree(abs);
    return { dest, exists: true, type: 'dir', digest: t.digest, files: t.files, other: t.other };
  }
  if (!st.isFile()) return { dest, exists: true, type: 'other', sha256: 'other' };
  const b = readRegular(abs, SETUP_LIMITS.file);
  if (!b) return { dest, exists: true, type: 'file', sha256: 'too-large', size: st.size };
  const out = { dest, exists: true, type: 'file', sha256: sha256(b), size: b.length, mode: st.mode & 0o777 };
  if (text) { const s = b.toString('utf8'); if (Buffer.from(s, 'utf8').equals(b)) out.text = s; }
  return out;
}
/** setup.read {dests, mcp, git} -> {items: [state of each destination], mcp: {servers} (the sandbox's user scope),
 *  git: {name, email} (the sandbox's own ~/.gitconfig)} */
export function setupRead(req) {
  const dests = Array.isArray(req?.dests) ? req.dests : [];
  if (dests.length > SETUP_LIMITS.dests || !dests.every((d) => typeof d === 'string' && SETUP_DEST.test(d))) throw new Error('not a destination of the setup');
  const out = { items: [...new Set(dests)].map((d) => setupState(d)) };
  if (req.mcp === true) {
    const b = readRegular(GLOBAL_CONFIG(), SETUP_LIMITS.global);
    let j = null;
    try { j = b ? JSON.parse(b.toString('utf8')) : {}; } catch { j = null; }
    const servers = {};
    const list = j && typeof j === 'object' && j.mcpServers && typeof j.mcpServers === 'object' && !Array.isArray(j.mcpServers) ? j.mcpServers : {};
    for (const [k, v] of Object.entries(list).slice(0, SETUP_LIMITS.servers)) {
      if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(k) && v && typeof v === 'object' && JSON.stringify(v).length <= 64 << 10) servers[k] = v;
    }
    out.mcp = j === null ? { error: 'not valid JSON' } : { servers };
  }
  if (req.git === true) out.git = sandboxIdentity();
  return out;
}
/** setup.write: OPEN {dest, if: SHA-256 (a file) | digest (a skill's folder) | 'absent', size, exec (a file) | files:
 *  [{path, size, exec}] (a folder)}, then STDIN frames with the bytes in that order, then STDIN_END -> {ok, trashed} */
export function setupWriteBegin(req) {
  const dest = req?.dest;
  const dir = typeof dest === 'string' && isSkillDest(dest);
  const want = req?.if;
  if (typeof want !== 'string' || !(want === 'absent' || /^[0-9a-f]{64}$/.test(want))) throw new Error('bad if');
  let list;
  if (dir) {
    list = Array.isArray(req.files) ? req.files : [];
    if (!list.length || list.length > SETUP_LIMITS.dirFiles) throw new Error('bad files');
    let total = 0;
    const seen = new Set();
    for (const f of list) {
      const parts = typeof f?.path === 'string' ? f.path.split('/') : [];
      if (!parts.length || parts.length > SETUP_LIMITS.depth || !parts.every((p) => SETUP_PART.test(p)) || seen.has(f.path) || !Number.isInteger(f.size) || f.size < 0) throw new Error('bad files');
      // (a file and a folder of the same name: refused)
      for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join('/'))) throw new Error('bad files');
      seen.add(f.path); total += f.size;
    }
    if ([...seen].some((p) => [...seen].some((q) => q.startsWith(`${p}/`)))) throw new Error('bad files');
    if (!list.some((f) => f.path === 'SKILL.md')) throw new Error('a skill needs its SKILL.md');
    if (total > SETUP_LIMITS.dirBytes) throw new Error('too large');
  } else {
    if (!Number.isInteger(req?.size) || req.size < 0 || req.size > SETUP_LIMITS.file) throw new Error('bad size');
    list = [{ path: '', size: req.size, exec: false }];
  }
  const final = setupPath(dest, true);
  realDir(SETUP_TMP(), true);
  const tmp = path.join(SETUP_TMP(), `w-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(tmp, { mode: 0o700 });
  const files = list.map((f, k) => ({ ...f, tmp: dir ? path.join(tmp, 'd', ...f.path.split('/')) : path.join(tmp, `f${k}`) }));
  if (dir) fs.mkdirSync(path.join(tmp, 'd'), { mode: 0o755 });
  let i = 0, got = 0, fd = null;
  const openNext = () => {
    while (i < files.length) {
      if (fd === null) {
        fs.mkdirSync(path.dirname(files[i].tmp), { recursive: true, mode: 0o755 });
        fd = fs.openSync(files[i].tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, files[i].exec ? 0o755 : 0o644);
      }
      if (got < files[i].size) return;
      fs.fchmodSync(fd, files[i].exec ? 0o755 : 0o644);
      fs.closeSync(fd); fd = null; got = 0; i++;
    }
  };
  const abort = () => {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } fd = null; }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* gone */ }
  };
  openNext();
  return {
    abort,
    chunk(b) {
      let at = 0;
      while (at < b.length) {
        if (i >= files.length) throw new Error('more bytes than announced');
        const n = Math.min(b.length - at, files[i].size - got);
        fs.writeSync(fd, b, at, n); got += n; at += n;
        openNext();
      }
    },
    end() {
      try {
        openNext();
        if (i < files.length) throw new Error('fewer bytes than announced');
        // (the destination as the page saw it — else nothing changes)
        const now = setupState(dest, { text: false });
        const have = !now.exists ? 'absent' : dir ? now.digest : now.sha256;
        if (have !== want) throw new Error('changed in the sandbox since you checked: check it again');
        let trashed = null;
        if (now.exists) {
          realDir(SETUP_TRASH(), true);
          const box = path.join(SETUP_TRASH(), `setup-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`);
          fs.mkdirSync(box, { mode: 0o700 });
          const to = path.join(box, dest.replace(/\//g, '__'));
          // (a file: linked into the trash, then replaced at once by the rename; a folder: moved there, then the new one in)
          if (dir) fs.renameSync(final, to); else fs.linkSync(final, to);
          trashed = path.relative(CONFIG_DIR, to);
        }
        if (dir) fs.renameSync(path.join(tmp, 'd'), final);
        else {
          if (now.exists && Number.isInteger(now.mode)) fs.chmodSync(files[0].tmp, now.mode & 0o666);
          fs.renameSync(files[0].tmp, final);
        }
        return { ok: true, dest, trashed };
      } finally { abort(); }
    },
  };
}
/** setup.trash {mcp: NAME} -> {ok, trashed}: the sandbox's own definition of an MCP server of user scope, read here from
 *  its ~/.claude.json (never one the caller sends), written into ~/.claude/.devos-ade-trash/setup-<time>-<random>/
 *  mcp__NAME.json (mode 600) before a copy replaces it; trashed null when there is none */
export function setupTrash(req) {
  const name = req?.mcp;
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) throw new Error('bad name');
  const b = readRegular(GLOBAL_CONFIG(), SETUP_LIMITS.global);
  let j = null;
  try { j = b ? JSON.parse(b.toString('utf8')) : null; } catch { j = null; }
  const list = j && typeof j === 'object' && j.mcpServers && typeof j.mcpServers === 'object' && !Array.isArray(j.mcpServers) ? j.mcpServers : null;
  const v = list && Object.hasOwn(list, name) && list[name] && typeof list[name] === 'object' ? list[name] : null;
  if (!v) return { ok: true, trashed: null };
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  realDir(CONFIG_DIR);
  realDir(SETUP_TRASH(), true);
  const box = path.join(SETUP_TRASH(), `setup-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(box, { mode: 0o700 });
  const to = path.join(box, `mcp__${name}.json`);
  fs.writeFileSync(to, `${JSON.stringify({ mcpServers: { [name]: v } }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return { ok: true, trashed: path.relative(CONFIG_DIR, to) };
}
/** setup.git {name, email, if: {name, email} | null} — the sandbox's own ~/.gitconfig [user] (git config --file, nothing
 *  else of it changed), only while the sandbox's name and email are what the page showed */
export async function setupGit(req, { git = GIT } = {}) {
  const ok = (v) => identName(v) && !v.startsWith('-');
  const okEmail = (v) => identEmail(v) && !v.startsWith('-');
  if (!ok(req?.name) || !okEmail(req?.email)) throw new Error('a name and an email, please');
  const cur = sandboxIdentity();
  const was = req.if && typeof req.if === 'object' ? req.if : {};
  if ((cur.name ?? null) !== (was.name ?? null) || (cur.email ?? null) !== (was.email ?? null)) throw new Error('changed in the sandbox since you checked: check it again');
  const file = path.join(os.homedir(), '.gitconfig');
  try { if (!fs.lstatSync(file).isFile()) throw new Error('~/.gitconfig is not a regular file: change it in the terminal'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const [k, v] of [['user.name', req.name], ['user.email', req.email]]) {
    const r = await runCapped(git, ['config', '--file', file, k, v], { cwd: os.homedir(), env: gitEnv(), timeoutMs: 15000, maxOut: 4096 });
    if (r.code !== 0) throw new Error('git config failed');
  }
  return { ok: true, ...sandboxIdentity() };
}
/** setup.which {names} -> {found: {name: true|false}}: whether each program is here — a plain name looked up in PATH, a
 *  path (or ~/…, the sandbox's own home) looked at; never run */
export function setupWhich(req) {
  const names = Array.isArray(req?.names) ? req.names : [];
  if (names.length > SETUP_LIMITS.which) throw new Error('too many names');
  const dirs = String(process.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').filter((d) => d.startsWith('/')).slice(0, 40);
  const exe = (p) => { try { const st = fs.statSync(p); return st.isFile() && (st.mode & 0o111) !== 0; } catch { return false; } };
  const found = {};
  for (const n of names) {
    if (typeof n !== 'string' || n.length > 1024 || /[\x00-\x1f\x7f]/.test(n)) throw new Error('bad name');
    if (/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(n)) found[n] = dirs.some((d) => exe(path.join(d, n)));
    else if (n.startsWith('/') && path.posix.normalize(n) === n) found[n] = exe(n);
    else if (n.startsWith('~/') && path.posix.normalize(n) === n && !n.includes('/../')) found[n] = exe(path.join(os.homedir(), n.slice(2)));
    else throw new Error('bad name');
  }
  return { found };
}

// --- files under /workspace ---
function fsList(p, root = WS_ROOT) {
  const real = existing(p ?? '', root);
  const all = fs.readdirSync(real, { withFileTypes: true });
  const entries = all.slice(0, MAX_LIST).map((d) => {
    let size = 0, mtimeMs = 0;
    try { const st = fs.lstatSync(path.join(real, d.name)); size = st.size; mtimeMs = st.mtimeMs; } catch { /* gone */ }
    return { name: d.name, type: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : d.isSymbolicLink() ? 'symlink' : 'other', size, mtimeMs };
  });
  return { path: rel(real, root), entries, truncated: all.length > MAX_LIST };
}

// (never a top or the root itself: those are the project's, not an entry of it)
const notTop = (real, root) => real && !TOPS.includes(real) && real !== root.abs;
function fsMkdir(p, root = WS_ROOT) {
  const real = confine(p, { mustExist: false, root });
  if (!notTop(real, root)) throw new Error('not in the workspace');
  fs.mkdirSync(real, { mode: 0o755 });
  return { path: rel(real, root) };
}

function fsRename(from, to, root = WS_ROOT) {
  const a = existing(from, root), b = confine(to, { mustExist: false, root });
  if (!notTop(a, root) || !notTop(b, root)) throw new Error('not in the workspace');
  if (fs.existsSync(b)) throw new Error('that name exists already');
  fs.renameSync(a, b);
  return { path: rel(b, root) };
}

// delete: into the root's trash, <root>/.devos-ade-trash/<time>-<random>/<name> (an entry outside the root, through a
// link: the workspace's) — nothing is removed for good here. ifMtimeMs: only while the entry's modification time is
// still that (the Review pane's Undo of a new file)
function fsDelete(p, ifMtimeMs, root = WS_ROOT) {
  const real = existing(p, root);
  const trash = trashFor(real, root);
  if (!notTop(real, root) || real === trash || TOPS.some((t) => real === path.join(t, TRASH))) throw new Error('not in the workspace');
  if (ifMtimeMs !== undefined && ifMtimeMs !== null && fs.lstatSync(real).mtimeMs !== ifMtimeMs) throw new Error('changed on disk since it was opened');
  // (git, and whatever honours .gitignore, leaves the trash alone)
  const dest = path.join(newTrashDir(trash), path.basename(real));
  fs.renameSync(real, dest);
  return { trash: rel(dest, root) };
}

// fs.read: STDOUT frames with the file's first `max` bytes, then RESULT {size, mtimeMs, truncated}. Regular files
// only; O_NONBLOCK so a FIFO cannot hang it.
function fsRead(send, p, max, root = WS_ROOT) {
  const real = existing(p, root);
  const limit = Number.isInteger(max) && max >= 0 ? Math.min(max, MAX_READ) : 2 << 20;
  const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a file');
    let pos = 0;
    const want = Math.min(st.size, limit);
    while (pos < want) {
      const b = readSlice(fd, pos, Math.min(1 << 20, want - pos));
      if (!b.length) break;
      send(T.STDOUT, b); pos += b.length;
    }
    return { size: st.size, mtimeMs: st.mtimeMs, truncated: st.size > pos };
  } finally { fs.closeSync(fd); }
}

// fs.write: OPEN {path, size, ifMtimeMs?, mode: replace|create|unique, root?}, then STDIN frames with exactly `size`
// bytes, then STDIN_END. Written to a temporary file beside it, then renamed into place: the editor's "changed on disk"
// check (ifMtimeMs) happens just before. "unique" (uploads) picks a free name: a.txt, a-1.txt, a-2.txt …
function fsWriteBegin(req, root = WS_ROOT) {
  const size = req.size;
  if (!Number.isInteger(size) || size < 0 || size > MAX_WRITE) throw new Error('bad size');
  const mode = ['replace', 'create', 'unique'].includes(req.mode) ? req.mode : 'replace';
  const real = confine(req.path, { mustExist: false, root });
  if (!notTop(real, root) || path.basename(real).startsWith('.bn-upload-')) throw new Error('not in the workspace');
  const tmp = path.join(path.dirname(real), `.bn-upload-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  return { real, tmp, fd, size, got: 0, mode, ifMtimeMs: req.ifMtimeMs, root };
}
function fsWriteChunk(w, chunk) {
  if (w.got + chunk.length > w.size) throw new Error('more bytes than announced');
  fs.writeSync(w.fd, chunk); w.got += chunk.length;
}
function fsWriteEnd(w) {
  try {
    if (w.got !== w.size) throw new Error('fewer bytes than announced');
    let dest = w.real;
    if (w.mode === 'unique') {
      const ext = path.extname(dest), stem = dest.slice(0, dest.length - ext.length);
      for (let i = 1; fs.existsSync(dest); i++) { if (i > 999) throw new Error('no free name'); dest = `${stem}-${i}${ext}`; }
    } else if (w.mode === 'create' && fs.existsSync(dest)) throw new Error('that name exists already');
    let cur = null;
    try { cur = fs.statSync(dest); } catch { /* new */ }
    if (w.ifMtimeMs !== undefined && w.ifMtimeMs !== null && (cur ? cur.mtimeMs : null) !== w.ifMtimeMs) throw new Error('changed on disk since it was opened');
    // a file that is replaced keeps its mode (an executable script stays executable)
    if (cur && cur.isFile()) fs.fchmodSync(w.fd, cur.mode & 0o7777);
    fs.closeSync(w.fd); w.fd = null;
    if (!w.fixed && !inside(dest)) throw new Error('not in the workspace');
    fs.renameSync(w.tmp, dest);
    const st = fs.statSync(dest);
    return { path: w.fixed ? w.display : rel(dest, w.root ?? WS_ROOT), size: st.size, mtimeMs: st.mtimeMs };
  } catch (e) {
    if (w.fd !== null) { try { fs.closeSync(w.fd); } catch { /* closed */ } w.fd = null; }
    try { fs.unlinkSync(w.tmp); } catch { /* gone */ }
    throw e;
  }
}
// --- your user memory (~/.claude/CLAUDE.md in the sandbox): one fixed file, never a link, at most MAX_MEMORY ---
const MAX_MEMORY = 1 << 20;
const MEMORY_FILE = () => path.join(CONFIG_DIR, 'CLAUDE.md');
function memoryRead(send) {
  let fd;
  try { fd = fs.openSync(MEMORY_FILE(), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW); } catch (e) {
    if (e.code === 'ENOENT') return { path: '~/.claude/CLAUDE.md', exists: false };
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a file');
    const b = readSlice(fd, 0, Math.min(st.size, MAX_MEMORY));
    if (b.length) send(T.STDOUT, b);
    return { path: '~/.claude/CLAUDE.md', exists: true, size: st.size, mtimeMs: st.mtimeMs, truncated: st.size > b.length };
  } finally { fs.closeSync(fd); }
}
function memoryWriteBegin(req) {
  const size = req.size;
  if (!Number.isInteger(size) || size < 0 || size > MAX_MEMORY) throw new Error('bad size');
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const real = MEMORY_FILE();
  try { if (fs.lstatSync(real).isSymbolicLink()) throw new Error('not a file'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const tmp = path.join(CONFIG_DIR, `.bn-upload-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  return { real, tmp, fd, size, got: 0, mode: 'replace', ifMtimeMs: req.ifMtimeMs, fixed: true, display: '~/.claude/CLAUDE.md' };
}

// --- fs.find: paths under the root whose relative path contains q (case-insensitive) — a bounded walk that never
// --- follows links and skips .git, the trash, dependencies and build output (node_modules, .venv, venv, __pycache__,
// --- dist, build, target, .next, .cache)
const FIND_VISIT = 20000, FIND_DEPTH = 12;
const FIND_SKIP = new Set(['.git', TRASH, 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.cache']);
export function fsFind(q, limit, root = WS_ROOT) {
  const needle = typeof q === 'string' ? q.toLowerCase().slice(0, 200) : '';
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
  const paths = [];
  let visited = 0, truncated = false;
  const queue = [['', 0]];
  while (queue.length && paths.length < max) {
    const [dir, depth] = queue.shift();
    let entries;
    try { entries = fs.readdirSync(path.join(root.abs, dir), { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (++visited > FIND_VISIT) { truncated = true; queue.length = 0; break; }
      const relp = dir ? `${dir}/${e.name}` : e.name;
      const isDir = e.isDirectory();
      if (isDir && FIND_SKIP.has(e.name)) continue;
      if (!needle || relp.toLowerCase().includes(needle)) {
        paths.push(isDir ? `${relp}/` : relp);
        if (paths.length >= max) { truncated = true; break; }
      }
      if (isDir && depth + 1 < FIND_DEPTH) queue.push([relp, depth + 1]);
    }
  }
  return { paths, truncated };
}

// --- fs.zip: a project folder's files as a zip, streamed (STDOUT frames, then RESULT) — the page's "Export to Files".
// --- Which files: by default what git would keep (`git ls-files --cached --others --exclude-standard`: .gitignore
// --- respected, .git left out) in a git repository, else a bounded walk that skips .git, the trash and dependencies /
// --- build output (the fs.find list); never node_modules. include "all": every file but the trash (and .git); git: true
// --- adds the .git folder too. Regular files only (never a link followed), each opened O_NOFOLLOW, from the root's own
// --- folder and checked where the open landed (zipOpen: a folder swapped for a link meanwhile), so nothing outside it
// --- can be named. The whole list is stat'ed first: over `max` bytes (or ZIP_MAX_FILES files) is refused before a byte
// --- is sent, saying how big it is (dry: only that answer, no zip). Deflate (zlib) with data descriptors, one file at a
// --- time: memory is a few chunks, whatever the project's size.
export const ZIP_MAX_FILES = 50000;
export const ZIP_DEFAULT_MAX = 200 << 20, ZIP_HARD_MAX = 1 << 30;
const ZIP_WALK_DEPTH = 64;
const ZIP_PREFIX_SKIP = new Set([TRASH, 'node_modules']);
const dosTime = (ms) => {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const y = d.getFullYear();
  if (y < 1980) return { time: 0, date: (1 << 5) | 1 };
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
};
// zipList(root, {include, git, max}) -> {files: [{rel, size, mtimeMs, mode}], bytes, via: 'git'|'walk', skippedLinks,
// skippedOther}: throws 'too many files' past ZIP_MAX_FILES
export async function zipList(root, { include = 'default', git = false } = {}) {
  const all = include === 'all';
  const out = new Map();
  let skippedLinks = 0, skippedOther = 0, via = 'walk';
  const add = (rel) => {
    if (out.has(rel)) return;
    let st;
    try { st = fs.lstatSync(path.join(root.abs, rel)); } catch { return; }   // (listed by git, deleted since)
    if (st.isSymbolicLink()) { skippedLinks++; return; }
    if (!st.isFile()) { if (!st.isDirectory()) skippedOther++; return; }
    if (out.size >= ZIP_MAX_FILES) throw new Error(`too many files (more than ${ZIP_MAX_FILES}): leave out the dependency folders or export a smaller folder`);
    out.set(rel, { rel, size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o777 });
  };
  const gitFolder = isDirHere(path.join(root.abs, '.git'));
  if (!all && gitFolder) {
    const r = await runCapped(GIT, [...GIT_PRE, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root.abs,
      env: gitEnv([], {}, { ceiling: path.dirname(root.abs) }), timeoutMs: 20000, maxOut: 16 << 20 });
    if (!r.missing && !r.timedOut && !r.cut && r.code === 0) {
      via = 'git';
      for (const p of r.out.toString('utf8').split('\0')) {
        if (!p || !gitRel(p) || p.split('/').some((s) => ZIP_PREFIX_SKIP.has(s) || fold(s) === '.git')) continue;
        add(p);
      }
    }
  }
  if (via !== 'git') {
    const stack = [['', 0]];
    while (stack.length) {
      const [dir, depth] = stack.pop();
      let ents;
      try { ents = fs.readdirSync(path.join(root.abs, dir), { withFileTypes: true }); } catch { skippedOther++; continue; }
      for (const e of ents) {
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (e.name === TRASH || fold(e.name) === '.git' || (!all && FIND_SKIP.has(e.name))) continue;
          if (depth + 1 < ZIP_WALK_DEPTH) stack.push([rel, depth + 1]); else skippedOther++;
        } else add(rel);
      }
    }
  }
  if (git && gitFolder) {
    // (the repository's own folder: objects, refs, config — its history; links in it are left out like everywhere)
    const stack = ['.git'];
    while (stack.length) {
      const dir = stack.pop();
      let ents;
      try { ents = fs.readdirSync(path.join(root.abs, dir), { withFileTypes: true }); } catch { skippedOther++; continue; }
      for (const e of ents) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) stack.push(rel); else add(rel);
      }
    }
  }
  const files = [...out.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, bytes: files.reduce((n, f) => n + f.size, 0), via, skippedLinks, skippedOther };
}
const mib = (n) => `${(n / (1 << 20)).toFixed(1)} MiB`;
// zipOpen(root, rel, real) -> the open fd of rel, a regular file of root (real: root's realpath); 'link' when the way
// there is a link; null when it cannot be opened. The file itself is opened O_NOFOLLOW; a folder on the way swapped for
// a link since the list was made is caught where the open landed (/proc/self/fd). Without /proc (not Linux: the tests'
// Macs) each folder on the way is lstat'ed first instead.
const PROC_FD = fs.existsSync('/proc/self/fd');
export function zipOpen(root, rel, real) {
  if (!PROC_FD) {
    let p = root.abs;
    for (const seg of rel.split('/').slice(0, -1)) {
      p = path.join(p, seg);
      try { if (!fs.lstatSync(p).isDirectory()) return 'link'; } catch { return null; }
    }
  }
  let fd;
  try { fd = fs.openSync(path.join(root.abs, rel), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW); } catch (e) {
    return e.code === 'ELOOP' ? 'link' : null;
  }
  if (PROC_FD) {
    let at = null;
    try { at = fs.readlinkSync(`/proc/self/fd/${fd}`); } catch { /* below */ }
    if (at !== path.join(real, rel)) { fs.closeSync(fd); return 'link'; }
  }
  return fd;
}
// fsZip(send, drain, req, root) -> RESULT {files, bytes, via, skippedLinks, skippedOther, cap, over, zipBytes?}
// (send(type, payload) writes a frame; drain() -> a promise that resolves when more may be written (the reader keeps up);
// gone() -> the reader went away)
export async function fsZip(send, drain, req, root = WS_ROOT, gone = () => false) {
  const cap = Number.isInteger(req.max) && req.max > 0 ? Math.min(req.max, ZIP_HARD_MAX) : ZIP_DEFAULT_MAX;
  const include = req.include === 'all' ? 'all' : 'default';
  const l = await zipList(root, { include, git: req.git === true });
  const meta = { files: l.files.length, bytes: l.bytes, via: l.via, skippedLinks: l.skippedLinks, skippedOther: l.skippedOther, cap, over: l.bytes > cap };
  if (req.dry === true) return meta;
  if (meta.over) throw new Error(`too large: ${l.files.length} files, ${mib(l.bytes)} before compression; the limit is ${mib(cap)}. Leave out dependency and build folders (the default) or export a smaller folder`);
  let offset = 0;
  const out = (b) => { if (gone()) throw new Error('the connection ended'); send(T.STDOUT, b); offset += b.length; };
  const central = [];
  let real;
  try { real = fs.realpathSync(root.abs); } catch { throw new Error('the folder is gone'); }
  for (const f of l.files) {
    const fd = zipOpen(root, f.rel, real);
    if (fd === 'link') { meta.skippedLinks++; continue; }
    if (fd === null) { meta.skippedOther++; continue; }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) { meta.skippedOther++; continue; }
      const name = Buffer.from(f.rel, 'utf8');
      const { time, date } = dosTime(st.mtimeMs);
      const method = st.size === 0 ? 0 : 8;
      const start = offset;
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0808, 6); lh.writeUInt16LE(method, 8);
      lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12); lh.writeUInt16LE(name.length, 26);
      out(Buffer.concat([lh, name]));
      let crc = 0, usize = 0, csize = 0;
      if (method === 8) {
        const z = zlib.createDeflateRaw({ level: 6 });
        let broke = null;
        // (a reader that does not keep up pauses the compressor too: nothing piles up here)
        z.on('data', (c) => {
          try { csize += c.length; out(c); } catch (e) { broke = e; z.destroy(); return; }
          if (!gone()) { z.pause(); drain().then(() => z.resume(), () => z.resume()); }
        });
        const ended = new Promise((res, rej) => { z.on('end', res); z.on('error', rej); z.on('close', () => rej(broke || new Error('the compressor stopped'))); }).catch((e) => { throw broke || e; });
        ended.catch(() => {});
        while (usize < st.size) {
          const b = readSlice(fd, usize, Math.min(1 << 20, st.size - usize));
          if (!b.length) break;
          crc = zlib.crc32(b, crc); usize += b.length;
          if (broke || gone()) break;
          if (!z.write(b)) await Promise.race([once(z, 'drain'), ended]);
        }
        z.end();
        await ended;
      } else crc = 0;
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc >>> 0, 4); dd.writeUInt32LE(csize, 8); dd.writeUInt32LE(usize, 12);
      out(dd);
      central.push({ name, method, time, date, crc: crc >>> 0, csize, usize, start, mode: st.mode & 0o777 });
      await drain();
    } finally { fs.closeSync(fd); }
  }
  const cdStart = offset;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE((3 << 8) | 20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0808, 8); h.writeUInt16LE(c.method, 10);
    h.writeUInt16LE(c.time, 12); h.writeUInt16LE(c.date, 14); h.writeUInt32LE(c.crc, 16); h.writeUInt32LE(c.csize, 20); h.writeUInt32LE(c.usize, 24);
    h.writeUInt16LE(c.name.length, 28); h.writeUInt32LE(((0o100000 | c.mode) << 16) >>> 0, 38); h.writeUInt32LE(c.start, 42);
    out(Buffer.concat([h, c.name]));
  }
  const cdSize = offset - cdStart;
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length, 8); e.writeUInt16LE(central.length, 10); e.writeUInt32LE(cdSize, 12); e.writeUInt32LE(cdStart, 16);
  out(e);
  return { ...meta, files: central.length, zipBytes: offset };
}

// --- runCapped: a helper program (git, rg) with fixed arguments, no stdin (or `input`: these bytes, then EOF), a
// --- deadline and an output cap. Resolves {code, signal, out: Buffer, err: string, cut: the output went past maxOut
// --- (the program was killed), timedOut}. onData(chunk) may return false to stop it early (killed; `stopped`).
// --- fd3(stream): the program gets a 4th descriptor (a socket pair; its children inherit it) — a remote git
// --- operation's credential channel (gitNet). errTail: keep the last 8,000 characters of stderr (not the first 4,000).
// (each one's session, while it runs: bn-coded's own — Chat's sweep leaves it alone, sweepChat)
const helperSessions = new Set();
function runCapped(bin, args, { cwd = WORKSPACE, env, timeoutMs = 10000, maxOut = 1 << 20, onData, input, fd3, errTail = false } = {}) {
  return new Promise((resolve) => {
    let c;
    // (its own process group: a stop ends whatever it started too)
    try { c = spawn(bin, args, { cwd, env, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe', ...(fd3 ? ['pipe'] : [])], detached: true }); } catch (e) { resolve({ code: -1, signal: null, out: Buffer.alloc(0), err: e.code || e.message, missing: e.code === 'ENOENT' }); return; }
    const sid = c.pid;
    if (sid) helperSessions.add(sid);
    if (fd3 && c.stdio[3]) { c.stdio[3].on('error', () => {}); fd3(c.stdio[3]); }
    if (input) { c.stdin.on('error', () => {}); c.stdin.end(input); }
    const parts = [];
    let size = 0, err = '', cut = false, timedOut = false, stopped = false, done = false;
    const stop = () => {
      try { process.kill(-c.pid, 'SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch { /* gone */ } }
      // (a pipe some other process still holds open never closes: the answer does not wait for it)
      setTimeout(() => { c.stdout.destroy(); c.stderr.destroy(); c.stdio[3]?.destroy(); end(null, 'SIGKILL'); }, 2000).unref();
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    c.stdout.on('data', (d) => {
      if (cut || stopped) return;
      if (onData) { if (onData(d) === false) { stopped = true; stop(); } return; }
      if (size + d.length > maxOut) { parts.push(d.subarray(0, maxOut - size)); size = maxOut; cut = true; stop(); return; }
      parts.push(d); size += d.length;
    });
    c.stderr.on('data', (d) => { if (errTail) err = (err + d.toString('utf8')).slice(-8000); else if (err.length < 4000) err += d.toString('utf8'); });
    const end = (code, signal, extra = {}) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (sid) helperSessions.delete(sid);
      resolve({ code, signal, out: Buffer.concat(parts), err: errTail ? err : err.slice(0, 4000), cut, timedOut, stopped, ...extra });
    };
    c.on('error', (e) => end(-1, null, { err: e.code || e.message, missing: e.code === 'ENOENT' }));
    c.on('close', (code, signal) => end(code, signal));
  });
}
const firstFile = (list) => list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || list[0];

// --- subscriptions.status: which tools of your subscriptions are here and signed in — `subscriptions status --tsv`
// --- (terminal/bin/subscriptions: each tool's own status command, or its own file's presence, reduced to words). Its
// --- lines are checked here word by word: only these words leave (no version string, no account detail).
const SUBS_BIN = process.env.BN_SUBS_BIN_PATH || '/usr/local/bin/subscriptions';
export const SUBS_TOOLS = ['claude', 'codex', 'gemini', 'copilot', 'cursor', 'grok'];
const SUBS_LINE = /^(claude|codex|gemini|copilot|cursor|grok)\t(yes|no)\t(-|[0-9A-Za-z][0-9A-Za-z.+-]{0,39})\t(yes|no|unknown)\t(-|[a-z0-9.-]{1,30})\t(command|file|none)(?:\t(-|[a-z0-9][a-z0-9-]{0,19}))?$/;
// (another account's line: claude:work — its tool, name and whether it is signed in)
const SUBS_ACCOUNT = /^(claude|codex|gemini|copilot|cursor|grok):([a-z0-9][a-z0-9-]{0,19})\t(yes|no)\t(-|[0-9A-Za-z][0-9A-Za-z.+-]{0,39})\t(yes|no|unknown)\t(-|[a-z0-9.-]{1,30})\t(command|file|none)$/;
// parseSubsStatus(text) -> {tools: [{id, installed, signed}]}: one row per known tool, a tool without a valid line
// "unknown" (never signed in by default)
export function parseSubsStatus(text) {
  const seen = new Map(), more = new Map();
  for (const line of String(text).split('\n').slice(0, 100)) {
    const m = line.match(SUBS_LINE);
    if (m && !seen.has(m[1])) { seen.set(m[1], { id: m[1], installed: m[2] === 'yes', signed: m[2] === 'yes' ? m[4] : 'no', ...(m[7] && m[7] !== '-' ? { first: m[7] } : {}) }); continue; }
    const a = line.match(SUBS_ACCOUNT);
    if (a) {
      const l = more.get(a[1]) ?? [];
      if (l.length < 8 && !l.some((x) => x.name === a[2])) l.push({ name: a[2], signed: a[3] === 'yes' ? a[5] : 'no' });
      more.set(a[1], l);
    }
  }
  // (accounts: the other accounts of the tool, by name; first: the first account's name, when it has one)
  return { tools: SUBS_TOOLS.map((id) => ({ ...(seen.get(id) ?? { id, installed: false, signed: 'unknown' }), accounts: more.get(id) ?? [] })) };
}
export async function subscriptionsStatus({ bin = SUBS_BIN, timeoutMs = 60000 } = {}) {
  // (the system's programs only: never one of the same name a folder of the home puts first on PATH)
  const r = await runCapped(bin, ['status', '--tsv'], { cwd: os.homedir(), env: { ...agentEnv(), PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' }, timeoutMs, maxOut: 64 << 10 });
  if (r.missing) throw new Error('no subscriptions command in this sandbox');
  if (r.timedOut) throw new Error('the tools did not answer in time');
  return parseSubsStatus(r.out.toString('utf8'));
}

// --- git.diff: what changed in /workspace since its last commit, for the page's Review pane — `git` run read-only
// --- with fixed arguments, so that no program a repository's configuration names runs (a hostile repo: its
// --- .git/config, the files it includes, .gitattributes, .git/info/attributes). git runs programs from configuration
// --- for: core.fsmonitor (a hook program), diff.external and diff.<driver>.command (--no-ext-diff), textconv
// --- (--no-textconv), filter.<driver>.clean/smudge/process (run when a worktree file is compared: overridden to
// --- nothing, for every driver the configuration defines — listed first), a pager (--no-pager; no terminal anyway),
// --- hooks (none for these commands; core.hooksPath=/dev/null all the same), lazy fetches of a partial clone and any
// --- transport (GIT_NO_LAZY_FETCH, GIT_ALLOW_PROTOCOL naming no protocol, protocol.allow=never), submodules (not
// --- entered: --ignore-submodules=all). Overrides travel as GIT_CONFIG_COUNT/KEY/VALUE (no "=" parsing of a driver's
// --- name; they win over every configuration file). System and global configuration and attributes are not read, the
// --- environment is built here (no GIT_* from outside), the repository must be /workspace itself (not one around it:
// --- GIT_CEILING_DIRECTORIES), and every run has a deadline and an output cap. Untracked files are listed by git
// --- (.gitignore honoured) and read here (regular files, never through a link).
const GIT = process.env.BN_GIT_BIN || firstFile(['/usr/bin/git', '/usr/local/bin/git', '/bin/git']);
const RG = process.env.BN_RG_BIN || firstFile(['/usr/bin/rg', '/usr/local/bin/rg', '/bin/rg']);
const GIT_PATCH_MAX = 6 << 20, GIT_NAMES_MAX = 2000, GIT_UNTRACKED_TEXT = 256 << 10, GIT_UNTRACKED_TOTAL = 2 << 20, GIT_DRIVERS_MAX = 256;
// what the RESULT's two lists may take (their paths and fields): far below a frame (4 MiB) whatever the names' length
const GIT_LIST_BYTES = 1 << 20;
const GIT_DEADLINE = 20000;
// The git ops' fixed reasons (no repository, no answer): every one bn-coded sends, word for word — the code container
// shows these as they are (code/server/gitreasons.mjs keeps the same list; code/test checks the two are equal and that
// no reason here is written another way); any other reason carries git's own words (gitWhy), shown apart there.
export const GIT_REASONS = Object.freeze({
  missing: 'git is not installed in the sandbox',
  noAnswer: 'git did not answer in time',
  notRepo: 'not a git repository',
  notTop: 'that folder is not the top of a git repository',
  notWorkspace: 'the repository is not the workspace folder itself',
  notProject: 'the repository is not the project folder itself',
  noGitDir: 'git: no git folder',
  configNoAnswer: 'git config: no answer in time',
  configTooMuch: 'git config: too much configuration',
  tooManyDrivers: 'the repository defines too many diff or filter drivers to check',
  tooManyDriversOrHooks: 'the repository defines too many diff or filter drivers or hooks to check',
  badHead: 'git: an unexpected HEAD',
  statusNoAnswer: 'git status: no answer in time',
  diffNoAnswer: 'git diff: no answer in time',
  logNoAnswer: 'git log: no answer in time',
});
// the configuration every run gets (GIT_CONFIG_COUNT: above every file), before the per-driver overrides
export const GIT_CONFIG = [
  ['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['core.pager', 'cat'], ['core.quotePath', 'false'],
  ['core.attributesFile', '/dev/null'], ['core.excludesFile', '/dev/null'], ['diff.orderFile', '/dev/null'],
  ['core.untrackedCache', 'false'], ['core.sshCommand', 'false'], ['core.askPass', ''],
  ['diff.external', ''], ['diff.noprefix', 'false'], ['diff.mnemonicPrefix', 'false'], ['diff.relative', 'false'], ['diff.renames', 'false'],
  ['diff.submodule', 'short'], ['diff.ignoreSubmodules', 'all'], ['submodule.recurse', 'false'], ['color.ui', 'false'], ['credential.helper', ''],
  ['protocol.allow', 'never'], ['protocol.file.allow', 'never'], ['protocol.ext.allow', 'never'], ['protocol.ssh.allow', 'never'],
  ['protocol.git.allow', 'never'], ['protocol.http.allow', 'never'], ['protocol.https.allow', 'never'], ['uploadpack.packObjectsHook', ''],
];
// gitEnv(extra, more, {ceiling, add}) -> the whole environment of a git run: nothing inherited but a fixed PATH and HOME
// (`more`: the Git panel's commit identity, set here — never taken from outside; ceiling: the folder above the
// repository, where git stops looking for one; add: what a remote operation sets here itself — gitNetEnv)
export function gitEnv(extra = [], more = {}, { ceiling = path.dirname(WORKSPACE), add = {} } = {}) {
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin', HOME: os.homedir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'bn-none', GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1', GIT_PAGER: 'cat', PAGER: 'cat', GIT_ADVICE: '0',
    // ":" is git's own "no editor": it never starts one (the Git panel's commit takes its message on stdin)
    GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':',
    GIT_CEILING_DIRECTORIES: ceiling,
  };
  for (const [k, v] of Object.entries(add)) if (typeof v === 'string') env[k] = v;
  for (const [k, v] of Object.entries(more)) if (/^GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)$/.test(k) && typeof v === 'string') env[k] = v;
  const cfg = [...GIT_CONFIG, ...extra];
  env.GIT_CONFIG_COUNT = String(cfg.length);
  cfg.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}
// driverOverrides(text) -> the overrides that switch off every filter and diff driver `git config -z --get-regexp`
// listed ("key\nvalue\0" records), or null when there are more than GIT_DRIVERS_MAX of them
export function driverOverrides(text) {
  const names = { filter: new Set(), diff: new Set() };
  for (const rec of String(text).split('\0')) {
    const key = rec.split('\n')[0];
    const m = key.match(/^(filter|diff)\.([^\n]+)\.([A-Za-z0-9-]+)$/);
    if (m) names[m[1]].add(m[2]);
  }
  if (names.filter.size + names.diff.size > GIT_DRIVERS_MAX) return null;
  const out = [];
  for (const n of names.filter) out.push([`filter.${n}.clean`, ''], [`filter.${n}.smudge`, ''], [`filter.${n}.process`, ''], [`filter.${n}.required`, 'false']);
  for (const n of names.diff) out.push([`diff.${n}.textconv`, ''], [`diff.${n}.command`, ''], [`diff.${n}.cachetextconv`, 'false']);
  return out;
}
// the global options before every git command: no pager, no replace refs (the rest is in the environment)
export const GIT_PRE = ['--no-pager', '--no-replace-objects'];
// The fixed argument lists (a test checks that nothing else is ever run)
export const GIT_ARGS = {
  toplevel: ['rev-parse', '--show-toplevel', '--show-object-format'],
  head: ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
  drivers: ['config', '-z', '--get-regexp', '^(filter|diff)\\.'],
  names: (base) => ['diff', base, '--name-only', '-z', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--no-color'],
  patch: (base) => ['diff', base, '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--no-color', '--unified=3',
    '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short'],
  untracked: ['ls-files', '--others', '--exclude-standard', '-z'],
};
const EMPTY_TREE = { sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' };
// cquote(p) -> a path as git writes it in a diff header with core.quotePath=false: in double quotes, C escapes, when it
// holds a quote, a backslash or a control character; as it is otherwise
export function cquote(p) {
  if (!/["\\\x00-\x1f\x7f]/.test(p)) return p;
  const esc = { '\x07': '\\a', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\' };
  return `"${p.replace(/["\\\x00-\x1f\x7f]/g, (c) => esc[c] || `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)}"`;
}
// a workspace-relative path git names: one we can show and act on (no "..", no absolute, no NUL)
const gitRel = (p) => typeof p === 'string' && p.length > 0 && p.length <= 4096 && !p.startsWith('/') && !p.includes('\0') && p.split('/').every((s) => s && s !== '.' && s !== '..');
// statRel(rel) -> {mtimeMs, size, type} of an entry of the workspace (relative to it) or of a folder of this computer
// (its absolute path), never through a link on the way or at its end
function statRel(rel) {
  const at = pageAbs(rel);
  if (!at || !at.rest) return null;
  let p = at.top;
  const segs = at.rest.split('/');
  for (let i = 0; i < segs.length; i++) {
    p = path.join(p, segs[i]);
    let st;
    try { st = fs.lstatSync(p); } catch { return null; }
    if (i < segs.length - 1 && !st.isDirectory()) return null;
    if (i === segs.length - 1) return { mtimeMs: st.mtimeMs, size: st.size, type: st.isSymbolicLink() ? 'symlink' : st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other', mode: st.mode & 0o777 };
  }
  return null;
}
// untrackedDiff(rel, budget) -> the synthetic git diff of a new file (all lines added), or null when it is not shown
// (not a regular file, larger than GIT_UNTRACKED_TEXT, past the budget) — binary as git says it
// asText: a file with a NUL in it is given as its lines too (bytes read as latin1, so ASCII runs stay whole), never the "Binary files" line
function untrackedDiff(rel, st, budget, wsRel = rel, asText = false) {
  const head = `diff --git ${cquote(`a/${rel}`)} ${cquote(`b/${rel}`)}\nnew file mode ${st.mode & 0o111 ? '100755' : '100644'}\n`;
  // asText: a file over the cap (or the budget) gives its first bytes, and budget.cut says it was cut (never more than the cap is read)
  const room = asText ? Math.min(GIT_UNTRACKED_TEXT, budget.left) : GIT_UNTRACKED_TEXT;
  if (st.type !== 'file' || room <= 0 || (!asText && (st.size > GIT_UNTRACKED_TEXT || st.size > budget.left))) return null;
  // (statRel found no link on the way; the file itself is opened O_NOFOLLOW)
  const abs = pageJoin(wsRel);
  const b = abs ? readRegular(abs, room, asText) : null;
  if (!b) return null;
  if (asText && st.size > room) budget.cut = true;
  budget.left -= b.length;
  const nul = b.subarray(0, 8000).includes(0);
  if (nul && !asText) return `${head}Binary files /dev/null and ${cquote(`b/${rel}`)} differ\n`;
  if (!b.length) return head;
  const text = b.toString(nul ? 'latin1' : 'utf8');
  const lines = text.split('\n');
  const nl = text.endsWith('\n');
  if (nl) lines.pop();
  return `${head}--- /dev/null\n+++ ${cquote(`b/${rel}`)}\n@@ -0,0 +1${lines.length === 1 ? '' : `,${lines.length}`} @@\n${lines.map((l) => `+${l}\n`).join('')}${nl ? '' : '\\ No newline at end of file\n'}`;
}
// gitDiff(send) -> STDOUT: the patch (git's own, then the untracked files'), RESULT {repo, reason?, head, files:
// [{path, status, mtimeMs, size, type}], untracked: [{path, mtimeMs, size, shown}], truncated, timedOut}
export async function gitDiff(send, { git = GIT, deadlineMs = GIT_DEADLINE, namesMax = 4 << 20, listBytes = GIT_LIST_BYTES, root = WS_ROOT } = {}) {
  const t0 = Date.now();
  const left = () => Math.max(500, deadlineMs - (Date.now() - t0));
  let extra = [];
  // (in the root, the folder above it where git stops looking: the repository must be the root itself)
  const run = (args, opts = {}) => runCapped(git, [...GIT_PRE, ...args], { cwd: root.abs, env: gitEnv(extra, {}, { ceiling: path.dirname(root.abs) }), timeoutMs: left(), ...opts });
  const ws = (p) => pageOf(path.join(root.abs, p));
  const no = (reason) => ({ repo: false, reason });
  const why = (r) => printable((r.err || '').trim().split('\n').pop() || `exit ${r.code}`, 200);
  let r = await run(GIT_ARGS.toplevel, { maxOut: 8192 });
  if (r.missing) return no(GIT_REASONS.missing);
  if (r.timedOut) return no(GIT_REASONS.noAnswer);
  if (r.code !== 0) return no(/not a git repository/i.test(r.err) ? GIT_REASONS.notRepo : `git: ${why(r)}`);
  const [top, format] = r.out.toString('utf8').split('\n');
  let realTop = '';
  try { realTop = fs.realpathSync(top); } catch { /* below */ }
  if (realTop !== fs.realpathSync(root.abs)) return no(root.abs !== WORKSPACE ? GIT_REASONS.notProject : GIT_REASONS.notWorkspace);
  // every filter and diff driver the configuration defines, switched off
  r = await run(GIT_ARGS.drivers, { maxOut: 1 << 20 });
  if (r.timedOut || r.cut || (r.code !== 0 && r.code !== 1)) return no(r.timedOut ? GIT_REASONS.configNoAnswer : r.cut ? GIT_REASONS.configTooMuch : `git config: ${why(r)}`);
  const ov = driverOverrides(r.out.toString('utf8'));
  if (!ov) return no(GIT_REASONS.tooManyDrivers);
  extra = ov;
  r = await run(GIT_ARGS.head, { maxOut: 4096 });
  const head = r.code === 0 ? r.out.toString('utf8').trim() : null;
  if (head !== null && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return no(GIT_REASONS.badHead);
  const base = head ?? EMPTY_TREE[format === 'sha256' ? 'sha256' : 'sha1'];
  // the changed paths (exact, NUL-separated), then the patch
  r = await run(GIT_ARGS.names(base), { maxOut: namesMax });
  if (r.timedOut || (r.code !== 0 && !r.cut)) return no(r.timedOut ? GIT_REASONS.diffNoAnswer : `git diff: ${why(r)}`);
  let truncated = r.cut;
  const nameList = r.out.toString('utf8').split('\0');
  if (r.cut) nameList.pop();   // (the last name of a cut list may be cut too)
  const names = nameList.filter(gitRel);
  if (names.length > GIT_NAMES_MAX) truncated = true;
  // the files that run on your computer (the watchlist's targets, core.hooksPath and all): the Review marks them
  let targets = null;
  try { targets = watchTargets(root); } catch { /* not marked */ }
  const isW = (p) => { try { return targets ? isWatched(p, targets) : false; } catch { return false; } };
  // (the lists stop at listBytes in all: very long names degrade to "not every change listed", never an answer too large)
  let room = listBytes;
  const fits = (p) => { room -= Buffer.byteLength(p) + 96; if (room < 0) truncated = true; return room >= 0; };
  const files = [];
  for (const p of names.slice(0, GIT_NAMES_MAX)) {
    if (!fits(p)) break;
    const st = statRel(ws(p));
    files.push({ ...(st ? { path: p, mtimeMs: st.mtimeMs, size: st.size, type: st.type } : { path: p, mtimeMs: null, size: 0, type: 'missing' }), ...(isW(p) ? { watched: true } : {}) });
  }
  let sent = 0;
  r = await run(GIT_ARGS.patch(base), { onData: (d) => {
    const room = GIT_PATCH_MAX - sent;
    if (d.length > room) { if (room > 0) send(T.STDOUT, d.subarray(0, room)); sent = GIT_PATCH_MAX; return false; }
    send(T.STDOUT, d); sent += d.length;
    return true;
  } });
  if (r.stopped) truncated = true;
  else if (r.timedOut) return { repo: true, head, files, untracked: [], truncated: true, timedOut: true };
  else if (r.code !== 0) return no(`git diff: ${why(r)}`);
  // untracked files (.gitignore honoured), new files as git would show them
  r = await run(GIT_ARGS.untracked, { maxOut: 4 << 20 });
  const untracked = [];
  if (r.code === 0 || r.cut) {
    if (r.cut) truncated = true;
    const all = r.out.toString('utf8').split('\0');
    if (r.cut) all.pop();
    const list = all.filter((p) => gitRel(p) && p.split('/')[0] !== TRASH);
    if (list.length > GIT_NAMES_MAX) truncated = true;
    const budget = { left: GIT_UNTRACKED_TOTAL };
    for (const p of list.slice(0, GIT_NAMES_MAX)) {
      const st = statRel(ws(p));
      if (!st) continue;
      if (!fits(p)) break;
      const d = sent < GIT_PATCH_MAX ? untrackedDiff(p, st, budget, ws(p)) : null;
      if (d !== null) { const b = Buffer.from(d); send(T.STDOUT, b); sent += b.length; }
      untracked.push({ path: p, mtimeMs: st.mtimeMs, size: st.size, type: st.type, shown: d !== null, ...(isW(p) ? { watched: true } : {}) });
    }
  }
  return { repo: true, head, files, untracked, truncated, timedOut: r.timedOut === true };
}

// --- the Git panel: git.status, git.log, git.file (one file's staged or unstaged changes, or all staged ones), and
// --- the four that change something — git.stage, git.unstage, git.commit, git.discard. Every run has git.diff's
// --- hardening above (its environment, GIT_PRE, every filter and diff driver switched off, the repository must be
// --- /workspace itself, a deadline, caps), plus what commands that write need:
// ---   no hook runs: core.hooksPath=/dev/null (hook files: .git/hooks, a core.hooksPath folder, husky …), and every
// ---     config-based hook (hook.<name>.command + hook.<name>.event, git 2.54 and later: core.hooksPath does NOT turn
// ---     those off) listed first and switched off one by one (hook.<name>.enabled=false); commit adds --no-verify
// ---   no signing: --no-gpg-sign, commit.gpgSign=false, and gpg/ssh/x509 programs that are not there
// ---   no editor (GIT_EDITOR=":", core.editor=":": git's own "do not start one"), no automatic gc or maintenance
// ---     (gc.auto=0, maintenance.auto=false), one checkout worker (checkout.workers=1: no helper processes), no
// ---     mailmap and no signature check in the log
// --- Fixed argument lists only. The page names paths — each checked (workspace-relative, no empty, "." or ".." part,
// --- no NUL, no .git part), after `--`, as literal pathspecs — and a commit message (on stdin: `-F -`; checked: no NUL,
// --- no control or direction-changing characters but tabs and newlines). The identity of a commit is the repository's
// --- user.name / user.email, else the sandbox's own ~/.gitconfig's (read here, never through a link, no includes),
// --- else GIT_DEFAULT_IDENTITY — set as GIT_AUTHOR_* / GIT_COMMITTER_*. Push and pull are below (Git remotes): never with
// --- the sandbox's own credentials, never to a URL other than the one the page showed.
export const GIT_PANEL_CONFIG = [
  ['commit.gpgSign', 'false'], ['tag.gpgSign', 'false'], ['gpg.program', '/dev/null/gpg'], ['gpg.ssh.program', '/dev/null/ssh-keygen'],
  ['gpg.x509.program', '/dev/null/gpgsm'], ['gpg.ssh.defaultKeyCommand', ''], ['core.editor', ':'], ['sequence.editor', ':'],
  ['gc.auto', '0'], ['gc.autoDetach', 'false'], ['maintenance.auto', 'false'], ['checkout.workers', '1'],
  ['log.showSignature', 'false'], ['log.mailmap', 'false'], ['mailmap.file', '/dev/null'], ['commit.template', ''],
  ['commit.cleanup', 'whitespace'], ['commit.status', 'false'], ['commit.verbose', 'false'], ['status.showStash', 'false'],
  ['status.submoduleSummary', 'false'], ['status.relativePaths', 'false'],
];
export const GIT_DEFAULT_IDENTITY = { name: 'DevOS ADE Code page', email: 'code-page@devos-ade.invalid' };
const GIT_MESSAGE_MAX = 64 << 10, GIT_PATHS_MAX = 100, GIT_PATHS_BYTES = 64 << 10, GIT_LOG_N = 20, GIT_FILE_PATCH_MAX = 2 << 20;
// the Git panel's argument lists (a test checks that nothing else is ever run)
export const GIT_PANEL_PRE = [...GIT_PRE, '--literal-pathspecs'];
const DIFF_OPTS = ['--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--no-color'];
export const GIT_PANEL_ARGS = {
  top: ['rev-parse', '--show-toplevel', '--show-object-format', '--absolute-git-dir'],
  config: ['config', '-z', '--get-regexp', '^(filter|diff|hook)\\.'],
  identity: ['config', '-z', '--get-regexp', '^user\\.(name|email)$'],
  status: ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--ignore-submodules=all', '--no-renames'],
  // the same with --text (git.file {text: true}: a file git calls binary is given as its lines, to be scanned for secrets)
  patchText: (base, paths) => [...(base ? ['diff', '--cached', base] : ['diff']), ...DIFF_OPTS, '--text', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/',
    '--submodule=short', '--', ...paths],
  numstat: (base) => (base ? ['diff', '--cached', base, '--numstat', '-z', ...DIFF_OPTS] : ['diff', '--numstat', '-z', ...DIFF_OPTS]),
  patch: (base, paths) => [...(base ? ['diff', '--cached', base] : ['diff']), ...DIFF_OPTS, '--unified=3', '--src-prefix=a/', '--dst-prefix=b/',
    '--submodule=short', '--', ...paths],
  log: (head) => ['log', `--max-count=${GIT_LOG_N}`, '--no-show-signature', '--no-notes', '--no-color', '--no-decorate', '-z',
    '--format=%H%x00%an%x00%ae%x00%at%x00%s', head, '--'],
  // (never `add --all` or a folder: git would look into a submodule with a `git status` of its own — a child process
  // with the submodule's own configuration; "stage all" is the list git.status gives, which never names one)
  stage: (paths) => ['add', '--', ...paths],
  lsFiles: (paths) => ['ls-files', '-s', '-z', '--', ...paths],
  unstage: (head, paths) => (head ? ['reset', '-q', head, '--', ...(paths || ['.'])] : ['rm', '--cached', '-q', '-r', '-f', '--', ...(paths || ['.'])]),
  commit: ['commit', '--no-verify', '--no-gpg-sign', '--cleanup=whitespace', '--quiet', '-F', '-'],
  restore: (paths) => ['checkout', '-q', '--', ...paths],
  pathStatus: (p) => ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=all', '--no-renames', '--', p],
  subject: ['log', '-1', '--no-show-signature', '--no-notes', '--format=%s', 'HEAD', '--'],
  // the snapshot of uncommitted work (JON-1014): a temporary index (GIT_INDEX_FILE) that starts at HEAD, takes the vetted files, and is
  // written to a tree and a commit — never the real index, a branch or the stash; and what puts one back
  currentBranch: ['symbolic-ref', '-q', '--short', 'HEAD'],
  headTree: ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'],
  readTree: (head) => ['read-tree', head],
  updateIndex: ['update-index', '--add', '--remove', '-z', '--stdin'],
  writeTree: ['write-tree'],
  commitTree: (tree, head) => ['commit-tree', tree, ...(head ? ['-p', head] : []), '-F', '-'],
  applyTree: (head, snap) => ['read-tree', '-m', '-u', head, snap],
  unstageAll: ['reset', '-q'],
  // what a snapshot commit changes (its content is what the code container scans — the very blobs that are pushed — and then trusts)
  // --text: git treats every file as text here, whatever its first 8 KiB or a `-diff` line in .gitattributes say, so a file with a NUL in it
  // (UTF-16 text) or one marked -diff is scanned like any other, never passed over as "binary" (it is pushed as it is)
  snapPatch: (range, paths) => ['diff', ...range, ...DIFF_OPTS, '--text', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short', '--', ...paths],
  changedBlobs: (base, tree) => ['diff-tree', '-r', '-z', '--no-renames', '--raw', '--no-ext-diff', base, tree],
  newBranch: (name, sha) => ['branch', '--no-track', name, sha],
};
const GIT_PANEL_DEADLINE = 30000;

// panelOverrides(text) -> the overrides for every filter and diff driver (as driverOverrides) and every config-based
// hook (hook.<name>.enabled=false) `git config -z --get-regexp` listed, or null when there are more than
// GIT_DRIVERS_MAX of them
export function panelOverrides(text) {
  const hooks = new Set();
  for (const rec of String(text).split('\0')) {
    const m = rec.split('\n')[0].match(/^hook\.([^\n]+)\.([A-Za-z0-9-]+)$/);
    if (m) hooks.add(m[1]);
  }
  const drivers = driverOverrides(text);
  if (!drivers || drivers.length / 3 + hooks.size > GIT_DRIVERS_MAX) return null;
  return [...drivers, ...[...hooks].map((n) => [`hook.${n}.enabled`, 'false'])];
}
// a path the page names for a git command: one git can name too (gitRel), no .git part (folded), at most 4096 bytes
export const gitPathOk = (p) => gitRel(p) && Buffer.byteLength(p) <= 4096 && !p.split('/').some((s) => fold(s) === '.git');
// gitPaths(req) -> the paths of a request, checked (null: `all`); throws on anything else
export function gitPaths(req, { allowAll = true } = {}) {
  if (req?.all === true) {
    if (req.paths !== undefined || !allowAll) throw new Error('all or paths, not both');
    return null;
  }
  const list = req?.paths;
  if (!Array.isArray(list) || list.length < 1 || list.length > GIT_PATHS_MAX) throw new Error(`paths: 1 to ${GIT_PATHS_MAX} files`);
  let bytes = 0;
  for (const p of list) {
    if (typeof p !== 'string' || !gitPathOk(p)) throw new Error(`not a path in the workspace: ${printable(p, 80)}`);
    bytes += Buffer.byteLength(p);
  }
  if (bytes > GIT_PATHS_BYTES) throw new Error('too many path bytes at once');
  return [...new Set(list)];
}
// gitMessage(m) -> a commit message as it goes to git, or throws: 1 to 64 KiB, something besides blanks, and no NUL,
// control characters (but tab, newline; a CR before a newline is dropped) or characters that change the direction
// of text (a log shown in a terminal later must read as it was written)
export function gitMessage(m) {
  if (typeof m !== 'string') throw new Error('a commit message, please');
  if (m.includes('\0')) throw new Error('the message has a NUL character');
  const t = m.replace(/\r\n/g, '\n');
  if (/[\x00-\x08\x0b-\x1f\x7f\x80-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(t)) throw new Error('the message has control or direction-changing characters');
  if (!t.trim()) throw new Error('the message is empty');
  if (Buffer.byteLength(t) > GIT_MESSAGE_MAX) throw new Error('the message is longer than 64 KiB');
  return t.endsWith('\n') ? t : `${t}\n`;
}
const identName = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 200 && v.trim() === v && !/[\x00-\x1f\x7f<>]/.test(v);
const identEmail = (v) => typeof v === 'string' && /^[^\s<>\x00-\x1f\x7f]{1,200}$/.test(v);
// the sandbox's own git identity: ~/.config/git/config, then ~/.gitconfig (later wins, as git reads them), parsed
// here — regular files only, never through a link, no includes followed
function sandboxIdentity() {
  const out = {};
  for (const f of [path.join(os.homedir(), '.config', 'git', 'config'), path.join(os.homedir(), '.gitconfig')]) {
    const b = readRegular(f, 256 << 10);
    if (!b) continue;
    for (const { section, key, value } of gitConfigLines(b.toString('utf8'))) if (section === 'user' && (key === 'name' || key === 'email')) out[key] = value;
  }
  return out;
}

// repoRoot(rel) -> {abs, rel}: the repository folder a Git panel op works in — '' (or none): /workspace itself; else a
// folder of the workspace (a clone in it, a project of its own), named as the page names paths (gitPathOk: no "..",
// no .git part), at most 8 levels down, every folder on the way a real folder (never through a link)
export const REPO_DEPTH = 8;
export function repoRoot(rel) {
  if (rel === undefined || rel === null || rel === '') return { abs: WORKSPACE, rel: '', top: WORKSPACE };
  // a folder of this computer (its path here), or a folder in it: the same rules below its top
  const at = typeof rel === 'string' && rel.startsWith('/') ? pageAbs(rel) : null;
  if (at && at.top !== WORKSPACE) {
    if (!at.rest) {
      if (!isDirHere(at.top)) throw new Error('that folder of this computer is not here (the sandbox restarts to see it)');
      return { abs: at.top, rel: '', top: at.top };
    }
    if (!gitPathOk(at.rest) || at.rest.split('/').length > REPO_DEPTH || at.rest.split('/')[0] === TRASH) throw new Error('not a folder of the project');
    if (statRel(rel)?.type !== 'dir') throw new Error('no such folder in the project (or a link on its way)');
    return { abs: path.join(at.top, at.rest), rel: at.rest, top: at.top };
  }
  if (typeof rel !== 'string' || !gitPathOk(rel) || rel.split('/').length > REPO_DEPTH || rel.split('/')[0] === TRASH) throw new Error('not a folder of the workspace');
  if (statRel(rel)?.type !== 'dir') throw new Error('no such folder in the workspace (or a link on its way)');
  return { abs: path.join(WORKSPACE, rel), rel, top: WORKSPACE };
}
// gitPrep() -> {run, head, base, gitdir, left, ws} for a repository that is `root` itself (/workspace, or a folder of
// it: repoRoot), or {no: reason}. run(args, opts) runs git there with the panel's arguments before `args`, its
// environment (and opts.env: the identity), and what is left of the op's deadline. ws(p): a path git names (relative
// to the repository) as a path of the workspace.
async function gitPrep({ git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root = repoRoot(''), add = {} } = {}) {
  const t0 = Date.now();
  const left = () => Math.max(500, deadlineMs - (Date.now() - t0));
  let extra = [...GIT_PANEL_CONFIG];
  const ceiling = path.dirname(root.abs);
  // (per run: `config` more overrides and `add` more environment — a remote operation's network command alone)
  const run = (args, { env: more = {}, config = [], add: plus = {}, ...opts } = {}) => runCapped(git, [...GIT_PANEL_PRE, ...args],
    { cwd: root.abs, env: gitEnv([...extra, ...config], more, { ceiling, add: { ...add, ...plus } }), timeoutMs: left(), ...opts });
  let r = await run(GIT_PANEL_ARGS.top, { maxOut: 16384 });
  if (r.missing) return { no: GIT_REASONS.missing };
  if (r.timedOut) return { no: GIT_REASONS.noAnswer };
  if (r.code !== 0) return { no: /not a git repository/i.test(r.err) ? GIT_REASONS.notRepo : `git: ${gitWhy(r)}` };
  const [top, format, gitdir] = r.out.toString('utf8').split('\n');
  let realTop = '';
  try { realTop = fs.realpathSync(top); } catch { /* below */ }
  if (realTop !== fs.realpathSync(root.abs)) return { no: root.abs !== WORKSPACE ? GIT_REASONS.notTop : GIT_REASONS.notWorkspace };
  if (!gitdir || !path.isAbsolute(gitdir)) return { no: GIT_REASONS.noGitDir };
  r = await run(GIT_PANEL_ARGS.config, { maxOut: 1 << 20 });
  if (r.timedOut || r.cut || (r.code !== 0 && r.code !== 1)) return { no: r.timedOut ? GIT_REASONS.configNoAnswer : r.cut ? GIT_REASONS.configTooMuch : `git config: ${gitWhy(r)}` };
  const ov = panelOverrides(r.out.toString('utf8'));
  if (!ov) return { no: GIT_REASONS.tooManyDriversOrHooks };
  extra = [...GIT_PANEL_CONFIG, ...ov];
  r = await run(GIT_ARGS.head, { maxOut: 4096 });
  if (r.timedOut) return { no: GIT_REASONS.noAnswer };
  const head = r.code === 0 ? r.out.toString('utf8').trim() : null;
  if (head !== null && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return { no: GIT_REASONS.badHead };
  const ws = (p) => pageOf(path.join(root.abs, p));
  return { run, head, base: head ?? EMPTY_TREE[format === 'sha256' ? 'sha256' : 'sha1'], gitdir, left, t0, procDir, root, ws, format };
}
const gitWhy = (r) => printable(`${r.err || ''}\n${r.out ? r.out.toString('utf8').slice(0, 2000) : ''}`.trim().split('\n').filter(Boolean).pop() || `exit ${r.code}`, 300);
// a merge, rebase … in progress (from the git folder's own files)
function repoState(gitdir) {
  const has = (n) => { try { fs.lstatSync(path.join(gitdir, n)); return true; } catch { return false; } };
  return has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick'
    : has('REVERT_HEAD') ? 'revert' : has('BISECT_LOG') ? 'bisect' : null;
}
// afterSpace(s, n) -> the index after s's n-th space, or -1 (indexOf steps: linear)
function afterSpace(s, n) {
  let i = -1;
  for (let k = 0; k < n; k++) { i = s.indexOf(' ', i + 1); if (i < 0) return -1; }
  return i + 1;
}
// parseStatusV2(text) -> {oid, branch, detached, upstream, ahead, behind, entries: [{kind: changed|unmerged|untracked,
// xy, path}]}: `git status --porcelain=v2 -z --branch` (no renames asked for; a rename's second name is skipped)
export function parseStatusV2(text) {
  const out = { oid: null, branch: null, detached: false, upstream: null, ahead: null, behind: null, entries: [] };
  const recs = String(text).split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    if (r.startsWith('# ')) {
      const sp = r.indexOf(' ', 2);
      const key = sp < 0 ? r.slice(2) : r.slice(2, sp), val = sp < 0 ? '' : r.slice(sp + 1);
      if (key === 'branch.oid') out.oid = /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(val) ? val : null;
      else if (key === 'branch.head') { if (val === '(detached)') out.detached = true; else out.branch = val; }
      else if (key === 'branch.upstream') out.upstream = val;
      else if (key === 'branch.ab') {
        const [a, b] = val.split(' ');
        if (/^\+[0-9]{1,9}$/.test(a || '') && /^-[0-9]{1,9}$/.test(b || '')) { out.ahead = Number(a.slice(1)); out.behind = Number(b.slice(1)); }
      }
      continue;
    }
    const t = r[0];
    if (t === '?' && r[1] === ' ') out.entries.push({ kind: 'untracked', xy: '??', path: r.slice(2) });
    else if (t === '1' || t === '2') {
      const at = afterSpace(r, t === '1' ? 8 : 9);
      if (at > 0) out.entries.push({ kind: 'changed', xy: r.slice(2, 4), path: r.slice(at) });
      if (t === '2') i++;   // (the original name)
    } else if (t === 'u') {
      const at = afterSpace(r, 10);
      if (at > 0) out.entries.push({ kind: 'unmerged', xy: r.slice(2, 4), path: r.slice(at) });
    }
  }
  return out;
}
// parseNumstat(text) -> Map(path -> {add, del, binary}) from `git diff --numstat -z` (no renames)
export function parseNumstat(text) {
  const m = new Map();
  for (const rec of String(text).split('\0')) {
    const a = rec.indexOf('\t'), b = a < 0 ? -1 : rec.indexOf('\t', a + 1);
    if (b < 0) continue;
    const add = rec.slice(0, a), del = rec.slice(a + 1, b), p = rec.slice(b + 1);
    if (add === '-' && del === '-') m.set(p, { add: null, del: null, binary: true });
    else if (/^[0-9]{1,9}$/.test(add) && /^[0-9]{1,9}$/.test(del)) m.set(p, { add: Number(add), del: Number(del), binary: false });
  }
  return m;
}
// the lines of a new file (null: binary, not a regular file, larger than GIT_UNTRACKED_TEXT or past the budget)
function lineCount(rel, st, budget) {
  if (st.type !== 'file' || st.size > GIT_UNTRACKED_TEXT || st.size > budget.left) return null;
  const abs = pageJoin(rel);
  const b = abs ? readRegular(abs, GIT_UNTRACKED_TEXT) : null;
  if (!b) return null;
  budget.left -= b.length;
  if (b.subarray(0, 8000).includes(0)) return null;
  let n = 0;
  for (let i = b.indexOf(10); i >= 0; i = b.indexOf(10, i + 1)) n++;
  return b.length && b[b.length - 1] !== 10 ? n + 1 : n;
}
// gitIdentity(run) -> {name, email, from: repository|sandbox|default}: who a commit is by
async function gitIdentity(run) {
  const repo = {};
  const r = await run(GIT_PANEL_ARGS.identity, { maxOut: 64 << 10 });
  if (r.code === 0) {
    for (const rec of r.out.toString('utf8').split('\0')) {
      const nl = rec.indexOf('\n');
      const k = nl < 0 ? rec : rec.slice(0, nl), v = nl < 0 ? '' : rec.slice(nl + 1);
      if (k === 'user.name' || k === 'user.email') repo[k.slice(5)] = v;
    }
  }
  const box = sandboxIdentity();
  const name = identName(repo.name) ? repo.name : identName(box.name) ? box.name : null;
  const email = identEmail(repo.email) ? repo.email : identEmail(box.email) ? box.email : null;
  if (!name || !email) return { ...GIT_DEFAULT_IDENTITY, from: 'default' };
  return { name, email, from: identName(repo.name) && identEmail(repo.email) ? 'repository' : 'sandbox' };
}

// git.status -> {repo, reason?, branch, detached, head, upstream, ahead, behind, state, identity, staged: [{path, code,
// add, del, binary}], unstaged: [{path, code, add, del, binary, mtimeMs, type}], untracked: [{path, add, size, mtimeMs,
// type}], conflicts: [{path, code}], truncated} — every list together at most GIT_NAMES_MAX entries and GIT_LIST_BYTES
export async function gitStatus({ git = GIT, deadlineMs = GIT_PANEL_DEADLINE, listBytes = GIT_LIST_BYTES, root } = {}) {
  const g = await gitPrep({ git, deadlineMs, root });
  if (g.no) return { repo: false, reason: g.no };
  let r = await g.run(GIT_PANEL_ARGS.status, { maxOut: 4 << 20 });
  if (r.timedOut || (r.code !== 0 && !r.cut)) return { repo: false, reason: r.timedOut ? GIT_REASONS.statusNoAnswer : `git status: ${gitWhy(r)}` };
  let truncated = r.cut;
  const recs = r.out.toString('utf8');
  const st = parseStatusV2(r.cut ? recs.slice(0, recs.lastIndexOf('\0') + 1) : recs);
  const staged = await g.run(GIT_PANEL_ARGS.numstat(g.base), { maxOut: 4 << 20 });
  const unstaged = await g.run(GIT_PANEL_ARGS.numstat(null), { maxOut: 4 << 20 });
  const sn = parseNumstat(staged.code === 0 || staged.cut ? staged.out.toString('utf8') : '');
  const un = parseNumstat(unstaged.code === 0 || unstaged.cut ? unstaged.out.toString('utf8') : '');
  if (staged.cut || unstaged.cut) truncated = true;
  let targets = null;
  // (the files of this repository's folder that run on your computer: the watchlist of that folder)
  try { targets = watchTargets(g.root); } catch { /* not marked */ }
  const w = (p) => { try { return targets && isWatched(p, targets) ? { watched: true } : {}; } catch { return {}; } };
  let room = listBytes, n = 0;
  const fits = (p) => { room -= Buffer.byteLength(p) + 128; n++; if (room < 0 || n > GIT_NAMES_MAX) truncated = true; return room >= 0 && n <= GIT_NAMES_MAX; };
  const out = { staged: [], unstaged: [], untracked: [], conflicts: [] };
  const budget = { left: GIT_UNTRACKED_TOTAL };
  const counts = (m, p) => { const c = m.get(p); return c ? { add: c.add, del: c.del, binary: c.binary } : { add: null, del: null, binary: false }; };
  for (const e of st.entries) {
    if (!gitRel(e.path) || e.path.split('/')[0] === TRASH) continue;
    if (!fits(e.path)) break;
    if (e.kind === 'unmerged') { out.conflicts.push({ path: e.path, code: e.xy, ...w(e.path) }); continue; }
    const s = statRel(g.ws(e.path));
    const where = s ? { mtimeMs: s.mtimeMs, size: s.size, type: s.type } : { mtimeMs: null, size: 0, type: 'missing' };
    if (e.kind === 'untracked') { out.untracked.push({ path: e.path, add: s ? lineCount(g.ws(e.path), s, budget) : null, ...where, ...w(e.path) }); continue; }
    if (e.xy[0] !== '.') out.staged.push({ path: e.path, code: e.xy[0], ...counts(sn, e.path), ...w(e.path) });
    if (e.xy[1] !== '.') out.unstaged.push({ path: e.path, code: e.xy[1], ...counts(un, e.path), ...where, ...w(e.path) });
  }
  return { repo: true, root: pageRoot(g.root), branch: st.branch, detached: st.detached, head: g.head, upstream: st.upstream, ahead: st.ahead, behind: st.behind,
    state: repoState(g.gitdir), identity: await gitIdentity(g.run), ...out, truncated };
}

// git.log -> {repo, commits: [{hash, author, email, time (s), subject}]}: the last GIT_LOG_N commits of HEAD
export async function gitLog({ git = GIT, deadlineMs = GIT_PANEL_DEADLINE, root } = {}) {
  const g = await gitPrep({ git, deadlineMs, root });
  if (g.no) return { repo: false, reason: g.no };
  if (!g.head) return { repo: true, commits: [] };
  const r = await g.run(GIT_PANEL_ARGS.log(g.head), { maxOut: 1 << 20 });
  if (r.timedOut || (r.code !== 0 && !r.cut)) return { repo: true, commits: [], error: r.timedOut ? GIT_REASONS.logNoAnswer : `git log: ${gitWhy(r)}` };
  const f = r.out.toString('utf8').split('\0');
  const commits = [];
  // five fields a commit; a record that does not read as one ends the list (a crafted commit cannot shift the rest)
  for (let i = 0; i + 4 < f.length && commits.length < GIT_LOG_N; i += 5) {
    const [hash, author, email, time, subject] = f.slice(i, i + 5);
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(hash) || !/^[0-9]{1,12}$/.test(time)) break;
    commits.push({ hash, author: printable(author, 200), email: printable(email, 200), time: Number(time), subject: subject.slice(0, 1000) });
  }
  return { repo: true, commits };
}

// mediaOf(head) -> 'image' | 'font' | 'audio' | 'video' | null: what a file is by its first bytes (magic numbers; pure). Only media is
// committed by the Code page's auto-commit when it could not be read whole (JON-1149): a database or an archive is not.
const b4 = (h, o, v) => h.length >= o + v.length && v.every((x, i) => h[o + i] === x);
export function mediaOf(h) {
  if (!Buffer.isBuffer(h) || h.length < 4) return null;
  const at = (o, str) => h.length >= o + str.length && h.toString('latin1', o, o + str.length) === str;
  const b = (...v) => v.every((x, i) => h[i] === x);
  // (a signature short or text-like enough to start a text file -- "BMW,..." a CSV, "ID3 tags" a note -- is checked a second time, in the bytes that follow)
  const zero = (from, to) => h.length >= to && [...h.subarray(from, to)].every((x) => x === 0);
  const bmp = at(0, 'BM') && zero(6, 10);
  const gif = at(0, 'GIF8') && (at(4, '7a') || at(4, '9a'));
  if (b(0x89, 0x50, 0x4e, 0x47) || b(0xff, 0xd8, 0xff) || gif || (at(0, 'RIFF') && at(8, 'WEBP')) || bmp || b(0, 0, 1, 0)
    || at(0, 'II*\0') || at(0, 'MM\0*')) return 'image';
  const woff = (at(0, 'wOFF') || at(0, 'wOF2')) && (b4(h, 4, [0, 1, 0, 0]) || at(4, 'OTTO') || at(4, 'true'));
  if (woff || b(0, 1, 0, 0) || (at(0, 'OTTO') && h.length > 4 && h[4] === 0)) return 'font';
  const ftyp = at(4, 'ftyp') && h.length >= 12 && h.readUInt32BE(0) >= 8 && h.readUInt32BE(0) <= 256 && [...h.subarray(8, 12)].every((x) => x >= 0x20 && x <= 0x7e);
  if (ftyp || b(0x1a, 0x45, 0xdf, 0xa3)) return 'video';
  const mp3 = h[0] === 0xff && [0xfb, 0xf3, 0xf2].includes(h[1]) && h.length > 2 && (h[2] >> 4) !== 0xf && ((h[2] >> 2) & 3) !== 3;
  const id3 = at(0, 'ID3') && h.length >= 10 && [2, 3, 4].includes(h[3]) && [...h.subarray(6, 10)].every((x) => x < 0x80);
  if (id3 || mp3 || (at(0, 'RIFF') && at(8, 'WAVE')) || (at(0, 'OggS') && h.length > 4 && h[4] === 0) || (at(0, 'fLaC') && h.length > 4 && (h[4] & 0x7f) === 0)) return 'audio';
  return null;
}
// the first 16 bytes of the working file (never through a link), or null
function fileHead(abs) {
  let fd;
  try { fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try { if (!fs.fstatSync(fd).isFile()) return null; const b = Buffer.alloc(16); const n = fs.readSync(fd, b, 0, 16, 0); return b.subarray(0, n); } catch { return null; } finally { fs.closeSync(fd); }
}
// git.file {scope: staged|unstaged|untracked|snapshot, path?, commit?} -> STDOUT: the patch (one file's; or every staged change, for a
// commit message), RESULT {repo, scope, path, mtimeMs, truncated, media?}. text: true also says media (mediaOf of the file's own first 16 bytes:
// the working file, or the index's blob for staged), as a file's patch cannot give them. scope snapshot (JON-1014): what the snapshot commit `commit` changes
// in `path` against the commit it was made on — the content that is pushed, read from the git objects, which nothing can change.
export async function gitFile(send, req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, max = GIT_FILE_PATCH_MAX, root } = {}) {
  const scope = req?.scope;
  if (!['staged', 'unstaged', 'untracked', 'snapshot'].includes(scope)) throw new Error('scope: staged, unstaged, untracked or snapshot');
  const p = req.path === undefined || req.path === null ? null : req.path;
  if (scope === 'snapshot' && (typeof req.commit !== 'string' || !SHA.test(req.commit))) throw new Error('commit: a commit id');
  if (p !== null && !gitPathOk(p)) throw new Error('not a path in the workspace');
  if (p === null && scope !== 'staged') throw new Error('a path, please');
  const asText = req.text === true && p !== null && scope !== 'snapshot';
  const g = await gitPrep({ git, deadlineMs, root });
  if (g.no) return { repo: false, reason: g.no };
  const st = p ? statRel(g.ws(p)) : null;
  if (scope === 'untracked') {
    const budget = { left: GIT_UNTRACKED_TOTAL, cut: false };
    const d = st ? untrackedDiff(p, st, budget, g.ws(p), asText) : null;
    if (d !== null) send(T.STDOUT, Buffer.from(d));
    const media = asText ? mediaOf(fileHead(pageJoin(g.ws(p)) ?? '') ?? Buffer.alloc(0)) : undefined;
    return { repo: true, scope, path: p, mtimeMs: st?.mtimeMs ?? null, truncated: (!!st && d === null) || budget.cut, ...(asText ? { media } : {}) };
  }
  let sent = 0;
  let args;
  if (scope === 'snapshot') {
    if ((await revParse(g, req.commit)) !== req.commit) throw new Error('no such snapshot commit');
    args = GIT_PANEL_ARGS.snapPatch([(await revParse(g, `${req.commit}^`)) ?? EMPTY_TREE[g.format === 'sha256' ? 'sha256' : 'sha1'], req.commit], [p]);
  } else args = (asText ? GIT_PANEL_ARGS.patchText : GIT_PANEL_ARGS.patch)(scope === 'staged' ? g.base : null, p ? [p] : []);
  const r = await g.run(args, { onData: (d) => {
    const room = max - sent;
    if (d.length > room) { if (room > 0) send(T.STDOUT, d.subarray(0, room)); sent = max; return false; }
    send(T.STDOUT, d); sent += d.length;
    return true;
  } });
  if (!r.stopped && (r.timedOut || r.code !== 0)) return { repo: false, reason: r.timedOut ? GIT_REASONS.diffNoAnswer : `git diff: ${gitWhy(r)}` };
  // (the head is read apart from the patch: a file changed between the two is seen again by the auto-commit's last look at the index; accepted)
  let media, said = asText || scope === 'snapshot';
  if (said) {
    let head = null;
    if (scope === 'staged' || scope === 'snapshot') {
      // (the index's blob, or the snapshot commit's own: 16 bytes of it, then git is stopped)
      const parts = [];
      let n = 0;
      await g.run(['cat-file', 'blob', scope === 'staged' ? `:0:${p}` : `${req.commit}:${p}`], { maxOut: 4096, onData: (d) => { parts.push(d); n += d.length; return n < 16; } });
      head = Buffer.concat(parts).subarray(0, 16);
    } else head = fileHead(pageJoin(g.ws(p)) ?? '');
    media = mediaOf(head ?? Buffer.alloc(0));
  }
  return { repo: true, scope, path: p, mtimeMs: st?.mtimeMs ?? null, truncated: r.stopped === true, ...(said ? { media } : {}) };
}

// gitRunning(procDir) -> whether any git process runs in the sandbox now (true when that cannot be known)
export function gitRunning(procDir = '/proc') {
  let pids;
  try { pids = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return true; }
  for (const n of pids.slice(0, 16384)) {
    let comm = '';
    try { comm = fs.readFileSync(path.join(procDir, n, 'comm'), 'utf8').trim(); } catch { continue; }
    if (comm === 'git' || comm.startsWith('git-')) return true;
  }
  return false;
}
// staleLock(g) -> what to add to the error of a git that was stopped at the deadline: its index.lock (git's, in the
// git folder) removed when it is ours — made since this op began — and no git runs any more; else where it is
const staleLock = (g) => {
  const lock = path.join(g.gitdir, 'index.lock');
  let st;
  try { st = fs.lstatSync(lock); } catch { return ''; }
  if (st.isFile() && st.mtimeMs >= g.t0 - 1000 && !gitRunning(g.procDir)) {
    try { fs.unlinkSync(lock); return ' (the index.lock it left was removed)'; } catch { /* below */ }
  }
  return `; if no git runs any more, remove ${printable(lock, 300)}`;
};
// a changing command's answer: {ok: true, …} or the error git gave (its last line); stopped at the deadline, the lock
// it may have left is dealt with
const gitFailed = (r, what, g = null) => {
  throw new Error(`${what}: ${r.timedOut ? `git did not answer in time${g ? staleLock(g) : ''}` : gitWhy(r)}`);
};
// nestedRepo(rel) -> the folder of a repository of its own on rel's way (a .git there), or null: git does not stage a
// file in it from here (it would say nothing and stage nothing)
export function nestedRepo(rel, base = WORKSPACE) {
  const segs = rel.split('/');
  let p = base;
  for (let i = 0; i < segs.length - 1; i++) {
    p = path.join(p, segs[i]);
    try { fs.lstatSync(path.join(p, '.git')); return segs.slice(0, i + 1).join('/'); } catch { /* none here */ }
  }
  return null;
}

// git.stage {paths | all} — `git add -- paths`: the files' changes, a new file, a deletion. all: every change and
// untracked file git.status lists (conflicts left out: stage those one by one). A folder or a submodule is refused.
export async function gitStage(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  let paths = gitPaths(req);
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  if (paths === null) {
    const r = await g.run(GIT_PANEL_ARGS.status, { maxOut: 4 << 20 });
    if (r.cut) throw new Error('too many changes to stage at once: stage them in the terminal');
    if (r.code !== 0) gitFailed(r, 'git status');
    paths = parseStatusV2(r.out.toString('utf8')).entries
      .filter((e) => e.kind !== 'unmerged' && gitPathOk(e.path) && e.path.split('/')[0] !== TRASH && (e.kind === 'untracked' || e.xy[1] !== '.'))
      .map((e) => e.path);
    if (paths.length > GIT_NAMES_MAX) throw new Error(`more than ${GIT_NAMES_MAX} changed files: stage them in the terminal`);
  } else {
    for (const p of paths) {
      if (statRel(g.ws(p))?.type === 'dir') throw new Error(`a folder: stage the files in it (${printable(p, 80)})`);
      const nested = nestedRepo(p, g.root.abs);
      if (nested) throw new Error(`in a repository of its own (${printable(nested, 80)}): stage it there, in the terminal`);
    }
    const r = await g.run(GIT_PANEL_ARGS.lsFiles(paths), { maxOut: 1 << 20 });
    if (r.code !== 0) gitFailed(r, 'git ls-files');
    for (const rec of r.out.toString('utf8').split('\0')) if (rec.startsWith('160000 ')) throw new Error('a submodule: stage it in the terminal');
  }
  for (let i = 0; i < paths.length; i += 500) {
    const r = await g.run(GIT_PANEL_ARGS.stage(paths.slice(i, i + 500)), { maxOut: 64 << 10 });
    if (r.code !== 0) gitFailed(r, 'git add', g);
  }
  return { ok: true, staged: paths.length };
}
// git.unstage {paths | all} — `git reset -q HEAD -- paths` (before the first commit: `git rm --cached`): the index
// as the last commit had it, the files as they are
export async function gitUnstage(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  const paths = gitPaths(req);
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const r = await g.run(GIT_PANEL_ARGS.unstage(g.head, paths), { maxOut: 64 << 10 });
  if (r.code !== 0) gitFailed(r, g.head ? 'git reset' : 'git rm --cached', g);
  return { ok: true, unstaged: paths ? paths.length : 'all' };
}
// git.commit {message} — what is staged, with that message (stdin), as the identity above; never during a rebase,
// cherry-pick, revert or bisect (finish those in the terminal)
export async function gitCommit(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  const message = gitMessage(req?.message);
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const state = repoState(g.gitdir);
  if (state && state !== 'merge') throw new Error(`a ${state} is in progress: finish it in the terminal`);
  const who = await gitIdentity(g.run);
  const env = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email };
  const r = await g.run(GIT_PANEL_ARGS.commit, { maxOut: 64 << 10, input: Buffer.from(message, 'utf8'), env });
  if (r.code !== 0) {
    if (/nothing (added )?to commit|no changes added to commit/i.test(`${r.out}\n${r.err}`)) throw new Error('nothing is staged to commit');
    gitFailed(r, 'git commit', g);
  }
  const h = await g.run(GIT_ARGS.head, { maxOut: 4096 });
  const head = h.code === 0 ? h.out.toString('utf8').trim() : null;
  const s = await g.run(GIT_PANEL_ARGS.subject, { maxOut: 4096 });
  return { ok: true, head: head && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head) ? head : null, subject: s.code === 0 ? s.out.toString('utf8').trim().slice(0, 1000) : '',
    author: { name: who.name, email: who.email, from: who.from } };
}
// --- the snapshot of uncommitted work (JON-1014) ---
// git.snapshot {branch, paths, since} -> {ok, commit, tree, head, files, bytes, left: [{path, why}], blobs: {path: blob id}} | {empty: true, left} | {skipped, left}
//   A commit that holds HEAD's tree with the changes of `paths` (the files the code container vetted: no credential by name, nothing
//   secret-shaped by content) put on it: a modified or new file as it is on disk, a deleted one gone. It is built in a temporary index
//   (GIT_INDEX_FILE, a private folder) that starts at HEAD, so HEAD, the real index, the stash and every branch are never touched; the
//   only things written are git objects nothing points to yet (the push, git.net's snapshot, gives them their ref). The caps are
//   enforced here whatever was asked for: at most SNAP_FILES_MAX files, SNAP_FILE_MAX bytes each and SNAP_TOTAL_MAX bytes in all, a
//   regular file or a link only, and nothing in a repository of its own. since: the time (ms) the code container began to look at the
//   files: a file written after it is left for the next snapshot — an early-out only. What makes the commit safe is `blobs`: the blob id each
//   changed file has in it, which the code container reads back from the commit (git.file, scope snapshot) and scans before anything is pushed. An empty `left`'s files
//   are all in. `branch` must be the one checked out; during a merge, rebase … nothing is made.
const SNAP_REF = (b) => `refs/devos/snapshots/${b}`;
export const SNAP_FILES_MAX = 500, SNAP_FILE_MAX = 1 << 20, SNAP_TOTAL_MAX = 8 << 20;
export async function gitSnapshot(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root, tmp = GIT_TMP } = {}) {
  const list = req?.paths, since = req?.since;
  if (!Array.isArray(list) || list.length < 1 || list.length > SNAP_FILES_MAX) throw new Error(`paths: 1 to ${SNAP_FILES_MAX} files`);
  let bytes = 0;
  for (const p of list) {
    if (typeof p !== 'string' || !gitPathOk(p)) throw new Error(`not a path in the workspace: ${printable(p, 80)}`);
    bytes += Buffer.byteLength(p);
  }
  if (bytes > 256 << 10) throw new Error('too many path bytes at once');
  if (!Number.isFinite(since) || since < 0) throw new Error('since: a time');
  if (!(await branchOk(git, req.branch))) throw new Error('not a branch name git takes');
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const left = [];
  if (repoState(g.gitdir)) return { skipped: 'a merge, rebase or similar is in progress', left };
  const cur = await g.run(GIT_PANEL_ARGS.currentBranch, { maxOut: 4096 });
  if (cur.code !== 0 || cur.out.toString('utf8').trim() !== req.branch) throw new Error('the branch checked out is not the one asked for');
  const take = [], seen = new Set();
  let total = 0;
  for (const p of list) {
    if (seen.has(p)) continue;
    seen.add(p);
    if (p.split('/')[0] === TRASH) continue;
    if (nestedRepo(p, g.root.abs)) { left.push({ path: p, why: 'it is in a repository of its own' }); continue; }
    const st = statRel(g.ws(p));
    if (st && st.type !== 'file' && st.type !== 'symlink') { left.push({ path: p, why: 'it is not a plain file' }); continue; }
    if (st) {
      if (st.mtimeMs > since) { left.push({ path: p, why: 'it changed while it was being checked: the next snapshot has it' }); continue; }
      if (st.size > SNAP_FILE_MAX) { left.push({ path: p, why: `it is larger than ${SNAP_FILE_MAX >> 20} MiB` }); continue; }
      if (total + st.size > SNAP_TOTAL_MAX) { left.push({ path: p, why: `the snapshot holds ${SNAP_TOTAL_MAX >> 20} MiB at most` }); continue; }
      total += st.size;
    }
    take.push(p);   // (a file that is not there: a deletion)
  }
  if (!take.length) return { empty: true, left };
  const dir = fs.mkdtempSync(path.join(privateDir(tmp), 'snap-'));
  try {
    const add = { GIT_INDEX_FILE: path.join(dir, 'index') };
    if (g.head) {
      const r = await g.run(GIT_PANEL_ARGS.readTree(g.head), { maxOut: 64 << 10, add });
      if (r.code !== 0) gitFailed(r, 'git read-tree', g);
    }
    const u = await g.run(GIT_PANEL_ARGS.updateIndex, { maxOut: 64 << 10, add, input: Buffer.from(`${take.join('\0')}\0`, 'utf8') });
    if (u.code !== 0) gitFailed(u, 'git update-index', g);
    const w = await g.run(GIT_PANEL_ARGS.writeTree, { maxOut: 4096, add });
    const tree = w.out.toString('utf8').trim();
    if (w.code !== 0 || !SHA.test(tree)) gitFailed(w, 'git write-tree', g);
    const ht = g.head ? await g.run(GIT_PANEL_ARGS.headTree, { maxOut: 4096 }) : null;
    if (ht && ht.code === 0 && ht.out.toString('utf8').trim() === tree) return { empty: true, left };
    const who = await gitIdentity(g.run);
    const env = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email };
    const msg = `Uncommitted work on ${req.branch}\n\nA snapshot DevOS ADE keeps apart from your branches. It is not a commit of yours.\n\nDevOS-ADE-Snapshot: uncommitted\n`;
    const c = await g.run(GIT_PANEL_ARGS.commitTree(tree, g.head), { maxOut: 4096, add, env, input: Buffer.from(msg, 'utf8') });
    const commit = c.out.toString('utf8').trim();
    if (c.code !== 0 || !SHA.test(commit)) gitFailed(c, 'git commit-tree', g);
    // the blob each changed file has in the commit (what the code container scans, by way of git.file's snapshot scope, and what is pushed)
    const d = await g.run(GIT_PANEL_ARGS.changedBlobs(g.head ?? EMPTY_TREE[g.format === 'sha256' ? 'sha256' : 'sha1'], tree), { maxOut: 4 << 20 });
    if (d.code !== 0 || d.cut) gitFailed(d, 'git diff-tree', g);
    const blobs = {}, rec = d.out.toString('utf8').split('\0');
    for (let i = 0; i + 1 < rec.length; i += 2) {
      const m = rec[i].match(/^:[0-7]+ [0-7]+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])$/);
      if (m && m[2] !== 'D' && SHA.test(m[1])) blobs[rec[i + 1]] = m[1];
    }
    return { ok: true, commit, tree, head: g.head, files: take.length, bytes: total, left, blobs };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// git.snapshot.restore {branch} -> {ok, how: 'applied'} | {ok, how: 'branch', branch}: the snapshot kept of that branch (the ref git.net's
//   snapshot leaves here) put back. In a clean tree on that branch, still at the commit the snapshot was made on: its changes are
//   in the working tree, unstaged (read-tree -m -u, then the index back to HEAD), as they were. Any other case — changes in the tree, another
//   branch, a branch that moved — nothing in the tree is touched: the snapshot opens as a new branch (not checked out) beside the others.
export async function gitSnapshotRestore(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root, now = () => new Date() } = {}) {
  if (!(await branchOk(git, req?.branch))) throw new Error('not a branch name git takes');
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const snap = await revParse(g, SNAP_REF(req.branch));
  if (!snap) throw new Error('no snapshot of that branch is kept here');
  const parent = await revParse(g, `${snap}^`);
  const state = repoState(g.gitdir);
  const cur = await g.run(GIT_PANEL_ARGS.currentBranch, { maxOut: 4096 });
  const st = await g.run(GIT_PANEL_ARGS.status, { maxOut: 4 << 20 });
  if (st.code !== 0 || st.cut) gitFailed(st, 'git status', g);
  const clean = parseStatusV2(st.out.toString('utf8')).entries.length === 0;
  if (!state && clean && g.head && parent === g.head && cur.code === 0 && cur.out.toString('utf8').trim() === req.branch) {
    const r = await g.run(GIT_PANEL_ARGS.applyTree(g.head, snap), { maxOut: 64 << 10 });
    if (r.code !== 0) gitFailed(r, 'git read-tree', g);
    const u = await g.run(GIT_PANEL_ARGS.unstageAll, { maxOut: 64 << 10 });
    if (u.code !== 0) gitFailed(u, 'git reset', g);
    return { ok: true, how: 'applied' };
  }
  const t = now().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-').slice(0, 13);
  let name = `restored/${t}-${req.branch}`.slice(0, 150).replace(/[./-]+$/, '');
  if (!(await branchOk(git, name))) name = `restored/${t}`;
  for (let n = 2; await revParse(g, `refs/heads/${name}`); n++) { name = `${name.replace(/-\d+$/, '')}-${n}`; if (n > 50) throw new Error('too many restored branches: delete some'); }
  const b = await g.run(GIT_PANEL_ARGS.newBranch(name, snap), { maxOut: 64 << 10 });
  if (b.code !== 0) gitFailed(b, 'git branch', g);
  return { ok: true, how: 'branch', branch: name };
}
// trashEntry(rel, home) -> the entry itself (a file, or a link as a link) moved into the trash of `home` (the
// repository's project folder; none: the workspace) — <home>/.devos-ade-trash/<time>/ — never through a link on its way
function trashEntry(rel, home = WORKSPACE) {
  // (any name git can name — a backslash or a newline is part of it —, every folder on the way a real folder)
  const at = pageAbs(rel);
  if (!at || !at.rest) throw new Error('not in the workspace');
  let on = at.top;
  for (const seg of at.rest.split('/').slice(0, -1)) {
    on = path.join(on, seg);
    let st;
    try { st = fs.lstatSync(on); } catch { throw new Error('not in the workspace'); }
    if (!st.isDirectory()) throw new Error('a folder on its way is a link');
  }
  const abs = path.join(at.top, at.rest);
  const dest = path.join(newTrashDir(path.join(abs.startsWith(home + '/') ? home : at.top, TRASH)), path.basename(at.rest));
  fs.renameSync(abs, dest);
  return { abs, dest };
}
// git.discard {path, ifMtimeMs?} — a file's unstaged changes gone: an untracked file moves to the workspace trash; a
// tracked one's current version moves there too, then git writes the staged version back (`git checkout -- path`); a
// deleted one is written back. Only while the file still has the time the page saw (ifMtimeMs). A file with only staged
// changes, or a conflict, is refused.
export async function gitDiscard(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  const p = req?.path;
  if (typeof p !== 'string' || !gitPathOk(p)) throw new Error('not a path in the workspace');
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const r = await g.run(GIT_PANEL_ARGS.pathStatus(p), { maxOut: 64 << 10 });
  if (r.code !== 0) gitFailed(r, 'git status');
  const e = parseStatusV2(r.out.toString('utf8')).entries.find((x) => x.path === p);
  if (!e) throw new Error('no changes to discard (it changed since?)');
  if (e.kind === 'unmerged') throw new Error('a conflict: resolve it in the terminal');
  const st = statRel(g.ws(p));
  if (req.ifMtimeMs !== undefined && req.ifMtimeMs !== null && (st ? st.mtimeMs : null) !== req.ifMtimeMs) throw new Error('changed on disk since it was shown');
  if (e.kind === 'untracked') {
    if (!st || st.type === 'dir') throw new Error('not a file');
    const { dest } = trashEntry(g.ws(p), g.root.abs);
    return { ok: true, action: 'trashed', trash: pageOf(dest) };
  }
  if (e.xy[1] === '.') throw new Error('only staged changes: unstage it first');
  let moved = null;
  if (st && st.type !== 'dir') moved = trashEntry(g.ws(p), g.root.abs);
  const c = await g.run(GIT_PANEL_ARGS.restore([p]), { maxOut: 64 << 10 });
  if (c.code !== 0) {
    if (moved) { try { fs.renameSync(moved.dest, moved.abs); } catch { /* left in the trash: said below */ } }
    gitFailed(c, 'git checkout', g);
  }
  return { ok: true, action: 'restored', ...(moved ? { trash: pageOf(moved.dest) } : {}) };
}

// --- Git remotes: the Git panel's clone, fetch, pull, push and publish, its branches and a repository's remotes — and
// --- the credential each network command gets for itself alone. Every credential stays in the code container (Settings
// --- › Git hosts, kept there: code/server/githosts.mjs); this side never stores one and never has one before git asks:
// ---   HTTPS token  git's credential.helper (every helper the repository's configuration names cleared first) is the
// ---                image's bn-git-credential, which asks over the descriptor the network command alone inherits
// ---                (its fd 3, a socket pair: nothing else in the sandbox has it) — that question goes on to the code
// ---                container as an ASK frame, the answer (the token) back to the helper, and nothing keeps it here
// ---   SSH key      the private key never comes here: ssh (the image's, by its path, with -F /dev/null and every
// ---                option set here: known hosts the code container sends, its own ProxyCommand) talks to an agent
// ---                socket in a private folder of this operation, whose every request this side relays to the code
// ---                container — which signs (only an SSH login, once an operation) with the key it keeps
// --- The remote's URL is the one the page showed and you confirmed: re-read from the configuration here, refused when
// --- it changed meanwhile, and given to git through an alias no configuration can rewrite (url.<URL>.insteadOf and
// --- .pushInsteadOf for a random name — the longest possible match; git takes the longest), so remote.<name>.* of the
// --- repository (vcs, proxy, uploadpack, receivepack …) never applies either; every http.* that decides where the
// --- connection goes or whom it trusts is set for exactly that URL too (sslVerify, CA, proxy, client certificate,
// --- extra headers, redirects …: a URL-scoped value in the repository's configuration beats a plain one, never the
// --- exact URL's), one protocol only (GIT_ALLOW_PROTOCOL: https or ssh), no hook, filter, merge driver, signing
// --- program, submodule or housekeeping, a deadline. Pull is fetch, then a fast-forward only (merges and rebases are
// --- the terminal's, or Claude's).
const SSH = process.env.BN_SSH_BIN || firstFile(['/usr/bin/ssh', '/usr/local/bin/ssh', '/bin/ssh']);
const SSH_PROXY = process.env.BN_SSH_PROXY || '/usr/local/bin/bn-ssh-proxy';
export const GIT_CREDENTIAL = process.env.BN_GIT_CREDENTIAL || '/usr/local/bin/bn-git-credential';
const GIT_TMP = process.env.BN_GIT_TMP || '/tmp/bn-git';
const CA_BUNDLE = process.env.BN_CA_BUNDLE || firstFile(['/etc/ssl/certs/ca-certificates.crt', '/etc/ssl/cert.pem', '/etc/pki/tls/certs/ca-bundle.crt']);
const GIT_NET_DEADLINE = 300000, GIT_CLONE_DEADLINE = 900000;
const ASK_MAX = 8;           // credential questions or agent requests an operation may ask in all
export const REMOTE_NAME = /^(?!.*\.\.)(?!.*\.lock$)[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// a branch name the page may name: git's own rules (check-ref-format) are asked too
export const BRANCH_NAME = /^(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock\/|\.lock$))(?!.*[./]$)[A-Za-z0-9_][A-Za-z0-9._/+-]{0,199}$/;
const HOST_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$/;
const URL_USER = /^[A-Za-z0-9._-]{1,64}$/;
const URL_PATH = /^[A-Za-z0-9._~/@%+=,-]{1,1000}$/;
// parseRemoteUrl(u) -> {scheme: https|ssh, user, host (lower case), port (null: the default), path, form: url|scp, display}
// or throws why not: only https:// and ssh:// URLs and scp-like user@host:path — never http, git://, file://, a local
// path, a transport helper (ext::, fd::, <name>::), a password or token in the URL, an option-like host or path, a
// space or a control character. (code/server/gitremote.mjs has the same rules: the page's copy is checked there first.)
export function parseRemoteUrl(u) {
  if (typeof u !== 'string' || !u || u.length > 1200) throw new Error('a remote URL, please (https:// or ssh://, or user@host:path)');
  if (/[\x00-\x20\x7f-￿\\]/.test(u)) throw new Error('the URL has spaces, control or non-ASCII characters');
  if (GIT_HELPER.test(u)) throw new Error('a transport helper (name::address) is never used from here');
  let m = String(u).match(/^([A-Za-z0-9][A-Za-z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?$/);
  let scheme, auth, path, form = 'url';
  if (m) {
    scheme = m[1].toLowerCase();
    if (scheme !== 'https' && scheme !== 'ssh') throw new Error(scheme === 'http' ? 'plain http sends everything unencrypted: use https://' : `${scheme}:// is not used from here: https:// or ssh:// only`);
    auth = m[2]; path = m[3] || '';
  } else {
    // scp-like: [user@]host:path (no "/" before the colon; git reads it as ssh)
    m = String(u).match(/^(?:([^@/:]+)@)?([^@/:]+):(?!\/\/)(.+)$/);
    if (!m) throw new Error('not a remote URL (https://..., ssh://... or user@host:path); a local path is never used from here');
    scheme = 'ssh'; form = 'scp';
    auth = `${m[1] !== undefined ? `${m[1]}@` : ''}${m[2]}`; path = m[3];
  }
  const at = auth.lastIndexOf('@');
  const userinfo = at < 0 ? null : auth.slice(0, at);
  const hostport = at < 0 ? auth : auth.slice(at + 1);
  if (userinfo !== null && userinfo.includes(':')) throw new Error('the URL holds a password or token: take it out (Git hosts keep the credential)');
  if (userinfo !== null && !URL_USER.test(userinfo)) throw new Error('not a user name the URL may hold');
  const hp = String(hostport).match(/^([^:]+)(?::([0-9]{1,5}))?$/);
  if (!hp || !HOST_NAME.test(hp[1]) || hp[1].startsWith('-')) throw new Error('not a host name (letters, digits, dots and dashes)');
  if (form === 'scp' && hp[2] !== undefined) throw new Error('not a remote URL (user@host:path has no port: ssh://user@host:port/path)');
  const port = hp[2] === undefined ? null : Number(hp[2]);
  if (port !== null && (port < 1 || port > 65535)) throw new Error('not a port');
  const bare = form === 'url' ? path.replace(/^\//, '') : path;
  if (!bare || !URL_PATH.test(bare) || bare.startsWith('-') || bare.split('/').some((x) => x === '..' || x === '.')) throw new Error('not a repository path (letters, digits and ._~/@%+=,- only; no "..")');
  if (/%(2e|2f|5c|00)/i.test(bare)) throw new Error('an encoded ".", "/" or "\\" in the path: write it plainly');
  const host = hp[1].toLowerCase();
  const display = `${host}${port !== null ? `:${port}` : ''}/${bare.replace(/^~?\/*/, '').replace(/\.git\/?$/, '')}`;
  return { scheme, user: userinfo, host, port, path: bare, form, display };
}
// the host[:port] git names to a credential helper for an https URL (the default port left out)
const credHost = (p) => (p.port !== null && p.port !== 443 ? `${p.host}:${p.port}` : p.host);
// a known_hosts line the code container may send (or ssh may learn): [host]:port or host, a key type, its base64
const KNOWN_HOST = /^(\[[a-z0-9.-]{1,253}\]:[0-9]{1,5}|[a-z0-9.-]{1,253}) (ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]{16,2000}={0,2}$/;
export const knownHostOk = (l) => typeof l === 'string' && KNOWN_HOST.test(l);
const PEM = /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]{40,20000}\n-----END CERTIFICATE-----\n?(?:-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]{40,20000}\n-----END CERTIFICATE-----\n?){0,9}$/;
const SSH_PUB = /^ssh-ed25519 [A-Za-z0-9+/]{68}(={0,2})( [\x21-\x7e]{1,100})?$/;
const EGRESS_PROXY = /^http:\/\/[A-Za-z0-9.-]{1,253}:[0-9]{1,5}\/?$/;
// The built-in local git server (compose.localgit.yaml; code/server/githosts.mjs LOCALGIT): the terminal gateway's TLS listener
// gateway:8093 on the sandbox's own internal network. It is reached directly — never through the egress proxy, which refuses
// the stack's names by design — with every TERMINAL_EGRESS mode alike (the carve-out is the gateway's: git's smart HTTP paths
// to one service). Only this exact host and port; its certificate is the host's CA (auth.ca), as for any host with one.
export const LOCALGIT_NET = Object.freeze({ host: 'gateway', port: 8093 });
export const isLocalGit = (p) => p.scheme === 'https' && p.host === LOCALGIT_NET.host && p.port === LOCALGIT_NET.port;
// netProxyFor(parsed) -> the egress proxy a remote operation's git uses (HTTPS_PROXY as the sandbox has it), '' for none: always
// none for the built-in local git server
export const netProxyFor = (p) => (isLocalGit(p) ? '' : egressProxy());
const egressProxy = () => { const v = process.env.HTTPS_PROXY || process.env.https_proxy || ''; return EGRESS_PROXY.test(v) ? v.replace(/\/$/, '') : ''; };

// every http.* setting that decides where a request goes, whom it trusts or what it carries: set for the plain key and
// for the exact URL (gitNetConfig); a URL-scoped setting of the repository outside this list and NET_HTTP_HARMLESS is
// refused. (A client certificate — sslCert, sslKey and the proxy's — has no "none" value git takes: it only says who
// the client is to that same server, never where the request goes or whom it trusts, so it is left as it is.)
const NET_HTTP_KEYS = ['sslverify', 'sslcainfo', 'sslcapath', 'proxy', 'sslcertpasswordprotected', 'extraheader', 'cookiefile',
  'savecookies', 'emptyauth', 'followredirects', 'curloptresolve', 'proxysslcertpasswordprotected', 'proxyauthmethod', 'delegation', 'proactiveauth'];
const NET_HTTP_HARMLESS = ['postbuffer', 'lowspeedlimit', 'lowspeedtime', 'maxrequests', 'minsessions', 'useragent', 'version', 'sslversion',
  'sslcipherlist', 'pinnedpubkey', 'keepaliveidle', 'keepaliveinterval', 'keepalivecount', 'noepsv', 'ssltry', 'schannelcheckrevoke', 'schannelusesslcainfo',
  'sslbackend', 'sslcert', 'sslkey', 'proxysslcert', 'proxysslkey', 'proxysslcainfo'];
// what every remote operation's commands get on top of the Git panel's overrides (fetch, push, merge, clone)
export const GIT_NET_CONFIG = [
  ['fetch.recurseSubmodules', 'false'], ['fetch.writeCommitGraph', 'false'], ['fetch.bundleURI', ''], ['transfer.bundleURI', 'false'],
  ['transfer.credentialsInUrl', 'die'], ['push.gpgSign', 'false'], ['push.recurseSubmodules', 'no'], ['push.pushOption', ''], ['push.followTags', 'false'],
  ['merge.verifySignatures', 'false'], ['core.alternateRefsCommand', 'true'], ['ssh.variant', 'ssh'], ['credential.helper', ''],
  ['credential.interactive', 'false'], ['credential.useHttpPath', 'true'], ['clone.rejectShallow', 'false'],
];
// gitNetConfig(url, {token, ca, capath, proxy}) -> the overrides of one https operation: the credential helper (with a
// token: this image's, alone), and NET_HTTP_KEYS for http.* and http.<url>.*
export function gitNetConfig(url, { token = false, ca = CA_BUNDLE, capath, proxy = '' } = {}) {
  const out = token ? [['credential.helper', GIT_CREDENTIAL]] : [];
  const v = { sslverify: 'true', sslcainfo: ca, sslcapath: capath, proxy, sslcertpasswordprotected: 'false', extraheader: '',
    cookiefile: '', savecookies: 'false', emptyauth: 'false', followredirects: 'false', curloptresolve: '', proxysslcertpasswordprotected: 'false',
    proxyauthmethod: 'basic', delegation: 'none', proactiveauth: 'none' };
  for (const pre of ['http.', `http.${url}.`]) for (const k of NET_HTTP_KEYS) if (v[k] !== undefined) out.push([`${pre}${k}`, v[k]]);
  return out;
}
// netHttpRefused(text) -> the first URL-scoped http.<url>.<key> of `git config -z --get-regexp ^http\.` that is
// neither overridden nor harmless, or null
export function netHttpRefused(text) {
  for (const rec of String(text).split('\0')) {
    const key = rec.split('\n')[0];
    if (!key.startsWith('http.')) continue;
    const dot = key.lastIndexOf('.');
    if (dot <= 4) continue;   // http.<key>: overridden or harmless as it is (the plain key)
    const k = key.slice(dot + 1).toLowerCase();
    if (!NET_HTTP_KEYS.includes(k) && !NET_HTTP_HARMLESS.includes(k)) return key;
  }
  return null;
}
// sshCommand(dir, {proxy, strict}) -> GIT_SSH_COMMAND: the image's ssh with no configuration file (-F /dev/null:
// neither ~/.ssh/config nor /etc/ssh — no ProxyCommand, LocalCommand, Include …), this operation's known hosts and agent
// and identity (the public key, so that the agent's key is the only one offered), the egress proxy's way out
export function sshCommand(dir, { proxy = '', strict = true, ssh = SSH } = {}) {
  const o = ['BatchMode=yes', 'IdentitiesOnly=yes', `IdentityFile=${dir}/id.pub`, `IdentityAgent=${dir}/agent.sock`, `UserKnownHostsFile=${dir}/known_hosts`,
    'GlobalKnownHostsFile=/dev/null', `StrictHostKeyChecking=${strict ? 'yes' : 'accept-new'}`, 'UpdateHostKeys=no', 'HashKnownHosts=no', 'CheckHostIP=no',
    'VerifyHostKeyDNS=no', 'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no', 'HostbasedAuthentication=no', 'GSSAPIAuthentication=no',
    'PubkeyAuthentication=yes', 'ControlMaster=no', 'ControlPath=none', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no',
    'AddKeysToAgent=no', 'PKCS11Provider=none', 'ConnectTimeout=30', 'ServerAliveInterval=15', 'ServerAliveCountMax=4', 'LogLevel=ERROR',
    `ProxyCommand=${proxy ? `${SSH_PROXY} %h %p` : 'none'}`];
  return [ssh, '-F', '/dev/null', ...o.flatMap((x) => ['-o', x])].map(shq).join(' ');
}

// privateDir(p) -> p, a folder of this user's alone: made (mode 700) when it is not there; one that is there must be a
// real folder (never a link) owned by this user, and is set to mode 700 again (mkdir's mode applies only to a new one)
export function privateDir(p) {
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(p);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${printable(p, 200)} is not a folder`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${printable(p, 200)} is not this user's`);
  fs.chmodSync(p, 0o700);
  return p;
}
// opDir() -> a fresh private folder for one operation (its agent socket, known hosts, CA): /tmp/bn-git/op-XXXXXX
function opDir() {
  return fs.mkdtempSync(path.join(privateDir(GIT_TMP), 'op-'));
}
// lineReader(stream, max, onLine): newline-delimited lines of at most `max` bytes (a longer one ends the stream)
function lineReader(stream, max, onLine) {
  let buf = '';
  stream.on('data', (d) => {
    buf += d.toString('utf8');
    if (buf.length > max) { stream.destroy(); return; }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); }
  });
}
const CRED_FIELD = /^[\x21-\x7e]{1,1024}$/;
// credChannel(sock, nonce, ask, counter): the network command's fd 3 — bn-git-credential asks {nonce, protocol, host,
// path, username}; the question goes to the code container (ask), the answer back ({username, password} or {}), and
// this side keeps nothing of it
function credChannel(sock, nonce, ask, counter) {
  lineReader(sock, 8192, (line) => {
    let q = null;
    try { q = JSON.parse(line); } catch { /* below */ }
    const reply = (v) => { try { sock.write(`${JSON.stringify(v)}\n`); } catch { /* gone */ } };
    if (!q || q.nonce !== nonce || typeof q.host !== 'string' || typeof q.protocol !== 'string' || counter.n++ >= ASK_MAX) return reply({});
    ask({ kind: 'cred', protocol: printable(q.protocol, 16), host: printable(q.host, 300), path: typeof q.path === 'string' ? printable(q.path, 1000) : '',
      username: typeof q.username === 'string' ? printable(q.username, 200) : '' })
      .then((a) => reply(a && CRED_FIELD.test(a.username || '') && CRED_FIELD.test(a.password || '') ? { username: a.username, password: a.password } : {}), () => reply({}));
  });
}
// agentRelay(file, ask, counter) -> a server: an SSH agent's socket whose every request (a uint32 length, then the
// message; at most 256 KiB) goes to the code container and whose answer comes back as it is — at most 4 connections
const AGENT_MAX_MSG = 256 << 10;
export function agentRelay(file, ask, counter, { kind = 'agent', maxConns = 4 } = {}) {
  let conns = 0;
  const server = net.createServer((c) => {
    if (++conns > maxConns) { c.destroy(); return; }
    let buf = Buffer.alloc(0), busy = Promise.resolve();
    c.on('error', () => {});
    c.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len < 1 || len > AGENT_MAX_MSG) { c.destroy(); return; }
        if (buf.length < 4 + len) break;
        const msg = buf.subarray(4, 4 + len);
        buf = buf.subarray(4 + len);
        // (in order: one request at a time a connection, as the protocol has it)
        busy = busy.then(async () => {
          let out = Buffer.from([5]);   // SSH_AGENT_FAILURE
          if (counter.n++ < ASK_MAX * 4) {
            try {
              const a = await ask({ kind, data: msg.toString('base64') });
              const b = typeof a?.data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(a.data) ? Buffer.from(a.data, 'base64') : null;
              if (b && b.length >= 1 && b.length <= AGENT_MAX_MSG) out = b;
            } catch { /* a failure */ }
          }
          const h = Buffer.alloc(4); h.writeUInt32BE(out.length, 0);
          if (!c.destroyed) c.write(Buffer.concat([h, out]));
        });
      }
    });
  });
  server.on('error', () => {});   // (a failed listen: netSetup's wait says so; never this process's end)
  server.listen(file);
  return server;
}
// listening(server) -> resolves once it listens, rejects when it cannot (a path too long, taken …)
const listening = (s) => new Promise((resolve, reject) => {
  if (s.listening) { resolve(); return; }
  s.once('listening', resolve);
  s.once('error', (e) => reject(new Error(`the operation's agent socket: ${e.code || e.message}`)));
});
const closeServer = (s) => new Promise((r) => { if (!s) return r(); s.close(() => r()); setTimeout(r, 1000).unref(); });

// netSetup(dir, parsed, auth, ask) -> {add, config, fd3, servers, learned()}: what one network command needs for its
// remote (parsed: parseRemoteUrl) and credential — auth: {kind: none|token|ssh, publicKey (ssh), knownHosts: [lines]
// (ssh), ca: PEM (https, optional: instead of the image's CA bundle), learn: true (ssh: a host key not known yet is
// taken and handed back — the code container keeps it; only for a test the page asked for)}
async function netSetup(dir, parsed, url, auth, ask) {
  const counter = { n: 0 };
  const proxy = netProxyFor(parsed);
  const kind = auth?.kind;
  if (!['none', 'token', 'ssh'].includes(kind)) throw new Error('auth: none, token or ssh');
  if (parsed.scheme === 'https') {
    if (kind === 'ssh') throw new Error('an SSH key does not work for an https:// remote: connect the host with a token, or use the ssh URL');
    let ca = CA_BUNDLE;
    if (auth.ca !== undefined && auth.ca !== null) {
      if (typeof auth.ca !== 'string' || !PEM.test(auth.ca.replace(/\r\n/g, '\n'))) throw new Error('not a PEM certificate');
      ca = path.join(dir, 'ca.pem');
      fs.writeFileSync(ca, auth.ca, { mode: 0o600 });
    }
    if (!ca || !fs.existsSync(ca)) throw new Error('no CA certificates in the sandbox to check the server with');
    const capath = path.join(dir, 'capath');
    fs.mkdirSync(capath, { mode: 0o700 });   // (empty: no CA a configuration names is ever added)
    const nonce = crypto.randomBytes(16).toString('hex');
    // (HOME: this private folder — libcurl reads ~/.netrc, which the sandbox could fill with a credential of its own)
    const add = { HOME: dir, GIT_ALLOW_PROTOCOL: 'https', GIT_SSL_CAINFO: ca, GIT_SSL_CAPATH: capath, ...(kind === 'token' ? { BN_GIT_CRED_NONCE: nonce } : {}) };
    return { add, config: gitNetConfig(url, { token: kind === 'token', ca, capath, proxy }),
      fd3: kind === 'token' ? (s) => credChannel(s, nonce, ask, counter) : undefined, servers: [], learned: () => [] };
  }
  if (kind === 'token') throw new Error('a token does not work for an ssh remote: connect the host with an SSH key, or use the https:// URL');
  if (kind !== 'ssh') throw new Error('an ssh remote needs an SSH key: connect the host with one (Git hosts)');
  if (!SSH_PUB.test(auth.publicKey || '')) throw new Error('not an ed25519 public key');
  const lines = Array.isArray(auth.knownHosts) ? auth.knownHosts : [];
  if (lines.length > 32 || !lines.every(knownHostOk)) throw new Error('bad known hosts');
  fs.writeFileSync(path.join(dir, 'known_hosts'), lines.map((l) => `${l}\n`).join(''), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'id.pub'), `${auth.publicKey}\n`, { mode: 0o600 });
  const servers = [agentRelay(path.join(dir, 'agent.sock'), ask, counter)];
  try { await Promise.all(servers.map(listening)); } catch (e) { await Promise.all(servers.map(closeServer)); throw e; }
  const add = { HOME: dir, GIT_ALLOW_PROTOCOL: 'ssh', GIT_SSH_COMMAND: sshCommand(dir, { proxy, strict: auth.learn !== true }), GIT_SSH_VARIANT: 'ssh', SSH_ASKPASS_REQUIRE: 'never',
    ...(proxy ? { HTTPS_PROXY: proxy } : {}) };
  const learned = () => {
    let t = '';
    try { t = fs.readFileSync(path.join(dir, 'known_hosts'), 'utf8'); } catch { /* none */ }
    return t.split('\n').map((l) => l.trim()).filter((l) => knownHostOk(l) && !lines.includes(l)).slice(0, 8);
  };
  return { add, config: [], fd3: undefined, servers, learned };
}
// netWhy(r) -> what a failed network command says, its last meaningful line (git's own wording; never a credential:
// git does not print one)
function netWhy(r) {
  if (r.timedOut) return 'no answer in time';
  const lines = `${r.err || ''}`.split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !/^(remote: )?(Counting|Compressing|Receiving|Resolving|Writing|Enumerating|Total|Delta)/.test(l));
  const hint = lines.find((l) => /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No .* host key is known/i.test(l)) ? 'the server\'s host key is not the one known for it (Git hosts › Test connection shows it)'
    : lines.find((l) => /Permission denied \(publickey/i.test(l)) ? 'the server did not accept the SSH key (add the public key to the repository or your account)'
      : lines.find((l) => /Authentication failed|could not read (Username|Password)|unable to get password|terminal prompts disabled|401|403/i.test(l)) ? 'the server did not accept the credential (or the repository does not exist for it)' : '';
  const last = printable(lines.slice(-2).join(' — ') || `exit ${r.code}`, 400);
  return hint ? `${hint}: ${last}` : last;
}
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
async function revParse(g, ref) {
  const r = await g.run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { maxOut: 4096 });
  const v = r.code === 0 ? r.out.toString('utf8').trim() : '';
  return SHA.test(v) ? v : null;
}
// branchOk(git, name) -> true for a branch name git takes (our rules, then `git check-ref-format`)
async function branchOk(git, name) {
  if (typeof name !== 'string' || !BRANCH_NAME.test(name)) return false;
  const r = await runCapped(git, ['check-ref-format', `refs/heads/${name}`], { cwd: WORKSPACE, env: gitEnv(), timeoutMs: 5000, maxOut: 1024 });
  return r.code === 0;
}
// the URL(s) the configuration names for a remote (as git reads them, includes and all): url, pushurl
async function remoteUrls(g, name) {
  const get = async (k) => {
    const r = await g.run(['config', '-z', '--get-all', `remote.${name}.${k}`], { maxOut: 64 << 10 });
    return r.code === 0 ? r.out.toString('utf8').split('\0').filter(Boolean).slice(0, 16) : [];
  };
  return { urls: await get('url'), pushUrls: await get('pushurl') };
}
// mergeDriverOverrides(text) -> merge.<name>.driver set to a program that is not there, for every merge driver the
// configuration defines (a fast-forward never runs one; this is the second lock)
const mergeDriverOverrides = (text) => [...new Set(String(text).split('\0').map((r) => r.split('\n')[0].match(/^merge\.(.+)\.driver$/)?.[1]).filter(Boolean))]
  .slice(0, GIT_DRIVERS_MAX).map((n) => [`merge.${n}.driver`, '/dev/null/no-merge-driver']);

// git.repos {root} -> {repos: [{path, kind: dir|file}], above}: the root itself when it is a repository, and the folders
// in it (two levels down, never through a link, not the trash or dependencies) that are — paths relative to the root;
// above: the nearest folder around the root, up to its top (the workspace itself, never beyond), that is a repository —
// the one the root's files are in, as the page names it (relative to the workspace), or null. The root was checked to be
// a real folder with no link on its way (rootArg), so every folder around it is one too. No git runs for this.
// files: true (JON-1059, the workspace only) also lists, as `folders`, the folders directly in it that are no repository but hold a common
// project file (PROJECT_FILES) — a folder made in the terminal with a package.json is a project too; at most `max`, no link followed
// (lstat: a link to a file or a folder is not a mark), the same skipped names. An older daemon ignores the field: no `folders`.
const PROJECT_FILES = ['package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'deno.json', 'index.html'];
export function gitRepos({ depth = 2, max = 50, root = WS_ROOT, files = false } = {}) {
  const out = [];
  const has = (abs) => { try { const st = fs.lstatSync(path.join(abs, '.git')); return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null; } catch { return null; } };
  const top = has(root.abs);
  if (top) out.push({ path: '', kind: top });
  let above = null;
  if (!top && root.rel) {
    const parts = root.rel.split('/');
    for (let i = parts.length - 1; i >= 0 && above === null; i--) {
      const r = parts.slice(0, i).join('/');
      if (has(r ? path.join(root.top, r) : root.top)) above = pageOf(r ? path.join(root.top, r) : root.top);
    }
  }
  const walk = (rel, d) => {
    if (out.length >= max || d > depth) return;
    let ents = [];
    try { ents = fs.readdirSync(path.join(root.abs, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (out.length >= max) return;
      if (!e.isDirectory() || FIND_SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!gitPathOk(r)) continue;
      const k = has(path.join(root.abs, r));
      if (k) out.push({ path: r, kind: k });
      else walk(r, d + 1);
    }
  };
  walk('', 1);
  const folders = [];
  if (files && !root.rel) {
    const marked = (abs) => PROJECT_FILES.some((f) => { try { return fs.lstatSync(path.join(abs, f)).isFile(); } catch { return false; } });
    let ents = [];
    try { ents = fs.readdirSync(root.abs, { withFileTypes: true }); } catch { ents = []; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (folders.length >= max) break;
      if (!e.isDirectory() || FIND_SKIP.has(e.name) || e.name.startsWith('.') || !gitPathOk(e.name) || out.some((r) => r.path === e.name)) continue;
      if (!has(path.join(root.abs, e.name)) && marked(path.join(root.abs, e.name))) folders.push({ path: e.name });
    }
  }
  return { repos: out, truncated: out.length >= max, above, ...(files && !root.rel ? { folders } : {}) };
}

// git.heads {repos: [repo…]} -> {heads: [{repo, branch, head} | {repo, error}]} (JON-1430): for each repository folder (named as git.remote.state's
// `repo`, resolved by repoRoot), the branch its HEAD names and that branch's commit, read from the files under its .git — no git
// process (a cheap look, for the automatic pushes to ask every few seconds), and no link followed: `.git` is a real folder, or a
// file "gitdir: <path>" (a worktree) whose folder is inside the same top and reached through real folders only; HEAD, the loose
// ref and packed-refs are small regular files. head: null when the branch has no commit yet; branch and head null for a detached HEAD.
// A head is given only as 40 (or 64) lowercase hex characters. At most 100 repositories; one that cannot be read is its own error entry.
export const HEADS_MAX = 100;
const HEADS_NOLIST = 'repos: a list of repository folders';
const HEADS_TOOMANY = 'repos: at most 100 repositories';
const HEADS_FILE_MAX = 4096, HEADS_PACKED_MAX = 1 << 20;
// noLinksTo(abs, top) -> whether every part of abs below top is a real folder (lstat), and abs is top or inside it
function noLinksTo(abs, top) {
  if (abs !== top && !abs.startsWith(top + '/')) return false;
  let p = top;
  for (const seg of abs.slice(top.length).split('/').filter(Boolean)) {
    p = path.join(p, seg);
    if (!isDirHere(p)) return false;
  }
  return true;
}
// smallFile(abs, cap) -> the text of a regular file (not a link) of at most cap bytes, or null. Opened O_NOFOLLOW|O_NONBLOCK and
// checked on the open file (fstat), as the other reads here: a file swapped for a link, a FIFO or a device after a look at it
// is never followed, waited on or read without end (the look runs every few seconds on this daemon's one thread)
function smallFile(abs, cap) {
  let fd;
  try { fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > cap) return null;
    return readSlice(fd, 0, st.size).toString('utf8');
  } catch { return null; } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
}
const headBranchOk = (b) => typeof b === 'string' && b.length > 0 && b.length <= 255 && !/[\0-\x1f\x7f\\]/.test(b) && b.split('/').every((s) => s && s !== '.' && s !== '..');
function headsOf(repo) {
  let root;
  try { root = repoRoot(repo); } catch (e) { return { error: printable(e.message, 200) }; }
  const dot = path.join(root.abs, '.git');
  let st;
  try { st = fs.lstatSync(dot); } catch { return { error: GIT_REASONS.notRepo }; }
  let gitdir = dot;
  if (st.isFile()) {
    const m = (smallFile(dot, HEADS_FILE_MAX) ?? '').match(/^gitdir: ([^\n\0]{1,1024})\n?$/);
    if (!m) return { error: 'its .git file is not a git folder link' };
    gitdir = path.resolve(root.abs, m[1]);
    if (!noLinksTo(gitdir, root.top)) return { error: 'its git folder is not inside the project folders (or a link is on the way)' };
  } else if (!st.isDirectory()) return { error: 'its .git is not a folder' };
  let common = gitdir;
  const cd = smallFile(path.join(gitdir, 'commondir'), HEADS_FILE_MAX);
  if (cd !== null) {
    common = path.resolve(gitdir, cd.trim());
    if (!noLinksTo(common, root.top)) return { error: 'its common git folder is not inside the project folders (or a link is on the way)' };
  }
  if (isDirHere(path.join(common, 'reftable'))) return { error: 'this repository keeps its references in a format that is not read here' };
  const headText = smallFile(path.join(gitdir, 'HEAD'), HEADS_FILE_MAX);
  if (headText === null) return { error: 'its HEAD cannot be read' };
  const line = headText.split('\n')[0].trim();
  const ref = line.match(/^ref: (.+)$/);
  if (!ref) return SHA.test(line) ? { branch: null, head: null } : { error: 'its HEAD is not understood' };
  const b = ref[1].match(/^refs\/heads\/(.+)$/)?.[1];
  if (!b) return { branch: null, head: null };
  if (!headBranchOk(b)) return { error: 'its branch name is not one read here' };
  let head = null;
  const dir = path.join(common, 'refs/heads', path.dirname(b) === '.' ? '' : path.dirname(b));
  // (a folder of the branch's name that is not there: the ref is packed, or not there; one that is a link: not read)
  let linked = false;
  for (let q = dir; q !== path.join(common, 'refs') && !linked; q = path.dirname(q)) { try { linked = !fs.lstatSync(q).isDirectory(); } catch { /* not there */ } }
  if (!linked) {
    const loose = smallFile(path.join(dir, path.basename(b)), HEADS_FILE_MAX);
    if (loose !== null) { const t = loose.trim(); if (SHA.test(t)) head = t; }
    else {
      const packed = smallFile(path.join(common, 'packed-refs'), HEADS_PACKED_MAX);
      if (packed !== null && packed.includes(` refs/heads/${b}`)) for (const l of packed.split('\n')) {
        const mm = l.trim().match(/^([0-9a-f]{40}(?:[0-9a-f]{24})?) (.+)$/);
        if (mm && mm[2] === `refs/heads/${b}`) { head = mm[1]; break; }
      }
    }
  }
  return { branch: b, head };
}
export function gitHeads(req) {
  const repos = req?.repos;
  if (!Array.isArray(repos)) throw new Error(HEADS_NOLIST);
  if (repos.length > HEADS_MAX) throw new Error(HEADS_TOOMANY);
  return { heads: repos.map((r) => {
    const name = typeof r === 'string' ? r.slice(0, 1024) : '';
    return { repo: name, ...headsOf(r) };
  }) };
}

// gitInitIn(abs, git) -> {git: true} or {git: false, gitError}: `git init` in a folder — no template (no hook, no
// sample), the first branch main, nothing of the sandbox's own git configuration
async function gitInitIn(abs, { git = GIT } = {}) {
  const r = await runCapped(git, [...GIT_PRE, 'init', '--quiet', '--template=', '--initial-branch=main'],
    { cwd: abs, env: gitEnv(GIT_PANEL_CONFIG, {}, { ceiling: path.dirname(abs) }), timeoutMs: 20000, maxOut: 16 << 10 });
  return r.code === 0 ? { git: true } : { git: false, gitError: r.missing ? 'git is not installed in the sandbox' : `git init: ${gitWhy(r)}` };
}
// project.create {root, git} — a new project's folder: "/workspace/<folder>" that is not there yet (its parent a real
// folder of the workspace, never through a link), made, then (git: true) `git init` in it
export async function projectCreate(req, { git = GIT } = {}) {
  const v = req?.root;
  if (typeof v !== 'string' || v.length > 1024 || !v.startsWith(`${WORKSPACE}/`) || !rootRel(v.slice(WORKSPACE.length + 1))) throw new Error('not a folder name for the workspace');
  const r = v.slice(WORKSPACE.length + 1);
  const parent = path.dirname(r);
  if (parent !== '.' && statRel(parent)?.type !== 'dir') throw new Error('its parent folder is not there (or a link is on its way)');
  if (statRel(r)) throw new Error('something of that name is there already');
  const abs = path.join(WORKSPACE, r);
  fs.mkdirSync(abs, { mode: 0o755 });
  if (statRel(r)?.type !== 'dir') throw new Error('the new folder is not a folder any more');
  if (req.git !== true) return { ok: true, root: r, git: false };
  return { ok: true, root: r, ...(await gitInitIn(abs, { git })) };
}
// project.check {roots: [abs…]} -> {roots: [{root, type: dir|missing|link|other|bad, git, real}]}: whether the folders
// the code container names (projects', open sessions') are there — a real folder (never through a link) — a git
// repository (a .git in it), and where each leads (real: its realpath when that is in the workspace, else null). Quick:
// a folder's own Claude Code configuration is project.settings' (a walk of the whole folder)
export const CHECK_ROOTS = 64;
// rootType(r) -> dir | missing | link | other: what a workspace-relative folder is, every part looked at (lstat)
function rootType(r) {
  let p = WORKSPACE;
  for (const seg of r ? r.split('/') : []) {
    p = path.join(p, seg);
    let st;
    try { st = fs.lstatSync(p); } catch { return 'missing'; }
    if (st.isSymbolicLink()) return 'link';
    if (!st.isDirectory()) return 'other';
  }
  return 'dir';
}
export function projectCheck(req) {
  const list = Array.isArray(req?.roots) ? req.roots.slice(0, CHECK_ROOTS) : [];
  return { roots: list.map((v) => {
    if (typeof v !== 'string') return { root: '', type: 'bad', git: false, real: null };
    // a folder of this computer: here (a top of its own), or not (yet: the sandbox restarts to see it)
    if (HOST_TOPS.includes(v)) {
      let st = null;
      try { st = fs.lstatSync(v); } catch { /* gone */ }
      let isGit = false;
      try { fs.lstatSync(path.join(v, '.git')); isGit = true; } catch { /* none */ }
      return { root: v, type: !st ? 'missing' : st.isDirectory() ? 'dir' : 'other', git: isGit, real: st?.isDirectory() ? v : null };
    }
    if (storeCwdOk(v) && !v.startsWith(`${WORKSPACE}/`) && v !== WORKSPACE) return { root: v, type: 'unmounted', git: false, real: null };
    const r = v === WORKSPACE ? '' : v.startsWith(`${WORKSPACE}/`) ? v.slice(WORKSPACE.length + 1) : null;
    if (r === null || (r !== '' && !rootRel(r))) return { root: printable(v, 300), type: 'bad', git: false, real: null };
    const type = rootType(r);
    let isGit = false;
    if (type === 'dir') { try { fs.lstatSync(path.join(WORKSPACE, r, '.git')); isGit = true; } catch { /* none */ } }
    let real = null;
    try { const x = fs.realpathSync(path.join(WORKSPACE, r)); real = inside(x) ? x : null; } catch { /* not there */ }
    return { root: v, type, git: isGit, real };
  }) };
}

// --- a folder's own Claude Code configuration (project.settings): what Claude Code started there reads of it ---
// A session in a project's folder runs Claude Code with --project-config-root=<that folder> (bn-coded allows only the
// folder it runs in: it only narrows), so it reads: the folder's .claude/ — settings.json and settings.local.json
// (hooks, permission rules, env, …), and the commands, agents, output styles, skills, workflows and routines whose front
// matter can grant tools (allowed-tools), declare hooks or MCP servers — and its .mcp.json; and from every folder above it
// up to the git root (the first with a .git; else /workspace) those six .claude/ trees too — no settings, no .mcp.json,
// and no .claude/ below it (the flag turns that discovery off). A cloned repository's, or a monorepo's above it, can
// run commands or silence the page's permission cards, so the code container applies them only once you trusted exactly
// these files (their hash). Read as Claude Code reads them — through links, but only what is in the workspace (a link
// out of it is named, never read), names in any case (a macOS workspace is case-insensitive); a FIFO or device is never
// opened. Bounded, each part on its own: at most CONFIG_FILES rows (files, links, folders by their name alone …),
// CONFIG_BYTES in all, CONFIG_FILE each, CONFIG_DEPTH folders deep — beyond that, that part cannot be verified (and is
// never trusted: the other tools' rows past their cap never cost Claude Code's part); in a linked git worktree or a
// submodule (Claude Code reads another checkout's configuration then), neither can.
export const CONFIG_FILES = 500, CONFIG_BYTES = 2 << 20, CONFIG_FILE = 256 << 10, CONFIG_DEPTH = 12, CONFIG_SHOWN = 3 << 20;
// the .claude/ trees Claude Code reads from the folders above the project's (to the git root)
export const CONFIG_SURFACES = Object.freeze(['commands', 'agents', 'output-styles', 'skills', 'workflows', 'routines']);
// Other tools' own configuration in the folder itself — your subscriptions' agents start there from the Code page and
// read it as it is: Codex's .codex/ (config.toml: MCP servers, hooks), Cursor's .cursor/ (mcp.json, hooks.json, rules,
// cli.json), Grok's .grok/, Gemini CLI's .gemini/, Copilot's .copilot/ and everything of .github/ (mcp.json, lsp.json —
// it launches the command that names —, extensions/, hooks/, skills/, agents/ …: all of it but GITHUB_INERT, so a file
// of a kind Copilot reads next is listed before it is read), the agents' shared .agents/ (skills), a lsp.json or
// .lsp.json, VS Code's .vscode/mcp.json (older Copilot CLIs read it); and above the folder, the .claude/settings*.json
// and .claude/plugins/ Grok and Copilot read there (Claude Code does not). Listed and hashed with Claude Code's: one
// trust covers both, and an agent starts in a project's folder only while it holds (code/server). In the folder itself
// and in every folder above it to the git root (the tools read theirs there too), as Claude Code's .claude/ trees.
// Instructions alone (AGENTS.md, .cursorrules, copilot-instructions.md, .github/instructions/) are read as
// instructions, as CLAUDE.md is: not listed.
export const AGENT_TREES = Object.freeze(['.codex', '.cursor', '.grok', '.gemini', '.copilot', '.agents', '.claude-plugin']);
export const AGENT_FILES = Object.freeze(['lsp.json', '.lsp.json']);
// What the pinned Copilot CLI reads of .github/ (audited for COPILOT_AUDITED — code/test checks the image's pin is that
// one: a new pin means a new audit): its folders, read whole; any other folder there is listed by its name alone (no
// pinned tool reads it: its name is in the hash, not what it holds — trustable); every file directly under .github/ is
// read whole but GitHub's own (GITHUB_INERT), images and the instruction files (read as instructions, as CLAUDE.md is)
export const COPILOT_AUDITED = '1.0.116';
export const COPILOT_GITHUB_DIRS = Object.freeze(['agents', 'copilot', 'extensions', 'hooks', 'skills', 'plugin']);
export const GITHUB_INSTRUCTIONS = Object.freeze(['copilot-instructions.md', 'instructions']);
// the files directly in .github/ that the pinned Copilot reads (listed whole, as every file there but GitHub's own is;
// never a row by its name alone: code/server/trust.mjs refuses one)
export const COPILOT_GITHUB_FILES = Object.freeze(['mcp.json', 'lsp.json', 'allowed_models.txt', 'plugin.json']);
export const GITHUB_INERT = Object.freeze(['codeowners', 'dependabot.yml', 'dependabot.yaml', 'funding.yml', 'release.yml', 'release.yaml',
  'labeler.yml', 'labeler.yaml', 'stale.yml', 'stale.yaml', 'release-drafter.yml', 'release-drafter.yaml', 'settings.yml', 'renovate.json', 'security.md',
  'contributing.md', 'code_of_conduct.md', 'support.md', 'pull_request_template.md']);
const IMAGE = /\.(png|jpe?g|gif|svg|webp|ico)$/i;
// settingsFiles(abs, {text}) -> {files, hash, verifiable, over, agentHash, agentVerifiable, agentOver, plugins …}: what
// a folder's own configuration is, in two parts, each hashed and bounded on its own:
//   Claude Code's — what Claude Code reads (v0.23.0's listing): every file of abs/.claude and abs/.mcp.json (names
//     relative to abs), and of the six .claude trees of the folders above it to the git root (names absolute), never
//     /workspace's own (your settings, not the project's); hash, verifiable, over. Claude Code on Bedrock and Claude on
//     your plan decide on this part alone.
//   the other tools' — what your subscriptions' agents read besides (AGENT_TREES, .github/, a lsp.json, .vscode/mcp.json,
//     and above it the .claude settings and plugins Grok and Copilot load, a .mcp.json there); agentHash,
//     agentVerifiable, agentOver. An agent needs both parts.
// files: both parts' rows, sorted by name — {name, type: file|link|big|other|name, size, sha256, target, text, at,
// surface}; type name: a folder listed by its name alone. verifiable: each was read whole as text and the bounds held
// (a link out of the workspace, a big file, a FIFO, a link to a folder, a .claude that is a link, a folder that cannot
// be listed are not); over: why not (null: fine). text false: no texts (the hashes alone — what a start compares)
export function settingsFiles(abs, { text = false, account = null, root = SUBS_ROOT, frame = MAX_FRAME } = {}) {
  // one part's rows and bounds (cut: its texts no longer shown — past CONFIG_SHOWN, in an answer with texts only: the
  // walk goes on, every row listed as a start lists it, so the hash the dialog trusts is the one a start compares)
  const part = () => ({ files: [], over: null, cut: null, bytes: 0, shown: 0 });
  // (plug: the project's own .claude/plugins/ — in Claude Code's hash, as v0.23.0 lists it, but judged with the other
  // tools' part, with bounds of its own: a plugin file that cannot be read or shown, or too many of them, never costs
  // Claude Code's part)
  const claude = part(), agent = part(), plug = part();
  // add(P, row): a row of that part — at most CONFIG_FILES each, whatever kind (a file, a link, a folder by its name
  // alone …): beyond, that part alone is over (the other's rows are its own); full(P): no room left (said so)
  const full = (P) => { if (P.files.length < CONFIG_FILES) return false; P.over ??= `more than ${CONFIG_FILES} files`; return true; };
  const add = (P, row) => { if (!full(P)) P.files.push(row); };
  const one = (P, name, p) => {
    if (full(P)) return;
    let lst;
    try { lst = fs.lstatSync(p); } catch (e) { if (e.code !== 'ENOENT') P.over ??= 'a folder that could not be read'; return; }
    const target = lst.isSymbolicLink() ? (() => { try { return printable(fs.readlinkSync(p), 1000); } catch { return '?'; } })() : null;
    const real = confine(p);
    let st = null;
    try { st = real ? fs.statSync(real) : null; } catch { st = null; }
    if (target !== null && (!real || !st)) { add(P, { name, type: 'link', target, sha256: sha256(`link:${target}`) }); return; }
    if (!st || !st.isFile()) { add(P, { name, type: 'other', target, sha256: sha256(`other:${target ?? ''}`) }); return; }
    if (st.size > CONFIG_FILE) { add(P, { name, type: 'big', target, size: st.size, sha256: sha256(`big:${st.size}:${st.mtimeMs}`) }); return; }
    const b = readRegular(real, CONFIG_FILE);
    if (!b) { add(P, { name, type: 'other', target, sha256: sha256(`other:${target ?? ''}`) }); return; }
    P.bytes += b.length;
    if (P.bytes > CONFIG_BYTES) P.over ??= `more than ${CONFIG_BYTES >> 20} MiB in all`;
    const readable = isUtf8Buf(b);
    const row = { name, type: target ? 'link' : 'file', target, size: b.length, sha256: sha256(b), readable };
    if (text) {
      row.text = null;
      if (readable && !P.over && !P.cut) {
        const t = b.toString('utf8');
        P.shown += JSON.stringify(t).length;
        if (P.shown > CONFIG_SHOWN) P.cut = 'too much to show'; else row.text = t;
      }
    }
    add(P, row);
  };
  const walk = (P, dir, rel, depth) => {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { P.over ??= 'a folder that could not be read'; return; }
    for (const d of list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (P.over) return;
      const name = `${rel}/${d.name}`, p = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (depth >= CONFIG_DEPTH) { P.over = `folders more than ${CONFIG_DEPTH} deep`; return; }
        walk(P, p, name, depth + 1);
        continue;
      }
      if (full(P)) return;
      one(P, name, p);
    }
  };
  // a .claude (or one of its trees): a folder is walked; anything else there (a link, a file) is one entry — never
  // trustable
  const tree = (P, p, name) => {
    let c;
    try { c = fs.lstatSync(p); } catch (e) { c = null; if (e.code !== 'ENOENT') P.over ??= 'a folder that could not be read'; }
    if (c?.isDirectory()) walk(P, p, name, 1);
    else if (c?.isSymbolicLink()) {
      const target = (() => { try { return printable(fs.readlinkSync(p), 1000); } catch { return '?'; } })();
      add(P, { name, type: 'link', target, sha256: sha256(`link:${target}`) });
    } else if (c) add(P, { name, type: 'other', target: null, sha256: sha256('other:') });
  };
  // a folder by its name alone (no tool reads what it holds): its name in the hash
  const nameOnly = (P, name) => add(P, { name, type: 'name', target: null, sha256: sha256('name:'), readable: true });
  // the folder's real entries (never a lookup by spelling: a disk that folds names opens .curſor as .cursor), each
  // compared folded; a folder that is there but cannot be listed: the parts it belongs to unverifiable (what it holds
  // is not known) — both by default, the other tools' part alone for a folder of their own trees
  const entries = (dir, parts = [claude, agent]) => {
    try { return fs.readdirSync(dir).sort(); } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') for (const P of parts) P.over ??= 'a folder that could not be read';
      return [];
    }
  };
  const named = (dir, want, parts) => entries(dir, parts).filter((x) => fold(x) === want);
  // .git here: a folder with its HEAD (the git root: nothing above it is read), a file (a linked worktree or a
  // submodule), or none (an empty .git folder does not end the walk up)
  const gitOf = (dir) => {
    for (const n of named(dir, '.git')) {
      let st;
      try { st = fs.lstatSync(path.join(dir, n)); } catch { continue; }
      if (!st.isDirectory()) return 'file';
      try { if (fs.lstatSync(path.join(dir, n, 'HEAD')).isFile()) return 'dir'; } catch { /* no HEAD: not a repository */ }
    }
    return null;
  };
  // where each row came from (the code container checks it against the row's name and the project's folder, and takes
  // whose configuration it is — and so which part it is in — from the surface, never from a search of the name): at —
  // '' for the folder itself, else the folder above it that was read —, surface — what was read there, as named there
  const from = (P, at, surface, fn) => { const k = P.files.length; fn(); for (const f of P.files.slice(k)) { f.at = at; f.surface = surface; } };
  // Claude Code's part: the folder's own .claude/ and .mcp.json
  // (the folder's own .claude/: walked as a tree is, its plugins/ folder — in any spelling — into the plugin part)
  const ownClaude = (p, name) => {
    let c;
    try { c = fs.lstatSync(p); } catch (e) { c = null; if (e.code !== 'ENOENT') claude.over ??= 'a folder that could not be read'; }
    if (!c?.isDirectory()) { tree(claude, p, name); return; }
    let list;
    try { list = fs.readdirSync(p, { withFileTypes: true }); } catch { claude.over ??= 'a folder that could not be read'; return; }
    for (const d of list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const P = fold(d.name) === 'plugins' ? plug : claude;
      if (P.over) continue;
      const rel = `${name}/${d.name}`, q = path.join(p, d.name);
      if (d.isDirectory()) walk(P, q, rel, 2);
      else if (!full(P)) one(P, rel, q);
    }
  };
  for (const n of named(abs, '.claude')) from(plug, '', n, () => from(claude, '', n, () => ownClaude(path.join(abs, n), n)));
  for (const n of named(abs, '.mcp.json')) from(claude, '', n, () => one(claude, n, path.join(abs, n)));
  // the other tools' part (AGENT_TREES …) in a folder: dir's (at: '' for the project's own, else that folder). A .github
  // or .vscode that is a link is named as one (never read through: never trustable)
  const agentConfig = (dir, at) => {
    const nameOf = (n) => (at ? path.join(at, n) : n);
    const all = entries(dir, [agent]);
    const of = (want) => all.filter((x) => fold(x) === want);
    for (const top of AGENT_TREES) for (const n of of(top)) from(agent, at, n, () => tree(agent, path.join(dir, n), nameOf(n)));
    const folderOf = (n) => {
      let st;
      try { st = fs.lstatSync(path.join(dir, n)); } catch { return false; }
      if (st.isSymbolicLink()) { from(agent, at, n, () => tree(agent, path.join(dir, n), nameOf(n))); return false; }
      return st.isDirectory();
    };
    for (const g of of('.github')) {
      if (!folderOf(g)) continue;
      for (const n of entries(path.join(dir, g), [agent])) {
        // (its entries count as the other tools' rows: past their cap, nothing more is looked at — theirs alone is over)
        if (full(agent)) break;
        const f = fold(n), p = path.join(dir, g, n), rowName = nameOf(`${g}/${n}`);
        // (each entry looked at once, never through a link: lstat)
        let st = null;
        try { st = fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') continue; }
        const file = st?.isFile() === true, folder = st?.isDirectory() === true;
        // (the instruction files, a real file or folder: instructions, as CLAUDE.md is — a link there is not)
        if (GITHUB_INSTRUCTIONS.includes(f) && (file || folder)) continue;
        if (file) {
          if (GITHUB_INERT.includes(f) || IMAGE.test(f)) continue;
          from(agent, at, `${g}/${n}`, () => one(agent, rowName, p));
        // (Copilot's folders — and a folder named like a file it reads, mcp.json/ …: what it holds, never its name alone)
        } else if (folder && (COPILOT_GITHUB_DIRS.includes(f) || COPILOT_GITHUB_FILES.includes(f))) from(agent, at, `${g}/${n}`, () => tree(agent, p, rowName));
        // (a real folder no pinned tool reads: its name alone)
        else if (folder) from(agent, at, `${g}/${n}`, () => nameOnly(agent, rowName));
        // (anything else — a link, whatever its name, a FIFO, a socket, a device, one that could not be looked at: a
        // row that is never trusted)
        else from(agent, at, `${g}/${n}`, () => tree(agent, p, rowName));
      }
    }
    for (const v of of('.vscode')) {
      if (folderOf(v)) for (const n of named(path.join(dir, v), 'mcp.json', [agent])) from(agent, at, `${v}/${n}`, () => one(agent, nameOf(`${v}/${n}`), path.join(dir, v, n)));
    }
    for (const f of AGENT_FILES) for (const n of of(f)) from(agent, at, n, () => one(agent, nameOf(n), path.join(dir, n)));
  };
  agentConfig(abs, '');
  // the folders above it, to the git root — never the workspace itself (its .claude is your own: the Workspace's, not a
  // project's). Above a folder of this computer (its path in the sandbox: folders Docker made for its mount, or what
  // else is mounted there), up to / — anything there is read by Claude Code too, so it is listed (outside every top:
  // never verifiable, never trusted)
  let g = gitOf(abs);
  if (g === 'file') {
    for (const P of [claude, agent]) P.over ??= 'a linked git worktree or a submodule (Claude Code reads another checkout\'s configuration then)';
  }
  const hostTop = topOf(abs) !== null && topOf(abs) !== WORKSPACE;
  for (let d = path.dirname(abs); g === null && !claude.over && abs !== WORKSPACE && d !== WORKSPACE && (hostTop || inside(d)); d = path.dirname(d)) {
    g = gitOf(d);
    if (g === 'file') {
      for (const P of [claude, agent]) P.over = 'a linked git worktree or a submodule above it (Claude Code reads another checkout\'s configuration then)';
      break;
    }
    for (const c of named(d, '.claude')) {
      const cp = path.join(d, c);
      let st;
      try { st = fs.lstatSync(cp); } catch { continue; }
      if (!st.isDirectory()) { from(claude, d, c, () => tree(claude, cp, cp)); continue; }
      for (const sname of entries(cp)) {
        const low = fold(sname);
        if (CONFIG_SURFACES.includes(low)) from(claude, d, `${c}/${sname}`, () => tree(claude, path.join(cp, sname), path.join(cp, sname)));
        // (its plugins and settings: Grok and Copilot load them from the folders above too — the other tools' part)
        else if (low === 'plugins') from(agent, d, `${c}/${sname}`, () => tree(agent, path.join(cp, sname), path.join(cp, sname)));
        else if (low === 'settings.json' || low === 'settings.local.json') from(agent, d, `${c}/${sname}`, () => one(agent, path.join(cp, sname), path.join(cp, sname)));
      }
    }
    // the other tools' configuration above it too — Codex, Gemini CLI, Copilot and Cursor read theirs from the folders
    // up to the git root as well —, and a .mcp.json there (Claude Code reads only the project's own; others may not)
    agentConfig(d, d);
    for (const n of named(d, '.mcp.json', [agent])) from(agent, d, n, () => one(agent, path.join(d, n), path.join(d, n)));
    if (d === '/') break;
  }
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  claude.files.sort(byName); agent.files.sort(byName);
  // the plugins the folder's own settings turn on, with what the sandbox has installed of each (the code container
  // lists each one installed, and never trusts one that is not: Claude Code could fetch it) — in Claude Code's hash, so
  // a plugin updated or removed since is looked at again. Claude on your plan has a record of its own (claude-sub's
  // folder): the same plugins, as installed there, with a hash of their own (planHash)
  const pl = enabledPluginsOf(abs, claude.files);
  const pp = pl ? enabledPluginsOf(abs, claude.files, PLAN_PLUGIN_RECORD(account, root)) : null;
  const rowsOf = (list) => list.map((f) => [f.name, f.type, f.sha256 ?? null, f.target ?? null]);
  // (Claude Code's hash: its rows and the plugin rows together, sorted, exactly as v0.23.0's listing)
  const own = [...claude.files, ...plug.files].sort(byName);
  const hashWith = (x) => (own.length ? sha256(JSON.stringify(x ? { files: rowsOf(own), plugins: x.plugins, registry: x.registry } : rowsOf(own))) : null);
  const hash = hashWith(pl);
  const agentHash = agent.files.length ? sha256(JSON.stringify(rowsOf(agent.files))) : null;
  // (a part whose texts were cut is not shown whole: not verifiable in this answer, its rows all there)
  // (hidden: a part whose rows alone would not fit the frame — its rows are left out of the answer, the part said over;
  // its hash is still that of its whole rows, the same with and without the cut)
  const hidden = { agent: false, claude: false };
  const answer = () => ({
    files: [...(hidden.claude ? [] : claude.files), ...plug.files.filter(() => !hidden.agent), ...(hidden.agent ? [] : agent.files)]
      .sort(byName).map(({ readable: _r, ...f }) => f), hash,
    verifiable: !claude.over && !claude.cut && claude.files.every((f) => f.readable === true), over: claude.over ?? claude.cut,
    // (the other tools' part as judged: theirs and the plugin rows)
    agentHash, agentVerifiable: !agent.over && !plug.over && !agent.cut && !plug.cut && agent.files.every((f) => f.readable === true) && plug.files.every((f) => f.readable === true),
    agentOver: agent.over ?? plug.over ?? agent.cut ?? plug.cut,
    ...(pl ? { ...pl, planPlugins: pp.plugins, planRegistry: pp.registry, planHash: hashWith(pp) } : {}),
  });
  let out = answer();
  // (both parts' texts go to the code container in this one answer, one frame of at most MAX_FRAME bytes — measured as
  // it is framed, in bytes, as the code container's FrameParser counts them: when it would not fit, the other tools'
  // texts are left out first — their part cannot be shown then, and agents do not start there, Claude Code's part
  // untouched —, Claude Code's only when they alone would not fit)
  const fits = () => Buffer.byteLength(JSON.stringify(out)) <= frame;
  // (a part is cut only when a text of it was left out: rows alone are the next step's)
  const unshow = (P, list) => { for (const f of list) if (typeof f.text === 'string') { f.text = null; P.cut ??= 'too much to show'; } };
  if (text && !fits()) {
    unshow(agent, agent.files); unshow(plug, plug.files);
    out = answer();
    if (!fits()) { unshow(claude, claude.files); out = answer(); }
  }
  // (and the rows alone — names and link targets up to what the disk allows, a part's 500 of them, two parts — can pass the
  // frame too, with or without texts: the other tools' part's rows are left out first, said over and never verifiable, then
  // Claude Code's — an error from the frame would say nothing of why, and a short list would pass for the whole)
  if (!fits()) {
    hidden.agent = true;
    agent.over = 'too many files to list';
    out = answer();
    if (!fits()) {
      hidden.claude = true;
      claude.over = 'too many files to list';
      out = answer();
    }
  }
  return out;
}
// The sandbox's own plugins (Claude Code's record of what is installed, in its folder)
export const PLUGIN_RECORD = () => path.join(CONFIG_DIR, 'plugins', 'installed_plugins.json');
// (Claude on your plan's record of installed plugins: the first account's folder, or — account NAME — that account's own, checked
// against the folders there are: a plan session on claude:NAME is judged on the plugins its account has installed)
export const PLAN_PLUGIN_RECORD = (account = null, root = SUBS_ROOT) => {
  if (!account) return path.join(PLAN_DIR, 'plugins', 'installed_plugins.json');
  const d = accountDir('claude', account, root);
  if (!d) throw new Error('no such account');
  return path.join(d, 'plugins', 'installed_plugins.json');
};
// enabledPluginsOf(abs, files) -> {plugins: [{id, installed, versions: [{version, commit}]}] (by id), registry: ok |
// none | unreadable}, or null when the folder's own .claude/settings*.json turn no plugin on (enabledPlugins, in any
// case — folded —, at the top level: an object's keys whose value is not false, an array's strings — as the code container reads
// them). Installed: for every user, or for this folder (a project or local install of it).
export function enabledPluginsOf(abs, files, record = PLUGIN_RECORD()) {
  const ids = new Set();
  for (const f of files) {
    // (named as the code container names them: folded — .CLAUDE/ſettings.json is .claude/settings.json)
    const n = fold(f.name);
    if (f.at !== '' || f.type !== 'file' || (n !== '.claude/settings.json' && n !== '.claude/settings.local.json')) continue;
    let v;
    try { v = JSON.parse(fs.readFileSync(path.join(abs, f.name), 'utf8')); } catch { continue; }   // (not JSON: the code container never trusts it)
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    for (const [k, x] of Object.entries(v)) {
      if (fold(k) !== 'enabledplugins') continue;
      if (Array.isArray(x)) { for (const id of x) if (typeof id === 'string') ids.add(id); } else if (x && typeof x === 'object') { for (const [id, on] of Object.entries(x)) if (on !== false) ids.add(id); }
    }
  }
  if (!ids.size) return null;
  // (none there: none installed; one that is not a plain file of at most 4 MiB holding a record: unreadable)
  let registry = 'unreadable', installed = {};
  try {
    const st = fs.statSync(record);
    const v = st.isFile() && st.size <= 4 << 20 ? JSON.parse(fs.readFileSync(record, 'utf8')) : null;
    if (v && typeof v === 'object' && v.plugins && typeof v.plugins === 'object' && !Array.isArray(v.plugins)) { installed = v.plugins; registry = 'ok'; }
  } catch (e) { registry = e?.code === 'ENOENT' ? 'none' : 'unreadable'; installed = {}; }
  const vs = (x) => (typeof x === 'string' ? printable(x, 100) : null);
  const plugins = [...ids].filter((id) => /^[\x20-\x7e]{1,300}$/.test(id)).sort().slice(0, 200).map((id) => {
    const e = Object.hasOwn(installed, id) ? installed[id] : null;
    const mine = (Array.isArray(e) ? e : e ? [e] : []).filter((w) => w && typeof w === 'object'
      && (w.scope === undefined || w.scope === 'user' || ((w.scope === 'project' || w.scope === 'local') && w.projectPath === abs)));
    const versions = mine.slice(0, 20).map((w) => ({ version: vs(w.version), commit: vs(w.gitCommitSha) }));
    return { id, installed: versions.length > 0, versions };
  });
  return { plugins, registry };
}
const isUtf8Buf = (b) => { try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; } };
// project.settings {root?} -> {files (with their text, ≤ 256 KiB each), hash, verifiable, over}: a project's folder
// (none: the workspace)
export function projectSettings(req) {
  // (account: a plan session's, on another Claude account than the first)
  const account = req?.account === undefined || req?.account === null ? null : String(req.account);
  return settingsFiles(rootArg(req?.root).abs, { text: req?.text !== false, account });
}
// The names an agent's change approved by Accept edits never touches, folded (fold) and at any depth: git's folder and
// what runs on your computer when you open the folder, commit or install (Claude Code's own protected list, other
// editors' and agents' folders, git hook managers' and package managers' files), and every tool's own configuration
// (what the trust step lists); and by pattern (EDIT_GUARDED_PATTERNS) lefthook's, lint-staged's and *.code-workspace
// files. Whatever else git runs code from is decided from the repository's own config (gitPlainVerdict).
export const EDIT_GUARDED = Object.freeze(['.git', '.claude', '.mcp.json', '.vscode', '.husky', '.devcontainer', '.devcontainer.json', '.envrc',
  '.github', '.idea', '.zed', '.pre-commit-config.yaml', '.pre-commit-config.yml', '.githooks', '.lefthook', '.lefthook-local', '.yarnrc.yml',
  '.pnpmfile.cjs', '.roo', '.kiro', '.continue', '.amazonq', 'opencode.json', 'opencode.jsonc', ...AGENT_TREES, ...AGENT_FILES]);
export const EDIT_GUARDED_PATTERNS = Object.freeze([/^\.?lefthook(-local)?\.(yml|yaml|toml|json|jsonc)$/, /^\.lintstagedrc/, /^lint-staged\.config\./,
  /\.code-workspace$/]);
const EDIT_GUARDED_SET = new Set(EDIT_GUARDED);
export const guardedName = (x) => { const f = fold(x); return EDIT_GUARDED_SET.has(f) || EDIT_GUARDED_PATTERNS.some((re) => re.test(f)); };
export const PLAIN_PATHS_MAX = 200;
// a request's bounds: path parts (deeper: not plain), time (past it: the rest not plain), git's configs read
export const PLAIN_DEPTH_MAX = 64, PLAIN_TIME_MS = 2000, GIT_CONFIGS_MAX = 64, GIT_CONFIG_BYTES = 64 << 10;
// the folders git runs hooks from, read whole: at most this many entries in all, this many folders deep
export const HOOK_ENTRIES_MAX = 512, HOOK_DEPTH_MAX = 4;

// --- what git on your computer would run here, decided from the repository's own config: Accept edits approves an
// --- edit only while that config is plainly harmless (gitPlainVerdict). Listing everything git runs code from does
// --- not converge (include targets, fsmonitor commands, absolute hooks paths …); a config whose every key is one that
// --- never names a program or a path git loads, read with a grammar stricter than git's, does.
// The keys (section.key, or section.*.key for a subsection; ASCII-folded) whose value never names a program or a path
// git or a tool of your computer loads — what clones, git itself, VS Code and the GitHub PR extension write
const GIT_KEYS = new Set(['core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates', 'core.ignorecase',
  'core.precomposeunicode', 'core.symlinks', 'core.autocrlf', 'core.eol', 'core.safecrlf', 'core.hookspath',
  'remote.*.url', 'remote.*.pushurl', 'remote.*.fetch', 'remote.*.push', 'remote.*.tagopt', 'remote.*.prune', 'remote.*.mirror',
  'remote.*.gh-resolved',
  'branch.*.remote', 'branch.*.merge', 'branch.*.rebase', 'branch.*.pushremote', 'branch.*.description', 'branch.*.vscode-merge-base',
  'branch.*.github-pr-owner-number', 'branch.*.github-pr-base-branch',
  'user.name', 'user.email', 'user.signingkey',
  'init.defaultbranch', 'pull.rebase', 'pull.ff', 'push.default', 'push.autosetupremote', 'fetch.prune', 'rerere.enabled',
  'merge.conflictstyle', 'commit.gpgsign',
  'submodule.*.url', 'submodule.*.active', 'submodule.*.branch', 'submodule.*.update',
  'extensions.objectformat', 'extensions.refstorage', 'extensions.worktreeconfig',
  'filter.lfs.clean', 'filter.lfs.smudge', 'filter.lfs.process', 'filter.lfs.required',
  // gc: only the keys that take a number, a boolean or a date (never gc.recentObjectsHook — a command —, nor
  // gc.repackFilterTo — a path)
  'gc.aggressivedepth', 'gc.aggressivewindow', 'gc.auto', 'gc.autopacklimit', 'gc.autodetach', 'gc.bigpackthreshold', 'gc.writecommitgraph',
  'gc.logexpiry', 'gc.packrefs', 'gc.cruftpacks', 'gc.maxcruftsize', 'gc.pruneexpire', 'gc.worktreepruneexpire', 'gc.reflogexpire',
  'gc.reflogexpireunreachable', 'gc.rerereresolved', 'gc.rerereunresolved', 'gc.*.reflogexpire', 'gc.*.reflogexpireunreachable',
  // color: a colour or a boolean (a slot of the commands that colour: its colour)
  'color.ui', 'color.diff', 'color.branch', 'color.status', 'color.grep', 'color.interactive', 'color.pager', 'color.showbranch',
  'color.decorate', 'color.advice', 'color.push', 'color.remote', 'color.transport', 'color.blame',
  // git-lfs: its settings one by one — never lfs.storage (a folder it loads from), its custom transfers, extensions or
  // standalone transfer agent (programs it runs)
  'lfs.url', 'lfs.pushurl', 'lfs.repositoryformatversion', 'lfs.dialtimeout', 'lfs.keepalive', 'lfs.tlstimeout', 'lfs.activitytimeout',
  'lfs.concurrenttransfers', 'lfs.basictransfersonly', 'lfs.tustransfers', 'lfs.fetchrecentalways', 'lfs.fetchrecentrefsdays',
  'lfs.fetchrecentcommitsdays', 'lfs.fetchrecentrefsincluderemotes', 'lfs.fetchrecentremoterefs', 'lfs.pruneoffsetdays',
  'lfs.pruneremotetocheck', 'lfs.pruneverifyremotealways', 'lfs.pruneverifyunreachablealways', 'lfs.fetchinclude', 'lfs.fetchexclude',
  'lfs.skipdownloaderrors', 'lfs.allowincompletepush', 'lfs.locksverify', 'lfs.cachecredentials', 'lfs.setlockablereadonly',
  'lfs.lockignoredfiles', 'lfs.defaulttokenttl', 'lfs.gitprotocol']);
// the colour slots of each command that colours (color.<command>.<slot>: [color "<command>"] <slot> = …), each by its
// exact name as git's documentation lists it — a slot git adds later is not one here — and git-lfs's per-URL and
// transfer keys
const GIT_COLOR_SLOTS = new Map(Object.entries({
  advice: ['hint'],
  blame: ['repeatedLines'],
  branch: ['current', 'local', 'remote', 'upstream', 'plain', 'worktree'],
  decorate: ['branch', 'remoteBranch', 'tag', 'stash', 'HEAD', 'grafted', 'symbol', 'ref'],
  diff: ['context', 'plain', 'meta', 'frag', 'func', 'old', 'new', 'commit', 'whitespace', 'oldMoved', 'newMoved', 'oldMovedDimmed',
    'oldMovedAlternative', 'oldMovedAlternativeDimmed', 'newMovedDimmed', 'newMovedAlternative', 'newMovedAlternativeDimmed', 'contextDimmed',
    'oldDimmed', 'newDimmed', 'contextBold', 'oldBold', 'newBold'],
  grep: ['context', 'filename', 'function', 'lineNumber', 'column', 'match', 'matchContext', 'matchSelected', 'selected', 'separator'],
  interactive: ['prompt', 'header', 'help', 'error', 'reset'],
  push: ['error'],
  remote: ['hint', 'warning', 'success', 'error'],
  status: ['header', 'added', 'updated', 'changed', 'untracked', 'branch', 'nobranch', 'localBranch', 'remoteBranch', 'unmerged'],
  transport: ['rejected'],
}).map(([command, slots]) => [command, new Set(slots.map((x) => x.toLowerCase()))]));
const GIT_LFS_URL_KEYS = new Set(['access', 'locksverify', 'contenttype', 'sshtransfer']);
const GIT_LFS_TRANSFER_KEYS = new Set(['maxretries', 'maxretrydelay', 'maxverifies', 'enablehrefrewrite']);
// a colour, as git reads one: words, numbers and #rrggbb — never a path or a command
const GIT_COLOR = /^[A-Za-z0-9#\- ]*$/;
const GIT_LFS_FILTER = Object.freeze({ clean: 'git-lfs clean -- %f', smudge: 'git-lfs smudge -- %f', process: 'git-lfs filter-process', required: 'true' });
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
// gitConfigStrict(text) -> [{section, sub, key, value}] or null: only blank lines, whole-line # or ; comments, a header
// alone on its line ([section] or [section "sub"], sub without \ or "), and key = value or a bare key; a value with no
// \, # or ;, and " only as one fully quoted value; CRLF or LF line ends. Printable ASCII and tabs everywhere — and in a
// value also UTF-8 text (a name like José, a description in any script), never a control character (C0, C1), a line or
// paragraph separator, a direction mark or override (U+061C, U+200E/F, U+202A-202E, U+2066-2069), a BOM or U+FFFD
// (what a read of bytes that are no UTF-8 gives). Spaces and tabs only around "=" and at a line's ends, as git reads them.
const GIT_VALUE_ODD = /[\x00-\x08\x0a-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/;
export function gitConfigStrict(text) {
  if (typeof text !== 'string') return null;
  const out = [];
  let section = null, sub = null;
  for (const raw of text.split('\n')) {
    if (raw.includes('\r') && !/^[^\r]*\r$/.test(raw)) return null;
    const line = raw.replace(/\r$/, '').replace(/^[ \t]+|[ \t]+$/g, '');
    if (GIT_VALUE_ODD.test(line)) return null;
    // (anything but printable ASCII and tabs: only in a value — after a key and its "=")
    const ascii = !/[^\x20-\x7e\t]/.test(line);
    if (line === '' || (ascii && /^[#;]/.test(line))) continue;
    let m = ascii ? line.match(/^\[([A-Za-z0-9-]+)(?:[ \t]+"([^"\\]*)")?\]$/) : null;
    if (m) { section = asciiLower(m[1]); sub = m[2] ?? null; continue; }
    if (line.startsWith('[') || section === null) return null;
    m = line.match(/^([A-Za-z][A-Za-z0-9-]*)(?:[ \t]*=[ \t]*(.*))?$/);
    if (!m || (!ascii && m[2] === undefined)) return null;
    let value = m[2] === undefined ? null : m[2];
    if (value !== null) {
      if (/[\\#;]/.test(value)) return null;
      if (value.includes('"')) {
        const q = value.match(/^"([^"]*)"$/);
        if (!q) return null;
        value = q[1];
      }
    }
    out.push({ section, sub, key: asciiLower(m[1]), value });
  }
  return out;
}
// gitUrlPlain(v) -> whether a remote's, a submodule's or a branch's remote URL (or a remote's name) makes git run no
// program of its own for it: a URL that starts with one of git's own transports exactly as git compares them — case
// and all (git picks a transport by these prefixes; SSH:// or Https:// is another scheme to it, whose helper a disk
// that folds names could find under another name) —, a scp-like [user@]host:path, a local path or a remote's name;
// never <helper>::<address> (git runs git-remote-<helper>), nor any other scheme:// (the same: git-remote-<scheme>),
// nor a control character
const GIT_URL_PREFIXES = ['https://', 'http://', 'ssh://', 'git://', 'file://', 'git+ssh://', 'ssh+git://'];
// (as git reads them, url.c is_urlschemechar: a name of letters and digits — a digit first too — then + . -; and a
// helper's name may be empty: "::x" runs git-remote-)
const GIT_HELPER = /^([A-Za-z0-9][A-Za-z0-9+.-]*)?::/;
const GIT_SCHEME = /^[A-Za-z0-9][A-Za-z0-9+.-]*:\/\//;
const gitUrlPlain = (v) => {
  if (typeof v !== 'string' || v === '' || /[\x00-\x1f\x7f]/.test(v)) return false;
  if (GIT_HELPER.test(v)) return false;
  // (an address or an ssh host that starts with -: read as an option by ssh — git refuses one, a tool of its may not)
  // (a URL's host after its user — to the last @ —, a scp-like address's host after any user@ or [: never a -)
  if (/^-/.test(v) || /^[A-Za-z0-9+.-]+:\/\/([^/]*@)?\[?-/.test(v) || /[@[]-/.test(v.split('/')[0])) return false;
  if (GIT_SCHEME.test(v)) return GIT_URL_PREFIXES.some((p) => v.startsWith(p));
  return true;
};
// a plain relative path inside the work tree: no ~, not absolute, no "." or ".." part, printable
const plainRel = (v) => typeof v === 'string' && v !== '' && !v.startsWith('~') && !v.startsWith('/') && !/[\x00-\x1f\x7f\\]/.test(v)
  && v.split('/').every((p) => p !== '' && p !== '.' && p !== '..');
// gitKeyWhy(entry) -> the key (section.sub.key, printable) of a config entry that is not plainly harmless, or null
function gitKeyWhy({ section, sub, key, value }) {
  const name = sub === null ? `${section}.${key}` : `${section}.*.${key}`;
  const full = printable(sub === null ? `${section}.${key}` : `${section}.${sub}.${key}`, 100);
  // (git-lfs's own filter, exactly as `git lfs install` writes it; any other filter runs a program)
  if (section === 'filter') {
    if (sub !== 'lfs' || !Object.hasOwn(GIT_LFS_FILTER, key)) return full;
    return (value ?? 'true') === GIT_LFS_FILTER[key] ? null : full;
  }
  if (section === 'color' && sub !== null) return GIT_COLOR_SLOTS.get(asciiLower(sub))?.has(key) && GIT_COLOR.test(value ?? '') ? null : full;
  if (section === 'color') return GIT_KEYS.has(name) && GIT_COLOR.test(value ?? '') ? null : full;
  if (section === 'lfs' && sub !== null) {
    return (asciiLower(sub) === 'transfer' ? GIT_LFS_TRANSFER_KEYS : /^https?:\/\//i.test(sub) ? GIT_LFS_URL_KEYS : new Set()).has(key) ? null : full;
  }
  if (!GIT_KEYS.has(name)) return full;
  // (a URL — or, for a branch, a remote's name or a URL — that runs no transport helper; git-lfs's own API URLs too: no
  // git-lfs runs a helper for one today, and a later one is held to git's rule — JON-449)
  if (['remote.*.url', 'remote.*.pushurl', 'submodule.*.url', 'branch.*.remote', 'branch.*.pushremote', 'lfs.url', 'lfs.pushurl'].includes(name) && !gitUrlPlain(value)) return full;
  if (name === 'submodule.*.update' && !['checkout', 'rebase', 'merge', 'none'].includes(value ?? '')) return full;
  // (core.hooksPath: a plain relative folder, in printable ASCII alone — a disk that folds names may open another folder
  // by a spelling with a zero-width or other character)
  if (name === 'core.hookspath') return plainRel(value) && !/[^\x20-\x7e]/.test(value) ? null : full;
  return null;
}

// gitPlainVerdict(root, look) -> {why: null | the reason no path is plain here, guarded: [absolute folded prefixes no
// path may be at or below]} — what git on your computer would run here, from the repository's own config:
//   - the repository: the first folder with a .git, from the project's up to the workspace (a folder of this
//     computer: itself alone); a .git folder with its HEAD, or a "gitdir:" file followed only to a real folder in the
//     workspace (and its commondir the same way); each such folder guarded whole
//   - every config git reads for this checkout — the common one, the gitdir's, config.worktree, each submodule's
//     (modules/**, at most GIT_CONFIGS_MAX) — read with gitConfigStrict, every key one of GIT_KEYS (core.hooksPath only
//     as a plain relative path in printable ASCII: its top folder guarded)
//   - every folder git runs hooks from — each git folder's hooks/ (the gitdir's, the common one's, every submodule's)
//     and each core.hooksPath, and .githooks, .husky and .husky/_ whatever the config here says (a core.hooksPath of
//     your computer's own git config is not visible here) —, read whole: a link at or under any of them (pre-commit -> ../../scripts/x.sh, or the
//     folder itself elsewhere) would put a file of the project behind a hook, plain to an agent: nothing is plain then
//     (hook-link); a folder that cannot be listed, or past HOOK_ENTRIES_MAX or HOOK_DEPTH_MAX, neither. Names as a disk
//     that folds them opens them (.git/Hooks is .git/hooks there; two that fold alike: neither is plain). A hook that
//     calls the repository's scripts (npm test …) is beyond this check, as with Claude Code's own Accept edits.
// Anything else — another key, a file that cannot be read whole, a link, more than the caps — and nothing is plain:
// the why is said to the page. The Workspace itself: nothing is plain (no trust there); a folder of this computer with
// no repository in it: nothing is plain either (a repository on your computer around it is not visible here).
export function gitPlainVerdict(root, look = folderLook()) {
  // (why: one of PLAIN_WHY — the page's words for it are its own —, detail: what the repository named, said apart)
  const deny = (why, detail = null) => ({ why, detail: detail === null ? null : printable(detail, 200), guarded: [], workTree: null });
  if (root.abs === WORKSPACE) return deny('workspace');
  const host = root.top !== WORKSPACE;
  const stop = host ? root.abs : WORKSPACE;
  // a real folder in the workspace (a folder of this computer: in it), no link on its way
  const realFolder = (abs) => {
    const t = root.top;
    if (abs !== t && !abs.startsWith(`${t}/`)) return false;
    let at = t;
    for (const part of abs.slice(t.length).split('/').filter(Boolean)) {
      at = path.join(at, part);
      let st;
      try { st = fs.lstatSync(at); } catch { return false; }
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    }
    return true;
  };
  const small = (abs) => {
    let st;
    try { st = fs.lstatSync(abs); } catch (e) { return e.code === 'ENOENT' ? '' : null; }
    if (!st.isFile() || st.size > GIT_CONFIG_BYTES) return null;
    try { return fs.readFileSync(abs, 'utf8'); } catch { return null; }
  };
  let workTree = null, gitdir = null;
  for (let d = root.abs; ; d = path.dirname(d)) {
    const names = look.names(d);
    if (names === null) return deny('git-unreadable');
    const git = names.filter((n) => fold(n) === '.git');
    if (git.length > 1) return deny('git-unreadable', 'more than one .git');
    if (git.length === 1) {
      const g = path.join(d, git[0]);
      let st;
      try { st = fs.lstatSync(g); } catch { return deny('git-unreadable', '.git'); }
      if (st.isSymbolicLink()) return deny('guarded-link', '.git');
      if (st.isDirectory()) {
        let head = null;
        try { head = fs.lstatSync(path.join(g, 'HEAD')); } catch { /* none: not a repository — git goes on up */ }
        if (head?.isFile()) { workTree = d; gitdir = g; break; }
      } else if (st.isFile()) {
        // (as git reads it: what follows "gitdir: " to the line's end — a space at either end is part of the folder's name)
        const m = (small(g) || '').match(/^gitdir:[ \t]?([^\r\n]+)\r?\n?$/);
        const to = m ? path.resolve(d, m[1]) : null;
        // (lnk/../gd: git opens the folder above the link's target, not the one on paper)
        if (!to || dotsViaLinkAt(m[1], d) || !realFolder(to)) return deny('gitdir-outside');
        workTree = d; gitdir = to;
        break;
      } else return deny('git-unreadable', '.git');
    }
    if (d === stop || d === '/' || d === WORKSPACE) break;
  }
  if (!gitdir) return host ? deny('host-outer-repo') : { why: null, detail: null, guarded: [], workTree: null };
  // its commondir (a linked worktree's): the same rules
  let common = gitdir;
  const cd = small(path.join(gitdir, 'commondir'));
  if (cd === null) return deny('git-unreadable', 'commondir');
  if (cd !== '') {
    const m = cd.match(/^([^\r\n]+?)[ \t]*\r?\n?$/);
    const to = m ? path.resolve(gitdir, m[1]) : null;
    if (!to || dotsViaLinkAt(m[1], gitdir) || !realFolder(to)) return deny('gitdir-outside', 'commondir');
    common = to;
  }
  const guarded = [...new Set([gitdir, common])];
  // (the git folders whose hooks/ git runs: these two and every submodule's — modules below)
  const gitDirs = [...guarded];
  // every config git reads for this checkout — and a stray one beside it, and every submodule's
  const configs = [path.join(common, 'config'), path.join(gitdir, 'config'), path.join(gitdir, 'config.worktree'), path.join(common, 'config.worktree')];
  // (this checkout's own: a core.hooksPath in one of these is relative to this work tree; in a submodule's, to the
  // submodule's folder — not guarded here, so not plain: JON-449)
  const ownConfigs = new Set(configs);
  // (submodules: every git folder — a HEAD or a config in it — under modules/, a name with / being folders on the way
  // — modules/libs/sub —, and its own modules/ below; GIT_CONFIGS_MAX configs, 8 folders deep, the folders looked into
  // bounded: past any, nothing is plain)
  let looked = 0;
  const isGitDir = (d) => ['HEAD', 'config'].some((f) => { try { return fs.lstatSync(path.join(d, f)).isFile(); } catch { return false; } });
  const modules = (m, depth) => {
    let st;
    try { st = fs.lstatSync(m); } catch { return true; }
    if (st.isSymbolicLink() || !st.isDirectory() || depth > 8 || ++looked > GIT_CONFIGS_MAX * 8) return false;
    let names;
    try { names = fs.readdirSync(m); } catch { return false; }
    for (const n of names) {
      const sub = path.join(m, n);
      let s;
      try { s = fs.lstatSync(sub); } catch { return false; }
      if (s.isSymbolicLink()) return false;
      if (!s.isDirectory()) continue;
      if (isGitDir(sub)) {
        // (and its config.worktree: git reads it when the submodule's config sets extensions.worktreeConfig — JON-449)
        configs.push(path.join(sub, 'config'), path.join(sub, 'config.worktree'));
        gitDirs.push(sub);
        if (configs.length > 2 * GIT_CONFIGS_MAX || !modules(path.join(sub, 'modules'), depth + 1)) return false;
      } else if (!modules(sub, depth + 1)) return false;
    }
    return true;
  };
  if (!modules(path.join(common, 'modules'), 0)) return deny('git-unreadable', 'modules');
  const hookPaths = [];
  for (const c of [...new Set(configs)]) {
    const text = small(c);
    if (text === null) return deny('git-unreadable', 'config');
    const entries = gitConfigStrict(text);
    if (entries === null) return deny('git-config-syntax');
    for (const e of entries) {
      const why = gitKeyWhy(e);
      if (why) return deny('git-config-key', why);
      if (e.section === 'core' && e.key === 'hookspath') {
        if (!ownConfigs.has(c)) return deny('git-config-key', 'core.hookspath');
        hookPaths.push(e.value);
        guarded.push(path.join(workTree, e.value.split('/')[0]));
      }
    }
  }
  // the folders git runs hooks from: no link at or under any of them, each listed whole (hook-link)
  // (child(dir, name): the entry of dir that is NAME as a disk that folds names opens it — '' none, null when it
  // cannot be told: dir not listed, or two entries that fold alike)
  const child = (dir, want) => {
    const names = look.names(dir);
    if (names === null) return null;
    const hit = names.filter((n) => fold(n) === fold(want));
    return hit.length > 1 ? null : hit[0] ?? '';
  };
  const relOf = (abs) => path.relative(workTree, abs) || '.';
  let hookEntries = 0;
  const hookTree = (abs, depth) => {
    let st;
    try { st = fs.lstatSync(abs); } catch { return deny('git-unreadable', relOf(abs)); }
    if (st.isSymbolicLink()) return deny('hook-link', relOf(abs));
    if (!st.isDirectory()) return null;   // (a file there: git runs no hook from it)
    if (depth > HOOK_DEPTH_MAX) return deny('git-unreadable', relOf(abs));
    let list;
    try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return deny('git-unreadable', relOf(abs)); }
    for (const d of list) {
      if (++hookEntries > HOOK_ENTRIES_MAX) return deny('git-unreadable', relOf(abs));
      const p = path.join(abs, d.name);
      if (d.isSymbolicLink()) return deny('hook-link', relOf(p));
      if (d.isDirectory()) {
        const r = hookTree(p, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  for (const g of gitDirs) {
    const h = child(g, 'hooks');
    if (h === null) return deny('git-unreadable', relOf(path.join(g, 'hooks')));
    const r = h ? hookTree(path.join(g, h), 0) : null;
    if (r) return r;
  }
  // git's legacy remote definitions (remotes/ and branches/ of every git folder): a URL there is not held to gitUrlPlain as a
  // config's remotes are — a folder with anything in it, or one that is a link or cannot be read, and nothing is plain
  for (const g of gitDirs) {
    for (const n of ['remotes', 'branches']) {
      const c = child(g, n);
      if (c === null) return deny('git-legacy-remotes', n);
      if (c === '') continue;
      const q = path.join(g, c);
      let st, list;
      try { st = fs.lstatSync(q); list = st.isDirectory() ? fs.readdirSync(q) : null; } catch { return deny('git-legacy-remotes', n); }
      if (list === null || list.length > 0) return deny('git-legacy-remotes', n);
    }
  }
  // (and the folders hook managers use by default, whether or not a config here names them: a core.hooksPath in your
  // computer's own git config — which the sandbox never sees — may)
  for (const v of ['.githooks', '.husky', '.husky/_']) if (!hookPaths.includes(v)) hookPaths.push(v);
  for (const v of hookPaths) {
    // (its folders as far as they are there: real ones, never a link; then what it holds)
    let at = workTree, there = true;
    for (const part of v.split('/')) {
      const c = child(at, part);
      if (c === null) return deny('git-unreadable', 'core.hooksPath');
      if (c === '') { there = false; break; }
      at = path.join(at, c);
      let st;
      try { st = fs.lstatSync(at); } catch { return deny('git-unreadable', 'core.hooksPath'); }
      if (st.isSymbolicLink()) return deny('hook-link', 'core.hooksPath');
      if (!st.isDirectory()) return deny('git-unreadable', 'core.hooksPath');
    }
    const r = there ? hookTree(at, 0) : null;
    if (r) return r;
  }
  return { why: null, detail: null, guarded: guarded.map(fold), workTree };
}
// folderLook() -> a request's view of folders, each listed once: names(dir) its names (null when it cannot be listed);
// has(dir, name) and hasFolded(dir, folded) whether it holds an entry by that exact name or folded form (false when
// it cannot be listed) — looked up in sets, not walked along the listing each time
function folderLook() {
  const seen = new Map();
  const of = (dir) => {
    if (!seen.has(dir)) {
      let l = null;
      try { l = fs.readdirSync(dir); } catch { l = null; }
      seen.set(dir, l && { list: l, exact: new Set(l), folded: new Set(l.map(fold)) });
    }
    return seen.get(dir);
  };
  const names = (dir) => of(dir)?.list ?? null;
  const has = (dir, name) => of(dir)?.exact.has(name) ?? false;
  const hasFolded = (dir, name) => of(dir)?.folded.has(name) ?? false;
  return { names, has, hasFolded };
}

// Why a path is not plain, as codes (the page says each in words of its own — what the repository named is said
// apart, as the sandbox's): its git config may run programs, is not written plainly, or could not be read whole; a
// git folder leads out of the workspace; a link named like a guarded entry; a link in a folder git runs hooks from;
// another repository (or what would become one) on the path's way; the Workspace itself; a folder of this computer
// whose repository is not visible; a path too deep; past the request's time
export const PLAIN_WHY = Object.freeze(['git-config-key', 'git-config-syntax', 'git-unreadable', 'git-legacy-remotes', 'gitdir-outside', 'guarded-link', 'hook-link', 'nested-repo',
  'workspace', 'host-outer-repo', 'too-deep', 'timeout']);
// paths.plain {root, paths} -> {plain: [bool], why?, detail?, each?: [code|null]}: whether each path an agent says its
// change touches may be changed without asking (the page's Accept edits). Nothing is plain — why: a PLAIN_WHY code,
// detail: what the repository named (a key, a name: printable, capped) — when git's config here is not plainly
// harmless (gitPlainVerdict), or when an entry named like a guarded one (guardedName) is a link in the project's
// folder, the git root, a folder between them or a folder on a path's way. Else a path is plain when it is absolute,
// in the project's folder, at most PLAIN_DEPTH_MAX parts, no part of it guarded (folded: a disk that folds names opens
// .curſor as .cursor), not at or below a git folder or core.hooksPath's top folder, no other repository on its way
// (a folder below the project's with a .git, or one shaped like a bare repository — HEAD, objects/ and refs/ — none
// put together by this request or the ones before it: a HEAD or config beside objects/ or refs/, objects/ or refs/
// beside a HEAD; the request's own paths count as there), each part that is there spelled exactly as its folder lists
// it (never another entry the disk would open by a folded spelling), no link on its way or at its end, and — when it
// is there — a plain file with no other name (a hard link); a request answered within PLAIN_TIME_MS (past it: the rest
// not plain). each: a path's own code when it is not plain for one (nested-repo, too-deep, timeout). (Checked, then
// the agent writes: what changes in between is the watchlist's to see — docs/security.md.)
export function pathsPlain(req, { now = Date.now } = {}) {
  const root = rootArg(req?.root);
  const list = Array.isArray(req?.paths) ? req.paths : null;
  if (!list || list.length > PLAIN_PATHS_MAX) throw new Error(`paths: a list of at most ${PLAIN_PATHS_MAX}`);
  const t0 = now();
  // (the request's time: looked at before each piece of work — a path, a folder's scan —, never after; what is left
  // when it runs out is not plain, said as timeout)
  const late = () => now() - t0 > PLAIN_TIME_MS;
  const LATE = Symbol('late');
  const look = folderLook();
  const none = (why, detail = null) => ({ plain: list.map(() => false), why, ...(detail ? { detail: printable(detail, 200) } : {}) });
  const git = gitPlainVerdict(root, look);
  if (git.why) return none(git.why, git.detail);
  // linked(dir) -> a link named like a guarded entry in this folder (nothing is plain then: it could lead an edit into
  // .git or ~/.codex), '' when the folder cannot be listed, null when none, LATE when the time ran out — each folder
  // scanned once a request
  const scanned = new Map();
  const linked = (dir) => {
    if (scanned.has(dir)) return scanned.get(dir);
    if (late()) return LATE;
    const names = look.names(dir);
    let out = null;
    if (names === null) out = '';
    else {
      for (let i = 0; i < names.length; i++) {
        if ((i & 4095) === 4095 && late()) return LATE;
        const n = names[i];
        if (!guardedName(n)) continue;
        let st;
        try { st = fs.lstatSync(path.join(dir, n)); } catch { out = n; break; }
        if (st.isSymbolicLink()) { out = n; break; }
      }
    }
    scanned.set(dir, out);
    return out;
  };
  // the project's folder, and the folders above it to the git root (none: up to the workspace)
  for (let d = root.abs; ; d = path.dirname(d)) {
    const n = linked(d);
    if (n === LATE) return none('timeout');
    if (n !== null) return none('guarded-link', n);
    if (d === git.workTree || d === root.top || d === '/' || d === WORKSPACE) break;
  }
  // the request's own paths (absolute, in the folder, normalized), folded — what it creates counts as there —, as a
  // tree of their parts: every folder on their way is found in it by its parts, never by walking the list
  const asked = new Map();
  for (const p of list) {
    if (typeof p !== 'string' || !p.startsWith('/') || p.length > 4096 || p.includes('\0') || path.resolve(p) !== p || !inRoot(p, root) || p === root.abs) continue;
    let node = asked;
    for (const part of fold(p).split('/').slice(1)) {
      let next = node.get(part);
      if (!next) { next = new Map(); node.set(part, next); }
      node = next;
    }
  }
  const folded = new Map();
  const foldDir = (dir) => { let f = folded.get(dir); if (f === undefined) { f = fold(dir); folded.set(dir, f); } return f; };
  // has(dir, name) -> an entry of that folded name in dir, on the disk or among the request's paths (one of them that
  // name, or below it)
  const has = (dir, name) => {
    if (look.hasFolded(dir, name)) return true;
    let node = asked;
    for (const part of foldDir(dir).split('/').slice(1)) { node = node.get(part); if (!node) return false; }
    return node.has(name);
  };
  // nestedWhy(p) -> 'nested-repo' when another repository is on p's way (or this request, or the ones before it, would
  // put one together there), else null
  const nestedWhy = (p) => {
    const parts = p.slice(root.abs.length + 1).split('/');
    let dir = root.abs;
    for (let i = 0; i < parts.length; i++) {
      // (a folder of the way — the project's own, and every one below it to the path's: a .git below the project's,
      // a bare repository's shape in any)
      if (i > 0 && look.hasFolded(dir, '.git')) return 'nested-repo';
      if (has(dir, 'head') && has(dir, 'objects') && has(dir, 'refs')) return 'nested-repo';
      const name = fold(parts[i]);
      // (put together piece by piece: HEAD or config beside objects/ or refs/; objects/ or refs/ beside a HEAD)
      if (i === parts.length - 1 && (name === 'head' || name === 'config') && (has(dir, 'objects') || has(dir, 'refs'))) return 'nested-repo';
      if (i < parts.length - 1 && (name === 'objects' || name === 'refs') && has(dir, 'head')) return 'nested-repo';
      dir = path.join(dir, parts[i]);
    }
    return null;
  };
  const one = (p) => {
    if (now() - t0 > PLAIN_TIME_MS) return 'timeout';
    if (typeof p !== 'string' || !p.startsWith('/') || p.length > 4096 || p.includes('\0') || path.resolve(p) !== p || !inRoot(p, root) || p === root.abs) return false;
    const rel = p.slice(root.abs.length + 1), parts = rel.split('/');
    if (parts.length > PLAIN_DEPTH_MAX) return 'too-deep';
    if (parts.some(guardedName)) return false;
    const f = fold(p);
    if (git.guarded.some((g) => f === g || f.startsWith(`${g}/`))) return false;
    const nested = nestedWhy(p);
    if (nested) return nested;
    let at = root.abs;
    for (let i = 0; i < parts.length; i++) {
      if (look.names(at) === null) return false;
      // (not there by this spelling: a new name — unless the disk would open another entry by it; nothing further is
      // there either)
      if (!look.has(at, parts[i])) return !look.hasFolded(at, fold(parts[i]));
      at = path.join(at, parts[i]);
      let st;
      try { st = fs.lstatSync(at); } catch { return false; }
      if (st.isSymbolicLink()) return false;
      if (i < parts.length - 1 ? !st.isDirectory() : !(st.isFile() && st.nlink === 1)) return false;
    }
    return true;
  };
  const plain = [], each = [];
  for (const p of list) {
    if (late()) { plain.push(false); each.push('timeout'); continue; }
    // (a folder on this path's way with a link named like a guarded entry: nothing of the request is plain)
    let out = false;
    if (typeof p === 'string' && p.startsWith('/') && inRoot(p, root) && p !== root.abs && path.resolve(p) === p) {
      let at = root.abs;
      for (const part of p.slice(root.abs.length + 1).split('/').slice(0, -1).slice(0, PLAIN_DEPTH_MAX)) {
        if (!look.has(at, part)) break;
        at = path.join(at, part);
        let st = null;
        try { st = fs.lstatSync(at); } catch { st = null; }
        if (!st?.isDirectory()) break;
        const n = linked(at);
        if (n === LATE) { out = true; break; }
        if (n !== null) return none('guarded-link', n);
      }
    }
    if (out) { plain.push(false); each.push('timeout'); continue; }
    const r = one(p);
    plain.push(r === true);
    each.push(typeof r === 'string' ? r : null);
  }
  return { plain, ...(each.some((x) => x !== null) ? { each } : {}) };
}
// project.trash {root} -> {trash}: Remove from Code with its folder — the project's folder itself (a real folder of
// the workspace, every part of its path too: never through a link, never the workspace) moved to the workspace's trash
// (/workspace/.devos-ade-trash/<time>-<random>/<name>). The entry is moved, not what a link points to. Refused while a
// program of the sandbox works in it (JON-1158): the code container checks its own open sessions, but a shell of a
// terminal window, Claude Code started there, a dev server, Run & test — any process whose working folder is it or one
// below it — would be left working in the trash. Refused too when that cannot be told. One that only passes through —
// a git status of the Git panel, an rg of a search, bn-coded's own — is gone in a moment: a busy folder is looked at
// again (`tries` looks, `gapMs` apart) before the refusal; a shell or a dev server stays. A best-effort guard: a shell
// that goes there between the last look and the move is not stopped. The folder is checked after the waits, just
// before the move, as before.
export async function projectTrash(req, { procDir = PROC_DIR, tries = 5, gapMs = 200 } = {}) {
  const v = req?.root;
  const r = typeof v === 'string' && v.startsWith(`${WORKSPACE}/`) ? v.slice(WORKSPACE.length + 1) : null;
  if (!r || !rootRel(r)) throw new Error('not a project folder of the workspace');
  const at = path.join(WORKSPACE, r);
  let busy = workingIn(at, procDir);
  for (let i = 1; busy === 'busy' && i < tries; i++) {
    await new Promise((res) => { setTimeout(res, gapMs); });
    busy = workingIn(at, procDir);
  }
  if (busy === 'unknown') throw new Error('cannot tell whether a program in the terminal works in the project\'s folder: nothing was moved');
  if (busy) throw new Error('a program in the terminal works in the project\'s folder: close it, or leave the folder, first');
  const type = rootType(r);
  if (type !== 'dir') throw new Error(type === 'missing' ? 'the project\'s folder is not there' : 'the project\'s folder is a link or not a folder: nothing was moved');
  const dest = path.join(newTrashDir(path.join(WORKSPACE, TRASH)), path.basename(at));
  fs.renameSync(at, dest);
  return { trash: path.relative(WORKSPACE, dest) };
}
// workingIn(at, procDir) -> null when no process of the sandbox (but this bn-coded) has its working folder at `at` or
// below it; 'busy' when one has; 'unknown' when that cannot be told: /proc not listed, more processes than looked at
// (16,384), a working folder that cannot be read for another reason than the process's end or its keeping others out.
// A process that keeps others out of it, its own user too (not dumpable: ssh-agent, gpg-agent), cannot be read and is
// not counted: such agents work in / (they leave the folder they were started in), and one running would otherwise hold
// every removal while it runs. Compared without case: a macOS workspace is
// case-insensitive, and a shell that went to /workspace/APP works in /workspace/app (on a case-sensitive one, a
// sibling differing only in case is taken for it: the safe side, a removal refused).
function workingIn(at, procDir) {
  const gone = (e) => e?.code === 'ENOENT' || e?.code === 'ESRCH';
  let names;
  try { names = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return 'unknown'; }
  if (names.length > 16384) return 'unknown';
  const top = at.toLowerCase();
  for (const n of names) {
    if (Number(n) === process.pid) continue;
    let cwd;
    try { cwd = fs.readlinkSync(path.join(procDir, n, 'cwd')); } catch (e) { if (gone(e) || e?.code === 'EACCES' || e?.code === 'EPERM') continue; return 'unknown'; }
    const c = cwd.toLowerCase();
    if (c === top || c.startsWith(`${top}/`)) return 'busy';
  }
  return null;
}
// git.init {repo} — `git init` in a folder of the workspace that is no repository yet (Connect a git repository)
export async function gitInit(req, { git = GIT } = {}) {
  const root = repoRoot(req?.repo);
  try { fs.lstatSync(path.join(root.abs, '.git')); throw new Error('it is a git repository already'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const r = await gitInitIn(root.abs, { git });
  if (!r.git) throw new Error(r.gitError);
  return { ok: true, repo: root.rel };
}

// git.remote.state {repo} -> the repository's remotes (each URL as the configuration has it, and parsed — or why it is
// not used from here), its local branches with their upstream and ahead/behind (as the last fetch left them), the
// remote branches, each remote's default branch, and whether the configuration rewrites URLs (url.*.insteadOf) for
// git in the terminal. No network.
export async function gitRemoteState({ git = GIT, deadlineMs = GIT_PANEL_DEADLINE, root } = {}) {
  const g = await gitPrep({ git, deadlineMs, root });
  if (g.no) return { repo: false, reason: g.no };
  const r = await g.run(['config', '-z', '--get-regexp', '^(remote|branch|url)\\.'], { maxOut: 1 << 20 });
  if (r.timedOut || r.cut || (r.code !== 0 && r.code !== 1)) return { repo: false, reason: r.timedOut ? GIT_REASONS.configNoAnswer : r.cut ? GIT_REASONS.configTooMuch : `git config: ${gitWhy(r)}` };
  const remotes = new Map(), branchCfg = new Map();
  let rewrites = 0;
  for (const rec of r.out.toString('utf8').split('\0')) {
    const nl = rec.indexOf('\n');
    const key = nl < 0 ? rec : rec.slice(0, nl), val = nl < 0 ? '' : rec.slice(nl + 1);
    let m;
    if ((m = String(key).match(/^remote\.(.+)\.(url|pushurl)$/)) && REMOTE_NAME.test(m[1])) {
      if (!remotes.has(m[1])) remotes.set(m[1], { name: m[1], urls: [], pushUrls: [] });
      const x = remotes.get(m[1]);
      (m[2] === 'url' ? x.urls : x.pushUrls).length < 16 && (m[2] === 'url' ? x.urls : x.pushUrls).push(printable(val, 1200));
    } else if ((m = String(key).match(/^branch\.(.+)\.(remote|merge)$/))) {
      if (!branchCfg.has(m[1])) branchCfg.set(m[1], {});
      branchCfg.get(m[1])[m[2]] = val;
    } else if (/^url\..+\.(insteadof|pushinsteadof)$/.test(key)) rewrites++;
  }
  const check = (u) => { try { const p = parseRemoteUrl(u); return { url: u, ok: true, ...p }; } catch (e) { return { url: u, ok: false, why: e.message }; } };
  const list = [...remotes.values()].slice(0, 32).map((x) => ({ name: x.name, urls: x.urls, pushUrls: x.pushUrls,
    fetch: x.urls.length ? check(x.urls[0]) : null, push: x.pushUrls.length ? check(x.pushUrls[0]) : x.urls.length ? check(x.urls[0]) : null,
    multiple: x.urls.length > 1 || x.pushUrls.length > 1 }));
  const fe = await g.run(['for-each-ref', '--count=2000', '--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)%00%(symref)', 'refs/heads', 'refs/remotes'], { maxOut: 2 << 20 });
  const branches = [], remoteBranches = [], heads = {};
  if (fe.code === 0 || fe.cut) {
    for (const line of fe.out.toString('utf8').split('\n')) {
      const [ref, oid, up, track, sym] = line.split('\0');
      if (!ref || !SHA.test(oid || '')) continue;
      let m;
      if ((m = String(ref).match(/^refs\/heads\/(.+)$/)) && branches.length < 500) {
        const cfg = branchCfg.get(m[1]) || {};
        const um = String(up || '').match(/^refs\/remotes\/([^/]+)\/(.+)$/);
        const mm = String(cfg.merge || '').match(/^refs\/heads\/(.+)$/);
        const a = String(track || '').match(/ahead ([0-9]{1,9})/), b = String(track || '').match(/behind ([0-9]{1,9})/);
        branches.push({ name: m[1], head: oid, upstream: um ? { remote: um[1], branch: um[2] } : cfg.remote && cfg.remote !== '.' && mm && REMOTE_NAME.test(cfg.remote) ? { remote: cfg.remote, branch: mm[1] } : null,
          ahead: um ? (a ? Number(a[1]) : 0) : null, behind: um ? (b ? Number(b[1]) : 0) : null, gone: track === 'gone' || (!um && !!cfg.remote && cfg.remote !== '.') });
      } else if ((m = String(ref).match(/^refs\/remotes\/([^/]+)\/(.+)$/))) {
        if (m[2] === 'HEAD') { const h = String(sym || '').match(/^refs\/remotes\/[^/]+\/(.+)$/); if (h) heads[m[1]] = h[1]; } else if (remoteBranches.length < 1000) remoteBranches.push({ remote: m[1], name: m[2] });
      }
    }
  }
  const st = await g.run(['symbolic-ref', '-q', '--short', 'HEAD'], { maxOut: 4096 });
  const current = st.code === 0 ? st.out.toString('utf8').trim() : null;
  return { repo: true, root: g.root.rel, branch: current, detached: current === null && g.head !== null, head: g.head, state: repoState(g.gitdir),
    remotes: list, branches, remoteBranches, remoteHeads: heads, rewrites };
}

// git.branch {repo, action: switch|create|track, name, remote?} — switch to a local branch; create one at HEAD and
// switch to it; or make a local branch of a remote one (refs/remotes/<remote>/<name>), tracking it, and switch to it.
// git's own refusal when changes of yours would be lost is kept (nothing is forced); no hook, filter or submodule.
export async function gitBranch(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  const action = req?.action, name = req?.name;
  if (!['switch', 'create', 'track'].includes(action)) throw new Error('action: switch, create or track');
  if (!(await branchOk(git, name))) throw new Error('not a branch name git takes');
  if (action === 'track' && !REMOTE_NAME.test(req.remote || '')) throw new Error('not a remote name');
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const state = repoState(g.gitdir);
  if (state) throw new Error(`a ${state} is in progress: finish it in the terminal`);
  const base = ['switch', '--quiet', '--no-guess', '--no-recurse-submodules'];
  let args;
  if (action === 'switch') {
    if (!(await revParse(g, `refs/heads/${name}`))) throw new Error('no such local branch');
    args = [...base, name];
  } else if (action === 'create') {
    if (await revParse(g, `refs/heads/${name}`)) throw new Error('a branch of that name exists already');
    args = [...base, '--no-track', '-c', name];
  } else {
    if (await revParse(g, `refs/heads/${name}`)) throw new Error('a local branch of that name exists already: switch to it');
    if (!(await revParse(g, `refs/remotes/${req.remote}/${name}`))) throw new Error('no such remote branch (fetch first?)');
    args = [...base, '--track', '-c', name, `refs/remotes/${req.remote}/${name}`];
  }
  const r = await g.run(args, { maxOut: 64 << 10 });
  if (r.code !== 0) {
    if (/would be overwritten|commit your changes or stash/i.test(r.err)) throw new Error('changes of yours would be overwritten: commit or stash them first');
    gitFailed(r, 'git switch', g);
  }
  return { ok: true, branch: name };
}

// git.remote.set {repo, name, url} — a remote added (git remote add: its URL and the usual fetch refspec) or its URL
// changed (git remote set-url); the URL must be one this panel would use (parseRemoteUrl)
export async function gitRemoteSet(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  const name = req?.name, url = req?.url;
  if (typeof name !== 'string' || !REMOTE_NAME.test(name)) throw new Error('a remote name of letters, digits, ., _ and -');
  parseRemoteUrl(url);
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const { urls } = await remoteUrls(g, name);
  const r = await g.run(urls.length ? ['remote', 'set-url', name, url] : ['remote', 'add', name, url], { maxOut: 64 << 10 });
  if (r.code !== 0) gitFailed(r, urls.length ? 'git remote set-url' : 'git remote add', g);
  return { ok: true, name, added: !urls.length };
}

// git.remote.remove {repo, name, url} — a remote taken away (git remote remove: its tracking branches and the branches' settings
// for it go too), only while its URL is still the one the page showed; nothing of the remote's server is touched
export async function gitRemoteRemove(req, { git = GIT, deadlineMs = GIT_PANEL_DEADLINE, procDir = '/proc', root } = {}) {
  const name = req?.name, url = req?.url;
  if (typeof name !== 'string' || !REMOTE_NAME.test(name)) throw new Error('a remote name of letters, digits, ., _ and -');
  parseRemoteUrl(url);
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  await sameUrl(g, name, url, false);
  const r = await g.run(['remote', 'remove', name], { maxOut: 64 << 10 });
  if (r.code !== 0) gitFailed(r, 'git remote remove', g);
  return { ok: true, name };
}

// The network command of one operation: its private folder, the credential channel or agent, the alias for the URL
// (a random name only this run's configuration rewrites to the URL: url.<URL>.insteadOf and .pushInsteadOf), then
// everything taken down again. ask: the code container's answer to a credential question (serve: the ASK frame).
async function withNet(url, auth, ask, fn) {
  const parsed = parseRemoteUrl(url);
  const dir = opDir();
  let n = null;
  try {
    n = await netSetup(dir, parsed, url, auth, ask);
    const alias = `bn-git/${crypto.randomBytes(16).toString('hex')}`;
    const config = [...GIT_NET_CONFIG, ...n.config, [`url.${url}.insteadOf`, alias], [`url.${url}.pushInsteadOf`, alias]];
    const out = await fn({ alias, config, add: n.add, fd3: n.fd3, parsed, dir });
    return { ...out, learned: n.learned() };
  } finally {
    await Promise.all((n?.servers || []).map(closeServer));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
// the URL git is to use for a remote, re-read here: refused when it is not the one the page showed (expected)
async function sameUrl(g, name, expected, push) {
  const { urls, pushUrls } = await remoteUrls(g, name);
  const list = push && pushUrls.length ? pushUrls : urls;
  if (!list.length) throw new Error(`no remote named ${printable(name, 64)}`);
  if (list.length > 1) throw new Error(`the remote has more than one ${push && pushUrls.length ? 'push URL' : 'URL'}: ${push ? 'push' : 'fetch'} in the terminal`);
  if (list[0] !== expected) throw new Error('the remote\'s URL changed since it was shown: look again');
}
const TRACKING = (remote, b) => `refs/remotes/${remote}/${b}`;

// git.net {repo, action: fetch|pull|push|publish, remote, url, branch, dst, auth} — see the section's head.
//   fetch    every branch of the remote into refs/remotes/<remote>/* (pruned), tags as git follows them
//   pull     fetch, then `git merge --ff-only` of <remote>/<dst> into the current branch (which must be `branch`)
//   push     the commit `branch` points to, to refs/heads/<dst> of the remote — never forced; the tracking branch
//            follows
//   publish  push, then the branch tracks <remote>/<dst> (branch.<branch>.remote / .merge)
//   snapshot (JON-1014) the commit `snapshot` (git.snapshot made it) to refs/devos/snapshots/<dst> of the remote, FORCED — the one
//            forced update there is, of a ref of its own that holds nothing else —, and the same ref here, which keeps the commit
//            from being collected; `snapshot: null` takes that ref off the remote and here again. Never a branch, never a tag.
export async function gitNet(req, { git = GIT, deadlineMs = GIT_NET_DEADLINE, procDir = '/proc', root, ask } = {}) {
  const action = req?.action, remote = req?.remote, url = req?.url;
  if (!['fetch', 'pull', 'push', 'publish', 'snapshot'].includes(action)) throw new Error('action: fetch, pull, push, publish or snapshot');
  if (typeof remote !== 'string' || !REMOTE_NAME.test(remote)) throw new Error('not a remote name');
  parseRemoteUrl(url);
  const branch = req.branch ?? null, dst = req.dst ?? branch;
  if (action !== 'fetch' && (!(await branchOk(git, branch)) || !(await branchOk(git, dst)))) throw new Error('not a branch name git takes');
  const g = await gitPrep({ git, deadlineMs, procDir, root });
  if (g.no) throw new Error(g.no);
  const push = action === 'push' || action === 'publish' || action === 'snapshot';
  await sameUrl(g, remote, url, push);
  const http = await g.run(['config', '-z', '--get-regexp', '^http\\.'], { maxOut: 256 << 10 });
  if (http.timedOut || http.cut || (http.code !== 0 && http.code !== 1)) throw new Error(`git config: ${http.timedOut ? 'no answer in time' : http.cut ? 'too much http configuration to check' : gitWhy(http)}`);
  const bad = netHttpRefused(http.out.toString('utf8'));
  if (bad) throw new Error(`this repository's configuration sets ${printable(bad, 200)} for a URL: take it out (git config --unset) to use the panel's ${push ? 'push' : action}`);
  const md = await g.run(['config', '-z', '--get-regexp', '^merge\\..*\\.driver$'], { maxOut: 256 << 10 });
  const drivers = mergeDriverOverrides(md.out.toString('utf8'));
  const state = repoState(g.gitdir);
  if (action !== 'fetch' && state) throw new Error(`a ${state} is in progress: finish it in the terminal`);
  let sha = null;
  const expect = req.expect === undefined || req.expect === null ? null : req.expect;
  if (expect !== null && !SHA.test(expect)) throw new Error('expect: a commit id');
  const snap = action === 'snapshot';
  const snapSha = snap && req.snapshot !== null ? req.snapshot : null;
  if (snap && snapSha !== null && (!SHA.test(snapSha) || (await revParse(g, snapSha)) !== snapSha)) throw new Error('no such snapshot commit');
  if (push && !snap) {
    sha = await revParse(g, `refs/heads/${branch}`);
    if (!sha) throw new Error('no such local branch');
    // (what you confirmed: the branch's commit then — a commit made since would go out unseen)
    if (expect && sha !== expect) throw new Error(`${printable(branch, 120)} has moved since you confirmed the push: look again`);
  }
  if (action === 'pull' && expect && g.head !== expect) throw new Error('the branch has moved since you confirmed the pull: look again');
  if (action === 'pull') {
    const cur = await g.run(['symbolic-ref', '-q', '--short', 'HEAD'], { maxOut: 4096 });
    if (cur.code !== 0 || cur.out.toString('utf8').trim() !== branch) throw new Error('the current branch changed since it was shown: look again');
  }
  return withNet(url, req.auth, ask, async ({ alias, config, add, fd3 }) => {
    const net = { config: [...config, ...drivers], add, fd3, errTail: true, maxOut: 256 << 10 };
    if (snap) {
      const ref = SNAP_REF(dst);
      const r = await g.run(['push', '--no-verify', '--no-signed', '--no-recurse-submodules', '--porcelain', alias, snapSha ? `+${snapSha}:${ref}` : `:${ref}`], net);
      if (r.code !== 0) {
        const line = r.out.toString('utf8').split('\n').find((l) => /^!/.test(l)) || '';
        throw new Error(line ? `git push: ${printable(line.split('\t').pop(), 300)}` : `git push: ${netWhy(r)}`);
      }
      const u = await g.run(snapSha ? ['update-ref', '-m', 'snapshot (Code page)', ref, snapSha] : ['update-ref', '-d', ref], { maxOut: 4096 });
      return { ok: true, action, sha: snapSha, tracking: u.code === 0 };
    }
    if (push) {
      // (--porcelain: one line a ref on stdout; never --quiet, which drops it)
      const r = await g.run(['push', '--no-verify', '--no-signed', '--no-recurse-submodules', '--porcelain', alias, `${sha}:refs/heads/${dst}`], net);
      const out = r.out.toString('utf8');
      const line = out.split('\n').find((l) => /^[ +\-*!=]\t/.test(l)) || '';
      if (r.code !== 0) {
        if (/^!/.test(line) && /fetch first|non-fast-forward/.test(line)) throw new Error(`the remote's ${printable(dst, 120)} has commits this branch does not have: pull first`);
        if (/^!/.test(line)) throw new Error(`git push: ${printable(line.split('\t').pop(), 300)}`);
        throw new Error(`git push: ${netWhy(r)}`);
      }
      // the tracking branch as git push to a named remote would leave it, and for publish the branch tracks it
      const u = await g.run(['update-ref', '-m', 'push (Code page)', TRACKING(remote, dst), sha], { maxOut: 4096 });
      // (pushed either way: a branch that could not be set to track it is said, not a failure)
      let upstream = true;
      if (action === 'publish') {
        for (const [k, v] of [[`branch.${branch}.remote`, remote], [`branch.${branch}.merge`, `refs/heads/${dst}`]]) {
          const c = await g.run(['config', k, v], { maxOut: 4096 });
          if (c.code !== 0) upstream = false;
        }
      }
      return { ok: true, action, sha, upToDate: line.startsWith('='), created: line.startsWith('*'), tracking: u.code === 0, upstream };
    }
    const f = await g.run(['fetch', '--quiet', '--prune', '--no-recurse-submodules', '--no-write-fetch-head', alias, `+refs/heads/*:refs/remotes/${remote}/*`], net);
    if (f.code !== 0) throw new Error(`git fetch: ${netWhy(f)}`);
    if (action === 'fetch') return { ok: true, action };
    const theirs = await revParse(g, TRACKING(remote, dst));
    if (!theirs) throw new Error(`the remote has no branch ${printable(dst, 120)}`);
    const before = g.head;
    const m = await g.run(['merge', '--ff-only', '--no-edit', '--no-stat', '--no-verify-signatures', '--quiet', TRACKING(remote, dst)],
      { config: [['merge.verifySignatures', 'false'], ...drivers], maxOut: 64 << 10, errTail: true });
    if (m.code !== 0) {
      if (/not possible to fast-forward|diverg/i.test(m.err)) throw new Error('this branch and the remote\'s have both moved on: merge or rebase them in the terminal (or ask Claude)');
      if (/would be overwritten|commit your changes or stash/i.test(m.err)) throw new Error('changes of yours would be overwritten by the pull: commit or stash them first');
      gitFailed(m, 'git merge --ff-only', g);
    }
    const after = await revParse(g, 'HEAD');
    return { ok: true, action, before, after, updated: before !== after };
  });
}

// git.clone {url, target, depth?, auth} — the repository into a new folder of the workspace (target: a path that is
// not there yet, its parent a real folder; '' : the workspace folder itself, which must be empty). git clone with no
// template (no hooks), no submodules, nothing of the sandbox's own git configuration; what it checks out runs no
// filter (none is configured in a new repository). depth: 1 to 1000 for a shallow clone.
export async function gitClone(req, { git = GIT, deadlineMs = GIT_CLONE_DEADLINE, ask } = {}) {
  const url = req?.url, target = req?.target ?? '';
  parseRemoteUrl(url);
  const depth = req.depth === undefined || req.depth === null ? null : req.depth;
  if (depth !== null && (!Number.isInteger(depth) || depth < 1 || depth > 1000)) throw new Error('depth: 1 to 1000');
  let abs;
  if (target === '') {
    abs = WORKSPACE;
    if (fs.readdirSync(WORKSPACE).length) throw new Error('the workspace folder is not empty: clone into a new folder in it');
  } else {
    if (typeof target !== 'string' || !gitPathOk(target) || target.split('/').length > REPO_DEPTH || target.split('/')[0] === TRASH) throw new Error('not a folder name for the workspace');
    const parent = path.dirname(target);
    if (parent !== '.' && statRel(parent)?.type !== 'dir') throw new Error('its parent folder is not there (or a link is on its way)');
    if (statRel(target)) throw new Error('something of that name is there already');
    abs = path.join(WORKSPACE, target);
  }
  const t0 = Date.now();
  return withNet(url, req.auth, ask, async ({ config, add, fd3, dir }) => {
    // (outside every repository: the private folder; git looks for none above it)
    const env = gitEnv([...GIT_PANEL_CONFIG, ...config], {}, { ceiling: path.dirname(dir), add });
    const r = await runCapped(git, [...GIT_PRE, 'clone', '--quiet', '--no-recurse-submodules', '--template=', ...(depth ? [`--depth=${depth}`] : []), '--', url, abs],
      { cwd: dir, env, timeoutMs: Math.max(1000, deadlineMs - (Date.now() - t0)), maxOut: 64 << 10, fd3, errTail: true });
    if (r.code !== 0) {
      // (git removes what a failed clone made; stopped at the deadline it cannot: the folder left is named)
      const left = target !== '' && statRel(target) ? ` (a partly cloned ${printable(target, 200)} is left: delete it)` : '';
      throw new Error(`git clone: ${netWhy(r)}${left}`);
    }
    return { ok: true, path: target, shallow: depth !== null };
  });
}

// git.test {url, auth} — the credential tried with the server (git ls-remote --heads, outside any repository): how many
// branches it lists, and (ssh, auth.learn) a host key ssh did not know yet, handed back for the code container to keep
export async function gitTest(req, { git = GIT, deadlineMs = 60000, ask } = {}) {
  const url = req?.url;
  parseRemoteUrl(url);
  const t0 = Date.now();
  return withNet(url, req.auth, ask, async ({ alias, config, add, fd3, dir }) => {
    const env = gitEnv([...GIT_PANEL_CONFIG, ...config], {}, { ceiling: path.dirname(dir), add });
    // (through the alias too: ls-remote looks for a repository around its folder, whose configuration could rewrite a URL)
    const r = await runCapped(git, [...GIT_PRE, 'ls-remote', '--heads', alias], { cwd: dir, env, timeoutMs: Math.max(1000, deadlineMs - (Date.now() - t0)), maxOut: 1 << 20, fd3, errTail: true });
    if (r.code !== 0 && !r.cut) return { ok: false, why: netWhy(r) };
    return { ok: true, branches: r.out.toString('utf8').split('\n').filter((l) => /^[0-9a-f]{40,64}\trefs\/heads\//.test(l)).length };
  });
}

// net.tunnel {host, port} — a TCP connection for the code container's own TLS: a Git host sign-in's device flow and the
// renewal of its token (code/server/oauth.mjs), whose requests go where git goes — through the egress proxy's CONNECT
// while HTTPS_PROXY names it (public addresses only, as for everything here), else directly (TERMINAL_EGRESS=host).
// The host is a name or address the code container's Git hosts hold; nothing is read or changed here: RESULT
// {connected: true} once it is connected, then the server's bytes as STDOUT frames, the code container's STDIN frames
// to it (STDIN_END: its half closed), EXIT when it closed. At most TUNNEL_MAX at once, TUNNEL_BYTES each way, for
// TUNNEL_MS.
const TUNNEL_MAX = 4, TUNNEL_BYTES = 2 << 20, TUNNEL_MS = 120000, TUNNEL_CONNECT_MS = 15000;
// bn-egress's refusals start with its name, taken off here: "DevOS ADE's sandbox proxy: "
const PROXY_PREFIX = /^DevOS ADE's sandbox proxy: /;
let tunnels = 0;
// tunnelConnect(host, port) -> a connected socket (after the proxy's 200, when there is one), or throws why not
export function tunnelConnect(host, port, { proxy = egressProxy(), connectMs = TUNNEL_CONNECT_MS } = {}) {
  if (typeof host !== 'string' || !HOST_NAME.test(host) || host.startsWith('-')) return Promise.reject(new Error('not a host name'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(new Error('not a port'));
  return new Promise((resolve, reject) => {
    const via = proxy ? new URL(proxy) : null;
    const s = net.connect({ host: via ? via.hostname : host, port: via ? Number(via.port) : port });
    let done = false, head = Buffer.alloc(0);
    const fail = (why) => { if (done) return; done = true; clearTimeout(t); s.destroy(); reject(new Error(why)); };
    const t = setTimeout(() => fail(`${host}:${port} did not answer in time`), connectMs);
    s.on('error', (e) => fail(via ? `the sandbox's egress proxy: ${e.code || e.message}` : `${host}:${port}: ${e.code || e.message}${e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN'
      ? ' (no name lookup: the sandbox may have no internet access — TERMINAL_EGRESS)' : ''}`));
    s.on('connect', () => {
      if (!via) { done = true; clearTimeout(t); s.removeAllListeners('error'); resolve(s); return; }
      s.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
    });
    if (!via) return;
    const onData = (d) => {
      head = Buffer.concat([head, d]);
      const i = head.indexOf('\r\n\r\n');
      if (i < 0) { if (head.length > 16384) fail('the egress proxy answered with too long a header'); return; }
      s.removeListener('data', onData);
      const lines = head.subarray(0, i).toString('latin1').split('\r\n');
      if (!/^HTTP\/1\.[01] 200( |$)/.test(lines[0])) {
        const body = head.subarray(i + 4).toString('utf8').split('\n')[0].replace(PROXY_PREFIX, '');
        fail(`the sandbox's egress proxy: ${printable(body || lines[0], 200)}`);
        return;
      }
      done = true; clearTimeout(t); s.removeAllListeners('error');
      const rest = head.subarray(i + 4);
      if (rest.length) s.unshift(rest);
      resolve(s);
    };
    s.on('data', onData);
  });
}

// git.broker — Claude's own git (Settings › Git hosts › "Let Claude use this host", off by default): while the code
// container keeps this connection open, /tmp/bn-git/claude/cred.sock answers bn-git-credential run by any git in the
// sandbox (and bn-gh, the gh there: its question says purpose "gh" — what the asker says, for Activity), and
// /tmp/bn-git/claude/agent.sock is an SSH agent (the image's ssh configuration names it while it is there) — every
// question relayed to the code container, which answers only for the hosts you let Claude use, and says so in
// Activity. One broker at a time; closed, both sockets go.
let broker = null;
export function brokerStart(ask, { dir = path.join(GIT_TMP, 'claude') } = {}) {
  brokerStop();
  privateDir(GIT_TMP);
  privateDir(dir);
  for (const f of ['cred.sock', 'agent.sock']) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* none */ } }
  const counter = { n: -Infinity };   // (no count: the code container limits and logs these)
  const cred = net.createServer((c) => {
    c.on('error', () => {});
    let asked = false;
    lineReader(c, 8192, (line) => {
      if (asked) return;
      asked = true;
      let q = null;
      try { q = JSON.parse(line); } catch { /* below */ }
      const reply = (v) => { try { c.end(`${JSON.stringify(v)}\n`); } catch { /* gone */ } };
      if (!q || typeof q.host !== 'string' || typeof q.protocol !== 'string') return reply({});
      ask({ kind: 'cred', protocol: printable(q.protocol, 16), host: printable(q.host, 300), path: typeof q.path === 'string' ? printable(q.path, 1000) : '',
        username: typeof q.username === 'string' ? printable(q.username, 200) : '', purpose: q.purpose === 'gh' ? 'gh' : 'git' })
        .then((a) => reply(a && CRED_FIELD.test(a.username || '') && CRED_FIELD.test(a.password || '') ? { username: a.username, password: a.password } : {}), () => reply({}));
    });
  });
  cred.on('error', (e) => { process.stderr.write(`bn-coded: Claude's git credential socket: ${e.code || e.message}\n`); });
  cred.listen(path.join(dir, 'cred.sock'));
  const agent = agentRelay(path.join(dir, 'agent.sock'), ask, counter, { kind: 'agent', maxConns: Infinity });
  broker = { cred, agent, dir };
  return broker;
}
export function brokerStop() {
  if (!broker) return;
  const b = broker;
  broker = null;
  for (const s of [b.cred, b.agent]) { try { s.close(); } catch { /* closed */ } }
  for (const f of ['cred.sock', 'agent.sock']) { try { fs.unlinkSync(path.join(b.dir, f)); } catch { /* gone */ } }
}

// project.link — the terminal's `project` command (bin/project) to the code container, over the one connection the code
// container keeps open (as git.broker's, but always: it grants nothing). /tmp/bn-project/link.sock takes one JSON line
// {op: info | add | keep, folder: "/workspace/<folder>", name?, repo?} and answers one line — the code container's word, which
// registers a project or keeps it on the built-in git server and checks it all again (projects.mjs, keep.mjs). Here only the
// shape: a real folder of the workspace (never through a link, not the trash, not a hidden one), the fields as short plain
// text, and at most LINK_PER_MINUTE questions a minute so a loop in the sandbox cannot fill the project list.
export const LINK_PER_MINUTE = 20;
export const LINK_DIR = process.env.BN_PROJECT_TMP || '/tmp/bn-project';
const LINK_NAME = /^[\x20-\x7e]{1,80}$/;
const LINK_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// linkRequest(q) -> the question for the code container ({kind: 'project', op, folder?, name?, repo?}), or {error}
export function linkRequest(q) {
  const op = q?.op;
  if (op !== 'info' && op !== 'add' && op !== 'keep') return { error: 'unknown request' };
  if (op === 'info') return { kind: 'project', op };
  const v = q.folder;
  if (typeof v !== 'string' || v.length > 1024 || !v.startsWith(`${WORKSPACE}/`)) return { error: `a folder under ${WORKSPACE}` };
  const rel = v.slice(WORKSPACE.length + 1);
  if (!rootRel(rel) || rel.split('/').some((x) => x.startsWith('.'))) return { error: 'not a folder that can be a project (its name starts with a dot, or is deeper than allowed)' };
  if (rootType(rel) !== 'dir') return { error: `${printable(v, 200)} is not a folder (or a link is on its way: projects are never reached through a link)` };
  const out = { kind: 'project', op, folder: rel };
  if (q.name !== undefined && q.name !== null && q.name !== '') {
    if (typeof q.name !== 'string' || !LINK_NAME.test(q.name)) return { error: 'a name of one line of plain characters, at most 80' };
    out.name = q.name;
  }
  if (q.repo !== undefined && q.repo !== null && q.repo !== '') {
    if (typeof q.repo !== 'string' || !LINK_REPO.test(q.repo)) return { error: 'a repository name of letters, digits, . _ and -' };
    out.repo = q.repo;
  }
  return out;
}
// linkAnswer(a) -> the code container's answer as the command may print it: known fields only, text as plain short lines
export function linkAnswer(a) {
  const o = a && typeof a === 'object' ? a : {};
  const out = {};
  for (const k of ['ok', 'existing', 'git', 'kept', 'mayKeep', 'available']) if (typeof o[k] === 'boolean') out[k] = o[k];
  for (const [k, n] of [['error', 400], ['id', 20], ['name', 80], ['repo', 120], ['owner', 100], ['url', 300], ['note', 400]]) if (typeof o[k] === 'string') out[k] = printable(o[k], n);
  return out;
}
let link = null;
export function linkStart(ask, { dir = LINK_DIR } = {}) {
  linkStop();
  privateDir(dir);
  const file = path.join(dir, 'link.sock');
  try { fs.unlinkSync(file); } catch { /* none */ }
  const recent = [];
  const srv = net.createServer((c) => {
    c.on('error', () => {});
    let asked = false;
    lineReader(c, 4096, (line) => {
      if (asked) return;
      asked = true;
      const reply = (v) => { try { c.end(`${JSON.stringify(v)}\n`); } catch { /* gone */ } };
      let q = null;
      try { q = JSON.parse(line); } catch { /* below */ }
      const now = Date.now();
      while (recent.length && now - recent[0] > 60000) recent.shift();
      if (recent.length >= LINK_PER_MINUTE) return reply({ error: `more than ${LINK_PER_MINUTE} requests a minute: wait a little` });
      recent.push(now);
      const r = linkRequest(q);
      if (r.error) return reply({ error: r.error });
      ask(r).then((a) => reply(linkAnswer(a)), (e) => reply({ error: printable(e?.message || 'no answer', 200) }));
    });
  });
  srv.on('error', (e) => { process.stderr.write(`bn-coded: the project link: ${e.code || e.message}\n`); });
  srv.listen(file);
  link = { srv, file };
  return link;
}
export function linkStop() {
  if (!link) return;
  const l = link;
  link = null;
  try { l.srv.close(); } catch { /* closed */ }
  try { fs.unlinkSync(l.file); } catch { /* gone */ }
}

// --- fs.grep: search the workspace's files — ripgrep (the sandbox image's) with fixed arguments: its own regex engine
// --- (linear time; never PCRE2), literal or regex, case, include/exclude globs (checked), --max-count per file,
// --- --max-filesize, links never followed, .gitignore honoured, .git / the trash / dependencies and build output
// --- skipped, a deadline and GREP_MAX hits. Without ripgrep: a bounded walk here, literal text only (no regex: a
// --- backtracking engine on a pattern from the page could run for ever).
export const GREP_MAX = 2000;
const GREP_PER_FILE = 100, GREP_FILE_MAX = 1 << 20, GREP_TIMEOUT = 10000, GREP_TEXT = 240;
const GREP_SKIP = ['.git', TRASH, 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.cache'];
const GLOB = /^[\x20-\x7e]{1,200}$/;
// checkGrep(req) -> the request with its parts checked, or throws
export function checkGrep(req) {
  const q = req?.q;
  if (typeof q !== 'string' || q.length < 1 || q.length > 1000 || /[\x00-\x08\x0a-\x1f\x7f]/.test(q)) throw new Error('a search of 1 to 1000 characters, one line');
  const globs = (v, what) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > 10) throw new Error(`${what}: at most 10 globs`);
    for (const g of v) {
      if (typeof g !== 'string' || !GLOB.test(g) || g.startsWith('!') || g.includes('\\') || g.trim() !== g) throw new Error(`${what}: a glob of printable characters (no "!", no backslash)`);
    }
    return v;
  };
  return { q, regex: req.regex === true, caseSensitive: req.caseSensitive === true, include: globs(req.include, 'include'), exclude: globs(req.exclude, 'exclude') };
}
// rgArgs(checked) -> ripgrep's whole argument list
export function rgArgs({ q, regex, caseSensitive, include, exclude }) {
  return ['--json', '--no-config', '--no-messages', '--hidden', '--no-require-git', '--no-ignore-parent', '--sort=path',
    `--max-count=${GREP_PER_FILE}`, '--max-filesize=1M', '--max-depth=40', '--regex-size-limit=4M', '--dfa-size-limit=16M', '--engine=default',
    regex ? '--no-fixed-strings' : '--fixed-strings', caseSensitive ? '--case-sensitive' : '--ignore-case',
    // (ripgrep: the last glob that matches decides — the skipped folders come last, so no include brings them back)
    ...include.map((g) => `--glob=${g}`), ...exclude.map((g) => `--glob=!${g}`), ...GREP_SKIP.map((d) => `--glob=!${d}`),
    `--regexp=${q}`, '--', '.'];
}
// a hit's line, at most GREP_TEXT characters around the match: {text, col (in the line), len, cutBefore}
function hitText(line, col, len) {
  const l = line.replace(/\r?\n$/, '');
  if (l.length <= GREP_TEXT) return { text: l, col, len };
  const from = Math.max(0, Math.min(col - 60, l.length - GREP_TEXT));
  return { text: l.slice(from, from + GREP_TEXT), col: col - from, len: Math.min(len, GREP_TEXT - (col - from)), cut: true };
}
const byteCol = (s, bytes) => Buffer.from(s, 'utf8').subarray(0, bytes).toString('utf8').length;
async function grepRg(c, rg, timeoutMs, root = WS_ROOT) {
  const files = new Map();
  let hits = 0, buf = '', bad = false;
  const take = (line) => {
    let j;
    try { j = JSON.parse(line); } catch { return true; }
    if (j?.type !== 'match') return true;
    const d = j.data || {};
    const p = typeof d.path?.text === 'string' ? d.path.text.replace(/^\.\//, '') : null;
    const text = typeof d.lines?.text === 'string' ? d.lines.text : null;
    if (!p || text === null || !gitRel(p) || /[\x00-\x1f\x7f]/.test(p) || !Number.isInteger(d.line_number)) return true;
    const sm = Array.isArray(d.submatches) && d.submatches[0] ? d.submatches[0] : { start: 0, end: 0 };
    const col = byteCol(text, Number(sm.start) || 0), end = byteCol(text, Number(sm.end) || 0);
    if (!files.has(p)) files.set(p, []);
    files.get(p).push({ line: d.line_number, ...hitText(text, col, Math.max(0, end - col)), count: Array.isArray(d.submatches) ? d.submatches.length : 1 });
    return ++hits < GREP_MAX;
  };
  const r = await runCapped(rg, rgArgs(c), { cwd: root.abs, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: os.homedir(), LC_ALL: 'C.UTF-8' }, timeoutMs, onData: (d) => {
    buf += d.toString('utf8');
    if (buf.length > 8 << 20 && buf.indexOf('\n') < 0) { bad = true; return false; }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!take(line)) return false;
    }
    return true;
  } });
  if (r.missing) return null;
  if (!r.stopped && !r.timedOut && buf) take(buf);
  if (r.code === 2 && !hits && !r.timedOut) throw new Error(`search: ${printable((r.err || '').replace(/\s+/g, ' ').trim(), 300) || 'ripgrep failed'}`);
  return { engine: 'ripgrep', files: [...files].map(([p, h]) => ({ path: p, hits: h })), hits, truncated: r.stopped && !bad, timedOut: r.timedOut === true, ...(bad ? { error: 'a line too long to read' } : {}) };
}
// globMatch(glob, s): *, ** and ? (no classes, no braces; approximate where they mix) — iterative, backtracking to the
// latest star (a "*" never takes a "/"; then the latest "**", which may)
export function globMatch(glob, s) {
  let g = 0, i = 0, star = -1, mark = 0, starDeep = false, dstar = -1, dmark = 0;
  while (i < s.length) {
    if (g < glob.length && glob[g] === '*') {
      const deep = glob[g + 1] === '*';
      while (glob[g] === '*') g++;
      if (deep && glob[g] === '/') g++;   // ("**/" may match no folder at all)
      star = g; mark = i; starDeep = deep;
      if (deep) { dstar = g; dmark = i; }
      continue;
    }
    if (g < glob.length && (glob[g] === s[i] || (glob[g] === '?' && s[i] !== '/'))) { g++; i++; continue; }
    if (star >= 0 && (starDeep || s[mark] !== '/')) { mark++; i = mark; g = star; continue; }
    if (dstar >= 0) { dmark++; i = dmark; g = dstar; star = dstar; mark = dmark; starDeep = true; continue; }
    return false;
  }
  while (g < glob.length && glob[g] === '*') g++;
  return g === glob.length;
}
// the simple part of the root's .gitignore (names and *.ext patterns, no negation): what the walk skips
function topIgnores(root = WS_ROOT) {
  const t = readSmall('.gitignore', 64 << 10, root);
  if (!t) return [];
  return t.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!') && /^\/?[A-Za-z0-9._*?-]+\/?$/.test(l)).map((l) => l.replace(/^\/|\/$/g, '')).slice(0, 200);
}
async function grepWalk(c, timeoutMs, root = WS_ROOT) {
  if (c.regex) throw new Error('regular expressions need ripgrep, which is not in the sandbox: search for the text itself');
  const t0 = Date.now();
  const ignores = topIgnores(root);
  const named = (name) => GREP_SKIP.includes(name) || ignores.some((g) => globMatch(g, name));
  const matches = (globs, rel) => globs.some((g) => (g.includes('/') ? globMatch(g.replace(/^\//, ''), rel) : rel.split('/').some((seg) => globMatch(g, seg))));
  const needle = c.caseSensitive ? c.q : c.q.toLowerCase();
  const files = [];
  let hits = 0, visited = 0, truncated = false, timedOut = false, tick = Date.now();
  const queue = [''];
  walk: while (queue.length) {
    const dir = queue.shift();
    let entries;
    try { entries = fs.readdirSync(path.join(root.abs, dir), { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (++visited > 50000) { truncated = true; break walk; }
      // (at the deadline, not past it: a deadline of 0 has no time at all, even for a walk that ends within the millisecond)
      if (Date.now() - t0 >= timeoutMs) { timedOut = true; break walk; }
      if (Date.now() - tick > 25) { await new Promise((r) => setImmediate(r)); tick = Date.now(); }
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (named(e.name) || matches(c.exclude, rel)) continue;
      if (e.isDirectory()) { if (rel.split('/').length < 40) queue.push(rel); continue; }
      if (!e.isFile() || (c.include.length && !matches(c.include, rel))) continue;   // (links: never followed)
      const b = readRegular(path.join(root.abs, rel), GREP_FILE_MAX);
      if (!b || b.subarray(0, 8192).includes(0)) continue;
      const lines = b.toString('utf8').split('\n');
      const found = [];
      for (let n = 0; n < lines.length && found.length < GREP_PER_FILE; n++) {
        const hay = c.caseSensitive ? lines[n] : lines[n].toLowerCase();
        const at = hay.indexOf(needle);
        if (at < 0) continue;
        // (a lower-cased line may differ in length from the line: the column is then the line's start)
        const col = hay.length === lines[n].length ? at : 0;
        found.push({ line: n + 1, ...hitText(lines[n], col, needle.length), count: 1 });
        if (++hits >= GREP_MAX) { files.push({ path: rel, hits: found }); truncated = true; break walk; }
      }
      if (found.length) files.push({ path: rel, hits: found });
    }
  }
  return { engine: 'node', files, hits, truncated, timedOut };
}
export async function fsGrep(req, { rg = RG, timeoutMs = GREP_TIMEOUT, root = WS_ROOT } = {}) {
  const c = checkGrep(req);
  return (await grepRg(c, rg, timeoutMs, root)) ?? grepWalk(c, timeoutMs, root);
}

// --- ports: what listens in the sandbox (as VS Code's port finder reads it), for the page's previews ---
// /proc/net/tcp{,6}: "sl local_address rem_address st … uid timeout inode"; addresses are hex, IPv4 a little-endian
// 32-bit word, IPv6 four of them; st 0A is LISTEN. Only what bn-preview can reach counts: 127.0.0.1, ::1 (also as
// ::ffff:127.0.0.1) and the any-addresses 0.0.0.0 / ::.
const MAX_PORTS = 50;
const ADDR = {
  '0100007F': '127.0.0.1', '00000000': '0.0.0.0',
  '00000000000000000000000001000000': '::1', '00000000000000000000000000000000': '::',
  '0000000000000000FFFF00000100007F': '127.0.0.1', '0000000000000000FFFF000000000000': '0.0.0.0',
};
// parseProcNet(text) -> [{port, addr, inode}] of the LISTEN sockets on a reachable address
export function parseProcNet(text) {
  const out = [];
  for (const line of String(text).split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || f[3] !== '0A') continue;
    const [hex, portHex] = f[1].split(':');
    const addr = ADDR[String(hex).toUpperCase()];
    const port = parseInt(portHex, 16);
    if (!addr || !/^[0-9A-Fa-f]{4}$/.test(portHex || '') || !(port > 0) || !/^[0-9]{1,12}$/.test(f[9])) continue;
    out.push({ port, addr, inode: f[9] });
  }
  return out;
}
// socketOwners(inodes) -> Map(inode -> pid): /proc/<pid>/fd/* links "socket:[inode]" (this user's processes; a bounded walk)
function socketOwners(inodes, procDir = '/proc') {
  const want = new Set(inodes), found = new Map();
  let seen = 0;
  let pids = [];
  try { pids = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return found; }
  for (const pid of pids) {
    let fds;
    try { fds = fs.readdirSync(`${procDir}/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      if (++seen > 200000) return found;
      let l;
      try { l = fs.readlinkSync(`${procDir}/${pid}/fd/${fd}`); } catch { continue; }
      const m = l.match(/^socket:\[([0-9]+)\]$/);
      if (m && want.has(m[1]) && !found.has(m[1])) { found.set(m[1], Number(pid)); if (found.size === want.size) return found; }
    }
  }
  return found;
}
const cmdOf = (pid, procDir = '/proc') => {
  try { return printable(fs.readFileSync(`${procDir}/${pid}/cmdline`).toString('utf8').split('\0').filter(Boolean).join(' '), 300); } catch { return ''; }
};
// portsList() -> {ports: [{port, addrs, pid, cmd}]}: one row per port (a server on 127.0.0.1 and ::1 alike), by port
export function portsList(procDir = '/proc') {
  const socks = [];
  for (const f of ['tcp', 'tcp6']) {
    try { socks.push(...parseProcNet(fs.readFileSync(`${procDir}/net/${f}`, 'utf8'))); } catch { /* no IPv6 */ }
  }
  const owners = socketOwners(socks.map((s) => s.inode), procDir);
  const byPort = new Map();
  for (const s of socks) {
    const row = byPort.get(s.port) || { port: s.port, addrs: [], pid: null, cmd: '' };
    if (!row.addrs.includes(s.addr)) row.addrs.push(s.addr);
    const pid = owners.get(s.inode);
    if (pid && !row.pid) { row.pid = pid; row.cmd = cmdOf(pid, procDir); }
    byPort.set(s.port, row);
  }
  const rows = [...byPort.values()].sort((a, b) => a.port - b.port);
  return { ports: rows.slice(0, MAX_PORTS), truncated: rows.length > MAX_PORTS };
}
// portsStop(pid, port, signal) — only the process that listens on that port now (never PID 1, never this one)
export function portsStop(pid, port, signal = 'SIGTERM', { kill = process.kill, procDir = '/proc' } = {}) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('bad pid or port');
  if (!['SIGTERM', 'SIGKILL'].includes(signal)) throw new Error('bad signal');
  const row = portsList(procDir).ports.find((r) => r.port === port);
  if (!row || row.pid !== pid) throw new Error('that process does not listen on that port (it stopped already?)');
  kill(pid, signal);
  return { ok: true, pid, port, signal };
}

// --- what a launch.json entry or a Run & test task runs with. The sandbox can change much of what decides what a
// --- command runs without touching the files the page shows: tmux's global environment (BASH_ENV, NODE_OPTIONS,
// --- npm_config_*, LD_PRELOAD …, which every new window gets), npm's user and global npmrc (~/.npmrc,
// --- ~/.local/etc/npmrc: script-shell, node-options), and the first folder of PATH (~/.local/bin, the sandbox's own).
// --- So the window's bash starts without the variables that make bash run code first; the command itself runs with an
// --- environment made here (env -i: a few variables kept, npm pointed at no user or global npmrc), a PATH with the
// --- image's own folders first, and — for Run & test's wrappers — the image's own programs by their absolute path; a
// --- launch.json entry's program file is shown and bound (its digest) as that PATH finds it.
const ONE = /^[^\x00-\x1f\x7f]*$/;
// rootOnly(st): owned by root and writable by no one else — nothing in the sandbox (its own uid) can change it
const rootOnly = (st) => st.uid === 0 && (st.mode & 0o022) === 0;
// imageFile(p) -> whether p, its folder, the file it leads to and that file's folder are all root's alone
export function imageFile(p) {
  try {
    const l = fs.lstatSync(p);
    // (a link's own mode bits mean nothing: root's link, in a folder of root's alone, is not anyone else's to change)
    if (l.uid !== 0 || (!l.isSymbolicLink() && !rootOnly(l)) || !rootOnly(fs.statSync(path.dirname(p)))) return false;
    const real = fs.realpathSync(p);
    const st = fs.statSync(real);
    return st.isFile() && rootOnly(st) && rootOnly(fs.statSync(path.dirname(real)));
  } catch { return false; }
}
// taskPath(PATH) -> the same folders (absolute ones only), the image's own first: a program of the same name in the
// sandbox's ~/.local/bin no longer comes before the image's (scripts' `#!/usr/bin/env node` included)
export function taskPath(p = process.env.PATH || '') {
  const own = [], other = [];
  for (const d of String(p).split(':')) {
    if (!d.startsWith('/') || own.includes(d) || other.includes(d)) continue;
    let ok = false;
    try { ok = rootOnly(fs.statSync(d)); } catch { /* not there */ }
    (ok ? own : other).push(d);
  }
  return [...own, ...other].join(':');
}
// whichProgram(name, PATH, cwd) -> {path, own} | null: the file `name` runs (a bare name: the first executable in
// PATH; with a slash: that path, from cwd) through its links, and whether it is the image's own (imageFile)
export function whichProgram(name, pathVar, cwd) {
  if (typeof name !== 'string' || !name || name.includes('\0')) return null;
  const cands = name.includes('/') ? [path.resolve(cwd, name)] : String(pathVar).split(':').filter((d) => d.startsWith('/')).map((d) => path.join(d, name));
  for (const c of cands) {
    try {
      const real = fs.realpathSync(c);
      const st = fs.statSync(real);
      if (st.isFile() && (st.mode & 0o111)) return { path: real, own: imageFile(c) };
    } catch { /* the next */ }
  }
  return null;
}
// the image's own folders (BN_SYSTEM_BIN: tests), searched for Run & test's wrappers
const systemDirs = () => (process.env.BN_SYSTEM_BIN || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin').split(':').filter((d) => d.startsWith('/'));
// imageProgram(name) -> the absolute path of the image's own `name` (root's alone, through its links), or null
export function imageProgram(name) {
  for (const d of systemDirs()) {
    const w = whichProgram(name, d, '/');
    if (w && w.own) return w.path;
  }
  return null;
}
// taskEnv(extra) -> the environment a command runs with: only these variables of this container's own environment
// (never tmux's global one), the PATH above, TERM, and npm told to read neither the user's nor the global npmrc (two
// different paths: npm refuses one file as both; /nonexistent is never there, and only root could make it). Kept: the
// way out to the internet (TERMINAL_EGRESS=internet: the egress proxy, compose.terminal-proxy.yaml), which npm, pip,
// git, curl and Node (NODE_USE_ENV_PROXY) read — without it a task's npm install has no route at all
const ENV_KEEP = /^(HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z]{1,20}|TZ|TMPDIR|COLORTERM|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|http_proxy|https_proxy|no_proxy|NODE_USE_ENV_PROXY)$/;
export const TASK_ENV_FIXED = { TERM: 'tmux-256color', NPM_CONFIG_USERCONFIG: '/dev/null', NPM_CONFIG_GLOBALCONFIG: '/nonexistent/npmrc', NPM_CONFIG_UPDATE_NOTIFIER: 'false' };
export function taskEnv(extra = {}, base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (ENV_KEEP.test(k) && typeof v === 'string' && v.length <= 4000 && ONE.test(v)) env[k] = v;
  return { ...env, PATH: taskPath(base.PATH), ...TASK_ENV_FIXED, ...extra };
}
// the window's command: bash without the variables that make it run code before "$@" (BASH_ENV, ENV; SHELLOPTS with
// xtrace expands PS4), runs `env -i <taskEnv> <program> …` — then stays as the window's shell
const ENV_BIN = '/usr/bin/env';
export function windowCommand(label, env, argv, trailer = '"$@"; exec bash') {
  return [ENV_BIN, '-u', 'BASH_ENV', '-u', 'ENV', '-u', 'SHELLOPTS', '-u', 'BASHOPTS', '-u', 'PS4', '/bin/bash', '--noprofile', '--norc', '-c', trailer, label,
    ENV_BIN, '-i', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...argv];
}

// --- .claude/launch.json: the desktop app's dev servers ({version, configurations: [{name, runtimeExecutable,
// --- runtimeArgs, program, args, port, cwd, env, autoPort, url}]}, JSON with comments) ---
const LAUNCH_FILE = '.claude/launch.json';
const MAX_LAUNCH = 64 << 10;
const ONE_LINE = /^[^\x00-\x1f\x7f]*$/;
// stripJsonc(text) -> JSON: // and /* */ comments outside strings removed, and commas before } or ]
export function stripJsonc(s) {
  let out = '', i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      out += s.slice(i, j + 1); i = j + 1;
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
    } else if (c === '/' && s[i + 1] === '*') {
      const j = s.indexOf('*/', i + 2);
      i = j < 0 ? s.length : j + 2;
    } else { out += c; i++; }
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}
const strList = (v, n, len) => v === undefined || (Array.isArray(v) && v.length <= n && v.every((x) => typeof x === 'string' && x.length <= len && ONE_LINE.test(x)));
// launchConfig(raw, root) -> {name, argv, port, cwd, env, url, autoPort, command} or {name?, error} (cwd: relative to the
// root, the project's folder)
export function launchConfig(c, root = WS_ROOT) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { error: 'not an object' };
  const name = typeof c.name === 'string' && /^[^\x00-\x1f\x7f]{1,100}$/.test(c.name) ? c.name : null;
  if (!name) return { error: 'no name' };
  const bad = (why) => ({ name, error: why });
  if (c.port !== undefined && !(Number.isInteger(c.port) && c.port >= 1 && c.port <= 65535)) return bad('port: a number from 1 to 65535');
  if (c.runtimeExecutable !== undefined && !(typeof c.runtimeExecutable === 'string' && c.runtimeExecutable.length >= 1 && c.runtimeExecutable.length <= 500 && ONE_LINE.test(c.runtimeExecutable))) return bad('runtimeExecutable: one line');
  if (c.program !== undefined && !(typeof c.program === 'string' && c.program.length >= 1 && c.program.length <= 1000 && ONE_LINE.test(c.program))) return bad('program: one line');
  if (!strList(c.runtimeArgs, 64, 2000) || !strList(c.args, 64, 2000)) return bad('runtimeArgs / args: a list of one-line strings');
  if (c.env !== undefined && !(c.env && typeof c.env === 'object' && !Array.isArray(c.env) && Object.keys(c.env).length <= 32
    && Object.entries(c.env).every(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === 'string' && v.length <= 4000 && ONE_LINE.test(v)))) return bad('env: names and one-line values');
  if (c.url !== undefined && !(typeof c.url === 'string' && /^https?:\/\/[\x21-\x7e]{1,500}$/.test(c.url))) return bad('url: http(s)');
  if (c.cwd !== undefined && !(typeof c.cwd === 'string' && c.cwd.length <= 1000 && ONE_LINE.test(c.cwd))) return bad('cwd: one line');
  const argv = c.runtimeExecutable ? [c.runtimeExecutable, ...(c.runtimeArgs || [])] : c.program ? ['node', c.program, ...(c.args || [])] : null;
  let port = c.port ?? null;
  if (port === null && c.url) { try { const u = new URL(c.url); port = u.port ? Number(u.port) : null; } catch { /* below */ } }
  if (port === null && argv) port = 3000;   // (the desktop app's default)
  const cwd = (c.cwd ?? '').replace(/^\$\{workspaceFolder\}\/?/, '') || '.';
  const quote = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
  // the program it runs (Start runs that file): its first argument found as Start's environment finds it (taskPath:
  // the image's folders first; a path from the entry's folder), and whether it is the image's own
  const where = argv ? confine(cwd, { root }) : null;
  const prog = argv && where ? whichProgram(argv[0], taskPath(), where) : null;
  // one that is not the image's own is bound by its contents too (up to 1 MiB: a script, a small binary)
  const body = prog && !prog.own ? readRegular(prog.path, 1 << 20) : null;
  const out = { name, argv, port, cwd, env: c.env ? { ...c.env } : {}, url: c.url ?? null, autoPort: c.autoPort === true ? true : c.autoPort === false ? false : null,
    command: argv ? argv.map(quote).join(' ') : null, program: prog ? prog.path : null, programOwn: prog ? prog.own : false,
    programSha256: body ? sha256(body) : null };
  out.digest = launchDigest(out);
  return out;
}
// launchDigest(entry) -> SHA-256 (hex) of exactly what Start runs: the arguments, the folder, the environment (sorted
// by name), the port (PORT) and the program file the first argument names (with its SHA-256 when it is not the image's
// own). The page shows these and sends the digest
// back with Start; a file changed meanwhile (by Claude, a command, anything in the sandbox), or a program that now
// resolves elsewhere, no longer matches and is refused. The code container computes the same digest over what it shows
// (code/server/api.mjs launchDigest; code/test checks the two agree).
export function launchDigest({ argv, cwd, env, port, program, programOwn, programSha256 }) {
  const pairs = Object.entries(env || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return crypto.createHash('sha256').update(JSON.stringify([argv ?? null, cwd ?? '.', pairs, port ?? null, program ?? null, programOwn === true, programSha256 ?? null]))
    .digest('hex');
}
// launchList(root) -> {exists, configurations, error}: the root's .claude/launch.json entries, checked (a broken one says
// why)
export function launchList(root = WS_ROOT) {
  const real = confine(LAUNCH_FILE, { root });
  if (!real) return { exists: false, configurations: [] };
  let fd;
  try { fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW); } catch { return { exists: false, configurations: [] }; }
  let text;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { exists: true, configurations: [], error: 'not a file' };
    if (st.size > MAX_LAUNCH) return { exists: true, configurations: [], error: 'larger than 64 KiB' };
    text = readSlice(fd, 0, st.size).toString('utf8');
  } finally { fs.closeSync(fd); }
  let j;
  try { j = JSON.parse(stripJsonc(text)); } catch { return { exists: true, configurations: [], error: 'not valid JSON (comments are fine)' }; }
  const list = Array.isArray(j?.configurations) ? j.configurations.slice(0, 20) : null;
  if (!list) return { exists: true, configurations: [], error: 'no "configurations" list' };
  const names = new Set();
  return { exists: true, configurations: list.map((x) => launchConfig(x, root)).map((c) => (c.name && names.has(c.name) ? { name: c.name, error: 'the name is used twice' } : (names.add(c.name), c))) };
}
const TMUX_SESSION = 'claude';   // bn-session's: the terminal panel shows this session's windows
// the image's tmux by its path (never one of the sandbox's first in PATH: ~/.local/bin); BN_TMUX_BIN: tests
const tmuxBin = () => process.env.BN_TMUX_BIN || imageProgram('tmux') || '/usr/bin/tmux';
// run(cmd, args) -> {code, out, err, cut}: a short command's answer (out up to maxOut characters; cut: more came)
// (env: variables over this container's own, for that one command)
function run(cmd, args, timeoutMs = 10000, maxOut = 2000, env = {}) {
  return new Promise((resolve) => {
    let c;
    try { c = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...childEnv({}, null), ...env } }); } catch (e) { resolve({ code: -1, err: e.message, out: '' }); return; }
    let err = '', out = '', cut = false;
    c.stdout.on('data', (d) => { if (out.length < maxOut) out += d; else cut = true; });
    c.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    c.on('error', (e) => { clearTimeout(t); resolve({ code: -1, err: e.code || e.message, out: '' }); });
    c.on('close', (code) => { clearTimeout(t); resolve({ code, err, out, cut }); });
  });
}
// tmuxDir(p) — a folder for tmux's -c, which tmux expands as a format: every # doubled, so a folder named
// `a#{pane_id}` (a project's, a session's) is that folder, never a format
const tmuxDir = (p) => String(p).replaceAll('#', '##');
// tmuxSession(tmux) — the terminal's tmux session, created as bn-session would (Claude Code in its first window) when
// none runs yet
async function tmuxSession(tmux) {
  if ((await run(tmux, ['has-session', '-t', `=${TMUX_SESSION}`])).code === 0) return;
  const r = await run(tmux, ['new-session', '-d', '-s', TMUX_SESSION, '-n', 'bedrock', '-c', WORKSPACE, 'devos-claude; exec bash']);
  if (r.code !== 0) throw new Error(`tmux: ${printable(r.err, 200) || `exit ${r.code}`}`);
}
// tmuxGuard(tmux) -> null, or why a window made now might not run what was shown. The terminal's tmux server is the
// sandbox's to configure: a hook (after-new-window, …) can replace a new window's command or type into it, and loader
// variables in its environment (LD_PRELOAD, LD_AUDIT, GCONV_PATH, …, BASH_FUNC_*) act in /usr/bin/env and bash before
// `env -i` clears them. Right before new-window: any hook set (global, global window/pane, the session's), and any such
// variable in its global or the session's environment or in the server's own, refuse the window. (This narrows what
// code already running in the sandbox can do — it also controls that tmux server — it does not end it.)
const LOADER_VAR = /^(LD_[A-Z0-9_]{1,40}|GCONV_PATH|GLIBC_TUNABLES|BASH_FUNC_[^=]{0,200})=/;
export const WINDOW_CLEAR = ['-e', 'LD_PRELOAD=', '-e', 'LD_AUDIT=', '-e', 'LD_LIBRARY_PATH=', '-e', 'GCONV_PATH=', '-e', 'GLIBC_TUNABLES='];
const TMUX_MAX = 1 << 20;
// tmuxHooks(tmux) -> {hooks: [names]}: every hook set (global, global window and pane, the session's), or {error}
export async function tmuxHooks(tmux) {
  const hooks = [];
  for (const args of [['show-hooks', '-g'], ['show-hooks', '-gw'], ['show-hooks', '-t', `=${TMUX_SESSION}:`]]) {
    const r = await run(tmux, args, 10000, TMUX_MAX);
    if (r.code !== 0 || r.cut) return { error: `the terminal's tmux did not list its hooks (${printable(r.err, 100) || (r.cut ? 'too long' : `exit ${r.code}`)})` };
    for (const line of r.out.split('\n')) {
      const m = line.match(/^([a-z-]{1,40})\[[0-9]{1,6}\]/);
      if (m && !hooks.includes(m[1])) hooks.push(m[1]);
    }
  }
  return { hooks };
}
export async function tmuxGuard(tmux, { procDir = '/proc' } = {}) {
  const listed = await tmuxHooks(tmux);
  if (listed.error) return listed.error;
  const hooks = listed.hooks, vars = [];
  for (const args of [['show-environment', '-g'], ['show-environment', '-t', `=${TMUX_SESSION}`]]) {
    const r = await run(tmux, args, 10000, TMUX_MAX);
    if (r.code !== 0 || r.cut) return `the terminal's tmux did not list its environment (${printable(r.err, 100) || (r.cut ? 'too long' : `exit ${r.code}`)})`;
    for (const line of r.out.split('\n')) { const m = line.match(LOADER_VAR); if (m && !vars.includes(m[1])) vars.push(m[1]); }
  }
  // the server's own environment (what it was started with)
  const p = await run(tmux, ['display-message', '-p', '-t', `=${TMUX_SESSION}:`, '#{pid}']);
  const pid = p.code === 0 && /^[1-9][0-9]{0,9}$/.test(p.out.trim()) ? p.out.trim() : null;
  if (pid) {
    let env = '';
    try { env = fs.readFileSync(path.join(procDir, pid, 'environ'), 'latin1'); } catch { /* gone, or not ours: nothing to read */ }
    for (const kv of env.split('\0')) { const m = kv.match(LOADER_VAR); if (m && !vars.includes(m[1])) vars.push(m[1]); }
  }
  if (!hooks.length && !vars.length) return null;
  const what = [hooks.length ? `hooks (${hooks.slice(0, 3).map((h) => printable(h, 30)).join(', ')})` : '', vars.length ? `loader variables (${vars.slice(0, 3).map((v) => printable(v, 30)).join(', ')})` : '']
    .filter(Boolean).join(' and ');
  return `the terminal's tmux has ${what} set, by something in the sandbox or your tmux settings: a window made now might not run what was shown. ` +
    'Run it in the terminal yourself, or remove them (tmux set-hook -gu, set-environment -gu) or restart the terminal';
}

// launchStart(name, digest) — that entry (read from the file now: it must still be what the page showed, its digest)
// in a new tmux window of the terminal's session, named after it, in its folder, with PORT=<port> and its env; when
// the command ends, a shell stays in the window (with its exit status). The session is created as bn-session would
// (Claude Code in its first window) when none runs yet.
export async function launchStart(name, digest, { tmux = tmuxBin(), root = WS_ROOT } = {}) {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('no digest of the entry shown');
  const c = launchList(root).configurations.find((x) => x.name === name);
  if (!c) throw new Error('no such entry in .claude/launch.json');
  if (c.error) throw new Error(`.claude/launch.json: ${c.name}: ${c.error}`);
  if (c.digest !== digest) throw new Error('.claude/launch.json changed since it was shown: review it again');
  if (!c.argv) throw new Error('that entry has no command (runtimeExecutable or program): it only names a running server');
  const cwd = confine(c.cwd, { root });
  if (!cwd) throw new Error('cwd: not a folder in the workspace');
  let dir = false;
  try { dir = fs.statSync(cwd).isDirectory(); } catch { /* not there */ }
  if (!dir) throw new Error('cwd: not a folder in the workspace');
  if (!c.program) throw new Error(`${printable(c.argv[0], 100)}: not found`);
  const node = imageProgram('node');
  if (!node) throw new Error('node is not the image\'s own here: start it in the terminal');
  await tmuxSession(tmux);
  const unsafe = await tmuxGuard(tmux);
  if (unsafe) throw new Error(unsafe);
  // its own variables (shown, bound) over the environment made here (taskEnv), PORT last
  const env = taskEnv({ ...c.env, ...(c.port ? { PORT: String(c.port) } : {}) });
  const window = c.name.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 40) || 'server';
  // the command as its own arguments (no shell parses them), the program file shown before Start, in the window's
  // terminal; this file's runner (--run-tty) says how it ended; then bash stays as the window's shell
  const args = ['new-window', '-d', '-t', `=${TMUX_SESSION}:`, '-n', window, '-c', tmuxDir(cwd), ...WINDOW_CLEAR, '--',
    ...windowCommand('DevOS ADE launch', env, [node, SELF, '--run-tty', `launch.json "${c.name}"`.slice(0, 120), '--', c.program, ...c.argv.slice(1)])];
  const r = await run(tmux, args);
  if (r.code !== 0) throw new Error(`tmux: ${printable(r.err, 200) || `exit ${r.code}`}`);
  return { ok: true, name: c.name, window, port: c.port, command: c.command };
}

// terminalResume(id, {cwd}) — a Code-page session continued in the terminal: a new window of the terminal's tmux
// session (made the current one, so the terminal panel shows it), in the session's working folder (cwd: a folder of the
// workspace; none: the workspace — Claude Code finds a session by the folder it runs in), and `devos-claude --resume
// <id>` typed into its fresh shell and run — there, in your shell's history. Only a checked UUID of a transcript that is
// there is ever part of what is typed (the page's own process for that session is closed first, by the code container).
// plan: a session of Claude on your plan — `claude-sub --resume <id>` (its own folder's transcript)
// (another Claude account: claude-sub takes it from BN_SUB_ACCOUNT, in the command line of the shell it is typed into)
const RESUME_CMD = (id, plan = false, account = null) => `${plan ? `${account ? `BN_SUB_ACCOUNT=${account} ` : ''}claude-sub` : 'devos-claude'} --resume ${id}`;
export async function terminalResume(id, { tmux = tmuxBin(), procDir = '/proc', cwd = null, plan = false, account = null, root = SUBS_ROOT } = {}) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('bad session id');
  // (the session's own account: a folder there is, never a path; the transcript is looked for in that account's store)
  if (account !== null && (!plan || typeof account !== 'string' || !accountDir('claude', account, root))) throw new Error('no such account');
  const file = transcriptFile(id, cwd, { store: plan ? (account ? `plan:${account}` : 'plan') : 'bedrock' });
  let st;
  try { st = file && fs.lstatSync(file); } catch { st = null; }
  if (!st) throw new Error('no such session in this workspace (it has no prompts yet?)');
  if (!st.isFile()) throw new Error('no such session in this workspace');
  const where = confine(cwd || WORKSPACE);
  if (!where) throw new Error('the session\'s folder is not in the workspace any more');
  // never a second process on that conversation (the page's own has ended by now: the code container waited for it)
  if (sessionRunning(id, procDir).running) throw new Error('that conversation is already open in the sandbox (the terminal?)');
  await tmuxSession(tmux);
  const window = `resume-${id.slice(0, 8)}`;
  const w = await run(tmux, ['new-window', '-P', '-F', '#{pane_id}', '-t', `=${TMUX_SESSION}:`, '-n', window, '-c', tmuxDir(where)]);
  if (w.code !== 0) throw new Error(`tmux: ${printable(w.err, 200) || `exit ${w.code}`}`);
  const pane = w.out.trim();
  if (!/^%[0-9]{1,6}$/.test(pane)) throw new Error('tmux: no pane for the new window');
  // -l: the text as it is (no key names); then Enter on its own
  const t = await run(tmux, ['send-keys', '-t', pane, '-l', RESUME_CMD(id, plan, account)]);
  const e = t.code === 0 ? await run(tmux, ['send-keys', '-t', pane, 'Enter']) : t;
  if (e.code !== 0) throw new Error(`tmux: ${printable(e.err, 200) || `exit ${e.code}`}`);
  return { ok: true, window, command: RESUME_CMD(id, plan, account) };
}

// terminalWindow(root) — a project's terminal: a new window of the terminal's tmux session in its folder (a shell of
// the session's default command; nothing typed), made the current one so the terminal panel shows it
export async function terminalWindow(root = WS_ROOT, { tmux = tmuxBin() } = {}) {
  const where = confine('.', { root });
  if (!where) throw new Error('the project folder is not there');
  await tmuxSession(tmux);
  const window = (path.basename(root.abs).replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 30) || 'workspace');
  const w = await run(tmux, ['new-window', '-P', '-F', '#{window_id}', '-t', `=${TMUX_SESSION}:`, '-n', window, '-c', tmuxDir(where)]);
  if (w.code !== 0) throw new Error(`tmux: ${printable(w.err, 200) || `exit ${w.code}`}`);
  const id = w.out.trim();
  return { ok: true, window, id: RUN_WINDOW.test(id) ? id : null };
}

// --- terminal.capture: the last lines of the terminal panel's current pane, as text (the Code page's @terminal) ---
// The terminal panel shows the tmux session `claude`: its current window's active pane — or a pane of that session the
// page names (%<number>, checked to be one of its panes) — is read with `capture-pane -p -J` (text only: without -e
// tmux writes no colours or escapes; whatever escapes, controls or broken sequences are left are taken out here, in
// one pass), its last N lines (1–2,000; 200 by default), at most 64 KiB of them (the newest kept), each line at most
// 4,000 characters. Read only: nothing is typed, no window is made, a session that is not there is not created.
// tmux runs an after-capture-pane or after-display-message hook each time those commands run: with one set, it refuses.
export const CAPTURE = Object.freeze({ linesDefault: 200, linesMax: 2000, readMax: 4 << 20, textMax: 64 << 10, lineMax: 4000 });
const CAPTURE_HOOKS = ['after-capture-pane', 'after-display-message'];
// what display-message prints for the pane: is its session exactly `claude` (1/0), its id, its window's index, whether
// it was started for one of your subscriptions' tools (1/0: bn-session's `subscriptions open …`), whether it is marked
// as one's (1/0: the pane option @bn-sub, which the tools' launchers and bn-session set), its process's pid, then the
// free texts (its command, the window's name: shown only); and the client's locale (UTF-8: no "_" for a character)
export const CAPTURE_FORMAT = `#{==:#{session_name},${TMUX_SESSION}}|#{pane_id}|#{window_index}|#{m:*/usr/local/bin/subscriptions open *,#{pane_start_command}}|#{?#{@bn-sub},1,0}|#{pane_pid}|#{pane_current_command}|#{window_name}`;
// A pane of one of your subscriptions' tools is never read: its screen may show a sign-in's one-time code or link (or a
// token a setup command prints). Known by marks, not by a program's name (a tool runs as node, claude, a renamed
// binary): the window bn-session started for one, the pane option the launchers set, and — looked at anew — the pane's
// processes: one running from the tools' folder or a launcher, or with Claude on your plan's folder in its environment;
// a pane whose processes cannot be looked at whole is not read either. A guard against reading such a screen by
// accident, not a boundary: anything in the sandbox can unset a mark.
const PROC_DIR = process.env.BN_PROC_DIR || '/proc';
const TOOL_MARKS = ['/usr/local/lib/bn-tools/', '/usr/local/bin/claude-sub', '/usr/local/bin/codex', '/usr/local/bin/gemini', '/usr/local/bin/copilot',
  '/usr/local/bin/cursor-agent', '/usr/local/bin/grok', '/usr/local/bin/subscriptions'];
// paneRunsTool(pid) -> whether that process or one below it is one of the tools — or whether that cannot be told whole
// (true then too: such a pane is not read). One of the tools: its command line names the tools' folder or a launcher
// (as written, or a path in it resolved against its working folder: `cd …/bn-tools/codex && ./codex`), its program is
// in the tools' folder or is a launcher, or its environment has Claude on your plan's folder as CLAUDE_CONFIG_DIR.
// Cannot be told: /proc not listed, more processes than looked at (16,384), the pane's own process not there, a process
// whose stat, command line, environment, program or working folder cannot be read for another reason than its end,
// more than `max` processes below the pane. 64 KiB of each command line and environment.
const TOOLS_DIR = '/usr/local/lib/bn-tools/';
const toolPath = (p) => typeof p === 'string' && (p.startsWith(TOOLS_DIR) || TOOL_MARKS.slice(1).includes(p));
export function paneRunsTool(pid, procDir = PROC_DIR, { max = 4096 } = {}) {
  const gone = (e) => e?.code === 'ENOENT' || e?.code === 'ESRCH';
  let names;
  try { names = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return true; }
  if (names.length > 16384 || !names.includes(String(pid))) return true;
  const kids = new Map();
  for (const n of names) {
    let stat;
    try { stat = fs.readFileSync(path.join(procDir, n, 'stat'), 'utf8').slice(0, 4096); } catch (e) { if (gone(e)) continue; return true; }
    const ppid = stat.replace(/^.*\) /s, '').split(' ')[1];
    if (!/^[0-9]{1,10}$/.test(ppid || '')) return true;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(n);
  }
  // read(n, f) -> its text, null when the process ended; throws when it cannot be read otherwise
  const read = (n, f) => {
    let fd;
    try { fd = fs.openSync(path.join(procDir, n, f), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch (e) { if (gone(e)) return null; throw e; }
    try { return readSlice(fd, 0, 64 << 10).toString('utf8'); } finally { fs.closeSync(fd); }
  };
  // link(n, f) -> where /proc/N/exe or cwd leads, null when it ended or has none (a kernel thread); throws otherwise
  const link = (n, f) => { try { return fs.readlinkSync(path.join(procDir, n, f)); } catch (e) { if (gone(e)) return null; throw e; } };
  const seen = new Set(), todo = [String(pid)];
  try {
    while (todo.length) {
      if (seen.size >= max) return true;
      const n = todo.shift();
      if (seen.has(n)) continue;
      seen.add(n);
      const cmd = read(n, 'cmdline');
      if (cmd === null) continue;
      if (TOOL_MARKS.some((m) => cmd.includes(m))) return true;
      const cwd = link(n, 'cwd');
      if (cwd !== null && cmd.split('\0').some((a) => a.includes('/') && toolPath(path.resolve(cwd, a)))) return true;
      if (toolPath(link(n, 'exe'))) return true;
      const env = read(n, 'environ');
      if (env !== null && /(^|\0)CLAUDE_CONFIG_DIR=[^\0]*\/\.claude-subscription(\/\.?)?\/?(\0|$)/.test(env)) return true;
      for (const k of kids.get(n) ?? []) todo.push(k);
    }
  } catch { return true; }
  return false;
}
export const CAPTURE_ENV = Object.freeze({ LC_ALL: 'C.UTF-8' });
const PANE_ID = /^%[0-9]{1,6}$/;

// stripTerminal(s) -> s without terminal escapes and controls: CSI (ESC [ … or 0x9B …), OSC/DCS/APC/PM/SOS strings (to
// BEL or ST; one that never ends, to the next ESC or the end), two- and three-character escapes, the C1 controls, and
// every C0 control but tab and newline (a carriage return too). One pass, each character looked at once (linear time:
// no regular expression on the sandbox's text).
export function stripTerminal(s) {
  const n = s.length, parts = [];
  let i = 0, start = 0;
  const skipCsi = (j) => {   // parameters and intermediates (0x20–0x3f), then a final byte (0x40–0x7e)
    while (j < n) { const x = s.charCodeAt(j); if (x < 0x20 || x > 0x3f) break; j++; }
    if (j < n) { const x = s.charCodeAt(j); if (x >= 0x40 && x <= 0x7e) j++; }
    return j;
  };
  const skipString = (j) => {   // to BEL or ST (ESC \ or 0x9C) — or, never ended, to the next ESC or the end
    while (j < n) {
      const x = s.charCodeAt(j);
      if (x === 0x07 || x === 0x9c) return j + 1;
      if (x === 0x1b) return s.charCodeAt(j + 1) === 0x5c ? j + 2 : j;
      j++;
    }
    return j;
  };
  while (i < n) {
    const c = s.charCodeAt(i);
    if ((c >= 0x20 && c < 0x7f) || c > 0x9f || c === 0x0a || c === 0x09) { i++; continue; }
    if (i > start) parts.push(s.slice(start, i));
    if (c === 0x1b) {
      const d = s.charCodeAt(i + 1);
      if (d === 0x5b) i = skipCsi(i + 2);
      else if (d === 0x5d || d === 0x50 || d === 0x5f || d === 0x5e || d === 0x58) i = skipString(i + 2);
      else if (d >= 0x20 && d <= 0x2f) {   // ESC, intermediates, a final character (ESC ( B …)
        let j = i + 1;
        while (j < n) { const x = s.charCodeAt(j); if (x < 0x20 || x > 0x2f) break; j++; }
        i = j < n && s.charCodeAt(j) >= 0x30 && s.charCodeAt(j) <= 0x7e ? j + 1 : j;
      } else if (d >= 0x30 && d <= 0x7e) i += 2;
      else i += 1;
    } else if (c === 0x9b) i = skipCsi(i + 1);
    else if (c === 0x9d || c === 0x90 || c === 0x9f || c === 0x9e || c === 0x98) i = skipString(i + 1);
    else i += 1;
    start = i;
  }
  if (start < n) parts.push(s.slice(start));
  return parts.join('');
}

// captureText(raw, lines) -> {text, lines, cut, wide}: the last `lines` lines of a capture, cleaned (stripTerminal),
// without trailing spaces or the blank lines below the last output; at most textMax characters (the newest lines
// kept: cut) and lineMax per line (wide: how many lines were cut so)
export function captureText(raw, lines, { textMax = CAPTURE.textMax, lineMax = CAPTURE.lineMax } = {}) {
  const all = stripTerminal(typeof raw === 'string' ? raw : '').split('\n');
  let end = all.length;
  while (end > 0 && all[end - 1].trim() === '') end--;
  const from = Math.max(0, end - lines);
  const out = [];
  let size = 0, cut = false, wide = 0;
  for (let k = end - 1; k >= from; k--) {
    let l = all[k].trimEnd();
    if (l.length > lineMax) { l = `${l.slice(0, lineMax)} … [${l.length - lineMax} more characters]`; wide++; }
    if (size + l.length + 1 > textMax) { cut = true; break; }
    size += l.length + 1;
    out.push(l);
  }
  out.reverse();
  return { text: out.join('\n'), lines: out.length, cut, wide };
}

// runTail(cmd, args) -> {code, out: Buffer (its last maxBytes), err, cut}: a command's whole output, or its end
function runTail(cmd, args, timeoutMs, maxBytes, env = {}) {
  return new Promise((resolve) => {
    let c;
    try { c = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...childEnv({}, null), ...env } }); } catch (e) { resolve({ code: -1, err: e.message, out: Buffer.alloc(0), cut: false }); return; }
    const chunks = [];
    let size = 0, cut = false, err = '';
    c.stdout.on('data', (d) => {
      chunks.push(d); size += d.length;
      while (chunks.length > 1 && size - chunks[0].length >= maxBytes) { size -= chunks.shift().length; cut = true; }
    });
    c.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    c.on('error', (e) => { clearTimeout(t); resolve({ code: -1, err: e.code || e.message, out: Buffer.alloc(0), cut: false }); });
    c.on('close', (code) => {
      clearTimeout(t);
      let out = Buffer.concat(chunks);
      if (out.length > maxBytes) { out = out.subarray(out.length - maxBytes); cut = true; }
      resolve({ code, err, out, cut });
    });
  });
}

// terminalCapture({lines?, pane?}) -> {pane, window: {index, name}, command, lines, asked, text, cut, wide}
export async function terminalCapture(req = {}, { tmux = tmuxBin(), procDir = PROC_DIR } = {}) {
  const n = req.lines === undefined || req.lines === null ? CAPTURE.linesDefault : req.lines;
  if (!Number.isInteger(n) || n < 1 || n > CAPTURE.linesMax) throw new Error(`lines: a whole number from 1 to ${CAPTURE.linesMax}`);
  const asked = req.pane === undefined || req.pane === null ? null : req.pane;
  if (asked !== null && (typeof asked !== 'string' || !PANE_ID.test(asked))) throw new Error('bad pane id');
  if ((await run(tmux, ['has-session', '-t', `=${TMUX_SESSION}`])).code !== 0) throw new Error('the terminal has no tmux session yet: open the terminal once');
  const listed = await tmuxHooks(tmux);
  if (listed.error) throw new Error(listed.error);
  const set = listed.hooks.filter((h) => CAPTURE_HOOKS.includes(h));
  if (set.length) {
    throw new Error(`the terminal's tmux has hooks (${set.join(', ')}) set, by something in the sandbox or your tmux settings, that would run each time it is read: ` +
      'copy the lines yourself, or remove them (tmux set-hook -gu …)');
  }
  // the pane: the one named (one of the session's), else the session's current one (what the terminal panel shows).
  // tmux itself says whether its session is exactly `claude` (a 1 or a 0: a session named "claude|%7…" cannot pass for
  // it), then the pane's id and the window's index — fixed shapes, parsed first —, then the free texts last; a
  // printable separator, and a UTF-8 locale for the client (with LANG=C tmux prints a control character as "_")
  const d = await run(tmux, ['display-message', '-p', '-t', asked ?? `=${TMUX_SESSION}:`, CAPTURE_FORMAT], 10000, 4000, CAPTURE_ENV);
  if (d.code !== 0 || d.cut) throw new Error(asked ? 'no such pane in the terminal' : `tmux: ${printable(d.err, 200) || `exit ${d.code}`}`);
  const m = d.out.match(/^1\|(%[0-9]{1,6})\|([0-9]{1,6})\|([01])\|([01])\|([1-9][0-9]{0,9})\|([^\n]*)\n?$/);
  if (!m || (asked !== null && m[1] !== asked)) throw new Error('no such pane in the terminal');
  const [, pane, index, started, marked, pid, rest] = m;
  const bar = rest.indexOf('|');
  if (started === '1' || marked === '1' || paneRunsTool(pid, procDir)) {
    throw new Error('that window runs one of your AI subscriptions\' tools, whose screen may show a sign-in code: it is not read (copy what you need from it yourself)');
  }
  // -p: to stdout; -J: wrapped lines joined; -S -N: from N lines back in the history (and the screen below them)
  const r = await runTail(tmux, ['capture-pane', '-p', '-J', '-S', `-${n}`, '-t', pane], 10000, CAPTURE.readMax, CAPTURE_ENV);
  if (r.code !== 0) throw new Error(`tmux: ${printable(r.err, 200) || `exit ${r.code}`}`);
  const t = captureText(new TextDecoder('utf-8').decode(r.out), n);
  return { pane, window: { index: Number(index), name: printable(bar < 0 ? '' : rest.slice(bar + 1), 60) },
    command: printable(bar < 0 ? rest : rest.slice(0, bar), 60), lines: t.lines, asked: n, text: t.text, cut: t.cut || r.cut, wide: t.wide };
}

// --- Run & test (run.list / run.start / run.results / run.show): the workspace's tasks, read from its own files —
// --- package.json's scripts, the targets of the Makefile make would read, pyproject.toml's entry points
// --- ([project.scripts], [tool.poetry.scripts]) — nothing is run to list them. One is run by its name through a fixed
// --- wrapper (`npm run -- <name>`, `make -- <target>`, `python3 -I -c <the loader below> <name> <module:function>`, the
// --- image's own programs by their absolute path: never a command line put together from the files, and the name is
// --- one listed now) in a new window of the terminal's tmux session, in the environment made above (windowCommand,
// --- taskEnv), by this file's runner (--run-task), which shows its output there and keeps its exit status and last 64
// --- KiB for the page's Problems list — and only while the task is what the page showed (its digest). The files are the
// --- workspace's, which anything in the sandbox can write (Claude too): the page shows the task in full first.
const RUN_DIR = process.env.BN_CODE_RUNS || '/tmp/bn-coded/runs';
const SELF = fileURLToPath(import.meta.url);
const TASK_FILE_MAX = 1 << 20;           // package.json, the Makefile, pyproject.toml, .npmrc: read up to 1 MiB
export const TASKS_MAX = 100;            // tasks listed per file
export const TASK_TEXT_MAX = 8000;       // a script, recipe or entry point shown in full up to this many characters
export const RUN_TAIL = 64 << 10;        // a run's output kept: its last 64 KiB
const RUN_LIST_TAIL = 4 << 10;           // (of it in the list: the last 4 KiB)
const RUNS_KEEP = 20, RUNS_AT_ONCE = 8;
// the names a wrapper takes (after `--`: never an option); a task with another name is listed, not offered
export const RUN_NAME = {
  npm: /^[A-Za-z0-9_][A-Za-z0-9_.:@\/+-]{0,99}$/,
  make: /^[A-Za-z0-9_][A-Za-z0-9_.\/+-]{0,99}$/,
  python: /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/,
};
const PY_REF = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*:[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
// an entry point called as the script pip installs for it would call it: its name as sys.argv[0], its return value the
// exit status. python3 runs isolated (-I: no PYTHON* variables, no user site-packages, the folder not first on sys.path
// while the loader imports its own few modules); the workspace's top folder is put first on sys.path only then, for the
// entry point's module — the workspace's code, like a script's
export const PY_LOADER = "import functools, importlib, sys; sys.path.insert(0, ''); n, r = sys.argv[1:3]; m, _, a = r.partition(':'); sys.argv = [n]; " +
  "sys.exit(functools.reduce(getattr, a.split('.'), importlib.import_module(m))())";
const RUN_ID = /^[0-9a-f]{16}$/;
const RUN_WINDOW = /^@[0-9]{1,9}$/;
export const shq = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);

// the image's own programs the wrappers run (absolute paths, root's alone; null: not in the image)
export const imagePrograms = () => ({ node: imageProgram('node'), npm: imageProgram('npm'), make: imageProgram('make'), python3: imageProgram('python3') });
// runArgv(source, name, ref, progs) -> the fixed wrapper with the image's own programs by their absolute path — npm
// through the image's node (npm's own `#!/usr/bin/env node` would look node up in PATH) — or null without them
export function runArgv(source, name, ref, progs = imagePrograms()) {
  if (source === 'npm') return progs.node && progs.npm ? [progs.node, progs.npm, 'run', '--', name] : null;
  if (source === 'make') return progs.make ? [progs.make, '--', name] : null;
  return progs.python3 ? [progs.python3, '-I', '-c', PY_LOADER, name, ref] : null;
}
const NO_PROGRAM = { npm: 'npm or node is not the image\'s own here (root\'s, in /usr/local/bin or /usr/bin): run it in the terminal',
  make: 'make is not installed in the sandbox', python: 'python3 is not the image\'s own here: run it in the terminal' };
// runDigest(task) -> SHA-256 (hex) of what Run runs and what decides it: the wrapper's arguments, the folder, the texts
// shown (the script with npm's pre/post scripts, the target's recipe, the entry point) and the files read besides (a
// .npmrc, the whole Makefile) by their SHA-256. The code container computes the same over what it passes to the page
// (code/server/api.mjs runDigest; code/test checks that the two agree); a task changed meanwhile is refused.
export function runDigest({ source, name, argv, cwd, detail, files }) {
  return crypto.createHash('sha256').update(JSON.stringify([source, name, argv, cwd,
    (detail || []).map((d) => [d.name, d.text]), (files || []).map((f) => [f.path, f.sha256])])).digest('hex');
}
function taskRow(source, name, argv, detail, files = [], notes = []) {
  const t = { source, name, argv, cwd: '.', command: argv.map(shq).join(' '), detail, files, notes };
  t.digest = runDigest(t);
  return t;
}
const taskError = (source, name, error) => ({ source, name: String(name).slice(0, 200), error });

// taskFile(rel, root) -> {text, sha256} of a regular file in the root's top folder (never through a link, never a FIFO
// or device), {error} when one is there that cannot be used, null when there is none
function taskFile(rel, root = WS_ROOT) {
  const top = confine('.', { root });
  if (!top) return null;
  let fd;
  try { fd = fs.openSync(path.join(top, rel), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : { error: e.code === 'ELOOP' ? 'a link (not followed here)' : 'not readable' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { error: 'not a file' };
    if (st.size > TASK_FILE_MAX) return { error: 'larger than 1 MiB' };
    const b = Buffer.alloc(st.size);
    let pos = 0;
    while (pos < st.size) { const n = fs.readSync(fd, b, pos, st.size - pos, pos); if (!n) break; pos += n; }
    const buf = b.subarray(0, pos);
    return { text: buf.toString('utf8'), sha256: sha256(buf) };
  } catch { return { error: 'not readable' }; } finally { fs.closeSync(fd); }
}

// npmrcShown(text) -> the workspace .npmrc's settings as the confirmation shows them (a secret's value is not: auth,
// tokens, passwords, keys — nor a URL's user and password, registry=https://user:pass@host/), at most 100 lines of 300
// characters (cut after the hiding) — the file itself is bound by its SHA-256
const NPMRC_SECRET = /(auth|token|password|_pass|secret|cert|key)/i;
export function npmrcShown(text) {
  const out = [];
  let more = 0;
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (!t || t[0] === '#' || t[0] === ';') continue;
    if (out.length >= 100) { more++; continue; }
    const u = t.replace(/\/\/[^/@]*@/g, '//(hidden)@');
    const eq = u.indexOf('=');
    const k = (eq < 0 ? u : u.slice(0, eq)).trim();
    const shown = eq >= 0 && NPMRC_SECRET.test(k) ? `${k} = (a secret: not shown)` : u;
    out.push(shown.length > 300 ? `${shown.slice(0, 300)}…` : shown);
  }
  return out.join('\n') + (more ? `\n… (${more} more settings in the file)` : '') || '(no settings)';
}
// npmrcKeys(text) -> the setting names a .npmrc sets (at most 20, printable): shown before Run, since npm reads the
// workspace's .npmrc first — script-shell, node-options and others there change what a script runs
export function npmrcKeys(text) {
  const keys = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t[0] === '#' || t[0] === ';') continue;
    const eq = t.indexOf('=');
    const k = printable((eq < 0 ? t : t.slice(0, eq)).trim(), 60);
    if (k && keys.length < 20 && !keys.includes(k)) keys.push(k);
  }
  return keys;
}

// npmTasks(text, npmrc) -> {tasks, more} | {error}: package.json's scripts, each with the pre<name> and post<name>
// scripts npm runs around it by itself
export function npmTasks(text, npmrc = null, progs = imagePrograms()) {
  let j;
  try { j = JSON.parse(text); } catch { return { error: 'not valid JSON' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: 'not a JSON object' };
  if (!Object.hasOwn(j, 'scripts')) return { tasks: [], more: false };
  const scripts = j.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return { error: '"scripts" is not an object' };
  const own = (k) => (Object.hasOwn(scripts, k) && typeof scripts[k] === 'string' ? scripts[k] : null);
  const files = npmrc ? [{ path: '.npmrc', sha256: npmrc.sha256 }] : [];
  const notes = npmrc ? [`The workspace's .npmrc (above) is read first — it sets ${npmrc.keys.length ? npmrc.keys.join(', ') : 'nothing'}: settings such as script-shell or node-options there change what runs. npm reads no other npmrc here (not yours, not the global one).`] : [];
  const rcDetail = npmrc ? [{ name: '.npmrc (the workspace\'s)', text: npmrc.shown }] : [];
  const names = Object.keys(scripts);
  const tasks = [];
  for (const name of names.slice(0, TASKS_MAX)) {
    const script = scripts[name];
    if (typeof script !== 'string') { tasks.push(taskError('npm', name, 'its script is not a string')); continue; }
    if (!RUN_NAME.npm.test(name)) { tasks.push(taskError('npm', name, 'not a name the Run menu passes on (letters, digits and _ . : @ / + -): run it in the terminal')); continue; }
    const pre = own(`pre${name}`), post = own(`post${name}`);
    const detail = [...rcDetail, ...(pre !== null ? [{ name: `pre${name}`, text: pre }] : []), { name, text: script }, ...(post !== null ? [{ name: `post${name}`, text: post }] : [])];
    if (detail.some((d) => d.text.length > TASK_TEXT_MAX)) { tasks.push(taskError('npm', name, 'its script is too long to show here: run it in the terminal')); continue; }
    const argv = runArgv('npm', name, null, progs);
    tasks.push(argv ? taskRow('npm', name, argv, detail, files, notes) : taskError('npm', name, NO_PROGRAM.npm));
  }
  return { tasks, more: names.length > TASKS_MAX };
}

// makeTargets(text) -> {targets: [{name, recipe} | {name, error}], includes, more}: the `name:` lines of a Makefile
// (make itself is not asked: it would run $(shell …) in the file), each with the tab-indented recipe after it.
// Skipped: special targets (.PHONY …), pattern rules, names made of variables, assignments (=, :=, ::=).
export function makeTargets(text) {
  const lines = text.split('\n');
  const found = new Map();
  let includes = false, more = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line[0] === '\t' || line[0] === ' ' || line[0] === '#') continue;
    if (/^[-s]?include[ \t]/.test(line)) { includes = true; continue; }
    const c = line.indexOf(':');
    if (c <= 0 || line[c + 1] === '=' || (line[c + 1] === ':' && line[c + 2] === '=')) continue;
    const head = line.slice(0, c);
    if (/[=$%(){};\\]/.test(head)) continue;
    const recipe = [];
    let j = i + 1;
    for (; j < lines.length && lines[j][0] === '\t'; j++) if (recipe.length < 40) recipe.push(lines[j].slice(1).replace(/\r$/, ''));
    const extra = j - i - 1 - recipe.length;
    const text1 = recipe.join('\n') + (extra > 0 ? `\n… (${extra} more lines in the file)` : '');
    for (const name of head.trim().split(/[ \t]+/)) {
      if (!name || name[0] === '.') continue;
      const had = found.get(name);
      if (had) { if (!had.error && !had.recipe && text1) had.recipe = text1; continue; }
      if (found.size >= TASKS_MAX) { more = true; continue; }
      found.set(name, RUN_NAME.make.test(name) ? { name, recipe: text1 }
        : { name: name.slice(0, 200), error: 'not a name the Run menu passes on (letters, digits and _ . / + -): run it in the terminal' });
    }
  }
  return { targets: [...found.values()], includes, more };
}

// pyEntries(text) -> {entries: [{name, ref, table} | {name, error}], more}: the `name = "module:function"` lines of
// pyproject.toml's [project.scripts] and [tool.poetry.scripts] (a line-by-line reading: no TOML parser here)
const unquote = (s) => (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0] ? s.slice(1, -1) : s);
export function pyEntries(text) {
  const entries = [], seen = new Set();
  let table = null, more = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line[0] === '[') {
      const end = line.indexOf(']');
      const inner = end > 0 ? line.slice(1, end).replace(/[ \t"']/g, '') : '';
      table = inner === 'project.scripts' || inner === 'tool.poetry.scripts' ? inner : null;
      continue;
    }
    if (!table || !line || line[0] === '#') continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const name = unquote(line.slice(0, eq).trim());
    if (seen.has(name)) continue;
    seen.add(name);
    if (entries.length >= TASKS_MAX) { more = true; break; }
    const v = line.slice(eq + 1).trim();
    const close = v[0] === '"' || v[0] === "'" ? v.indexOf(v[0], 1) : -1;
    const ref = close > 0 ? v.slice(1, close) : null;
    if (!RUN_NAME.python.test(name)) entries.push({ name: name.slice(0, 200), error: 'not a name the Run menu passes on (letters, digits and _ . -): run it in the terminal' });
    else if (ref === null || ref.length > 300 || !PY_REF.test(ref)) entries.push({ name, error: 'not a "module:function" entry point (extras, a table or another form): run it in the terminal' });
    else entries.push({ name, ref, table });
  }
  return { entries, more };
}

// runList(root) -> {sources: [{source, file, exists, error, more}], tasks}: every task of the root's top folder (the
// project's), each with its wrapper's arguments, its texts and its digest (or why it is not offered)
export function runList(root = WS_ROOT) {
  const sources = [], tasks = [];
  const progs = imagePrograms();
  const pkg = taskFile('package.json', root);
  const src = (source, file, f, r = {}) => sources.push({ source, file, exists: f !== null, error: f?.error ?? r.error ?? null, more: r.more === true });
  if (!pkg || pkg.error) src('npm', 'package.json', pkg);
  else {
    const rc = taskFile('.npmrc', root);
    if (rc?.error) src('npm', 'package.json', pkg, { error: `the workspace's .npmrc is ${rc.error}: npm would read it — run npm in the terminal` });
    else {
      const r = npmTasks(pkg.text, rc && { sha256: rc.sha256, keys: npmrcKeys(rc.text), shown: npmrcShown(rc.text) }, progs);
      src('npm', 'package.json', pkg, r);
      tasks.push(...(r.tasks || []));
    }
  }
  // the Makefile GNU make reads, in its order (its targets listed even without the image's own make — an image from
  // before it had one — but not offered then)
  let mfName = 'Makefile', mf = null;
  let here = [];
  try { here = fs.readdirSync(confine('.', { root }) || root.abs).slice(0, 100000); } catch { /* none */ }
  // (by the names in the folder: on a case-insensitive disk "makefile" would open "Makefile" too)
  for (const n of ['GNUmakefile', 'makefile', 'Makefile']) { if (!here.includes(n)) continue; const f = taskFile(n, root); if (f !== null) { mfName = n; mf = f; break; } }
  if (!mf || mf.error) src('make', mfName, mf);
  else if (!progs.make) {
    const r = makeTargets(mf.text);
    src('make', mfName, mf, { error: 'make is not installed in the sandbox: its targets are listed, not run', more: r.more });
    for (const t of r.targets) tasks.push(taskError('make', t.name, 'make is not installed in the sandbox'));
  } else {
    const r = makeTargets(mf.text);
    src('make', mfName, mf, r);
    const files = [{ path: mfName, sha256: mf.sha256 }];
    const notes = r.includes ? [`${mfName} includes other files: make reads them too (and its variables decide what the recipe runs).`] : [];
    for (const t of r.targets) {
      tasks.push(t.error ? taskError('make', t.name, t.error) : t.recipe.length > TASK_TEXT_MAX ? taskError('make', t.name, 'its recipe is too long to show here: run it in the terminal')
        : taskRow('make', t.name, runArgv('make', t.name, null, progs), [{ name: `${mfName}: ${t.name}`, text: t.recipe }], files, notes));
    }
  }
  const py = taskFile('pyproject.toml', root);
  if (!py || py.error) src('python', 'pyproject.toml', py);
  else {
    const r = pyEntries(py.text);
    src('python', 'pyproject.toml', py, r);
    for (const e of r.entries) {
      const argv = e.error ? null : runArgv('python', e.name, e.ref, progs);
      tasks.push(e.error ? taskError('python', e.name, e.error) : !argv ? taskError('python', e.name, NO_PROGRAM.python)
        : taskRow('python', e.name, argv, [{ name: `pyproject.toml [${e.table}]`, text: `${e.name} = "${e.ref}"` }]));
    }
  }
  return { sources, tasks };
}

// --- runs: <RUN_DIR>/<id>.json (bn-coded: what was started, its window), <id>.pid.json and <id>.result.json (the
// --- runner: its process, then the exit status and the output's tail). The sandbox can write them all: the code
// --- container and the page treat them as text.
function readRunFile(name, max) {
  const b = readRegular(path.join(RUN_DIR, name), max);
  if (!b) return null;
  try { const j = JSON.parse(b.toString('utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}
function writeRunFile(dir, name, obj) {
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, name));
}
const runFiles = (id) => [`${id}.json`, `${id}.pid.json`, `${id}.result.json`];
// runIds() -> the runs' ids in the folder, newest first (by their record's time on disk: nothing read yet)
function runIds() {
  let names = [];
  try { names = fs.readdirSync(RUN_DIR); } catch { return []; }
  const out = [];
  for (const n of names.slice(0, 5000)) {
    const m = n.match(/^([0-9a-f]{16})\.json$/);
    if (!m) continue;
    try { const st = fs.lstatSync(path.join(RUN_DIR, n)); if (st.isFile()) out.push([m[1], st.mtimeMs]); } catch { /* gone */ }
  }
  return out.sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
// runRecords() -> the newest runs' records (at most 40 read), newest first
function runRecords() {
  const recs = [];
  for (const id of runIds().slice(0, 2 * RUNS_KEEP)) {
    const r = readRunFile(`${id}.json`, 16 << 10);
    if (r && r.id === id) recs.push(r);
  }
  return recs.sort((a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0));
}
const procStartIn = (pid, procDir) => {
  try { return fs.readFileSync(path.join(procDir, String(pid), 'stat'), 'utf8').replace(/^.*\) /s, '').split(' ')[19] || ''; } catch { return ''; }
};
function runState(rec, procDir) {
  const res = readRunFile(`${rec.id}.result.json`, 6 * RUN_TAIL + (16 << 10));
  if (res) return { state: 'done', res };
  const p = readRunFile(`${rec.id}.pid.json`, 1024);
  const alive = p && Number.isInteger(p.pid) && p.pid > 1 && typeof p.start === 'string' && p.start !== '' && procStartIn(p.pid, procDir) === p.start;
  // (a runner not started yet: a few seconds' grace)
  return { state: alive || (!p && Date.now() - (Number(rec.startedAt) || 0) < 15000) ? 'running' : 'lost', res: null };
}

// runStart(source, name, digest) — that task (listed again now: it must still be what the page showed) in a new window
// of the terminal's tmux session, through its fixed wrapper, run by this file's runner; the window stays (a shell in
// the workspace) when it ends
export async function runStart(source, name, digest, { tmux = tmuxBin(), procDir = '/proc', root = WS_ROOT } = {}) {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('no digest of the task shown');
  if (typeof source !== 'string' || !Object.hasOwn(RUN_NAME, source) || typeof name !== 'string' || !RUN_NAME[source].test(name)) throw new Error('no such task');
  const t = runList(root).tasks.find((x) => x.source === source && x.name === name);
  if (!t) throw new Error('no such task in the workspace (any more)');
  if (t.error) throw new Error(`${name}: ${t.error}`);
  if (t.digest !== digest) throw new Error('the task changed since it was shown: review it again');
  const top = confine('.', { root });
  if (!top) throw new Error('no workspace');
  const node = imageProgram('node');
  if (!node) throw new Error('node is not the image\'s own here: run it in the terminal');
  const recs = runRecords();
  if (recs.filter((r) => runState(r, procDir).state === 'running').length >= RUNS_AT_ONCE) throw new Error(`${RUNS_AT_ONCE} tasks run already: wait for one to end, or close its window`);
  await tmuxSession(tmux);
  const unsafe = await tmuxGuard(tmux, { procDir });
  if (unsafe) throw new Error(unsafe);
  fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  // (the last 20 runs are kept: the oldest go, with their files)
  for (const old of runIds().slice(RUNS_KEEP - 1)) for (const f of runFiles(old)) { try { fs.unlinkSync(path.join(RUN_DIR, f)); } catch { /* gone */ } }
  const id = crypto.randomBytes(8).toString('hex');
  const rec = { id, source, name, command: t.command, startedAt: Date.now(), window: null, root: pageRoot(root) };
  writeRunFile(RUN_DIR, `${id}.json`, rec);
  const window = `run-${name}`.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 40);
  // the runner and the wrapper as their own arguments (no shell parses them), in the environment made here (taskEnv;
  // windowCommand: bash without BASH_ENV and the like only starts it, then stays as the window's shell)
  const args = ['new-window', '-d', '-P', '-F', '#{window_id}', '-t', `=${TMUX_SESSION}:`, '-n', window, '-c', tmuxDir(top), ...WINDOW_CLEAR, '--',
    ...windowCommand('DevOS ADE run', taskEnv(), [node, SELF, '--run-task', RUN_DIR, id, '--', ...t.argv])];
  const r = await run(tmux, args);
  if (r.code !== 0) {
    for (const f of runFiles(id)) { try { fs.unlinkSync(path.join(RUN_DIR, f)); } catch { /* gone */ } }
    throw new Error(`tmux: ${printable(r.err, 200) || `exit ${r.code}`}`);
  }
  const win = r.out.trim();
  rec.window = RUN_WINDOW.test(win) ? win : null;
  writeRunFile(RUN_DIR, `${id}.json`, rec);
  return { ok: true, id, window: rec.window, source, name, command: t.command };
}

// runResults(id?) -> {runs}: the last runs, newest first (with the last 4 KiB of each one's output), or that one run
// with all that was kept of it (64 KiB)
export function runResults(id = null, { procDir = '/proc' } = {}) {
  if (id !== null && (typeof id !== 'string' || !RUN_ID.test(id))) throw new Error('bad run id');
  const recs = runRecords().filter((r) => id === null || r.id === id).slice(0, RUNS_KEEP);
  const max = id === null ? RUN_LIST_TAIL : RUN_TAIL;
  return { runs: recs.map((rec) => {
    const { state, res } = runState(rec, procDir);
    const row = { id: rec.id, source: rec.source, name: rec.name, command: rec.command, window: rec.window, startedAt: rec.startedAt, state, root: typeof rec.root === 'string' ? rec.root : '' };
    if (res) {
      const tail = typeof res.tail === 'string' ? res.tail : '';
      Object.assign(row, { exitCode: res.exitCode, signal: res.signal, error: res.error ?? null, endedAt: res.endedAt, bytes: res.bytes,
        tail: tail.length > max ? tail.slice(-max) : tail, cut: res.cut === true || tail.length > max });
    }
    return row;
  }) };
}

// runShow(id) — that run's window made the current one of the terminal's tmux session (the terminal panel shows it)
export async function runShow(id, { tmux = tmuxBin() } = {}) {
  if (typeof id !== 'string' || !RUN_ID.test(id)) throw new Error('bad run id');
  const rec = readRunFile(`${id}.json`, 16 << 10);
  if (!rec || typeof rec.window !== 'string' || !RUN_WINDOW.test(rec.window)) throw new Error('no window for that run');
  const r = await run(tmux, ['select-window', '-t', rec.window]);
  if (r.code !== 0) throw new Error('its window is closed');
  return { ok: true, window: rec.window };
}

// runTask(dir, id, argv) — the runner, in the task's tmux window (bn-coded.mjs --run-task <dir> <id> -- <argv>): the
// task without input (a test runner then runs once instead of watching), its output shown here as it comes, and its
// exit status with the last 64 KiB of that output in <dir>/<id>.result.json. Ctrl-C reaches the task (the same process
// group); the runner waits for it and records how it ended.
export function runTask(dir, id, argv, { out = process.stdout, procDir = '/proc' } = {}) {
  return new Promise((resolve) => {
    if (typeof id !== 'string' || !RUN_ID.test(id) || !Array.isArray(argv) || !argv.length) { out.write('bn-coded --run-task: bad arguments\n'); resolve(2); return; }
    const t0 = Date.now();
    const save = (name, obj) => { try { writeRunFile(dir, name, obj); } catch { /* the list then says the run was lost */ } };
    save(`${id}.pid.json`, { pid: process.pid, start: procStartIn(process.pid, procDir) });
    out.write(`\x1b[2m▶ ${argv.map(shq).join(' ')}\n  (DevOS ADE's Run: its exit status and the last 64 KiB of its output go to the Code page's Problems list)\x1b[0m\n\n`);
    const chunks = [];
    let size = 0, total = 0, done = false, child = null;
    const keep = (d) => {
      chunks.push(d); size += d.length; total += d.length;
      while (chunks.length > 1 && size - chunks[0].length >= RUN_TAIL) size -= chunks.shift().length;
    };
    const finish = ({ exitCode = null, signal = null, error = null }) => {
      if (done) return;
      done = true;
      let b = Buffer.concat(chunks);
      if (b.length > RUN_TAIL) b = b.subarray(b.length - RUN_TAIL);
      let k = 0;
      while (k < b.length && k < 4 && (b[k] & 0xc0) === 0x80) k++;   // (not from the middle of a character)
      const endedAt = Date.now();
      save(`${id}.result.json`, { id, exitCode, signal, error, startedAt: t0, endedAt, bytes: total, cut: total > RUN_TAIL, tail: b.subarray(k).toString('utf8') });
      const secs = ((endedAt - t0) / 1000).toFixed(1);
      out.write(`\n\x1b[2m■ ${error ? printable(error, 200) : signal ? `ended by ${signal}` : `exited with status ${exitCode}`} after ${secs} s\x1b[0m\n`);
      resolve(Number.isInteger(exitCode) ? exitCode : signal ? 128 + (os.constants.signals[signal] || 0) : 1);
    };
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { finish({ error: `${argv[0]}: ${e.code || e.message}` }); return; }
    process.on('SIGINT', () => {});
    for (const s of ['SIGTERM', 'SIGHUP']) process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out.write(d); keep(d); });
    child.on('error', (e) => finish({ error: `${argv[0]}: ${e.code === 'ENOENT' ? 'not found' : e.code || e.message}` }));
    child.on('close', (code, signal) => finish({ exitCode: code, signal }));
  });
}

// runTty(label, argv) — a launch.json entry in its window (bn-coded.mjs --run-tty <label> -- <program> <args>): the
// window's terminal is its own (a dev server's keys work); then a line says how it ended, and bash stays as the shell
export function runTty(label, argv, { out = process.stdout } = {}) {
  return new Promise((resolve) => {
    if (!Array.isArray(argv) || !argv.length) { out.write('bn-coded --run-tty: bad arguments\n'); resolve(2); return; }
    let done = false, child = null;
    const end = (status, what) => {
      if (done) return;
      done = true;
      out.write(`\n[${printable(label, 120)} ${what} — this window stays: a shell in its folder]\n`);
      resolve(status);
    };
    try { child = spawn(argv[0], argv.slice(1), { stdio: 'inherit' }); } catch (e) { end(1, `could not start: ${e.code || e.message}`); return; }
    process.on('SIGINT', () => {});
    for (const s of ['SIGTERM', 'SIGHUP']) process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
    child.on('error', (e) => end(1, `could not start: ${e.code === 'ENOENT' ? 'not found' : e.code || e.message}`));
    child.on('close', (code, signal) => end(Number.isInteger(code) ? code : 128 + (os.constants.signals[signal] || 0), signal ? `ended by ${signal}` : `exited with status ${code}`));
  });
}

// sessionRunning(id) -> {running, pid?}: whether a process in the sandbox other than this bn-coded's own children has
// an argument holding that session id, in any form (`devos-claude --resume <id>` in the terminal, `-r<id>`,
// `--resume=<id>`, `--session-id <id>`, a path to its transcript …): the code container resumes a conversation in the
// page only while nothing else runs it — two Claude Code processes would both append to its transcript. A process that
// only mentions it (grep <id>, tail -f <id>.jsonl) counts too: the safe side.
export function sessionRunning(id, procDir = '/proc') {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('bad session id');
  const want = id.toLowerCase();
  const mine = new Set();
  try { for (const n of fs.readdirSync(CHILDREN)) mine.add(n); } catch { /* none */ }
  let pids = [];
  try { pids = fs.readdirSync(procDir).filter((n) => /^[1-9][0-9]{0,9}$/.test(n)); } catch { return { running: false, checked: false } }
  for (const n of pids.slice(0, 16384)) {
    if (mine.has(n) || Number(n) === process.pid) continue;
    let fd;
    try { fd = fs.openSync(path.join(procDir, n, 'cmdline'), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch { continue; }
    let argv;
    try { argv = readSlice(fd, 0, 64 << 10).toString('utf8').split('\0'); } catch { continue; } finally { fs.closeSync(fd); }
    // any argument holding the id: --resume ID, --resume=ID, -rID, --session-id ID / =ID, a path to its transcript…
    // (a false positive only refuses a resume here, with the reason; a miss would let two processes write it)
    if (argv.some((a) => a.toLowerCase().includes(want))) return { running: true, pid: Number(n) };
  }
  return { running: false };
}

// --- permission rules (perm.read / perm.remove): the sandbox's user settings, where Claude Code writes the rules
// --- "Always" adds, and the workspace's .claude/settings.json and settings.local.json (read only here: your folder,
// --- which Claude Code on your computer reads too). Rules are text to the page; a file that is not a regular file of
// --- at most PERM_MAX_FILE bytes, or not a JSON object, is reported (never parsed beyond that, never changed).
export const PERM_LISTS = ['allow', 'ask', 'deny'];
const PERM_MAX_FILE = 256 << 10, PERM_MAX_RULES = 500, PERM_RULE_CHARS = 4000;
const USER_SETTINGS = () => path.join(CONFIG_DIR, 'settings.json');
// permOf(buf) -> what a settings file says about permissions (rules as strings; anything else counted as `other`)
export function permOf(buf) {
  const out = { allow: [], ask: [], deny: [], other: 0, truncated: false, defaultMode: null, directories: [] };
  let j;
  try { j = JSON.parse(buf.toString('utf8')); } catch { return { ...out, error: 'not valid JSON' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ...out, error: 'not a JSON object' };
  const p = j.permissions;
  if (p === undefined || p === null) return out;
  if (typeof p !== 'object' || Array.isArray(p)) return { ...out, error: '"permissions" is not an object' };
  for (const k of PERM_LISTS) {
    const list = Array.isArray(p[k]) ? p[k] : [];
    for (const r of list) {
      if (typeof r !== 'string' || !r.length || r.length > PERM_RULE_CHARS) { out.other++; continue; }
      if (out[k].length >= PERM_MAX_RULES) { out.truncated = true; continue; }
      out[k].push(r);
    }
  }
  if (typeof p.defaultMode === 'string' && p.defaultMode.length <= 40) out.defaultMode = p.defaultMode;
  if (Array.isArray(p.additionalDirectories)) out.directories = p.additionalDirectories.filter((d) => typeof d === 'string' && d.length <= 4096).slice(0, 50);
  return out;
}
// permRead(abs, display) -> {path, exists, sha256, size, mtimeMs, allow, ask, deny, …} for one settings file
function permFile(abs, display) {
  if (!abs) return { path: display, exists: false, error: 'a folder on its way is a link' };
  let fd;
  try { fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    return e.code === 'ENOENT' ? { path: display, exists: false } : { path: display, exists: true, error: e.code === 'ELOOP' ? 'a link: not read' : printable(e.code || e.message, 60) };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { path: display, exists: true, error: 'not a regular file' };
    if (st.size > PERM_MAX_FILE) return { path: display, exists: true, size: st.size, error: `larger than ${PERM_MAX_FILE >> 10} KiB: not read` };
    const b = readSlice(fd, 0, st.size);
    return { path: display, exists: true, size: st.size, mtimeMs: st.mtimeMs, sha256: sha256(b), ...permOf(b) };
  } finally { fs.closeSync(fd); }
}
// a file of the root's .claude folder (the project's): never through a link on the way (missing folder: not there)
function workspacePerm(rel, root = WS_ROOT) {
  let st = null;
  try { st = fs.lstatSync(path.join(root.abs, '.claude')); } catch { return { path: rel, exists: false }; }
  if (!st.isDirectory()) return { path: rel, exists: false, error: 'a folder on its way is a link (or not a folder): not read' };
  return permFile(watchPath(rel, false, root), rel);
}
export function permRead(root = WS_ROOT) {
  return {
    user: permFile(USER_SETTINGS(), '~/.claude/settings.json'),
    project: workspacePerm('.claude/settings.json', root),
    local: workspacePerm('.claude/settings.local.json', root),
  };
}
// permRemove({list, rule, ifSha256}) — that rule (every copy of it) out of the user settings' permissions[list], only
// while the file's SHA-256 is still ifSha256; every other key and value kept (the file is JSON with 2-space indents
// afterwards, as Claude Code writes it); a temporary file beside it, renamed into place, its mode kept
// the user settings as they are now: { buf, mode } (never through a link; a regular file of at most PERM_MAX_FILE)
function readUserSettings(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    throw new Error(e.code === 'ENOENT' ? 'there are no user settings (any more)' : 'the user settings cannot be read');
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > PERM_MAX_FILE) throw new Error('the user settings are not a regular file of at most 256 KiB: change them in the terminal');
    return { buf: readSlice(fd, 0, st.size), mode: st.mode & 0o777 };
  } finally { fs.closeSync(fd); }
}
const PERM_CHANGED = 'the user settings changed since they were shown: look again';
// (hooks.beforeCommit: tests only — a write landing between the read and the rename; never reachable from the socket)
export function permRemove(req, hooks = {}) {
  const list = req?.list, rule = req?.rule;
  if (!PERM_LISTS.includes(list)) throw new Error('list: allow, ask or deny');
  if (typeof rule !== 'string' || !rule.length || rule.length > PERM_RULE_CHARS) throw new Error('bad rule');
  if (typeof req.ifSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(req.ifSha256)) throw new Error('ifSha256: the SHA-256 of the file as shown');
  const file = USER_SETTINGS();
  const { buf, mode } = readUserSettings(file);
  if (sha256(buf) !== req.ifSha256) throw new Error(PERM_CHANGED);
  let j;
  try { j = JSON.parse(buf.toString('utf8')); } catch { throw new Error('the user settings are not valid JSON: change them in the terminal'); }
  const arr = j && typeof j === 'object' && !Array.isArray(j) && j.permissions && typeof j.permissions === 'object' && !Array.isArray(j.permissions) ? j.permissions[list] : null;
  if (!Array.isArray(arr)) throw new Error('no such rule');
  const kept = arr.filter((r) => r !== rule);
  if (kept.length === arr.length) throw new Error('no such rule');
  j.permissions[list] = kept;
  const data = Buffer.from(`${JSON.stringify(j, null, 2)}\n`, 'utf8');
  const tmp = path.join(CONFIG_DIR, `.bn-upload-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const out = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    for (let off = 0; off < data.length;) off += fs.writeSync(out, data, off);
    fs.fchmodSync(out, mode || 0o600);
    fs.fsyncSync(out);
  } catch (e) { fs.closeSync(out); try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
  fs.closeSync(out);
  // just before the rename, the file once more: a rule Claude Code wrote meanwhile ("Always" on a card, the terminal)
  // is not lost to this copy (only a write in the microseconds between this read and the rename could be)
  try {
    if (typeof hooks.beforeCommit === 'function') hooks.beforeCommit();
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('a link now: not changed');
    if (sha256(readUserSettings(file).buf) !== req.ifSha256) throw new Error(PERM_CHANGED);
    fs.renameSync(tmp, file);
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
  return { ok: true, removed: arr.length - kept.length, sha256: sha256(data) };
}
// --- the watchlist (ws.sensitive / ws.restore): files of /workspace that run on your computer later. Never through a
// --- link: every folder on the way must be a real folder, a watched link is reported as a link (with a hash of what it
// --- points to when that is in /workspace), and nothing here writes through one. (Check-then-use races are possible —
// --- Node has no openat — but only with something running as this same user in the sandbox, which could write these
// --- files directly anyway: the watchlist is a detector, not a boundary.)
//   fixed files      git, VS Code, direnv, Claude Code, MCP, npm/yarn/pnpm, git hook managers, dev containers
//   hook folders     .git/hooks, .husky, and every core.hooksPath (husky v9's .husky/_, .githooks/ …) in /workspace
//   git itself       .git (a folder, or a "gitdir:" file — followed when it points into /workspace, with its commondir),
//                    its config and include.path / includeIf targets and a core.fsmonitor program in /workspace, its
//                    info/attributes, commondir and a rebase's to-do list, and submodules (.git/modules/*/config,
//                    …/hooks/*)
//   patterns         .devcontainer/*/devcontainer.json, *.code-workspace at the top
const WATCH_FILES = ['.envrc', '.vscode/tasks.json', '.vscode/settings.json', '.claude/settings.json', '.claude/settings.local.json',
  '.mcp.json', 'package.json', '.devcontainer.json', '.devcontainer/devcontainer.json', '.pre-commit-config.yaml', 'lefthook.yml',
  'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml', 'lefthook-local.yml', 'lefthook-local.yaml', '.lintstagedrc', '.lintstagedrc.json',
  '.lintstagedrc.yaml', '.lintstagedrc.yml', '.lintstagedrc.js', '.lintstagedrc.cjs', '.lintstagedrc.mjs', 'lint-staged.config.js',
  'lint-staged.config.cjs', 'lint-staged.config.mjs', '.yarnrc.yml', '.npmrc', '.pnpmfile.cjs'];
const WATCH_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const WATCH_MAX_FILE = 1 << 20, WATCH_MAX_DATA = 2 << 20, WATCH_MAX_DIR = 64, WATCH_MAX_HASH = 8 << 20, WATCH_MAX_MODULES = 16;
// at most this many entries in all (the code container takes 300) and git config files followed through includes;
// beyond either the answer says truncated (the page then says not everything could be checked) — never a silent cut
const WATCH_MAX_ENTRIES = 256, WATCH_MAX_INCLUDES = 16;
// every distinct core.hooksPath / core.fsmonitor value seen counts (an includeIf git does not apply could otherwise
// steer which one is watched), at most this many of each — beyond, truncated
const WATCH_MAX_GIT_VALUES = 4;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
// a path of the workspace this list may name: relative, one-line, no "." or ".." part
export const watchRel = (rel) => typeof rel === 'string' && rel.length > 0 && rel.length <= 1024 && !rel.startsWith('/') &&
  !/[\x00-\x1f\x7f\\]/.test(rel) && rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
// (a link's target counts when it is in the workspace or a folder of this computer: the sandbox sees them all)
const inWorkspace = (abs) => inside(abs);
const isFlag = (v) => /^(true|false|yes|no|on|off|1|0)?$/i.test(v.trim());

// watchPath(rel, create, root) -> the absolute path (rel: relative to the root, the project's folder) when every folder
// on the way is a real folder (create: missing ones are made, never through a link), else null
function watchPath(rel, create = false, root = WS_ROOT) {
  if (!watchRel(rel)) return null;
  let p = root.abs;
  for (const seg of rel.split('/').slice(0, -1)) {
    p = path.join(p, seg);
    let st;
    try { st = fs.lstatSync(p); } catch {
      if (!create) return null;
      try { fs.mkdirSync(p, { mode: 0o755 }); st = fs.lstatSync(p); } catch { return null; }
    }
    if (!st.isDirectory()) return null;
  }
  return path.join(root.abs, rel);
}
// readRegular(abs, max) -> the bytes of a regular file of at most `max` bytes, never through a link at its last part
// and never blocking on a FIFO or device put there meanwhile (O_NONBLOCK, then fstat: a regular file or nothing)
// head: a file larger than max gives its first max bytes (not null)
function readRegular(abs, max, head = false) {
  let fd;
  try { fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || (st.size > max && !head)) return null;
    const size = Math.min(st.size, max);
    const parts = [];
    let pos = 0;
    while (pos < size) {
      const b = readSlice(fd, pos, Math.min(1 << 20, size - pos));
      if (!b.length) break;
      parts.push(b); pos += b.length;
    }
    return Buffer.concat(parts);
  } catch { return null; } finally { fs.closeSync(fd); }
}
// readSmall(rel, max, root) -> the text of a regular file of the root (never through a link), or null
function readSmall(rel, max = WATCH_MAX_FILE, root = WS_ROOT) {
  const abs = watchPath(rel, false, root);
  const b = abs ? readRegular(abs, max) : null;
  return b ? b.toString('utf8') : null;
}
// a path git names (relative to `base`, a root-relative folder) -> root-relative, or null when outside the root
// (the value as git has it: a space at its end or its start is part of the name — never trimmed here)
function gitPathRel(value, base, root = WS_ROOT) {
  const v = value;
  if (!v || v.startsWith('~') || v.includes('\0')) return null;
  const abs = path.resolve(path.join(root.abs, base), v);
  if (!inRoot(abs, root) || abs === root.abs) return null;
  const rel = path.relative(root.abs, abs);
  return watchRel(rel) ? rel : null;
}
// dotsViaLink(value, base, root) -> whether a ".." of the path follows a link (lnk/../x): git opens it through the link —
// the folder above the link's target —, gitPathRel reads it on paper (the folder above the link). Said, never taken as
// resolved
function dotsViaLink(value, base, root = WS_ROOT) { return dotsViaLinkAt(value, path.join(root.abs, base)); }
// (the same from an absolute folder: the one helper every place that resolves a path git names — a gitdir file, a
// commondir, core.worktree, an include, a hooks path, an fsmonitor program — asks, here and in gitPlainVerdict)
function dotsViaLinkAt(value, baseAbs) {
  if (typeof value !== 'string' || !value.split('/').includes('..')) return false;
  let p = value.startsWith('/') ? '/' : baseAbs;
  for (const seg of value.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      try { if (fs.lstatSync(p).isSymbolicLink()) return true; } catch { /* not there: as on paper */ }
      p = path.dirname(p);
    } else p = path.join(p, seg);
  }
  return false;
}
// gitConfigLines(text) -> [{section, key, value}] as git reads them: comments (; #) end a line only outside double
// quotes, a value's quotes go and its escapes (\" \\ \n \t \b) are read; a key without "=" is true
export function gitConfigLines(text) {
  const out = [];
  let section = '';
  for (const raw of text.split('\n').slice(0, 5000)) {
    // the line up to its comment, quotes kept (a section header's subsection is quoted too)
    let line = '', q = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '\\' && i + 1 < raw.length) { line += ch + raw[++i]; continue; }
      if (ch === '"') q = !q;
      else if (!q && (ch === ';' || ch === '#')) break;
      line += ch;
    }
    line = line.trim();
    const sec = line.match(/^\[\s*([A-Za-z0-9.-]+)(\s+"((?:[^"\\]|\\.)*)")?\s*\]/);
    if (sec) { section = sec[1].toLowerCase(); continue; }
    const kv = line.match(/^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/);
    if (!kv || !section) continue;
    let value = '';
    if (kv[2] === undefined) value = 'true';
    else {
      // (git trims a value's white space outside its quotes: what is inside them is the name)
      let quoted = false, keep = 0;
      for (let i = 0; i < kv[2].length; i++) {
        const ch = kv[2][i];
        if (ch === '\\' && i + 1 < kv[2].length) { const n = kv[2][++i]; value += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'b' ? '\b' : n; keep = value.length; continue; }
        if (ch === '"') { quoted = !quoted; keep = value.length; continue; }
        if (!quoted && /\s/.test(ch) && (value === '' || keep === 0)) continue;
        value += ch;
        if (quoted || !/\s/.test(ch)) keep = value.length;
      }
      value = value.slice(0, keep);
    }
    out.push({ section, key: kv[1].toLowerCase(), value });
  }
  return out;
}
// gitLayout(): what git on your computer reads from this folder — the git folders (.git, or a gitdir in /workspace and
// its commondir), their config files (config.worktree too with extensions.worktreeConfig, and include.path /
// includeIf targets in /workspace: 3 levels, WATCH_MAX_INCLUDES in all), the hook folders git may use (every distinct
// core.hooksPath in /workspace, the last one first: which one git applies depends on includeIf conditions this does
// not evaluate; and .git/hooks), .husky, the core.fsmonitor programs in /workspace (every distinct value), and
// submodules (every git folder under a git folder's modules/, 8 levels deep — a submodule's name may hold / and
// spaces —: their config and hooks, listed last). truncated: something was left out, and why (WATCH_WHY codes, which
// the code container says in its own words): too many includes, values or submodules (many); a layout that could not
// be read whole (layout: a .git that is a link, a gitdir or commondir outside the folder, not a folder, or reached
// through a link on any part of its way, a modules/ that is a link, a hooksPath or fsmonitor reached through a link, a
// hook folder that is a link or holds one);
// a config git reads that is there but not a plain file this reads whole — a link, too large, or not in the plain
// grammar Accept edits reads (gitConfigStrict: no key on a header's line, no continued line, no comment after a value,
// at most WATCH_MAX_CONFIG_LINES lines) — what can be seen of it is still followed (config); an include that names a
// file outside the folder (include); a submodule this list cannot name (module). Then the page says not everything
// could be checked, and why (A.6): never a layout taken as harmless because part of it was not seen.
export const WATCH_WHY = Object.freeze(['many', 'layout', 'config', 'include', 'module', 'folders']);
const WATCH_MAX_CONFIG_LINES = 5000, WATCH_MODULE_DEPTH = 8;
// repositories nested in the folder: folders looked into, how deep, and the folders not entered (what dependency managers
// and builds fill; said in docs/security.md)
const WATCH_NESTED_DIRS = 3000, WATCH_NESTED_DEPTH = 8, WATCH_NESTED_SKIPPED_DIRS = 5000, WATCH_MAX_WORKTREES = 8;
const WATCH_NESTED_SKIP = new Set(['node_modules', '.venv', 'venv', 'vendor', 'target', '__pycache__', 'dist', 'build', '.next', '.cache', '.tox', '.gradle']);
// nestedScan(root, fresh) -> {found: [{kind: dir|file|link|other|bare, dir, rel}], cuts: [codes]}: the repositories inside the
// folder (a .git entry of a folder below the root, or a bare repository's shape), looked for breadth first — the folders
// near the top before any budget runs out —, at most WATCH_NESTED_DIRS folders, WATCH_NESTED_DEPTH deep. The folders
// dependency managers and builds fill (WATCH_NESTED_SKIP) are looked into on their own, 3 levels down (vendor/x/.git,
// node_modules/@scope/x/.git: below a folder that holds a package.json nothing more), at most WATCH_NESTED_SKIPPED_DIRS
// folders in all. Past a budget, many. The answer is kept NESTED_TTL_MS (a status or review refresh asks often); the
// lists a turn compares and a restore ask fresh
const NESTED_CACHE = new Map(), NESTED_TTL_MS = 5000;
function nestedScan(root, fresh = false) {
  const hit = NESTED_CACHE.get(root.abs);
  if (!fresh && hit && Date.now() - hit.at < NESTED_TTL_MS) return hit.res;
  const found = [], cuts = new Set();
  const read = (dir) => {
    try { return fs.readdirSync(path.join(root.abs, dir || '.'), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { cuts.add('module'); return null; }
  };
  const kindOf = (d) => (d.isSymbolicLink() ? 'link' : d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other');
  // one folder's entries: its .git, its bare shape; the folders below it (plain ones, then the skipped ones)
  const look = (dir, list, plain, skipped) => {
    // (as a disk that folds names opens them: head, Objects, Refs)
    const has = (n, dirOnly) => list.some((x) => fold(x.name) === n.toLowerCase() && (dirOnly ? x.isDirectory() : x.isFile()));
    if (dir && has('HEAD', false) && has('objects', true) && has('refs', true)) found.push({ kind: 'bare', dir, rel: dir });
    for (const d of list) {
      const rel = dir ? `${dir}/${d.name}` : d.name;
      if (fold(d.name) === '.git') { if (dir) found.push({ kind: kindOf(d), dir, rel }); continue; }
      if (!d.isDirectory()) continue;
      if (WATCH_NESTED_SKIP.has(d.name.toLowerCase())) { skipped.push(rel); continue; }
      if (!watchRel(rel)) { cuts.add('module'); continue; }
      plain.push(rel);
    }
  };
  const queue = [['', 0]], skipped = [];
  for (let i = 0, looked = 0; i < queue.length; i++) {
    if (++looked > WATCH_NESTED_DIRS) { cuts.add('folders'); break; }
    const [dir, depth] = queue[i];
    const list = read(dir);
    if (!list) continue;
    const plain = [];
    look(dir, list, plain, skipped);
    if (depth >= WATCH_NESTED_DEPTH) { if (plain.length) cuts.add('folders'); continue; }
    for (const rel of plain) queue.push([rel, depth + 1]);
  }
  const sq = skipped.map((rel) => [rel, 0]);
  for (let i = 0, looked = 0; i < sq.length; i++) {
    if (++looked > WATCH_NESTED_SKIPPED_DIRS) { cuts.add('folders'); break; }
    const [dir, level] = sq[i];
    const list = read(dir);
    if (!list) continue;
    const plain = [], more = [];
    look(dir, list, plain, more);
    // (the limit: folders below it are not looked at — said)
    if (level >= 3) { if (plain.length || more.length) cuts.add('folders'); continue; }
    for (const rel of [...plain, ...more]) sq.push([rel, level + 1]);
  }
  const res = { found, cuts: [...cuts] };
  if (NESTED_CACHE.size > 32) NESTED_CACHE.clear();
  NESTED_CACHE.set(root.abs, { at: Date.now(), res });
  return res;
}
function gitLayout(root = WS_ROOT, fresh = false) {
  const out = { gitdirs: [], configs: [], hookDirs: [], moduleConfigs: [], moduleHookDirs: [], moduleGitDirs: [], commondirs: [], nestedGit: [], remoteDirs: [],
    fsmonitor: [], truncated: false, why: [] };
  const cut = (why) => { out.truncated = true; if (!out.why.includes(why)) out.why.push(why); };
  // (there(rel): something is at that path, whatever is on the way — what a read that came back empty may have missed)
  const there = (rel) => { if (!watchRel(rel)) return false; try { fs.lstatSync(path.join(root.abs, rel)); return true; } catch { return false; } };
  // (linked(rel, last): a link on the way to rel — rel itself too with last — that git would follow and this list never does)
  const linked = (rel, last = true) => {
    const segs = rel.split('/');
    let p = root.abs;
    for (let i = 0; i < segs.length - (last ? 0 : 1); i++) {
      p = path.join(p, segs[i]);
      try { if (fs.lstatSync(p).isSymbolicLink()) return true; } catch { return false; }
    }
    return false;
  };
  // a git folder a .git file or a commondir names: in the folder, a real folder all the way — else null
  const gitdirOf = (value, base) => {
    if (dotsViaLink(value, base, root)) cut('layout');   // (lnk/../gd: git opens another folder than the one on paper)
    const g = gitPathRel(value, base, root);
    if (!g || linked(g)) return null;
    try { return fs.lstatSync(path.join(root.abs, g)).isDirectory() ? g : null; } catch { return null; }
  };
  // a .git file's folder, as git reads it: what follows "gitdir: " to the line's end, a space at either end of it part of
  // the name (a trailing one is then said: the layout is not what it looks like) — null when it is not in the folder
  const gitdirFileOf = (rel) => {
    const m = (readSmall(rel, 4096, root) || '').match(/^gitdir:[ \t]?([^\r\n]+)/m);
    if (!m) return null;
    if (m[1] !== m[1].trim()) cut('layout');
    return gitdirOf(m[1], path.dirname(rel) === '.' ? '.' : path.dirname(rel));
  };
  const top = watchPath('.git', false, root);
  let st = null;
  try { st = top && fs.lstatSync(top); } catch { st = null; }
  if (st && st.isDirectory()) out.gitdirs.push('.git');
  else if (st && st.isFile()) {
    const g = gitdirFileOf('.git');
    if (g) out.gitdirs.push(g); else cut('layout');
  } else if (st) cut('layout');
  for (const g of [...out.gitdirs]) {
    const common = readSmall(`${g}/commondir`, 4096, root);
    if (common === null) { if (there(`${g}/commondir`)) cut('layout'); continue; }
    const c = gitdirOf(common.split('\n')[0].replace(/\s+$/, ''), g);
    if (!c) cut('layout');
    else if (!out.gitdirs.includes(c)) out.gitdirs.push(c);
  }
  // the configs git reads for this worktree: the common one (or the gitdir's), then config.worktree; includes inline
  const seen = new Set();
  let includes = 0, worktreeConfig = false;
  const hooksPaths = [], fsmonitors = [], mainWorktrees = [];   // every distinct value, in the order read
  const note = (list, v) => { if (!list.includes(v)) list.push(v); };
  // a submodule's or a nested repository's own: its git folder (gd) -> {worktree, hooksPaths, fsmonitors, worktreeConfig}
  const mods = new Map(), rootWts = [];
  const walk = (rel, depth, main, gd = null) => {
    // (each reader — the main config, each submodule's or nested repository's — reads a file for itself: its values are
    // resolved against its own work tree)
    const key = `${gd ?? ''}\0${rel}`;
    if (seen.has(key)) return;
    seen.add(key);
    const into = main ? out.configs : out.moduleConfigs;
    if (!into.includes(rel)) into.push(rel);
    const text = readSmall(rel, WATCH_MAX_FILE, root);
    // (nothing read: a file not there yet that git may read once it is made — or one only through a link, dangling or not:
    // what is made behind it is never seen here)
    if (text === null) { if (there(rel) || linked(rel, false)) cut('config'); return; }
    const mod = main ? null : mods.get(gd);
    // (read as Accept edits reads a config, whole or not at all: one it cannot is said — and what git's own reading
    // finds in it is still followed)
    let lines = text.split('\n').length > WATCH_MAX_CONFIG_LINES ? null : gitConfigStrict(text);
    if (lines === null) { cut('config'); lines = gitConfigLines(text); } else lines = lines.map((l) => ({ ...l, value: l.value ?? 'true' }));
    for (const { section, key, value } of lines) {
      if (main && section === 'core' && key === 'hookspath' && value.trim() !== '') note(hooksPaths, value);
      if (main && section === 'core' && key === 'fsmonitor' && !isFlag(value)) note(fsmonitors, value);
      if (main && section === 'core' && key === 'worktree' && value.trim() !== '') note(mainWorktrees, value);
      if (main && section === 'extensions' && key === 'worktreeconfig') worktreeConfig = /^(true|yes|on|1)$/i.test(value);
      if (mod && section === 'core') {
        if (key === 'worktree') mod.worktree = value;
        else if (key === 'hookspath' && value.trim() !== '') note(mod.hooksPaths, value);
        else if (key === 'fsmonitor' && !isFlag(value)) note(mod.fsmonitors, value);
      }
      if (mod && section === 'extensions' && key === 'worktreeconfig') mod.worktreeConfig = /^(true|yes|on|1)$/i.test(value);
      if ((section === 'include' || section === 'includeif') && key === 'path') {
        const f = gitPathRel(value, path.dirname(rel), root);
        if (!f) { if (value.trim() !== '') cut('include'); continue; }
        if (dotsViaLink(value, path.dirname(rel), root)) cut('include');   // (lnk/../x: git opens another file than this reads)
        if (seen.has(`${gd ?? ''}\0${f}`)) continue;
        if (depth >= 3 || includes >= WATCH_MAX_INCLUDES) { cut('many'); continue; }
        includes++;
        walk(f, depth + 1, main, gd);
      }
    }
  };
  const own = out.gitdirs[0], common = out.gitdirs[out.gitdirs.length - 1];
  if (common) walk(`${common}/config`, 0, true);
  if (own && own !== common) walk(`${own}/config`, 0, true);   // (git reads only the common one; a stray one here still counts)
  if (own && worktreeConfig) walk(`${own}/config.worktree`, 0, true);
  // git applies the last value whose include applies: all of them are watched (the last read first), up to the cap
  if (hooksPaths.length > WATCH_MAX_GIT_VALUES || fsmonitors.length > WATCH_MAX_GIT_VALUES) cut('many');
  for (const v of hooksPaths.slice(-WATCH_MAX_GIT_VALUES).reverse()) {
    const d = gitPathRel(v, '.', root);
    if (d && (linked(d, false) || dotsViaLink(v, '.', root))) cut('layout');   // (a folder on its way that is a link: what git reads there is not seen)
    if (d && !out.hookDirs.includes(d)) out.hookDirs.push(d);   // (outside the root: not this folder's)
  }
  if (common && !out.hookDirs.includes(`${common}/hooks`)) out.hookDirs.push(`${common}/hooks`);   // (with no hooksPath, or a later config dropping it)
  out.hookDirs.push('.husky');
  for (const v of fsmonitors.slice(-WATCH_MAX_GIT_VALUES).reverse()) {
    const f = gitPathRel(v, '.', root);
    if (f && (linked(f, false) || dotsViaLink(v, '.', root))) cut('layout');
    if (f && !out.fsmonitor.includes(f)) out.fsmonitor.push(f);
  }
  // submodules: every git folder (a HEAD or a config in it) under a git folder's modules/ — a name with / is folders
  // on the way, one with spaces is named as it is —, and under each its own modules/; WATCH_MAX_MODULES in all,
  // WATCH_MODULE_DEPTH folders deep. A modules/ that is a link, a link among them, a name this list cannot name: said
  let found = 0, looked = 0;
  const addModule = (gd, wt) => {
    if (mods.has(gd)) return;
    mods.set(gd, { worktree: null, hooksPaths: [], fsmonitors: [], worktreeConfig: false, wts: [wt] });
    out.moduleGitDirs.push(gd);
    walk(`${gd}/config`, 0, false, gd);
    // its commondir (a linked worktree's): the folder whose config, hooks and remotes apply — the same rules as the root's;
    // with extensions.worktreeConfig in that common config, this folder's config.worktree counts too
    let shared = false;
    const cd = readSmall(`${gd}/commondir`, 4096, root);
    if (cd === null) { if (there(`${gd}/commondir`)) cut('layout'); }
    else {
      out.commondirs.push(`${gd}/commondir`);
      const c = gitdirOf(cd.split('\n')[0].replace(/\s+$/, ''), gd);
      if (!c) cut('layout');
      else {
        // (the common folder keeps every work tree that shares it)
        const tree = (list) => { if (!list.includes(wt)) { if (list.length >= WATCH_MAX_WORKTREES) cut('many'); else list.push(wt); } };
        if (out.gitdirs.includes(c)) tree(rootWts);
        else if (mods.has(c)) tree(mods.get(c).wts);
        else if (++found > WATCH_MAX_MODULES) cut('many');
        else addModule(c, wt);
        shared = mods.get(c)?.worktreeConfig === true || (out.gitdirs.includes(c) && worktreeConfig);
      }
    }
    if (mods.get(gd).worktreeConfig || shared) walk(`${gd}/config.worktree`, 0, false, gd);
    out.moduleHookDirs.push(`${gd}/hooks`);
  };
  // (a HEAD or a config file, by a name as a disk that folds names opens it)
  const isGitDir = (rel) => {
    let names;
    try { names = fs.readdirSync(path.join(root.abs, rel)); } catch { return false; }
    return names.some((x) => ['head', 'config'].includes(fold(x)) && (() => { try { return fs.lstatSync(path.join(root.abs, rel, x)).isFile(); } catch { return false; } })());
  };
  const modules = (dir, depth) => {
    let lst;
    try { lst = fs.lstatSync(path.join(root.abs, dir)); } catch { return; }
    if (lst.isSymbolicLink() || linked(dir)) { cut('layout'); return; }
    if (!lst.isDirectory()) return;
    // (folders looked into, in all: a tree of folders that hold no submodule is bounded too)
    if (++looked > WATCH_MAX_MODULES * 16) { cut('many'); return; }
    let list;
    try { list = fs.readdirSync(path.join(root.abs, dir), { withFileTypes: true }); } catch { cut('module'); return; }
    for (const d of list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (found > WATCH_MAX_MODULES) return;
      const rel = `${dir}/${d.name}`;
      if (d.isSymbolicLink()) { cut('layout'); continue; }
      if (!d.isDirectory()) continue;
      if (!watchRel(rel)) { cut('module'); continue; }
      if (isGitDir(rel)) {
        if (++found > WATCH_MAX_MODULES) { cut('many'); return; }
        addModule(rel, null);
        if (depth < WATCH_MODULE_DEPTH) modules(`${rel}/modules`, depth + 1); else if (there(`${rel}/modules`)) cut('many');
      } else if (depth < WATCH_MODULE_DEPTH) modules(rel, depth + 1);
      else cut('many');
    }
  };
  for (const g of out.gitdirs) modules(`${g}/modules`, 1);
  // repositories inside the folder (not the root's own, not a submodule): a .git folder, or a .git file naming its git
  // folder (--separate-git-dir), or a bare repository's shape (HEAD, objects/, refs/) — each its config, hooks,
  // attributes, remotes/ and branches/ like a submodule's. Looked for in at most WATCH_NESTED_DIRS folders,
  // WATCH_NESTED_DEPTH deep; the folders dependency managers and builds fill (WATCH_NESTED_SKIP) are not entered —
  // beyond the rest, said (many)
  const nestedGitAt = (dir, rel, kind) => {
    if (kind === 'link') { cut('layout'); return; }
    let gd = null;
    if (kind === 'dir') {
      if (!isGitDir(rel)) return;   // (an empty .git folder: no repository)
      gd = rel;
    } else if (kind === 'file') {
      gd = gitdirFileOf(rel);
      out.nestedGit.push(rel);
      if (!gd) { cut('layout'); return; }
    } else return;
    if (mods.has(gd)) return;
    if (++found > WATCH_MAX_MODULES) { cut('many'); return; }
    if (kind === 'dir') out.nestedGit.push(rel);
    addModule(gd, dir || null);
    modules(`${gd}/modules`, 1);
  };
  // (not the Workspace itself: the projects in it are each their own root, with their own list)
  if (root.abs !== WORKSPACE) {
    const scan = nestedScan(root, fresh);
    for (const c of scan.cuts) cut(c);
    for (const f of scan.found) {
      if (found > WATCH_MAX_MODULES) { cut('many'); break; }
      if (f.kind === 'bare') {
        if (mods.has(f.dir) || out.gitdirs.includes(f.dir)) continue;
        if (++found > WATCH_MAX_MODULES) { cut('many'); break; }
        addModule(f.dir, null);
      } else nestedGitAt(f.dir, f.rel, f.kind);
    }
  }
  // each module's own core.hooksPath and core.fsmonitor: relative to its work tree (core.worktree, which is relative to its
  // git folder; a nested repository's own folder when it names none) — when that is not known, said; an absolute one in
  // the folder needs none
  // (values read from a git folder shared by several work trees — a common folder of linked worktrees —: each relative value
  // is resolved against every one of them, as git does in each; at most WATCH_MAX_WORKTREES, past it many)
  const resolveFor = (hooksPaths, fsmonitors, wts) => {
    if (hooksPaths.length > WATCH_MAX_GIT_VALUES || fsmonitors.length > WATCH_MAX_GIT_VALUES) cut('many');
    const place = (v, wt) => {
      if (v.startsWith('/')) return { f: gitPathRel(v, '.', root), via: dotsViaLink(v, '.', root) };
      if (!wt) { cut('layout'); return { f: null, via: false }; }
      return { f: gitPathRel(v, wt, root), via: dotsViaLink(v, wt, root) };
    };
    for (const wt of wts) {
      for (const v of hooksPaths.slice(-WATCH_MAX_GIT_VALUES).reverse()) {
        const { f, via } = place(v, wt);
        if (f && (via || linked(f, false))) cut('layout');
        if (f && !out.moduleHookDirs.includes(f)) out.moduleHookDirs.push(f);
      }
      for (const v of fsmonitors.slice(-WATCH_MAX_GIT_VALUES).reverse()) {
        const { f, via } = place(v, wt);
        if (f && (via || linked(f, false))) cut('layout');
        if (f && !out.fsmonitor.includes(f)) out.fsmonitor.push(f);
      }
    }
  };
  for (const [gd, m] of mods) {
    if (m.worktree !== null && dotsViaLink(m.worktree, gd, root)) cut('layout');
    resolveFor(m.hooksPaths, m.fsmonitors, m.worktree !== null ? [gitPathRel(m.worktree, gd, root), ...m.wts.filter((w) => w !== null)] : m.wts);   // (core.worktree names one work tree: the linked ones that share the folder count too)
  }
  // the root's own config, read by the work trees of nested linked worktrees too: its relative values against each (its
  // own, the root, was done above)
  // (core.worktree of the root's own config, or of what it includes: git runs the hooks from that work tree — the folder
  // itself is watched too; one outside the folder, not there, or reached through a link is not seen: said)
  if (hooksPaths.some((v) => !v.startsWith('/')) || fsmonitors.some((v) => !v.startsWith('/'))) {
    for (const v of mainWorktrees) {
      for (const base of [...new Set([own, common].filter(Boolean))]) {
        if (dotsViaLink(v, base, root)) cut('layout');
        const abs = path.resolve(path.join(root.abs, base), v);
        if (abs === root.abs) continue;
        const w = gitPathRel(v, base, root);
        let real = false;
        try { real = !!w && !linked(w) && fs.lstatSync(path.join(root.abs, w)).isDirectory(); } catch { real = false; }
        if (!real) { cut('layout'); continue; }
        if (!rootWts.includes(w)) { if (rootWts.length >= WATCH_MAX_WORKTREES) cut('many'); else rootWts.push(w); }
      }
    }
  }
  resolveFor(hooksPaths.filter((v) => !v.startsWith('/')), fsmonitors.filter((v) => !v.startsWith('/')), rootWts);
  // git's legacy remote definitions (a URL, or a program in one): remotes/ and branches/ of every git folder
  for (const g of [...out.gitdirs, ...out.moduleGitDirs]) out.remoteDirs.push(`${g}/remotes`, `${g}/branches`);
  // a hook folder (or a remotes/ or branches/) that is a link, or with a link anywhere in it — folders of it too, up to
  // HOOK_DEPTH_MAX deep, HOOK_ENTRIES_MAX entries in all —: what it points to runs at a commit, and is not this list's to
  // follow — said (layout), whatever of it is watched
  let hookEntries = 0;
  const linkIn = (rel, depth) => {
    let st;
    try { st = fs.lstatSync(path.join(root.abs, rel)); } catch { return; }
    if (st.isSymbolicLink()) { cut('layout'); return; }
    if (!st.isDirectory()) return;
    if (depth > HOOK_DEPTH_MAX) { cut('layout'); return; }
    let list;
    try { list = fs.readdirSync(path.join(root.abs, rel), { withFileTypes: true }); } catch { cut('layout'); return; }
    for (const e of list) {
      if (++hookEntries > HOOK_ENTRIES_MAX) { cut('layout'); return; }
      if (e.isSymbolicLink()) { cut('layout'); return; }
      if (e.isDirectory()) linkIn(`${rel}/${e.name}`, depth + 1);
    }
  };
  for (const d of [...out.hookDirs, ...out.moduleHookDirs, ...out.remoteDirs]) if (watchRel(d)) linkIn(d, 0);
  return out;
}
// what is watched at this moment: the hook folders (git's own first), single files (git's configs and fsmonitor
// program, then the fixed list and the patterns), the submodules' configs and hook folders last
// (fresh: the nested repositories are looked for again — what decides (the lists a turn compares, a restore) always; the
// status and review refreshes use the scan of the last few seconds)
export function watchTargets(root = WS_ROOT, fresh = false) {
  const g = gitLayout(root, fresh);
  let truncated = g.truncated;
  const why = [...g.why];
  const many = () => { truncated = true; if (!why.includes('many')) why.push('many'); };
  const files = [...g.configs, ...g.fsmonitor, ...WATCH_FILES];
  let subs = [];
  try { subs = fs.readdirSync(path.join(root.abs, '.devcontainer'), { withFileTypes: true }).filter((d) => d.isDirectory() && WATCH_NAME.test(d.name) && d.name !== '.' && d.name !== '..').map((d) => d.name).sort(); } catch { /* none */ }
  if (subs.length > 16) { many(); subs = subs.slice(0, 16); }
  for (const n of subs) files.push(`.devcontainer/${n}/devcontainer.json`);
  let ws = [];
  try { ws = fs.readdirSync(root.abs).filter((n) => /^[A-Za-z0-9._-]{1,100}\.code-workspace$/.test(n)).sort(); } catch { /* none */ }
  if (ws.length > 16) { many(); ws = ws.slice(0, 16); }
  // (and of each git folder, the files beside its config that change what git does there: the attributes that pick a
  // filter, diff or merge driver, the commondir that names the folder whose config and hooks apply, a rebase's to-do
  // list — its exec lines run at `git rebase --continue`. The rest of it — objects, refs, the index, logs — changes
  // with every git command and runs nothing)
  for (const d of g.gitdirs) files.push(`${d}/info/attributes`, `${d}/commondir`, `${d}/rebase-merge/git-rebase-todo`);
  files.push(...ws, ...g.moduleConfigs);
  // (a nested repository's .git file or folder, and the attributes of every submodule's and nested repository's git folder)
  files.push(...g.nestedGit, ...g.commondirs, ...g.moduleGitDirs.map((d) => `${d}/info/attributes`));
  return { files: [...new Set(files)], hookDirs: [...new Set(g.hookDirs)], moduleHookDirs: [...new Set(g.moduleHookDirs)], gitdirs: g.gitdirs,
    remoteDirs: g.remoteDirs, nestedGit: g.nestedGit, configs: [...g.configs, ...g.moduleConfigs], fsmonitor: g.fsmonitor, truncated, why, root };
}
export function isWatched(rel, t = watchTargets()) {
  if (!watchRel(rel)) return false;
  const dirs = [...t.hookDirs, ...t.moduleHookDirs, ...t.remoteDirs];
  if (rel === '.git' || t.files.includes(rel) || dirs.includes(rel)) return true;
  // (a file in a folder of remotes/ or branches/, a remote named a/b: up to HOOK_DEPTH_MAX folders down, each by a plain name)
  for (const d of t.remoteDirs) {
    if (!rel.startsWith(`${d}/`)) continue;
    const parts = rel.slice(d.length + 1).split('/');
    if (parts.length <= HOOK_DEPTH_MAX + 1 && parts.every((x) => WATCH_NAME.test(x))) return true;
  }
  const i = rel.lastIndexOf('/');
  return i > 0 && dirs.includes(rel.slice(0, i)) && WATCH_NAME.test(rel.slice(i + 1)) && !rel.endsWith('.sample');
}
// watchEntry(rel, budget, kind, root) -> {path, kind?, type: file|symlink|dir, size, mode, sha256, data?, target?} or null
function watchEntry(rel, budget, kind, root = WS_ROOT) {
  const abs = watchPath(rel, false, root);
  if (!abs) return null;
  let st;
  try { st = fs.lstatSync(abs); } catch { return null; }
  const e = (x) => (kind ? { ...x, kind } : x);
  if (st.isSymbolicLink()) {
    let target = '', inner = '';
    try { target = fs.readlinkSync(abs); } catch { /* gone */ }
    // a link to a file in /workspace: what it points to counts too (its content's hash; read as readRegular reads)
    try {
      const real = fs.realpathSync(abs);
      const b = inWorkspace(real) ? readRegular(real, WATCH_MAX_HASH) : null;
      if (b) inner = sha256(b);
    } catch { /* dangling */ }
    return e({ path: rel, type: 'symlink', size: 0, mode: 0, sha256: sha256(`link:${target}:${inner}`), target: target.slice(0, 4096) });
  }
  if (st.isDirectory()) return e({ path: rel, type: 'dir', size: 0, mode: st.mode & 0o7777, sha256: sha256('dir') });
  if (!st.isFile()) return e({ path: rel, type: 'file', size: 0, mode: st.mode & 0o7777, sha256: sha256(`other:${st.mode}`) });
  let fd;
  try { fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const f = fs.fstatSync(fd);
    if (!f.isFile()) return e({ path: rel, type: 'file', size: 0, mode: f.mode & 0o7777, sha256: sha256(`other:${f.mode}`) });
    const h = crypto.createHash('sha256');
    const keep = f.size <= WATCH_MAX_FILE && f.size <= budget.left ? [] : null;
    let pos = 0;
    if (f.size > WATCH_MAX_HASH) h.update(`large:${f.size}:${f.mtimeMs}`);
    else {
      while (pos < f.size) {
        const b = readSlice(fd, pos, Math.min(1 << 20, f.size - pos));
        if (!b.length) break;
        h.update(b); keep?.push(b); pos += b.length;
      }
    }
    const out = e({ path: rel, type: 'file', size: f.size, mode: f.mode & 0o7777, sha256: h.digest('hex') });
    if (keep) { const data = Buffer.concat(keep); out.data = data.toString('base64'); budget.left -= data.length; }
    return out;
  } finally { fs.closeSync(fd); }
}
// ws.sensitive -> {files, truncated?, why?}: the hook folders and their files first (what runs at every commit), then
// the single files, the submodules last; at most WATCH_MAX_ENTRIES entries — truncated: true when anything was left
// out, why: which of WATCH_WHY (gitLayout)
export function wsSensitive(root = WS_ROOT) {
  const t = watchTargets(root, true);
  const files = [], budget = { left: WATCH_MAX_DATA }, seen = new Set();
  let truncated = t.truncated;
  const why = [...t.why];
  const say = (w) => { truncated = true; if (!why.includes(w)) why.push(w); };
  const many = () => say('many');
  const room = () => (files.length < WATCH_MAX_ENTRIES ? true : (many(), false));
  const add = (rel, kind) => { if (seen.has(rel) || !room()) return; seen.add(rel); const e = watchEntry(rel, budget, kind, root); if (e) files.push(e); };
  // (hooks: a hook folder, its entries hooks — husky's, its own kind; else git's remotes/ and branches/, configuration, whose
  // entries by a name this list cannot say are said, not left out)
  const addDir = (dir, hooks = true) => {
    if (seen.has(dir) || !room()) return;
    const d = watchEntry(dir, budget, hooks ? 'git-hooks' : 'git-config', root);
    seen.add(dir);
    if (!d) return;
    files.push(d);
    if (d.type !== 'dir') return;
    let names = [];
    try {
      const all = fs.readdirSync(path.join(root.abs, dir));
      names = all.filter((n) => WATCH_NAME.test(n) && n !== '.' && n !== '..' && !n.endsWith('.sample')).sort();
      if (!hooks && names.length < all.length) say('layout');
    } catch { /* gone */ }
    if (names.length > WATCH_MAX_DIR) { many(); names = names.slice(0, WATCH_MAX_DIR); }
    for (const n of names) {
      const rel = `${dir}/${n}`;
      if (seen.has(rel) || !room()) continue;
      const e = watchEntry(rel, budget, !hooks ? 'git-config' : dir === '.husky' ? 'husky' : 'git-hook', root);
      if (e && e.type !== 'dir') { seen.add(rel); files.push(e); }   // (a folder in it may be a hook folder of its own)
    }
  };
  add('.git', 'git-dir');
  for (const dir of t.hookDirs) addDir(dir);
  // (the kinds the code container cannot tell from the path: where git's own files are this time)
  for (const rel of t.files) add(rel, t.fsmonitor.includes(rel) ? 'fsmonitor' : t.configs.includes(rel) ? 'git-config' : t.nestedGit.includes(rel) ? 'git-dir' : undefined);
  // (remotes/ and branches/: a remote named a/b is the file remotes/a/b — folders of them too, 4 deep, 512 entries)
  let remoteEntries = 0;
  const addRemote = (dir, depth) => {
    if (seen.has(dir) || !room()) return;
    const d = watchEntry(dir, budget, 'git-config', root);
    seen.add(dir);
    if (!d) return;
    files.push(d);
    if (d.type !== 'dir') return;
    let all = [];
    try { all = fs.readdirSync(path.join(root.abs, dir)).sort(); } catch { say('layout'); return; }
    for (const n of all) {
      if (++remoteEntries > HOOK_ENTRIES_MAX || !room()) { say('layout'); return; }
      const rel = `${dir}/${n}`;
      if (!WATCH_NAME.test(n) || n === '.' || n === '..') { say('layout'); continue; }
      const e = watchEntry(rel, budget, 'git-config', root);
      if (!e) continue;
      if (e.type === 'dir') { if (depth >= HOOK_DEPTH_MAX) say('layout'); else addRemote(rel, depth + 1); } else { seen.add(rel); files.push(e); }
    }
  };
  for (const dir of t.remoteDirs) addRemote(dir, 0);
  for (const dir of t.moduleHookDirs) addDir(dir);
  return truncated ? { files, truncated: true, why: why.length ? why : ['many'] } : { files };
}
// ws.restore {path, ifSha256, data: base64 | null, mode}: a watched file put back — data null: it was not there, so it
// goes to the workspace trash — only while its SHA-256 is still ifSha256 (null: still not there)
export function wsRestore(req, root = WS_ROOT) {
  const rel = req?.path;
  const t = watchTargets(root, true);
  if (!isWatched(rel, t) || t.hookDirs.includes(rel) || t.moduleHookDirs.includes(rel) || t.remoteDirs.includes(rel) || rel === '.git') throw new Error('not a watched file');
  const cur = watchEntry(rel, { left: 0 }, undefined, root);
  if (cur?.type === 'dir') throw new Error('a folder is there now');
  if ((req.ifSha256 ?? null) !== (cur ? cur.sha256 : null)) throw new Error('it changed again since: not put back');
  if (req.data === null || req.data === undefined) {
    if (!cur) return { path: rel, action: 'none' };
    // (into the root's trash: the entry itself — a link stays a link —, never what it points to)
    const dest = path.join(newTrashDir(path.join(root.abs, TRASH)), path.basename(rel));
    fs.renameSync(watchPath(rel, false, root), dest);
    return { path: rel, action: 'trashed', trash: path.relative(root.abs, dest) };
  }
  if (typeof req.data !== 'string' || req.data.length > Math.ceil(WATCH_MAX_FILE / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(req.data)) throw new Error('bad data');
  const mode = Number.isInteger(req.mode) && req.mode >= 0 && req.mode <= 0o777 ? req.mode : 0o644;
  const abs = watchPath(rel, true, root);
  if (!abs) throw new Error('a folder on its way is a link');
  const tmp = path.join(path.dirname(abs), `.bn-upload-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const buf = Buffer.from(req.data, 'base64');
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off);
    fs.fchmodSync(fd, mode);
  } finally { fs.closeSync(fd); }
  try { fs.renameSync(tmp, abs); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
  return { path: rel, action: 'restored' };
}

function fsWriteAbort(w) {
  if (!w) return;
  try { if (w.fd !== null) fs.closeSync(w.fd); } catch { /* closed */ }
  try { fs.unlinkSync(w.tmp); } catch { /* gone or renamed */ }
}

// --- orphans: a killed bn-coded leaves its claude children (and subscription agents) running (reparented to tini). They finish what was
// --- already approved, but no new tool call can be approved without the code container; a resume meanwhile would
// --- have two processes appending to one transcript. So each child is recorded with its start time, and a new
// --- bn-coded ends the recorded ones that are still `claude … stream-json`.
const procStart = (pid) => {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[19] || ''; } catch { return ''; }
};
function recordChild(pid) {
  try { fs.mkdirSync(CHILDREN, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(CHILDREN, String(pid)), procStart(pid)); } catch { /* best effort */ }
}
function forgetChild(pid) { try { fs.unlinkSync(path.join(CHILDREN, String(pid))); } catch { /* gone */ } }
export function sweepOrphans({ kill = process.kill } = {}) {
  const ended = [];
  let names = [];
  try { names = fs.readdirSync(CHILDREN); } catch { return ended; }
  for (const n of names) {
    const file = path.join(CHILDREN, n);
    const pid = /^[1-9][0-9]{0,9}$/.test(n) ? Number(n) : 0;
    let want = '';
    try { want = fs.readFileSync(file, 'utf8').trim(); } catch { /* gone */ }
    try { fs.unlinkSync(file); } catch { /* gone */ }
    if (!pid || !want || procStart(pid) !== want) continue;   // gone, or the PID now belongs to something else
    let cmd = '';
    try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
    // (a Claude Code session's, or a subscription agent's: its interface for other apps — AGENTS' argument lists)
    if (!cmd.includes('stream-json') && !/(^|\0)(app-server|--acp|acp|stdio)(\0|$)/.test(cmd)) continue;
    try { kill(pid, 'SIGTERM'); ended.push(pid); } catch { /* gone */ }
  }
  return ended;
}

// --- Chat's sandbox: nothing an agent started outlives it. A subscription's agent runs in a session of its own (spawn's
// --- detached: setsid — its session id is its pid); what it starts with setsid, forkpty or setpgid leaves its process
// --- group, and the group kill misses it. In Chat's role (no tool ever runs there), whatever is in no session of
// --- bn-coded's own or of an agent running now is killed: at an agent's end, at each kill, and every few seconds —
// --- each by its exact pid, its start time read again just before (never a pid that now names another process); a
// --- process docker exec put in (its parent 0 here: a health check) is not one of them.
const liveAgents = new Set();
// statOf(pid) -> {state, ppid, pgrp, sid, start} of /proc/PID/stat, or null
export const statOf = (pid, procDir = '/proc') => {
  try {
    const f = fs.readFileSync(`${procDir}/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
    return { state: f[0] || '', ppid: Number(f[1]), pgrp: Number(f[2]), sid: Number(f[3]), start: f[19] || '' };
  } catch { return null; }
};
// sweepChat({procDir, self, agents, helpers, ending, kill}) -> the pids killed: every process of the sandbox but its init
// (pid 1), bn-coded and what docker exec put in, whose session is not spared — bn-coded's, one of its helpers'
// (runCapped: the status check), a live agent's, or that of a process docker exec put in (a parent 0 here but pid 1:
// ./stack subscriptions login --chat, a health check — and what they start) — never the session of an agent being
// ended (ending). Fork-first lineage: everything is stopped at once first (kill(-1, SIGSTOP): every process bn-coded
// may signal but itself and the init — nothing can start another meanwhile, so none slips past), stopped again while
// one that was being made as the signal went round still runs (at most CHAT_SWEEP_ROUNDS), sorted on that still
// /proc, each one not spared killed by its exact pid (its start time read again just before), and then every other one
// let go on (SIGCONT) — bn-coded's own children and live agents only paused for that moment.
export const CHAT_SWEEP_ROUNDS = 5;
const STOPPED = new Set(['T', 't', 'Z', 'X', 'x']);
export function sweepChat({ procDir = '/proc', self = process.pid, agents = liveAgents, helpers = helperSessions, ending = [], kill = process.kill } = {}) {
  const own = statOf(self, procDir);
  if (!own) return [];
  const scan = () => {
    let names = [];
    try { names = fs.readdirSync(procDir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!/^[1-9][0-9]{0,9}$/.test(n)) continue;
      const pid = Number(n);
      if (pid === 1 || pid === self) continue;
      const st = statOf(pid, procDir);
      if (st) out.push({ pid, st });
    }
    return out;
  };
  const killed = [];
  try {
    // (inside: whatever the first stop did — some stopped as it failed —, finally lets everything go on)
    try { kill(-1, 'SIGSTOP'); } catch { return killed; }
    let procs = scan();
    for (let round = 1; round < CHAT_SWEEP_ROUNDS && procs.some(({ st }) => !STOPPED.has(st.state)); round++) {
      try { kill(-1, 'SIGSTOP'); } catch { /* none left to stop */ }
      procs = scan();
    }
    const ok = new Set([own.sid, ...helpers, ...agents]);
    for (const { st } of procs) if (st.ppid === 0) ok.add(st.sid);
    for (const e of ending) ok.delete(e);
    for (const { pid, st } of procs) {
      if (st.ppid === 0 || ok.has(st.sid)) continue;
      // (its start time again, just before: the same process, never one that took its pid since)
      if (statOf(pid, procDir)?.start !== st.start) continue;
      try { kill(pid, 'SIGKILL'); killed.push(pid); } catch { /* gone */ }
    }
  } finally {
    // (what is spared goes on: everything bn-coded stopped, the killed gone)
    try { kill(-1, 'SIGCONT'); } catch { /* none left */ }
  }
  return killed;
}
// killGroup(pid, start, sig) — an agent's whole process group, unless its pid names another process now (its leader
// gone and the pid taken: then that one's group, never ours); a leader gone with no process taking its pid: its
// group's members are still ours (Linux gives no process a pid its group still uses)
export function killGroup(pid, start, sig = 'SIGKILL', { procDir = '/proc', kill = process.kill } = {}) {
  const now = statOf(pid, procDir);
  if (now && now.start !== start) return false;
  try { kill(-pid, sig); return true; } catch { return false; }
}
// how long an agent's output may stay open after it exited (what it started holding it): then its EXIT all the same
export const EXIT_GRACE_MS = 2000;
export const CHAT_SWEEP_MS = 5000;

// --- one connection, one op ---
const running = { claude: 0, cli: 0, agent: 0 };
const helpers = { zip: 0, git: 0, grep: 0, gitRead: 0, gitWrite: 0, gitNet: 0, projectNew: 0, capture: 0, subs: 0 };
let brokerSock = null;
let linkSock = null;
export function serve(sock) {
  const parser = new FrameParser();
  let child = null, opened = false, writer = null, done = false, tunnel = null;
  // (a subscription's agent runs in a process group of its own: a signal reaches whatever it started too — Chat kills
  // one at the first sign of a tool, and a shell it started dies with it)
  let group = false, groupStart = '';
  const signalChild = (c, sig) => {
    if (group && c.pid && killGroup(c.pid, groupStart, sig)) return;   // (gone, or no group: the process itself)
    try { c.kill(sig); } catch { /* gone */ }
  };
  const send = (t, p) => (sock.destroyed ? false : sock.write(frame(t, p)));
  const finish = (t, p) => { if (done) return; done = true; send(t, p); sock.end(); };
  const fail = (msg) => finish(T.ERROR, { error: printable(msg, 300) });
  // ask(q) -> the code container's ANSWER to an ASK (a remote git operation's credential question), or a rejection
  // when none comes in 60 s or the connection ends
  const asks = new Map();
  let askId = 0;
  const ask = (q) => new Promise((resolve, reject) => {
    if (done || sock.destroyed) { reject(new Error('the connection ended')); return; }
    const id = ++askId;
    const t = setTimeout(() => { asks.delete(id); reject(new Error('no answer')); }, 60000);
    t.unref?.();
    asks.set(id, { resolve, reject, t });
    send(T.ASK, { ...q, id });
  });

  function startProcess(args, cwd, env, { noStdin = false, kind = 'claude', bin = CLAUDE } = {}) {
    if (running[kind] >= MAX_PROCS[kind]) {
      return fail(kind === 'cli' ? 'too many plugin or MCP commands at once' : kind === 'agent' ? 'too many subscription agents at once' : 'too many Claude Code processes');
    }
    running[kind]++;
    let counted = true;
    const uncount = () => { if (counted) { counted = false; running[kind]--; } };
    try {
      group = kind === 'agent';
      child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: group });
    } catch (e) { uncount(); return fail(`spawn failed: ${e.code || e.message}`); }
    const c = child;
    if (c.pid) recordChild(c.pid);
    if (group && c.pid) { groupStart = procStart(c.pid); liveAgents.add(c.pid); }
    const pipe = (stream, type) => stream.on('data', (d) => { if (!send(type, d)) { stream.pause(); sock.once('drain', () => stream.resume()); } });
    pipe(c.stdout, T.STDOUT); pipe(c.stderr, T.STDERR);
    c.stdin.on('error', () => {});
    if (noStdin) c.stdin.end();   // a `cli` op reads nothing: no TTY, no stdin (the CLI's non-interactive paths)
    c.on('error', (e) => { uncount(); fail(`spawn failed: ${e.code || e.message}`); });
    const ended = (code, signal) => {
      uncount(); if (c.pid) forgetChild(c.pid);
      if (child === c) child = null;
      finish(T.EXIT, { code, signal });
    };
    c.on('close', ended);
    // an agent: its exit is the end, whatever it started — the rest of its group killed, and in Chat's role whatever
    // left it (sweepChat); its EXIT goes after a short grace even when something it started still holds its output
    if (group && c.pid) {
      c.on('exit', (code, signal) => {
        liveAgents.delete(c.pid);
        killGroup(c.pid, groupStart);
        if (roleOf() === 'chat') sweepChat({ ending: [c.pid] });
        setTimeout(() => {
          if (child !== c) return;
          try { c.stdout.destroy(); c.stderr.destroy(); } catch { /* closed */ }
          ended(code, signal);
        }, EXIT_GRACE_MS).unref();
      });
    }
  }

  function open(req) {
    if (!req || typeof req !== 'object' || typeof req.op !== 'string') return fail('bad open');
    const chatOp = (req.op === 'claude' && req.chat !== undefined) || (req.op === 'agent' && req.mode === 'chat');
    if (roleOf() === 'chat' && !chatOp && req.op !== 'subscriptions.status') return fail('not in Chat\'s sandbox: it runs Chat\'s conversations only');
    if (roleOf() !== 'chat' && chatOp) return fail('Chat\'s conversations run in their own sandbox, not in the workspace\'s');
    if (req.op === 'claude') {
      const why = checkClaudeArgs(req.args);
      if (why) return fail(why);
      // chat: one of Chat's conversations with Claude on your plan — in its own empty folder, with no built-in tool
      // (--tools= ), no MCP server (--strict-mcp-config, and the stack's not added) and no folder configuration
      if (req.chat !== undefined) {
        if (req.plan !== true) return fail('a Chat conversation runs on your plan only');
        // (each exactly once and only so: no built-in tool, no MCP server, no settings file; and no @-file attachments —
        // Claude Code otherwise reads an @path in the prompt into it before the model runs, tools or not)
        const only = (prefix, want) => { const got = req.args.filter((a) => typeof a === 'string' && a.startsWith(prefix)); return got.length === 1 && got[0] === want; };
        if (!only('--tools', '--tools=') || !only('--strict-mcp-config', '--strict-mcp-config') || !only('--setting-sources', '--setting-sources=')
          || req.args.some((a) => typeof a === 'string' && /^--(mcp-config|allowed-?tools|allowedTools|add-dir|plugin-dir|settings)\b/i.test(a))) {
          return fail('a Chat conversation has no tools: --tools=, --strict-mcp-config and --setting-sources=, once each');
        }
        if (req.args.some((a) => typeof a === 'string' && (a.startsWith('--project-config-root') || a.startsWith('--max-budget-usd')))) return fail('not for a Chat conversation');
        let dir;
        try { dir = chatFolder(req.chat); } catch (e) { return fail(e.message); }
        return startProcess([...FIXED, ...req.args.slice(FIXED.length)], dir, { ...planEnv(req.env), CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });   // (Chat: one account a tool)
      }
      const cwd = confine(typeof req.cwd === 'string' ? req.cwd : WORKSPACE);
      if (!cwd) return fail('cwd must be in /workspace');
      // (an account of your plan: a name, checked against the folders there are — planEnv throws when there is none)
      const acct = req.account === undefined || req.account === null ? null : String(req.account);
      if (acct !== null && (req.plan !== true || !ACCOUNT_NAME.test(acct) || !accountDir('claude', acct))) return fail('no such account');
      // --project-config-root: always, once, and the folder the process runs in (real paths) — Claude Code then reads the
      // configuration project.settings hashes (no .claude/ below it), never another folder's
      const pcr = req.args.filter((a) => typeof a === 'string' && a.startsWith('--project-config-root'));
      if (pcr.length !== 1 || !pcr[0].startsWith('--project-config-root=')) return fail('--project-config-root: exactly once, as the folder Claude Code runs in');
      if (confine(pcr[0].slice('--project-config-root='.length)) !== cwd) return fail('--project-config-root must be the folder Claude Code runs in');
      const args = [...FIXED, ...(fs.existsSync(MCP_CONFIG) ? [`--mcp-config=${MCP_CONFIG}`] : []), ...req.args.slice(FIXED.length)];
      // plan: Claude on your plan (the code container asks for it only while Settings' switch is on) — its own folder,
      // none of the stack's variables, no spend tag (LiteLLM is not on its way), and not the stack's shared MCP server
      // (Chat's knowledge bases and the shared bucket would reach your plan: claude-sub leaves it out too)
      if (req.plan === true) {
        if (req.args.some((a) => typeof a === 'string' && a.startsWith('--max-budget-usd'))) return fail('no budget stop for a session on your plan');
        return startProcess([...FIXED, ...req.args.slice(FIXED.length)], cwd, planEnv(req.env, process.env, acct));
      }
      refreshPrices();   // (for the next session, when they are old: this one uses what is known now)
      return startProcess(args, cwd, childEnv(req.env, req.litellmSession, process.env, modelArg(req.args)));
    }
    // A tool of your subscriptions (AGENTS): code — a Code page session in a folder of the workspace; chat — one of
    // Chat's conversations, in its own empty folder (chatFolder). Its interface for other apps on stdin/stdout.
    if (req.op === 'agent') {
      const a = typeof req.tool === 'string' && Object.hasOwn(AGENTS, req.tool) ? AGENTS[req.tool] : null;
      if (!a) return fail('no such tool');
      if (req.mode !== 'code' && req.mode !== 'chat') return fail('mode: code or chat');
      if (req.mode === 'chat' && !a.chat) return fail('not in Chat: it has no switch that turns its tools off');
      let cwd;
      if (req.mode === 'code') {
        cwd = confine(typeof req.cwd === 'string' ? req.cwd : WORKSPACE);
        if (!cwd) return fail('cwd must be in /workspace');
      } else {
        try { cwd = chatFolder(req.chat); } catch (e) { return fail(e.message); }
      }
      const bin = path.join(AGENT_BIN_DIR, a.bin);
      if (!fs.existsSync(bin)) return fail('that tool is not in this sandbox');
      const acct = req.account === undefined || req.account === null ? null : String(req.account);
      if (acct !== null && (req.mode !== 'code' || !ACCOUNT_NAME.test(acct) || !accountDir(req.tool, acct))) return fail('no such account');
      if (req.trust !== undefined && typeof req.trust !== 'boolean') return fail('trust: true or false');
      return startProcess([...a[req.mode]], cwd, agentEnv(process.env, acct, req.tool, SUBS_ROOT, { code: req.mode === 'code', chat: req.mode === 'chat', trust: req.mode === 'code' && req.trust === true }), { kind: 'agent', bin });
    }
    if (req.op === 'cli') {
      const why = checkCliArgs(req.args);
      if (why) return fail(why);
      return startProcess(req.args, WORKSPACE, cliEnv(), { noStdin: true, kind: 'cli' });
    }
    try {
      // (the project folder an op works in: checked here — a real folder of the workspace, never through a link)
      const root = () => rootArg(req.root);
      switch (req.op) {
        // which tools of your subscriptions are signed in (each one's own status, through `subscriptions status --tsv`)
        case 'subscriptions.status':
          if (helpers.subs >= 1) return fail('busy: try again in a moment');
          helpers.subs++;
          subscriptionsStatus().then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers.subs--; });
          return undefined;
        // (store: plan — Claude on your plan's transcripts, in its own folder)
        case 'sessions.list': return finish(T.RESULT, { sessions: sessionsList(storeArg(req.store)) });
        case 'sessions.search': return finish(T.RESULT, sessionsSearch(req.q, storeArg(req.store)));
        case 'sessions.load': return finish(T.RESULT, sessionsLoad(req.id, req.cwd, storeArg(req.store)));
        case 'codex.sessions': return finish(T.RESULT, { sessions: codexSessions() });
        case 'codex.load': Promise.resolve(codexLoad(req.id, req.account ?? null)).then((r) => finish(T.RESULT, r), (e) => fail(e.message)); return undefined;
        case 'codex.running': return finish(T.RESULT, codexRunning(req.id, req.account ?? null));
        // (Copilot CLI, Grok Build and Gemini CLI's own sessions: tool is one of them, never a path)
        case 'cli.sessions': return finish(T.RESULT, { sessions: cliSessions(String(req.tool)) });
        case 'cli.load': return finish(T.RESULT, cliLoad(String(req.tool), req.id, req.account ?? null));
        case 'cli.running': return finish(T.RESULT, cliRunning(String(req.tool), req.id, req.account ?? null));
        case 'sessions.title': return finish(T.RESULT, sessionsTitle(req.id, req.title, req.cwd, storeArg(req.store)));
        case 'sessions.delete': return finish(T.RESULT, sessionsDelete(req.id, req.cwd, storeArg(req.store)));
        // (a copy into the store — its data follows as STDIN frames; and one read whole, for a fork into another folder)
        case 'sessions.import': writer = sessionsImportBegin(req); return undefined;
        case 'sessions.export': return finish(T.RESULT, sessionsExport(send, req.id, req.cwd));
        // (Bring your setup: what is there now, a copy into a fixed destination — its data follows as STDIN frames —, the
        // Git name and email, which programs are here)
        case 'setup.read': return finish(T.RESULT, setupRead(req));
        case 'setup.write': writer = setupWriteBegin(req); return undefined;
        case 'setup.git':
          setupGit(req).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        case 'setup.which': return finish(T.RESULT, setupWhich(req));
        case 'setup.trash': return finish(T.RESULT, setupTrash(req));
        case 'fs.list': return finish(T.RESULT, fsList(req.path, root()));
        case 'fs.mkdir': return finish(T.RESULT, fsMkdir(req.path, root()));
        case 'fs.rename': return finish(T.RESULT, fsRename(req.from, req.to, root()));
        case 'fs.delete': return finish(T.RESULT, fsDelete(req.path, Number.isFinite(req.ifMtimeMs) ? req.ifMtimeMs : undefined, root()));
        case 'fs.read': return finish(T.RESULT, fsRead(send, req.path, req.max, root()));
        case 'fs.write': writer = fsWriteBegin(req, root()); return undefined;   // the data follows as STDIN frames
        case 'fs.find': return finish(T.RESULT, fsFind(req.q, req.limit, root()));
        // the project's files as a zip (the Export to Files action): streamed as STDOUT frames, one export at a time
        case 'fs.zip': {
          const r0 = root();
          if (helpers.zip >= 1) return fail('busy: another export is running, try again in a moment');
          helpers.zip++;
          const drain = () => (!sock.writableNeedDrain || sock.destroyed ? Promise.resolve()
            : new Promise((res) => { const go = () => { sock.off('drain', go); sock.off('close', go); res(); }; sock.on('drain', go); sock.on('close', go); }));
          fsZip(send, drain, req, r0, () => sock.destroyed).then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers.zip--; });
          return undefined;
        }
        // (two of each at once: a page typing fast, or many tabs, never piles up processes here)
        case 'git.diff':
        case 'fs.grep': {
          const kind = req.op === 'git.diff' ? 'git' : 'grep';
          const r0 = root();
          if (helpers[kind] >= 2) return fail('busy: try again in a moment');
          helpers[kind]++;
          (kind === 'git' ? gitDiff(send, { root: r0 }) : fsGrep(req, { root: r0 })).then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers[kind]--; });
          return undefined;
        }
        // a new project's folder (and git init); whether the project folders are there. One at a time, but apart from the git panel's
        // changes: it touches no repository of the workspace's but the new folder, so a kept project pushing itself (a git change that can
        // last a while) never makes New project's Create fail with "busy"
        case 'project.create':
          if (helpers.projectNew >= 1) return fail('busy: another new project is on its way');
          helpers.projectNew++;
          projectCreate(req).then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers.projectNew--; });
          return undefined;
        case 'project.check': return finish(T.RESULT, projectCheck(req));
        case 'project.trash':
          projectTrash(req).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        case 'project.settings': return finish(T.RESULT, projectSettings(req));
        case 'paths.plain': return finish(T.RESULT, pathsPlain(req));
        // the Git panel's remotes: no network for these two; a branch switch or a remote's URL is a change
        case 'git.repos': return finish(T.RESULT, gitRepos({ root: root(), files: req.files === true }));
        // the keeper's cheap look (JON-1430): each repository's branch and commit from its files, no git process
        case 'git.heads': return finish(T.RESULT, gitHeads(req));
        case 'git.remote.state':
        case 'git.branch':
        case 'git.remote.set':
        case 'git.remote.remove':
        case 'git.init':
        case 'git.snapshot':
        case 'git.snapshot.restore':
        case 'git.net': {
          const kind = req.op === 'git.remote.state' ? 'gitRead' : 'gitWrite';
          const o = { root: repoRoot(req.repo), ask };
          if (helpers[kind] >= (kind === 'gitRead' ? 2 : 1)) return fail(kind === 'gitRead' ? 'busy: try again in a moment' : 'busy: another git change is on its way');
          helpers[kind]++;
          const job = { 'git.remote.state': () => gitRemoteState(o), 'git.branch': () => gitBranch(req, o), 'git.remote.set': () => gitRemoteSet(req, o), 'git.remote.remove': () => gitRemoteRemove(req, o), 'git.net': () => gitNet(req, o),
            'git.snapshot': () => gitSnapshot(req, o), 'git.snapshot.restore': () => gitSnapshotRestore(req, o), 'git.init': () => gitInit(req) }[req.op];
          Promise.resolve().then(job).then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers[kind]--; });
          return undefined;
        }
        // a clone or a credential test touches no repository of the workspace's but a new folder: two at once, apart
        // from the panel's changes
        case 'git.clone':
        case 'git.test': {
          if (helpers.gitNet >= 2) return fail('busy: try again in a moment');
          helpers.gitNet++;
          Promise.resolve().then(() => (req.op === 'git.clone' ? gitClone(req, { ask }) : gitTest(req, { ask })))
            .then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers.gitNet--; });
          return undefined;
        }
        // Claude's own git (an opt-in of the code container's): open as long as this connection is; one at a time
        case 'git.broker':
          if (brokerSock && brokerSock !== sock) { try { brokerSock.end(); } catch { /* gone */ } }
          brokerSock = sock;
          brokerStart(ask);
          send(T.STDOUT, Buffer.from('ready\n'));
          return undefined;
        // the terminal's `project` command (bin/project) to the code container: always open, one at a time; grants nothing
        case 'project.link':
          if (linkSock && linkSock !== sock) { try { linkSock.end(); } catch { /* gone */ } }
          linkSock = sock;
          linkStart(ask);
          send(T.STDOUT, Buffer.from('ready\n'));
          return undefined;
        // the Git panel: two reads at once, one change at a time (git's index lock; a second click waits for the first)
        case 'git.status':
        case 'git.log':
        case 'git.file':
        case 'git.stage':
        case 'git.unstage':
        case 'git.commit':
        case 'git.discard': {
          const kind = ['git.status', 'git.log', 'git.file'].includes(req.op) ? 'gitRead' : 'gitWrite';
          const o = { root: repoRoot(req.repo) };
          if (helpers[kind] >= (kind === 'gitRead' ? 2 : 1)) return fail(kind === 'gitRead' ? 'busy: try again in a moment' : 'busy: another git change is on its way');
          helpers[kind]++;
          const job = { 'git.status': () => gitStatus(o), 'git.log': () => gitLog(o), 'git.file': () => gitFile(send, req, o), 'git.stage': () => gitStage(req, o),
            'git.unstage': () => gitUnstage(req, o), 'git.commit': () => gitCommit(req, o), 'git.discard': () => gitDiscard(req, o) }[req.op];
          Promise.resolve().then(job).then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers[kind]--; });
          return undefined;
        }
        case 'memory.read': return finish(T.RESULT, memoryRead(send));
        case 'ws.sensitive': return finish(T.RESULT, wsSensitive(root()));
        case 'ws.restore': return finish(T.RESULT, wsRestore(req, root()));
        case 'memory.write': writer = memoryWriteBegin(req); return undefined;   // the data follows as STDIN frames
        case 'ports.list': return finish(T.RESULT, portsList());
        case 'ports.stop': return finish(T.RESULT, portsStop(req.pid, req.port, req.signal ?? 'SIGTERM'));
        case 'launch.list': return finish(T.RESULT, launchList(root()));
        case 'launch.start': {
          if (typeof req.name !== 'string') return fail('bad name');
          const r0 = root();
          launchStart(req.name, req.digest, { root: r0 }).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        }
        case 'run.list': return finish(T.RESULT, runList(root()));
        case 'run.start': {
          const r0 = root();
          runStart(req.source, req.name, req.digest, { root: r0 }).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        }
        case 'run.results': return finish(T.RESULT, runResults(req.id ?? null));
        case 'run.show':
          runShow(req.id).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        case 'perm.read': return finish(T.RESULT, permRead(root()));
        case 'perm.remove': return finish(T.RESULT, permRemove(req));
        case 'terminal.resume':
          terminalResume(req.id, { cwd: req.cwd ?? null, plan: req.plan === true, account: req.account === undefined || req.account === null ? null : String(req.account) }).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        case 'terminal.window': {
          const r0 = root();
          terminalWindow(r0).then((r) => finish(T.RESULT, r), (e) => fail(e.message));
          return undefined;
        }
        // (read only; two at once: a page's @terminal, and the chip's "capture again")
        case 'terminal.capture':
          if (helpers.capture >= 2) return fail('busy: try again in a moment');
          helpers.capture++;
          terminalCapture({ lines: req.lines, pane: req.pane }).then((r) => finish(T.RESULT, r), (e) => fail(e.message)).finally(() => { helpers.capture--; });
          return undefined;
        case 'sessions.running': return finish(T.RESULT, sessionRunning(req.id));
        case 'net.tunnel': {
          if (tunnels >= TUNNEL_MAX) return fail('busy: too many connections at once');
          tunnels++;
          let counted = true;
          const uncount = () => { if (counted) { counted = false; tunnels--; } };
          tunnelConnect(req.host, req.port).then((s) => {
            if (done || sock.destroyed) { s.destroy(); uncount(); return; }
            tunnel = s;
            let got = 0;
            const life = setTimeout(() => { s.destroy(); }, TUNNEL_MS);
            life.unref?.();
            s.on('data', (d) => {
              got += d.length;
              if (got > TUNNEL_BYTES) { s.destroy(); return; }
              if (!send(T.STDOUT, d)) { s.pause(); sock.once('drain', () => s.resume()); }
            });
            s.on('error', () => {});
            s.on('close', () => { clearTimeout(life); uncount(); if (tunnel === s) tunnel = null; finish(T.EXIT, { code: 0 }); });
            send(T.RESULT, { connected: true });
          }, (e) => { uncount(); fail(e.message); });
          return undefined;
        }
        default: return fail('unknown op');
      }
    } catch (e) { return fail(e.code || e.message); }
  }

  function onFrame(type, payload) {
    if (done) return;
    if (!opened) {
      if (type !== T.OPEN) return fail('open first');
      opened = true;
      let req; try { req = JSON.parse(payload.toString('utf8')); } catch { return fail('bad open'); }
      return open(req);
    }
    if (type === T.ANSWER) {
      let a = null;
      try { a = JSON.parse(payload.toString('utf8')); } catch { /* ignored */ }
      const w = a && typeof a === 'object' ? asks.get(a.id) : null;
      if (w) { asks.delete(a.id); clearTimeout(w.t); w.resolve(a); }
      return undefined;
    }
    if (tunnel) {
      if (type === T.STDIN) {
        tunnel.sent = (tunnel.sent || 0) + payload.length;
        if (tunnel.sent > TUNNEL_BYTES) { tunnel.destroy(); return undefined; }
        if (!tunnel.write(payload)) { sock.pause(); tunnel.once('drain', () => sock.resume()); }
      } else if (type === T.STDIN_END) tunnel.end();
      return undefined;
    }
    if (writer) {
      // (fs.write and memory.write: one file; sessions.import and setup.write: a writer of their own — chunk, end, abort)
      try {
        if (type === T.STDIN) return writer.chunk ? writer.chunk(payload) : fsWriteChunk(writer, payload);
        if (type === T.STDIN_END) { const w = writer; writer = null; return finish(T.RESULT, w.end ? w.end() : fsWriteEnd(w)); }
      } catch (e) { const w = writer; writer = null; if (w?.abort) w.abort(); else fsWriteAbort(w); return fail(e.code || e.message); }
      return undefined;
    }
    if (!child) return undefined;
    if (type === T.STDIN) {
      if (!child.stdin.write(payload)) { sock.pause(); child.stdin.once('drain', () => sock.resume()); }
    } else if (type === T.STDIN_END) child.stdin.end();
    else if (type === T.SIGNAL) {
      let s = {}; try { s = JSON.parse(payload.toString('utf8')); } catch { /* ignored */ }
      if (['SIGINT', 'SIGTERM', 'SIGKILL'].includes(s.signal)) signalChild(child, s.signal);
      // (Chat: an agent killed at a tool's first sign — what left its group goes now, not at the next sweep)
      if (s.signal === 'SIGKILL' && group && roleOf() === 'chat') sweepChat({ agents: [...liveAgents].filter((p) => p !== child.pid), ending: [child.pid] });
    }
    return undefined;
  }

  sock.on('data', (chunk) => {
    let frames;
    try { frames = parser.push(chunk); } catch (e) { fail(e.message); sock.destroy(); return; }
    for (const [type, payload] of frames) onFrame(type, payload);
  });
  // The code container went away (or closed this op): Claude Code gets stdin EOF (its own clean exit), then SIGTERM,
  // then SIGKILL; a half-written file goes.
  sock.on('close', () => {
    for (const w of asks.values()) { clearTimeout(w.t); w.reject(new Error('the connection ended')); }
    asks.clear();
    if (brokerSock === sock) { brokerSock = null; brokerStop(); }
    if (linkSock === sock) { linkSock = null; linkStop(); }
    if (tunnel) { tunnel.destroy(); tunnel = null; }
    if (writer?.abort) writer.abort(); else fsWriteAbort(writer);
    writer = null;
    const c = child;
    if (!c) return;
    try { c.stdin.end(); } catch { /* gone */ }
    setTimeout(() => { if (c.exitCode === null && c.signalCode === null) signalChild(c, 'SIGTERM'); }, 3000).unref();
    setTimeout(() => { if (c.exitCode === null && c.signalCode === null) signalChild(c, 'SIGKILL'); }, 8000).unref();
    // (an agent's group: whatever it started is killed even when the agent itself is gone — its start time checked:
    // never a group a process that took its pid since leads)
    if (group && c.pid) {
      const start = groupStart;
      setTimeout(() => { killGroup(c.pid, start); if (roleOf() === 'chat') sweepChat(); }, 8000).unref();
    }
  });
  sock.on('error', () => {});
}

export function start() {
  process.umask(0o077);
  fs.mkdirSync(SOCK_DIR, { recursive: true, mode: 0o700 });
  const ended = sweepOrphans();
  if (ended.length) process.stderr.write(`bn-coded: ended ${ended.length} Claude Code process(es) left by the last run\n`);
  try { fs.unlinkSync(SOCK); } catch { /* none */ }
  // (Chat's role: what left an agent's session, every few seconds too — sweepChat)
  if (roleOf() === 'chat') setInterval(() => { try { sweepChat(); } catch { /* next time */ } }, CHAT_SWEEP_MS).unref();
  const server = net.createServer({ allowHalfOpen: false }, serve);
  server.maxConnections = MAX_CONNECTIONS;
  server.listen(SOCK, () => process.stderr.write(`bn-coded: listening on ${SOCK}\n`));
  if (roleOf() !== 'chat') refreshPrices();   // (Chat's sandbox runs your plans only: no LiteLLM)
  return server;
}

// Chat's sandbox's guard: it must never be on the stack's own network (a compose run without its overlay —
// compose.code-proxy/-egress/-offline.yaml, lib/common.sh compose_overlays — would put it on the default one, beside
// LiteLLM, the portal and Open WebUI). In Chat's role, if any of the stack's own services' names resolves here — or
// its lookup does not answer within its deadline, twice (what is not known to be out of reach counts as reachable) —,
// it does not start: no Chat conversation runs there.
export const STACK_NAMES = Object.freeze(['litellm', 'portal', 'open-webui', 'caddy', 'gateway', 'shared-mcp', 'postgres', 'code']);
export async function chatNetworkGuard({ lookup = (n) => dns.promises.lookup(n), names = STACK_NAMES, timeoutMs = 3000, tries = 2 } = {}) {
  const seen = [];
  // one name: 'yes' (it resolves), 'no' (a lookup said it does not), 'late' (no answer in time)
  const once = (n) => Promise.race([
    Promise.resolve().then(() => lookup(n)).then(() => 'yes', () => 'no'),
    new Promise((r) => { setTimeout(() => r('late'), timeoutMs).unref?.(); }),
  ]);
  await Promise.all(names.map(async (n) => {
    for (let i = 0; i < tries; i++) {
      const r = await once(n);
      if (r === 'no') return;
      if (r === 'yes') { seen.push(n); return; }
    }
    seen.push(`${n} (no answer)`);
  }));
  return seen.sort();
}

// (run as a program, not imported — a script read from stdin, `node -`, imports it with "-" there: not this file)
const isMain = (() => { try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  // (--run-task: the runner of a Run & test task, in its tmux window — runStart above; --run-tty: a launch.json entry's)
  if (process.argv[2] === '--run-task') {
    const [dir, id, sep, ...argv] = process.argv.slice(3);
    runTask(dir, id, sep === '--' ? argv : []).then((status) => process.exit(status));
  } else if (process.argv[2] === '--run-tty') {
    const [label, sep, ...argv] = process.argv.slice(3);
    runTty(label, sep === '--' ? argv : []).then((status) => process.exit(status));
  } else if (roleOf() === 'chat') {
    chatNetworkGuard().then((seen) => {
      if (seen.length) {
        process.stderr.write(`bn-coded (Chat's sandbox): the stack's own services are reachable here, or could be (${seen.join(', ')}): not starting — Chat's sandbox runs only with its overlay (./stack up adds it)\n`);
        process.exit(1);
      }
      start();
    });
  } else start();
}
