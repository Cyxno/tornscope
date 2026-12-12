import { describe, expect, it } from "vitest";
import { fetchBazaarContext, fetchTradeContext, type CompanionApiError } from "../src/api.js";
import type { GmRequestDetails } from "../src/gm.js";

/**
 * Wire-format regression (live smoke-test finding): parser lines carry a
 * display `name`; the strict server schemas reject unknown fields, so
 * the client must send only {itemId, quantity}. Exercised through a fake
 * GM_xmlhttpRequest capture — no network, no DOM.
 */

interface Captured {
  url: string;
  method: string;
  headers?: Record<string, string>;
  data?: string;
}

function installFakeGm(responseBody: string, status = 200): Captured[] {
  const captured: Captured[] = [];
  (globalThis as Record<string, unknown>).GM_xmlhttpRequest = (details: GmRequestDetails) => {
    captured.push({ url: details.url, method: details.method, headers: details.headers, data: details.data });
    details.onload?.({ status, responseText: responseBody });
  };
  return captured;
}

const settings = { apiBase: "https://ts.example.com", token: "tsc_testtokenvalue1234567890", theme: "graphite" };

describe("companion API client wire format", () => {
  it("bazaar: sends only itemId+quantity per line (parser name stripped)", async () => {
    const captured = installFakeGm(JSON.stringify({ lines: [] }));
    await fetchBazaarContext(settings, [
      { itemId: 206, quantity: 2, name: "Xanax" } as never,
      { itemId: 321, quantity: 5, name: "Donator Pack" } as never,
    ]);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("https://ts.example.com/api/companion/context/bazaar");
    expect(JSON.parse(captured[0]!.data!)).toEqual({
      stock: [
        { itemId: 206, quantity: 2 },
        { itemId: 321, quantity: 5 },
      ],
    });
    expect(captured[0]!.headers?.Authorization).toBe(`Bearer ${settings.token}`);
  });

  it("trade: strips name per side and omits empty groups", async () => {
    const captured = installFakeGm(JSON.stringify({ own: null, counterparty: null, unlabeled: null, feeBps: 500, generatedAt: 1 }));
    await fetchTradeContext(settings, {
      own: [{ itemId: 206, quantity: 2, name: "Xanax" } as never],
      counterparty: [],
    });
    expect(JSON.parse(captured[0]!.data!)).toEqual({ own: [{ itemId: 206, quantity: 2 }] });
  });

  it("maps 403 to a typed unauthorized error without leaking the token", async () => {
    installFakeGm(JSON.stringify({ error: "nope" }), 403);
    const err = await fetchBazaarContext(settings, [{ itemId: 206, quantity: 1 }]).catch((e: CompanionApiError) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as CompanionApiError).kind).toBe("unauthorized");
    expect(String((err as Error).message)).not.toContain(settings.token);
  });
});
