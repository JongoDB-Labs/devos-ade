// The page frame: top bar, the widgets in their docks on desktops (the explorer's panels on the left, the editor in the
// centre with the terminal below it, the chat on the right: the default), chat + one of two docks and a terminal drawer
// on tablets (700–1100 px), chat-first with sheets on phones. Each person's layout is remembered (layout.ts, prefs.ts);
// Customize changes it (Widgets.tsx).
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { useSel } from '../store';
import {
  store,
  activeView,
  interrupt,
  newSession,
  reloadPlugins,
  setDialog,
  revealWidget,
  setTabletPane,
  resizeDock,
  toggleLayoutEdit,
  setLayoutEdit,
  setDrag,
  setSheet,
  terminalUrl,
  exportTranscript,
  setNotify,
  toggleExplorer,
  toggleTerminal,
  socket,
  defaultModel,
  deviceNow,
  dismissToast,
  openModeMenu,
  openPalette,
  openReview,
  showSearch,
  showGit,
  openInTerminal,
  openRun,
  openPorts,
  openModelMenu,
  openProjectDialog,
  currentProject,
  toast,
  goSetup,
  takeTerminalLink,
} from '../app';
import { SETUP_LINKS, type SetupReason } from '../setuplinks';
import { GitPanel } from './GitPanel';
import * as lay from '../layout';
import type { DockId, WidgetId } from '../layout';
import { Dock, StatusFrame, WidgetTray } from './Widgets';
import { SandboxSaid } from './Said';
import { stateChip } from '../groups';
import { BudgetDialog } from './Budget';
import { PermissionsDialog } from './Permissions';
import { SearchPanel } from './Search';
import { CommandPalette, openPaletteFromMenu } from './CommandPalette';
import { useReviewList } from './Review';
import { shortcuts, keysFor } from '../shortcuts';
import { getAnswers, terminalLaunch, MAX_ACCOUNTS, type BnAnswers, type BnTool } from '../api';
import { basename, label, perMtok } from '../text';
import { modeName } from '../permission';
import { ChatPane } from './Chat';
import { EditorPanes, EditorTabs, saveActiveTab, mentionSelection, MOD } from './EditorArea';
import { addTerminal } from '../attach';
import { FileTree } from './FileTree';
import { ProjectChip, ProjectDialogs, ProjectsPanel } from './Projects';
import { ContextMeter, CostMeter, EffortPicker, ModelPicker, currentModel, modelLabel } from './Pickers';
import { COMPAT_INFO } from '../models';
import type { Compat, Mode } from '../types';
import { BypassDialog } from './Bypass';
import { Dialog, Dropdown, MenuItem, Sheet, Splitter, Tip, ariaKeys, tipId, useMedia } from './ui';
import { PluginsDialog } from './Plugins';
import { McpPanel } from './Mcp';
import { MemoryDialog } from './Memory';
import { Icon, Spinner } from './icons';
import { LaunchConfirm, PortsPanel } from './DevPreview';
import { RunConfirm, RunPanel, RunStatus } from './Run';
import { PRODUCT } from '../brand';

// ---------------------------------------------------------------- pieces

function Brand() {
  return (
    <span class="brand" title={`${PRODUCT} · Code`}>
      <span class="brand-mark">
        <Icon name="code" size={15} />
      </span>
      <span class="brand-name">Code</span>
    </span>
  );
}

function MoreMenu() {
  const term = useSel(store, (s) => terminalUrl(s));
  const notifyOn = useSel(store, (s) => s.prefs.notify);
  const active = useSel(store, (s) => activeView(s));
  const canTerminal = !!active && active.items.some((it) => it.t === 'user') && active.state !== 'busy' && active.state !== 'starting';
  return (
    <Dropdown title="More" align="right" class="more" trigger={<Icon name="more" />} testid="more-menu">
      {(close) => (
        <>
          <MenuItem icon="plus" onSelect={() => (close(), void newSession())}>
            New session
          </MenuItem>
          <MenuItem icon="folder" onSelect={() => (close(), openProjectDialog({ kind: 'new', tab: 'empty' }))} testid="menu-new-project">
            New project…
          </MenuItem>
          <MenuItem icon="search" hint={`${MOD}+K`} onSelect={() => (close(), openPalette())} testid="menu-palette">
            Command palette…
          </MenuItem>
          <MenuItem icon="diff" onSelect={() => (close(), openReview())} testid="menu-review">
            Review changes
          </MenuItem>
          <MenuItem icon="branch" hint={`${MOD}+Shift+G`} onSelect={() => (close(), showGit())} testid="menu-git">
            Git…
          </MenuItem>
          <MenuItem icon="plug" onSelect={() => (close(), setDialog('plugins'))} testid="menu-plugins">
            Plugins & marketplaces…
          </MenuItem>
          <MenuItem icon="server" onSelect={() => (close(), setDialog('mcp'))} testid="menu-mcp">
            MCP servers…
          </MenuItem>
          <MenuItem icon="book" onSelect={() => (close(), setDialog('memory'))} testid="menu-memory">
            Memory (CLAUDE.md)…
          </MenuItem>
          <MenuItem icon="download" onSelect={() => (close(), openProjectDialog({ kind: 'setup', id: currentProject(store.get()).id }))} testid="menu-setup">
            Bring your setup from this computer…
          </MenuItem>
          <MenuItem icon="shield" onSelect={() => (close(), setDialog('permissions'))} testid="menu-permissions">
            Permissions…
          </MenuItem>
          <MenuItem icon="gauge" onSelect={() => (close(), setDialog('budget'))} testid="menu-budget">
            Budget for this session…
          </MenuItem>
          <MenuItem icon="port" onSelect={() => (close(), setDialog('ports'))} testid="menu-ports">
            Ports & previews…
          </MenuItem>
          <MenuItem icon="play" onSelect={() => (close(), openRun())} testid="menu-run">
            Run & test…
          </MenuItem>
          <MenuItem icon="refresh" onSelect={() => (close(), reloadPlugins())}>
            Reload plugins & skills
          </MenuItem>
          <MenuItem icon="download" onSelect={() => (close(), exportTranscript())} testid="menu-export">
            Export the conversation (.md)
          </MenuItem>
          <MenuItem checked={notifyOn} onSelect={() => (close(), void setNotify(!notifyOn))} testid="menu-notify">
            Notify me when Claude waits or is done
          </MenuItem>
          {term && (
            <MenuItem
              icon="external"
              onSelect={() => {
                close();
                window.open(term, '_blank', 'noopener,noreferrer');
              }}
            >
              Open the terminal in a new tab
            </MenuItem>
          )}
          {active && (
            <MenuItem icon="terminal" disabled={!canTerminal} onSelect={() => (close(), void openInTerminal(active.id))} testid="menu-to-terminal">
              Continue this session in the terminal
            </MenuItem>
          )}
          <MenuItem icon="keyboard" onSelect={() => (close(), setDialog('shortcuts'))}>
            Keyboard shortcuts
          </MenuItem>
        </>
      )}
    </Dropdown>
  );
}

function SessionTitle({ onClick }: { onClick: () => void }) {
  const v = useSel(store, (s) => activeView(s));
  const pendingOther = useSel(store, (s) => Object.values(s.views).filter((x) => x.id !== s.active).reduce((n, x) => n + x.permissions.length, 0));
  return (
    <button type="button" class="sess-switch" onClick={onClick} title="Projects and their sessions" data-testid="session-switch">
      <Icon name="history" size={15} />
      <span class="sess-switch-title" title={v?.title || undefined}>{v ? v.title || 'New session' : 'No session'}</span>
      {pendingOther > 0 && (
        <span class="badge warn" title="Another session is waiting for your permission">
          {pendingOther}
        </span>
      )}
      <Icon name="chevronDown" size={13} />
    </button>
  );
}

/** "Review" with the pending changes' size, as the desktop app's +12 −1: opens the Review pane. */
function ReviewButton() {
  const { pending } = useReviewList();
  const add = pending.reduce((n, f) => n + f.add, 0);
  const del = pending.reduce((n, f) => n + f.del, 0);
  return (
    <button type="button" class="tb-review" title={`Review changes (${MOD}+Shift+D)`} onClick={openReview} data-testid="review-open">
      <Icon name="diff" size={14} />
      <span class="tb-review-label">Review</span>
      {pending.length > 0 && (
        <span class="chg">
          <span class="chg-add">+{add}</span>
          <span class="chg-del">−{del}</span>
        </span>
      )}
    </button>
  );
}

function TopBar({ tablet }: { tablet?: boolean }) {
  const layout = useSel(store, (s) => s.prefs.layout[tablet ? 'tablet' : 'desktop']);
  const editing = useSel(store, (s) => s.layoutUi.edit);
  const explorerOn = lay.explorerOpen(layout);
  const terminalOn = lay.shown(layout, 'terminal');
  const panes = lay.tabletPane(layout, editing);
  return (
    <header class="topbar" data-testid="topbar">
      <div class="tb-left">
        {!tablet && (
          <button type="button" class={`icon-btn${explorerOn ? ' on' : ''}`} title={`Explorer (${MOD}+B)`} aria-label="Toggle explorer" aria-pressed={explorerOn} onClick={toggleExplorer}>
            <Icon name="sidebar" />
          </button>
        )}
        <Brand />
        <ProjectChip compact={tablet} />
        <SessionTitle
          onClick={() => {
            revealWidget('sessions');
          }}
        />
      </div>
      <div class="tb-mid">
        <ModelPicker compact={tablet} />
        <EffortPicker />
      </div>
      <div class="tb-right">
        <ReviewButton />
        <CostMeter />
        <ContextMeter />
        {tablet && panes.both && (
          <div class="seg" role="group" aria-label="Left pane">
            <button type="button" aria-pressed={panes.pane === 'left'} aria-label="Files" title="Files" onClick={() => setTabletPane('left')}>
              <Icon name="files" size={15} /> <span class="seg-label">Files</span>
            </button>
            <button type="button" aria-pressed={panes.pane === 'center'} aria-label="Editor" title="Editor" onClick={() => setTabletPane('center')}>
              <Icon name="code" size={15} /> <span class="seg-label">Editor</span>
            </button>
          </div>
        )}
        <button type="button" class={`icon-btn${terminalOn ? ' on' : ''}`} title="Terminal (Ctrl+`)" aria-label="Toggle terminal" aria-pressed={terminalOn} onClick={toggleTerminal} data-testid="toggle-terminal">
          <Icon name="terminal" />
        </button>
        <button type="button" class={`tb-review tb-customize${editing ? ' on' : ''}`} title="Customize the layout: move, resize and hide the widgets" aria-label="Customize the layout" aria-pressed={editing} onClick={toggleLayoutEdit} data-testid="customize-layout">
          <Icon name="layout" size={14} />
          <span class="tb-review-label">Customize</span>
        </button>
        <MoreMenu />
      </div>
    </header>
  );
}

/** The terminal panel's Open menu: Claude Code on Bedrock, a shell, or one of your AI subscriptions' tools (each the
 *  provider's own client in the sandbox, signed in there with its own flow) — a window of its own in the project's
 *  folder, through the terminal hand-off with a launch token this page asks the portal for on your choice
 *  (/.bn/terminal?open=TOOL&dir=FOLDER&launch=TOKEN: the portal and bn-session check it all). */
function ToolMenu({ onOpen }: { onOpen: (src: string) => void }) {
  const [answers, setAnswers] = useState<BnAnswers | null>(null);
  const folder = useSel(store, (s) => currentProject(s).path);
  useEffect(() => {
    getAnswers().then(setAnswers, () => setAnswers({ here: true, tools: [] }));
  }, []);
  const state = (t: BnTool) => (t.installed === false ? 'not in the sandbox' : t.signedIn === 'yes' ? `signed in${t.kindWords ? ` · ${t.kindWords}` : ''}`
    : t.signedIn === 'no' ? 'sign in first' : t.installed === null ? 'not checked yet' : 'sign-in not known');
  // (every choice acts on the button beside the menu — "Open", or "Go to Settings" for one that cannot open here, whose
  // words say where that is turned on: setuplinks.ts —, never on the menu's change: arrowing through a closed menu
  // changes it on some systems)
  const off = (t: BnTool): SetupReason | null => (!answers?.here ? 'terminal-remote-off' : t.installed === false ? 'tool-left-out' : null);
  const [choice, setChoice] = useState('');
  const setupOf = (id: string): { reason: SetupReason; tool: string } | null => {
    const m = /^setup:([a-z-]+):([a-z]*)$/.exec(id);
    return m && Object.hasOwn(SETUP_LINKS, m[1]) ? { reason: m[1] as SetupReason, tool: m[2] } : null;
  };
  const setup = setupOf(choice);
  const named = (id: string) => {
    if (id === 'bedrock') return 'Claude Code (Bedrock)';
    if (id === 'shell') return 'a shell';
    const [tool, acct] = (id.startsWith('add:') ? id.slice(4) : id).split(':');
    const nm = answers?.tools.find((t) => t.id === tool)?.name ?? tool;
    return id.startsWith('add:') ? `a new ${nm} account` : acct ? `${nm} (${acct})` : nm;
  };
  const act = () => {
    const id = choice;
    setChoice('');
    if (!id) return;
    const s = setupOf(id);
    if (s) { goSetup(s.reason, s.tool); return; }
    if (id.startsWith('setup:')) return;
    const add = id.startsWith('add:');
    terminalLaunch(add ? id.slice(4) : id, add || !folder || folder === '/workspace' ? null : folder, add ? 'add' : 'open').then(
      (url) => onOpen(`${url}&t=${Date.now()}`),   // (the same tool again loads again: its window is selected anew)
      (e: unknown) => toast(`Not opened: ${e instanceof Error ? e.message : String(e)}`, 'error'),
    );
  };
  return (
    <>
    <select
      class="term-open"
      aria-label="Open in the terminal: Claude Code on Bedrock, a shell, or one of your AI subscriptions' tools"
      title={`A window of its own, in this project's folder. Each tool signs in with its own flow there; ${PRODUCT} never sees the login.`}
      value={choice}
      onChange={(e) => setChoice((e.currentTarget as HTMLSelectElement).value)}
      data-testid="terminal-open-tool"
    >
      <option value="">Open…</option>
      <optgroup label="Claude Code on Bedrock, and a shell">
        <option value="bedrock">Claude Code (Bedrock) — devos-claude</option>
        <option value="shell">A shell</option>
      </optgroup>
      {answers && answers.tools.length > 0 && (
        <optgroup label="Your AI subscriptions — each signs in with its own flow">
          {answers.tools.map((t) => {
            const r = off(t);
            return r ? (
              <option value={`setup:${r}:${t.id}`} title={SETUP_LINKS[r].says} data-setup={r}>
                {`${t.name} (${t.command}) — ${SETUP_LINKS[r].says}`}
              </option>
            ) : (
              <>
                <option value={t.id} title={`${t.plan}`}>
                  {`${t.name}${t.firstName ? ` — ${t.firstName}` : ''} (${t.command}) · ${state(t)}`}
                </option>
                {t.accounts.map((a) => (
                  <option value={`${t.id}:${a.name}`} title={`${t.plan}`}>
                    {`${t.name} — ${a.name} (${t.command}) · ${a.signedIn === 'yes' ? `signed in${a.kindWords ? ` · ${a.kindWords}` : ''}` : a.signedIn === 'no' ? 'sign in first' : 'sign-in not known'}`}
                  </option>
                ))}
                {t.installed !== false && t.accounts.length + 1 < MAX_ACCOUNTS && (
                  <option value={`add:${t.id}`} title={`Another ${t.name} login, in a folder of its own`}>{`${t.name} — Add an account…`}</option>
                )}
              </>
            );
          })}
        </optgroup>
      )}
    </select>
    {choice && (setup ? (
      <button type="button" class="btn small" title={SETUP_LINKS[setup.reason].says} aria-label={`Go to ${SETUP_LINKS[setup.reason].where}`}
        data-testid="terminal-open-setup" data-setup={setup.reason} onClick={act}>
        Go to Settings
      </button>
    ) : !choice.startsWith('setup:') && (
      <button type="button" class="btn small" title="A window of its own, in this project's folder" aria-label={`Open ${named(choice)} in the terminal`}
        data-testid="terminal-open-go" onClick={act}>
        Open
      </button>
    ))}
    </>
  );
}

function TerminalPanel({ drawer, open }: { drawer?: boolean; open: boolean }) {
  const base = useSel(store, (s) => terminalUrl(s));
  const [src, setSrc] = useState<string | null>(null);
  // (a tool opened here from elsewhere — a greyed item's sign-in: app.ts openToolInTerminal)
  const link = useSel(store, (s) => s.terminalLink);
  useEffect(() => {
    if (!link) return;
    setSrc(link.src);
    takeTerminalLink();   // (once: a panel drawn again later never loads it again)
  }, [link]);
  const url = src ?? base;
  const [loaded, setLoaded] = useState(open);
  useEffect(() => {
    if (open) setLoaded(true);
  }, [open]);
  if (!loaded) return null;
  return (
    <section class={`terminal${drawer ? ' drawer' : ''}${open ? '' : ' hidden'}`} aria-label="Terminal" data-testid="terminal">
      <div class="pane-head">
        <Icon name="terminal" size={14} />
        <span class="pane-title">Terminal</span>
        <span class="muted small">sandbox · ttyd + tmux</span>
        {base && <ToolMenu onOpen={setSrc} />}
        <span class="pane-actions">
          <button
            type="button"
            class="icon-btn"
            title="Add the terminal's last 200 lines to the prompt (@terminal): they go with your next prompt, quoted"
            aria-label="Add the terminal's last lines to the prompt"
            onClick={() => void addTerminal()}
            data-testid="terminal-mention"
          >
            <Icon name="at" size={15} />
          </button>
          {base && (
            <a class="icon-btn" href={base} target="_blank" rel="noopener noreferrer" title="Open in a new tab" aria-label="Open the terminal in a new tab">
              <Icon name="external" size={15} />
            </a>
          )}
          <button type="button" class="icon-btn" title="Close (Ctrl+`)" aria-label="Close terminal" onClick={toggleTerminal}>
            <Icon name="close" size={15} />
          </button>
        </span>
      </div>
      {url ? (
        <iframe class="term-frame" src={url} title="Terminal" referrerpolicy="no-referrer" allow="clipboard-read; clipboard-write" />
      ) : (
        <div class="pane-msg">The terminal's address is not known here. Open it from the web app's Terminal tab.</div>
      )}
    </section>
  );
}

function StatusBar() {
  const conn = useSel(store, (s) => s.conn);
  const retryAt = useSel(store, (s) => s.retryAt);
  const v = useSel(store, (s) => activeView(s));
  const server = useSel(store, (s) => s.server);
  const serverError = useSel(store, (s) => s.serverError);
  const cursor = useSel(store, (s) => s.cursor);
  const activeTab = useSel(store, (s) => s.tabs.find((t) => t.key === s.activeTab));
  // (a session of another tool than Claude Code: that tool's own model — not Claude Code's — and no Claude Code version)
  const other = useSel(store, (s) => { const h = activeView(s)?.harness ?? 'bedrock'; return h !== 'bedrock' && h !== 'claude'; });
  const otherModel = useSel(store, (s) => { const a = activeView(s); return a?.model ? a.init?.models?.find((x) => x.id === a.model)?.name ?? a.model : ''; });
  const model = useSel(store, (s) => {
    const m = s.models?.models ?? [];
    return currentModel(m, activeView(s)?.model ?? '') ?? currentModel(m, defaultModel(s));
  });
  const [, tick] = useState(0);
  useEffect(() => {
    if (conn !== 'closed') return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [conn]);
  const secs = retryAt ? Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)) : 0;
  return (
    <footer class="statusbar" data-testid="statusbar">
      <span class={`sb-conn sb-${conn}`} data-testid="conn">
        <span class="sdot" />
        {conn === 'open' ? 'Connected' : conn === 'connecting' ? 'Connecting…' : conn === 'locked' ? 'Locked: reload to unlock' : (
          <>
            Offline · retry in {secs}s{' '}
            <button type="button" class="linkish" onClick={() => socket.retryNow()}>
              now
            </button>
          </>
        )}
      </span>
      {serverError && <span class="sb-item err" title={serverError}>Server: {label(serverError, 80)}</span>}
      {v && (
        <span class="sb-item" title={v.id}>
          {v.state === 'busy' ? <Spinner size={11} /> : null} {v.state} · {v.id.slice(0, 8)}
        </span>
      )}
      {v && v.permissions.length > 0 && (
        <span class="sb-item warn">
          <Icon name="alert" size={13} /> {v.permissions.length} waiting for you
        </span>
      )}
      {v?.status === 'compacting' && (
        <span class="sb-item">
          <Spinner size={11} /> Compacting…
        </span>
      )}
      <span class="sb-spacer" />
      {activeTab && cursor && activeTab.kind === 'file' && (
        <span class="sb-item">
          Ln {cursor.line}, Col {cursor.col} · {cursor.lang}
        </span>
      )}
      {activeTab?.kind === 'file' && activeTab.dirty && <span class="sb-item">● unsaved</span>}
      <span class="sb-actions" role="group" aria-label="Quick actions" data-testid="sb-actions">
        <KeysAction />
        <TerminalAction />
        <RunStatus />
        <PortsStatus />
        {v && <ModeAction mode={v.mode} />}
        {!other && model && <ModelAction name={model.name} free={model.free} input={model.input} output={model.output} compat={model.compat} />}
        {other && otherModel && <OtherModel name={otherModel} />}
      </span>
      {!other && server?.cli && <span class="sb-item muted sb-cli">Claude Code {server.cli}</span>}
    </footer>
  );
}

/** A quick action of the status bar: an icon and a label, a styled tooltip (what it does, its shortcut), aria-label. */
function SbAction(props: { id: string; icon: string; label: string; tip: string; keys?: string; onClick: () => void; pressed?: boolean; class?: string; children?: ComponentChildren }) {
  return (
    <Tip id={props.id} text={props.tip} keys={props.keys}>
      <button
        type="button"
        class={`sb-act${props.class ? ' ' + props.class : ''}`}
        aria-label={props.label}
        aria-describedby={tipId(props.id)}
        aria-keyshortcuts={props.keys ? ariaKeys(props.keys) : undefined}
        aria-pressed={props.pressed}
        onClick={props.onClick}
        data-testid={`sb-${props.id}`}
      >
        <Icon name={props.icon} size={15} />
        <span class="sb-label">{props.children ?? props.label}</span>
      </button>
    </Tip>
  );
}

// The keyboard shortcuts (the empty editor listed some): their dialog, from the status bar, wherever the page is
function KeysAction() {
  return (
    <SbAction id="keys" icon="keyboard" label="Keys" class="sb-opt" keys={keysFor('shortcuts')}
      tip="Keyboard shortcuts: send, stop, the permission modes, the command palette, files and search."
      onClick={() => setDialog('shortcuts')} />
  );
}

function TerminalAction() {
  const open = useSel(store, (s) => lay.shown(s.prefs.layout[deviceNow()], 'terminal'));
  return (
    <SbAction id="terminal" icon="terminal" label="Terminal" class="sb-opt" pressed={open} keys={keysFor('terminal')}
      tip={open ? 'Hide the terminal: the sandbox’s shell, with devos-claude and your workspace' : 'Show the terminal: the sandbox’s shell, with devos-claude and your workspace'}
      onClick={toggleTerminal} />
  );
}

function ModeAction({ mode }: { mode: Mode }) {
  return (
    <SbAction id="mode" icon="shield" label={`Permission mode: ${modeName(mode)}`} class="sb-opt" keys="Shift+Tab · Alt+M"
      tip={`Permission mode: ${modeName(mode)}. Change it: the menu next to Send (Alt+M), or Shift+Tab in the prompt box.`}
      onClick={openModeMenu}>
      {modeName(mode)}
    </SbAction>
  );
}

function OtherModel({ name }: { name: string }) {
  return <span class="sb-item sb-model-other" data-testid="sb-model-other" title={`Model: ${name}`}>{name}</span>;
}

function ModelAction(p: { name: string; free: boolean; input: number | null; output: number | null; compat: Compat }) {
  const price = p.free ? 'free ($0)' : p.input !== null && p.output !== null ? `${perMtok(p.input)} in / ${perMtok(p.output)} out per 1M tokens` : '';
  const how = p.compat === 'works' ? '' : ` ${COMPAT_INFO[p.compat].says}`;
  return (
    <SbAction id="model" icon="model" label={`Model: ${p.name}`} tip={`Model: ${p.name}${price ? ` · ${price}` : ''}.${how} Click to switch: every model Settings › Claude Code › Models lists.`}
      onClick={openModelMenu}>
      {p.name}
    </SbAction>
  );
}

/** "Ports (n)": the servers listening in the sandbox, their previews and the workspace's launch.json entries. */
function PortsStatus() {
  const n = useSel(store, (s) => s.ports.length);
  return (
    <Dropdown
      title={`Ports${n ? ` (${n})` : ''}: servers in the sandbox and their previews`}
      tip={{ id: 'ports', text: `Ports & previews: ${n ? `${n} server${n === 1 ? '' : 's'} listening in the sandbox` : 'no server listens in the sandbox yet'} — open a preview, forward a port, start a launch.json entry`, keys: keysFor('ports') }}
      class="sb-ports sb-actdd"
      panelClass="ports-panel"
      align="right"
      testid="ports-status"
      trigger={
        <>
          <Icon name="port" size={15} /> <span class="sb-label">Ports{n ? ` (${n})` : ''}</span>
        </>
      }
    >
      {(close) => <PortsPanel onDone={close} />}
    </Dropdown>
  );
}

function Toasts() {
  const toasts = useSel(store, (s) => s.toasts);
  return (
    <div class="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={`toast toast-${t.level}${t.said != null ? ' toast-has-said' : ''}`} role={t.level === 'error' ? 'alert' : 'status'} data-testid="toast">
          {t.said != null ? (
            <div class="toast-body">
              <span>{t.text}</span>
              <SandboxSaid words={t.said} />
            </div>
          ) : (
            <span>{t.text}</span>
          )}
          {t.action && (
            <button
              type="button"
              class="btn small toast-action"
              onClick={() => {
                dismissToast(t.id);
                t.action?.run();
              }}
              data-testid="toast-action"
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Dialogs() {
  const dialog = useSel(store, (s) => s.dialog);
  const launchConfirm = useSel(store, (s) => s.launchConfirm);
  const runConfirm = useSel(store, (s) => s.runConfirm);
  const close = () => setDialog(null);
  if (dialog === 'shortcuts') {
    const all = shortcuts();
    const groups = [...new Set(all.map((k) => k.group))];
    return (
      <Dialog title="Keyboard shortcuts" onClose={close} wide testid="shortcuts-dialog">
        <div class="keys-groups">
          {groups.map((g) => (
            <section key={g}>
              <h3>{g}</h3>
              <dl class="keys">
                {all
                  .filter((k) => k.group === g)
                  .map((k) => (
                    <div key={k.what}>
                      <dt>{k.what}</dt>
                      <dd>
                        <kbd>{k.keys}</kbd>
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          ))}
        </div>
      </Dialog>
    );
  }
  if (dialog === 'plugins') return <PluginsDialog onClose={close} />;
  if (dialog === 'mcp') return <McpPanel onClose={close} />;
  if (dialog === 'memory') return <MemoryDialog onClose={close} />;
  if (dialog === 'budget') return <BudgetDialog onClose={close} />;
  if (dialog === 'permissions') return <PermissionsDialog onClose={close} />;
  if (dialog === 'launch') return launchConfirm ? <LaunchConfirm entry={launchConfirm} /> : null;
  if (dialog === 'run-confirm') return runConfirm ? <RunConfirm task={runConfirm} /> : null;
  if (dialog === 'run') {
    return (
      <Dialog title="Run & test" onClose={close} wide testid="run-dialog">
        <RunPanel onDone={close} />
      </Dialog>
    );
  }
  if (dialog === 'ports') {
    return (
      <Dialog title="Ports & previews" onClose={close} testid="ports-dialog">
        <PortsPanel onDone={close} />
      </Dialog>
    );
  }
  return <BypassDialog />;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** Typing in a field (the composer, a search box, the editor): "?" is a character there, not the shortcut sheet. */
function typing(e: Event): boolean {
  const el = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest?.('.cm-editor'));
}

/** Shortcuts that work anywhere on the page. */
function useGlobalKeys() {
  // the palette, search, review and go-to-file keys first (capture): they work in the prompt box and the editor too
  useEffect(() => {
    const cap = (e: KeyboardEvent) => {
      if (store.get().dialog) return;   // (a modal dialog is open: everything else is inert)
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      const k = e.key.toLowerCase();
      let act: (() => void) | null = null;
      if (mod && !e.shiftKey && !e.altKey && k === 'k') act = () => openPalette('all');
      else if (e.ctrlKey && e.shiftKey && !e.altKey && (k === 'p' || e.code === 'KeyP')) act = () => openPalette('all');
      else if (mod && e.shiftKey && !e.altKey && (k === 'p' || e.code === 'KeyP')) act = () => openPalette('all');
      else if (mod && !e.shiftKey && !e.altKey && k === 'p') act = () => openPalette('files');
      else if (mod && e.shiftKey && !e.altKey && (k === 'f' || e.code === 'KeyF')) act = showSearch;
      else if (mod && e.shiftKey && !e.altKey && (k === 'd' || e.code === 'KeyD')) act = openReview;
      else if (mod && e.shiftKey && !e.altKey && (k === 'g' || e.code === 'KeyG')) act = () => showGit();
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    };
    document.addEventListener('keydown', cap, true);
    return () => document.removeEventListener('keydown', cap, true);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // the shortcut sheet: ⌘/ (in the editor it comments a line: CodeMirror took it then) or "?" outside a field
      if (!e.defaultPrevented && ((mod && !e.shiftKey && e.key === '/') || (e.key === '?' && !mod && !e.altKey && !typing(e)))) {
        if (!store.get().dialog && !store.get().palette) {
          e.preventDefault();
          setDialog('shortcuts');
        }
        return;
      }
      if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        toggleTerminal();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyM') {
        // the permission mode menu (the desktop app's ⌘⇧M is the browser's own on macOS)
        e.preventDefault();
        openModeMenu();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyK' && !e.defaultPrevented && !store.get().dialog) {
        // the editor's selected lines into the prompt as @path#L5-10 (on a Mac, Alt+K would type "˚")
        e.preventDefault();
        mentionSelection();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'KeyR' || e.code === 'KeyP') && !store.get().dialog) {
        // the status bar's quick actions: Run & test, Ports & previews (by key position: on a Mac, Alt+letter types a sign)
        e.preventDefault();
        if (e.code === 'KeyR') openRun();
        else openPorts();
      } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleExplorer();
      } else if (mod && e.key.toLowerCase() === 's') {
        // CodeMirror saves itself when it has focus; elsewhere, keep the browser's "save page" away and save the tab
        e.preventDefault();
        saveActiveTab();
      } else if (e.key === 'Escape' && !e.defaultPrevented && store.get().layoutUi.edit && !store.get().dialog && !store.get().palette) {
        // Customize: Escape drops a widget being dragged, else leaves it
        e.preventDefault();
        if (store.get().layoutUi.drag) setDrag(null);
        else setLayoutEdit(false);
      } else if (e.key === 'Escape' && !e.defaultPrevented && document.activeElement === document.body && !store.get().dialog) {
        if (activeView()?.state === 'busy') interrupt();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
}

function useViewportWidth(): number {
  const [w, setW] = useState(innerWidth);
  useEffect(() => {
    const f = () => setW(innerWidth);
    addEventListener('resize', f);
    return () => removeEventListener('resize', f);
  }, []);
  return w;
}

const size = (prop: 'width' | 'height', px: number) => (el: HTMLElement | null) => {
  if (el) el.style[prop] = `${px}px`;
};

// ---------------------------------------------------------------- layouts

/** One widget's body. A tablet opens the editor beside the chat when a file is picked in the explorer or a search. */
function widgetBody(id: WidgetId, device: 'desktop' | 'tablet', terminalOn: boolean): ComponentChildren {
  const opened = device === 'tablet' ? () => revealWidget('editor') : undefined;
  switch (id) {
    case 'explorer': return <FileTree onOpen={opened} />;
    case 'search': return <SearchPanel onOpen={opened} />;
    case 'git': return <GitPanel />;
    case 'sessions': return <ProjectsPanel />;
    case 'editor':
      return (
        <div class="editor">
          <EditorTabs />
          <EditorPanes />
        </div>
      );
    case 'terminal': return <TerminalPanel open={terminalOn} />;
    case 'chat': return <ChatPane />;
    default: return null;
  }
}

/** The label of a dock's splitter: what is in it (the names it had before docks). */
function resizeLabel(layout: lay.DeviceLayout, dock: DockId): string {
  const has = (id: WidgetId) => layout.place[dock].includes(id);
  return has('chat') ? 'Resize chat' : has('explorer') ? 'Resize explorer' : has('terminal') ? 'Resize terminal' : `Resize the ${lay.DOCK_LABEL[dock].toLowerCase()}`;
}

function Desktop() {
  const layout = useSel(store, (s) => s.prefs.layout.desktop);
  const editing = useSel(store, (s) => s.layoutUi.edit);
  const dragging = useSel(store, (s) => s.layoutUi.drag !== null);
  const conn = useSel(store, (s) => s.conn);
  // Chat first: until a file, a diff or a preview opens (and while the terminal is closed) the chat takes the middle —
  // it is where you start — instead of an empty editor; the keys the empty editor listed are the status bar's Keys
  const noTabs = useSel(store, (s) => s.tabs.length === 0);
  const vw = useViewportWidth();
  // (the docks keep at least 320 px for the centre: layout.ts arrange)
  const a = lay.arrange(layout, 'desktop', { vw, noTabs, editing });
  const terminalOn = lay.shown(layout, 'terminal');
  const dock = (id: DockId, hidden?: boolean) => <Dock dock={id} layout={layout} device="desktop" shown={a.shown[id]} hidden={hidden} render={(w) => widgetBody(w, 'desktop', terminalOn)} />;
  // (a status bar that is hidden still comes back while the connection is not open: it is where that is said)
  const status = lay.shown(layout, 'status') || conn !== 'open';
  const width = (px: number | null, fill: boolean) => (el: HTMLElement | null) => {
    if (el) el.style.width = fill || px === null ? '' : `${px}px`;
  };
  return (
    <div class={`app desktop${editing ? ' editing' : ''}${dragging ? ' dragging' : ''}${status ? '' : ' no-status'}`}>
      <TopBar />
      {editing && <WidgetTray device="desktop" />}
      <div class={`main${a.chatFirst ? ' chat-first' : ''}`}>
        {a.left !== null && (
          <>
            <div class={`col-left${a.fill === 'left' ? ' col-fill' : ''}`} ref={width(a.left, a.fill === 'left')}>
              {dock('left')}
            </div>
            {a.fill !== 'left' && (
              <Splitter axis="x" value={a.left} min={lay.dockBounds(layout, 'left')[0]} max={lay.dockBounds(layout, 'left')[1]} onChange={(v) => resizeDock('left', v)} label={resizeLabel(layout, 'left')} testid="split-left" />
            )}
          </>
        )}
        <div class={`col-center${a.fill !== 'center' ? ' hidden' : ''}`}>
          {dock('center', a.bottomFill)}
          {a.bottom !== null && !a.bottomFill && (
            <Splitter axis="y" sign={-1} value={a.bottom} min={lay.BOUNDS.bottom[0]} max={lay.BOUNDS.bottom[1]} onChange={(v) => resizeDock('bottom', v)} label={resizeLabel(layout, 'bottom')} testid="split-bottom" />
          )}
          <div
            class={`col-bottom${a.bottom === null ? ' hidden' : ''}${a.bottomFill ? ' col-fill' : ''}`}
            ref={(el) => { if (el) el.style.height = a.bottomFill ? '' : `${a.bottom ?? layout.docks.bottom.size}px`; }}
          >
            {dock('bottom')}
          </div>
        </div>
        {a.right !== null && (
          <>
            {a.fill !== 'right' && (
              <Splitter axis="x" sign={-1} value={a.right} min={lay.dockBounds(layout, 'right')[0]} max={lay.dockBounds(layout, 'right')[1]} onChange={(v) => resizeDock('right', v)} label={resizeLabel(layout, 'right')} testid="split-right" />
            )}
            <div class={`col-right${a.fill === 'right' ? ' col-fill' : ''}`} ref={width(a.right, a.fill === 'right')}>
              {dock('right')}
            </div>
          </>
        )}
      </div>
      {status && (
        <StatusFrame>
          <StatusBar />
        </StatusFrame>
      )}
    </div>
  );
}

function Tablet() {
  const layout = useSel(store, (s) => s.prefs.layout.tablet);
  const editing = useSel(store, (s) => s.layoutUi.edit);
  const dragging = useSel(store, (s) => s.layoutUi.drag !== null);
  const conn = useSel(store, (s) => s.conn);
  const vw = useViewportWidth();
  const a = lay.arrange(layout, 'tablet', { vw, noTabs: false, editing });
  const terminalOn = lay.shown(layout, 'terminal');
  const dock = (id: DockId) => <Dock key={id} dock={id} layout={layout} device="tablet" shown={a.shown[id]} render={(w) => widgetBody(w, 'tablet', terminalOn)} />;
  const status = lay.shown(layout, 'status') || conn !== 'open';
  const right = a.right ?? layout.docks.right.size;
  return (
    <div class={`app tablet${editing ? ' editing' : ''}${dragging ? ' dragging' : ''}${status ? '' : ' no-status'}`}>
      <TopBar tablet />
      {editing && <WidgetTray device="tablet" />}
      <div class="main">
        <div class="col-center">{dock(a.pane)}</div>
        <Splitter axis="x" sign={-1} value={right} min={lay.BOUNDS.right[0]} max={vw - 300} onChange={(v) => resizeDock('right', v)} label="Resize chat" testid="split-right" />
        <div class="col-right" ref={size('width', right)}>
          {dock('right')}
        </div>
      </div>
      <TerminalPanel drawer open={terminalOn} />
      {status && (
        <StatusFrame>
          <StatusBar />
        </StatusFrame>
      )}
    </div>
  );
}

function PhoneMenu() {
  const term = useSel(store, (s) => terminalUrl(s));
  return (
    <Sheet title="Session" onClose={() => setSheet(null)} testid="phone-menu">
      <div class="phone-menu">
        <div class="pm-row">
          <span class="pm-label">Model</span>
          <ModelPicker />
        </div>
        <div class="pm-row">
          <span class="pm-label">Effort</span>
          <EffortPicker />
        </div>
        <div class="pm-row">
          <span class="pm-label">Cost</span>
          <CostMeter />
        </div>
        <div class="pm-row">
          <span class="pm-label">Context</span>
          <ContextMeter />
        </div>
        <hr />
        <button type="button" class="pm-link" onClick={() => (setSheet(null), void newSession())}>
          <Icon name="plus" /> New session
        </button>
        <button type="button" class="pm-link" onClick={() => setSheet('sessions')} data-testid="phone-menu-projects">
          <Icon name="folder" /> Projects
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), openProjectDialog({ kind: 'new', tab: 'empty' }))} data-testid="phone-menu-new-project">
          <Icon name="plus" /> New project
        </button>
        <button type="button" class="pm-link" onClick={openPaletteFromMenu} data-testid="phone-menu-palette">
          <Icon name="search" /> Command palette
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), openReview())} data-testid="phone-menu-review">
          <Icon name="diff" /> Review changes
        </button>
        <button type="button" class="pm-link" onClick={() => showSearch()} data-testid="phone-menu-search">
          <Icon name="search" /> Search in files
        </button>
        <button type="button" class="pm-link" onClick={() => showGit()} data-testid="phone-menu-git">
          <Icon name="branch" /> Git: changes, commit, log
        </button>
        {term && (
          <a class="pm-link" href={term} target="_blank" rel="noopener noreferrer">
            <Icon name="terminal" /> Open the terminal
          </a>
        )}
        <button type="button" class="pm-link" onClick={() => setSheet('ports')} data-testid="phone-menu-ports">
          <Icon name="port" /> Ports & previews
        </button>
        <button type="button" class="pm-link" onClick={() => openRun()} data-testid="phone-menu-run">
          <Icon name="play" /> Run & test
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), setDialog('mcp'))}>
          <Icon name="server" /> MCP servers
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), setDialog('plugins'))}>
          <Icon name="plug" /> Plugins & marketplaces
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), setDialog('memory'))} data-testid="phone-menu-memory">
          <Icon name="book" /> Memory (CLAUDE.md)
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), openProjectDialog({ kind: 'setup', id: currentProject(store.get()).id }))} data-testid="phone-menu-setup">
          <Icon name="download" /> Bring your setup
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), setDialog('permissions'))} data-testid="phone-menu-permissions">
          <Icon name="shield" /> Permissions
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), setDialog('budget'))} data-testid="phone-menu-budget">
          <Icon name="gauge" /> Budget for this session
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), reloadPlugins())}>
          <Icon name="refresh" /> Reload plugins & skills
        </button>
        <button type="button" class="pm-link" onClick={() => (setSheet(null), exportTranscript())}>
          <Icon name="download" /> Export the conversation (.md)
        </button>
      </div>
    </Sheet>
  );
}

function Phone() {
  const sheet = useSel(store, (s) => s.sheet);
  const tab = useSel(store, (s) => s.tabs.find((t) => t.key === s.activeTab));
  const tabsN = useSel(store, (s) => s.tabs.length);
  const pending = useSel(store, (s) => Object.values(s.views).filter((v) => v.id !== s.active).reduce((n, v) => n + v.permissions.length, 0));
  return (
    <div class="app phone">
      <header class="topbar phone-top" data-testid="topbar">
        <button type="button" class="icon-btn" aria-label="Projects" title="Projects and their sessions" onClick={() => setSheet('sessions')} data-testid="phone-sessions">
          <Icon name="menu" size={20} />
          {pending > 0 && <span class="badge warn dot-badge">{pending}</span>}
        </button>
        <ChatHeaderPhone />
        <PhoneConn />
        <button type="button" class="icon-btn" aria-label="Files" title="Files" onClick={() => setSheet('files')} data-testid="phone-files">
          <Icon name="files" size={20} />
        </button>
        {tabsN > 0 && (
          <button type="button" class="icon-btn" aria-label="Editor" title="Editor" onClick={() => setSheet('editor')}>
            <Icon name="code" size={20} />
          </button>
        )}
        <button type="button" class="icon-btn" aria-label="Session settings" title="Model, mode, cost" onClick={() => setSheet('menu')} data-testid="phone-menu-btn">
          <Icon name="more" size={20} />
        </button>
      </header>
      <ChatPane header={false} />
      {sheet === 'sessions' && (
        <Sheet title="Projects" onClose={() => setSheet(null)} testid="sheet-sessions">
          <ProjectsPanel />
        </Sheet>
      )}
      {sheet === 'files' && (
        <Sheet title="Files" onClose={() => setSheet(null)} testid="sheet-files">
          <FileTree onOpen={() => setSheet('editor')} />
        </Sheet>
      )}
      {sheet === 'editor' && (
        <Sheet title={tab ? basename(tab.path) : 'Editor'} onClose={() => setSheet(null)} testid="sheet-editor">
          <div class="editor">
            <EditorTabs />
            <EditorPanes />
          </div>
        </Sheet>
      )}
      {sheet === 'menu' && <PhoneMenu />}
      {sheet === 'search' && (
        <Sheet title="Search in files" onClose={() => setSheet(null)} testid="sheet-search">
          <SearchPanel />
        </Sheet>
      )}
      {sheet === 'git' && (
        <Sheet title="Git" onClose={() => setSheet(null)} testid="sheet-git">
          <GitPanel />
        </Sheet>
      )}
      {sheet === 'ports' && (
        <Sheet title="Ports & previews" onClose={() => setSheet(null)} testid="sheet-ports">
          <PortsPanel />
        </Sheet>
      )}
      {sheet === 'run' && (
        <Sheet title="Run & test" onClose={() => setSheet(null)} testid="sheet-run">
          <RunPanel />
        </Sheet>
      )}
    </div>
  );
}

/** Phones have no status bar: a dot in the header (and a line when offline). */
function PhoneConn() {
  const conn = useSel(store, (s) => s.conn);
  return (
    <span class={`phone-conn sb-${conn}`} title={conn === 'open' ? 'Connected' : conn === 'connecting' ? 'Connecting…' : 'Offline, retrying'}>
      <span class="sdot" />
      <span class="sr" data-testid="conn">
        {conn === 'open' ? 'Connected' : conn === 'connecting' ? 'Connecting…' : conn === 'locked' ? 'Locked' : 'Offline'}
      </span>
    </span>
  );
}

function ChatHeaderPhone() {
  const v = useSel(store, (s) => activeView(s));
  const model = useSel(store, (s) => modelLabel(s.models?.models, activeView(s)?.model ?? ''));
  const project = useSel(store, (s) => currentProject(s));
  const chip = v ? stateChip(v) : null;
  return (
    <div class="phone-title">
      <button type="button" class="pt-project" onClick={() => setSheet('sessions')} title={`Project: ${project.name} (${project.path})`} data-testid="phone-project">
        <Icon name={project.workspace ? 'files' : 'folder'} size={11} /> {project.name}
      </button>
      <span class="pt-title" title={v?.title || undefined}>{v?.title || (v ? 'New session' : 'Code')}</span>
      {chip && (
        <span class={`state state-${chip.cls}`} data-testid="phone-session-state" data-state={chip.cls} title={`${chip.text}${model ? ` · ${model}` : ''}`}>
          {chip.spin ? <Spinner size={10} /> : <span class="sdot" />}
          {chip.text}
          {model ? ` · ${model}` : ''}
        </span>
      )}
    </div>
  );
}

export function AppShell(): ComponentChildren {
  useGlobalKeys();
  const phone = useMedia('(max-width: 699.98px)');
  const tablet = useMedia('(min-width: 700px) and (max-width: 1099.98px)');
  return (
    <>
      {phone ? <Phone /> : tablet ? <Tablet /> : <Desktop />}
      <Dialogs />
      <ProjectDialogs />
      <CommandPalette />
      <Toasts />
    </>
  );
}
