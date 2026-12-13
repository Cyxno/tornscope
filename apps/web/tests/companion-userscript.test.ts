import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalInstanceOrigin,
  injectUpdateMetadata,
  serveCompanionUserscript,
} from "../src/lib/server/companion-userscript";

/**
 * F1 contracts: instance-specific absolute update metadata comes from
 * operator env only (never a request Host), is idempotent, and honestly
 * reports "unconfigured" instead of promising updates that cannot work.
 */

const BUNDLE = [
  "// ==UserScript==",
  "// @name         TornScope Trading Companion",
  "// @version      2.15.0",
  "// @match        https://www.torn.com/*",
  "// ==/UserScript==",
  "console.log('bundle');",
  "",
].join("\n");

describe("canonicalInstanceOrigin", () => {
  it("prefers ORIGIN, falls back to APP_BASE_URL, normalizes to origin", () => {
    expect(canonicalInstanceOrigin({ ORIGIN: "https://ts.example.com/", APP_BASE_URL: "https://other.example.com" })).toBe("https://ts.example.com");
    expect(canonicalInstanceOrigin({ APP_BASE_URL: "https://ts.example.com/path" })).toBe("https://ts.example.com");
    expect(canonicalInstanceOrigin({ ORIGIN: "", APP_BASE_URL: "https://ts.example.com" })).toBe("https://ts.example.com");
  });

  it("returns null for unset/invalid config (no Host-header fallback exists by design)", () => {
    expect(canonicalInstanceOrigin({})).toBeNull();
    expect(canonicalInstanceOrigin({ ORIGIN: "not a url", APP_BASE_URL: "" })).toBeNull();
    expect(canonicalInstanceOrigin({ ORIGIN: "ftp://ts.example.com" })).toBeNull();
  });
});

describe("injectUpdateMetadata", () => {
  it("injects absolute @updateURL/@downloadURL after @version when configured", () => {
    const { text, channel } = injectUpdateMetadata(BUNDLE, "https://ts.example.com");
    expect(channel).toBe("instance");
    expect(text).toContain("// @updateURL      https://ts.example.com/companion/tornscope-companion.user.js");
    expect(text).toContain("// @downloadURL    https://ts.example.com/companion/tornscope-companion.user.js");
    // version line stays first among injected lines and parses before them
    expect(text.indexOf("@version")).toBeLessThan(text.indexOf("@updateURL"));
  });

  it("serves the bundle unchanged and reports unconfigured without a canonical origin", () => {
    const { text, channel } = injectUpdateMetadata(BUNDLE, null);
    expect(channel).toBe("unconfigured");
    expect(text).toBe(BUNDLE);
    expect(text).not.toContain("@updateURL");
  });

  it("is idempotent on bundles that already carry @updateURL", () => {
    const once = injectUpdateMetadata(BUNDLE, "https://ts.example.com").text;
    const twice = injectUpdateMetadata(once, "https://other.example.com");
    expect(twice.text).toBe(once);
    expect(twice.channel).toBe("instance");
  });
});

describe("serveCompanionUserscript", () => {
  it("serves the built bundle with injected metadata + javascript content type", () => {
    const dir = mkdtempSync(join(tmpdir(), "ts-companion-"));
    mkdirSync(join(dir, "companion-dist"), { recursive: true });
    writeFileSync(join(dir, "companion-dist", "tornscope-companion.user.js"), BUNDLE);
    const res = serveCompanionUserscript({ ORIGIN: "https://ts.example.com" }, dir);
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("application/javascript");
    expect(res.updateChannel).toBe("instance");
    expect(res.body).toContain("https://ts.example.com/companion/tornscope-companion.user.js");
  });

  it("404s honestly when no bundle exists (dev forgot the companion build)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ts-companion-empty-"));
    const res = serveCompanionUserscript({ ORIGIN: "https://ts.example.com" }, dir);
    expect(res.status).toBe(404);
    expect(res.updateChannel).toBe("missing-bundle");
  });
});
