import { afterEach, describe, expect, it, vi } from "vitest";
import { API_TIMEOUT_MS, ApiClientError, api, endpoints } from "../src/lib/api";
import { createLoadGuard } from "../src/lib/loadGuard";

/**
 * AUD-31 (G-1): fetch-timeout/AbortSignal in the typed api client.
 * A fake hanging fetch (rejects only when its signal aborts, like the
 * browser) proves the 30s-style deadline surfaces a friendly `timeout`
 * error instead of an endless skeleton; caller signals (range-switch
 * cancellation) surface as `aborted`; the bootstrap_pending retry and
 * the companion-token expiry tri-state keep their contracts.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

/** A fetch that never resolves on its own — only the abort signal ends it. */
function hangingFetch(): ReturnType<typeof vi.fn> {
  return vi.fn((_path: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api client timeout (AUD-31)", () => {
  it("defaults to a 30s deadline", () => {
    expect(API_TIMEOUT_MS).toBe(30_000);
  });

  it("a hanging request times out with a friendly error, not an endless wait", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.get("/today", { timeoutMs: 25 })).rejects.toMatchObject({
      name: "ApiClientError",
      code: "timeout",
      status: 0,
    });
    await expect(api.get("/today", { timeoutMs: 25 })).rejects.toThrow(/timed out/);
    // The abort signal really reached fetch.
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("caller cancellation (range switch) surfaces as aborted, not timeout/network", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const controller = new AbortController();
    const pending = api.get("/dashboard?preset=30d", { signal: controller.signal, timeoutMs: 5_000 });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
  });

  it("a pre-aborted signal fails fast without calling fetch", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();
    await expect(api.get("/me", { signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fast responses and real network failures keep their existing behaviour", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ hello: 1 })));
    await expect(api.get<{ hello: number }>("/today")).resolves.toEqual({ hello: 1 });

    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed");
    }));
    await expect(api.get("/today")).rejects.toMatchObject({ code: "network_error", status: 0 });
  });

  it("bootstrap_pending (425) retries still resolve after the grace window", async () => {
    const pending = jsonResponse({ error: { code: "bootstrap_pending", message: "bootstrapping" } }, 425);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.get("/me")).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("loadGuard cancellation (AUD-31)", () => {
  it("begin() aborts the previous load's signal and keeps seq semantics", () => {
    const guard = createLoadGuard();
    const first = guard.begin();
    const firstSignal = guard.signal(first);
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(firstSignal!.aborted).toBe(false);

    const second = guard.begin();
    expect(second).toBe(first + 1);
    expect(firstSignal!.aborted).toBe(true);
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);
    expect(guard.signal(second)!.aborted).toBe(false);
    // A stale seq no longer resolves to a live signal.
    expect(guard.signal(first)).toBeUndefined();
  });
});

describe("companion token expiry tri-state (AUD-11)", () => {
  let captured: Record<string, unknown> = {};

  function captureBodies(): void {
    captured = {};
    const fetchMock = vi.fn(async (_path: string, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);
  }

  it("omitted expiresInDays sends nothing (server applies the 90-day default)", async () => {
    captureBodies();
    await endpoints.createCompanionToken("Desktop");
    expect(captured).toEqual({ label: "Desktop" });
    expect("expiresInDays" in captured).toBe(false);
  });

  it("explicit null (never-expires opt-out) is actually sent", async () => {
    captureBodies();
    await endpoints.createCompanionToken("Desktop", null);
    expect(captured).toEqual({ label: "Desktop", expiresInDays: null });
  });

  it("a numeric lifetime is sent as-is", async () => {
    captureBodies();
    await endpoints.createCompanionToken(undefined, 90);
    expect(captured).toEqual({ expiresInDays: 90 });
  });
});
