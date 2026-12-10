/**
 * P0-01/P0-02 pure-conversion + gating tests (no DB): /user/money snapshot
 * mapping (null city-bank/faction shapes, defensive timestamp shapes) and
 * the education change-gate truth table.
 */
import { describe, expect, it } from "vitest";
import { moneySnapshotInputFrom } from "../src/sync/handlers.js";
import { educationStateChanged } from "../../../packages/database/src/repositories/ingest.js";

const NOW = 1_792_000_000;
const NOW_DATE = new Date(NOW * 1000);

describe("moneySnapshotInputFrom (P0-01)", () => {
  it("maps a full payload with city-bank investment", () => {
    const input = moneySnapshotInputFrom(
      {
        points: 500,
        wallet: 1_000_000,
        company: 0,
        vault: 2_000_000,
        cayman_bank: 3_000_000,
        city_bank: {
          amount: 5_000_000,
          profit: 250_000,
          duration: 30,
          interest_rate: 4.2,
          until: NOW + 86_400,
          invested_at: NOW - 86_400,
        },
        faction: { money: 10_000, points: 7 },
        daily_networth: 42_000_000,
      },
      NOW_DATE,
      NOW,
    );
    expect(input.wallet).toBe(BigInt(1_000_000));
    expect(input.dailyNetworth).toBe(BigInt(42_000_000));
    expect(input.cityBankAmount).toBe(BigInt(5_000_000));
    expect(input.cityBankProfit).toBe(BigInt(250_000));
    expect(input.cityBankUntil?.getTime()).toBe((NOW + 86_400) * 1000);
    expect(input.cityBankInvestedAt?.getTime()).toBe((NOW - 86_400) * 1000);
    expect(input.factionMoney).toBe(BigInt(10_000));
    expect(input.factionPoints).toBe(BigInt(7));
  });

  it("null city-bank and null faction stay null (never zero-filled)", () => {
    const input = moneySnapshotInputFrom(
      {
        points: 0,
        wallet: 0,
        company: 0,
        vault: 0,
        cayman_bank: 0,
        city_bank: null,
        faction: null,
        daily_networth: 0,
      },
      NOW_DATE,
      NOW,
    );
    expect(input.cityBankAmount).toBeNull();
    expect(input.cityBankProfit).toBeNull();
    expect(input.cityBankUntil).toBeNull();
    expect(input.cityBankInvestedAt).toBeNull();
    expect(input.factionMoney).toBeNull();
    expect(input.factionPoints).toBeNull();
  });

  it("matured city-bank (until cleared to null) keeps amount, drops until", () => {
    const input = moneySnapshotInputFrom(
      {
        points: 1,
        wallet: 2,
        company: 3,
        vault: 4,
        cayman_bank: 5,
        city_bank: { amount: 100, profit: null, duration: 7, interest_rate: 1, until: null, invested_at: null },
        faction: null,
        daily_networth: 6,
      },
      NOW_DATE,
      NOW,
    );
    expect(input.cityBankAmount).toBe(BigInt(100));
    expect(input.cityBankProfit).toBeNull();
    expect(input.cityBankUntil).toBeNull();
    expect(input.cityBankInvestedAt).toBeNull();
  });

  it("normalizes seconds-remaining and millisecond timestamp shapes", () => {
    const remaining = moneySnapshotInputFrom(
      {
        points: 0, wallet: 0, company: 0, vault: 0, cayman_bank: 0,
        city_bank: { amount: 1, profit: 0, duration: 1, interest_rate: 1, until: 3600, invested_at: NOW },
        faction: null, daily_networth: 0,
      },
      NOW_DATE,
      NOW,
    );
    expect(remaining.cityBankUntil?.getTime()).toBe((NOW + 3600) * 1000);

    const millis = moneySnapshotInputFrom(
      {
        points: 0, wallet: 0, company: 0, vault: 0, cayman_bank: 0,
        city_bank: { amount: 1, profit: 0, duration: 1, interest_rate: 1, until: (NOW + 7200) * 1000, invested_at: NOW },
        faction: null, daily_networth: 0,
      },
      NOW_DATE,
      NOW,
    );
    expect(millis.cityBankUntil?.getTime()).toBe((NOW + 7200) * 1000);
  });
});

describe("educationStateChanged (P0-02 gate)", () => {
  const last = {
    complete: [1, 2, 3],
    currentId: 9,
    currentUntil: new Date((NOW + 3600) * 1000),
  };

  it("no change (complete order-insensitive) → no write", () => {
    expect(
      educationStateChanged(last, {
        complete: [3, 1, 2],
        currentId: 9,
        currentUntil: new Date((NOW + 3600) * 1000),
      }),
    ).toBe(false);
  });

  it("a new completed course → changed", () => {
    expect(
      educationStateChanged(last, {
        complete: [1, 2, 3, 4],
        currentId: 9,
        currentUntil: last.currentUntil,
      }),
    ).toBe(true);
  });

  it("current course enrollment/completion transitions → changed", () => {
    expect(educationStateChanged(last, { complete: [1, 2, 3], currentId: 10, currentUntil: null })).toBe(true);
    expect(educationStateChanged(last, { complete: [1, 2, 3], currentId: null, currentUntil: null })).toBe(true);
  });

  it("Torn-published until shift → changed", () => {
    expect(
      educationStateChanged(last, {
        complete: [1, 2, 3],
        currentId: 9,
        currentUntil: new Date((NOW + 7200) * 1000),
      }),
    ).toBe(true);
  });

  it("defensive stored-complete parsing: non-array stored value counts as empty", () => {
    expect(
      educationStateChanged(
        { complete: "garbage", currentId: null, currentUntil: null },
        { complete: [], currentId: null, currentUntil: null },
      ),
    ).toBe(false);
    expect(
      educationStateChanged(
        { complete: null, currentId: null, currentUntil: null },
        { complete: [5], currentId: null, currentUntil: null },
      ),
    ).toBe(true);
  });
});
