import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Economy Simple/Advanced presentation contracts (product simplification).
 *
 * Simple answers "did I get richer or poorer, and why?" first. Wallet
 * turnover is supporting detail (in Torn, money passing through the wallet
 * is normal — players store wealth elsewhere), never a headline. Advanced
 * keeps the full analytics surface: every lens, the wallet bridge and the
 * reconciliation detail.
 */
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const simple = read("../../web/src/lib/components/EconomySimple.svelte");
const money = read("../../web/src/routes/money/+page.svelte");
const overview = read("../../web/src/routes/overview/+page.svelte");

describe("economy simple view", () => {
  it("leads with the official net worth change", () => {
    expect(simple).toContain("Net worth change");
    expect(simple).toContain("exact · official Torn snapshots");
    expect(simple.indexOf("Net worth change")).toBeLessThan(simple.indexOf("Known income &amp; costs"));
  });

  it("names the main drivers — largest first, price moves included", () => {
    expect(simple).toContain("Main drivers");
    expect(simple).toContain("Official category movements, largest first");
    expect(simple).toContain("incl. price moves");
  });

  it("explains known income & costs — conversions excluded", () => {
    expect(simple).toContain("Known income &amp; costs");
    expect(simple).toContain("Known income minus true costs — moving money between assets does not count.");
  });

  it("keeps Simple curated: no duplicate lenses (asset shifts / notable movements / biggest costs)", () => {
    expect(simple).not.toContain("Asset shifts");
    expect(simple).not.toContain("What mattered most");
    expect(simple).not.toContain("Biggest costs");
    // The removed lenses remain in Advanced.
    expect(money).toContain("Asset conversions");
    expect(money).toContain("Major movements");
  });

  it("surfaces the residual neutrally when material — never as an error banner", () => {
    expect(simple).toContain("could not be attributed");
    expect(simple).toContain("Shown, not forced into a category");
    // No warning-styled residual tile in Simple.
    expect(simple).not.toContain("border-warning/30");
  });

  it("demotes wallet turnover to a cash-details disclosure with the Torn explanation", () => {
    // 2.12 P1: the disclosure is the shared Disclosure component; the
    // testid passes through its testId prop (rendered as data-testid).
    expect(simple).toContain('testId="cash-details"');
    expect(simple).toContain("Cash details — wallet turnover & reconciliation");
    // The Torn-specific wallet explanation must be present.
    expect(simple).toContain("players store money in banks, stocks and items");
  });

  it("offers the switch to Advanced from the disclosure", () => {
    expect(simple).toContain('setDashboardMode("advanced")');
  });
});

describe("economy advanced view", () => {
  it("keeps the full analytics surface behind the Advanced mode", () => {
    expect(money).toContain('prefs.mode === "advanced"');
    expect(money).toContain("Wallet reconciliation");
    expect(money).toContain("Conversion pairs");
    expect(money).toContain("How these lenses relate");
    expect(money).toContain("The cash ledger");
  });

  it("carries the Simple/Advanced toggle and renders the simple component in simple mode", () => {
    // 2.12 P1: the mode pill is the shared SegmentedControl (ariaLabel prop
    // renders aria-label="Presentation mode" on the group).
    expect(money).toContain('ariaLabel="Presentation mode"');
    expect(money).toContain("<SegmentedControl");
    expect(money).toContain("EconomySimple");
    expect(money).toContain('prefs.mode === "simple"');
  });
});

describe("overview hierarchy", () => {
  it("Simple strip is a dashboard: training outcome + liquidity, no accounting heroes", () => {
    // V1.0 hierarchy pass: accounting perspectives live in Economy; the
    // financial-semantics pass demoted cash-on-hand to liquidity context.
    // 2.13 editorial: the strip became the "in brief" typographic stat
    // blocks inside the article. Same hierarchy contract, new container.
    // Cash on hand lives in the byline (both modes), so its assertions
    // scope to the whole Overview + brief.
    const stripStart = overview.indexOf('aria-label="In brief"');
    const stripEnd = overview.indexOf("</section>", stripStart);
    const strip = overview.slice(overview.indexOf("Cash on hand"), stripEnd);
    const modeIdx = strip.indexOf('{#if prefs.mode === "simple"}');
    const simpleSlice = strip.slice(modeIdx, strip.indexOf('{:else}', modeIdx));
    expect(simpleSlice).toContain("Battlestats today");
    expect(simpleSlice).toContain("Training today");
    expect(overview).toContain("Cash on hand");
    expect(overview).toContain("liquidity"); // low cash framed as normal
    expect(simpleSlice).not.toContain("economic effect");
    expect(simpleSlice).not.toContain("True income");
    expect(simpleSlice).not.toContain("wallet inflow");
  });

  it("Advanced strip is wealth-first: economic result colored, conversion neutral, wallet demoted", () => {
    const stripStart = overview.indexOf('aria-label="In brief"');
    const stripEnd = overview.indexOf("</section>", stripStart);
    const strip = overview.slice(stripStart, stripEnd);
    const modeIdx = strip.indexOf('{#if prefs.mode === "simple"}');
    const advancedSlice = strip.slice(strip.indexOf("{:else}", modeIdx), stripEnd);
    // ECONOMIC: true income/costs keep red/green serif figures.
    expect(advancedSlice).toContain("True income");
    expect(advancedSlice).toContain("text-positive");
    expect(advancedSlice).toContain("True costs");
    expect(advancedSlice).toContain("text-negative");
    // CONVERSION: asset movement is one neutral typographic block.
    expect(advancedSlice).toContain("Asset movement");
    expect(advancedSlice).toContain("neutral, not P&L"); // kept in the block title
    // LIQUIDITY: cash on hand lives in the byline (framed as liquidity);
    // the old colored wallet trio is gone entirely.
    expect(advancedSlice).not.toContain("Cash on hand");
    expect(overview).toContain("Cash on hand");
    expect(advancedSlice).not.toContain("net wallet movement");
    expect(advancedSlice).not.toContain("{period} cash received");
    expect(advancedSlice).not.toContain("{period} cash spent");
    // No sign-derived sentiment on any liquidity/transport figure.
    expect(advancedSlice).not.toMatch(/walletInflow - walletOutflow >= 0 ? 'text-positive'/);
  });

  it("net cash movement survives only as a quiet neutral contextual line", () => {
    const idx = overview.indexOf("Net cash movement");
    expect(idx).toBeGreaterThan(-1);
    const context = overview.slice(idx, idx + 500);
    expect(context).toContain("transport, not profit/loss");
    expect(overview.slice(idx - 100, idx + 500)).toContain("text-fg-faint");
  });

  it("the wealth story headline renders under the hero when defensible", () => {
    expect(overview).toContain("explainWealthStory");
    expect(overview).toContain("wealthStory?.headline");
  });

  it("explains the Torn wallet context (framing kept, wording updated)", () => {
    expect(overview).toContain("wallet cash is exposed to mugging");
    // The known-income-vs-costs explanation lives in EconomySimple now.
    expect(simple).toContain("Known income minus true costs — moving money between assets does not count.");
  });

  it("focus ordering applies to every ANALYTICS section without hiding any (live is fixed in the cockpit)", () => {
    expect(overview).toContain("overviewSectionOrder(prefs.focus)");
    // 2.13: net worth is the fixed headline figure + Then & Now figure,
    // not a reorderable analytics section.
    // Fractional CSS order values are invalid (dropped to 0) — the editorial
    // Overview integerizes focus orders (×10); pins below match that form.
    expect(overview).toContain("ThenNowFigure");
    expect(overview).not.toContain('style="order: {order.networth};"');
    expect(overview).toContain("aria-label=\"Today's story\" style=\"order: {order.today * 10};\"");
    expect(overview).toContain('aria-label="Recent activity" style="order: {order.activity * 10};"');
    expect(overview).toContain('aria-label="Beyond money" style="order: {order.beyond * 10};"');
    // Live state is fixed in the layout strip (always first, every route).
    expect(overview).not.toContain('aria-label="Financial snapshot"');
    expect(overview).not.toContain('style="order: {order.live};"');
  });
});

describe("economy narrative order (V0.2 semantic pass)", () => {
  it("the advanced opener leads with the wealth result, never wallet turnover", () => {
    expect(money).toContain("your net worth");
    // The user-visible complaint: the editorial opened with "…entered your
    // wallet and … left it". That framing must not exist anywhere on the page.
    expect(money).not.toContain("entered your wallet");
    // Turnover is the CLOSING note of the editorial, framed as staging.
    const turnover = money.indexOf("Wallet turnover ran");
    const lead = money.indexOf("const editorial");
    expect(turnover).toBeGreaterThan(-1);
    expect(turnover).toBeGreaterThan(lead);
    expect(money.slice(turnover)).toContain("normal staging in Torn");
  });

  it("advanced lens order is net worth → economic effect → conversions → cash", () => {
    const nw = money.indexOf('id="lens-panel-networth"');
    const ef = money.indexOf('id="lens-panel-effect"');
    const cv = money.indexOf('id="lens-panel-conversions"');
    const ch = money.indexOf('id="lens-panel-cash"');
    expect(nw).toBeGreaterThan(-1);
    expect(nw).toBeLessThan(ef);
    expect(ef).toBeLessThan(cv);
    expect(cv).toBeLessThan(ch);
  });

  it("the lens switcher defaults to net worth", () => {
    expect(money).toContain('activeLens = $state("networth")');
  });

});

// 2.13 editorial (money page only — the overview hierarchy assertions
// above are unchanged): the summary card became an open-canvas headline
// block, charts became EditorialFigures, and the wallet reconciliation
// gained a proportional bridge above its exact list.
describe("economy editorial presentation (2.13)", () => {
  it("headline block leads with the closing net worth display figure", () => {
    const start = money.indexOf('id="economy-editorial"');
    const end = money.indexOf("{#if editorial.lead}", start);
    const headline = money.slice(start, end);
    // Kicker + jump chips stay; the closing net worth is now the serif
    // display figure, with opening→closing + signed change/pct below —
    // coverage "none" says "Insufficient history" instead of inventing a
    // change. The narrative sentences that follow are verbatim.
    expect(headline).toContain('class="kicker">{period} at a glance');
    expect(headline).toContain("display-figure");
    expect(headline).toContain("formatKpiValue(economy.networth.current)");
    expect(headline).toContain('economy.networth.coverage === "none"');
    expect(headline).toContain("Insufficient history");
  });

  it("charts are EditorialFigures at the editorial heights, wallet transport never P&L", () => {
    // Flow/cumulative replaced their Panels with figures; each donut got
    // its "mix" figure label. Sources keep the transport honesty, and
    // the heights are the 2.13 figure sizes (flow 290, donuts 190,
    // cumulative 300).
    expect(money).toContain('<EditorialFigure label="Wallet inflow vs outflow"');
    expect(money).toContain("Wallet transport · not P&L");
    expect(money).toContain("height={290}");
    expect(money).toContain('<EditorialFigure label="Wallet inflow mix"');
    expect(money).toContain('<EditorialFigure label="Wallet outflow mix"');
    expect(money).toContain("height={190}");
    expect(money).toContain('<EditorialFigure label="Cumulative net cash movement"');
    expect(money).toContain("height={300}");
  });

  it("wallet reconciliation carries a proportional bridge above the exact list", () => {
    const start = money.indexOf('title="Wallet reconciliation"');
    const bridge = money.indexOf("Wallet bridge:", start);
    const dl = money.indexOf("<dl", bridge);
    expect(bridge).toBeGreaterThan(start);
    // Presentation only: proportional segments on the shared scale, then
    // the exact <dl> below remains the authoritative figures.
    expect(dl).toBeGreaterThan(bridge);
    const bar = money.slice(bridge, dl);
    expect(bar).toContain("bridgeScale");
    expect(bar).toContain("bg-surface-3");
    expect(bar).toContain("bg-negative/70");
    expect(money.slice(start)).toContain("Opening wallet");
  });
});

describe('release-candidate QA regressions', () => {
  it('what-changed omits zero-change rows instead of printing $0 noise', () => {
    expect(simple).toContain('.filter((c) => c.change !== 0)');
    expect(simple).toContain('Nothing moved this period');
  });

  it('the Overview board carries a Happy bar — energy/nerve/happy at a glance (1.0.3 action-board rewrite)', () => {
    const liveNowLogic = read("../../web/src/lib/live-now.ts");
    expect(liveNowLogic).toContain('kind: "happy"');
    expect(liveNowLogic).toContain("today.bars[kind]"); // generalized lookup incl. life
  });

  it('the Today updated label is suppressed while the payload is stale (no contradictory "updated just now")', () => {
    expect(read('../../web/src/routes/today/+page.svelte')).toContain('{#if data && !data.stale}');
  });
});

describe("bank color semantics", () => {
  it("a healthy bank investment is neutral; only a matured investment warns", () => {
    // Real-user finding: "Bank" rendered warning-yellow for a normal active
    // investment. Warning is reserved for the collectable state. (1.0.3:
    // logic moved to the tested derivation module and renders for ANY
    // active investment — maturity distance no longer hides the card.)
    const liveNowLogic = read("../../web/src/lib/live-now.ts");
    expect(liveNowLogic).toMatch(/state: "Investment active",[\s\S]*?relative: formatCountdownCompact\(left\)/);
    expect(liveNowLogic).toContain('state: "Ready to collect"');
    expect(liveNowLogic).toMatch(/tone: "warning", ready: true/);
    expect(liveNowLogic).toMatch(/t\.bank\.state === "active" \|\| t\.bank\.state === "mature"/);
  });
});

describe("Received vs spent mix legend containment (1.0.1 regression)", () => {
  const start = money.indexOf('title="Received vs spent mix"');
  const end = money.indexOf("</Panel>", start);
  const mixPanel = money.slice(start, end);

  it("donut columns are container-driven, not viewport-driven", () => {
    // At ≥1500px this panel can be a narrow grid column while the viewport
    // is huge — a viewport breakpoint (sm:grid-cols-2) kept two donut
    // columns alive in a ~300px panel and the legends collided across the
    // column midpoint. Container queries stack them based on the space the
    // panel actually has.
    expect(mixPanel).toContain('<div class="@container">');
    expect(mixPanel).toContain("@min-[560px]:grid-cols-2");
    expect(mixPanel).not.toContain('class="grid grid-cols-1 gap-6 sm:grid-cols-2"');
  });

  it("legend rows are isolated per column — names truncate, values never shrink or wrap", () => {
    // Every row keeps min-w-0 so the truncating name absorbs pressure; the
    // amount and percentage are shrink-0 and never wrap, so they stay at the
    // row edge inside their own column.
    const rows = mixPanel.split("<li ").slice(1);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row).toContain("min-w-0");
      expect(row).toContain("truncate");
      expect(row).toMatch(/tnum shrink-0 whitespace-nowrap/);
      expect(row).toMatch(/w-9 shrink-0 text-right/);
    }
  });
});
