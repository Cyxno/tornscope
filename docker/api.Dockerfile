# TornScope API - multi-stage production build.
# Stage "migrator" runs prisma migrate deploy at container start of the
# compose migration service.

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS base
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/analytics/package.json packages/analytics/
COPY packages/torn-api/package.json packages/torn-api/
COPY packages/database/package.json packages/database/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @tornscope/api... --ignore-scripts

FROM base AS build
# Deployed commit identifier, injected by docker compose from the environment.
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages ./packages
COPY --from=deps /app/apps ./apps
COPY tsconfig.base.json tsconfig.json ./
COPY packages/shared packages/shared
COPY packages/analytics packages/analytics
COPY packages/torn-api packages/torn-api
COPY packages/database packages/database
COPY apps/api apps/api
RUN pnpm --filter @tornscope/database generate \
  && pnpm --filter @tornscope/api... build

# AUD-42: runtime image slims the build tree — prod-only dependencies
# (no devDependencies), no tests, no sourcemaps. A fresh prod-only
# install is used instead of `pnpm prune --prod`: in a filtered workspace
# install prune drops the per-package production symlinks as well
# (verified locally against a simulated build tree). The generated
# Prisma client lives in packages/database/src/generated, outside
# node_modules, so the reinstall cannot clobber it. The migrator stage
# below deliberately keeps copying the UNPRUNED build stage: the prisma
# CLI it runs is a devDependency of @tornscope/database.
FROM build AS pruned
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && CI=true pnpm install --prod --frozen-lockfile --filter @tornscope/api... --ignore-scripts \
 && find apps packages -type d \( -name tests -o -name test -o -name __tests__ \) -prune -exec rm -rf {} \; \
 && find apps packages -type f \( -name "*.test.*" -o -name "*.spec.*" -o -name "*.map" -o -name "*.tsbuildinfo" \) -exec rm -f {} \;

FROM base AS migrator
ENV NODE_ENV=production
# AUD-42 (F-5): the migrator no longer runs as root. HOME/cache point at /tmp
# (compose mounts tmpfs there and keeps the rootfs read-only) so npx/prisma
# cache writes never need a writable home directory.
ENV HOME=/tmp XDG_CACHE_HOME=/tmp/.cache
RUN addgroup -S tornscope && adduser -S tornscope -G tornscope
WORKDIR /app
COPY --from=build --chown=tornscope:tornscope /app ./
USER tornscope
WORKDIR /app/packages/database
CMD ["npx", "prisma", "migrate", "deploy"]

FROM base AS runtime
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
ENV NODE_ENV=production
RUN addgroup -S tornscope && adduser -S tornscope -G tornscope
COPY --from=pruned --chown=tornscope:tornscope /app ./
USER tornscope
EXPOSE 3000
WORKDIR /app/apps/api
CMD ["node", "dist/index.js"]
