import { describe, expect, it } from "vitest";
import { fmtAge, fmtGateReason, fmtMoney, fmtPct, fmtSignedMoney } from "../src/format.js";
import { parseQuantityText } from "../src/parsers/dom.js";

describe("display formatting (no computation)", () => {
  it("renders null as unavailable — never as $0", () => {
    expect(fmtMoney(null)).toBe("unavailable");
    expect(fmtMoney(undefined)).toBe("unavailable");
    expect(fmtSignedMoney(null)).toBe("unavailable");
    expect(fmtPct(null)).toBe("unavailable");
    expect(fmtMoney(0)).toBe("$0"); // a real computed zero stays visible as zero
  });

  it("formats money/percent/age for display", () => {
    expect(fmtMoney(1234567)).toBe("$1,234,567");
    expect(fmtSignedMoney(-250)).toBe("-$250");
    expect(fmtPct(-20)).toBe("-20.00%");
    // AUD-49: exact halves round decimal-half-up (binary toFixed would
    // give 1.00% / 2.67% / -2.67%).
    expect(fmtPct(1.005)).toBe("1.01%");
    expect(fmtPct(2.675)).toBe("2.68%");
    expect(fmtPct(-2.675)).toBe("-2.68%");
    expect(fmtPct(0.005)).toBe("0.01%");
    expect(fmtAge(null, 1_000_000)).toBe("never observed");
    expect(fmtAge(1_000_000 - 7200, 1_000_000)).toBe("observed 2h ago");
  });

  it("gate reasons stay human-readable", () => {
    expect(fmtGateReason("insufficient_observations")).toBe("not enough observed days yet (needs ≥7 in 30d)");
    expect(fmtGateReason("some_future_reason")).toBe("some_future_reason");
  });
});

describe("page number parsing", () => {
  it("parses Torn quantity strings and rejects junk", () => {
    expect(parseQuantityText("x1,234")).toBe(1234);
    expect(parseQuantityText("0")).toBeNull();
    expect(parseQuantityText("-5")).toBeNull();
    expect(parseQuantityText("")).toBeNull();
  });
});
