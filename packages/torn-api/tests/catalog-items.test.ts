import { describe, expect, it } from "vitest";
import { TornEndpoints, TornItemSchema } from "../src/index.js";

/**
 * AUD-18 (C-10): one non-numeric Torn `market_price` (null / string / {})
 * must not abort the whole catalog+snapshot sync via Zod. The schema carries
 * the raw value through as `unknown`; the worker's parseCatalogMarketPrice
 * guard (apps/worker price-snapshots suite) then decides usability per item.
 * Pre-fix, `z.number()` on market_price threw before that guard was reachable.
 */
describe("TornItemSchema market_price tolerance (AUD-18)", () => {
  const base = { id: 206, name: "Xanax", type: "Drug" };

  it("passes null / string / {} / missing market_price through untouched", () => {
    expect(TornItemSchema.parse({ ...base, value: { market_price: null } }).value?.market_price).toBeNull();
    expect(TornItemSchema.parse({ ...base, value: { market_price: "8500" } }).value?.market_price).toBe("8500");
    expect(TornItemSchema.parse({ ...base, value: { market_price: {} } }).value?.market_price).toEqual({});
    expect(TornItemSchema.parse({ ...base, value: {} }).value?.market_price).toBeUndefined();
    expect(TornItemSchema.parse({ ...base }).value).toBeUndefined();
    expect(TornItemSchema.parse({ ...base, value: null }).value).toBeNull();
  });

  it("passes a numeric market_price through as a number", () => {
    expect(TornItemSchema.parse({ ...base, value: { market_price: 8500 } }).value?.market_price).toBe(8500);
  });

  it("schema-e2e: tornItems() survives a mixed payload with one bad price per shape", async () => {
    const payload = {
      items: [
        { id: 1, name: "Good", type: "Plushie", value: { market_price: 1000 } },
        { id: 2, name: "NullPrice", type: "Plushie", value: { market_price: null } },
        { id: 3, name: "StringPrice", type: "Plushie", value: { market_price: "900" } },
        { id: 4, name: "ObjectPrice", type: "Plushie", value: { market_price: {} } },
        { id: 5, name: "NoValue", type: "Plushie" },
      ],
    };
    const fakeClient = {
      get: async (_path: string, _params: unknown, schema: { parse: (v: unknown) => unknown }) =>
        schema.parse(payload),
    } as unknown as ConstructorParameters<typeof TornEndpoints>[0];
    const endpoints = new TornEndpoints(fakeClient);
    const items = await endpoints.tornItems("All");
    expect(items.map((i) => i.id)).toEqual([1, 2, 3, 4, 5]);
    expect(items[0]!.value?.market_price).toBe(1000);
    expect(items[1]!.value?.market_price).toBeNull();
    expect(items[2]!.value?.market_price).toBe("900");
    expect(items[3]!.value?.market_price).toEqual({});
    expect(items[4]!.value?.market_price).toBeUndefined();
  });
});
