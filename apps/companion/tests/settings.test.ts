import { afterEach, describe, expect, it } from "vitest";
import { gmResetCacheForTests, gmStoreValue, gmSyncValue } from "../src/core/gm-bridge.js";
import {
  getSettings,
  initSettings,
  isInsecureHttpUrl,
  normalizeApiBase,
  resetSettingsForTests,
  saveSettingsSync,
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
