/**
 * Instance-specific Companion install/update serving (2.15.0 / F1).
 *
 * The built userscript bundle (apps/web/companion-dist/) is served with
 * absolute `@updateURL`/`@downloadURL` metadata injected at serve time.
 * The base URL comes ONLY from operator configuration
 * (`ORIGIN`, falling back to `APP_BASE_URL` — the same variables the
 * production compose stack already sets for the web service). The
 * request Host header is deliberately never trusted to build update
 * URLs: a forged Host must not be able to brick or hijack updates.
 *
 * When no valid canonical origin is configured, the bundle is served
 * as built (installable, but without update metadata) and the response
 * advertises `x-tornscope-update-channel: unconfigured` so Settings and
 * operators can see the state instead of being promised updates that
 * will never arrive.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const COMPANION_INSTALL_PATH = "/companion/tornscope-companion.user.js";
export const COMPANION_BUNDLE_FILENAME = "tornscope-companion.user.js";

export interface CompanionServeEnv {
  ORIGIN?: string;
  APP_BASE_URL?: string;
  TORNSCOPE_COMPANION_BUNDLE_PATH?: string;
}

/**
 * Trusted canonical instance origin from operator env, or null when
 * unset/invalid. ORIGIN wins (it is the browser-facing origin the web
 * service is configured with); APP_BASE_URL is the documented fallback
 * already used across the compose stacks.
 */
export function canonicalInstanceOrigin(env: CompanionServeEnv): string | null {
  for (const raw of [env.ORIGIN, env.APP_BASE_URL]) {
    const value = (raw ?? "").trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch {
      /* invalid operator config — try the fallback variable */
    }
  }
  return null;
}

/**
 * Inject absolute update metadata after the @version line. Returns the
 * (possibly unchanged) bundle text plus the channel state. Idempotent:
 * a bundle that already carries @updateURL is served untouched.
 */
export function injectUpdateMetadata(
  bundleText: string,
  canonicalOrigin: string | null
): { text: string; channel: "instance" | "unconfigured" } {
  if (!canonicalOrigin) return { text: bundleText, channel: "unconfigured" };
  if (/^\/\/\s*@updateURL\s+/m.test(bundleText)) return { text: bundleText, channel: "instance" };
  const base = canonicalOrigin.replace(/\/+$/, "");
  const updateUrl = `${base}${COMPANION_INSTALL_PATH}`;
  const lines = `// @updateURL      ${updateUrl}\n// @downloadURL    ${updateUrl}\n`;
  const versionLine = bundleText.match(/^\/\/\s*@version\s+\S+.*$/m);
  if (!versionLine || versionLine.index === undefined) {
    return { text: bundleText, channel: "unconfigured" };
  }
  const insertAt = versionLine.index + versionLine[0].length + 1; // past the newline
  return { text: bundleText.slice(0, insertAt) + lines + bundleText.slice(insertAt), channel: "instance" };
}

/** Candidate bundle locations (dev, adapter-node prod, explicit override). */
export function bundleCandidates(env: CompanionServeEnv, cwd: string): string[] {
  const override = (env.TORNSCOPE_COMPANION_BUNDLE_PATH ?? "").trim();
  return [
    ...(override ? [override] : []),
    // Docker/dev servers run with cwd=apps/web; a repo-root launch
    // (`node apps/web/build/index.js`) resolves via the apps/web prefix.
    // (No legacy static/ fallback: a stale pre-2.15.0 bundle must never
    // be served after the build moved to companion-dist/.)
    join(cwd, "companion-dist", COMPANION_BUNDLE_FILENAME),
    join(cwd, "apps", "web", "companion-dist", COMPANION_BUNDLE_FILENAME),
  ];
}

export function resolveBundlePath(env: CompanionServeEnv, cwd: string = process.cwd()): string | null {
  for (const candidate of bundleCandidates(env, cwd)) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface CompanionUserscriptResponse {
  status: number;
  contentType: string;
  cacheControl: string;
  updateChannel: "instance" | "unconfigured" | "missing-bundle";
  body: string;
}

/** Build the full install/update response for the current env. Pure IO wrapper. */
export function serveCompanionUserscript(
  env: CompanionServeEnv,
  cwd: string = process.cwd()
): CompanionUserscriptResponse {
  const bundlePath = resolveBundlePath(env, cwd);
  if (!bundlePath) {
    return {
      status: 404,
      contentType: "text/plain; charset=utf-8",
      cacheControl: "no-cache",
      updateChannel: "missing-bundle",
      body: "TornScope Companion bundle is not built on this instance (run the companion build).\n",
    };
  }
  let bundleText: string;
  try {
    bundleText = readFileSync(bundlePath, "utf8");
  } catch {
    return {
      status: 500,
      contentType: "text/plain; charset=utf-8",
      cacheControl: "no-cache",
      updateChannel: "missing-bundle",
      body: "TornScope Companion bundle exists but could not be read on this instance.\n",
    };
  }
  const { text, channel } = injectUpdateMetadata(bundleText, canonicalInstanceOrigin(env));
  return {
    status: 200,
    contentType: "application/javascript; charset=utf-8",
    cacheControl: "no-cache",
    updateChannel: channel,
    body: text,
  };
}
