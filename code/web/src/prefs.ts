// Per-browser conveniences in localStorage (the page's widget layout, the model/mode for new sessions, the last
// session, notifications on or off) — the model and the layout also kept for your sign-in by the backend (GET/PUT
// /api/prefs), which wins: a new browser or a phone starts where you left off. Every read is validated and clamped and
// every access guarded: storage can be missing, full, blocked, or hold anything (another tab, an older version); the
// page must work the same without it.
import type { Mode } from './types';
import { MODES } from './types';
import { remembered } from './modes';
import { isUuid } from './text';
import { BOUNDS, defaultLayoutPrefs, parseLayoutPrefs, type Device, type LayoutPrefs } from './layout';

export { BOUNDS };

const KEY = 'bn.code.v1';

export interface Prefs {
  /** the page's widgets: which are shown, in which dock, how big — per device (layout.ts) */
  layout: LayoutPrefs;
  /** the devices whose layout your sign-in kept, as this browser last heard: one it keeps no more was put back to the
   *  default on another device, and this browser follows instead of sending its own again (app.ts takeLayout) */
  layoutKept: Device[];
  model: string;
  /** Settings' default for new sessions when `model` was picked (null: none then; undefined: not known — a pick from
   *  before this was kept): a default set or changed since wins over the pick (models.ts startModel) */
  modelSetting?: string | null;
  /** the mode new sessions start in: Read only, Manual, Accept edits or Auto (Plan and Bypass are for one session only) */
  mode: Mode;
  effort: string | null;
  lastSession: string | null;
  diffInline: boolean;
  /** a browser notification when a prompt waits for you or a turn ends while the page is hidden */
  notify: boolean;
  /** models starred in the model picker (shown first), by full id */
  starred: string[];
  /** the model picker shows every model, not only those Settings › Claude Code › Models lists */
  allModels: boolean;
}

/** At most this many starred models are kept. */
export const STARRED_MAX = 50;

/** This browser's changes to what the backend keeps (a device's layout, the model), counted: a copy of the backend's
 *  read when now() was `asked` is older than a change marked since (app.ts takePrefs: the page's first answers can take
 *  seconds, and a click made meanwhile was sent before the copy arrived). */
export function localEdits() {
  let n = 0;
  const at = new Map<string, number>();
  const before = new Map<string, number | undefined>();
  return {
    mark(what: Device | 'model'): void { at.set(what, ++n); },
    /** A change made now whose own answer can take long (a model switch on an open session): marked at once; unpick
     *  takes the mark back when it is rolled back (an earlier change stays marked). */
    pick(what: Device | 'model'): void { before.set(what, at.get(what)); at.set(what, ++n); },
    unpick(what: Device | 'model'): void {
      const b = before.get(what);
      if (b === undefined) at.delete(what); else at.set(what, b);
    },
    /** A change on its way to the backend: marked now, and again when the save settles — a copy read between the two
     *  may predate the save landing (a reconnect within a moment of a click). Passes the save's answer on. */
    sent<T>(what: Device | 'model', save: Promise<T>): Promise<T> {
      at.set(what, ++n);
      const again = () => { at.set(what, ++n); };
      save.then(again, again);
      return save;
    },
    now: (): number => n,
    since: (what: Device | 'model', asked: number): boolean => (at.get(what) ?? 0) > asked,
  };
}
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;

export const DEFAULT_PREFS: Prefs = {
  layout: defaultLayoutPrefs(),
  layoutKept: [],
  model: '',
  mode: 'default',
  effort: null,
  lastSession: null,
  diffInline: false,
  notify: false,
  starred: [],
  allModels: false,
};

/** Validate whatever was stored; unknown or broken fields fall back to defaults. */
export function parsePrefs(raw: unknown): Prefs {
  const d = DEFAULT_PREFS;
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    // (the flat layout of before widgets is migrated: layout.ts)
    layout: parseLayoutPrefs(o.layout),
    layoutKept: Array.isArray(o.layoutKept) ? (['desktop', 'tablet'] as const).filter((d) => (o.layoutKept as unknown[]).includes(d)) : [],
    model: typeof o.model === 'string' && MODEL_ID.test(o.model) ? o.model : d.model,
    ...(o.modelSetting === null || (typeof o.modelSetting === 'string' && MODEL_ID.test(o.modelSetting)) ? { modelSetting: o.modelSetting as string | null } : {}),
    // (the former "Don't ask" is Read only; Plan and Bypass are never remembered; Auto is, and a session starts in it only
    // while Settings allow it: modes.ts startMode)
    mode: o.mode === 'dontAsk' ? 'readOnly' : MODES.includes(o.mode as Mode) && remembered(o.mode as Mode) ? (o.mode as Mode) : d.mode,
    effort: typeof o.effort === 'string' && /^[a-z]{1,12}$/.test(o.effort) ? o.effort : null,
    lastSession: isUuid(o.lastSession) ? o.lastSession.toLowerCase() : null,
    diffInline: o.diffInline === true,
    notify: o.notify === true,
    starred: Array.isArray(o.starred)
      ? [...new Set(o.starred.filter((x): x is string => typeof x === 'string' && MODEL_ID.test(x)))].slice(0, STARRED_MAX)
      : [],
    allModels: o.allModels === true,
  };
}

export function loadPrefs(): Prefs {
  try {
    const s = globalThis.localStorage?.getItem(KEY);
    if (!s || s.length > 20_000) return parsePrefs(null);
    return parsePrefs(JSON.parse(s));
  } catch {
    return parsePrefs(null);
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** Debounced save (dragging a splitter would otherwise write on every pixel). */
export function savePrefs(p: Prefs): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(p));
    } catch {
      /* full, blocked or private mode: fine */
    }
  }, 250);
}
