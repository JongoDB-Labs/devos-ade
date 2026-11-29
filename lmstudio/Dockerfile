# DevOS ADE's LM Studio on Linux (lib/runtimes.sh; compose.yaml "lmstudio"). LM Studio is not open source and is never
# shipped: this image holds only what runs it (the same Python base the portal and shared-mcp pin, so its layers are
# shared, with the two libraries LM Studio's programs need); LM Studio itself is the vendor's archive, downloaded at
# install by the user's own stack, checked against the SHA-512 pinned in catalog/runtimes.pins, and installed into
# .state/runtimes/lmstudio/home by `run bootstrap` below, with no network.
# Built from this folder; lib/'s agent and gate come in as the build context "lib" (compose.yaml additional_contexts),
# so the Mac's launchd agent and this container run the same code.
FROM python:3.12-slim@sha256:a6e34c598f2467ed0e9a8d349809fcd8b5c603269512df273a0bb1784edc11b1
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libatomic1 libgomp1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=lib lmstudio-agent.sh lmstudio-gate.py /opt/lmstudio/
COPY run /opt/lmstudio/run
# (a checkout made under umask 077 has 0600 files; the user it runs as is another one)
RUN chmod 0755 /opt/lmstudio /opt/lmstudio/run /opt/lmstudio/lmstudio-agent.sh && chmod 0644 /opt/lmstudio/lmstudio-gate.py
ENV HOME=/lmstudio/home
ENTRYPOINT ["/opt/lmstudio/run"]
CMD ["serve"]
