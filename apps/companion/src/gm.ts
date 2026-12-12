/**
 * Userscript-manager bridge (Tampermonkey/Greasemonkey/Violentmonkey).
 *
 * Storage discipline (security): the pairing token lives ONLY in the
 * script manager's own storage (GM_setValue) — never in page localStorage,
 * never in a cookie, never injected into Torn.com's page context. Torn
 * page scripts therefore cannot read it. Values are never logged.
 */

declare const GM_getValue: <T>(key: string, defaultValue?: T) => T;
declare const GM_setValue: (key: string, value: unknown) => void;
declare const GM_deleteValue: ((key: string) => void) | undefined;
declare const GM_registerMenuCommand: ((caption: string, callback: () => void) => void) | undefined;

export interface GmRequestDetails {
  method: string;
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
  onload?: (response: { status: number; responseText: string }) => void;
  onerror?: (error: unknown) => void;
  ontimeout?: () => void;
}

declare const GM_xmlhttpRequest: ((details: GmRequestDetails) => void) | undefined;

const memoryStore = new Map<string, unknown>();

function gmAvailable(fn: unknown): boolean {
  return typeof fn === "function";
}

export function gmGetValue<T>(key: string, fallback: T): T {
  try {
    if (gmAvailable(typeof GM_getValue !== "undefined" ? GM_getValue : undefined)) {
      const v = GM_getValue(key, fallback);
      return v === undefined || v === null ? fallback : (v as T);
    }
  } catch {
    /* fall through to memory store */
  }
  const v = memoryStore.get(key);
  return (v as T) ?? fallback;
}

export function gmSetValue(key: string, value: unknown): void {
  // Script-manager storage ONLY when available: the in-memory fallback
  // exists solely for environments without a userscript manager (tests),
  // so in real use the token never sits in a JS-side map (review minor).
  try {
    if (gmAvailable(typeof GM_setValue !== "undefined" ? GM_setValue : undefined)) {
      GM_setValue(key, value);
      return;
    }
  } catch {
    /* fall through to memory store */
  }
  memoryStore.set(key, value);
}

export function gmDeleteValue(key: string): void {
  memoryStore.delete(key);
  try {
    if (gmAvailable(typeof GM_deleteValue !== "undefined" ? GM_deleteValue : undefined)) {
      (GM_deleteValue as (k: string) => void)(key);
    }
  } catch {
    /* ignored */
  }
}

export function gmRegisterMenuCommand(caption: string, callback: () => void): void {
  try {
    if (gmAvailable(typeof GM_registerMenuCommand !== "undefined" ? GM_registerMenuCommand : undefined)) {
      (GM_registerMenuCommand as (c: string, cb: () => void) => void)(caption, callback);
    }
  } catch {
    /* menu commands are a convenience, never required */
  }
}

/** Cross-origin request via the script manager — bypasses page CORS and
 *  keeps the pairing token out of Torn.com's network stack entirely. */
export function gmXmlHttpRequest(details: GmRequestDetails): void {
  if (!gmAvailable(typeof GM_xmlhttpRequest !== "undefined" ? GM_xmlhttpRequest : undefined)) {
    details.onerror?.(new Error("GM_xmlhttpRequest unavailable — install the script in a userscript manager."));
    return;
  }
  (GM_xmlhttpRequest as (d: GmRequestDetails) => void)(details);
}

/* -------------------------------------------------------------------------- */
/* Companion settings (script-manager storage only)                            */
/* -------------------------------------------------------------------------- */

const KEY_API_BASE = "ts_companion_api_base";
const KEY_TOKEN = "ts_companion_token";
const KEY_THEME = "ts_companion_theme";

export interface CompanionSettings {
  apiBase: string;
  token: string;
  theme: string;
}

export function loadSettings(): CompanionSettings {
  return {
    apiBase: gmGetValue<string>(KEY_API_BASE, ""),
    token: gmGetValue<string>(KEY_TOKEN, ""),
    theme: gmGetValue<string>(KEY_THEME, "auto"),
  };
}

export function saveSettings(s: CompanionSettings): void {
  gmSetValue(KEY_API_BASE, s.apiBase.trim().replace(/\/+$/, ""));
  gmSetValue(KEY_TOKEN, s.token.trim());
  gmSetValue(KEY_THEME, s.theme);
}

export function normalizeApiBase(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}
