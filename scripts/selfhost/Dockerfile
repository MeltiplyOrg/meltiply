# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4.2 AS bun
FROM node:24.18.0-bookworm-slim AS runtime-install
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libatomic1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY frontend/app/package.json ./frontend/app/
COPY frontend/public/package.json ./frontend/public/
COPY frontend/shared/package.json ./frontend/shared/
COPY packages/auth/package.json ./packages/auth/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/domain/package.json ./packages/domain/
COPY packages/observability/package.json ./packages/observability/
COPY packages/providers/package.json ./packages/providers/
COPY packages/reporting/package.json ./packages/reporting/
COPY packages/secrets/package.json ./packages/secrets/
COPY packages/storage/package.json ./packages/storage/
COPY workers/api/package.json ./workers/api/
COPY workers/automation/package.json ./workers/automation/
COPY workers/state/package.json ./workers/state/
COPY scripts/selfhost/package.json ./scripts/selfhost/
RUN bun install --frozen-lockfile --production --filter @meltiply/selfhost-runtime --linker=hoisted \
  && rm -rf node_modules/@meltiply node_modules/.bin \
  && find node_modules/@img -maxdepth 1 -name "*musl*" -exec rm -rf {} + \
  && find node_modules -type d -name "@types" -prune -exec rm -rf {} +

FROM node:24.18.0-bookworm-slim AS runtime-dependencies
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libatomic1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production SELFHOST_DATA=/data
COPY --from=runtime-install /app/node_modules ./scripts/selfhost/node_modules

FROM node:24.18.0-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
WORKDIR /source
ENV CI=true
ARG REPORTING_POSTHOG_PROJECT_TOKEN=""
ARG REPORTING_POSTHOG_HOST=""
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY frontend/app/package.json ./frontend/app/
COPY frontend/public/package.json ./frontend/public/
COPY frontend/shared/package.json ./frontend/shared/
COPY packages/auth/package.json ./packages/auth/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/domain/package.json ./packages/domain/
COPY packages/observability/package.json ./packages/observability/
COPY packages/providers/package.json ./packages/providers/
COPY packages/reporting/package.json ./packages/reporting/
COPY packages/secrets/package.json ./packages/secrets/
COPY packages/storage/package.json ./packages/storage/
COPY workers/api/package.json ./workers/api/
COPY workers/automation/package.json ./workers/automation/
COPY workers/state/package.json ./workers/state/
COPY scripts/selfhost/package.json ./scripts/selfhost/
RUN bun install --frozen-lockfile
COPY . .
RUN bun x --no-install tsc --project scripts/selfhost/tsconfig.json
RUN bun run --cwd frontend/app build:production
RUN node scripts/selfhost/build.mjs && node scripts/selfhost/notices.mjs

FROM runtime-dependencies AS runtime
COPY --from=build /source/dist/selfhost ./dist/selfhost
COPY scripts/selfhost/server.mjs scripts/selfhost/runtime.mjs scripts/selfhost/control.mjs scripts/selfhost/admin.mjs scripts/selfhost/jobs.mjs scripts/selfhost/configure.mjs scripts/selfhost/r2-s3-proxy.mjs scripts/selfhost/reporting.mjs scripts/selfhost/workflow-recovery.mjs ./scripts/selfhost/
COPY LICENSE* THIRD_PARTY_NOTICES.md ./
RUN chmod -R a+rX dist/selfhost scripts/selfhost && mkdir /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "scripts/selfhost/server.mjs"]

FROM postgres:18.6-alpine AS database
COPY packages/database/migrations /migrations
COPY scripts/cloudflare-local/postgres/migrate.sh scripts/cloudflare-local/postgres/local-roles.sql scripts/cloudflare-local/postgres/grants.sql /local/
COPY scripts/selfhost/database.sh /local/selfhost.sh
ENTRYPOINT ["sh", "/local/selfhost.sh"]
