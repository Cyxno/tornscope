import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  composeDrugCooldown,
  COOLDOWN_COPY,
  TIMER_COMPOSITION,
  composeNotification,
} from "@tornscope/shared";

/**
 * 2.10.2 cooldown-copy regression guard.
 *
 * The reported bug: three different cooldowns shared one generic
 * "Cooldown ready" title, and the alert engine's copy had drifted from the
 * central composition module. This suite is deliberately DB-free. It asserts
 * the SHARED composition that the engine now uses (the real user-facing
 * strings), plus a SMALL, clearly-commented source-text guard proving the
 * engine was actually rewired to that composition and the timer-transition
 * loop was restored. Source-text guards are a legitimate last line of defence
 * against a refactor that re-introduces hardcoded copy; they are intentionally
 * minimal (no behaviour is re-implemented by reading source).
 */

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const ALERTS_ENGINE = read("../src/alerts/engine.ts");
const NOTIF_ENGINE = read("../src/notifications/engine.ts");
const SHARED_NOTIFICATIONS = read("../../../packages/shared/src/notifications.ts");

describe("shared cooldown composition (the copy the engine now uses)", () => {
  it("drug cooldown is EXACT generic copy and never names a drug", () => {
    const drug = composeDrugCooldown();
    expect(drug).toEqual({
      title: "Drug cooldown ready",
      body: "Your drug cooldown has finished. You can use drugs again.",
    });
    for (const name of ["Xanax", "Ecstasy", "Vicodin"]) {
      expect(`${drug.title} ${drug.body}`).not.toContain(name);
    }
  });

  it("medical / booster copy are distinct and correct (no repeated generic)", () => {
    expect(COOLDOWN_COPY.medical).toEqual({
      title: "Medical cooldown ready",
      body: "Your medical cooldown has finished. You can use medical items again.",
    });
    expect(COOLDOWN_COPY.booster).toEqual({
      title: "Booster cooldown ready",
      body: "Your booster cooldown has finished. You can use boosters again.",
    });
    expect(new Set([COOLDOWN_COPY.drug.title, COOLDOWN_COPY.medical.title, COOLDOWN_COPY.booster.title]).size).toBe(3);
  });

  it("TIMER_COMPOSITION resolves each cooldown type to its own copy", () => {
    expect(TIMER_COMPOSITION.drug_cooldown).toEqual(COOLDOWN_COPY.drug);
    expect(TIMER_COMPOSITION.medical_cooldown).toEqual(COOLDOWN_COPY.medical);
    expect(TIMER_COMPOSITION.booster_cooldown).toEqual(COOLDOWN_COPY.booster);
    expect(composeNotification("drug_cooldown")!.body).not.toContain("is ready.");
  });
});

/* -------------------------------------------------------------------------- */
/* Source-text guards — keep these SMALL and purely structural.                 */
/* -------------------------------------------------------------------------- */

describe("2.10.2 engine regression guards (source-text)", () => {
  it("alerts/engine.ts NO LONGER hardcodes the generic `title: \"Cooldown ready\"`", () => {
    // Regression: a single generic title was emitted for all three cooldowns.
    expect(ALERTS_ENGINE).not.toContain('title: "Cooldown ready"');
  });

  it("alerts/engine.ts DOES carry `payload: { cooldownKind }` and uses composeDrugCooldown", () => {
    // The kind must survive evaluation → ingestion → push so drug/medical/
    // booster stay distinct end-to-end.
    expect(ALERTS_ENGINE).toContain("payload: { cooldownKind }");
    expect(ALERTS_ENGINE).toContain("composeDrugCooldown");
    expect(ALERTS_ENGINE).toContain("COOLDOWN_COPY");
  });

  it("shared/notifications.ts TIMER_RULES no longer contains the generic `\"Your drug cooldown is ready.\"`", () => {
    expect(SHARED_NOTIFICATIONS).not.toContain("Your drug cooldown is ready.");
    // The refined per-kind wording IS present instead.
    expect(SHARED_NOTIFICATIONS).toContain("Your drug cooldown has finished. You can use drugs again.");
    expect(SHARED_NOTIFICATIONS).toContain("Your medical cooldown has finished. You can use medical items again.");
    expect(SHARED_NOTIFICATIONS).toContain("Your booster cooldown has finished. You can use boosters again.");
  });

  it("F10: the alerts engine uses the SAME central landing copy (no drift)", () => {
    // Before 2.10.2 remediation the Proactive Alerts inbox said
    // "Travel landed" / "Your flight landed — welcome home." while the
    // canonical push said "You have landed". One fact, one wording.
    expect(ALERTS_ENGINE).toContain("composeTravelLanded");
    expect(ALERTS_ENGINE).not.toContain('title: "Travel landed"');
    expect(ALERTS_ENGINE).not.toContain("welcome home");
  });

  it("F13: notifications/engine.ts distinguishes an unobservable travel field", () => {
    expect(NOTIF_ENGINE).toContain("travelObserved");
    expect(NOTIF_ENGINE).toContain("travelUsable");
  });

  it("notifications/engine.ts contains the RESTORED `for (const event of events)` loop", () => {
    // 2.0.5 computed diffTimerTransitions().events then discarded them: all
    // cooldown/release/landing notifications silently stopped. The loop must
    // still be there to ingest every transition event.
    expect(NOTIF_ENGINE).toContain("for (const event of events)");
    // And it must actually ingest each event (not just iterate).
    expect(NOTIF_ENGINE).toContain("await ingest(userId, {");
  });
});
