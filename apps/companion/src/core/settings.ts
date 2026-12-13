/**
 * Companion settings store — schema v2 (2.15.0).
 *
 * v1 (2.14.3) stored three separate GM keys: api base, pairing token,
 * theme. v2 stores one JSON document under `ts_companion_v2` and adds
 * the Core/UI state that must survive page reloads: module enablement,
 * active module, collapsed state and panel position.
 *
 * Migration is one-way and automatic at init: a valid v2 document wins;
 * otherwise the v1 keys are read, merged into v2 defaults, written back
 * as v2, and the v1 keys are removed — existing installs upgrade without
 * re-pairing (same apiBase + token values carry over).
 *
 * Security (F6): an `http:` instance URL is rejected by default; the
 * user must explicitly opt in via `allowInsecureHttp` (the settings UI
 * warns that the pairing token then travels unencrypted). HTTPS is the
 * only silent path.
 */
import { gmLoadValue, gmRemoveValue, gmStoreValue, gmStoreValueSync, gmSyncValue } from "./gm-bridge.js";

export type PanelPosition = "bottom-right" | "bottom-left" | "top-right" | "top-left";

export interface CompanionSettings {
  schemaVersion: 2;
  apiBase: string;
  token: string;
  theme: string;
  /** Explicit opt-in to send the pairing token to an http:// instance. */
  allowInsecureHttp: boolean;
  /** Per-module enablement (client-local; modules own their semantics). */
  modules: Record<string, boolean>;
  activeModule: string;
  collapsed: boolean;
  panelPosition: PanelPosition;
}

const V2_KEY = "ts_companion_v2";
const V1_KEY_API_BASE = "ts_companion_api_base";
const V1_KEY_TOKEN = "ts_companion_token";
const V1_KEY_THEME = "ts_companion_theme";

export const DEFAULT_SETTINGS: CompanionSettings = {
  schemaVersion: 2,
  apiBase: "",
  token: "",
  theme: "auto",
  allowInsecureHttp: false,
  modules: { market: true },
  activeModule: "market",
  collapsed: false,
  panelPosition: "bottom-right",
};

const PANEL_POSITIONS: readonly PanelPosition[] = ["bottom-right", "bottom-left", "top-right", "top-left"];

function sanitize(raw: unknown): CompanionSettings {
  const base: CompanionSettings = { ...DEFAULT_SETTINGS, modules: { ...DEFAULT_SETTINGS.modules } };
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  if (typeof r.apiBase === "string") base.apiBase = r.apiBase;
  if (typeof r.token === "string") base.token = r.token;
  if (typeof r.theme === "string" && r.theme) base.theme = r.theme;
  if (typeof r.allowInsecureHttp === "boolean") base.allowInsecureHttp = r.allowInsecureHttp;
  if (r.modules && typeof r.modules === "object") {
    for (const [k, v] of Object.entries(r.modules as Record<string, unknown>)) {
      if (typeof v === "boolean") base.modules[k] = v;
    }
  }
  if (typeof r.activeModule === "string" && r.activeModule) base.activeModule = r.activeModule;
  if (typeof r.collapsed === "boolean") base.collapsed = r.collapsed;
  if (typeof r.panelPosition === "string" && (PANEL_POSITIONS as readonly string[]).includes(r.panelPosition)) {
    base.panelPosition = r.panelPosition as PanelPosition;
  }
  return base;
}

let active: CompanionSettings | null = null;

/**
 * Normalize a user-entered instance URL to its origin.
 * https is always accepted; http only with the explicit insecure opt-in
 * (F6 — a pairing token must never travel over cleartext unnoticed).
 * Returns null for empty/invalid/disallowed input.
 */
export function normalizeApiBase(raw: string, opts?: { allowInsecureHttp?: boolean }): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "http:" && opts?.allowInsecureHttp) return url.origin;
    return null;
  } catch {
    return null;
  }
}

/** True when the value parses as an http: URL (for UI warnings). */
export function isInsecureHttpUrl(raw: string): boolean {
  try {
    return new URL(raw.trim()).protocol === "http:";
  } catch {
    return false;
  }
}

async function migrateFromV1(): Promise<CompanionSettings> {
  const [apiBase, token, theme] = await Promise.all([
    gmLoadValue<string>(V1_KEY_API_BASE, ""),
    gmLoadValue<string>(V1_KEY_TOKEN, ""),
    gmLoadValue<string>(V1_KEY_THEME, "auto"),
  ]);
  const migrated: CompanionSettings = {
    ...DEFAULT_SETTINGS,
    modules: { ...DEFAULT_SETTINGS.modules },
    apiBase: typeof apiBase === "string" ? apiBase : "",
    token: typeof token === "string" ? token : "",
    theme: typeof theme === "string" && theme ? theme : "auto",
  };
  await gmStoreValue(V2_KEY, JSON.stringify(migrated));
  await Promise.all([gmRemoveValue(V1_KEY_API_BASE), gmRemoveValue(V1_KEY_TOKEN), gmRemoveValue(V1_KEY_THEME)]);
  return migrated;
}

/**
 * Load (and if needed migrate) settings. Must be awaited once at
 * bootstrap before any synchronous `getSettings()` read (modern GM
 * storage is asynchronous; the bridge write-through cache serves the
 * synchronous reads afterwards).
 */
export async function initSettings(): Promise<CompanionSettings> {
  if (active) return active;
  const rawV2 = await gmLoadValue<string>(V2_KEY, "");
  if (typeof rawV2 === "string" && rawV2) {
    try {
      const parsed: unknown = JSON.parse(rawV2);
      if (parsed && typeof parsed === "object" && (parsed as Record<string, unknown>).schemaVersion === 2) {
        active = sanitize(parsed);
        return active;
      }
    } catch {
      /* corrupt v2 document — fall through to v1 migration/defaults */
    }
  }
  active = await migrateFromV1();
  return active;
}

/** Synchronous read of the initialized settings (defaults before init). */
export function getSettings(): CompanionSettings {
  if (active) return active;
  const raw = gmSyncValue<string>(V2_KEY, "");
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return sanitize(parsed);
    } catch {
      /* defaults */
    }
  }
  return { ...DEFAULT_SETTINGS, modules: { ...DEFAULT_SETTINGS.modules } };
}

function persistSync(): void {
  if (active) gmStoreValueSync(V2_KEY, JSON.stringify(active));
}

/** Merge a patch into the active settings and persist (fire-and-forget-safe). */
export async function saveSettings(patch: Partial<CompanionSettings>): Promise<CompanionSettings> {
  const current = active ?? (await initSettings());
  const next: CompanionSettings = sanitize({ ...current, ...patch, schemaVersion: 2 });
  if (patch.modules) next.modules = { ...current.modules, ...patch.modules };
  active = next;
  await gmStoreValue(V2_KEY, JSON.stringify(next));
  return next;
}

/** Synchronous-persist variant for UI state changes (collapse, active module). */
export function saveSettingsSync(patch: Partial<CompanionSettings>): CompanionSettings {
  const current = active ?? getSettings();
  const next: CompanionSettings = sanitize({ ...current, ...patch, schemaVersion: 2 });
  if (patch.modules) next.modules = { ...current.modules, ...patch.modules };
  active = next;
  persistSync();
  return next;
}

/** Remove pairing material (unpair action): clears token, keeps UI prefs. */
export async function clearPairing(): Promise<CompanionSettings> {
  return saveSettings({ token: "", apiBase: "" });
}

/** Test seam. */
export function resetSettingsForTests(): void {
  active = null;
}
