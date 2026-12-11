/**
 * B-03 delta-chip view model + toggle wiring contracts.
 * Pure formatting rules: compare-off renders nothing; unproven comparisons
 * render a muted dash (never a zero); percentages only when emitted.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deltaChipView } from "../src/lib/compare-view";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("deltaChipView", () => {
  it("compare off (undefined) renders nothing", () => {
    expect(deltaChipView(undefined, "money")).toBeNull();
  });

  it("unproven comparison renders a muted dash, never a zero", () => {
    const v = deltaChipView({ delta: null, deltaPct: null, coverage: "unavailable", baseline: null }, "money");
    expect(v).toMatchObject({ text: "—", tone: "neutral" });
    expect(v!.title).toContain("unavailable");
  });

  it("positive delta with pct: arrow, signed value, pct, baseline in title", () => {
    const v = deltaChipView({ delta: 600_000, deltaPct: 150, coverage: "full", baseline: 400_000 }, "money", "Previous 7D");
    expect(v!.tone).toBe("positive");
    expect(v!.text).toContain("+150%");
    expect(v!.title).toContain("Previous 7D");
    expect(v!.title).toContain("400");
  });

  it("negative delta: down arrow and negative tone; null pct (baseline zero) omitted", () => {
    const v = deltaChipView({ delta: -100_000, deltaPct: null, coverage: "full", baseline: 0 }, "number");
    expect(v!.tone).toBe("negative");
    expect(v!.text).not.toContain("%");
    expect(v!.text).not.toContain("NaN");
  });

  it("partial coverage is disclosed in the title", () => {
    const v = deltaChipView({ delta: 5, deltaPct: 10, coverage: "partial", baseline: 50 }, "number");
    expect(v!.title).toContain("Partial coverage");
  });
});

describe("compare wiring (source contracts)", () => {
  it("toggle mounts on Overview, Economy and Progression — not on Education", () => {
    const toggle = read("../src/lib/components/CompareToggle.svelte");
    expect(toggle).toContain('role="switch"');
    expect(read("../src/routes/overview/+page.svelte")).toContain("<CompareToggle />");
    expect(read("../src/routes/money/+page.svelte")).toContain("<CompareToggle />");
    expect(read("../src/routes/progression/+page.svelte")).toContain("<CompareToggle />");
    expect(read("../src/routes/education/+page.svelte")).not.toContain("<CompareToggle />");
  });

  it("compare state is session-only (never persisted to localStorage)", () => {
    const state = read("../src/lib/state.svelte.ts");
    expect(state).toContain("comparePrev");
    const block = state.slice(state.indexOf("comparePrev"), state.indexOf("comparePrev") + 600);
    expect(block).not.toContain("localStorage");
  });
});
