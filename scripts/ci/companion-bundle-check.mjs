#!/usr/bin/env node
/**
 * Companion bundle check (2.15.0 / F2).
 *
 * Fails unless the built userscript exists at
 * apps/web/companion-dist/tornscope-companion.user.js and its metadata
 * banner is coherent with the Companion manifest: @name present,
 * @version === apps/companion/package.json version, @match present,
 * and the bundle is a single self-contained IIFE (no external @require).
 * Run by the root build and CI so a stale/missing bundle can never be
 * shipped silently from a non-Docker path again.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const bundlePath = join(repoRoot, "apps", "web", "companion-dist", "tornscope-companion.user.js");
const manifestPath = join(repoRoot, "apps", "companion", "package.json");

function fail(message) {
  console.error(`::error::companion bundle check: ${message}`);
  process.exit(1);
}

if (!existsSync(bundlePath)) {
  fail(`bundle missing at ${bundlePath} — run: pnpm --filter @tornscope/companion build`);
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const text = readFileSync(bundlePath, "utf8");
const bannerEnd = text.indexOf("// ==/UserScript==");
if (bannerEnd === -1) fail("userscript metadata block terminator not found");
const banner = text.slice(0, bannerEnd);

const version = banner.match(/^\/\/\s*@version\s+(\S+)/m)?.[1];
if (!version) fail("@version missing from userscript banner");
if (version !== manifest.version) {
  fail(`@version ${version} != apps/companion/package.json version ${manifest.version} (stale bundle?)`);
}
if (!/^\/\/\s*@name\s+TornScope Trading Companion\s*$/m.test(banner)) fail("@name missing/incorrect in banner");
if (!/^\/\/\s*@match\s+https:\/\/www\.torn\.com\/\*\s*$/m.test(banner)) fail("@match for Torn.com missing in banner");
if (/^\/\/\s*@require\s+/m.test(banner)) fail("bundle must be single-file: @require found in banner");
if (!text.includes("GM_xmlhttpRequest") && !text.includes("xmlHttpRequest")) {
  fail("bundle does not appear to contain the manager HTTP transport");
}

console.log(`companion bundle OK: ${bundlePath} (@version ${version})`);
