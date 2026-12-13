/**
 * Userscript build: bundles apps/companion/src/main.ts into ONE .user.js
 * file served by TornScope itself at /companion/tornscope-companion.user.js
 * (apps/web/static/companion/). Userscripts must be single files with a
 * ==UserScript== metadata block — esbuild injects @version from the root
 * package.json so installs/updates stay coherent with the release.
 */
import { build } from "esbuild";
import { mkdirSync, readFileSync } from "node:fs";
import { stdout } from "node:process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = join(appDir, "..", "..");
// Own manifest first: the web Docker build stage copies apps/companion
// but (historically) not the repo-root package.json — and workspace
// version coherence (scripts/version-check.mjs, incl. apps/companion)
// guarantees both carry the same release version.
const { version } = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));

const banner = `// ==UserScript==
// @name         TornScope Trading Companion
// @namespace    https://github.com/Cyxno/tornscope
// @version      ${version}
// @description  Read-only TornScope market context overlay for Torn.com (Item Market, Bazaar, Trade). No trading automation, no Torn API key.
// @author       TornScope
// @match        https://www.torn.com/*
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.registerMenuCommand
// @connect      *
// @noframes
// ==/UserScript==`;

const outdir = join(repoRoot, "apps", "web", "static", "companion");
mkdirSync(outdir, { recursive: true });

await build({
  entryPoints: [join(appDir, "src", "main.ts")],
  bundle: true,
  format: "iife",
  target: "es2020",
  platform: "browser",
  banner: { js: banner },
  outfile: join(outdir, "tornscope-companion.user.js"),
  logLevel: "warning",
});

stdout.write(`companion userscript ${version} built -> apps/web/static/companion/tornscope-companion.user.js\n`);
