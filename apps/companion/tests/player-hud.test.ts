import { describe, expect, it } from "vitest";
import { backoffDelaySeconds, formatRemaining, remainingSeconds } from "../src/modules/player-hud.js";

describe("player HUD countdown helpers", () => {
  it("remainingSeconds derives from absolute timestamps and clamps at zero", () => {
    const nowMs = 1_700_000_000_000;
    expect(remainingSeconds(1_700_000_125, nowMs)).toBe(125);
    expect(remainingSeconds(1_699_999_900, nowMs)).toBe(0);
    expect(remainingSeconds(null, nowMs)).toBeNull();
    expect(remainingSeconds(undefined, nowMs)).toBeNull();
  });

  it("formatRemaining renders mm:ss and h:mm:ss without negative values", () => {
    expect(formatRemaining(0)).toBe("0:00");
    expect(formatRemaining(65)).toBe("1:05");
    expect(formatRemaining(3725)).toBe("1:02:05");
    expect(formatRemaining(-10)).toBe("0:00");
  });

  it("backoff ladder is bounded", () => {
    expect(backoffDelaySeconds(0)).toBe(5);
    expect(backoffDelaySeconds(1)).toBe(15);
    expect(backoffDelaySeconds(2)).toBe(45);
    expect(backoffDelaySeconds(99)).toBe(90);
  });
});
