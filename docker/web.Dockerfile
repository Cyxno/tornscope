# TornScope web - SvelteKit with adapter-node.

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS base
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/companion/package.json apps/companion/
RUN pnpm install --frozen-lockfile --filter @tornscope/web... --filter @tornscope/companion --ignore-scripts

FROM base AS build
ARG API_BASE_URL=http://api:3000
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
ENV API_BASE_URL=$API_BASE_URL
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages ./packages
COPY --from=deps /app/apps ./apps
COPY tsconfig.base.json tsconfig.json ./
COPY package.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
COPY apps/companion apps/companion
# Companion userscript builds into apps/web/companion-dist; the web server
# serves it (with instance update metadata) at /companion/tornscope-companion.user.js.
RUN pnpm --filter @tornscope/shared build \
  && pnpm --filter @tornscope/companion build \
  && pnpm --filter @tornscope/web build

# AUD-42: runtime image slims the build tree — prod-only dependencies
# (no devDependencies or build tooling), no tests, no sourcemaps, and
# no .svelte-kit build intermediates (adapter-node serves only build/,
# which bundles its server runtime; the companion bundle stays at
# apps/web/companion-dist, served by the web server). A fresh prod-only
# install is used instead of `pnpm prune --prod`: in a filtered
# workspace install prune drops the per-package production symlinks as
# well (verified locally against a simulated build tree).
FROM build AS pruned
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules apps/web/.svelte-kit \
 && CI=true pnpm install --prod --frozen-lockfile --filter @tornscope/web... --ignore-scripts \
 && find apps packages -type d \( -name tests -o -name test -o -name __tests__ \) -prune -exec rm -rf {} \; \
 && find apps packages -type f \( -name "*.test.*" -o -name "*.spec.*" -o -name "*.map" -o -name "*.tsbuildinfo" \) -exec rm -f {} \;

FROM base AS runtime
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
ENV NODE_ENV=production
ENV PORT=5173
RUN addgroup -S tornscope && adduser -S tornscope -G tornscope
COPY --from=pruned --chown=tornscope:tornscope /app ./
USER tornscope
EXPOSE 5173
WORKDIR /app/apps/web
CMD ["node", "build/index.js"]
