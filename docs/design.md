# Design

Back to the [README](../README.md).

DevOS ADE uses the DevOS design system: the DevOS website's tokens, type scale, fonts, radii, shadow, easing and card,
button and nav patterns. Two things are ADE's own. The accent is ADE's teal, taken from the icon's ribbon, where the
website uses violet. Dark mode uses the DevOS apps' warm "Ink" palette, not the website's cool dark.

The tokens live in one file with two identical copies, because the web app and the Code page are built from separate
Docker contexts:

- `portal/portal/static/tokens.css` and `code/web/src/styles/tokens.css`: custom properties only.
- `portal/portal/static/fonts.css` and `code/web/src/styles/fonts.css`: the `@font-face` rules, with the fonts beside
  them in `fonts/`.

`tests/test_design_tokens.sh` fails when the copies differ.

## Tokens

| ADE token | Light | Dark | From |
|---|---|---|---|
| `--bg` | `#f5f3ee` | `#14110e` | site `--bg` / apps `Ink.bg` |
| `--bg-2` | `#ebe8e0` | `#1a1511` | site `--bg-2` / apps `Ink.well` |
| `--surface` | `#ffffff` | `#221c17` | site `--surface` / apps `Ink.card` |
| `--ink` | `#14151a` | `#f4ecdf` | site `--ink` / apps `Ink.ink` |
| `--muted` | `#4b4e5a` | `#b3a394` | site `--muted` / apps `Ink.dim` |
| `--line` | `#d6d2c7` | `#3a3128` | site `--line` / apps `Ink.line` |
| `--line-strong` | `#858073` | `#806f5f` | ADE: form fields' borders, 3:1 or more |
| `--accent` | `#1b6a5f` | `#84c8bf` | ADE teal, in place of the site's violet |
| `--accent-ink` | `#ffffff` | `#14110e` | site `--accent-ink` |
| `--accent-soft` | `#dcece8` | `#1f2d29` | site `--accent-soft`, in teal |
| `--steel` | `#3d6591` | `#8fb0d6` | site `--steel` (also the icon's blue ribbon) |
| `--ok` | `#2c7340` | `#b7c7a1` | ADE / apps `Ink.good` |
| `--warn` | `#94590b` | `#e6a15a` | ADE / apps `Ink.lamp` (attention) |
| `--bad` | `#b02f30` | `#f08c7c` | ADE |
| `--track` | `#e4e0d6` | `#2e2620` | ADE: meters, switches |
| `--sidebar` | `#ece9e1` | `#1a1511` | ADE |
| `--shadow` | site | site (dark) | site `--shadow`: a card that lifts |
| `--shadow-pop` | | | ADE: menus, dialogs, sheets |
| `--card-edge` | none | a 1 px warm highlight on a card's top edge | apps: their cards catch a little light |
| `--ease` | `cubic-bezier(0.22, 0.8, 0.24, 1)` | | site `--ease` |
| `--r-s` … `--r-pill` | 6, 10, 14, 18, 999 px | | the site's radii: tags, fields, small cards, cards, pills |

Light and dark follow `prefers-color-scheme`. `[data-theme="light"]` and `[data-theme="dark"]` on `<html>` force
either, as on the website. ADE has no theme switch, so this only matters for a future one.

The old names `--sans`, `--mono` and `--figures` remain as aliases of `--font-sans`, `--font-mono` and
`--font-display`.

## The teal

Sampled from `portal/brand/AppIcon.icon/Assets/torus-teal.png`: the teal ribbon has a hue of 172°. Its median colour
is `#7ea8a2`, with about 18 % saturation, and its lit face is `#a0c5c0`. Both accents keep that hue. They are more
saturated, so they read as teal rather than grey, and their lightness is set for contrast (WCAG 2.2 ratios):

| | on `--bg` | on `--surface` | on `--bg-2` | text on the accent |
|---|---|---|---|---|
| Light `#1b6a5f` (HSL 172° 60 % 26 %) | 5.79 | 6.42 | 5.24 | white: 6.42 |
| Dark `#84c8bf` (HSL 172° 38 % 65 %) | 9.85 | 8.82 | 9.48 | `#14110e`: 9.85 |

The accent on `--accent-soft` is 5.26 in light and 7.50 in dark.

The other text colours, on `--bg` and `--surface`:

| | Light | Dark |
|---|---|---|
| `--ink` | 16.4 / 18.2 | 16.0 / 14.4 |
| `--muted` | 7.47 / 8.28 | 7.69 / 6.89 |
| `--ok` | 5.21 / 5.78 | 10.5 / 9.38 |
| `--warn` | 5.13 / 5.69 | 8.61 / 7.71 |
| `--bad` | 5.75 / 6.37 | 7.84 / 7.02 |
| `--line-strong` (non-text) | 3.55 / 3.94 | 3.90 / 3.50 |

## Type

| Token | Size | Used for |
|---|---|---|
| `--t-4` | `clamp(2.1rem, …, 3.4rem)` | not used yet: the site's section heads |
| `--t-3` | `clamp(1.6rem, …, 2.1rem)` | page titles: Home, Settings, Sign in |
| `--t-2` | 1.4375rem | a Settings section, the update card, dialogs, sheets |
| `--t-1` | 1.1875rem | card titles on Home, Activity, the walkthrough |
| `--t-0` | 1rem | the walkthrough's step title |
| `--t-s` | 0.875rem | labels |
| `--t-xs` | 0.8rem | ADE's step below `--t-s` (16 / 1.25), dense chrome |

The web app's running text stays at 15 px and the Code page's chrome at 13 px: both are dense tools.

- **Display:** "DevOS Serif" (Source Serif 4), weight 600, for page and section titles: `h1` to `h4`, the brand name
  and the spend figure.
- **UI:** "DevOS Sans" (Inter).
- **Code, commands, keys, versions, tags and the terminal:** "DevOS Mono" (JetBrains Mono).

The three fonts are the website's own files: latin subsets with a variable weight axis, 140 KB in all. Each is under
the SIL Open Font License 1.1, with its licence beside it in `fonts/LICENSE-*.txt`. They load from the page's own
origin, never from a CDN.

The sign-in and unlock pages that the Admin, Files, terminal and Code hosts serve read the web app's style sheets from
the web app's host. Their CSP allows no fonts from there, so they use the system fonts in the same colours.

The error pages — a web app page that is not there, a host name that is not this install's, a preview link opened
outside the Code page — are the sign-in card too (`static/error.html`): a short code in the eyebrow style over the
title, one sentence, and where to go instead as pill links, the main one teal. The web app's 404 and the unknown host's
page have the fonts (Caddy hands the unknown name the sign-in page's public files under that name); the code host's
preview page has the system fonts, as the unlock pages. They never show what was asked for (no path, host or query).

## Components

- **Buttons:** pills. The main action (`.action.primary`: Sign in, Install app, Open in Code, Save, Confirm) is teal,
  with `--accent-ink` text. It lifts 1 px with `--shadow` on hover. Other buttons are outlined in `--line`, with ink
  text, and their outline turns ink on hover. A disabled button is dashed and muted, never faded, so its label keeps
  its contrast. Text on a coloured badge or button uses `--accent-ink`: white in light, Ink in dark.
- **Chips and filters:** pills on `--surface`. The chosen one is ink, as on the website's filters.
- **Cards:** `--surface`, a `--line` hairline and an 18 px corner, plus `--card-edge` in dark. Home's cards do not
  lift: they are not links.
- **Lit card:** a card that needs you, such as the update card, has a 4 px teal rail on its left (the apps'
  `LampCard`).
- **Navigation:** the sidebar marks the page shown with a teal pill: the website's header marks its page with a pill,
  and ADE's is its teal. Settings marks its section with a teal wash and a 3 px teal rail, like the website's active
  step. The phone's tab bar marks it with a teal icon, label and underline.
- **Page head:** an eyebrow above each page title, as the website labels its sections: mono, uppercase, teal, for
  example "DevOS ADE · Home". It is `aria-hidden`, so the heading's name stays the title. Behind the head, a soft
  `--accent-soft` wash fades into the paper over about 340 px.
- **Fields:** a 10 px corner and a `--line-strong` border (3:1). Search fields are pills.
- **Tags and badges:** mono, 11 px, with a 6 px corner (the website's `.tag`).
- **Focus:** a 2 px `--accent` outline, offset 2 px, everywhere.
- **Overlays:** dialogs, Activity, search, the walkthrough card and the phone sheets use an 18 px corner and
  `--shadow-pop`.
- **Motion:** `--ease`, 0.2 to 0.25 s. `prefers-reduced-motion` turns transitions and lifts off.

## Item menus

Every item that has actions has one menu, and four ways to open it. A right-click opens it at the pointer. A long press
(about half a second, touch and pen) does the same, and the lift is not taken as a tap. Shift+F10 or the context-menu
key opens it on the focused item. In a list whose items have no buttons of their own (Home's Continue, Browse models,
the services), a "⋯" button beside the item opens it too: shown on hover and focus, always shown on touch. The tabs,
Activity items and Settings rows have no "⋯": their own buttons sit where it would. One list of actions feeds all four, so they cannot differ. Arrows, Home, End, Enter and Esc work inside, Esc
and a choice return the focus to the item, and the menu is kept inside the viewport at every width. It is a `--surface`
panel with `--line` and `--shadow-pop`, a danger action in `--bad`, and an action that does not apply is muted, with
the reason under it, never hidden without a word.

Text fields, the editor and the terminal keep the browser's own menu. A link inside an item keeps its own menu, except
where the item is the link (Home's Continue rows). A destructive action asks first, in a dialog that says exactly what
goes, with Cancel focused. There is one component per front end, the same in look: `portal/portal/static/ctxmenu.js`
(`window.bnMenu`) and `Dropdown` with `ctx` in `code/web/src/components/ui.tsx`.

What has a menu, by page (JON-821). "Code page" means the Code app; Home asks it for the session actions the web app
cannot run itself.

| Page | Item | Actions |
| --- | --- | --- |
| Home | Continue: a Code session | Open, Open in a new tab, Rename, Fork, Add to project, Open its folder in a terminal, Copy link, Archive, Delete (confirmed). Everything but Open, new tab and Copy link is asked of the Code page, and is off, with the reason, until it has run in this browser |
| Home | Continue: a Chat conversation | Open, Open in a new tab, Copy link, Rename, Archive, Delete (confirmed) |
| Browse models | A model row | Try it, Add to or Remove from my pickers (off with the reason when the update helper is missing), Copy model id, Copy the provider's id |
| Settings | A setting's row | Copy name, Copy setting key, Copy value (never a secret), Copy link to this setting |
| Activity | An item | its main action, Mark as read or unread, Dismiss or Restore, Copy text |
| Navigation | A tab | Open, Open in its own window, Copy link (a right-click, a long press or the key; no "⋯") |
| Code: Projects | A session | Show or Resume, Open in a new tab, Rename, Fork, Add to project, Continue in a project, Open its folder in a terminal, Open in the terminal, Copy link, Archive or Unarchive, Close, Delete (confirmed) |
| Code: Projects | A project | Open, New session here, Open in a terminal, Rename, Copy path, Export to Files…, Remove from Code |
| Code: Explorer | A file or folder | Open, Open a terminal here (its folder), Mention in chat, Rename, Copy path, Download, Delete (confirmed) |
| Code: Changes (Git) | A changed file | Open the diff, Open the file, Open its folder in a terminal, Copy path, Stage or Unstage, Discard (confirmed) |
| Code: Review | A file's header | Open, Fold, Keep, Undo, Open its folder in a terminal, Copy path |
| Code: Ports | A port | Preview, Open in a new tab, Copy the address, Stop |
| Code: model picker | A model | Use, Try it (a new session on it), Copy id, Star, Browse models |

Not given a menu on purpose: the spend meters and the services line on Home (read-only numbers: the one thing to copy
is on the card), the editor's tabs (they have their own close and move controls), and rows inside a dialog.

## The Code page and the terminal

The Code page imports the same `tokens.css` and `fonts.css`. Its own extra tokens, in `code/web/src/styles/app.css`,
are derived from the palette: chrome, panels, the editor, syntax and diffs. Syntax colours keep 4.5:1 on the editor
in both themes. The page's chrome follows the web app:

- pills for its buttons, pickers and status-bar actions;
- mono eyebrows for its group heads;
- the display serif for dialog titles, the welcome, a permission card's question and the headings in Claude's
  answers.

A permission card is the apps' lit card: a 4 px amber edge, because it needs you. The prompt box has an 18 px corner
and a teal ring while you type in it.

The terminal (ttyd, `terminal/bin/bn-terminal`; tmux, `terminal/tmux.conf`) is Ink in both themes:

- background `#14110e`, text `#f4ecdf`;
- a teal cursor, and a teal tab for the current window.

It keeps the system's monospace font. ttyd's page allows fonts only as `data:` URLs, and xterm.js measures its
character cells once, when it opens. A web font that arrived later would draw text out of step with the cells.

## Dashboards: sized widgets, not a long scroll

Home, Settings and Browse models lay their content out as widgets sized to it, so the page is a screen or two, not a
stack. The rules, so a new card drops in without a new pattern:

- **The page's own width decides, not the window's.** Home is a container (`container: home / inline-size`) and its
  widgets follow it: under 760 px one column; 760-1059 px two; from 1060 px three, to a page 1760 px wide. A wider
  sidebar (the walkthrough open) therefore needs no rule of its own. Settings' card (`set-card`) does the same for its
  settings: two columns from 800 px, three from 1240 px; each setting is a container too (`set-dep`), and under 520 px its
  control goes under its name.
- **Home's order is the priority:** the first row is `.home-top`, Get started and Continue side by side (alone, each as
  wide as the page); then the update card, a job in progress; then `.grid`, whose widgets are placed by name
  (`grid-area`: spend, svc, models, logins, maint, claude). A new widget gets a name and a place in the
  `grid-template-areas` of the three widths, in app.css. **Service versions (JON-815)** go inside the update card's
  *What's new* (`#update-releases`, which scrolls inside at 11 rem, 8.5 rem on a phone, so more lines never lengthen the
  page).
- **Widgets are the person's to arrange (JON-946; `static/widgets.js`, `widgets.css`).** Every card of Home carries
  `data-widget="<id>"` (get-started, continue, update-card, spend, models, services, logins, maint, claude, feedback);
  the header, the banners and the sidebar are not widgets. **Customize** (Home's header) turns on edit mode: the tray
  (`#widget-tray`: hidden widgets with *Add back*, *Reset to default*, *Done*; it sticks to the top, and once the page has scrolled past its place it is one row, `.wg-stuck`, found by a 0 px sentinel and an IntersectionObserver on the scrolling element, `#home` or the Terminal's `.tp`, which also gets `scroll-padding-top` = the tray's height + 8 px while editing, JON-974), a bar on each card (a handle, its name, its
  width, *Auto / S / M / L*, *Hide*; *Move up / down* on a phone) and edge handles; the cards' contents are `inert` while
  editing. **Today's layout is the default and is left alone:** with no saved layout (or one equal to the default) the
  markup above lays Home out and the script moves nothing. A saved layout, or edit mode, moves the cards into `#widgets` as one
  grid in layout order (`.wg-custom`): 12 columns from 1100 px, 6 from 768 px, one under it (the breakpoints of
  mobile.css); a card spans whole columns (never fewer than its minimum), and rows are 4 px so a card spans as many as
  it is tall and short cards stack beside a tall one. **Get started and Continue are a pair** (`pair` in the model; `usedSpan`):
  while one is not showing (hidden by the person, or by itself with its own `hidden`), the other at its default span fills the
  row (12 columns, 6 on a tablet) as the page's own CSS does; a span the person set is kept (`sized: true` in the saved
  entry, so a width equal to the default is theirs too; portal/uilayout.py keeps it), and the size label, the keys
  and the edge drag start from the span shown. Reset, or a layout equal to the default, puts every card back in the
  markup. **Two kinds of hidden stay apart:** a card that hides itself (Get started after the first run, Maintenance, the
  Update card without an update) uses its own `hidden` attribute, which the script never touches; the person's choice is the
  class `wg-off`. A card the person hid stays hidden with news to show; one they show still hides itself when empty. The
  header's version and release line (`#home-version`, `#release-line`) say an update is available whether or not the Update
  card is shown; following them shows a hidden card for now (`bnWidgets.peek`, not saved). **The layout is kept per kind of
  screen** (desktop, tablet, phone) in one file of the web app's state dir (`ui-layout.json`, mode 600, written atomically, at
  most 16 KB) through `GET` and `PUT /api/ui/layout` (portal/uilayout.py: the session and `X-Requested-With`; unknown pages,
  screens and widgets refused or dropped, spans and heights clamped; a `PUT` replaces only the screens it names, `null`
  puts one back to the default). localStorage `bn.layout` is only a cache, read before the web app answers so the page does not
  flash. The model (defaults, merge with what was saved, clamp, move, resize, hide, reset, the sentences announced) is plain
  functions in widgets.js, apart from the DOM, so the Code and Terminal pages can take the same engine with their own
  widget table; a widget a later release adds is appended to a saved layout with its default. Keyboard: a handle takes
  the arrows (move), Shift+arrows (resize), H (hide); changes are announced in an `aria-live` region; the checks are
  tests/e2e/browser/checks_widgets.py and the sweep's *home-customize* states.
- **The Terminal tab is the same engine (JON-946).** static/termpage.js builds `#term-page` under the frames from widgets.js's
  terminal table (Terminals fixed, key bar, quick commands, projects). The frames live in `#frames` and are never moved (a
  moved frame reloads): while the page is on, each is positioned over its slot. Views 2 to 4 are `terminal-N` frames opened
  with `bnAnswers.launch("view", N)`, so every address carries the launch gate's one-time token and a reload makes fresh ones.
  The layout is per screen under `pages.terminal` (strict schema in uilayout.py; quick commands are page-level). The key bar
  and quick commands reach a view by `postMessage` to terminal/ttyd-keys.js only. Controls keep the terminal's focus
  (their pointer-down's default is prevented; a click gives the terminal the keyboard back before its key, or the focus report that
  follows would make tmux read an Esc as Alt), are 44 px on touch, and changes are announced in `#term-live`. ttyd focuses
  its terminal each time it connects; ttyd-keys.js says whether a person's click or tap put the focus there (a trusted
  pointerdown in it just before: `navigator.userActivation` counts a key pressed in the web app too), and the page gives the
  keyboard back to its owner otherwise (a control of the page, or the
  terminal a person or the page chose). The stage is `overflow: clip`: a hidden box still scrolls to show a clicked
  terminal, and the frames, placed from the stage's corner, would be off their slots.
- **A widget has a height of its own.** A list that can be long scrolls inside its card (`max-height` and
  `overflow-y: auto`: Continue's lists, the models table, What's new); a detail folds under a `<details>` (the
  *Details* of a setting, the models table, the credentials, *Show the rest* under the long read-only lists).
- **One page, several unrelated panels: tabs.** Models & providers shows Keys, Subscriptions, Local models or Search, one at a time
  (the chips of `.set-minnav`, `showGroup` in settings.js); a search, *Changed from default* or an address opens whatever
  it finds, whichever tab. Any card that needs the same takes `data-group` on its blocks and a chip per group.
- **Browse models is a grid of cards** (`.mb-list`: as many columns as fit, to 1560 px wide). **Local models
  (JON-816)** is a second block in that grid, or its own `.mb-list` above it, with the same row (`.mb-row`).
- **A phone keeps one column** and drops what the tabs, the Code page and Chat already show: Recent shows four, a step
  done is a line, the explanation of the Admin and Files sign-in is the More sheet's.
- **The Code page is an app shell, so its page never scrolls** (`body` is `overflow: hidden`, `.app` is the viewport's
  height): the explorer, Projects, Git, Review, Ports and the chat each scroll inside their own pane. Where it was a
  page of its own, the empty chat, it is two cards (`.wcard`: *Pick up where you left off*, *Projects*) in
  `.welcome-widgets`, shown when the chat pane is 720 px wide or more and the window 760 px tall or more (a container
  query on `.messages`), each at most 200 px (24vh) tall with its list scrolling inside (`.wlist`); a phone or a narrow
  pane keeps the single welcome column. A new Code widget takes that card and list.
- **The Code page's panels are widgets in docks** (JON-946; `code/web/src/layout.ts` is the model,
  `components/Widgets.tsx` the docks and Customize). Today's page is the default, pixel for pixel: the explorer's four
  tabs on the left, the editor in the centre with the terminal below it, the chat on the right. A new panel is a widget
  id in `layout.ts` (`WIDGET_INFO`, the same list in `code/server/userprefs.mjs`) and a case in `widgetBody`
  (`Shell.tsx`); it gets its header, drag handle, eye, keys and tray entry from the docks. Rules: the chat is the only
  widget that cannot be hidden and has no bottom dock; a dock keeps what must stay mounted (the terminal, the editor,
  the chat) behind its tabs; the layout is validated and clamped on every read, in the browser and on the backend, and
  kept per device class (desktop, tablet), never for a phone; a layout equal to the default is not stored. Customize
  is reachable and usable by keyboard alone (`Alt+arrows` move, `Shift+arrows` resize, `H` hides, `Escape` leaves), says
  each change in an `aria-live` line, and honours `prefers-reduced-motion`.
- No horizontal page scroll at any width; the tokens and components are the ones above.

## Do and don't

- **Do** use the tokens. A new colour first becomes a token in both `tokens.css` copies, with its contrast in this
  file.
- **Do** keep the accent for the main button, links, focus, the current place, progress, budgets within their limit
  and switches that are on. Amber and red are for near the limit and over it.
- **Do** put titles in the display serif, and keep body text, controls and numbers in tables in Inter.
- **Don't** add gradients beyond the head wash and the sign-in glow, or new imagery.
- **Don't** load anything from another origin: fonts, styles and images stay same-origin, so the CSP stays as it is.
- **Don't** use `text-transform` on text that tests or screen readers read as words. Use it only on short eyebrow
  labels, as the search groups do.
- **Don't** change the icon. It is the DevOS torus, sized to match the apps.
- **Don't** fade a disabled control below 4.5:1. Use the dashed style.

## Chat (Open WebUI)

Chat is Open WebUI, a third-party app, and it is never forked. Open WebUI has no accent or font setting.

- Its themes (System, Light, Dark and Her) are each person's choice in its own Settings. Its default, System,
  already follows light and dark like the rest of ADE.
- Its only styling hook is `/static/custom.css`, empty by default. The stack fills it (`open-webui/custom.css`, baked
  into the locally built image, see `open-webui/Dockerfile`): variables only, the portal's token values (comments name
  each one). Light and dark set Open WebUI's `--app-bg` and `--app-fg` to `--bg` and `--ink` (the Ink palette in
  dark), set the grey steps Open WebUI uses as text so they keep WCAG AA (the use counts and a stock-vs-ours table are
  in the file), and map its blue utilities (links, focus rings, toggles, buttons) to the teal `--accent`. Text is
  Inter and code JetBrains Mono, from Open WebUI's own `/static/` (Chat's page loads fonts from its own origin
  only), also under the names Open WebUI asks for itself. Colours a person picks in Open WebUI's Settings (and
  OLED) keep their greys and bg/fg but get the teal accent. The Her theme gets only the fonts.
- One rule is not a variable or font face: the voice-call panel (`max-w-lg`, no `mx-auto` in Open WebUI) is centred.
- The fonts are copies of the portal's under `open-webui/fonts/` (a unit test keeps them byte-identical), under the
  SIL Open Font License 1.1 with the licences beside them, as for the portal (see Fonts above).
- The file's first line names the Open WebUI version it was checked against. `tests/test_openwebui.sh` fails when the
  pin moves: re-run `browser/chat-devos-look`, then update the line or drop the file.
- The web app's frame around Chat is ADE's: the "who answers" bar and the voice tip.
