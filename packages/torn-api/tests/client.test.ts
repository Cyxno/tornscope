import { afterEach, describe, expect, it, vi } from "vitest";
import { RateLimiter } from "../src/rate-limiter.js";
import { TornApiClient, splitLink, sanitizePath } from "../src/client.js";
import { TornApiError, tornKindForCode } from "../src/errors.js";
import { z } from "zod";

/**
 * Tests use a mocked fetch: no real Torn API calls are made and no real
 * responses are fabricated as fixtures - only minimal synthetic envelopes
 * matching the documented response shape.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RateLimiter", () => {
  it("serializes concurrent runs", async () => {
    const limiter = new RateLimiter(0);
    let concurrent = 0;
    let maxConcurrent = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        limiter.run(async () => {
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          await new Promise((r) => setTimeout(r, 5));
          concurrent -= 1;
        })
      )
    );
    expect(maxConcurrent).toBe(1);
  });
});

describe("tornKindForCode", () => {
  it("classifies documented Torn error codes", () => {
    expect(tornKindForCode(2).kind).toBe("key_invalid");
    expect(tornKindForCode(5).kind).toBe("rate_limited");
    expect(tornKindForCode(8).kind).toBe("transient");
    expect(tornKindForCode(16).kind).toBe("access_denied");
    expect(tornKindForCode(17).kind).toBe("transient");
    expect(tornKindForCode(18).kind).toBe("key_paused");
  });
});

describe("TornApiClient", () => {
  function clientWith(fetchImpl: ReturnType<typeof vi.fn>): TornApiClient {
    return new TornApiClient("TESTKEY123", {
      baseUrl: "https://api.torn.com/v2",
      minRequestIntervalMs: 0,
      maxRetries: 2,
      retryBaseDelayMs: 1,
      logger: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
  }

  it("returns validated data and hides the key from URLs", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).not.toContain("TESTKEY123");
      return jsonResponse({ profile: { id: 1, name: "Test", level: 10 } });
    });
    const client = clientWith(fetchImpl);
    const schema = z.object({ profile: z.object({ id: z.number(), name: z.string(), level: z.number() }) });
    const result = await client.get("/user/basic", { from: 123 }, schema);
    expect(result.profile.name).toBe("Test");
    const calledUrl = String(fetchImpl.mock.calls[0]![0]);
    expect(calledUrl).toContain("/user/basic");
    const headers = (fetchImpl.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("ApiKey TESTKEY123");
  });

  it("maps Torn error payloads to classified TornApiError", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { code: 2, error: "Incorrect Key" } }));
    const client = clientWith(fetchImpl);
    await expect(client.get("/user/basic")).rejects.toMatchObject({ kind: "key_invalid", tornCode: 2 });
  });

  it("retries transient errors then succeeds", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls < 3) return jsonResponse({ error: { code: 17, error: "backend error occurred, try again" } });
      return jsonResponse({ profile: { id: 1 } });
    });
    const client = clientWith(fetchImpl);
    const result = await client.get("/user/profile");
    expect((result as { profile: { id: number } }).profile.id).toBe(1);
    expect(calls).toBe(3);
  });

  it("does not retry permanent errors", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { code: 2, error: "Incorrect Key" } }));
    const client = clientWith(fetchImpl);
    await expect(client.get("/user/basic")).rejects.toBeInstanceOf(TornApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries Torn rate-limit responses (code 5) with backoff, then succeeds", async () => {
    // Combined API+worker traffic can transiently reach the documented
    // per-user limit — code 5 MUST be retried, never surfaced (the designed
    // second line of defense for the process-local limiter architecture).
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ error: { code: 5, error: "Too many requests" } });
      return jsonResponse({ profile: { id: 7 } });
    });
    const client = clientWith(fetchImpl);
    const result = await client.get("/user/profile");
    expect((result as { profile: { id: number } }).profile.id).toBe(7);
    expect(calls).toBe(2);
  });

  it("limiter spacing is process-local by design: two instances never coordinate", async () => {
    // Documented V1 architecture (see rate-limiter.ts header and
    // docs/HOSTED-SECURITY.md): API and worker each pace their own traffic.
    // This pins the assumption so any future cross-process coordination is a
    // conscious change.
    const a = new RateLimiter(20);
    const b = new RateLimiter(20);
    const start = Date.now();
    await Promise.all([a.run(async () => undefined), b.run(async () => undefined)]);
    // Two independent limiters do NOT serialize against each other: both
    // first calls run immediately (each instance spaces only ITS OWN runs).
    expect(Date.now() - start).toBeLessThan(20);
    let lastStart = 0;
    let spaced = true;
    const probe = new RateLimiter(25);
    for (let i = 0; i < 3; i++) {
      await probe.run(async () => {
        const now = Date.now();
        if (i > 0 && now - lastStart < 20) spaced = false;
        lastStart = now;
      });
    }
    expect(spaced).toBe(true); // but each instance does space its own runs
  });

  it("follows _metadata.links.next pagination", async () => {
    const pages = [
      { log: [{ id: 1 }], _metadata: { links: { next: "https://api.torn.com/v2/user/log?offset=2&key=TESTKEY123" } } },
      { log: [{ id: 2 }], _metadata: { links: { next: null } } },
    ];
    let call = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      expect(u).not.toContain("key=TESTKEY123"); // key stripped from links
      return jsonResponse(pages[call++]!);
    });
    const client = clientWith(fetchImpl);
    const seen: number[] = [];
    await client.paginate("/user/log", { limit: 1 }, ({ data }) => {
      const arr = (data as { log: Array<{ id: number }> }).log;
      seen.push(...arr.map((l) => l.id));
    });
    expect(seen).toEqual([1, 2]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("stops paginating when onPage returns false", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return jsonResponse({ log: [{ id: 1 }], _metadata: { links: { next: "https://api.torn.com/v2/user/log?offset=2" } } });
    });
    const client = clientWith(fetchImpl);
    await client.paginate("/user/log", {}, () => false);
    expect(calls).toBe(1);
  });
});

describe("link helpers", () => {
  it("splitLink strips the key param", () => {
    const parsed = splitLink("https://api.torn.com/v2/user/log?offset=5&key=SECRET");
    expect(parsed).not.toBeNull();
    expect(parsed!.params).toEqual({ offset: "5" });
    expect(parsed!.path).toBe("/v2/user/log");
  });

  it("sanitizePath removes query strings", () => {
    expect(sanitizePath("/user/log?cat=7&key=SECRET")).toBe("/user/log");
  });
});

describe("fetch default", () => {
  it("falls back to global fetch when no fetchImpl is injected (production path)", async () => {
    const stub = vi.fn(async () => jsonResponse({ info: { access: { level: 4 } } }));
    const original = globalThis.fetch;
    globalThis.fetch = stub as typeof fetch;
    try {
      // No options at all — exactly how apps/api constructs the client.
      const client = new TornApiClient("testkey");
      await client.get("/key/info");
      expect(stub).toHaveBeenCalledOnce();
    } finally {
      globalThis.fetch = original;
    }
  });
});

/* -------------------------------------------------------------------------- */
/* F-01: HTTP diagnostics for non-JSON / error responses                      */
/* -------------------------------------------------------------------------- */

describe("TornApiClient HTTP diagnostics (F-01)", () => {
  function diagClient(fetchImpl: ReturnType<typeof vi.fn>, logger: Record<string, ReturnType<typeof vi.fn>> = {}) {
    return new TornApiClient("TESTKEY123", {
      baseUrl: "https://api.torn.com/v2",
      minRequestIntervalMs: 0,
      maxRetries: 2,
      retryBaseDelayMs: 1,
      logger,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
  }

  function textResponse(body: string, init: { status?: number; contentType?: string; statusText?: string } = {}): Response {
    return new Response(body, {
      status: init.status ?? 200,
      statusText: init.statusText ?? "",
      headers: { "content-type": init.contentType ?? "text/plain" },
    });
  }

  async function captureError(client: TornApiClient, path = "/user/profile"): Promise<TornApiError> {
    try {
      await client.get(path);
    } catch (err) {
      expect(err).toBeInstanceOf(TornApiError);
      return err as TornApiError;
    }
    throw new Error("expected client.get to throw");
  }

  it("1. HTTP 403 with JSON Torn error keeps code mapping + torn_error diagnostics", async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(JSON.stringify({ error: { code: 16, error: "Access level too low" } }), { status: 403, contentType: "application/json" })
    );
    const err = await captureError(diagClient(fetchImpl));
    expect(err.kind).toBe("access_denied");
    expect(err.tornCode).toBe(16);
    expect(err.retryable).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(err.diagnostics).toMatchObject({ category: "torn_error", status: 403, contentType: "application/json" });
    expect(err.diagnostics!.bodyExcerpt).toContain("Access level too low");
    expect(err.diagnostics!.requestId).toBeTruthy();
  });

  it("2. HTTP 403 with HTML body: category http_403, excerpt kept, legacy kind/retry contract preserved", async () => {
    const warn = vi.fn();
    const fetchImpl = vi.fn(async () =>
      textResponse("<html><head><title>403 Forbidden</title></head><body>edge-block-marker-403</body></html>", {
        status: 403,
        contentType: "text/html",
        statusText: "Forbidden",
      })
    );
    const err = await captureError(diagClient(fetchImpl, { warn }));
    // Pre-F-01 contract for unparseable error bodies: kind transient,
    // retryable only on 5xx — unchanged so retry semantics cannot regress.
    expect(err.kind).toBe("transient");
    expect(err.retryable).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(err.diagnostics).toMatchObject({ category: "http_403", status: 403, statusText: "Forbidden", contentType: "text/html" });
    expect(err.diagnostics!.bodyExcerpt).toContain("edge-block-marker-403");
    const logged = warn.mock.calls.map((c: unknown[]) => JSON.stringify(c)).join("\n");
    expect(logged).toContain("edge-block-marker-403");
    expect(logged).toContain("http_403");
  });

  it("3. HTTP 403 with plain text body is diagnosable", async () => {
    const fetchImpl = vi.fn(async () => textResponse("Forbidden: ip temporarily blocked", { status: 403 }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.diagnostics!.category).toBe("http_403");
    expect(err.diagnostics!.bodyExcerpt).toContain("ip temporarily blocked");
  });

  it("4. HTTP 429 text body: category http_429, legacy non-retryable transient preserved", async () => {
    const fetchImpl = vi.fn(async () => textResponse("Too Many Requests", { status: 429 }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.diagnostics!.category).toBe("http_429");
    expect(err.kind).toBe("transient");
    expect(err.retryable).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("5. HTTP 500 HTML body retries with backoff (maxRetries) then throws http_5xx", async () => {
    const fetchImpl = vi.fn(async () => textResponse("upstream exploded", { status: 500, contentType: "text/html" }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.diagnostics!.category).toBe("http_5xx");
    expect(err.kind).toBe("transient");
    expect(err.retryable).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // 1 + maxRetries 2
  });

  it("6. Empty 200 body: permanent invalid-json error with empty_body category", async () => {
    const fetchImpl = vi.fn(async () => textResponse("", { status: 200 }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.kind).toBe("permanent");
    expect(err.message).toBe("torn api returned invalid json");
    expect(err.diagnostics!.category).toBe("empty_body");
    expect(err.diagnostics!.bodyExcerpt).toBeNull();
  });

  it("7. Invalid JSON on 200: permanent error with invalid_json category", async () => {
    const fetchImpl = vi.fn(async () => textResponse("{not json at all", { status: 200, contentType: "application/json" }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.kind).toBe("permanent");
    expect(err.diagnostics!.category).toBe("invalid_json");
    expect(err.diagnostics!.bodyExcerpt).toContain("{not json at all");
  });

  it("8. Timeout: TornNetworkError timedOut with timeout category", async () => {
    const fetchImpl = vi.fn(async () => {
      const e = new Error("The operation was aborted");
      e.name = "TimeoutError";
      throw e;
    });
    const client = diagClient(fetchImpl);
    const err = await captureError(client);
    expect(err).toBeInstanceOf(TornApiError);
    expect(err.kind).toBe("network");
    expect(err.diagnostics).toMatchObject({ category: "timeout", status: null });
  });

  it("8b. Connection failure: network_error category, not timed out", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const err = await captureError(diagClient(fetchImpl));
    expect(err.kind).toBe("network");
    expect(err.diagnostics!.category).toBe("network_error");
  });

  it("9. Sensitive body content is redacted in diagnostics and logs (no secret material)", async () => {
    const warn = vi.fn();
    const leaky = `denied for ApiKey TESTKEY123 bearer abcdefghij key=zzz999 secret=hunter2 user jane@example.com {"token":"tok-12345"} {'api_key': 'shhh-2222'} key = "shhh-3333" password is shhh-6666`;
    const fetchImpl = vi.fn(async () => textResponse(leaky, { status: 403 }));
    const err = await captureError(diagClient(fetchImpl, { warn }));
    const excerpt = err.diagnostics!.bodyExcerpt ?? "";
    for (const secret of ["TESTKEY123", "abcdefghij", "zzz999", "hunter2", "jane@example.com", "tok-12345", "shhh-2222", "shhh-3333", "shhh-6666"]) {
      expect(excerpt).not.toContain(secret);
    }
    expect(excerpt).toContain("«redacted»");
    const logged = warn.mock.calls.map((c: unknown[]) => JSON.stringify(c)).join("\n");
    for (const secret of ["TESTKEY123", "abcdefghij", "zzz999", "hunter2", "jane@example.com", "tok-12345", "shhh-2222", "shhh-3333", "shhh-6666"]) {
      expect(logged).not.toContain(secret);
    }
    // Error message itself never carries body content.
    expect(err.message).toBe("torn api returned http 403");
  });

  it("10. Very large error body is bounded: excerpt capped, truncated flagged", async () => {
    const fetchImpl = vi.fn(async () => textResponse("x".repeat(200_000), { status: 403 }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.diagnostics!.bodyTruncated).toBe(true);
    expect((err.diagnostics!.bodyExcerpt ?? "").length).toBeLessThanOrEqual(512);
  });

  it("11. HTTP 401 text body: category http_401", async () => {
    const fetchImpl = vi.fn(async () => textResponse("Unauthorized", { status: 401 }));
    const err = await captureError(diagClient(fetchImpl));
    expect(err.diagnostics!.category).toBe("http_401");
    expect(err.diagnostics!.status).toBe(401);
  });

  it("12. Parseable JSON without Torn error code + 403 keeps legacy permanent branch", async () => {
    const fetchImpl = vi.fn(async () => textResponse(JSON.stringify({ ok: false }), { status: 403, contentType: "application/json" }));
    const err = await captureError(diagClient(fetchImpl));
    // Legacy: parseable body without error.code fell into the status branch
    // (permanent below 500). Preserved; category still distinguishes it.
    expect(err.kind).toBe("permanent");
    expect(err.retryable).toBe(false);
    expect(err.diagnostics!.category).toBe("http_403");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  /* Review fix round (B1/M1/M2/m1) */

  it("13. B1: >8KB success JSON page parses fully (parse cap decoupled from diagnostics cap)", async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ id: i, data: { note: `row-${i}-padding` } }));
    const body = JSON.stringify({ log: rows });
    expect(body.length).toBeGreaterThan(100_000);
    const fetchImpl = vi.fn(async () => textResponse(body, { status: 200, contentType: "application/json" }));
    const client = diagClient(fetchImpl);
    const result = (await client.get("/user/log")) as { log: Array<{ id: number }> };
    expect(result.log).toHaveLength(3000);
    expect(result.log[2999]!.id).toBe(2999);
  });

  it("14. M1: rejecting text() at 403 maps to classified TornApiError (no raw escape)", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          ok: false,
          status: 403,
          statusText: "Forbidden",
          headers: { get: () => "text/html" },
          text: async () => {
            throw new Error("stream aborted mid-body");
          },
        }) as unknown as Response
    );
    const err = await captureError(diagClient(fetchImpl));
    expect(err.kind).toBe("transient");
    expect(err.retryable).toBe(false);
    expect(err.diagnostics).toMatchObject({ category: "http_403", status: 403 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("15. M1: rejecting json() double at 500 retries then throws transient TornApiError", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          ok: false,
          status: 500,
          statusText: "Internal Server Error",
          headers: { get: () => null },
          json: async () => {
            throw new SyntaxError("Unexpected token");
          },
        }) as unknown as Response
    );
    const err = await captureError(diagClient(fetchImpl));
    expect(err.kind).toBe("transient");
    expect(err.retryable).toBe(true);
    expect(err.diagnostics!.category).toBe("http_5xx");
    expect(fetchImpl).toHaveBeenCalledTimes(3); // 1 + maxRetries 2 — retry semantics preserved
  });

  it("16. M2: Torn error message text is redacted before it can persist", async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(JSON.stringify({ error: { code: 16, error: "denied ApiKey TESTKEY123 bearer abc123secret" } }), {
        status: 403,
        contentType: "application/json",
      })
    );
    const err = await captureError(diagClient(fetchImpl));
    expect(err.message).not.toContain("TESTKEY123");
    expect(err.message).not.toContain("abc123secret");
    expect(err.diagnostics!.bodyExcerpt ?? "").not.toContain("TESTKEY123");
  });

  it("17. m1: torn_error branch emits exactly one structured warn log", async () => {
    const warn = vi.fn();
    const fetchImpl = vi.fn(async () =>
      textResponse(JSON.stringify({ error: { code: 16, error: "Access level too low" } }), { status: 403, contentType: "application/json" })
    );
    await captureError(diagClient(fetchImpl, { warn }));
    const errorWarns = warn.mock.calls.filter((c: unknown[]) => JSON.stringify(c[0]).includes('"category":"torn_error"'));
    expect(errorWarns).toHaveLength(1);
  });

  it("18. Malformed shapes never escape raw: non-string error text + throwing headers.get", async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(JSON.stringify({ error: { code: 16, error: 12345 } }), { status: 403, contentType: "application/json" })
    );
    const err = await captureError(diagClient(fetchImpl));
    expect(err).toBeInstanceOf(TornApiError);
    expect(err.kind).toBe("access_denied");
    expect(err.message).toBe("torn api error 16: 12345");

    const throwingHeadersFetch = vi.fn(
      async () =>
        ({
          ok: false,
          status: 403,
          statusText: "Forbidden",
          headers: {
            get: () => {
              throw new Error("headers exploded");
            },
          },
          text: async () => "plain forbidden body",
        }) as unknown as Response
    );
    const err2 = await captureError(diagClient(throwingHeadersFetch));
    expect(err2).toBeInstanceOf(TornApiError);
    expect(err2.diagnostics).toMatchObject({ category: "http_403", contentType: null });
    expect(err2.diagnostics!.bodyExcerpt).toContain("plain forbidden body");
  });
});
