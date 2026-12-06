# Xueness Web UI — the TypeScript server on Node 24 (types stripped at run time, no build step).
FROM node:24-slim AS ts-manifests

WORKDIR /src
COPY ts/ ./ts/
RUN node -e '\
  const fs = require("node:fs"); \
  const path = require("node:path"); \
  const copy = (rel) => { \
    const dst = path.join("/manifests", rel); \
    fs.mkdirSync(path.dirname(dst), { recursive: true }); \
    fs.copyFileSync(rel, dst); \
    fs.utimesSync(dst, 0, 0); \
  }; \
  copy("ts/package.json"); \
  copy("ts/package-lock.json"); \
  for (const dir of ["apps", "packages", "plugins"]) { \
    const base = path.join("ts", dir); \
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) { \
      if (!entry.isDirectory()) continue; \
      const pkg = path.join(base, entry.name, "package.json"); \
      if (fs.existsSync(pkg)) copy(pkg); \
    } \
  }'

FROM node:24-slim

ARG APT_MIRROR=deb.debian.org
ARG NPM_REGISTRY=https://registry.npmjs.org/

WORKDIR /app

# Git panel needs the git binary (read-only status/diff/log against the
# session workspace; the API never runs mutating git subcommands).
# Override APT_MIRROR (e.g. mirrors.tuna.tsinghua.edu.cn) if deb.debian.org is unreachable.
RUN if [ "${APT_MIRROR}" != "deb.debian.org" ]; then \
      sed -i "s|deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*

# Install production dependencies from manifests first so source edits preserve the npm ci layer cache.
COPY --from=ts-manifests /manifests/ts/ ./ts/
RUN npm ci --prefix ts --omit=dev --ignore-scripts --no-audit --no-fund --registry="${NPM_REGISTRY}" \
    && npm cache clean --force

# Only the TypeScript backend + static UI; never bake state, demo output, or secrets.
COPY ts/ ./ts/
COPY webapp/dist/ ./webapp/dist/

# Non-root runtime + persistent data dir.
RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /data/state /data/web-runs \
    && chown -R appuser:appuser /app /data

USER appuser

EXPOSE 8137

VOLUME ["/data"]

# Loopback self-check; no curl dependency (Node's fetch).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8137/api/health',{signal:AbortSignal.timeout(4000)}).then(r=>r.json()).then(b=>process.exit(b.ok===true?0:1),()=>process.exit(1))"]

# NOTE: 0.0.0.0 here is container-local only (single net namespace).
# Reachability from the host is decided by the port publish mapping, which
# compose pins to 127.0.0.1. Direct `docker run` must pass
# -e XUENESS_ALLOW_REMOTE=1 -p 127.0.0.1:8137:8137 or startup refuses.
CMD ["node", "ts/apps/server/src/main.ts", "--project-root", "/app", "--host", "0.0.0.0", "--port", "8137", "--state", "/data/state", "--web-runs", "/data/web-runs"]
