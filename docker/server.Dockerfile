# syntax=docker/dockerfile:1.7
# Novio server image: one image, three processes (api | collab | worker), chosen by the command.

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @novio/server...
COPY packages packages
COPY apps/server apps/server
RUN pnpm --filter @novio/server build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @novio/server deploy --legacy --prod /out

FROM node:24-bookworm-slim AS runtime
ARG NOVIO_VERSION=dev
ENV NODE_ENV=production \
    NOVIO_VERSION=${NOVIO_VERSION} \
    MIGRATIONS_DIR=/app/migrations \
    FILES_DIR=/data/files
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/server/dist ./dist
COPY --from=build /repo/packages/db/migrations ./migrations
RUN mkdir -p /data/files && chown -R node:node /data
USER node
VOLUME ["/data/files"]
EXPOSE 3000 3001 3002
ENTRYPOINT ["node", "--enable-source-maps", "dist/main.js"]
CMD ["api"]
