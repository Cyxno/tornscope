import { describe, expect, it } from "vitest";
import { pushEndpointDnsVerdict } from "../src/notifications/engine.js";

/**
 * AUD-54 (F-6): worker push DNS-recheck verdicts — the send path revokes on
 * "private", treats "unresolvable" as transient, and only sends on "public".
 * Literal-IP cases are resolver-independent; localhost resolves via the
 * hosts file in every supported environment.
 */
describe("pushEndpointDnsVerdict (AUD-54)", () => {
  it("literal private/loopback IPs are private", async () => {
    expect(await pushEndpointDnsVerdict("https://127.0.0.1:443/send/abc")).toBe("private");
    expect(await pushEndpointDnsVerdict("https://10.0.0.5/send/abc")).toBe("private");
    expect(await pushEndpointDnsVerdict("https://192.168.1.10/send/abc")).toBe("private");
    expect(await pushEndpointDnsVerdict("https://[::1]/send/abc")).toBe("private");
  });

  it("literal public IPs are public", async () => {
    expect(await pushEndpointDnsVerdict("https://8.8.8.8/send/abc")).toBe("public");
  });

  it("localhost (loopback by resolution) is private", async () => {
    expect(await pushEndpointDnsVerdict("https://localhost/send/abc")).toBe("private");
  });

  it("unparseable endpoints are unresolvable (transient, never revoked on DNS alone)", async () => {
    expect(await pushEndpointDnsVerdict("not a url")).toBe("unresolvable");
  });
});
