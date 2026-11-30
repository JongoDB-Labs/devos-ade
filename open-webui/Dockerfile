# Open WebUI as pinned, with the Python runner's packages vendored into it (vendor.py, packages.txt). Chat's page
# reaches only Open WebUI itself (caddy/Caddyfile chat_csp), so its Python runner (Pyodide, in a sandboxed frame:
# chat_runtime) loads these wheels from /pyodide/ here, never from the CDN its lock names. Built locally (compose.yaml:
# <project>/open-webui:local, pull_policy never — no registry image can take its name), never pushed; ./stack setup,
# update and up build it. The pin: compose.yaml passes `image` (the same as this default; tests/test_openwebui.sh).
ARG image=ghcr.io/open-webui/open-webui:v0.13.5-slim@sha256:f5c36d2d6c39fa6dac100ef6907d741b9571ab3d7be2368a06fa6fc13c35e25f
FROM ${image}
# (what ./stack update checks: the container runs a build on the base image this release pins — lib/versions.sh)
ARG image
LABEL dev.devos-ade.base-image="${image}"
# (./stack passes a new value only to try again what a build before left out — a download that failed; else the
# cached layer stands: the image's lock, and so every wheel, is the same)
ARG BN_VENDOR_TRY=0
USER root
COPY vendor.py packages.txt /tmp/bn-vendor/
# Each wheel from the lock's own URL, checked against the lock's sha256 (vendor.py: bounded, nothing it downloads is
# run); one that fails is left out, said in this build's log and in /opt/bn-vendor (vendored.json, vendored.txt: what
# ./stack status reads — outside what Open WebUI serves) — the build goes on. Pyodide's own console pages go: a page
# of the public route (caddy/Caddyfile chat_runtime) that runs what it is given has no place there.
RUN echo "vendor: try ${BN_VENDOR_TRY}" \
 && python3 -I /tmp/bn-vendor/vendor.py /app/build/pyodide /tmp/bn-vendor/packages.txt /opt/bn-vendor \
 && rm -rf /tmp/bn-vendor \
 && rm -f /app/build/pyodide/console.html /app/build/pyodide/console-v2.html
# DevOS look (JON-501, custom.css, docs/design.md). Where Open WebUI 0.13.5 serves /static/custom.css from: app.html links
# /static/custom.css and main.py mounts /static on STATIC_DIR = backend/open_webui/static; at every start config.py unlinks
# the files at STATIC_DIR's top level and copies FRONTEND_BUILD_DIR/static (here /app/build/static, from the frontend
# build stage) over it, subfolders included. So a file put in /app/build/static survives the start-up copy and is what
# /static/... returns; one put in backend/open_webui/static would be deleted or replaced. The build's own custom.css is
# empty: this one replaces it. The fonts (Inter, JetBrains Mono: SIL OFL 1.1, licences beside them) are copies of the
# portal's (tests/test_openwebui.sh keeps them byte-identical), loaded by custom.css from /static/devos-fonts/ (Chat's
# font-src is 'self'). A COPY of the build context, so compose.yaml gains no additional_contexts.
COPY custom.css /app/build/static/custom.css
COPY fonts/ /app/build/static/devos-fonts/
RUN chmod -R a+rX /app/build/static/custom.css /app/build/static/devos-fonts
USER 0:0
