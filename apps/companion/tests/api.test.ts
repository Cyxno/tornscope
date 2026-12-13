import { describe, expect, it } from "vitest";
import { createCompanionApi, CompanionApiError, type ApiSettings } from "../src/core/api-client.js";
import type { GmHttpDetails, GmHttpResponse } from "../src/core/gm-bridge.js";

/**
 * Wire-format regression (live smoke-test finding): parser lines carry a
 * display `name`; the strict server schemas reject unknown fields, so
 * the client must send only {itemId, quantity}. Exercised through a fake
 * manager transport — no network, no DOM.
 */

const SETTINGS: ApiSettings = { apiBase: "https://ts.example.com", token: "tsc_testtoken1234567890" };

function fakeTransport(responseBody: string, status = 200): { captured: GmHttpDetails[]; transport: (d: GmHttpDetails) => Promise<GmHttpResponse> } {
  const captured: GmHttpDetails[] = [];
  return {
    captured,
    transport: async (details) => {
      captured.push(details);
      return { status, responseText: responseBody };
    },
  };
}

describe("companion API client wire format", () => {
  it("bazaar: sends only itemId+quantity per line (parser name stripped)", async () => {
    const { captured, transport } = fakeTransport(JSON.stringify({ lines: [], feeBps: 0, generatedAt: 1 }));
    const api = createCompanionApi(transport);
    await api.fetchBazaarContext(SETTINGS, [{ itemId: 206, quantity: 3, name: "Xanax" } as never]);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("https://ts.example.com/api/companion/context/bazaar");
    expect(captured[0]!.headers?.Authorization).toBe(`Bearer ${SETTINGS.token}`);
    expect(JSON.parse(captured[0]!.data!)).toEqual({ stock: [{ itemId: 206, quantity: 3 }] });
  });

  it("trade: strips name per side and omits empty groups", async () => {
    const { captured, transport } = fakeTransport(JSON.stringify({ own: null, counterparty: null, unlabeled: null, feeBps: 500, generatedAt: 1 }));
    const api = createCompanionApi(transport);
    await api.fetchTradeContext(SETTINGS, {
      own: [{ itemId: 1, quantity: 2, name: "A" } as never],
      counterparty: [],
    });
    expect(JSON.parse(captured[0]!.data!)).toEqual({ own: [{ itemId: 1, quantity: 2 }] });
  });

  it("maps 401 to a typed unauthorized error without leaking the token", async () => {
    const { transport } = fakeTransport(JSON.stringify({ error: "nope" }), 401);
    const api = createCompanionApi(transport);
    const err = await api.fetchItemContexts(SETTINGS, [1]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CompanionApiError);
    expect((err as CompanionApiError).kind).toBe("unauthorized");
    expect((err as Error).message).not.toContain(SETTINGS.token);
  });

  it("maps a scope-denied 403 to forbidden and surfaces the server message (1.8B)", async () => {
    const { transport } = fakeTransport(
      JSON.stringify({ error: { code: "access_denied", message: "This Companion token does not grant the 'watchlist:write' scope." } }),
      403
    );
    const api = createCompanionApi(transport);
    const err = await api.addToWatchlist(SETTINGS, 206).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CompanionApiError);
    expect((err as CompanionApiError).kind).toBe("forbidden");
    expect((err as Error).message).toContain("does not grant");
    expect((err as Error).message).not.toContain(SETTINGS.token);
  });

  it("maps an invalid-token 403 to unauthorized with the server reason, not a scope guess (1.8B regression)", async () => {
    const { transport } = fakeTransport(
      JSON.stringify({ error: { code: "access_denied", message: "A valid Trading Companion token is required." } }),
      403
    );
    const api = createCompanionApi(transport);
    const err = await api.fetchItemContexts(SETTINGS, [206]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CompanionApiError);
    expect((err as CompanionApiError).kind).toBe("unauthorized");
    expect((err as Error).message).toContain("A valid Trading Companion token is required.");
    expect((err as Error).message).not.toContain("does not grant");
    expect((err as Error).message).not.toContain(SETTINGS.token);
  });

  it("rejects an http instance URL unless insecure HTTP was explicitly allowed (F6)", async () => {
    const { captured, transport } = fakeTransport(JSON.stringify({ items: [], generatedAt: 1 }));
    const api = createCompanionApi(transport);
    await expect(api.fetchItemContexts({ apiBase: "http://ts.example.com", token: "tsc_x" }, [1])).rejects.toMatchObject({ kind: "not_configured" });
    expect(captured).toHaveLength(0);
    await api.fetchItemContexts({ apiBase: "http://ts.example.com", token: "tsc_x", allowInsecureHttp: true }, [1]);
    expect(captured).toHaveLength(1);
  });

  it("maps transport failure to a typed network error", async () => {
    const api = createCompanionApi(async () => {
      throw new Error("boom");
    });
    await expect(api.fetchItemContexts(SETTINGS, [1])).rejects.toMatchObject({ kind: "network" });
  });
});
