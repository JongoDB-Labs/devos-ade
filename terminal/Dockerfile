# The optional browser terminal (./stack terminal; compose.terminal.yaml): Claude Code in a sandbox container,
# shown in the portal by ttyd, inside a tmux session that outlives the browser. Built on your computer, never pulled
# from a registry: Debian's packages, Claude Code from npm at the version and SHA-512 checksums in
# claude-code/package-lock.json, ttyd's and gh's release binaries checked against their SHA-256, and your AI
# subscriptions' own tools (the ai-tools stage) pinned and checked the same ways.

# Your AI subscriptions' own tools (tools/install.sh; README "Your AI subscriptions"): Codex, Gemini CLI, Copilot CLI,
# Cursor CLI and Grok Build, each the provider's unmodified client at the version and checksum pinned below (npm ones by
# their lockfiles in tools/). A stage of its own, with no APT_REFRESH: the weekly refresh of the image's packages never
# downloads them again — only a new pin does. And each tool once installed is kept in this stage's own build cache
# (the cache mount below), under the hash of its pins: when Docker runs the stage again for an edit of install.sh (or
# of its npm flags), the tools whose pins stayed are copied from there, never downloaded again, and the others install
# side by side. TERMINAL_AI_TOOLS in .env (BN_AI_TOOLS: all, none or a comma list) chooses which go in; Claude Code is
# always there. Signing in happens later, in the sandbox, with each tool's own flow.
FROM node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4 AS ai-tools
RUN apt-get -o Acquire::Retries=5 update && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
ARG BN_AI_TOOLS=all
ARG CODEX_VERSION=0.172.0
ARG CODEX_SHA256_AMD64=63e3b00065ed7f62166d0522e17f663cb866a31d80d03e63365482ed34a1d991
ARG CODEX_SHA256_ARM64=faf17b8071927f33346a805dc8cb45de4e08c0d75cf0e5e68cecddca28b8861e
ARG COPILOT_VERSION=1.0.116
ARG COPILOT_SHA256_AMD64=ffea833980a9767a18aff7fd8459085a044266c26ca6a9edafe59cdcff718c79
ARG COPILOT_SHA256_ARM64=ba3207afd858a93b63c5ccd83c53f43fdb20fc00fd43260a532fb14b5f8d0776
# (Cursor publishes no checksum: these are the SHA-256 of the files its installer pointed to on 2026-10-23)
ARG CURSOR_VERSION=2026.10.22-27dcf5f
ARG CURSOR_SHA256_AMD64=85296944e4600a83c4b764f578d1502bf9c416db200d33a593e8f3ecabfdc294
ARG CURSOR_SHA256_ARM64=22a36df9720830668ccd4d707e5190204ab9c8a0efb2f068cc914895f804d3ec
COPY tools/ /tmp/tools/
RUN --mount=type=cache,id=devos-ade-ai-tools,target=/var/cache/bn-tools,sharing=locked sh /tmp/tools/install.sh

FROM node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4

# ./stack passes the ISO week (lib/terminal.sh): a new value invalidates Docker's cache from here on, so Debian's
# security fixes reach the packages below at most a week late (the next ./stack setup, update or terminal enable).
# make: Run & test runs a Makefile's targets with it (bn-coded: the image's own /usr/bin/make). netcat-openbsd: ssh's
# way through the egress proxy (an HTTP CONNECT: bin/bn-ssh-proxy, ssh_config).
ARG APT_REFRESH=unset
RUN apt-get -o Acquire::Retries=5 update \
 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates curl git openssh-client tmux ncurses-term ripgrep less \
      nano jq procps unzip python3 python3-pip python3-venv make netcat-openbsd \
 && rm -rf /var/lib/apt/lists/*

# ttyd: the terminal in the browser (xterm.js is compiled into the binary; nothing is fetched at runtime).
ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256_AMD64=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55
ARG TTYD_SHA256_ARM64=b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
      amd64) a=x86_64; sum="$TTYD_SHA256_AMD64" ;; \
      arm64) a=aarch64; sum="$TTYD_SHA256_ARM64" ;; \
      *) echo "ttyd: no pinned checksum for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/ttyd "https://github.com/tsl0922/ttyd/releases/download/$TTYD_VERSION/ttyd.$a"; \
    echo "$sum  /tmp/ttyd" | sha256sum -c -; \
    install -m 755 /tmp/ttyd /usr/local/bin/ttyd; rm /tmp/ttyd; ttyd --version

# gh, the GitHub CLI: its release tarball checked against its SHA-256. It is never logged in here: the gh on PATH is
# bin/bn-gh, which gives this one (/usr/local/lib/gh/gh) your login for one command at a time, and only for a GitHub
# host you let Claude use (Git panel › Hosts) — through the same broker as git's, each use in Activity.
ARG GH_VERSION=2.106.0
ARG GH_SHA256_AMD64=a476449fa9625413c54a3734eded62e9e480e49f421ff08e7f3b3879c059a033
ARG GH_SHA256_ARM64=5e8a0c51e1a8345f36bd0b8bb88604b6a5388df16f3ab3e3b9b6d794fa223a67
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
      amd64) a=amd64; sum="$GH_SHA256_AMD64" ;; \
      arm64) a=arm64; sum="$GH_SHA256_ARM64" ;; \
      *) echo "gh: no pinned checksum for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    d="gh_${GH_VERSION}_linux_$a"; \
    curl -fsSL -o /tmp/gh.tgz "https://github.com/cli/cli/releases/download/v$GH_VERSION/$d.tar.gz"; \
    echo "$sum  /tmp/gh.tgz" | sha256sum -c -; \
    tar -xzf /tmp/gh.tgz -C /tmp "$d/bin/gh"; \
    install -D -m 755 "/tmp/$d/bin/gh" /usr/local/lib/gh/gh; rm -rf /tmp/gh.tgz "/tmp/$d"; \
    /usr/local/lib/gh/gh --version | grep -qF "gh version $GH_VERSION "

# ttyd's own page, served with --index: the same page plus a viewport for phones and a DevOS ADE icon (ttyd-page.py).
# Its inline script must hash to this: the main Caddy's CSP for the terminal host allows that script, the clipboard
# script (ttyd-clipboard.js, added as a second one) and the keys script (ttyd-keys.js, a third: the Terminal tab's key
# bar and quick commands) alone (caddy/Caddyfile, terminal_page — the same values), so a new ttyd or a changed script
# stops the build until both places are updated.
ARG TTYD_PAGE_SCRIPT_SHA256=qpCL1JTmm6ktW0DnjpSILM7GnS2fO8/e+XjSlYJuQzQ=
ARG TTYD_CLIPBOARD_SCRIPT_SHA256=iUPenlnB5SBdRL+lXj0I/ENbfNpYOI7jbZp3sqCZNBs=
ARG TTYD_KEYS_SCRIPT_SHA256=qJGxzdxU0nRBFeW9Gx+3v2LuwuxVqdUMLiUhE3LEMsg=
COPY ttyd-page.py ttyd-clipboard.js ttyd-keys.js /tmp/
RUN set -eu; ttyd -p 7682 -i lo true >/dev/null 2>&1 & pid=$!; \
    for _ in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -o /tmp/ttyd.html http://127.0.0.1:7682/ && break; sleep 0.5; done; \
    kill "$pid"; mkdir -p /usr/local/share/devos-ade; \
    python3 /tmp/ttyd-page.py /tmp/ttyd.html /usr/local/share/devos-ade/ttyd.html "$TTYD_PAGE_SCRIPT_SHA256" /tmp/ttyd-clipboard.js "$TTYD_CLIPBOARD_SCRIPT_SHA256" /tmp/ttyd-keys.js "$TTYD_KEYS_SCRIPT_SHA256"; \
    rm /tmp/ttyd.html /tmp/ttyd-page.py /tmp/ttyd-clipboard.js /tmp/ttyd-keys.js; chmod 644 /usr/local/share/devos-ade/ttyd.html

# Claude Code: npm ci refuses any tarball whose checksum differs from the lockfile (the platform's native binary
# included). No auto-update in the container (read-only); ./stack update rebuilds with the next pinned version.
COPY claude-code/package.json claude-code/package-lock.json /opt/claude-code/
RUN cd /opt/claude-code && npm ci --no-audit --no-fund --loglevel=error --fetch-retries=5 --fetch-retry-maxtimeout=120000 --fetch-timeout=300000 --cache /tmp/npm-cache && rm -rf /tmp/npm-cache \
 && ln -s /opt/claude-code/node_modules/.bin/claude /usr/local/bin/claude && claude --version

# The AI tools of the stage above, read-only like everything here; their commands on PATH are the launchers in bin/
# (claude-sub, codex, gemini, copilot, cursor-agent, grok), which only choose each one's config folder, leave the
# stack's own variables out and keep its self-updates off (the image pins it). Gemini CLI's system settings (they
# outrank yours) only turn its auto-update off; the Code page's sessions get a second file (gemini-code-settings.json,
# named by GEMINI_CLI_SYSTEM_SETTINGS_PATH in bn-coded) that also turns its YOLO mode and project .env files off. Chat's sessions get a third (gemini-chat-settings.json): no
# tool at all, no hook, no MCP server, no discovery command. A system file outranks the user's and the folder's.
COPY --from=ai-tools --chown=0:0 /out/ /usr/local/lib/bn-tools/
COPY tools/gemini-settings.json /etc/gemini-cli/settings.json
COPY tools/gemini-code-settings.json /etc/gemini-cli/code-settings.json
COPY tools/gemini-chat-settings.json /etc/gemini-cli/chat-settings.json

# The Code page's spawn server (bin/bn-coded.mjs: Node built-ins only) listens in /run/bn-code — the code-socket volume
# (compose.terminal.yaml), shared with the code container alone while ./stack code is on; bn-terminal always starts it.
# Its preview proxy (bin/bn-preview.mjs, likewise) listens in /run/bn-preview — the preview-socket volume, shared with
# the terminal's gateway alone.
# You, inside: the same uid/gid as on your computer (TERMINAL_UID/GID from ./stack), so files in the workspace
# folder stay yours. The node image's own user (uid 1000) goes first. The home folder is the terminal-home volume
# (Claude Code's settings and history, shell history, your subscriptions' sign-ins); it starts empty: the settings
# below live in /etc. Your subscriptions' sign-in folders are folders of yours here, mode 700: a new home takes them,
# and Chat's sandbox's own sign-in volumes (compose.code.yaml subs-chat-*) take their owner from them; /run/bn-chat is
# Chat's sandbox's socket folder (compose.code.yaml subs-chat).
ARG BN_UID=10104
ARG BN_GID=10104
RUN set -eu; userdel -r node 2>/dev/null || true; \
    getent group "$BN_GID" >/dev/null || groupadd -g "$BN_GID" claude; \
    useradd -o -M -d /home/claude -s /bin/bash -u "$BN_UID" -g "$BN_GID" claude; \
    subs="/home/claude/.claude-subscription /home/claude/.codex /home/claude/.copilot /home/claude/.cursor /home/claude/.config/cursor /home/claude/.grok /home/claude/.gemini"; \
    mkdir -p /home/claude /workspace /run/bn-ttyd /run/bn-code /run/bn-preview /run/bn-chat $subs; \
    chown "$BN_UID:$BN_GID" /home/claude /home/claude/.config /workspace /run/bn-ttyd /run/bn-code /run/bn-preview /run/bn-chat $subs; \
    chmod 700 /home/claude /run/bn-ttyd /run/bn-code /run/bn-preview /run/bn-chat $subs
COPY tmux.conf /etc/tmux.conf
COPY bashrc /etc/devos-ade.bashrc
COPY ssh_config /etc/ssh/ssh_config.d/devos-ade.conf
# git's credential helper for every git here (bin/bn-git-credential: it keeps nothing; it answers only for a git host
# you let Claude use, through the Code page; the built-in git server's certificate is the CA for gateway:8093 alone), and the
# well-known git hosts' SSH host keys
COPY gitconfig /etc/gitconfig
COPY ssh_known_hosts /etc/ssh/ssh_known_hosts
COPY bin/ /usr/local/bin/
# Claude Code's managed settings for every claude here — the terminal's, devos-claude's and the Code page's. They
# outrank every other settings tier (permission rules, hooks, the mode), so nothing in the sandbox may change them:
# root's file in root's folder, on a read-only image. This one (auto mode off) is the default; compose.terminal.yaml
# mounts one of managed/*.json over it, read-only, chosen on your computer from Settings' auto mode switches. Behind a
# custom base URL Claude Code counts auto mode as available and would start in it, or hand Plan mode's writing commands
# to its classifier.
COPY managed/off.json /etc/claude-code/managed-settings.json
RUN chmod 755 /etc/claude-code && chmod 644 /etc/claude-code/managed-settings.json \
 && chmod 644 /etc/tmux.conf /etc/devos-ade.bashrc /etc/ssh/ssh_config.d/devos-ade.conf /etc/gitconfig /etc/ssh/ssh_known_hosts \
 && chmod 755 /usr/local/bin/devos-claude /usr/local/bin/claude-bedrock /usr/local/bin/bn-terminal \
      /usr/local/bin/bn-session /usr/local/bin/bn-coded.mjs /usr/local/bin/bn-preview.mjs /usr/local/bin/bn-ssh-proxy /usr/local/bin/bn-git-credential /usr/local/bin/project \
      /usr/local/bin/bn-gh /usr/local/bin/claude-sub /usr/local/bin/subscriptions /usr/local/bin/codex /usr/local/bin/gemini \
      /usr/local/bin/copilot /usr/local/bin/cursor-agent /usr/local/bin/grok \
 && chmod 755 /etc/gemini-cli && chmod 644 /etc/gemini-cli/settings.json /etc/gemini-cli/code-settings.json /etc/gemini-cli/chat-settings.json \
 && ln -s bn-gh /usr/local/bin/gh && gh --version | grep -qF "gh version $GH_VERSION " \
 && make --version >/dev/null && test -x /usr/bin/nc.openbsd \
 && printf '\n# DevOS ADE terminal\n[ -r /etc/devos-ade.bashrc ] && . /etc/devos-ade.bashrc\n' >> /etc/bash.bashrc

ENV LANG=C.UTF-8 HOME=/home/claude SHELL=/bin/bash NPM_CONFIG_PREFIX=/home/claude/.local \
    PATH=/home/claude/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER claude
WORKDIR /workspace
# ttyd listens on a UNIX socket only (bn-terminal; the terminal-socket volume, shared with its gateway alone)
HEALTHCHECK --interval=10s --timeout=5s --retries=6 --start-period=60s --start-interval=1s \
  CMD curl -fsS -o /dev/null --unix-socket /run/bn-ttyd/ttyd.sock http://terminal/ || exit 1
CMD ["bn-terminal"]
