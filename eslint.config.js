import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: [
      "**/dist/",
      "**/node_modules/",
      "**/generated/",
      "**/.svelte-kit/",
      "**/build/",
      "**/*.conf.js",
      "packages/database/src/generated/**",
      "scripts/**",
      "**/*.js",
      "**/*.svelte",
    ],
  },
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      // AUD-57/B1 measured 2026-12-15: exactly ONE explicit any in hand-written
      // src (worker notifications fetch) — migrated to the torn-api client in
      // AUD-41, so the rule now errors in src. Test fake req/reply builders
      // keep their exemption in the tests block below (8 measured sites).
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-empty-object-type": "off",
      // AUD-57 measured 1.461 no-non-null-assertion hits (2026-12-15): the
      // guard-then-`!` idiom under noUncheckedIndexedAccess is pervasive and
      // deliberate — enabling this rule is rejected with that telling. (The
      // previous key `non-null-type-assertion` named no real rule.)
      "@typescript-eslint/no-non-null-assertion": "off",
      "no-console": "off",
      "no-undef": "off",
      "no-useless-assignment": "off",
    },
  },
  {
    files: ["**/*.svelte", "**/*.test.ts", "**/tests/**"],
    rules: { "@typescript-eslint/no-unused-vars": "off", "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // Playwright browser fixture harness: Node script that also holds
    // browser-context callbacks (page.evaluate) — declare both worlds.
    files: ["apps/companion/tests/browser/**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        URL: "readonly",
        window: "readonly",
        document: "readonly",
        fetch: "readonly",
        Event: "readonly",
      },
    },
  }
);
