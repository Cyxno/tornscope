# TornScope worker - same build as the API, different entry point.

FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/analytics/package.json packages/analytics/
COPY packages/torn-api/package.json packages/torn-api/
COPY packages/database/package.json packages/database/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --filter @tornscope/worker... --ignore-scripts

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
COPY apps/worker apps/worker
RUN pnpm --filter @tornscope/database generate \
  && pnpm --filter @tornscope/worker... build

# AUD-42: runtime image slims the build tree — prod-only dependencies
# (no devDependencies), no tests, no sourcemaps. A fresh prod-only
# install is used instead of `pnpm prune --prod`: in a filtered workspace
# install prune drops the per-package production symlinks as well
# (verified locally against a simulated build tree). The generated
# Prisma client lives in packages/database/src/generated, outside
# node_modules, so the reinstall cannot clobber it.
FROM build AS pruned
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && CI=true pnpm install --prod --frozen-lockfile --filter @tornscope/worker... --ignore-scripts \
 && find apps packages -type d \( -name tests -o -name test -o -name __tests__ \) -prune -exec rm -rf {} \; \
 && find apps packages -type f \( -name "*.test.*" -o -name "*.spec.*" -o -name "*.map" -o -name "*.tsbuildinfo" \) -exec rm -f {} \;

FROM base AS runtime
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
ENV NODE_ENV=production
RUN addgroup -S tornscope && adduser -S tornscope -G tornscope
COPY --from=pruned --chown=tornscope:tornscope /app ./
USER tornscope
WORKDIR /app/apps/worker
CMD ["node", "dist/index.js"]
