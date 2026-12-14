import { afterEach, describe, expect, it, vi } from "vitest";
import { gmResetCacheForTests, gmStoreValue, gmSyncValue } from "../src/core/gm-bridge.js";
import {
  flushSettingsPersistForTests,
  getLastSettingsPersistError,
  getSettings,
  initSettings,
  isInsecureHttpUrl,
  normalizeApiBase,
  onSettingsPersistError,
  resetSettingsForTests,
  saveSettings,
  saveSettingsSync,
  DEFAULT_SETTINGS,
} from "../src/core/settings.js";

/**
 * Settings schema v2 (2.15.0): v1→v2 migration preserves the pairing
 * (apiBase + token + theme) without re-pairing; collapsed/activeModule/
 * position persist; normalizeApiBase enforces https-by-default (F6).
 * Storage runs on the bridge memory backend (no manager in node).
 */

afterEach(() => {
  resetSettingsForTests();
  gmResetCacheForTests();
  delete (globalThis as Record<string, unknown>).GM;
  vi.restoreAllMocks();
});

describe("normalizeApiBase (F6)", () => {
  it("accepts https origins and strips paths/trailing slashes", () => {
    expect(normalizeApiBase("https://ts.example.com/")).toBe("https://ts.example.com");
    expect(normalizeApiBase("https://ts.example.com/some/path")).toBe("https://ts.example.com");
    expect(normalizeApiBase("  https://ts.example.com  ")).toBe("https://ts.example.com");
  });

  it("rejects http by default and with explicit opt-in only", () => {
    expect(normalizeApiBase("http://ts.example.com")).toBeNull();
    expect(normalizeApiBase("http://192.168.1.10:5173", { allowInsecureHttp: true })).toBe("http://192.168.1.10:5173");
  });

  it("rejects junk and other schemes", () => {
    expect(normalizeApiBase("")).toBeNull();
    expect(normalizeApiBase("not a url")).toBeNull();
    expect(normalizeApiBase("ftp://nope.example")).toBeNull();
  });

  it("isInsecureHttpUrl flags http for UI warnings", () => {
    expect(isInsecureHttpUrl("http://ts.example.com")).toBe(true);
    expect(isInsecureHttpUrl("https://ts.example.com")).toBe(false);
    expect(isInsecureHttpUrl("junk")).toBe(false);
  });
});

describe("settings schema v1 → v2 migration", () => {
  it("carries apiBase/token/theme over and removes the v1 keys", async () => {
    await gmStoreValue("ts_companion_api_base", "https://ts.example.com/");
    await gmStoreValue("ts_companion_token", "tsc_legacysecret");
    await gmStoreValue("ts_companion_theme", "paper");

    const settings = await initSettings();
    expect(settings.schemaVersion).toBe(2);
    expect(settings.apiBase).toBe("https://ts.example.com"); // trailing slash normalized on migrate
    expect(settings.token).toBe("tsc_legacysecret");
    expect(settings.theme).toBe("paper");
    expect(settings.modules.market).toBe(true);
    expect(settings.activeModule).toBe("market");
    expect(settings.collapsed).toBe(false);
    expect(settings.panelPosition).toBe("bottom-right");
    expect(settings.allowInsecureHttp).toBe(false);

    // v1 keys removed; single v2 document present
    expect(gmSyncValue("ts_companion_token", "")).toBe("");
    const v2 = JSON.parse(gmSyncValue<string>("ts_companion_v2", "{}")) as Record<string, unknown>;
    expect(v2.schemaVersion).toBe(2);
    expect(v2.token).toBe("tsc_legacysecret");
  });

  it("fresh install gets secure defaults", async () => {
    const settings = await initSettings();
    expect(settings.apiBase).toBe("");
    expect(settings.token).toBe("");
    expect(settings.theme).toBe("auto");
    expect(settings.allowInsecureHttp).toBe(false);
    expect(settings.hudStrip).toBe(true);
    expect(settings.hudAlerts).toBe(false);
    expect(settings.modules.playerHud).toBeUndefined(); // enabled by default via registry semantics
  });

  it("valid v2 document wins over leftover v1 keys", async () => {
    await gmStoreValue(
      "ts_companion_v2",
      JSON.stringify({ schemaVersion: 2, apiBase: "https://v2.example.com", token: "tsc_v2", theme: "ink", collapsed: true, activeModule: "market", panelPosition: "top-left" })
    );
    await gmStoreValue("ts_companion_token", "tsc_stale_v1");
    const settings = await initSettings();
    expect(settings.token).toBe("tsc_v2");
    expect(settings.collapsed).toBe(true);
    expect(settings.panelPosition).toBe("top-left");
  });

  it("corrupt v2 falls back to migration instead of throwing", async () => {
    await gmStoreValue("ts_companion_v2", "{not json");
    await gmStoreValue("ts_companion_token", "tsc_recovered");
    const settings = await initSettings();
    expect(settings.token).toBe("tsc_recovered");
  });
});

describe("settings persistence of UI state", () => {
  it("collapsed/activeModule/position survive a simulated reload (cache reset + re-init)", async () => {
    await initSettings();
    saveSettingsSync({ collapsed: true, activeModule: "market", panelPosition: "bottom-left", modules: { market: true } });
    // AUD-03: the sync path now persists via a serialized
    // re-read-before-write chain (microtask), not synchronously.
    await flushSettingsPersistForTests();
    const raw = gmSyncValue<string>("ts_companion_v2", "");
    expect(JSON.parse(raw).collapsed).toBe(true);

    // Simulate a fresh page load: settings module state resets, GM storage persists.
    resetSettingsForTests();
    const reloaded = await initSettings();
    expect(reloaded.collapsed).toBe(true);
    expect(reloaded.panelPosition).toBe("bottom-left");
    expect(getSettings().collapsed).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* AUD-03/H-1: cross-tab pairing safety on the synchronous path        */
/*                                                                     */
/* The manager backend is a shared Map behind modern GM.* — a direct  */
/* `backend.set` simulates ANOTHER tab's async save landing in manager*/
/* storage while this tab's in-memory settings (and bridge cache)     */
/* still hold the stale document. The sync toggle must layer onto the */
/* fresh document, never resurrect the stale token/apiBase.           */
/* ------------------------------------------------------------------ */

const V2 = "ts_companion_v2";

function installModernBackend() {
  const backend = new Map<string, unknown>();
  const flags = { failReads: false, failWrites: false };
  (globalThis as Record<string, unknown>).GM = {
    getValue: async (k: string, dflt?: unknown) => {
      if (flags.failReads) throw new Error("backend read down");
      return backend.has(k) ? backend.get(k) : dflt;
    },
    setValue: async (k: string, v: unknown) => {
      if (flags.failWrites) throw new Error("backend write down");
      backend.set(k, v);
    },
    deleteValue: async (k: string) => {
      backend.delete(k);
    },
  };
  return { backend, flags };
}

function storedDoc(backend: Map<string, unknown>): Record<string, unknown> {
  return JSON.parse(String(backend.get(V2) ?? "{}")) as Record<string, unknown>;
}

async function initWithToken(backend: Map<string, unknown>, token: string): Promise<void> {
  backend.set(
    V2,
    JSON.stringify({ ...DEFAULT_SETTINGS, apiBase: "https://old.example.com", token, modules: { market: true } })
  );
  await initSettings();
}

describe("AUD-03 sync-path cross-tab safety", () => {
  it("stale-tab collapse toggle keeps the other tab's fresh pairing and adopts it", async () => {
    const { backend } = installModernBackend();
    await initWithToken(backend, "tsc_old");
    expect(getSettings().token).toBe("tsc_old");

    // Tab A re-pairs: its async save lands directly in manager storage.
    backend.set(
      V2,
      JSON.stringify({ ...DEFAULT_SETTINGS, apiBase: "https://a.example.com", token: "tsc_newA", modules: { market: true }, collapsed: false })
    );

    // Tab B (stale cache) only toggles collapse via the sync path.
    saveSettingsSync({ collapsed: true });
    await flushSettingsPersistForTests();

    const doc = storedDoc(backend);
    expect(doc.token).toBe("tsc_newA"); // A's pairing survives B's toggle
    expect(doc.apiBase).toBe("https://a.example.com");
    expect(doc.collapsed).toBe(true); // B's toggle still persisted
    // B adopts A's pairing into its in-memory settings (API calls stop
    // using the stale token), without losing its own toggle.
    expect(getSettings().token).toBe("tsc_newA");
    expect(getSettings().collapsed).toBe(true);
  });

  it("rapid consecutive sync toggles serialize onto the freshest document", async () => {
    const { backend } = installModernBackend();
    await initWithToken(backend, "tsc_old");

    saveSettingsSync({ collapsed: true });
    // Foreign re-pair lands between the two local toggles, before either
    // persist has run (chain is microtask-scheduled).
    backend.set(
      V2,
      JSON.stringify({ ...DEFAULT_SETTINGS, apiBase: "https://a.example.com", token: "tsc_newA", modules: { market: true } })
    );
    saveSettingsSync({ activeModule: "market", hudStrip: false });
    await flushSettingsPersistForTests();

    const doc = storedDoc(backend);
    expect(doc.token).toBe("tsc_newA");
    expect(doc.collapsed).toBe(true);
    expect(doc.hudStrip).toBe(false);
    expect(getSettings().token).toBe("tsc_newA");
    expect(getSettings().hudStrip).toBe(false);
  });

  it("sync persist write failures reach listeners + queryable state, and clear on recovery", async () => {
    const { backend, flags } = installModernBackend();
    await initWithToken(backend, "tsc_old");
    const messages: (string | null)[] = [];
    onSettingsPersistError((m) => messages.push(m));

    flags.failWrites = true;
    saveSettingsSync({ collapsed: true });
    await flushSettingsPersistForTests();

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Could not save settings to your userscript manager's storage");
    expect(messages[0]).toContain("backend write down");
    expect(getLastSettingsPersistError()).toBe(messages[0]);
    expect(storedDoc(backend).token).toBe("tsc_old"); // backend untouched
    expect(storedDoc(backend).collapsed).toBe(false);

    flags.failWrites = false;
    saveSettingsSync({ collapsed: false });
    await flushSettingsPersistForTests();

    expect(messages[messages.length - 1]).toBeNull(); // recovery clears the notice
    expect(getLastSettingsPersistError()).toBeNull();
    expect(storedDoc(backend).collapsed).toBe(false);
    expect(storedDoc(backend).token).toBe("tsc_old");
  });

  it("async saveSettings aborts on re-read failure instead of writing a stale base", async () => {
    const { backend, flags } = installModernBackend();
    await initWithToken(backend, "tsc_old");
    flags.failReads = true;
    await expect(saveSettings({ collapsed: true })).rejects.toThrow("backend read down");
    flags.failReads = false;
    const doc = storedDoc(backend);
    expect(doc.collapsed).toBe(false); // nothing written from the stale base
    expect(doc.token).toBe("tsc_old");
    expect(getLastSettingsPersistError()).toContain("backend read down");
  });

  it("async saveSettings still layers onto a fresh cross-tab document", async () => {
    const { backend } = installModernBackend();
    await initWithToken(backend, "tsc_old");
    backend.set(
      V2,
      JSON.stringify({ ...DEFAULT_SETTINGS, apiBase: "https://a.example.com", token: "tsc_newA", modules: { market: true } })
    );
    const next = await saveSettings({ theme: "paper" });
    expect(next.token).toBe("tsc_newA");
    expect(next.theme).toBe("paper");
    expect(storedDoc(backend).token).toBe("tsc_newA");
  });
});
