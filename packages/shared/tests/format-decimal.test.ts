import { describe, expect, it } from "vitest";
import { formatDecimal, roundDecimalHalfUp } from "../src/format.js";

describe("formatDecimal", () => {
  it("strips floating-point artifacts from respect-like values", () => {
    expect(formatDecimal(36.60000000000001)).toBe("36.6");
    expect(formatDecimal(0.1 + 0.2)).toBe("0.3");
    expect(formatDecimal(136)).toBe("136");
    expect(formatDecimal(-12.006)).toBe("-12.01");
  });

  // AUD-49/C-17: exact-half cases round on the DECIMAL representation the
  // human meant (schoolvoorbeeld), not the binary float approximation —
  // binary Math.round(1.005*100)/100 and (2.675).toFixed(2) both round DOWN.
  it("rounds exact halves decimal-essentially (half away from zero)", () => {
    expect(formatDecimal(1.005)).toBe("1.01");
    expect(formatDecimal(2.675)).toBe("2.68");
    expect(formatDecimal(0.005)).toBe("0.01");
    expect(formatDecimal(-2.5, 0)).toBe("-3");
    expect(formatDecimal(9.995)).toBe("10");
    expect(roundDecimalHalfUp(2.5, 0)).toBe(3);
    expect(roundDecimalHalfUp(1.004, 2)).toBe(1);
    expect(roundDecimalHalfUp(999.999, 2)).toBe(1000);
  });

  it("handles null/undefined/NaN as em dash", () => {
    expect(formatDecimal(null)).toBe("—");
    expect(formatDecimal(undefined)).toBe("—");
    expect(formatDecimal(Number.NaN)).toBe("—");
  });
});
