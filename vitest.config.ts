import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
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
