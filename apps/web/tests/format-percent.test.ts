import { describe, expect, it } from "vitest";
import { formatPercentFixed2 } from "../src/lib/format-percent";

/**
 * AUD-49: percent display must round decimal-essentially half-up.
 * Binary `(1.005).toFixed(2)` is "1.00" and `(2.675).toFixed(2)` is
 * "2.67" (both stored just below the decimal half); the display must
 * show the school-example results instead. Width stays 2dp.
 */
describe("formatPercentFixed2", () => {
  it("rounds exact halves up (decimal representation, not binary float)", () => {
    expect(formatPercentFixed2(1.005)).toBe("1.01");
    expect(formatPercentFixed2(2.675)).toBe("2.68");
    expect(formatPercentFixed2(0.005)).toBe("0.01");
    expect(formatPercentFixed2(-1.005)).toBe("-1.01");
    expect(formatPercentFixed2(-2.675)).toBe("-2.68");
    expect(formatPercentFixed2(9.995)).toBe("10.00");
  });

  it("keeps fixed 2dp width for non-half values", () => {
    expect(formatPercentFixed2(12.5)).toBe("12.50");
    expect(formatPercentFixed2(-20)).toBe("-20.00");
    expect(formatPercentFixed2(0)).toBe("0.00");
    expect(formatPercentFixed2(1.004)).toBe("1.00");
    // Rounds to zero: no negative-zero display (binary toFixed gave "-0.00").
    expect(formatPercentFixed2(-0.004)).toBe("0.00");
  });
});
