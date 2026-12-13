/**
 * Userscript-manager compatibility bridge (Fase 1 / F3).
 *
 * One internal contract over the two manager API generations:
 *  - LEGACY (Tampermonkey/Violentmonkey classic): synchronous globals
 *    `GM_getValue`/`GM_setValue`/`GM_deleteValue`/`GM_registerMenuCommand`
 *    plus callback-style `GM_xmlhttpRequest(details)` with onload/onerror.
 *  - MODERN (Tampermonkey `GM.*`, Violentmonkey, Greasemonkey 4+):
 *    Promise-based `GM.getValue/setValue/deleteValue/xmlHttpRequest/
 *    registerMenuCommand` on the `GM` object.
 *
 * Storage discipline (unchanged from 2.14.3): values — above all the
 * pairing token — live ONLY in the script manager's own storage, never in
 * page localStorage, never in a cookie, never in Torn.com's page context.
 * A write-through in-memory cache mirrors the backend so the settings
 * store can offer synchronous reads after the async init pass; the cache
 * is a mirror, not a second store. When no manager API exists at all
 * (unit tests, preview pages), storage falls back to the in-memory map
 * only, and HTTP requests fail with a typed "no manager" error — the
 * token is never sent anywhere without a manager transport.
 */

export type GmBackendKind = "modern" | "legacy" | "memory";

export interface GmHttpResponse {
  status: number;
  responseText: string;
}

export interface GmHttpDetails {
  method: string;
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
}

export class GmUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmUnavailableError";
  }
}

/* -------------------------------------------------------------------------- */
/* Backend detection                                                           */
/* -------------------------------------------------------------------------- */

interface ModernGm {
  getValue?: <T>(key: string, defaultValue?: T) => Promise<T>;
  setValue?: (key: string, value: unknown) => Promise<void>;
  deleteValue?: (key: string) => Promise<void>;
  xmlHttpRequest?: (details: GmHttpDetails) => Promise<{ status: number; responseText: string }>;
  registerMenuCommand?: (caption: string, callback: () => void) => unknown;
}

interface LegacyGlobals {
  GM_getValue?: <T>(key: string, defaultValue?: T) => T;
  GM_setValue?: (key: string, value: unknown) => void;
  GM_deleteValue?: (key: string) => void;
  GM_xmlhttpRequest?: (details: GmHttpDetails & {
    onload?: (r: GmHttpResponse) => void;
    onerror?: (e: unknown) => void;
    ontimeout?: () => void;
  }) => void;
  GM_registerMenuCommand?: (caption: string, callback: () => void) => void;
}

function globals(): LegacyGlobals & { GM?: ModernGm } {
  return globalThis as LegacyGlobals & { GM?: ModernGm };
}

export function gmBackendKind(): GmBackendKind {
  const g = globals();
  const modern = g.GM;
  if (modern && (typeof modern.getValue === "function" || typeof modern.xmlHttpRequest === "function")) {
    return "modern";
  }
  if (typeof g.GM_getValue === "function" || typeof g.GM_xmlhttpRequest === "function") {
    return "legacy";
  }
  return "memory";
}

/* -------------------------------------------------------------------------- */
/* Storage (async backend + sync write-through cache)                          */
/* -------------------------------------------------------------------------- */

const cache = new Map<string, unknown>();

/** Synchronous cache read — valid after the async init pass has run. */
export function gmSyncValue<T>(key: string, fallback: T): T {
  const v = cache.get(key);
  return (v === undefined || v === null ? fallback : v) as T;
}

/** Load one value from the manager backend (falls back to the default). */
export async function gmLoadValue<T>(key: string, fallback: T): Promise<T> {
  const g = globals();
  try {
    if (gmBackendKind() === "modern" && typeof g.GM?.getValue === "function") {
      const v = await g.GM.getValue<T>(key, fallback);
      const resolved = v === undefined || v === null ? fallback : v;
      cache.set(key, resolved);
      return resolved;
    }
    if (gmBackendKind() === "legacy" && typeof g.GM_getValue === "function") {
      const v = g.GM_getValue<T>(key, fallback);
      const resolved = v === undefined || v === null ? fallback : v;
      cache.set(key, resolved);
      return resolved;
    }
  } catch {
    /* fall through to cache/memory */
  }
  return gmSyncValue(key, fallback);
}

/** Persist one value (write-through cache first, then the manager). */
export async function gmStoreValue(key: string, value: unknown): Promise<void> {
  cache.set(key, value);
  const g = globals();
  try {
    if (gmBackendKind() === "modern" && typeof g.GM?.setValue === "function") {
      await g.GM.setValue(key, value);
    } else if (gmBackendKind() === "legacy" && typeof g.GM_setValue === "function") {
      g.GM_setValue(key, value);
    }
  } catch {
    /* cache retains the value for this page session; manager retry on next save */
  }
}

export function gmStoreValueSync(key: string, value: unknown): void {
  void gmStoreValue(key, value);
}

/** Remove one value from cache and manager storage (e.g. unpairing). */
export async function gmRemoveValue(key: string): Promise<void> {
  cache.delete(key);
  const g = globals();
  try {
    if (gmBackendKind() === "modern" && typeof g.GM?.deleteValue === "function") {
      await g.GM.deleteValue(key);
    } else if (gmBackendKind() === "legacy" && typeof g.GM_deleteValue === "function") {
      g.GM_deleteValue(key);
    }
  } catch {
    /* ignored — value already gone from the session cache */
  }
}

/** Test seam: clear the write-through cache between unit tests. */
export function gmResetCacheForTests(): void {
  cache.clear();
}

/* -------------------------------------------------------------------------- */
/* HTTP (manager transport only — never page fetch/XHR)                        */
/* -------------------------------------------------------------------------- */

/**
 * Cross-origin request via the script manager. Bypasses page CORS and
 * keeps the pairing token out of Torn.com's network stack entirely.
 * Rejects with GmUnavailableError when no manager transport exists.
 */
export async function gmHttpRequest(details: GmHttpDetails): Promise<GmHttpResponse> {
  const g = globals();
  if (gmBackendKind() === "modern" && typeof g.GM?.xmlHttpRequest === "function") {
    const res = await g.GM.xmlHttpRequest(details);
    return { status: res.status, responseText: res.responseText };
  }
  if (gmBackendKind() === "legacy" && typeof g.GM_xmlhttpRequest === "function") {
    return new Promise<GmHttpResponse>((resolve, reject) => {
      g.GM_xmlhttpRequest!({
        ...details,
        onload: (r) => resolve({ status: r.status, responseText: r.responseText }),
        onerror: (e) => reject(e instanceof Error ? e : new Error("GM_xmlhttpRequest failed")),
        ontimeout: () => reject(new Error("GM_xmlhttpRequest timed out")),
      });
    });
  }
  throw new GmUnavailableError("GM_xmlhttpRequest unavailable — install the script in a userscript manager.");
}

/** Menu command registration is a convenience, never required. */
export function gmRegisterMenuCommand(caption: string, callback: () => void): void {
  const g = globals();
  try {
    if (gmBackendKind() === "modern" && typeof g.GM?.registerMenuCommand === "function") {
      void Promise.resolve(g.GM.registerMenuCommand(caption, callback)).catch(() => undefined);
    } else if (typeof g.GM_registerMenuCommand === "function") {
      g.GM_registerMenuCommand(caption, callback);
    }
  } catch {
    /* ignored */
  }
}
