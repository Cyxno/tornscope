/**
 * P0-03/P0-04/P0-05: the seven-category widening.
 *
 * Fetch side: MONEY_LOG_KEYWORDS must carry the exact category strings the
 * normaliser routes on (titles.ts routeLog anchors: vault, hunting,
 * missions, racing, bounties, education, ammo) without dropping any
 * pre-existing keyword. Classification side: Vault → money (neutral
 * transfer, P0-05 proof), the five domains → their ActivityEvent domain
 * routes (cash stays semantic-only by doctrine), Ammo → money/expense
 * (P0-04) with unknown-direction safety (never invented income).
 */
import { describe, expect, it } from "vitest";
import { MONEY_LOG_KEYWORDS } from "../src/sync/handlers.js";
import { moneyPlanFor, routeLog } from "../../../packages/database/src/normalizers/titles.js";
import { signMoneyLog } from "../../../packages/database/src/normalizers/logs.js";

describe("MONEY_LOG_KEYWORDS (P0-03 fetch widening)", () => {
  it("carries the seven new category keywords", () => {
    for (const kw of ["vault", "hunting", "missions", "racing", "bounties", "education", "ammo"]) {
      expect(MONEY_LOG_KEYWORDS).toContain(kw);
    }
  });

  it("retains the pre-existing financial keywords (no accidental drops)", () => {
    for (const kw of ["money", "bank", "bazaar", "casino", "stock", "salary", "crime", "mug", "payout", "gym"]) {
      expect(MONEY_LOG_KEYWORDS).toContain(kw);
    }
  });

  it("has no duplicates", () => {
    expect(new Set(MONEY_LOG_KEYWORDS).size).toBe(MONEY_LOG_KEYWORDS.length);
  });
});

describe("routeLog outcomes for the widened categories", () => {
  it("Vault routes to money (P0-05: fetch was the only missing piece)", () => {
    expect(routeLog("Vault", "Property vault deposit")).toBe("money");
    expect(moneyPlanFor("Vault", "Property vault deposit")).toMatchObject({
      category: "vault",
      direction: "neutral",
      transfer: true,
    });
  });

  it("the five domains route to their ActivityEvent domains, never money", () => {
    expect(routeLog("Hunting", "Hunting session")).toBe("hunting");
    expect(routeLog("Missions", "Mission complete")).toBe("missions");
    expect(routeLog("Racing", "Racing finish official race")).toBe("racing");
    expect(routeLog("Bounties", "Bounty place")).toBe("bounties");
    expect(routeLog("Education", "Education start")).toBe("education");
  });

  it("Ammo routes to money with an expense plan (P0-04)", () => {
    expect(routeLog("Ammo", "Ammo buy")).toBe("money");
    expect(moneyPlanFor("Ammo", "Ammo buy")).toMatchObject({
      category: "ammo",
      direction: "expense",
      skip: false,
      transfer: false,
    });
  });
});

describe("signMoneyLog ammo reading (P0-04)", () => {
  it("reads the repair-proven payload {ammo, quantity, value} as a signed expense", () => {
    const sig = signMoneyLog("Ammo", "Ammo buy", { ammo: 1, quantity: 100, value: 5000 }, {});
    expect(sig.amount).toBe(-5000);
    expect(sig.direction).toBe("expense");
    expect(sig.transfer).toBe(false);
  });

  it("missing/zero value stays unknown — never invented income", () => {
    expect(signMoneyLog("Ammo", "Ammo buy", { ammo: 1, quantity: 100 }, {}).amount).toBeNull();
    expect(signMoneyLog("Ammo", "Ammo buy", { ammo: 1, quantity: 100, value: 0 }, {}).amount).toBeNull();
    expect(signMoneyLog("Ammo", "Ammo buy", { ammo: 1, quantity: 100 }, {}).direction).toBe("unknown");
  });
});
