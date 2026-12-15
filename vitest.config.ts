import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- resolved from the web app workspace install (the
// plugin is a web devDependency; root package.json gains only jsdom).
import { svelte } from "./apps/web/node_modules/@sveltejs/vite-plugin-svelte/src/index.js";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // AUD-36 DOM harness: the include scopes .svelte compilation to the
  // component under DOM test. (.svelte.ts rune modules are compiled by
  // the plugin too — see the internal/server alias below; the full
  // node-env web suite passes with this config.)
  plugins: [svelte({ include: [/ItemPicker\.svelte$/], exclude: [/\.svelte\.ts$/] })],
  resolve: {
    alias: [
      { find: /^\$lib\//, replacement: `${r("./apps/web/src/lib")}/` },
      // AUD-36: the root vitest run has no svelte package at the repo
      // root (it is a web-app devDependency), so alias the client
      // entries the compiled component + test import directly.
      { find: /^svelte$/, replacement: r("./apps/web/node_modules/svelte/src/index-client.js") },
      { find: /^svelte\/internal\/client$/, replacement: r("./apps/web/node_modules/svelte/src/internal/client/index.js") },
      { find: /^svelte\/internal\/disclose-version$/, replacement: r("./apps/web/node_modules/svelte/src/internal/disclose-version.js") },
      { find: /^svelte\/internal\/flags\/async$/, replacement: r("./apps/web/node_modules/svelte/src/internal/flags/async.js") },
      { find: /^svelte\/internal\/flags\/legacy$/, replacement: r("./apps/web/node_modules/svelte/src/internal/flags/legacy.js") },
      // The plugin also compiles .svelte.ts rune modules (node-env
      // suites import them); their server runtime needs the same path
      // treatment or vite cannot resolve it from the repo root.
      { find: /^svelte\/internal\/server$/, replacement: r("./apps/web/node_modules/svelte/src/internal/server/index.js") },
      { find: /^@tornscope\/shared$/, replacement: r("./packages/shared/src/index.ts") },
      { find: /^@tornscope\/analytics$/, replacement: r("./packages/analytics/src/index.ts") },
      { find: /^@tornscope\/torn-api$/, replacement: r("./packages/torn-api/src/index.ts") },
      { find: /^@tornscope\/database$/, replacement: r("./packages/database/src/index.ts") },
    ],
  },
  test: {
    environment: "node",
    include: [
      "packages/*/tests/**/*.test.ts",
      "apps/*/tests/**/*.test.ts",
    ],
    // Database/Redis integration tests are skipped unless services are reachable.
    testTimeout: 15000,
    // Deterministic lifecycle: every run with TEST_DATABASE_URL set resets
    // the database to the same baseline (schema drop -> migrate -> demo seed)
    // before any test executes — one lifecycle for local, preflight and CI.
    globalSetup: ["./vitest.global-setup.ts"],
    // Defaults for DB-backed suites: the modules they import read
    // encryption/rate-limit env at load time, before test-file bodies run.
    setupFiles: ["./vitest.setup.ts"],
    // AUD-36/K-1 coverage (WS9, measured 2026-12-15 on the full suite with
    // TEST_DATABASE_URL, src-only include below): lines 74.7% / branches
    // 83.7% / functions 75.5% / statements 74.7%. Per area: shared 97.3,
    // analytics 96.1, web/lib 77.9, api 69.0, worker 69.0, torn-api 67.8,
    // database 52.0, companion 41.5 (lines). Thresholds are a REGRESSION
    // FLOOR set just under the measured values — not a target. NOTE: vitest
    // skips report generation entirely when the run has failing tests, so
    // `pnpm test:coverage` only reports on a green suite.
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: [
        "packages/*/src/**/*.ts",
        "apps/api/src/**/*.ts",
        "apps/worker/src/**/*.ts",
        "apps/web/src/lib/**/*.ts",
        "apps/companion/src/**/*.ts",
      ],
      exclude: ["**/generated/**", "**/*.test.ts"],
      thresholds: {
        lines: 70,
        branches: 78,
        functions: 70,
        statements: 70,
      },
    },
  },
});
