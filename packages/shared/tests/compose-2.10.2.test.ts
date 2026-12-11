import { describe, expect, it } from "vitest";
import {
  composeDrugCooldown,
  COOLDOWN_COPY,
  composeTravelWarning,
  composeTravelLanded,
  composeNotification,
  TIMER_COMPOSITION,
  cooldownKindFromTimerKind,
  type AuthoritativeDrugItem,
} from "../src/notification-compose.js";

/**
 * 2.10.2 central composition — exact user-facing strings.
 *
 * The headline regression: Torn's drug cooldown is a GENERAL cooldown that
 * does not identify the next item, so the default/caller copy must NEVER name
 * a specific drug. Only an explicitly authoritative, catalogued identity may
 * produce item-specific wording, and no hardcoded single-drug mapping exists.
 */

const DRUG_NAMES = ["Xanax", "Ecstasy", "Vicodin", "Cannabis", "Speed", "PCP", "Ketamine", "LSD", "Shrooms"];

const GENERIC_TITLE = "Drug cooldown ready";
const GENERIC_BODY = "Your drug cooldown has finished. You can use drugs again.";

function assertNoDrugNames(copy: { title: string; body: string }): void {
  const text = `${copy.title} ${copy.body}`;
  for (const name of DRUG_NAMES) {
    expect(text.toLowerCase()).not.toContain(name.toLowerCase());
  }
}

describe("composeDrugCooldown — generic copy is exact and never names a drug", () => {
  it("default (no argument) uses the EXACT generic title/body", () => {
    expect(composeDrugCooldown()).toEqual({ title: GENERIC_TITLE, body: GENERIC_BODY });
  });

  it("the generic copy NEVER contains any specific drug name", () => {
    const copy = composeDrugCooldown();
    expect(copy.title).toBe(GENERIC_TITLE);
    expect(copy.body).toBe(GENERIC_BODY);
    assertNoDrugNames(copy);
    // Explicitly the three names called out in the 2.10.2 bug report.
    expect(copy.body).not.toContain("Xanax");
    expect(copy.body).not.toContain("Ecstasy");
    expect(copy.body).not.toContain("Vicodin");
  });

  it("COOLDOWN_COPY.drug is the exact generic fallback", () => {
    expect(COOLDOWN_COPY.drug).toEqual({ title: GENERIC_TITLE, body: GENERIC_BODY });
    expect(composeDrugCooldown()).toEqual(COOLDOWN_COPY.drug);
    assertNoDrugNames(COOLDOWN_COPY.drug);
  });

  it("ALWAYS falls back to generic for null / non-authoritative / missing / bad / empty identity", () => {
    const badInputs: Array<unknown> = [
      undefined,
      null,
      { authoritative: false },
      { itemId: 206, name: "Xanax", authoritative: false },
      { name: "Xanax", authoritative: true }, // missing itemId
      { itemId: 0, name: "Xanax", authoritative: true }, // bad (non-positive) itemId
      { itemId: -1, name: "Xanax", authoritative: true },
      { itemId: 2.5, name: "Xanax", authoritative: true }, // non-integer
      { itemId: 206, name: "Xanax" }, // missing authoritative flag
      { itemId: 206, name: "", authoritative: true }, // empty name
      { itemId: 206, name: "   ", authoritative: true }, // whitespace-only name
      { itemId: 206, name: "X".repeat(61), authoritative: true }, // too long
      { itemId: "206", name: "Xanax", authoritative: true }, // non-integer itemId
      { itemId: NaN, name: "Xanax", authoritative: true }, // NaN itemId
      { itemId: 206, name: "Xanax", authoritative: "true" }, // truthy but not === true
      "Xanax",
      206,
    ];
    for (const bad of badInputs) {
      const copy = composeDrugCooldown(bad as AuthoritativeDrugItem | null | undefined);
      expect(copy, JSON.stringify(bad)).toEqual(COOLDOWN_COPY.drug);
      assertNoDrugNames(copy);
    }
  });

  it("unknown / conflicting / missing identity stays generic (no fabricated detail)", () => {
    // A conflicting identity: authoritative flag true but the id/name do not
    // describe a coherent catalogue entry (unknown id, missing name).
    const conflicting = [
      { itemId: 999999, name: "", authoritative: true },
      { itemId: NaN, name: "Xanax", authoritative: true },
      { itemId: 206, name: "Vicodin", authoritative: false }, // conflict: flag false wins
    ];
    for (const item of conflicting) {
      const copy = composeDrugCooldown(item as unknown as AuthoritativeDrugItem);
      expect(copy).toEqual(COOLDOWN_COPY.drug);
      assertNoDrugNames(copy);
    }
  });

  /**
   * REGRESSION GUARD (fixed in 2.10.2): `composeDrugCooldown` originally
   * called `item.name.trim()` without checking `typeof item.name === "string"`,
   * so a partially-shaped object from untrusted JSON threw instead of falling
   * back. ANY missing / non-string / null / numeric / object name must ALWAYS
   * use the generic copy — never throw, never present an uncertain identity
   * as fact.
   */
  it("non-string or missing item.name ALWAYS falls back to generic copy", () => {
    const broken: Array<unknown> = [
      { itemId: 206, authoritative: true }, // missing name
      { itemId: 206, name: null, authoritative: true },
      { itemId: 206, name: 123, authoritative: true },
      { itemId: 206, name: {}, authoritative: true },
      { itemId: 206, name: undefined, authoritative: true },
    ];
    for (const item of broken) {
      const copy = composeDrugCooldown(item as AuthoritativeDrugItem);
      expect(copy).toEqual(COOLDOWN_COPY.drug);
      assertNoDrugNames(copy);
    }
  });
});

describe("composeDrugCooldown — item-specific wording ONLY when authoritative", () => {
  it("an authoritative catalogued item (206 / Xanax) is allowed to name it", () => {
    const copy = composeDrugCooldown({ itemId: 206, name: "Xanax", authoritative: true });
    expect(copy.title).toBe(GENERIC_TITLE);
    expect(copy.body).toContain("Xanax");
    expect(copy.body).toBe("Your drug cooldown has finished. Xanax is available to use again.");
    // It is NOT the generic body (wording is item-specific in this one case).
    expect(copy).not.toEqual(COOLDOWN_COPY.drug);
  });

  it("a DIFFERENT supported item (207 / Ecstasy) also works — no hardcoded single-drug mapping", () => {
    const xanax = composeDrugCooldown({ itemId: 206, name: "Xanax", authoritative: true });
    const ecstasy = composeDrugCooldown({ itemId: 207, name: "Ecstasy", authoritative: true });
    expect(ecstasy.body).toContain("Ecstasy");
    expect(ecstasy.body).not.toContain("Xanax");
    expect(ecstasy.body).toBe("Your drug cooldown has finished. Ecstasy is available to use again.");
    expect(ecstasy.body).not.toEqual(xanax.body);
    // A third arbitrary catalogue name proves the name is supplied by the caller.
    const vicodin = composeDrugCooldown({ itemId: 208, name: "Vicodin", authoritative: true });
    expect(vicodin.body).toContain("Vicodin");
    expect(vicodin.title).toBe(GENERIC_TITLE);
  });

  it("whitespace around an authoritative name is trimmed, not echoed", () => {
    const copy = composeDrugCooldown({ itemId: 206, name: "  Xanax  ", authoritative: true });
    expect(copy.body).toBe("Your drug cooldown has finished. Xanax is available to use again.");
  });
});

describe("COOLDOWN_COPY — medical and booster copy are distinct and correct", () => {
  it("exact medical / booster wording", () => {
    expect(COOLDOWN_COPY.medical).toEqual({
      title: "Medical cooldown ready",
      body: "Your medical cooldown has finished. You can use medical items again.",
    });
    expect(COOLDOWN_COPY.booster).toEqual({
      title: "Booster cooldown ready",
      body: "Your booster cooldown has finished. You can use boosters again.",
    });
  });

  it("all three cooldown copies are pairwise distinct (no repeated generic)", () => {
    const copies = [COOLDOWN_COPY.drug, COOLDOWN_COPY.medical, COOLDOWN_COPY.booster];
    const titles = copies.map((c) => c.title);
    const bodies = copies.map((c) => c.body);
    expect(new Set(titles).size).toBe(3);
    expect(new Set(bodies).size).toBe(3);
    // The old bug: one generic "Cooldown ready" for all three.
    for (const c of copies) {
      expect(c.title).not.toBe("Cooldown ready");
      expect(c.body).not.toBe("Your drug cooldown is ready.");
    }
    assertNoDrugNames(COOLDOWN_COPY.drug);
    assertNoDrugNames(COOLDOWN_COPY.medical);
    assertNoDrugNames(COOLDOWN_COPY.booster);
  });
});

describe("travel composition — exact titles/bodies and distinctness", () => {
  it("composeTravelWarning(10/5/2) has exact titles and bodies", () => {
    expect(composeTravelWarning(10)).toEqual({ title: "Landing in 10 minutes", body: "Your flight lands in about 10 minutes." });
    expect(composeTravelWarning(5)).toEqual({ title: "Landing in 5 minutes", body: "Your flight lands in about 5 minutes." });
    expect(composeTravelWarning(2)).toEqual({ title: "Landing in 2 minutes", body: "Your flight lands in about 2 minutes." });
  });

  it("the three warning bodies are distinct and name their own threshold", () => {
    const w10 = composeTravelWarning(10);
    const w5 = composeTravelWarning(5);
    const w2 = composeTravelWarning(2);
    expect(new Set([w10.body, w5.body, w2.body]).size).toBe(3);
    expect(w10.body).toContain("10 minutes");
    expect(w5.body).toContain("5 minutes");
    expect(w2.body).toContain("2 minutes");
  });

  // 2.13.3: destination-aware travel copy (canonical travel state, never
  // a hardcoded country list). Outbound = target country; returning = Torn.
  it("composeTravelWarning names the destination when one is known", () => {
    expect(composeTravelWarning(2, "UAE")).toEqual({
      title: "Landing in UAE in 2 minutes",
      body: "Your flight lands in UAE in about 2 minutes.",
    });
    expect(composeTravelWarning(5, "Torn")).toEqual({
      title: "Landing in Torn in 5 minutes",
      body: "Your flight lands in Torn in about 5 minutes.",
    });
    expect(composeTravelWarning(10, "Canada")).toEqual({
      title: "Landing in Canada in 10 minutes",
      body: "Your flight lands in Canada in about 10 minutes.",
    });
    expect(composeTravelWarning(2, "Cayman Islands").title).toBe("Landing in Cayman Islands in 2 minutes");
  });

  it("composeTravelWarning/Landed fall back to generic copy for unknown or implausible destinations", () => {
    for (const bad of [undefined, null, "", "   ", 42, {}, "x".repeat(41), "Bad<script>", "UAE\nin 2 minutes", "../../../etc"]) {
      expect(composeTravelWarning(2, bad).title).toBe("Landing in 2 minutes");
      expect(composeTravelWarning(2, bad).body).toBe("Your flight lands in about 2 minutes.");
      expect(composeTravelLanded(bad).title).toBe("You have landed");
    }
    expect(composeTravelWarning(2, "  UAE  ").title).toBe("Landing in UAE in 2 minutes"); // trimmed
  });

  it("composeTravelLanded(destination) names where the flight landed", () => {
    expect(composeTravelLanded("UAE")).toEqual({
      title: "Landed in UAE",
      body: "You have landed in UAE. You can act again.",
    });
    expect(composeTravelLanded("Torn")).toEqual({
      title: "Landed in Torn",
      body: "You have landed in Torn. You can act again.",
    });
  });

  it("composeTravelLanded() is exact and distinct from every pre-landing warning", () => {
    const landed = composeTravelLanded();
    expect(landed).toEqual({ title: "You have landed", body: "Your flight has landed. You can act again." });
    for (const m of [10, 5, 2] as const) {
      const w = composeTravelWarning(m);
      expect(landed.title).not.toBe(w.title);
      expect(landed.body).not.toBe(w.body);
      expect(landed.body).not.toContain("lands in"); // landed, not "will land"
    }
  });
});

describe("cooldownKindFromTimerKind — stable mapping", () => {
  it("maps cooldown_drug / drug and the long/short forms of each kind", () => {
    expect(cooldownKindFromTimerKind("cooldown_drug")).toBe("drug");
    expect(cooldownKindFromTimerKind("drug")).toBe("drug");
    expect(cooldownKindFromTimerKind("cooldown_medical")).toBe("medical");
    expect(cooldownKindFromTimerKind("medical")).toBe("medical");
    expect(cooldownKindFromTimerKind("cooldown_booster")).toBe("booster");
    expect(cooldownKindFromTimerKind("booster")).toBe("booster");
  });

  it("returns null for unknown / empty / unrelated kinds (never invents a kind)", () => {
    for (const k of ["", "unknown", "travel_landed", "cooldown_", "nerve_full", "DRUG"]) {
      expect(cooldownKindFromTimerKind(k), k).toBeNull();
    }
  });

  it("a mapped kind resolves to the matching COOLDOWN_COPY entry", () => {
    expect(COOLDOWN_COPY[cooldownKindFromTimerKind("cooldown_drug")!]).toEqual(COOLDOWN_COPY.drug);
    expect(COOLDOWN_COPY[cooldownKindFromTimerKind("cooldown_medical")!]).toEqual(COOLDOWN_COPY.medical);
    expect(COOLDOWN_COPY[cooldownKindFromTimerKind("cooldown_booster")!]).toEqual(COOLDOWN_COPY.booster);
  });
});

describe("TIMER_COMPOSITION — distinct cooldown entries match COOLDOWN_COPY", () => {
  it("drug_cooldown / medical_cooldown / booster_cooldown are three DISTINCT entries", () => {
    const ids = ["drug_cooldown", "medical_cooldown", "booster_cooldown"] as const;
    const copies = ids.map((id) => TIMER_COMPOSITION[id]);
    expect(copies.every((c) => c !== undefined)).toBe(true);
    expect(new Set(copies.map((c) => c!.title)).size).toBe(3);
    expect(new Set(copies.map((c) => c!.body)).size).toBe(3);
  });

  it("each cooldown entry EXACTLY equals its COOLDOWN_COPY counterpart", () => {
    expect(TIMER_COMPOSITION.drug_cooldown).toEqual(COOLDOWN_COPY.drug);
    expect(TIMER_COMPOSITION.medical_cooldown).toEqual(COOLDOWN_COPY.medical);
    expect(TIMER_COMPOSITION.booster_cooldown).toEqual(COOLDOWN_COPY.booster);
    // The drug entry stays generic (no drug name) and matches the fallback.
    expect(TIMER_COMPOSITION.drug_cooldown).toEqual(composeDrugCooldown());
    assertNoDrugNames(TIMER_COMPOSITION.drug_cooldown!);
  });

  it("composeNotification resolves cooldown types and returned null for owned-copy types", () => {
    expect(composeNotification("drug_cooldown")).toEqual(COOLDOWN_COPY.drug);
    expect(composeNotification("medical_cooldown")).toEqual(COOLDOWN_COPY.medical);
    expect(composeNotification("booster_cooldown")).toEqual(COOLDOWN_COPY.booster);
    expect(composeNotification("travel_landed")).toEqual(composeTravelLanded());
    expect(composeNotification("some_timeline_attention_type")).toBeNull();
    expect(composeNotification("drug_cooldown")!.body).not.toContain("is ready."); // 2.10.2 wording
  });
});
