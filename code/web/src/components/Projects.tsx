// The Projects tab (the side panel's; on a phone the Projects sheet), the top bar's project chip, and the projects'
// dialogs. A project is a folder the sandbox sees — the Workspace, a folder of it, or a folder of this computer added on
// that computer (./stack project; read-only or not) (projects.ts) — and each one lists
// its sessions: the ones open in this page grouped Needs you / Working / Done, as Claude Code's agent view groups them
// (a dot on one that finished while you were elsewhere), then the others it ran (search, resume, fork, rename, open in
// the terminal, Add to project). New project: an empty folder of the workspace (with git init), a clone (the Git panel's
// Clone: its new folder becomes a project), a folder of the workspace, or a folder of this computer (added there, never
// by a path typed here: the dialog says where). A folder of this computer no longer added is listed under "Folders no
// longer added" with its sessions, read only. Names, paths and titles come from the backend and the sandbox: shown as
// text.
import { bulkDeleteHeading, bulkTitles } from '../bulk';
import { openMatches } from '../titles';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSel } from '../store';
import {
  store,
  activate,
  addToProject,
  archiveSessionById,
  bulkArchive,
  bulkDelete,
  askToKeep,
  openPortalGit,
  pushKept,
  refreshKeep,
  keepNextCloneOnLocalGit,
  closeSessionById,
  continueAfterSettings,
  continueHere,
  connectGitRepo,
  deleteSessionById,
  openSessionFolderTerminal,
  sessionLink,
  createProject,
  currentProject,
  newSession,
  noteProjectSettings,
  openGitDialog,
  openInTerminal,
  openProjectDialog,
  openProjectTerminal,
  refreshSessions,
  removeProjectById,
  renameProjectTo,
  renameSessionById,
  resumeSession,
  setProject,
  setProjectTrust,
  showGit,
  toast,
  type NewSessionOptions,
  type ProjectDialog,
  type Problem,
  harnessName,
  goSetup,
} from '../app';
import * as api from '../api';
import { boxShown, newProjectBody } from '../keep';
import { GROUP_LABEL, groupOf, type Group } from '../groups';
import { afterSettingsChoice, needsLook, newProjectFrom, RECHECK_TEXT, rootOk, sessionsByProject, settingsApplied, visibleWs, WORKSPACE_ID, type Project, type SettingsView } from '../projects';
import type { SessionView } from '../session';
import type { Harness, ImportedFrom, SessionInfo } from '../types';
import { ago, label } from '../text';
import { Icon, Spinner } from './icons';
import { SandboxSaid } from './Said';
import { Cmd, Dialog, Dropdown, MenuItem, copyText } from './ui';
import { ExportDialog } from './Export';
import { AddedProjects } from './Added';
import { ImportSheet, Suggestions, TOOL_BADGE, TOOL_LABEL } from './Import';
import { SetupSheet } from './Setup';
import { HandoffDialog } from './Handoff';
import { modelLabel } from './Pickers';
import { SETUP_LINKS } from '../setuplinks';
import { PRODUCT } from '../brand';

function StateDot({ v }: { v: SessionView | undefined }) {
  if (!v) return null;
  if (v.permissions.length)
    return (
      <span class="badge warn" title="Waiting for you: a permission, a question or a plan">
        {v.permissions.length}
      </span>
    );
  if (v.state === 'busy' || v.state === 'starting') return <Spinner size={12} />;
  if (v.state === 'error') return <span class="sdot err" title="error" />;
  if (v.unseen) return <span class="sdot unseen" title="Finished while you were elsewhere" data-testid="session-unseen" />;
  if (v.state === 'closed' || v.state === 'ended') return <span class="sdot" title="Closed: a prompt resumes it" />;
  return <span class="sdot live" title="open" />;
}

// who answered in a session, as its row says it (Claude Code on Bedrock: nothing)
export const HARNESS_BADGE: Record<Harness, string> = { bedrock: '', claude: 'Plan', codex: 'Codex', copilot: 'Copilot', cursor: 'Cursor', grok: 'Grok', gemini: 'Gemini' };

function Row(props: { id: string; title: string; sub: string; view?: SessionView; active: boolean; picking: boolean; picked: boolean; onPick: (on: boolean) => void;
  gone?: boolean; imported?: ImportedFrom | null; continueTo?: { id: string; name: string } | null; harness?: Harness; archived?: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const [val, setVal] = useState(props.title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renaming) input.current?.select();
  }, [renaming]);
  const open = props.view && props.view.state !== 'closed';
  const busy = props.view?.state === 'busy' || props.view?.state === 'starting';
  return (
    <li class={`sess${props.active ? ' active' : ''}${props.view?.unseen ? ' unseen' : ''}`} data-testid="session-row" data-session={props.id} data-ctx={props.gone ? undefined : ''}>
      {props.picking && (
        <input type="checkbox" class="sess-pick" checked={props.picked} aria-label={`Select ${props.title || 'this session'}`}
          onChange={(e) => props.onPick((e.currentTarget as HTMLInputElement).checked)} data-testid="session-pick" />
      )}
      {renaming ? (
        <form
          class="sess-rename"
          onSubmit={(e) => {
            e.preventDefault();
            setRenaming(false);
            void renameSessionById(props.id, val);
          }}
        >
          <input
            ref={input}
            value={val}
            maxLength={200}
            aria-label="Session name"
            onInput={(e) => setVal((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)}
            onBlur={() => setRenaming(false)}
          />
        </form>
      ) : (
        <button type="button" class="sess-main" onClick={() => (props.picking ? props.onPick(!props.picked) : void (open ? activate(props.id) : resumeSession(props.id)))}
          title={props.gone ? 'Show this session (read only: its folder is no longer added)' : open ? 'Show this session' : 'Resume this session'}>
          <span class="sess-title" title={props.title || undefined}>
            {props.harness && props.harness !== 'bedrock' && (
              <span class="imp-badge plan" title={props.harness === 'claude' ? 'Claude on your plan' : `${HARNESS_BADGE[props.harness]} on your plan`} data-testid="session-harness">
                {HARNESS_BADGE[props.harness]}
              </span>
            )}
            {props.imported && (
              <span class="imp-badge" title={`Copied from ${TOOL_LABEL[props.imported.tool]} on the computer running ${PRODUCT}${props.imported.forked ? ' (as a new session)' : ''}`}
                data-testid="session-imported">{TOOL_BADGE[props.imported.tool]}</span>
            )}
            {props.title || 'Untitled session'}
          </span>
          <span class="sess-sub">{props.sub}</span>
        </button>
      )}
      <span class="sess-state">
        <StateDot v={props.view} />
      </span>
      {props.gone ? null : (
      <Dropdown title="Session actions" class="sess-more" align="right" trigger={<Icon name="more" />} testid="session-menu" ctx>
        {(close) => (
          <>
            <MenuItem icon="play" onSelect={() => (close(), void (open ? activate(props.id) : resumeSession(props.id)))} testid="session-open">
              {open ? 'Show' : 'Resume'}
            </MenuItem>
            <MenuItem icon="external" onSelect={() => (close(), void window.open(sessionLink(props.id), '_blank', 'noopener,noreferrer'))} testid="session-new-tab">
              Open in a new tab
            </MenuItem>
            <MenuItem icon="pencil" onSelect={() => (close(), setVal(props.title), setRenaming(true))} testid="session-rename">
              Rename
            </MenuItem>
            <MenuItem icon="fork" onSelect={() => (close(), void resumeSession(props.id, true))} testid="session-fork">
              Fork (new session from here)
            </MenuItem>
            <MenuItem icon="folder" onSelect={() => (close(), openProjectDialog({ kind: 'file', ids: [props.id] }))} testid="session-add-to-project">
              Add to project…
            </MenuItem>
            {props.continueTo && (
              <MenuItem icon="fork" disabled={busy} onSelect={() => (close(), void continueHere(props.id, props.continueTo?.id ?? ''))} testid="session-continue-here">
                Continue in {props.continueTo.name} (a new session in its folder)
              </MenuItem>
            )}
            <MenuItem icon="terminal" onSelect={() => (close(), void openSessionFolderTerminal(props.id))} testid="session-folder-terminal">
              Open its folder in a terminal
            </MenuItem>
            <MenuItem icon="terminal" disabled={busy} onSelect={() => (close(), void openInTerminal(props.id))} testid="session-to-terminal">
              {busy ? 'Open in the terminal (once this turn ends)' : 'Open in the terminal'}
            </MenuItem>
            <MenuItem icon="link" onSelect={() => (close(), void copyText(sessionLink(props.id)).then((ok) => toast(ok ? 'Link copied.' : 'Could not copy the link.', ok ? 'ok' : 'error')))} testid="session-copy-link">
              Copy link
            </MenuItem>
            <MenuItem icon="archive" disabled={busy && !props.archived} onSelect={() => (close(), void archiveSessionById(props.id, !props.archived))} testid="session-archive">
              {props.archived ? 'Unarchive' : busy ? 'Archive (once this turn ends)' : 'Archive'}
            </MenuItem>
            {open && (
              <MenuItem icon="stop" onSelect={() => (close(), void closeSessionById(props.id))} testid="session-close">
                Close (stops its process; the transcript stays)
              </MenuItem>
            )}
            <MenuItem icon="trash" danger disabled={busy} onSelect={() => (close(), openProjectDialog({ kind: 'delete-session', id: props.id, title: props.title }))} testid="session-delete">
              {busy ? 'Delete… (once this turn ends)' : 'Delete…'}
            </MenuItem>
          </>
        )}
      </Dropdown>
      )}
    </li>
  );
}

/** What a project's folder is, said in a few words (the sandbox's word: shown, never acted on). */
function folderNote(p: Project): string {
  return p.folder === 'missing' ? 'its folder is not there' : p.folder === 'link' ? 'its folder is a link' : p.folder === 'other' ? 'not a folder'
    : p.folder === 'unmounted' ? 'the sandbox sees it once it restarts' : '';
}
/** A project's icon: the Workspace, a folder of it, or a folder of this computer. */
const iconOf = (p: Project): string => (p.workspace ? 'files' : p.host ? 'monitor' : 'folder');
/** Where a project's folder is, said for a hint: its path in the sandbox, and for a folder of this computer what it is. */
function whereOf(p: Project): string {
  if (!p.host) return p.path;
  return `${p.path} — a folder of this computer${p.readOnly ? ', read-only' : ''}${p.hidden ? ' (its path on the computer kept out of what Claude Code sends the model; programs in the sandbox can still find it)' : ''}`;
}
/** What the running sandbox does not have yet as listed (./stack's word), said until it restarts. */
function pendingNote(p: Project): string {
  if (p.leaving) return 'Removed, but still in the sandbox until it restarts: until then Claude can still read and change it.';
  return p.pending === 'ro' ? 'Read-only once the sandbox restarts: until then Claude can still change it (this page already changes nothing there).'
    : p.pending === 'rw' ? 'Read-write once the sandbox restarts: read-only there until then.'
      : '';
}
// a name ./stack gives a folder (folders.tsv): one a command line can carry as it is
const STACK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Settings › Claude Code › Project folders on the portal (a new tab), when this page knows the portal. */
const foldersLink = (portal: string | null): string | null => (portal ? `${portal.replace(/\/+$/, '')}/#settings/+project-folders` : null);

/** A project's menus and the built-in git server: kept, Push now (everything that moved) and Open in Git; not kept,
 *  Keep on your local git server… (the Git panel's offer). Its standing is asked again as the menu opens. */
function KeepItems({ id, close, testid }: { id: string; close: () => void; testid: string }) {
  const k = useSel(store, (s) => s.keep.views[id] ?? null);
  const busy = useSel(store, (s) => s.keep.busy !== null);
  useEffect(() => void refreshKeep(id), [id]);
  if (k?.state === 'kept' && k.repo)
    return (
      <>
        <MenuItem icon="upload" disabled={busy} onSelect={() => (close(), void pushKept(id))} testid={`${testid}-push`}>
          Push to your local git server now
        </MenuItem>
        <MenuItem icon="external" onSelect={() => (close(), openPortalGit(k.repo))} testid={`${testid}-open`}>
          Open {label(k.repo, 80)} in Git
        </MenuItem>
      </>
    );
  return (
    <MenuItem icon="server" onSelect={() => (close(), void askToKeep(id))} testid={testid}>
      Keep on your local git server…
    </MenuItem>
  );
}

/** A project's ⋯ menu: New session, a terminal in its folder, Connect a git repository, Rename, Remove from Code. */
function ProjectMenu({ p, onRename }: { p: Project; onRename: () => void }) {
  if (p.gone)
    return (
      <Dropdown title={`${p.name}: actions`} class="sess-more proj-more" align="right" trigger={<Icon name="more" />} testid="project-menu" ctx>
        {(close) => (
          <MenuItem icon="trash" onSelect={() => (close(), openProjectDialog({ kind: 'remove', id: p.id }))} testid="project-menu-remove">
            Forget this folder…
          </MenuItem>
        )}
      </Dropdown>
    );
  return (
    <Dropdown title={`${p.name}: actions`} class="sess-more proj-more" align="right" trigger={<Icon name="more" />} testid="project-menu" ctx>
      {(close) => (
        <>
          <MenuItem icon="folder" onSelect={() => (close(), setProject(p.id))} testid="project-menu-open">
            Open (show its files, Git and sessions)
          </MenuItem>
          <MenuItem icon="plus" onSelect={() => (close(), void newSession({ project: p.id }))} testid="project-menu-new-session">
            New session
          </MenuItem>
          <MenuItem icon="terminal" onSelect={() => (close(), void openProjectTerminal(p.id))} testid="project-menu-terminal">
            Open a terminal here
          </MenuItem>
          <MenuItem icon="copy" onSelect={() => (close(), void copyText(p.path).then((ok) => toast(ok ? 'Path copied.' : 'Could not copy the path.', ok ? 'ok' : 'error')))} testid="project-menu-copy-path">
            Copy path
          </MenuItem>
          <MenuItem icon="upload" onSelect={() => (close(), openProjectDialog({ kind: 'export', id: p.id }))} testid="project-menu-export">
            Export to Files…
          </MenuItem>
          {/* (a read-only folder: where that is changed — setuplinks.ts) */}
          <MenuItem icon="branch" setup={p.readOnly ? 'folder-read-only' : undefined} testid="project-menu-git"
            onSelect={() => (close(), p.readOnly ? goSetup('folder-read-only') : void connectGitRepo(p.id))}>
            {p.readOnly ? 'Connect a git repository — read-only folder: Settings › Claude Code › Project folders' : 'Connect a git repository'}
          </MenuItem>
          {!p.readOnly && <KeepItems id={p.id} close={close} testid="project-menu-keep" />}
          <MenuItem icon="shield" onSelect={() => (close(), openProjectDialog({ kind: 'settings', id: p.id }))} testid="project-menu-settings">
            Claude Code settings…
          </MenuItem>
          {p.host && (
            <MenuItem icon="download" onSelect={() => (close(), openProjectDialog({ kind: 'import', id: p.id }))} testid="project-menu-import">
              Import sessions from this computer…
            </MenuItem>
          )}
          <MenuItem icon="download" onSelect={() => (close(), openProjectDialog({ kind: 'setup', id: p.id }))} testid="project-menu-setup">
            Bring your setup…
          </MenuItem>
          {p.host && (
            <MenuItem icon="trash" danger onSelect={() => (close(), openProjectDialog({ kind: 'remove', id: p.id }))} testid="project-menu-remove">
              Remove folder from Code…
            </MenuItem>
          )}
          {!p.workspace && !p.host && (
            <>
              <MenuItem icon="pencil" onSelect={() => (close(), onRename())} testid="project-menu-rename">
                Rename
              </MenuItem>
              <MenuItem icon="trash" danger onSelect={() => (close(), openProjectDialog({ kind: 'remove', id: p.id }))} testid="project-menu-remove">
                Remove from Code…
              </MenuItem>
            </>
          )}
        </>
      )}
    </Dropdown>
  );
}

export function ProjectsPanel() {
  const projects = useSel(store, (s) => s.projects);
  const current = useSel(store, (s) => s.project);
  const sessions = useSel(store, (s) => s.sessions);
  const views = useSel(store, (s) => s.views);
  const where = useSel(store, (s) => s.where);
  const active = useSel(store, (s) => s.active);
  const loading = useSel(store, (s) => s.sessionsLoading);
  const listedFor = useSel(store, (s) => s.sessionsQuery);
  const error = useSel(store, (s) => s.sessionsError);
  const projectsError = useSel(store, (s) => s.projectsError);
  const projectsSaid = useSel(store, (s) => s.projectsSaid ?? null);
  const opening = useSel(store, (s) => s.opening);
  const models = useSel(store, (s) => s.models?.models);
  const [q, setQ] = useState(store.get().sessionsQuery);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [acting, setActing] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [archShown, setArchShown] = useState<Record<string, boolean>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const by = useMemo(() => sessionsByProject(projects, Object.keys(views), sessions, where), [projects, views, sessions, where]);
  const info = useMemo(() => new Map(sessions.map((x) => [x.id, x])), [sessions]);
  // a title Claude Code gave the session (or you: Rename) over the first prompt the page saw
  const titleOf = (id: string, v: SessionView) => {
    const x = info.get(id);
    const listed = x?.title && x.title !== x.firstPrompt ? x.title : '';
    return label(listed || v.title || x?.title || x?.firstPrompt, 200);
  };
  const subOf = (v: SessionView) => [v.permissions.length ? 'waiting for you' : v.state === 'busy' ? 'working' : v.state === 'starting' ? 'starting' : v.unseen ? 'done — new' : v.state,
    modelLabel(models, v.model)].filter(Boolean).join(' · ');
  const isOpen = (p: Project) => expanded[p.id] ?? (!p.gone && (p.id === current || by[p.id].open.some((id) => groupOf(views[id]) !== 'done')));
  // a bulk action, once at a time: select mode ends when it changed something (the list then shows it); when it changed
  // nothing, the selection stays, to try again
  const act = async (run: () => Promise<number>) => {
    if (acting) return;
    setActing(true);
    try {
      if ((await run()) > 0) { setPicking(false); setPicked([]); }
    } finally {
      setActing(false);
    }
  };
  const pick = (id: string, on: boolean) => setPicked((x) => (on ? [...new Set([...x, id])] : x.filter((y) => y !== id)));
  // (a session shown in a project whose folder does not hold its own: Continue in that project forks it there)
  const continueTo = (id: string, p: Project) => {
    const cwd = where[id]?.cwd ?? info.get(id)?.cwd;
    return !p.gone && cwd && cwd !== p.path && !cwd.startsWith(`${p.path}/`) ? { id: p.id, name: label(p.name, 60) } : null;
  };
  // the rows listed in this render (a search or a folded group hides the others): the bar acts on the selected ones of
  // these only — a session selected and then hidden is not archived or deleted unseen
  const listed = new Set<string>();
  const row = (id: string, title: string, sub: string, v?: SessionView, gone = false, p?: Project) => (
    listed.add(id),
    <Row key={id} id={id} view={v} active={id === active} title={title} sub={sub} picking={picking && !gone} picked={picked.includes(id)} onPick={(on) => pick(id, on)}
      gone={gone} archived={info.get(id)?.archived === true} imported={info.get(id)?.imported ?? null} continueTo={p && !gone ? continueTo(id, p) : null} harness={v?.harness ?? info.get(id)?.harness} />
  );
  const live = projects.filter((p) => !p.gone);
  const gone = projects.filter((p) => p.gone);
  // one project with its sessions (one no longer added: its sessions only, read only — nothing starts there)
  const section = (p: Project) => {
    const mine = by[p.id];
    const groups: Record<Group, string[]> = { needs: [], working: [], done: [] };
    for (const id of mine.open) if (openMatches(titleOf(id, views[id]), q, listedFor, info.has(id))) groups[groupOf(views[id])].push(id);
    const needs = mine.open.filter((id) => views[id].permissions.length > 0).length;
    const open = isOpen(p);
    const note = folderNote(p);
    const head = (
      <>
        <Icon name={iconOf(p)} size={14} />
        <span class="proj-title">{p.name}</span>
        {(p.workspace || p.host || p.root !== p.name) && <span class="proj-path">{p.workspace ? '/workspace' : p.root}</span>}
      </>
    );
    return (
      <section key={p.id} class={`proj${p.id === current ? ' current' : ''}${p.gone ? ' gone' : ''}`} data-testid="project" data-project={p.id}
        data-host={p.host ? (p.readOnly ? 'ro' : 'rw') : undefined}>
        <div class="proj-head" data-ctx="">
          <button type="button" class="proj-toggle icon-btn tiny" aria-expanded={open} aria-label={open ? `Fold ${p.name}` : `Unfold ${p.name}`}
            onClick={() => setExpanded((x) => ({ ...x, [p.id]: !open }))} data-testid="project-toggle">
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
          </button>
          {p.gone ? (
            <span class="proj-name" title={`${p.path}: a folder of this computer no longer added — its sessions, read only`} data-testid="project-show">
              {head}
            </span>
          ) : renaming === p.id ? (
            <form class="proj-rename" onSubmit={(e) => { e.preventDefault(); setRenaming(null); if (newName.trim()) void renameProjectTo(p.id, newName); }}>
              <input value={newName} maxLength={80} aria-label="Project name" ref={(el) => { if (el && document.activeElement !== el) el.focus(); }}
                onInput={(e) => setNewName((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
                onBlur={() => setRenaming(null)} data-testid="project-rename-input" />
            </form>
          ) : (
            <button type="button" class="proj-name" title={`${whereOf(p)}${note ? ` — ${note}` : ''}: show this project (its files, Git, Review, Run & test; new sessions start here)`}
              onClick={() => { setProject(p.id); setExpanded((x) => ({ ...x, [p.id]: true })); }} data-testid="project-show">
              {head}
            </button>
          )}
          {p.readOnly && !p.gone && (
            <span class={`proj-ro${p.pending === 'ro' ? ' pending' : ''}`} data-testid="project-read-only"
              title={p.pending === 'ro' ? 'Listed read-only: the sandbox applies it when it restarts — until then Claude can still change it; this page already changes nothing there'
                : 'Read-only: Claude, the commands it runs and this page change nothing in it'}>
              {p.pending === 'ro' ? 'read-only (pending)' : 'read-only'}
            </span>
          )}
          {p.git && !p.gone && <span class="proj-tag" title="A git repository"><Icon name="branch" size={12} /></span>}
          {note && !p.gone && <span class="proj-tag warn-text" title={note} data-testid="project-folder-note"><Icon name="alert" size={12} /></span>}
          {!p.gone && !settingsApplied(p.settings) && (
            <button type="button" class="proj-tag proj-settings warn-text" onClick={() => openProjectDialog({ kind: 'settings', id: p.id })}
              title={p.settings === 'recheck' ? `Its own Claude Code settings are not applied: ${RECHECK_TEXT}` : 'Its own Claude Code settings are not applied: review them'}
              aria-label={`${p.name}: its own Claude Code settings are not applied — ${p.settings === 'recheck' ? RECHECK_TEXT : 'review them'}`}
              data-testid="project-settings-flag">
              <Icon name="shield" size={12} />
            </button>
          )}
          {needs > 0 && <span class="badge warn" title="Sessions waiting for you">{needs}</span>}
          <ProjectMenu p={p} onRename={() => { setNewName(p.name); setRenaming(p.id); }} />
        </div>
        {open && (
          <div class="proj-body">
            {pendingNote(p) && (
              <div class="side-note small warn-text" data-testid="project-pending">{pendingNote(p)}</div>
            )}
            {p.folder === 'unmounted' && !p.gone && (
              <div class="side-note small" data-testid="project-unmounted">Added on this computer: the sandbox sees it once it restarts (as chosen there: now, or when no turn runs).</div>
            )}
            {(['needs', 'working', 'done'] as Group[]).map((g) =>
              groups[g].length > 0 ? (
                <div key={g} class={`sess-group sess-group-${g}`} data-testid={`session-group-${g}`}>
                  <div class="group-head">
                    {GROUP_LABEL[g]}
                    {g === 'needs' && <span class="badge warn">{groups[g].length}</span>}
                  </div>
                  <ul class="sess-list">{groups[g].map((id) => row(id, titleOf(id, views[id]), subOf(views[id]), views[id], p.gone, p))}</ul>
                </div>
              ) : null,
            )}
            {mine.recent.length > 0 && (
              <>
                <div class="group-head">
                  Recent {loading && <Spinner size={11} />}
                  <button type="button" class="icon-btn tiny" title="Refresh" aria-label="Refresh sessions" onClick={() => void refreshSessions()}>
                    <Icon name="refresh" size={13} />
                  </button>
                </div>
                <ul class="sess-list">
                  {mine.recent.map((x: SessionInfo) => row(x.id, x.title || x.firstPrompt, [ago(x.modified), x.branch].filter(Boolean).join(' · '), undefined, p.gone, p))}
                </ul>
              </>
            )}
            {mine.archived.length > 0 && (
              <>
                <button type="button" class="group-head group-fold" aria-expanded={!!archShown[p.id]} onClick={() => setArchShown((x) => ({ ...x, [p.id]: !x[p.id] }))} data-testid="archived-toggle">
                  <Icon name={archShown[p.id] ? 'chevronDown' : 'chevronRight'} size={12} /> Archived ({mine.archived.length})
                </button>
                {archShown[p.id] && (
                  <ul class="sess-list" data-testid="archived-list">
                    {mine.archived.map((x: SessionInfo) => row(x.id, x.title || x.firstPrompt, [ago(x.modified), x.branch].filter(Boolean).join(' · '), undefined, p.gone, p))}
                  </ul>
                )}
              </>
            )}
            {!mine.open.length && !mine.recent.length && !mine.archived.length && (
              <div class="side-note">{q ? 'No sessions match.' : loading ? 'Loading…' : 'No sessions here yet.'}</div>
            )}
            {p.gone ? (
              <div class="side-note small" data-testid="project-gone-note">
                Read only: add {p.path} again on this computer (<button type="button" class="linkish setup-link" data-setup="folder-read-only" data-testid="project-gone-setup"
                aria-label={`Go to ${SETUP_LINKS['folder-read-only'].where}`} onClick={() => goSetup('folder-read-only')}>{SETUP_LINKS['folder-read-only'].where}</button>, or ./stack project add) to go on with these sessions.
              </div>
            ) : (
              <>
                <button type="button" class="proj-new linkish" disabled={opening} onClick={() => void newSession({ project: p.id })} data-testid="project-new-session">
                  <Icon name="plus" size={13} /> New session
                </button>
                {p.host && (
                  <button type="button" class="proj-new linkish" onClick={() => openProjectDialog({ kind: 'import', id: p.id })} data-testid="project-import">
                    <Icon name="download" size={13} /> Import sessions from this computer…
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </section>
    );
  };

  return (
    <div class="sessions projects" data-testid="sessions">
      <div class="side-tools">
        <label class="search">
          <Icon name="search" size={14} />
          <input
            type="search"
            placeholder="Search sessions"
            value={q}
            aria-label="Search sessions"
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              setQ(v);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => void refreshSessions(v), 250);
            }}
          />
        </label>
        <button type="button" class={`icon-btn${picking ? ' on' : ''}`} title={picking ? 'Done selecting' : 'Select sessions (to add them to a project, archive or delete them)'} aria-pressed={picking}
          onClick={() => (setPicking(!picking), setPicked([]))} data-testid="sessions-select">
          <Icon name="check" size={15} />
        </button>
        <button type="button" class="btn primary small" disabled={opening} onClick={() => void newSession()} title={`A new session in ${label(currentProject().name, 80)}`} data-testid="new-session">
          <Icon name="plus" size={14} /> New
        </button>
      </div>
      <div class="sess-scroll">
        {projectsError && (
          <div class="side-note err">
            Projects: {label(projectsError, 200)}
            {projectsSaid && <SandboxSaid words={projectsSaid} compact />}
          </div>
        )}
        {live.map((p) => section(p))}
        {gone.length > 0 && (
          <div class="proj-gone" data-testid="projects-gone">
            <div class="group-head" title="Folders of this computer removed from the sandbox: their sessions, read only (add the folder again to go on with them)">
              Folders no longer added
            </div>
            {gone.map((p) => section(p))}
          </div>
        )}
        {error && <div class="side-note err">{error}</div>}
        <AddedProjects />
        <button type="button" class="proj-add" onClick={() => openProjectDialog({ kind: 'new', tab: 'empty' })} data-testid="new-project">
          <Icon name="plus" size={14} /> New project
        </button>
        <Suggestions />
      </div>
      {/* (the selected sessions that are listed: worked out here, below the list, whose rows are listed by now) */}
      {picking && ((sel: string[]) => (
        <div class="proj-pickbar" data-testid="sessions-picked">
          <span class="muted small">{sel.length} selected</span>
          <button type="button" class="btn small primary" disabled={acting || !sel.length} onClick={() => openProjectDialog({ kind: 'file', ids: sel })} data-testid="sessions-add-to-project">
            Add to project…
          </button>
          {(!sel.length || sel.some((id) => !info.get(id)?.archived)) && (
            <button type="button" class="btn small" disabled={acting || !sel.length} onClick={() => void act(() => bulkArchive(sel.filter((id) => !info.get(id)?.archived), true))} data-testid="sessions-archive">
              Archive
            </button>
          )}
          {sel.some((id) => info.get(id)?.archived) && (
            <button type="button" class="btn small" disabled={acting} onClick={() => void act(() => bulkArchive(sel.filter((id) => info.get(id)?.archived), false))} data-testid="sessions-unarchive">
              Unarchive
            </button>
          )}
          <button type="button" class="btn small danger" disabled={acting || !sel.length} onClick={() => openProjectDialog({ kind: 'delete-sessions', ids: sel, titles: sel.map((id) => titleOf(id, views[id] ?? ({} as SessionView))), done: () => (setPicking(false), setPicked([])) })} data-testid="sessions-delete">
            Delete…
          </button>
          <button type="button" class="btn small ghost" onClick={() => (setPicking(false), setPicked([]))}>
            Cancel
          </button>
        </div>
      ))(picked.filter((id) => listed.has(id)))}
    </div>
  );
}

/** The top bar's project chip: the project shown (its name, folder, branch) and the others to switch to. */
export function ProjectChip({ compact = false }: { compact?: boolean }) {
  const p = useSel(store, (s) => currentProject(s));
  const projects = useSel(store, (s) => s.projects);
  const status = useSel(store, (s) => (s.git.status?.repo && s.git.repo === currentProject(s).root ? s.git.status : null));
  const branch = status ? (status.detached ? 'detached' : status.branch) : null;
  return (
    <Dropdown
      title={`Project: ${p.name} (${p.path})`}
      class="proj-chip-dd"
      triggerClass="proj-chip"
      testid="project-chip"
      trigger={
        <>
          <Icon name={iconOf(p)} size={14} />
          <span class="proj-chip-name" data-testid="project-chip-name">{p.name}</span>
          {!compact && !p.workspace && <span class="proj-chip-path">{p.path}</span>}
          {branch && (
            <span class="proj-chip-branch" data-testid="project-chip-branch">
              <Icon name="branch" size={12} /> {label(branch, 40)}
              {status?.ahead ? ` ↑${status.ahead}` : ''}
              {status?.behind ? ` ↓${status.behind}` : ''}
            </span>
          )}
          <Icon name="chevronDown" size={12} />
        </>
      }
    >
      {(close) => (
        <>
          <div class="panel-head">Projects</div>
          {projects.filter((x) => !x.gone).map((x) => (
            <MenuItem key={x.id} checked={x.id === p.id} icon={iconOf(x)} hint={x.workspace ? '/workspace' : x.host || x.root !== x.name ? x.root : undefined}
              onSelect={() => (close(), setProject(x.id))} testid="project-chip-item">
              {x.name}
            </MenuItem>
          ))}
          <div class="dd-sep" role="separator" />
          <MenuItem icon="plus" onSelect={() => (close(), openProjectDialog({ kind: 'new', tab: 'empty' }))} testid="project-chip-new">
            New project…
          </MenuItem>
          <MenuItem icon="branch" onSelect={() => (close(), void connectGitRepo(p.id))}>
            Connect a git repository
          </MenuItem>
          {!p.readOnly && <KeepItems id={p.id} close={close} testid="project-chip-keep" />}
          <MenuItem icon="terminal" onSelect={() => (close(), void openProjectTerminal(p.id))}>
            Open a terminal here
          </MenuItem>
          <MenuItem icon="upload" onSelect={() => (close(), openProjectDialog({ kind: 'export', id: p.id }))} testid="project-chip-export">
            Export to Files…
          </MenuItem>
        </>
      )}
    </Dropdown>
  );
}

// ---------------------------------------------------------------- dialogs

export function ProjectDialogs() {
  const d = useSel(store, (s) => s.projectDialog);
  if (!d) return null;
  const close = () => openProjectDialog(null);
  if (d.kind === 'new') return <NewProjectDialog tab={d.tab} add={d.add} folder={d.folder} onClose={close} />;
  if (d.kind === 'remove') return <RemoveProjectDialog id={d.id} onClose={close} />;
  if (d.kind === 'delete-sessions') return <DeleteSessionsDialog ids={d.ids} titles={d.titles} done={d.done} onClose={close} />;
  if (d.kind === 'delete-session') return <DeleteSessionDialog id={d.id} title={d.title} onClose={close} />;
  if (d.kind === 'export') return <ExportDialog id={d.id} onClose={close} />;
  if (d.kind === 'settings') return <SettingsDialog id={d.id} start={d.start} account={d.account} onClose={close} />;
  if (d.kind === 'import') return <ImportSheet id={d.id} onClose={close} />;
  if (d.kind === 'setup') return <SetupSheet project={d.id} tool={d.tool ?? null} onClose={close} />;
  if (d.kind === 'handoff') return <HandoffDialog chat={d.chat} note={d.note} id={d.id} onClose={close} />;
  return <FileDialog ids={d.ids} onClose={close} />;
}

/** New project: an empty folder of the workspace (and git init), a clone, or a folder of the workspace. */
/** New project; add: the sessions Add to project picked, added to it once it is made (an empty folder or one of the
 *  workspace: the two made here at once), folder: the one offered first (the folder they work in). */
function NewProjectDialog({ tab, add = [], folder: first = '', onClose }: { tab: Extract<ProjectDialog, { kind: 'new' }>['tab']; add?: string[]; folder?: string; onClose: () => void }) {
  const projects = useSel(store, (s) => s.projects);
  const portal = useSel(store, (s) => s.server?.portalOrigin ?? null);
  const [kind, setKind] = useState(tab);
  const [name, setName] = useState('');
  const [git, setGit] = useState(true);
  // "Keep it on your local git server": asked once, here, when the built-in server is there (null: not known yet); on by default
  const [available, setAvailable] = useState<boolean | null>(null);
  const [keep, setKeep] = useState(true);
  const [folder, setFolder] = useState(first);
  const [folders, setFolders] = useState<string[] | null>(null);
  const [err, setErr] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  // the folders of the workspace that could be projects: its top-level ones and the repositories two levels down
  useEffect(() => {
    let gone = false;
    void (async () => {
      const out = new Set<string>();
      try {
        for (const e of (await api.fsList('')).entries) if (e.type === 'dir' && rootOk(e.name)) out.add(e.name);
      } catch {
        /* none listed */
      }
      try {
        for (const r of await api.getGitRepos(WORKSPACE_ID)) if (rootOk(r)) out.add(r);
      } catch {
        /* none listed */
      }
      if (first && rootOk(first)) out.add(first);
      if (!gone) setFolders([...out].sort((a, b) => a.localeCompare(b)));
    })();
    return () => {
      gone = true;
    };
  }, []);
  useEffect(() => {
    let gone = false;
    void api.getProjectKeep(WORKSPACE_ID).then((k) => !gone && setAvailable(k.available), () => !gone && setAvailable(false));
    return () => {
      gone = true;
    };
  }, []);
  const taken = new Set(projects.map((p) => p.root));
  const choices = (folders ?? []).filter((f) => !taken.has(f));
  const target = kind === 'empty' ? name.trim() : folder;
  const valid = kind === 'clone' || (kind !== 'computer' && rootOk(target) && !taken.has(target));
  const go = async () => {
    setErr(null);
    if (kind === 'clone') {
      // the Git panel's Clone (its plan shown first; the new folder becomes a project)
      keepNextCloneOnLocalGit(boxShown(available, kind) && keep);
      onClose();
      showGit();
      openGitDialog('clone');
      return;
    }
    setBusy(true);
    const e = await createProject(newProjectBody(kind === 'empty' ? 'empty' : 'folder', target, { git, keep: boxShown(available, kind) && keep }), add);
    setBusy(false);
    if (e) setErr(e);
    else onClose();
  };
  return (
    <Dialog title={!add.length ? 'New project' : add.length === 1 ? 'New project for the session' : `New project for ${add.length} sessions`} onClose={onClose} testid="new-project-dialog">
      {add.length > 0 && (
        <p class="muted small" data-testid="new-project-adds">
          {add.length === 1 ? 'The session is listed in it' : `The ${add.length} sessions are listed in it`} once it is made; each still runs in its own folder.
        </p>
      )}
      <div class="np" role="radiogroup" aria-label="What the project starts from">
        <label class={`np-opt${kind === 'empty' ? ' on' : ''}`}>
          <input type="radio" name="np-kind" checked={kind === 'empty'} onChange={() => setKind('empty')} data-testid="new-project-empty" />
          <span class="np-body">
            <span class="np-title">An empty folder in the workspace</span>
            {kind === 'empty' && (
              <span class="gitr-form np-fields">
                <label class="wide">
                  Its name (a new folder of the workspace)
                  <input type="text" value={name} maxLength={160} placeholder="my-app" spellcheck={false} autocomplete="off"
                    onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && valid && !busy && void go()} data-testid="new-project-name" />
                </label>
                <label class="gitr-check wide">
                  <input type="checkbox" checked={git || (available === true && keep)} disabled={available === true && keep}
                    onChange={(e) => setGit((e.currentTarget as HTMLInputElement).checked)} data-testid="new-project-git" />
                  Start a git repository (git init)
                </label>
              </span>
            )}
          </span>
        </label>
        {!add.length && (
          <label class={`np-opt${kind === 'clone' ? ' on' : ''}`}>
            <input type="radio" name="np-kind" checked={kind === 'clone'} onChange={() => setKind('clone')} data-testid="new-project-clone" />
            <span class="np-body">
              <span class="np-title">Clone a repository</span>
              <span class="muted small">From GitHub, GitLab or any https/ssh host (Git hosts for a private one): the new folder becomes a project.</span>
            </span>
          </label>
        )}
        <label class={`np-opt${kind === 'folder' ? ' on' : ''}`}>
          <input type="radio" name="np-kind" checked={kind === 'folder'} onChange={() => setKind('folder')} data-testid="new-project-folder" />
          <span class="np-body">
            <span class="np-title">A folder in the workspace</span>
            {kind === 'folder' && (
              <span class="gitr-form np-fields">
                <label class="wide">
                  The folder
                  <select value={folder} onChange={(e) => setFolder((e.currentTarget as HTMLSelectElement).value)} data-testid="new-project-folder-pick">
                    <option value="">{folders === null ? 'Looking…' : choices.length ? 'Pick a folder' : 'No folder left that is not a project'}</option>
                    {choices.map((f) => (
                      <option key={f} value={f}>
                        /workspace/{label(f, 160)}
                      </option>
                    ))}
                  </select>
                </label>
              </span>
            )}
          </span>
        </label>
        {!add.length && (
          <label class={`np-opt${kind === 'computer' ? ' on' : ''}`}>
            <input type="radio" name="np-kind" checked={kind === 'computer'} onChange={() => setKind('computer')} data-testid="new-project-computer" />
            <span class="np-body">
              <span class="np-title">A folder of this computer</span>
              {kind === 'computer' && <ComputerFolder portal={portal} />}
            </span>
          </label>
        )}
      </div>
      {boxShown(available, kind) && (
        <label class="gitr-check np-keep" data-testid="new-project-keep-label">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep((e.currentTarget as HTMLInputElement).checked)} data-testid="new-project-keep" />
          <span>
            Keep it on your local git server
            <span class="muted small np-keep-note">
              {' '}
              {kind === 'clone' ? 'A private repository there, added as a second remote (local), pushed by itself.'
                : kind === 'folder' ? 'A private repository there, pushed by itself (git init first if the folder is not one).'
                  : 'A private repository there, pushed by itself (this starts a git repository).'}
            </span>
          </span>
        </label>
      )}
      <p class="muted small">
        Claude Code runs a project's sessions in its folder, and the file tree, Search, Git, Review and Run & test show that folder. Every project is in the one
        sandbox: a session in one can read and change the others.
      </p>
      {err && (
        <div class="plg-err small" role="alert" data-testid="new-project-error">
          {label(err.text, 300)}
          {err.said && <SandboxSaid words={err.said} />}
        </div>
      )}
      <div class="dlg-actions">
        <button type="button" class="btn" onClick={onClose}>
          Cancel
        </button>
        {kind === 'computer' && foldersLink(portal) ? (
          <a class="btn primary" href={foldersLink(portal) ?? undefined} target="_blank" rel="noopener noreferrer" onClick={onClose} data-testid="new-project-open-settings">
            Open Project folders
          </a>
        ) : (
          <button type="button" class="btn primary" disabled={!valid || busy} onClick={() => void go()} data-testid="new-project-create">
            {busy ? <Spinner size={12} /> : null} {kind === 'clone' ? 'Next: the repository' : 'Create'}
          </button>
        )}
      </div>
    </Dialog>
  );
}

/** New project › A folder of this computer: where it is added (never from here: a page cannot name a folder of the
 *  computer, and one that could would be a page anyone reaching it could use), and what that means. */
function ComputerFolder({ portal }: { portal: string | null }) {
  return (
    <span class="np-fields np-computer" data-testid="new-project-computer-info">
      <span class="small">
        It is added on the computer running {PRODUCT}: in Settings › Claude Code › Project folders, <b>Choose on this computer…</b> opens a folder chooser
        on its screen — or in a terminal there:
      </span>
      <Cmd text="./stack project add ~/src/my-app" testid="new-project-computer-cmd" />
      <span class="small warn-text">
        Claude — and anything it runs — will read and change everything in it, and what it writes there can run on your computer when your own tools open the
        folder (git hooks, .envrc, VS Code tasks, npm scripts). Read-only for Claude is offered (--read-only).
      </span>
      <span class="muted small">
        The sandbox restarts to see it (~15 s): open sessions resume with your next prompt.{portal ? '' : ` (Settings is on the ${PRODUCT} web app.)`}
      </span>
    </span>
  );
}

/** A folder of this computer: removed on that computer's Settings or ./stack (the page asks nothing of the sandbox for
 *  it). One no longer added: Forget takes its record (and so its sessions) off the list — they stay in the sandbox. */
function HostRemoveDialog({ p, onClose }: { p: Project; onClose: () => void }) {
  const portal = useSel(store, (s) => s.server?.portalOrigin ?? null);
  const [err, setErr] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const link = foldersLink(portal);
  if (p.gone) {
    const forget = async () => {
      setBusy(true);
      const e = await removeProjectById(p.id);
      setBusy(false);
      if (e) setErr(e);
      else onClose();
    };
    return (
      <Dialog title={`Forget ${p.name}?`} onClose={onClose} testid="remove-project-dialog">
        <p>
          <code>{p.path}</code> is no longer added to the sandbox; the Code page kept its record so that its sessions are listed. Forgetting it takes them off
          the list: they stay in the sandbox, and are listed again once the folder is added again.
        </p>
        {err && (
          <div class="plg-err small" role="alert">
            {label(err.text, 300)}
            {err.said && <SandboxSaid words={err.said} />}
          </div>
        )}
        <div class="dlg-actions">
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" class="btn danger" disabled={busy} onClick={() => void forget()} data-testid="remove-project-go">
            {busy ? <Spinner size={12} /> : null} Forget
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Remove ${p.name} from Code?`} onClose={onClose} testid="remove-project-dialog">
      <p>
        <code>{p.path}</code> is a folder of this computer: it is removed where it was added — in Settings › Claude Code › Project folders (<b>Remove</b>, from
        any device), or in a terminal on the computer:
      </p>
      <Cmd text={`./stack project remove ${STACK_NAME.test(p.name) ? p.name : 'NAME'}`} testid="remove-project-cmd" />
      <p class="muted small">
        The sandbox restarts without it (open sessions resume with your next prompt); the folder on the computer stays as it is, and its sessions are listed
        under Folders no longer added.
      </p>
      <div class="dlg-actions">
        <button type="button" class="btn" onClick={onClose}>
          Close
        </button>
        {link && (
          <a class="btn primary" href={link} target="_blank" rel="noopener noreferrer" onClick={onClose} data-testid="remove-project-open-settings">
            Open Project folders
          </a>
        )}
      </div>
    </Dialog>
  );
}

/** Remove from Code: the record only (its folder stays) — or, ticked and its folder named again, the folder too. */
function RemoveProjectDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const p = useSel(store, (s) => s.projects.find((x) => x.id === id));
  const [trash, setTrash] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  if (!p || p.workspace) return null;
  if (p.host) return <HostRemoveDialog p={p} onClose={onClose} />;
  const go = async () => {
    setBusy(true);
    const e = await removeProjectById(p.id, trash ? { trash: true, confirm } : {});
    setBusy(false);
    if (e) setErr(e);
    else onClose();
  };
  return (
    <Dialog title={`Remove ${p.name} from Code?`} onClose={onClose} testid="remove-project-dialog">
      <p>
        The project goes from the Code page. Its folder <code>{p.path}</code> and everything in it stay as they are, and its sessions are listed where
        their folder is (a project that holds it, else the Workspace).
      </p>
      <label class="gitr-check small">
        <input type="checkbox" checked={trash} onChange={(e) => setTrash((e.currentTarget as HTMLInputElement).checked)} data-testid="remove-project-trash" />
        Also move its folder to the workspace trash (.devos-ade-trash)
      </label>
      {trash && (
        <label class="gitr-form small np-confirm">
          <span class="wide">Type the folder's name to confirm: <code>{p.root}</code></span>
          <input type="text" class="wide" value={confirm} spellcheck={false} autocomplete="off" onInput={(e) => setConfirm((e.currentTarget as HTMLInputElement).value)}
            data-testid="remove-project-confirm" />
        </label>
      )}
      {err && (
        <div class="plg-err small" role="alert">
          {label(err.text, 300)}
          {err.said && <SandboxSaid words={err.said} />}
        </div>
      )}
      <div class="dlg-actions">
        <button type="button" class="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" class="btn danger" disabled={busy || (trash && confirm !== p.root)} onClick={() => void go()} data-testid="remove-project-go">
          {busy ? <Spinner size={12} /> : null} {trash ? 'Remove, and trash its folder' : 'Remove from Code'}
        </button>
      </div>
    </Dialog>
  );
}

/** Delete several sessions: one confirm for the selection, what goes said as for one; each is then deleted by its own request. */
function DeleteSessionsDialog({ ids, titles, done, onClose }: { ids: string[]; titles: string[]; done?: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const { shown, more } = bulkTitles(titles.map((t) => label(t, 80) || 'Untitled session'));
  return (
    <Dialog title={bulkDeleteHeading(ids.length)} onClose={onClose} testid="delete-sessions-dialog">
      <ul class="bulk-titles" data-testid="delete-sessions-titles">
        {shown.map((t, i) => <li key={i}><strong>{t}</strong></li>)}
        {more > 0 && <li class="muted">and {more} more</li>}
      </ul>
      <p class="muted small">
        Their conversations (their transcripts) are deleted from the sandbox for good: they can no longer be resumed or forked, and there is no trash for them.
        The files they changed stay as they are. A session a turn runs in, or that is open in the terminal, is skipped.
      </p>
      <div class="dlg-buttons">
        <button type="button" class="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" class="btn danger" disabled={busy} data-testid="delete-sessions-confirm"
          onClick={() => { setBusy(true); void bulkDelete(ids).then((n) => (n > 0 && done?.(), onClose())); }}>
          {busy ? <Spinner size={12} /> : null} Delete {ids.length === 1 ? 'the session' : `${ids.length} sessions`}
        </button>
      </div>
    </Dialog>
  );
}

/** Delete a session: what goes, said exactly, then the transcript is removed from the sandbox. */
function DeleteSessionDialog({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const info = useSel(store, (s) => s.sessions.find((x) => x.id === id));
  const [busy, setBusy] = useState(false);
  const shown = label(title || info?.title || info?.firstPrompt, 120) || 'Untitled session';
  return (
    <Dialog title="Delete this session?" onClose={onClose} testid="delete-session-dialog">
      <p><strong>{shown}</strong></p>
      <p class="muted small">
        Its conversation (its transcript{info?.size ? `, ${info.size < 1024 ? `${info.size} bytes` : `${Math.round(info.size / 1024)} KiB`}` : ''}) is deleted from the sandbox for good: it can no longer be resumed or forked, and there is no trash for it.
        The files it changed in {info?.cwd ? <code>{label(info.cwd, 200)}</code> : 'its folder'} stay as they are.
      </p>
      <div class="dlg-buttons">
        <button type="button" class="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" class="btn danger" disabled={busy} data-testid="delete-session-confirm"
          onClick={() => { setBusy(true); void deleteSessionById(id).then((ok) => (ok ? onClose() : setBusy(false))); }}>
          {busy ? <Spinner size={12} /> : null} Delete the session
        </button>
      </div>
    </Dialog>
  );
}

/** Add to project: the sessions picked go to the project you choose (a label: each still runs in its own folder). */
function FileDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const projects = useSel(store, (s) => s.projects);
  const where = useSel(store, (s) => s.where);
  const now = ids.length === 1 ? where[ids[0]]?.project : null;
  return (
    <Dialog title={ids.length === 1 ? 'Add the session to a project' : `Add ${ids.length} sessions to a project`} onClose={onClose} testid="file-dialog">
      <p class="muted small">It is listed there from now on; it still runs in its own folder ({ids.length === 1 && where[ids[0]] ? label(where[ids[0]].cwd, 200) : 'each its own'}).</p>
      <ul class="np-list" role="list">
        {projects.filter((p) => !p.gone).map((p) => (
          <li key={p.id}>
            <button type="button" class="gitr-item" disabled={p.id === now} onClick={() => void addToProject(ids, p.id).then((ok) => ok && onClose())}
              data-testid="file-dialog-item" data-project={p.id}>
              <Icon name={iconOf(p)} size={13} />
              <span class="gitr-name">{p.name}</span>
              <span class="muted small">{p.path}</span>
              {p.id === now && <span class="pill">here now</span>}
            </button>
          </li>
        ))}
        <li>
          <button type="button" class="gitr-item" data-testid="file-dialog-new"
            onClick={() => openProjectDialog({ kind: 'new', add: ids, ...newProjectFrom(ids.map((id) => where[id]?.cwd), projects.filter((p) => !p.host).map((p) => p.root)) })}>
            <Icon name="plus" size={13} />
            <span class="gitr-name">New project…</span>
            <span class="muted small">{ids.length === 1 ? 'made now, with the session in it' : `made now, with the ${ids.length} sessions in it`}</span>
          </button>
        </li>
      </ul>
    </Dialog>
  );
}

/** A project's own Claude Code settings (.claude/settings.json, settings.local.json, .mcp.json): what they set, as text,
 *  and Trust (exactly these files) or Stop trusting. start: the new session you asked for, started after your choice. */
function SettingsDialog({ id, start, account: forAccount, onClose }: { id: string; start?: NewSessionOptions; account?: string; onClose: () => void }) {
  const p = useSel(store, (s) => s.projects.find((x) => x.id === id));
  const [v, setV] = useState<SettingsView | null>(null);
  const [err, setErr] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  // the entries that need a careful look, opened in full (Trust waits until every one was)
  const [opened, setOpened] = useState<Set<string>>(new Set());
  // (a plan session on a named Claude account — one to start, or one open whose guard sent here: the dialog and its
  // trust are for that account's own plugin record)
  const account = start ? (start.harness === 'claude' ? start.account : undefined) : forAccount;
  useEffect(() => {
    let live = true;
    api.getProjectSettings(id, account).then((x) => { if (live) { setV(x); noteProjectSettings(id, x.state); } }, (e) => live && setErr(api.problemOf(e)));
    return () => { live = false; };
  }, [id, account]);
  if (!p) return null;
  const go = async (trust: boolean | null) => {
    setBusy(true);
    setErr(null);
    const e = trust === null ? '' : await setProjectTrust(id, v?.hash ?? null, trust, account);
    setBusy(false);
    if (e) return setErr(e);
    onClose();
    if (!start) return;
    // (Stop trusting: nothing starts; an agent where the other tools' settings could not be trusted: neither — it would
    // be refused. Said, never silent)
    const next = afterSettingsChoice(trust, start.harness, v?.summary.agentsComplete);
    if (next.start) void (start.resume ? continueAfterSettings(start.resume) : newSession({ ...start, noAsk: true }));
    else toast(`${harnessName(start.harness ?? 'bedrock')} ${next.why}.`);
  };
  const when = v?.trustedAt ? new Date(v.trustedAt).toLocaleString() : '';
  const lead: Record<string, string> = {
    untrusted: 'Claude Code reads these files when a session starts in this folder. They are not applied until you trust them: hooks run commands, allow rules and a skill\'s allowed-tools skip the permission cards, env changes what runs, MCP servers start programs. Read them first.',
    changed: `They changed since you trusted them${when ? ` (${when})` : ''}: not applied until you look again.`,
    recheck: `${RECHECK_TEXT[0].toUpperCase()}${RECHECK_TEXT.slice(1)}: you trusted them${when ? ` ${when}` : ''}, as the page showed them then — it now finds front matter where Claude Code finds it, lists the shell commands skills run, and shows the other tools' settings your subscriptions' agents read. Not applied until you trust them again.`,
    trusted: `Trusted${when ? ` ${when}` : ''}: they apply to sessions in this folder while they stay exactly as they are.`,
    unverifiable: 'One of these files cannot be checked (a link out of the workspace, too large to show, or not a file): they are not applied, and cannot be trusted until it is a plain file of the project.',
    none: v?.agentState === 'none' || !v
      ? 'This project has no configuration of its own for Claude Code or the other tools (no file under .claude/, no .mcp.json, no .codex/, .cursor/ …): nothing to trust. Its CLAUDE.md or AGENTS.md, if any, is read as instructions.'
      : 'Claude Code: nothing of its own here (no file under .claude/, no .mcp.json) — Claude Code on Bedrock and on your plan read this project\'s CLAUDE.md, if any, as instructions. The other tools\' settings are below.',
    workspace: 'The Workspace\'s own settings always apply, as they did before projects.',
    unchecked: 'The sandbox did not say what they hold: they are not applied.',
  };
  const fileNote = (f: SettingsView['files'][number]) =>
    f.type === 'big' ? 'too large to show' : f.type === 'other' ? 'not a file it could read' : f.type === 'link' ? `a link to ${f.target ?? '?'}`
      : f.type === 'name' ? 'a folder no tool here reads: listed by its name alone' : `${f.size ?? 0} bytes`;
  // what the other states say beside Claude Code's: Claude on your plan's (its own plugin record) and an agent's (the
  // other tools' part too)
  const planLine = !v || v.planState === v.state ? null
    : v.planReason === 'plan-plugins' ? 'Claude on your plan: not applied in its sessions — they turn on a plugin it has not installed (claude-sub in the terminal). Install it there, then trust them again.'
    : v.planState === 'changed' ? 'Claude on your plan: its own plugin record changed since you trusted them — not applied in its sessions until you trust them again.'
    : settingsApplied(v.planState) ? `Claude on your plan: ${v.planState === 'trusted' ? 'trusted, as they are' : 'they apply'}.`
    : 'Claude on your plan: not applied in its sessions until you trust them.';
  // (when Trust covers Claude Code's part alone it is said whatever the states, before you click)
  const agentLine = !v || v.state === 'workspace' ? null
    : !v.summary.agentsComplete ? `The other tools' settings (Codex, Copilot, Cursor, Grok, Gemini CLI) cannot all be checked or shown here (${label(v.summary.agentsMissing.join('; ') || 'not said', 400)}): trusting covers Claude Code's alone, and your subscriptions' agents do not start in this folder.`
    : v.agentState === v.state ? null
    : v.agentState === 'changed' ? 'The other tools\' settings changed since you trusted them: your subscriptions\' agents do not start in this folder until you trust them again.'
    : settingsApplied(v.agentState) ? null
    : 'The other tools\' settings (Codex, Copilot, Cursor, Grok, Gemini CLI) are not trusted: your subscriptions\' agents do not start in this folder until they are. Claude Code on Bedrock does not read them.';
  // the state the session about to start goes by: Claude Code on Bedrock's (Claude Code's part), Claude on your plan's,
  // or an agent's (both parts)
  const vendor = !!start?.harness && start.harness !== 'bedrock' && start.harness !== 'claude';
  const startState = !v ? null : vendor ? v.agentState : start?.harness === 'claude' ? v.planState : v.state;
  const worktree = !!v && [...v.summary.missing, ...v.summary.agentsMissing].some((m) => /linked git worktree or a submodule/.test(m));
  const sm = v?.summary;
  // a row: its text with whitespace made visible; a hook's or an MCP server's whole entry below it; one that could
  // hide something in whitespace or lines folded until opened
  type Row = { text: string; json?: string; mixed?: boolean; careful?: boolean; block?: boolean };
  const rowsOf = (title: string, rows: Row[]) => rows.map((r, i) => ({ ...r, key: `${title}#${i}`, careful: r.careful || needsLook(r.text) || (r.json ? needsLook(r.json) : false) }));
  const sections: [string, Row[], string][] = sm ? [
    ['Hooks (commands Claude Code runs — Grok, Cursor and Copilot run them too)', sm.hooks.map((h) => ({ text: `${h.event}${h.matcher ? ` (${h.matcher})` : ''}: ${h.command}`, json: h.json, mixed: h.mixed, careful: h.careful })), 'settings-hooks'],
    ['Allowed without asking', sm.allow.map((t) => ({ text: t })), 'settings-allow'],
    ['Always asked', sm.ask.map((t) => ({ text: t })), 'settings-ask'],
    ['Denied', sm.deny.map((t) => ({ text: t })), 'settings-deny'],
    ['Default permission mode', sm.defaultMode ? [{ text: sm.defaultMode }] : [], 'settings-mode'],
    ['More folders Claude may use', sm.directories.map((t) => ({ text: t })), 'settings-dirs'],
    ['Environment variables', sm.env.map((e) => ({ text: `${e.name}=${e.value}` })), 'settings-env'],
    ['Programs it names', sm.commands.map((c) => ({ text: `${c.key}: ${c.command}` })), 'settings-commands'],
    ['MCP servers (.mcp.json)', sm.mcpServers.map((m) => ({ text: `${m.name}: ${m.run}`, json: m.json, mixed: m.mixed, careful: m.careful })), 'settings-mcp'],
    ['MCP settings', sm.mcp.map((m) => ({ text: `${m.key}: ${m.value}` })), 'settings-mcp-keys'],
    ['Plugins it turns on — installed in the sandbox already: their hooks, MCP servers and commands run in this project\'s sessions',
      sm.plugins.map((p) => ({ text: !p.on ? `turns off ${p.id}` : `turns on your installed plugin ${p.id}${p.version ? ` (${p.version})` : ''}${p.planVersion === null
        ? ' — not installed for Claude on your plan: its sessions here start with your own settings only' : p.planVersion !== p.version ? ` — on your plan: ${p.planVersion}` : ''}` })), 'settings-plugins'],
    ['Other settings', sm.other.map((o) => ({ text: `${o.key}: ${o.value}` })), 'settings-other'],
    ['Skills, commands, agents … — this folder\'s .claude/ and the folders\' above it to the git root: what their front matter grants, and the shell commands they run when used', sm.files.flatMap((f) => (f.grants.length
      ? f.grants.map((g) => ({ text: `${f.name}: ${g.key}: ${g.value}` })) : [{ text: `${f.name}: grants nothing in its front matter, runs no shell command` }])), 'settings-tree'],
    ['Other tools\' settings — read as they are by your subscriptions\' agents (Codex, Copilot, Cursor, Grok, Gemini CLI) when they start here: their hooks, MCP servers and rules',
      sm.tools.map((t) => ({ text: `${t.file} (${t.tool}):\n${t.text}`, careful: t.careful, block: true })), 'settings-tools'],
    ['Notes', sm.notes.map((n) => ({ text: `${n.file}: ${n.note}` })), 'settings-notes'],
  ] : [];
  const all = sections.flatMap(([title, rows]) => rowsOf(title, rows));
  const unopened = all.filter((r) => r.careful && !opened.has(r.key)).length;
  const section = (title: string, rows: Row[], testid: string) =>
    rows.length ? (
      <div class="ps-sec" data-testid={testid} key={testid}>
        <div class="ps-head">{title}</div>
        <ul class="ps-list">
          {rowsOf(title, rows).map((r) => {
            const folded = r.careful && !opened.has(r.key);
            const shown = visibleWs(r.text);
            return (
              <li key={r.key} class={r.careful ? 'ps-careful' : ''} data-testid={r.careful ? 'settings-careful' : undefined}>
                {/* (a file whole: a code block, each line as the dialog shows a value, its end marked ⏎) */}
                {r.block && !folded ? <code class="ps-code">{r.text.split('\n').map(visibleWs).join('⏎\n')}</code> : <code>{folded ? `${shown.slice(0, 120)}…` : shown}</code>}
                {r.mixed && <span class="warn-text small"> — names more than one of a command, a URL and a prompt: check which one runs</span>}
                {folded ? (
                  <button type="button" class="btn small ghost" onClick={() => setOpened((x) => new Set(x).add(r.key))} data-testid="settings-open">
                    Show all of it (long runs of spaces or many lines)
                  </button>
                ) : (
                  r.json && <code class="ps-json">{visibleWs(r.json)}</code>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    ) : null;
  // (Trust: for any state it would change — Claude Code's, Claude on your plan's, an agent's)
  const canTrust = v && v.hash && v.summary.complete && [v.state, v.planState, v.agentState].some((x) => x === 'untrusted' || x === 'changed' || x === 'recheck');
  return (
    <Dialog title={`${p.name}: its own Claude Code settings`} onClose={onClose} testid="settings-dialog">
      {!v && !err && <p class="muted small"><Spinner size={12} /> Reading them in the sandbox…</p>}
      {v && (
        <>
          <p class={`small${settingsApplied(v.state) ? '' : ' warn-text'}`} data-testid="settings-state" data-state={v.state}>{lead[v.state]}</p>
          {planLine && <p class={`small${settingsApplied(v.planState) ? '' : ' warn-text'}`} data-testid="settings-plan" data-state={v.planState}>{planLine}</p>}
          {agentLine && <p class="small warn-text" data-testid="settings-agents" data-state={v.agentState}>{agentLine}</p>}
          {worktree && (
            <p class="warn-text small" data-testid="settings-worktree">This folder is a linked git worktree or a submodule: Claude Code and the other tools read another
              checkout&apos;s configuration then, which this page does not list. Its settings are never applied here, and your subscriptions&apos; agents do not start in it — add the
              main checkout as a project instead.</p>
          )}
          {v.files.length > 0 && (
            <ul class="ps-files small" data-testid="settings-files">
              {v.files.slice(0, 500).map((f) => (
                <li key={f.name}><code>{visibleWs(f.name)}</code> — {label(fileNote(f), 300)}</li>
              ))}
              {v.filesMore > 0 && <li class="muted" data-testid="settings-files-more">… and {v.filesMore.toLocaleString()} more, not listed here</li>}
            </ul>
          )}
          {sm && <div class="ps-body">{sections.map(([title, rows, testid]) => section(title, rows, testid))}</div>}
          {canTrust && unopened > 0 && (
            <p class="warn-text small" data-testid="settings-look">
              {unopened === 1 ? 'One entry hides' : `${unopened} entries hide`} text in long runs of spaces or many lines: show {unopened === 1 ? 'it' : 'each'} in full before you
              trust them.
            </p>
          )}
          {!v.summary.complete && v.state !== 'workspace' && v.state !== 'none' && (
            <div class="warn-text small" data-testid="settings-incomplete">
              Not everything in them can be shown here ({label(v.summary.missing.join('; ') || 'not said', 400)}): they cannot be trusted. Shorten them, or use the
              folder without them.
              {v.said && <SandboxSaid words={v.said} />}
            </div>
          )}
          {v.state !== 'workspace' && v.state !== 'none' && (
            <p class="muted small" data-testid="settings-not-covered">
              The rest of a skill, command or agent file is instructions for Claude: open it in the explorer to read it. Not covered here: the scripts and
              packages a trusted hook or MCP server runs (bash scripts/x.sh, npx some-package) — read those too before you trust them.
            </p>
          )}
          {!settingsApplied(startState) && start?.harness && vendor ? (
            <p class="warn-text small" data-testid="settings-agent-waits">{harnessName(start.harness)} starts in this folder only once you trust them: it reads them as they
              are — its own and Claude Code&apos;s — with no switch here to leave them out. Every project is in the one sandbox: trusting runs these hooks there, not on your
              computer.</p>
          ) : !settingsApplied(startState) && (
            <p class="muted small">Until then a session here runs with your own settings only (the sandbox&apos;s ~/.claude) and, of MCP servers, the stack&apos;s own; this
              project&apos;s CLAUDE.md, commands and agents are not read either. Every project is in the one sandbox: trusting runs these hooks there, not on your computer.</p>
          )}
        </>
      )}
      {err && (
        <div class="plg-err small" role="alert" data-testid="settings-error">
          {label(err.text, 300)}
          {err.said && <SandboxSaid words={err.said} />}
        </div>
      )}
      <div class="dlg-actions">
        <button type="button" class="btn" onClick={onClose}>
          {start ? 'Cancel' : 'Close'}
        </button>
        {start && v && !settingsApplied(startState) && !vendor && (
          <button type="button" class="btn" disabled={busy} onClick={() => void go(null)} data-testid="settings-start-without">
            Start without them
          </button>
        )}
        {v?.state === 'trusted' && !p.workspace && (
          <button type="button" class="btn" disabled={busy} onClick={() => void go(false)} data-testid="settings-untrust">
            Stop trusting them
          </button>
        )}
        {canTrust && (
          <button type="button" class="btn primary" disabled={busy || unopened > 0} onClick={() => void go(true)} data-testid="settings-trust">
            {busy ? <Spinner size={12} /> : null}{' '}
            {!v.summary.agentsComplete ? 'Trust Claude Code\'s settings alone' : start ? 'Trust them and start' : 'Trust this project\'s Claude Code settings'}
          </button>
        )}
        {start && v && settingsApplied(startState) && (
          <button type="button" class="btn primary" disabled={busy} onClick={() => void go(null)} data-testid="settings-start">
            Start the session
          </button>
        )}
      </div>
    </Dialog>
  );
}
