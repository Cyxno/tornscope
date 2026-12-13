import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Regression (1.8C): the web→API proxy must forward the Authorization
 * header. The Companion authenticates exclusively with a Bearer pairing
 * token (no session cookie); dropping the header at the proxy made
 * every Companion request arrive unauthenticated (403) even with a
 * perfectly valid token — invisible to API-direct tests.
 */

vi.mock("$env/dynamic/private", () => ({ env: { API_BASE_URL: "http://api.test" } }));

import { POST } from "../src/routes/api/[...path]/+server";

interface CapturedCall {
  url: string;
  init: { headers: Record<string, string> };
}

function stubFetch(captured: CapturedCall[]): void {
  vi.stubGlobal("fetch", async (url: string | URL, init?: { headers: Record<string, string> }) => {
    captured.push({ url: String(url), init: init as { headers: Record<string, string> } });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function callProxy(headers: Record<string, string>): Promise<Response> {
  const request = new Request("http://web.test/api/companion/context/items", {
    method: "POST",
    headers,
    body: JSON.stringify({ itemIds: [206] }),
  });
  return await POST({
    request,
    params: { path: "companion/context/items" },
    url: new URL(request.url),
    getClientAddress: () => "127.0.0.1",
  } as never);
}

describe("web API proxy Authorization forwarding (1.8C)", () => {
  it("forwards a Bearer Authorization header unchanged to the API", async () => {
    const captured: CapturedCall[] = [];
    stubFetch(captured);
    const res = await callProxy({
      authorization: "Bearer tsc_example-marker",
      "content-type": "application/json",
    });
    expect(res.status).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("http://api.test/api/companion/context/items");
    expect(captured[0]!.init.headers.authorization).toBe("Bearer tsc_example-marker");
  });

  it("does not invent an Authorization header when the client sent none", async () => {
    const captured: CapturedCall[] = [];
    stubFetch(captured);
    await callProxy({ "content-type": "application/json" });
    expect(captured[0]!.init.headers.authorization).toBeUndefined();
  });
});
