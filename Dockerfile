# syntax=docker/dockerfile:1.7
# Hirz server + web in one image. Base images pinned by digest (PLAN §5.3); Renovate keeps them fresh.
ARG BUILD_IMAGE=node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs22-debian13:nonroot@sha256:c73ddeb03e1dc2d579aa111c83d6699c6b8b487e35c0c631d4a3a20229fc25ee

FROM ${BUILD_IMAGE} AS base
# pnpm 11 reads only pnpm_config_* from the environment (npm_config_* is ignored).
ENV CI=true PNPM_HOME=/pnpm COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    pnpm_config_fetch_timeout=600000 pnpm_config_fetch_retries=5 pnpm_config_network_concurrency=4 \
    pnpm_config_store_dir=/pnpm/store
RUN corepack enable
WORKDIR /app

# ---- full install + web build ----
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/extension/package.json apps/extension/
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/
COPY packages/db/package.json packages/db/
COPY packages/i18n/package.json packages/i18n/
COPY packages/importers/package.json packages/importers/
COPY packages/analysis/package.json packages/analysis/
COPY packages/scoring/package.json packages/scoring/
COPY packages/findings/package.json packages/findings/
# pnpm 11 fetches registry metadata for every lockfile entry (supply-chain policy check) even with a
# frozen lockfile; caching it means a retry after a slow or flaky registry doesn't start from zero.
# The production tree (server + its workspace packages) is installed in the same step, offline from the
# store just filled: cache mounts aren't part of exported layer caches, so a later step can't rely on them
# (a code-only change with a cached install layer would find the metadata cache empty, ADR 0057).
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    --mount=type=cache,id=pnpm-meta,target=/root/.cache/pnpm \
    pnpm install --frozen-lockfile \
 && mkdir /prod && cp -a package.json pnpm-lock.yaml pnpm-workspace.yaml apps packages /prod/ \
 && cd /prod && rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --frozen-lockfile --prod --offline --filter "@hirz/server..."
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm --filter @hirz/web build

# ---- production dependencies only (server and its workspace packages), made in the install step ----
FROM base AS prod-deps
COPY --from=build /prod /app
RUN mkdir -p /data-skel

# ---- runtime: distroless, non-root, no shell ----
FROM ${RUNTIME_IMAGE}
LABEL org.opencontainers.image.title="Hirz" \
      org.opencontainers.image.description="Self-hosted personal & family security posture tracker" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
ENV NODE_ENV=production HIRZ_DATA_DIR=/data HIRZ_WEB_DIR=/app/apps/web/dist HIRZ_PORT=8080
# Workspace packages run as TypeScript via Node's type stripping (ADR 0006). They must stay outside
# node_modules (pnpm symlinks them), so the monorepo layout is kept.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=prod-deps /app/packages/crypto/node_modules ./packages/crypto/node_modules
COPY --from=prod-deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=prod-deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps /app/packages/scoring/node_modules ./packages/scoring/node_modules
COPY --from=prod-deps /app/packages/findings/node_modules ./packages/findings/node_modules
COPY --from=prod-deps /app/packages/i18n/node_modules ./packages/i18n/node_modules
COPY package.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
COPY packages/crypto/package.json ./packages/crypto/
COPY packages/crypto/src ./packages/crypto/src
COPY packages/db/package.json ./packages/db/
COPY packages/db/src ./packages/db/src
COPY packages/db/migrations ./packages/db/migrations
COPY packages/scoring/package.json ./packages/scoring/
COPY packages/scoring/src ./packages/scoring/src
COPY packages/findings/package.json ./packages/findings/
COPY packages/findings/src ./packages/findings/src
COPY packages/i18n/package.json ./packages/i18n/
COPY packages/i18n/src ./packages/i18n/src
# The broker registry parser reuses the CSV reader (ADR 0033); no runtime dependencies of its own.
COPY packages/importers/package.json ./packages/importers/
COPY packages/importers/src ./packages/importers/src
COPY apps/server/package.json ./apps/server/
COPY apps/server/src ./apps/server/src
# Bundled data read at startup (breach playbooks ADR 0011, critical domains ADR 0013, network lists ADR 0024,
# curated data brokers ADR 0033, programs ADR 0035).
COPY data/playbooks ./data/playbooks
COPY data/critical-domains.yml ./data/critical-domains.yml
COPY data/checklist ./data/checklist
COPY data/brokers ./data/brokers
COPY data/programs ./data/programs
COPY data/router-default-passwords.yml data/iot-vendors.yml ./data/
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=prod-deps --chown=65532:65532 /data-skel /data
USER 65532:65532
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.HIRZ_PORT||8080)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["apps/server/src/main.ts"]
