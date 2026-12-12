import { describe, expect, it } from "vitest";
import { fmtAge, fmtGateReason, fmtMoney, fmtPct, fmtSignedMoney } from "../src/format.js";
import { loadSettings, normalizeApiBase, saveSettings } from "../src/gm.js";
import { parseMoneyText, parseQuantityText } from "../src/dom.js";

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
    expect(fmtAge(null, 1_000_000)).toBe("never observed");
    expect(fmtAge(1_000_000 - 7200, 1_000_000)).toBe("observed 2h ago");
    expect(fmtGateReason("insufficient_observations")).toContain("≥7");
  });
});

describe("page number parsing", () => {
  it("parses Torn money/quantity strings and rejects junk", () => {
    expect(parseMoneyText("$1,234,567")).toBe(1234567);
    expect(parseMoneyText("no price")).toBeNull();
    expect(parseQuantityText("x1,234")).toBe(1234);
    expect(parseQuantityText("0")).toBeNull();
    expect(parseQuantityText("")).toBeNull();
  });
});

describe("settings storage", () => {
  it("normalizes API base to an origin and round-trips via script storage", () => {
    expect(normalizeApiBase("https://ts.example.com/")).toBe("https://ts.example.com");
    expect(normalizeApiBase("ftp://nope.example")).toBeNull();
    expect(normalizeApiBase("")).toBeNull();
    saveSettings({ apiBase: "https://ts.example.com/", token: "tsc_secret", theme: "paper" });
    const loaded = loadSettings();
    expect(loaded.apiBase).toBe("https://ts.example.com");
    expect(loaded.token).toBe("tsc_secret");
    expect(loaded.theme).toBe("paper");
  });
});
