import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GmUnavailableError,
  gmBackendKind,
  gmHttpRequest,
  gmLoadValue,
  gmRegisterMenuCommand,
  gmRemoveValue,
  gmResetCacheForTests,
  gmStoreValue,
  gmStoreValueSync,
  gmSyncValue,
} from "../src/core/gm-bridge.js";

/**
 * F3 adapter contract: the same internal operations must work over the
 * legacy callback/sync-globals API, the modern Promise `GM.*` API, and
 * degrade honestly with no manager at all. Globals are installed per
 * test and removed afterwards — node has no userscript manager.
 */

type AnyRecord = Record<string, unknown>;

function setGlobals(patch: AnyRecord): void {
  const g = globalThis as AnyRecord;
  for (const [k, v] of Object.entries(patch)) g[k] = v;
}
function clearGlobals(keys: string[]): void {
  const g = globalThis as AnyRecord;
  for (const k of keys) delete g[k];
}

const LEGACY_KEYS = ["GM_getValue", "GM_setValue", "GM_deleteValue", "GM_xmlhttpRequest", "GM_registerMenuCommand"];
const MODERN_KEYS = ["GM"];

afterEach(() => {
  clearGlobals([...LEGACY_KEYS, ...MODERN_KEYS]);
  gmResetCacheForTests();
  vi.restoreAllMocks();
});

describe("gm-bridge backend detection", () => {
  it("defaults to memory without any manager", () => {
    expect(gmBackendKind()).toBe("memory");
  });

  it("detects the legacy globals", () => {
    setGlobals({ GM_getValue: () => undefined, GM_xmlhttpRequest: () => undefined });
    expect(gmBackendKind()).toBe("legacy");
  });

  it("detects the modern GM object and prefers it", () => {
    setGlobals({ GM: { getValue: async () => undefined }, GM_getValue: () => undefined });
    expect(gmBackendKind()).toBe("modern");
  });
});

describe("gm-bridge storage", () => {
  it("memory backend round-trips and deletes", async () => {
    await gmStoreValue("k", "v1");
    expect(gmSyncValue("k", "")).toBe("v1");
    expect(await gmLoadValue("k", "")).toBe("v1");
    await gmRemoveValue("k");
    expect(gmSyncValue("k", "fallback")).toBe("fallback");
  });

  it("legacy backend uses the sync globals", async () => {
    const store = new Map<string, unknown>();
    setGlobals({
      GM_getValue: (k: string, dflt?: unknown) => (store.has(k) ? store.get(k) : dflt),
      GM_setValue: (k: string, v: unknown) => void store.set(k, v),
      GM_deleteValue: (k: string) => void store.delete(k),
    });
    await gmStoreValue("tok", "abc");
    expect(store.get("tok")).toBe("abc");
    expect(await gmLoadValue("tok", "")).toBe("abc");
    await gmRemoveValue("tok");
    expect(store.has("tok")).toBe(false);
  });

  it("modern backend awaits the Promise GM.* storage API", async () => {
    const store = new Map<string, unknown>();
    setGlobals({
      GM: {
        getValue: async (k: string, dflt?: unknown) => (store.has(k) ? store.get(k) : dflt),
        setValue: async (k: string, v: unknown) => void store.set(k, v),
        deleteValue: async (k: string) => void store.delete(k),
      },
    });
    await gmStoreValue("tok", "xyz");
    expect(store.get("tok")).toBe("xyz");
    expect(gmSyncValue("tok", "")).toBe("xyz"); // write-through cache
    expect(await gmLoadValue("tok", "")).toBe("xyz");
    await gmRemoveValue("tok");
    expect(store.has("tok")).toBe(false);
  });

  it("propagates backend failures (never mistakes an error for an empty store)", async () => {
    setGlobals({
      GM: {
        getValue: async () => {
          throw new Error("backend down");
        },
        setValue: async () => {
          throw new Error("backend down");
        },
      },
    });
    await expect(gmStoreValue("k", "v")).rejects.toThrow("backend down");
    expect(gmSyncValue("k", "")).toBe("v"); // write-through cache retained the attempt
    await expect(gmLoadValue("missing", "dflt")).rejects.toThrow("backend down");
  });

  it("AUD-03: gmStoreValueSync surfaces backend failures instead of swallowing them", async () => {
    const store = new Map<string, unknown>();
    let fail = false;
    setGlobals({
      GM: {
        getValue: async (k: string, dflt?: unknown) => (store.has(k) ? store.get(k) : dflt),
        setValue: async (k: string, v: unknown) => {
          if (fail) throw new Error("backend down");
          store.set(k, v);
        },
      },
    });
    await gmStoreValueSync("tok", "ok-value");
    expect(store.get("tok")).toBe("ok-value");
    fail = true;
    await expect(gmStoreValueSync("tok", "lost-value")).rejects.toThrow("backend down");
    expect(store.get("tok")).toBe("ok-value"); // backend not overwritten
  });

  it("falls back per-operation: modern getValue present but setValue missing uses legacy set", async () => {
    const legacyStore = new Map<string, unknown>();
    setGlobals({
      GM: { getValue: async (k: string, dflt?: unknown) => (legacyStore.has(k) ? legacyStore.get(k) : dflt) },
      GM_setValue: (k: string, v: unknown) => void legacyStore.set(k, v),
      GM_deleteValue: (k: string) => void legacyStore.delete(k),
    });
    await gmStoreValue("tok", "via-legacy");
    expect(legacyStore.get("tok")).toBe("via-legacy");
    expect(await gmLoadValue("tok", "")).toBe("via-legacy"); // modern read sees same backend map here
    await gmRemoveValue("tok");
    expect(legacyStore.has("tok")).toBe(false); // legacy delete used (modern deleteValue absent)
  });
});

describe("gm-bridge HTTP", () => {
  it("legacy: wraps callback-style GM_xmlhttpRequest into a promise", async () => {
    setGlobals({
      GM_xmlhttpRequest: (details: { onload?: (r: { status: number; responseText: string }) => void }) => {
        details.onload?.({ status: 201, responseText: "{\"ok\":true}" });
      },
    });
    const res = await gmHttpRequest({ method: "POST", url: "https://ts.example.com/x", data: "{}" });
    expect(res).toEqual({ status: 201, responseText: "{\"ok\":true}" });
  });

  it("legacy: onerror and ontimeout reject", async () => {
    setGlobals({
      GM_xmlhttpRequest: (details: { onerror?: (e: unknown) => void }) => details.onerror?.(new Error("net")),
    });
    await expect(gmHttpRequest({ method: "GET", url: "https://x.example" })).rejects.toThrow("net");
  });

  it("modern: awaits GM.xmlHttpRequest promise", async () => {
    setGlobals({
      GM: { xmlHttpRequest: async () => ({ status: 200, responseText: "{}", responseHeaders: "" }) },
    });
    await expect(gmHttpRequest({ method: "GET", url: "https://x.example" })).resolves.toMatchObject({ status: 200 });
  });

  it("no manager: typed GmUnavailableError (managerless pages never send)", async () => {
    await expect(gmHttpRequest({ method: "GET", url: "https://x.example" })).rejects.toBeInstanceOf(GmUnavailableError);
  });
});

describe("gm-bridge menu commands", () => {
  it("registers via legacy global", () => {
    const fn = vi.fn();
    setGlobals({ GM_registerMenuCommand: fn });
    gmRegisterMenuCommand("cap", () => undefined);
    expect(fn).toHaveBeenCalledWith("cap", expect.any(Function));
  });

  it("registers via modern GM.registerMenuCommand and swallows rejection", async () => {
    const fn = vi.fn(async () => {
      throw new Error("nope");
    });
    setGlobals({ GM: { registerMenuCommand: fn } });
    expect(() => gmRegisterMenuCommand("cap", () => undefined)).not.toThrow();
    await Promise.resolve();
  });
});
