import { describe, expect, it, vi } from "vitest";
import { PageLifecycle } from "../src/core/lifecycle.js";
import { ModuleRegistry, type CompanionModule, type ModuleContext } from "../src/core/registry.js";
import { DEFAULT_SETTINGS, type CompanionSettings } from "../src/core/settings.js";

/**
 * Core registry/lifecycle contract (2.15.0): modules fail independently,
 * dispatch respects page kinds + enablement, lifecycle waits for <body>
 * and tears down its observers/history patches (F5).
 */

function fakeModule(id: string, pageKinds: CompanionModule["pageKinds"], opts?: { throwsOnPage?: boolean }): CompanionModule & { calls: string[] } {
  const calls: string[] = [];
  return {
    id,
    title: id,
    requiredScopes: [],
    pageKinds,
    calls,
    init: () => void calls.push(`init:${id}`),
    onPage: () => {
      calls.push(`page:${id}`);
      if (opts?.throwsOnPage) throw new Error(`${id} exploded`);
    },
    destroy: () => void calls.push(`destroy:${id}`),
  };
}

const ctx = {} as ModuleContext;
const settings: CompanionSettings = { ...DEFAULT_SETTINGS, modules: { market: true, other: true, off: false } };

describe("ModuleRegistry", () => {
  it("rejects duplicate module ids", () => {
    const r = new ModuleRegistry();
    r.register(fakeModule("market", []));
    expect(() => r.register(fakeModule("market", []))).toThrow(/Duplicate/);
  });

  it("dispatches only to enabled modules matching the page kind; a throwing module does not block others", async () => {
    const r = new ModuleRegistry();
    const a = fakeModule("market", ["itemMarket"], { throwsOnPage: true });
    const b = fakeModule("other", []);
    const off = fakeModule("off", []);
    r.register(a);
    r.register(b);
    r.register(off);
    await r.initAll(ctx, settings);
    await r.dispatch(ctx, settings, { kind: "itemMarket", force: false });
    expect(a.calls).toContain("page:market");
    expect(b.calls).toContain("page:other"); // ran despite a throwing
    expect(off.calls).not.toContain("page:off"); // disabled
    expect(off.calls).not.toContain("init:off");
  });

  it("kind-filtered modules do not run on other pages; null kind runs only everywhere-modules", async () => {
    const r = new ModuleRegistry();
    const a = fakeModule("market", ["itemMarket"]);
    const b = fakeModule("other", []);
    r.register(a);
    r.register(b);
    await r.dispatch(ctx, settings, { kind: "trade", force: false });
    expect(a.calls).not.toContain("page:market");
    expect(b.calls).toContain("page:other");
    await r.dispatch(ctx, settings, { kind: null, force: false });
    expect(a.calls.filter((c) => c === "page:market")).toHaveLength(0);
  });

  it("destroyAll isolates throwing destroy hooks", () => {
    const r = new ModuleRegistry();
    const bad = fakeModule("market", []);
    bad.destroy = () => {
      throw new Error("nope");
    };
    const good = fakeModule("other", []);
    r.register(bad);
    r.register(good);
    expect(() => r.destroyAll()).not.toThrow();
    expect(good.calls).toContain("destroy:other");
  });
});

/* ------------------------------------------------------------------ */
/* Lifecycle with injected fake environment                            */
/* ------------------------------------------------------------------ */

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  observed: unknown[] = [];
  disconnected = false;
  constructor(private cb: MutationCallback) {
    FakeMutationObserver.instances.push(this);
  }
  observe(target: unknown, opts: unknown): void {
    this.observed.push({ target, opts });
  }
  disconnect(): void {
    this.disconnected = true;
  }
  trigger(): void {
    this.cb([], this as unknown as MutationObserver);
  }
}

function fakeEnv(bodyRef: { current: unknown }) {
  const listeners = new Map<string, Set<() => void>>();
  const win = {
    addEventListener: (type: string, fn: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
    history: {
      pushState: vi.fn(function (this: unknown) {
        return undefined;
      }),
      replaceState: vi.fn(function (this: unknown) {
        return undefined;
      }),
    },
  };
  const env = {
    document: {
      get body() {
        return bodyRef.current;
      },
      documentElement: { className: "" },
    },
    window: win,
    MutationObserver: FakeMutationObserver,
  };
  return { env: env as never, win, listeners };
}

describe("PageLifecycle (F5)", () => {
  it("waits for a delayed <body> instead of throwing/dialoguing", async () => {
    vi.useFakeTimers();
    try {
      FakeMutationObserver.instances = [];
      const bodyRef: { current: unknown } = { current: null };
      const { env } = fakeEnv(bodyRef);
      const lc = new PageLifecycle({ onMutate: () => undefined, onNavigate: () => undefined }, env, 10);
      const started = lc.start();
      bodyRef.current = { tagName: "BODY" };
      await vi.advanceTimersByTimeAsync(60);
      await started;
      expect(FakeMutationObserver.instances).toHaveLength(1);
      expect(FakeMutationObserver.instances[0]!.observed.length).toBe(1);
      lc.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("attaches immediately when body exists; debounces mutations; destroy restores history + disconnects", async () => {
    vi.useFakeTimers();
    try {
      FakeMutationObserver.instances = [];
      const bodyRef: { current: unknown } = { current: { tagName: "BODY" } };
      const { env, win } = fakeEnv(bodyRef);
      const originalPush = win.history.pushState;
      const onMutate = vi.fn();
      const lc = new PageLifecycle({ onMutate, onNavigate: () => undefined }, env, 10);
      await lc.start();
      expect(FakeMutationObserver.instances).toHaveLength(1);
      const observer = FakeMutationObserver.instances[0]!;

      observer.trigger();
      observer.trigger();
      observer.trigger();
      await vi.advanceTimersByTimeAsync(15);
      expect(onMutate).toHaveBeenCalledTimes(1); // debounce coalesced the burst

      // pushState was patched to signal SPA navigation through the original
      expect(win.history.pushState).not.toBe(originalPush);
      lc.destroy();
      expect(observer.disconnected).toBe(true);
      expect(win.history.pushState).toBe(originalPush); // restored
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up gracefully (no attach, no throw) when body never appears", async () => {
    vi.useFakeTimers();
    try {
      FakeMutationObserver.instances = [];
      const bodyRef: { current: unknown } = { current: null } as never;
      bodyRef.current = null;
      const { env } = fakeEnv(bodyRef);
      const lc = new PageLifecycle({ onMutate: () => undefined, onNavigate: () => undefined }, env, 10);
      const started = lc.start();
      await vi.advanceTimersByTimeAsync(5_100);
      await expect(started).resolves.toBeUndefined();
      expect(FakeMutationObserver.instances).toHaveLength(0);
      lc.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
