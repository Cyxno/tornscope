import { describe, expect, it } from "vitest";
import {
  COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS,
  CompanionTokenCreateInputSchema,
} from "../src/companion.js";

/**
 * AUD-11 (F-1): companion-token lifetime contract — omitted means the 90-day
 * default (service-side), explicit null is the only never-expires opt-out.
 * Pure schema tests; the service-side default is asserted in the DB-backed
 * companion suite (apps/api/tests/companion.test.ts).
 */
describe("CompanionTokenCreateInputSchema expiry contract (AUD-11)", () => {
  it("default constant is 90 days", () => {
    expect(COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS).toBe(90);
  });

  it("omitted expiresInDays parses as undefined (service applies the 90d default)", () => {
    const parsed = CompanionTokenCreateInputSchema.parse({ label: "laptop" });
    expect(parsed.expiresInDays).toBeUndefined();
  });

  it("explicit null parses (the never-expires opt-out)", () => {
    const parsed = CompanionTokenCreateInputSchema.parse({ expiresInDays: null });
    expect(parsed.expiresInDays).toBeNull();
  });

  it("explicit in-range lifetimes parse unchanged", () => {
    expect(CompanionTokenCreateInputSchema.parse({ expiresInDays: 1 }).expiresInDays).toBe(1);
    expect(CompanionTokenCreateInputSchema.parse({ expiresInDays: 30 }).expiresInDays).toBe(30);
    expect(CompanionTokenCreateInputSchema.parse({ expiresInDays: 365 }).expiresInDays).toBe(365);
  });

  it("out-of-range lifetimes are rejected (0, 366, fractional, string)", () => {
    expect(() => CompanionTokenCreateInputSchema.parse({ expiresInDays: 0 })).toThrow();
    expect(() => CompanionTokenCreateInputSchema.parse({ expiresInDays: 366 })).toThrow();
    expect(() => CompanionTokenCreateInputSchema.parse({ expiresInDays: 1.5 })).toThrow();
    expect(() => CompanionTokenCreateInputSchema.parse({ expiresInDays: "30" })).toThrow();
  });
});
