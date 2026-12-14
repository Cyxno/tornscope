import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * V1.0 summary-composition contracts (product-wide hierarchy pass).
 *
 * Pins the conditional, range-aware summary rules at source level:
 *  - gain/day appears only when the analytics make it meaningful;
 *  - awards never occupy a hero slot (zero or otherwise) — they live in
 *    Milestones and only when non-zero;
 *  - the gym-attributed card appears only when the split is informative;
 *  - the summary grid renders however many cards earn a slot.
 */
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const progression = read("../../web/src/routes/progression/+page.svelte");
const uiDesign = read("../../../docs/UI-DESIGN.md");

describe("progression summary composition", () => {
  it("gain/day is promoted only when a full day of history makes it meaningful", () => {
    // The card is built strictly inside the non-null guard — no dead card,
    // no "less than a day of history" placeholder in the grid.
    expect(progression).toContain("if (p.summary.gainPerDay.value !== null)");
    expect(progression).not.toContain("less than a day of history");
  });

  it("awards never occupy a summary slot — they live in Milestones when non-zero", () => {
    expect(progression).not.toContain('label: "Awards');
    expect(progression).not.toContain('Awards {period}');
    const milestones = progression.indexOf('Panel title="Milestones"');
    const awardRow = progression.indexOf("Awards earned");
    expect(awardRow).toBeGreaterThan(milestones);
    expect(progression).toContain("awardsDelta !== 0");
  });

  it("gym-attributed card appears only when the split is informative", () => {
    expect(progression).toContain("gym !== p.summary.totalDelta.value");
  });

  it("the grid renders conditionally — however many cards earn a slot", () => {
    expect(progression).toContain("{#each summaryCards as card, i (card.label)}");
    expect(progression).toContain("summaryGridClass");
  });

  it("the period is named once — human range headline replaces repeated tokens", () => {
    expect(progression).toContain("rangeHeadline");
    expect(progression).toContain('"Training — current Torn day"');
    expect(progression).toContain('"Training — last 7 Torn days"');
    expect(progression).toContain('"Training — selected range"');
    expect(progression).not.toContain("{period} in training");
    expect(progression).not.toContain('label="{period} change"');
  });
});

describe("progression Section E account timeline (D-01)", () => {
  const chart = read("../../web/src/lib/components/Chart.svelte");

  it("Section E exists after Energy flow and reuses milestone windows verbatim", () => {
    const energy = progression.indexOf("Energy flow — where it came from");
    const timeline = progression.indexOf("Account timeline — how the account developed");
    expect(timeline).toBeGreaterThan(energy);
    expect(progression).toContain("crossedBetween");
    expect(progression).toContain('href="/timeline"');
  });

  it("milestone pins require the MarkPoint ECharts component registration", () => {
    expect(chart).toContain("MarkPointComponent");
    expect(progression).toContain("markPoint");
    expect(progression).toContain('kind === "total"');
  });

  it("events strip degrades independently — timeline failure never blocks progression", () => {
    expect(progression).toContain("endpoints.timeline(range, { limit: 12 }, { signal })");
  });
});

describe("2.13 editorial migration pins (G2 Character — deliberate additions)", () => {
  // Deliberate 2.13 update: no legacy assertion above changed (Section B–E
  // SectionHeader strings, Panel Milestones, summaryCards/summaryGridClass
  // and rangeHeadline pins all still hold). These pins protect the migrated
  // Progression composition itself — headline display figure, additive
  // wealth fetch, Then & Now placement, EditorialSection A, Stat history
  // figure, energy-flow medallion — plus the Energy hero figure.
  const energy = read("../../web/src/routes/energy/+page.svelte");

  it("headline block carries the display figure for total battlestats", () => {
    expect(progression).toContain('class="display-figure mt-4 text-fg">{formatKpiValue(progression.summary.totalBattlestats, formatNumberCompact)}');
    expect(progression).toContain('id="prog-masthead" class="kicker">{rangeHeadline}');
  });

  it("wealth is fetched additively and degrades to null", () => {
    expect(progression).toContain(".dashboard({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal })");
    expect(progression).toContain(".catch(() => null)");
    expect(progression).toContain("wealthSeries = dash?.networthSeries ?? null");
  });

  it("Then & Now sits after the headline and before Section A", () => {
    const figure = progression.indexOf("<ThenNowFigure");
    expect(figure).toBeGreaterThan(progression.indexOf("prog-masthead"));
    expect(figure).toBeLessThan(progression.indexOf('kicker="Section A"'));
    expect(progression).toContain('battle={progression.battlestats.series}');
    expect(progression).toContain('figureLabel="Then & Now — wealth and character" height={420}');
  });

  it("Section A uses EditorialSection; Stat history is an EditorialFigure", () => {
    expect(progression).toContain('<EditorialSection kicker="Section A" title="Battlestat progression"');
    expect(progression).toContain('label="Fig. — Stat history"');
  });

  it("energy flow arrow is the accent medallion, rotated on mobile", () => {
    expect(progression).toContain("h-10 w-10 items-center justify-center rounded-full border border-rule/40");
    expect(progression).toContain("rotate-90 text-lg leading-none lg:rotate-0");
  });

  it("energy hero chart is an EditorialFigure", () => {
    expect(energy).toContain('label="Fig. — Energy over time"');
  });
});

describe("product-wide summary rules", () => {
  it("the summary admission / zero / conditional composition rules are documented", () => {
    expect(uiDesign).toContain("Summary admission rule");
    expect(uiDesign).toContain("Range-aware rule");
    expect(uiDesign).toContain("Zero / unavailable rule");
    expect(uiDesign).toContain("Conditional composition");
  });
});
