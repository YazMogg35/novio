# syntax=docker/dockerfile:1.7
# Novio in one image: Caddy (web app + proxy), api, collab, worker and the daily backups, started
# and watched by docker/novio-entrypoint.sh. PostgreSQL and Redis stay in their official images.

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/

FROM base AS server
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @novio/server...
COPY packages packages
COPY apps/server apps/server
RUN pnpm --filter @novio/server build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @novio/server deploy --legacy --prod /out

FROM base AS web
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @novio/web...
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @novio/web build

FROM caddy:2 AS caddy

FROM node:24-bookworm-slim AS runtime
# pg_dump of the same major version as the database (PostgreSQL 16, from the PGDG repository).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
       https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
       >/etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-16 tini \
    && apt-get purge -y curl gnupg && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
ARG NOVIO_VERSION=dev
ENV NODE_ENV=production \
    NOVIO_VERSION=${NOVIO_VERSION} \
    MIGRATIONS_DIR=/app/migrations \
    FILES_DIR=/data/files \
    API_UPSTREAM=127.0.0.1:3000 \
    COLLAB_UPSTREAM=127.0.0.1:3001 \
    XDG_DATA_HOME=/tmp/caddy \
    XDG_CONFIG_HOME=/tmp/caddy
WORKDIR /app
COPY --from=server /out/package.json ./package.json
COPY --from=server /out/node_modules ./node_modules
COPY --from=server /repo/apps/server/dist ./dist
COPY --from=server /repo/packages/db/migrations ./migrations
COPY --from=web /repo/apps/web/dist /srv
COPY docker/Caddyfile /etc/caddy/Caddyfile
COPY docker/backup-loop.sh /usr/local/bin/backup-loop.sh
COPY docker/novio-entrypoint.sh /usr/local/bin/novio-entrypoint.sh
RUN mkdir -p /data/files /backups && chown -R node:node /data /backups
VOLUME ["/data/files", "/backups"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "Promise.all(['http://127.0.0.1:8080/api/health','http://127.0.0.1:3001/','http://127.0.0.1:3002/'].map(u=>fetch(u).then(r=>{if(!r.ok)throw 0}))).then(()=>process.exit(0),()=>process.exit(1))"
ENTRYPOINT ["tini", "--", "bash", "/usr/local/bin/novio-entrypoint.sh"]
