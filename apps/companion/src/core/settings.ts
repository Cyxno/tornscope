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
import { gmLoadValue, gmRemoveValue, gmStoreValue, gmSyncValue } from "./gm-bridge.js";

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
  /** Player HUD strip visibility (2.15.1; default on). */
  hudStrip: boolean;
  /** Local browser notifications for HUD timers (2.15.1; default off). */
  hudAlerts: boolean;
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
  hudStrip: true,
  hudAlerts: false,
};

const PANEL_POSITIONS: readonly PanelPosition[] = ["bottom-right", "bottom-left", "top-right", "top-left"];

function sanitize(raw: unknown): CompanionSettings {
  const base: CompanionSettings = { ...DEFAULT_SETTINGS, modules: { ...DEFAULT_SETTINGS.modules } };
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  // Trim pasted values (2.14.3 trimmed on save; a trailing space/newline
  // on a pasted token must not turn into a spurious 401).
  if (typeof r.apiBase === "string") base.apiBase = r.apiBase.trim().replace(/\/+$/, "");
  if (typeof r.token === "string") base.token = r.token.trim();
  if (typeof r.theme === "string" && r.theme.trim()) base.theme = r.theme.trim();
  if (typeof r.allowInsecureHttp === "boolean") base.allowInsecureHttp = r.allowInsecureHttp;
  if (r.modules && typeof r.modules === "object") {
    for (const [k, v] of Object.entries(r.modules as Record<string, unknown>)) {
      if (typeof v === "boolean") base.modules[k] = v;
    }
  }
  if (typeof r.activeModule === "string" && r.activeModule) base.activeModule = r.activeModule;
  if (typeof r.collapsed === "boolean") base.collapsed = r.collapsed;
  if (typeof r.hudStrip === "boolean") base.hudStrip = r.hudStrip;
  if (typeof r.hudAlerts === "boolean") base.hudAlerts = r.hudAlerts;
  if (typeof r.panelPosition === "string" && (PANEL_POSITIONS as readonly string[]).includes(r.panelPosition)) {
    base.panelPosition = r.panelPosition as PanelPosition;
  }
  return base;
}

let active: CompanionSettings | null = null;
/**
 * True when manager storage failed during init/migration: settings are
 * served from memory only and NOTHING was written or deleted in the
 * backend, so a transient failure can never destroy stored pairing.
 */
let storageDegraded = false;

export function settingsStorageDegraded(): boolean {
  return storageDegraded;
}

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
    apiBase: typeof apiBase === "string" ? apiBase.trim().replace(/\/+$/, "") : "",
    token: typeof token === "string" ? token.trim() : "",
    theme: typeof theme === "string" && theme.trim() ? theme.trim() : "auto",
  };
  // Persist-then-verify BEFORE touching the v1 keys: only a read-back
  // that matches proves the v2 document landed, so the legacy copies
  // may only then be removed. On any failure the v1 keys stay intact
  // and the migrated values serve from memory for this session.
  try {
    await gmStoreValue(V2_KEY, JSON.stringify(migrated));
    const readBack = await gmLoadValue<string>(V2_KEY, "");
    let verified = false;
    try {
      const parsed = JSON.parse(readBack) as Record<string, unknown>;
      verified =
        parsed.schemaVersion === 2 &&
        (!migrated.token || parsed.token === migrated.token) &&
        (!migrated.apiBase || parsed.apiBase === migrated.apiBase);
    } catch {
      verified = false;
    }
    if (!verified) throw new Error("v2 write could not be verified");
    for (const key of [V1_KEY_API_BASE, V1_KEY_TOKEN, V1_KEY_THEME]) {
      await gmRemoveValue(key).catch(() => undefined); // v1 leftovers are harmless: v2 wins
    }
  } catch {
    storageDegraded = true;
  }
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
  let rawV2 = "";
  try {
    rawV2 = await gmLoadValue<string>(V2_KEY, "");
  } catch {
    // Backend failure: serve defaults from memory, write/delete NOTHING.
    storageDegraded = true;
    active = { ...DEFAULT_SETTINGS, modules: { ...DEFAULT_SETTINGS.modules } };
    return active;
  }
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

function applyPatch(base: CompanionSettings, patch: Partial<CompanionSettings>): CompanionSettings {
  const next: CompanionSettings = sanitize({ ...base, ...patch, schemaVersion: 2 });
  if (patch.modules) next.modules = { ...base.modules, ...patch.modules };
  return next;
}

/* ------------------------------------------------------------------ */
/* Persist-error surfacing (AUD-03/H-1)                                */
/*                                                                     */
/* The synchronous UI path used to write fire-and-forget with errors   */
/* swallowed, so a failing manager write looked exactly like a        */
/* successful save. Failures now go to registered listeners (the      */
/* shell renders them in the settings UI) and the last message stays  */
/* queryable for the next settings-form open. A listener receives a   */
/* message on failure and `null` when a later persist succeeds again  */
/* (the notice can then clear itself).                                */
/* ------------------------------------------------------------------ */

type PersistStatusListener = (message: string | null) => void;

const persistStatusListeners = new Set<PersistStatusListener>();
let lastPersistErrorMessage: string | null = null;

function notifyPersistStatus(message: string | null): void {
  for (const listener of persistStatusListeners) {
    try {
      listener(message);
    } catch {
      /* a broken listener must never break persistence */
    }
  }
}

function setPersistError(err: unknown): void {
  const detail = err instanceof Error && err.message ? err.message : String(err ?? "unknown error");
  lastPersistErrorMessage = `Could not save settings to your userscript manager's storage (${detail}). The last change may not survive a reload — try toggling it again.`;
  notifyPersistStatus(lastPersistErrorMessage);
}

function clearPersistError(): void {
  if (!lastPersistErrorMessage) return;
  lastPersistErrorMessage = null;
  notifyPersistStatus(null);
}

/** Subscribe to persist failures (and recovery). Returns an unsubscribe function. */
export function onSettingsPersistError(listener: PersistStatusListener): () => void {
  persistStatusListeners.add(listener);
  return () => {
    persistStatusListeners.delete(listener);
  };
}

/** Last persist failure message, or null when the last persist succeeded. */
export function getLastSettingsPersistError(): string | null {
  return lastPersistErrorMessage;
}

/* ------------------------------------------------------------------ */
/* Serialized re-read-before-write persist for the synchronous path    */
/* (AUD-03/H-1)                                                        */
/*                                                                     */
/* `saveSettingsSync` stays synchronous for callers (optimistic        */
/* in-memory update, immediate return), but the actual backend write  */
/* is serialized on `persistChain` and RE-READS the stored document   */
/* immediately before merging the patch onto it. A second tab that    */
/* re-paired in the meantime therefore keeps its fresh token/apiBase: */
/* this tab's patch (collapse/active-module toggles) is layered onto  */
/* the fresh document instead of overwriting it with a stale cache.   */
/* After a successful write, fields that changed in another tab and   */
/* that neither this patch nor a later local patch touched are        */
/* adopted into the in-memory settings, so this tab stops serving     */
/* the stale pairing for API calls too. A failed re-read aborts the   */
/* write entirely — never write from a stale base.                    */
/* ------------------------------------------------------------------ */

let persistChain: Promise<void> = Promise.resolve();

/** Test seam: resolves once every queued synchronous persist has landed (or failed). */
export function flushSettingsPersistForTests(): Promise<void> {
  return persistChain;
}

function adoptForeignFields(baseAtCall: CompanionSettings, fresh: CompanionSettings, patch: Partial<CompanionSettings>): void {
  if (!active) return;
  const adopted: CompanionSettings = { ...active, modules: { ...active.modules } };
  const adoptedRec = adopted as unknown as Record<string, unknown>;
  const baseRec = baseAtCall as unknown as Record<string, unknown>;
  const freshRec = fresh as unknown as Record<string, unknown>;
  let changed = false;
  for (const key of Object.keys(fresh)) {
    if (key === "schemaVersion" || key === "modules") continue;
    if (Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (adoptedRec[key] === baseRec[key] && freshRec[key] !== baseRec[key]) {
      adoptedRec[key] = freshRec[key];
      changed = true;
    }
  }
  for (const [id, value] of Object.entries(fresh.modules)) {
    if (adopted.modules[id] === baseAtCall.modules[id] && value !== baseAtCall.modules[id]) {
      adopted.modules[id] = value;
      changed = true;
    }
  }
  if (changed) active = sanitize(adopted);
}

function enqueueSyncPersist(patch: Partial<CompanionSettings>, baseAtCall: CompanionSettings): void {
  persistChain = persistChain.then(async () => {
    let base = baseAtCall;
    if (!storageDegraded) {
      let raw = "";
      try {
        raw = await gmLoadValue<string>(V2_KEY, "");
      } catch (err) {
        setPersistError(err);
        return; // never write from a stale base
      }
      if (raw) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object") base = sanitize(parsed);
        } catch {
          /* corrupt stored document: keep the call-time base */
        }
      }
    }
    const merged = applyPatch(base, patch);
    try {
      await gmStoreValue(V2_KEY, JSON.stringify(merged));
    } catch (err) {
      setPersistError(err);
      return;
    }
    storageDegraded = false;
    clearPersistError();
    adoptForeignFields(baseAtCall, base, patch);
    // Belt-and-braces: the handlers above already report every expected
    // failure via listeners; this catch only guarantees one unexpected
    // throw can never leave `persistChain` permanently rejected (which
    // would silently skip every later synchronous save).
  }).catch(() => undefined);
}

/**
 * Merge a patch into the active settings and persist. The base is
 * re-read from the backend first so a second tab's newer document (e.g.
 * a fresh pairing) is not clobbered by this tab's stale cache.
 * Backend write failures propagate to the caller.
 */
export async function saveSettings(patch: Partial<CompanionSettings>): Promise<CompanionSettings> {
  let base: CompanionSettings = active ?? (await initSettings());
  if (!storageDegraded) {
    // Re-read-before-write (AUD-03/H-1): a backend read failure now
    // ABORTS the save instead of falling back to the stale in-memory
    // base — writing that base could resurrect an old pairing over a
    // newer cross-tab one. The failure propagates to the caller (the
    // settings form shows it) and is reported to persist listeners.
    let raw = "";
    try {
      raw = await gmLoadValue<string>(V2_KEY, "");
    } catch (err) {
      setPersistError(err);
      throw err;
    }
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object") base = sanitize(parsed);
      } catch {
        /* corrupt stored document: keep the in-memory base */
      }
    }
  }
  const next = applyPatch(base, patch);
  active = next;
  try {
    await gmStoreValue(V2_KEY, JSON.stringify(next));
  } catch (err) {
    setPersistError(err);
    throw err;
  }
  storageDegraded = false;
  clearPersistError();
  return next;
}

/**
 * Synchronous-return variant for UI state changes (collapse, active
 * module). The in-memory settings update immediately; the backend
 * write is serialized and re-reads the stored document right before
 * merging (see `enqueueSyncPersist`), so a stale tab can no longer
 * overwrite a fresh cross-tab pairing (AUD-03/H-1). Write failures
 * are reported via `onSettingsPersistError` instead of being swallowed.
 */
export function saveSettingsSync(patch: Partial<CompanionSettings>): CompanionSettings {
  const current = active ?? getSettings();
  const next = applyPatch(current, patch);
  active = next;
  enqueueSyncPersist(patch, current);
  return next;
}

/** Remove pairing material (unpair action): clears token, keeps UI prefs. */
export async function clearPairing(): Promise<CompanionSettings> {
  return saveSettings({ token: "", apiBase: "" });
}

/** Test seam. */
export function resetSettingsForTests(): void {
  active = null;
  storageDegraded = false;
  persistChain = Promise.resolve();
  lastPersistErrorMessage = null;
  persistStatusListeners.clear();
}
