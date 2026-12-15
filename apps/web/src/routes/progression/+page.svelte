<script lang="ts">
  import { createLoadGuard } from "$lib/loadGuard";
  import { formatPercentFixed, formatPercentFixed2 } from "$lib/format-percent";
  import { goto } from "$app/navigation";
  import type { ProgressionResponse } from "@tornscope/shared";
  import {
    formatKpiValue,
    formatNumberCompact,
    formatSignedNumberCompact,
    periodLabel,
  } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { dateRange, comparePrev } from "$lib/state.svelte";
  import CompareToggle from "$lib/components/CompareToggle.svelte";
  import { deltaChipView } from "$lib/compare-view";
  import * as td from "$lib/time-display.svelte.js";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import Stat from "$lib/components/Stat.svelte";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import StatStrip from "$lib/components/StatStrip.svelte";
  import SectionHeader from "$lib/components/SectionHeader.svelte";
  import SegmentedControl from "$lib/components/SegmentedControl.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Chart from "$lib/components/Chart.svelte";
  import SegmentedDateRange from "$lib/components/SegmentedDateRange.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import ProvenanceBadge from "$lib/components/ProvenanceBadge.svelte";
  import EditorialSection from "$lib/components/editorial/EditorialSection.svelte";
  import EditorialFigure from "$lib/components/editorial/EditorialFigure.svelte";
  import ThenNowFigure from "$lib/components/editorial/ThenNowFigure.svelte";
  import { availabilityMessage, availabilityHasData } from "$lib/capabilities";
  import { confidenceTitle } from "$lib/confidence";
  import { C, ct, LEGEND, GRID, timeAxis, valueAxis, dayLabel, axisTimeTooltip, MOTION } from "$lib/charts";

  let progression = $state<ProgressionResponse | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let reloadToken = $state(0);
  // Section E events strip (D-01): failures degrade to an empty strip, never
  // to a page error — the progression payload remains authoritative.
  let timelineEvents = $state<Array<{ id: string; occurredAt: number; title: string; category: string | null }>>([]);
  // Then & Now wealth series (2.13 editorial): fetched additively alongside
  // progression so the signature figure can align wealth with battlestats on
  // one axis. Failure degrades to null — the figure's own caption states the
  // gap honestly rather than estimating a line that was never observed.
  let wealthSeries = $state<Array<{ t: number; total: number }> | null>(null);
  let wealthSettled = $state(false);

  const guard = createLoadGuard();
  async function load() {
    const seq = guard.begin();
    const signal = guard.signal(seq);
    error = null;
    wealthSettled = false;
    try {
      const range = {
        preset: dateRange.preset,
        from: dateRange.from,
        to: dateRange.to,
        compare: comparePrev.enabled ? ("prev" as const) : undefined,
      };
      const res = await endpoints.progression(range, { signal });
      if (!guard.isCurrent(seq)) return; // a newer range superseded this response
      progression = res;
      // Additive wealth fetch for Then & Now — fired in parallel with the
      // timeline strip; any failure settles to null (caption carries the gap).
      const dashP = endpoints
        .dashboard({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal })
        .catch(() => null);
      try {
        const tl = await endpoints.timeline(range, { limit: 12 }, { signal });
        if (guard.isCurrent(seq)) timelineEvents = tl.items;
      } catch {
        if (guard.isCurrent(seq)) timelineEvents = [];
      }
      const dash = await dashP;
      if (guard.isCurrent(seq)) {
        wealthSeries = dash?.networthSeries ?? null;
        wealthSettled = true;
      }
    } catch (err) {
      if (!guard.isCurrent(seq)) return;
      error = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (guard.isCurrent(seq)) loading = false;
    }
  }

  $effect(() => {
    void dateRange.preset;
    void dateRange.from;
    void comparePrev.enabled;
    void reloadToken;
    void load();
  });

  const period = $derived(periodLabel(dateRange.preset));

  // Human range headline (Phase: period-copy cleanup) — the period is named
  // once here instead of repeating in the masthead sentence and grid labels.
  // Ranges are TORN calendar days (UTC); "today" is reserved for the
  // profile-timezone day on the Today page, so 1d never says "today" here.
  const rangeHeadline = $derived.by(() => {
    switch (dateRange.preset) {
      case "today":
      case "1d":
        return "Training — current Torn day";
      case "7d":
        return "Training — last 7 Torn days";
      case "14d":
        return "Training — last 14 Torn days";
      case "30d":
        return "Training — last 30 Torn days";
      case "90d":
        return "Training — last 90 Torn days";
      case "this_month":
        return "Training — this month";
      case "prev_month":
        return "Training — last month";
      case "this_year":
        return "Training — this year";
      case "all":
        return "Training — all time";
      default:
        return "Training — selected range";
    }
  });

  // Conditional summary composition (Summary admission rule): a card must
  // answer "where am I / am I improving / what did it take" for the
  // SELECTED range. Gain/day appears only when a full day of history makes
  // it meaningful; gym-attributed appears only when the split is
  // informative (not when every gained stat is gym); awards live in
  // Milestones — a zero there never occupies a hero slot.
  const summaryCards = $derived.by(() => {
    const p = progression;
    if (!p) return [] as Array<{ label: string; value: string; provenance: "exact" | "derived" | "estimated"; tone?: "neutral" | "positive" | "negative" | "accent"; sub?: string | null }>;
    const cards: Array<{ label: string; value: string; provenance: "exact" | "derived" | "estimated"; tone?: "neutral" | "positive" | "negative" | "accent"; sub?: string | null }> = [];
    cards.push({ label: "Total battlestats", value: formatKpiValue(p.summary.totalBattlestats, formatNumberCompact), provenance: "exact", tone: "accent" });
    if (p.summary.totalDelta.value !== null) {
      const allGym =
        p.battlestats.attribution?.gym !== null &&
        p.battlestats.attribution?.gym === p.summary.totalDelta.value;
      cards.push({
        label: "Battlestat gain",
        value: formatSignedNumberCompact(p.summary.totalDelta.value),
        provenance: "derived",
        tone: p.summary.totalDelta.value >= 0 ? "positive" : "negative",
        sub:
          p.battlestats.changePct !== null
            ? `${p.battlestats.changePct >= 0 ? "+" : ""}${formatPercentFixed2(p.battlestats.changePct)}%${allGym ? " · all gym-attributed" : ""}`
            : p.battlestats.baselineKind === "tracked_since"
              ? "since tracking began"
              : allGym
                ? "all gym-attributed"
                : null,
      });
    }
    // B-03: period-over-period gain delta rides the gain card's sub-line
    // (only when the backend proved the comparison — never a bare dash).
    const gainCmp = deltaChipView(p.compare?.battlestats.gain, "number", p.compare?.baselineWindow?.label ?? undefined);
    if (gainCmp && gainCmp.text !== "—" && cards.length > 1) {
      const gainCard = cards[cards.length - 1]!;
      gainCard.sub = gainCard.sub ? `${gainCard.sub} · ${gainCmp.text}` : gainCmp.text;
    }
    if (p.summary.gainPerDay.value !== null) {
      cards.push({ label: "Gain per day", value: formatNumberCompact(p.summary.gainPerDay.value), provenance: "derived" });
    }
    const gym = p.battlestats.attribution?.gym ?? null;
    if (gym !== null && p.summary.totalDelta.value !== null && gym !== p.summary.totalDelta.value) {
      cards.push({ label: "Gym-attributed", value: "+" + formatNumberCompact(gym), provenance: "derived", sub: "of the battlestat gain" });
    }
    if (p.summary.sessions > 0) {
      cards.push({
        label: "Training",
        value: `${p.summary.sessions} session${p.summary.sessions === 1 ? "" : "s"}`,
        provenance: "estimated",
        sub: p.summary.energyTrained.value !== null ? `~${formatNumberCompact(p.summary.energyTrained.value)} E inferred` : null,
      });
    }
    return cards;
  });
  const summaryGridClass = $derived.by(() => {
    const n = summaryCards.length;
    if (n <= 2) return "md:grid-cols-2";
    if (n === 3) return "md:grid-cols-3";
    if (n === 4) return "md:grid-cols-4";
    return "md:grid-cols-5";
  });

  // Permission-aware sections: unavailable data must never render as zeros.
  const statAv = $derived(progression?.availability?.battlestats);
  const statBlocked = $derived(statAv !== undefined && !availabilityHasData(statAv));
  const energyAv = $derived(progression?.availability?.energy);
  const energyBlocked = $derived(energyAv !== undefined && !availabilityHasData(energyAv));

  /* --------------------------- battlestat chart --------------------------- */
  type StatKey = "strength" | "defense" | "speed" | "dexterity";
  // Identity colors are theme-tuned but stable across chart palettes —
  // series identity must survive palette switching.
  const STAT_META: Array<{ key: StatKey; label: string; color: string }> = $derived([
    { key: "strength", label: "Strength", color: ct().battlestats.strength },
    { key: "defense", label: "Defense", color: ct().battlestats.defense },
    { key: "speed", label: "Speed", color: ct().battlestats.speed },
    { key: "dexterity", label: "Dexterity", color: ct().battlestats.dexterity },
  ]);
  // Keys are static (only colors are theme-derived); capture once, no warning.
  const STAT_KEYS: StatKey[] = ["strength", "defense", "speed", "dexterity"];
  let visibleStats = $state<Set<StatKey>>(new Set(STAT_KEYS));
  let chartMode = $state<"absolute" | "growth">("absolute");

  function toggleStat(key: StatKey) {
    const next = new Set(visibleStats);
    if (next.has(key)) {
      if (next.size > 1) next.delete(key); // keep at least one line visible
    } else next.add(key);
    visibleStats = next;
  }

  const MAX_POINTS = 500;
  function downsample<T>(rows: T[]): T[] {
    if (rows.length <= MAX_POINTS) return rows;
    const step = Math.ceil(rows.length / MAX_POINTS);
    return rows.filter((_, i) => i % step === 0 || i === rows.length - 1);
  }

  const chartData = $derived.by(() => {
    const series = progression?.battlestats.series ?? [];
    if (series.length < 2) return null;
    const shown = downsample(series);
    const open = shown[0]!;
    const growth = chartMode === "growth";
    return {
      labels: shown.map((p) => dayLabel(p.t)),
      times: shown.map((p) => p.t),
      series: STAT_META.filter((s) => visibleStats.has(s.key)).map((s) => ({
        name: s.label,
        type: "line" as const,
        data: shown.map((p) => {
          const raw = p[s.key];
          if (raw === null) return null;
          const base = growth ? (open[s.key] ?? raw) : 0;
          return growth ? raw - base : raw;
        }),
        showSymbol: false,
        lineStyle: { color: s.color, width: 2 },
        itemStyle: { color: s.color },
      })),
      growth,
    };
  });

  const statChartOption = $derived.by(() => {
    if (!chartData) return null;
    return {
      ...MOTION,
      tooltip: axisTimeTooltip(chartData.times),
      legend: { ...LEGEND, data: chartData.series.map((s) => s.name), top: 0, right: 0 },
      grid: GRID,
      xAxis: timeAxis(chartData.labels),
      yAxis: valueAxis(),
      series: chartData.series,
    };
  });

  /* ------------------------------ formatting ------------------------------ */
  const ratioSentence = $derived.by(() => {
    const t = progression?.training;
    if (!t || t.efficiencyVsBaseline === null || t.baselineMedianGainPerEnergy === null) return null;
    const pct = Math.round((t.efficiencyVsBaseline - 1) * 100);
    const dir = pct >= 0 ? "above" : "below";
    return `${Math.abs(pct)}% ${dir} your tracked baseline (${t.baselineSamples} earlier session${t.baselineSamples === 1 ? "" : "s"})`;
  });

  const energyQualityChip = $derived.by(() => {
    const q = progression?.energy.reconciliation.quality ?? "unavailable";
    if (q === "full") return { label: "Reconciled from bar history", cls: "chip-positive" };
    if (q === "partial") return { label: "Partial bar history", cls: "chip-warning" };
    return { label: "No bar history", cls: "chip-quiet" };
  });

  const milestones = $derived(progression?.battlestats.milestones ?? []);
  const levelChanges = $derived((progression?.profile.levelHistory ?? []).filter((row, i, all) => i === 0 || all[i - 1]!.level !== row.level));

  /* ------------------- Section E: account timeline (D-01) ------------------- */
  // Total-battlestat line over the same REAL hourly observations as section A
  // (nothing interpolated; nulls break the line), with total-milestone pins at
  // the first post-crossing observation. Pin labels name the threshold; the
  // honest crossing window is listed under the chart.
  const timelineChart = $derived.by(() => {
    const series = progression?.battlestats.series ?? [];
    if (series.length < 2) return null;
    const shown = downsample(series);
    const labels = shown.map((p) => dayLabel(p.t));
    const data = shown.map((p) => p.total);
    const marks = milestones
      .filter((m) => m.kind === "total")
      .flatMap((m) => {
        const idx = shown.findIndex((p) => p.t >= m.crossedBetween[1]);
        if (idx < 0 || data[idx] === null || data[idx] === undefined) return [];
        return [{ name: `Crossed ${formatNumberCompact(m.threshold)}`, coord: [labels[idx]!, data[idx]!] as [string, number] }];
      });
    return { labels, times: shown.map((p) => p.t), data, marks };
  });

  const timelineChartOption = $derived.by(() => {
    if (!timelineChart) return null;
    return {
      ...MOTION,
      tooltip: axisTimeTooltip(timelineChart.times),
      grid: GRID,
      xAxis: timeAxis(timelineChart.labels),
      yAxis: valueAxis(),
      series: [
        {
          name: "Total battlestats",
          type: "line" as const,
          data: timelineChart.data,
          showSymbol: false,
          lineStyle: { color: C.accent, width: 2 },
          itemStyle: { color: C.accent },
          ...(timelineChart.marks.length > 0
            ? {
                markPoint: {
                  symbol: "pin",
                  symbolSize: 34,
                  itemStyle: { color: C.accent },
                  label: { formatter: "{b}", fontSize: 10, color: C.accent },
                  data: timelineChart.marks,
                },
              }
            : {}),
        },
      ],
    };
  });

  const totalMilestones = $derived(milestones.filter((m) => m.kind === "total"));


  const capTimeSentence = $derived.by(() => {
    const e = progression?.energy;
    if (!e || e.cappedSeconds === null || e.cappedSeconds < 300) return null;
    const hours = Math.floor(e.cappedSeconds / 3600);
    const minutes = Math.round((e.cappedSeconds % 3600) / 60);
    return `Observed at the energy cap for at least ${hours > 0 ? `${hours}h ` : ""}${minutes}m — regeneration while full is potential, not banked`;
  });

  /** Xanax accounting: uses are exact from the drug log; the per-use amount
   *  is the documented +250 (estimated). Torn's energy bar can hold up to
   *  1,000, so a Xanax delivers even at a "full" natural bar — energy that
   *  cannot be placed between two snapshots is UNRESOLVED (still in the
   *  bar, consumed between polls, or taken before bar history began),
   *  never claimed as lost. */
  const xanaxLine = $derived.by(() => {
    const e = progression?.energy;
    if (!e?.xanax) return null;
    const { uses, estimatedDelivered: delivered, attributedToTraining } = e.xanax;
    const walkUnresolved = e.unresolvedGainsByCategory.find((c) => c.category === "Xanax (est.)")?.amount ?? 0;
    // Everything neither attributed to a session, nor walk-unresolved, nor
    // inside bar coverage predates bar history — delivered, but unplaceable.
    const beforeBars = Math.max(0, delivered - attributedToTraining - walkUnresolved);
    const parts: string[] = [];
    if (attributedToTraining > 0) parts.push(`~${formatNumberCompact(attributedToTraining)} E attributed to training`);
    if (walkUnresolved > 0) parts.push(`~${formatNumberCompact(walkUnresolved)} E unresolved between snapshots`);
    if (beforeBars > 0) parts.push(`~${formatNumberCompact(beforeBars)} E outside bar history (unresolved)`);
    return { uses, delivered, parts };
  });
</script>

<svelte:head><title>Progression · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Training"
    title="Progression"
    description="Battlestat growth from hourly stat snapshots, energy flow from five-minute bar history, and training sessions inferred from both — every figure labeled exact, derived, estimated or inferred."
  >
    {#snippet actions()}
      <SegmentedDateRange />
      <CompareToggle />
    {/snippet}
  </PageHeader>

  {#if loading && !progression}
    <StateMessage state="loading" />
  {:else if error && !progression}
    <StateMessage state="error" title="Could not load progression analytics" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else if progression}
    <!-- ═══ Editorial headline: range kicker, display figure, gain lede ═══ -->
    <section aria-labelledby="prog-masthead">
      <div class="rule-double pt-4">
        <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <h2 id="prog-masthead" class="kicker">{rangeHeadline}</h2>
          <div class="flex flex-wrap items-center gap-2">
            <span class="chip chip-xs" title="Battlestat values recorded by Torn, hourly">exact</span>
            <span class="chip chip-xs" title="Computed directly from exact observations">derived</span>
            <span class="chip chip-xs" title="Pattern-based conclusion — evidence always shown">inferred</span>
          </div>
        </div>
        <p class="display-figure mt-4 text-fg">{formatKpiValue(progression.summary.totalBattlestats, formatNumberCompact)}</p>
        <p class="mt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Total battlestats</p>
        <p class="font-display mt-3 max-w-3xl text-[19px] italic leading-snug text-fg-muted sm:text-[20px]">
          {#if progression.summary.totalDelta.value !== null && progression.battlestats.baselineKind === 'tracked_since'}
            Battlestat tracking began {td.displayDate(progression.battlestats.trackedSince)} — inside this range — so the
            <span class="tnum font-semibold {progression.summary.totalDelta.value >= 0 ? 'text-positive' : 'text-negative'}">{formatSignedNumberCompact(progression.summary.totalDelta.value)}</span>
            change covers only the tracked portion.
          {:else if progression.summary.totalDelta.value !== null}
            <span class="tnum font-semibold {progression.summary.totalDelta.value >= 0 ? 'text-positive' : 'text-negative'}">{formatSignedNumberCompact(progression.summary.totalDelta.value)}</span>
            battlestats{#if progression.summary.gainPerDay.value !== null} — about {formatNumberCompact(progression.summary.gainPerDay.value)} per day{/if}.
          {:else if progression.battlestats.trackedSince !== null}
            Battlestat history is still accumulating — nothing in this range yet.
          {:else}
            Battlestat history starts with your first personal-stats sync.
          {/if}
        </p>
        <p class="mt-2 max-w-3xl text-sm leading-relaxed text-fg-muted">
          {#if progression.energy.covered}
            {#if progression.summary.energyTrained.value !== null}~{formatNumberCompact(progression.summary.energyTrained.value)} E trained across {progression.summary.sessions} session{progression.summary.sessions === 1 ? "" : "s"}{#if progression.summary.likelyJumps > 0}, including {progression.summary.likelyJumps} likely happy jump{progression.summary.likelyJumps === 1 ? "" : "s"}{/if}.{:else}{progression.summary.sessions} session{progression.summary.sessions === 1 ? "" : "s"} in this range.{/if}
          {:else}
            Energy analytics begin with the first bar snapshot — Torn only exposes bars live, so TornScope records them from now on.
          {/if}
        </p>
      </div>
    </section>

    {#if wealthSettled}
      <ThenNowFigure wealth={wealthSeries} battle={progression.battlestats.series} figureLabel="Then & Now — wealth and character" height={420} />
    {/if}

    <!-- ═══ A · Battlestat progression ═══ -->
    <EditorialSection kicker="Section A" title="Battlestat progression" lede="Hourly observations from Torn personal stats.">
      {#snippet actions()}
        {@const trackedSince = progression?.battlestats.trackedSince ?? null}
        {#if trackedSince !== null}
          <span class="text-[11px] text-fg-faint">Tracked since {td.displayDate(trackedSince)}</span>
        {/if}
      {/snippet}
      <div class="space-y-5">
      {#if statBlocked && statAv}
        <StateMessage
          state={availabilityMessage(statAv).state}
          title={availabilityMessage(statAv).title}
          hint={availabilityMessage(statAv).hint}
          action={{ label: "Review API access in Settings", run: () => void goto("/settings?tab=api") }}
        />
      {:else}
        <!-- Conditional summary composition (UI-DESIGN §Summary admission):
             only meaningful, range-appropriate metrics occupy the grid —
             gain/day appears only when a full day of history exists, awards
             live in Milestones, and the grid renders however many cards
             earn a slot. -->
        <div class="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border shadow-panel {summaryGridClass}">
          {#each summaryCards as card, i (card.label)}
            <div class={summaryCards.length % 2 === 1 && i === summaryCards.length - 1 ? "max-md:col-span-2 [&>div]:h-full bg-surface" : "bg-surface"}>
              <Stat label={card.label} value={card.value} provenance={card.provenance} confidence={progression.battlestats.confidence} confidenceTooltip={confidenceTitle(progression.battlestats.confidence)} tone={card.tone} sub={card.sub} />
            </div>
          {/each}
        </div>

        <!-- Attribution: total change split into gym / job / other. Non-gym
             sources must never be labeled gym gains (real-user finding #13). -->
        {#if progression.battlestats.attribution && progression.summary.totalDelta.value !== null && progression.summary.totalDelta.value !== 0}
          <div class="rounded-tile border border-border bg-surface px-5 py-3">
            <p class="text-[11px] font-medium uppercase tracking-[0.14em] text-fg-faint">Attribution of the {period} change</p>
            <p class="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]">
              <span class="text-fg-muted">Gym-attributed <span class="tnum font-medium text-fg">{progression.battlestats.attribution.gym !== null ? `+${formatNumberCompact(progression.battlestats.attribution.gym)}` : "—"}</span></span>
              <span class="text-fg-muted">Job/company <span class="tnum font-medium text-fg" title="Exact cumulative job stat counter delta — battlestats that grew outside the gym">{progression.battlestats.attribution.job !== null ? `+${formatNumberCompact(progression.battlestats.attribution.job)}` : "—"}</span></span>
              <span class="text-fg-muted">Other/unattributed <span class="tnum font-medium text-fg" title="Friend-train stat amounts and movements no bracket can attribute">{progression.battlestats.attribution.other !== null ? `+${formatNumberCompact(progression.battlestats.attribution.other)}` : "—"}</span>{#if (progression.battlestats.attribution.friendTrains ?? 0) > 0}<span class="text-[10px] text-fg-faint"> · {progression.battlestats.attribution.friendTrains} stat trains received</span>{/if}</span>
            </p>
            <p class="mt-1 text-[11px] text-fg-faint">Total battlestat change is exact from snapshots; only the split is inferred. Job gains come from an exact Torn counter and are never counted as gym gains.</p>
          </div>
        {/if}

        <EditorialFigure label="Fig. — Stat history" caption="Every point is a real Torn observation — nothing is interpolated">
          <div class="flex flex-wrap items-center justify-end gap-2 pt-3">
            <SegmentedControl
              options={[
                { value: "absolute", label: "Absolute" },
                { value: "growth", label: "Growth" },
              ]}
              value={chartMode}
              onchange={(v) => (chartMode = v as typeof chartMode)}
              ariaLabel="Chart mode"
            />
          </div>
          {#if !statChartOption}
            <div class="pt-3">
              <StateMessage state="empty" compact title="Not enough observations in this range" hint="Stat snapshots collect hourly — widen the range or wait for the next syncs." />
            </div>
          {:else}
            <div class="mb-3 mt-3 flex flex-wrap gap-1.5">
              {#each STAT_META as stat (stat.key)}
                <button
                  class="chip cursor-pointer transition-opacity {!visibleStats.has(stat.key) ? 'opacity-40' : ''}"
                  style="border-color: {stat.color}55"
                  onclick={() => toggleStat(stat.key)}
                  aria-pressed={visibleStats.has(stat.key)}
                  title="Toggle {stat.label} line"
                >
                  <span class="inline-block h-2 w-2 rounded-full align-middle" style="background: {stat.color}"></span>
                  {stat.label}
                </button>
              {/each}
            </div>
            <Chart option={statChartOption} height={320} />
            {#if chartData?.growth}
              <p class="mt-2 text-[11px] text-fg-faint">Growth mode: each stat starts at 0 at the start of the selected period — fair visual comparison of observed gains.</p>
            {/if}
          {/if}
        </EditorialFigure>

        <div class="grid gap-5 lg:grid-cols-2">
          <Panel title="Stat distribution & change" caption="Share of total battlestats — builds differ; there is no ideal balance">
            <div class="overflow-x-auto">
              <table class="tsv-table">
                <thead>
                  <tr>
                    <th>Stat</th>
                    <th class="text-right">Current</th>
                    <th class="text-right">Share</th>
                    <th class="text-right">{period} change</th>
                  </tr>
                </thead>
                <tbody>
                  {#each progression.battlestats.perStat as stat (stat.key)}
                    {@const share = progression.battlestats.distribution.find((d) => d.key === stat.key)?.share ?? null}
                    <tr>
                      <td class="text-fg">{stat.label}</td>
                      <td class="tnum text-right text-fg-muted">{stat.closing !== null ? formatNumberCompact(stat.closing) : "—"}</td>
                      <td class="tnum text-right text-fg-faint">{share !== null ? `${Math.round(share * 100)}%` : "—"}</td>
                      <td class="tnum text-right font-medium {stat.delta === null ? 'text-fg-faint' : stat.delta >= 0 ? 'text-positive' : 'text-negative'}">{stat.delta !== null ? formatSignedNumberCompact(stat.delta) : "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Milestones" caption="Threshold crossings from exact observations — the window is shown when the exact moment is not known">
            {#if progression.profile.awardsDelta !== null && progression.profile.awardsDelta !== 0}
              <p class="mb-2.5 flex items-baseline justify-between gap-3 border-b border-border/60 pb-2.5 text-[13px]" title="Award and honor grants from Torn — each grants a merit point">
                <span class="text-fg">Awards earned</span>
                <span class="tnum font-medium text-positive">+{progression.profile.awardsDelta}{#if progression.profile.awards !== null}<span class="ml-1.5 text-[11px] text-fg-faint">{progression.profile.awards} total</span>{/if}</span>
              </p>
            {/if}
            {#if milestones.length === 0 && levelChanges.length === 0 && !(progression.profile.awardsDelta !== null && progression.profile.awardsDelta !== 0)}
              <StateMessage state="empty" compact title="No milestone crossings in this range" />
            {:else}
              <ul class="relative ml-1 space-y-2.5 border-l border-border pl-4 text-[13px]">
                {#each milestones.slice(0, 8) as m (m.kind + m.threshold + m.crossedBetween[0])}
                  <li class="relative flex items-baseline justify-between gap-3">
                    <span class="absolute -left-4 top-[5px] h-2 w-2 -translate-x-1/2 rounded-full border border-rule/40 bg-surface" aria-hidden="true"></span>
                    <span class="text-fg">{m.label} crossed {formatNumberCompact(m.threshold)}</span>
                    <span class="tnum text-[11px] text-fg-faint" title="Crossed between these two observations">{td.displayDate(m.crossedBetween[0])} → {td.displayDate(m.crossedBetween[1])}</span>
                  </li>
                {/each}
                {#each levelChanges as lv (lv.t)}
                  <li class="relative flex items-baseline justify-between gap-3">
                    <span class="absolute -left-4 top-[5px] h-2 w-2 -translate-x-1/2 rounded-full border border-rule/40 bg-surface" aria-hidden="true"></span>
                    <span class="text-fg">Level {lv.level}</span>
                    <span class="tnum text-[11px] text-fg-faint">{td.displayDate(lv.t)}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </Panel>
        </div>
      {/if}
      </div>
    </EditorialSection>

          <Panel title="Account progression" caption="Long-term counters from your stored personalstats history — exact snapshot deltas over the selected range">
            {#if !progression.accountCounters}
              <StateMessage state="empty" compact title="No personalstats history yet" hint="Hourly stat snapshots accumulate automatically while the sync runs." />
            {:else}
              {#if progression.accountCounters.primary.length === 0}
                <StateMessage state="empty" compact title="No known counters observed yet" />
              {:else}
                <ul class="space-y-2.5 text-[13px]">
                  {#each progression.accountCounters.primary as c (c.key)}
                    <li class="flex items-baseline justify-between gap-3">
                      <span class="text-fg">{c.label}</span>
                      <span class="flex items-baseline gap-2">
                        <span class="tnum text-[11px] text-fg-faint" title="Current total (Torn cumulative counter)">{c.current !== null ? formatNumberCompact(c.current) : "—"}</span>
                        {#if c.delta !== null && c.delta !== 0}
                          <span class="tnum font-medium {c.delta > 0 ? 'text-positive' : c.resetDetected ? 'text-warning' : 'text-negative'}"
                            title={c.resetDetected
                              ? "Torn's counter was observed resetting — the delta covers the period after the reset"
                              : c.delta > 0
                                ? "Exact snapshot delta over the selected range"
                                : "Counter decreased — shown as-is, never hidden"}>
                            {c.delta > 0 ? "+" : ""}{formatNumberCompact(c.delta)}{c.ratePerDay !== null ? ' · ' + formatNumberCompact(c.ratePerDay) + '/day' : ''}
                          </span>
                        {/if}
                      </span>
                    </li>
                  {/each}
                </ul>
                {#if progression.accountCounters.secondary.length > 0}
                  <details class="group mt-3">
                    <summary class="flex cursor-pointer select-none items-center justify-between gap-3 text-[12px] font-medium text-fg-muted transition-colors hover:text-fg [&::-webkit-details-marker]:hidden">
                      <span>More progression stats ({progression.accountCounters.secondary.length})</span>
                      <Icon name="chevron-down" size={13} class="shrink-0 transition-transform group-open:rotate-180" />
                    </summary>
                    <ul class="mt-2.5 space-y-2.5 text-[13px]">
                      {#each progression.accountCounters.secondary as c (c.key)}
                        <li class="flex items-baseline justify-between gap-3">
                          <span class="text-fg-muted">{c.label}</span>
                          <span class="flex items-baseline gap-2">
                            <span class="tnum text-[11px] text-fg-faint">{c.current !== null ? formatNumberCompact(c.current) : "—"}</span>
                            {#if c.delta !== null && c.delta !== 0}
                              <span class="tnum font-medium {c.delta > 0 ? 'text-positive' : 'text-negative'}"
                                title={c.resetDetected ? 'Counter reset observed — delta covers the post-reset period' : 'Exact snapshot delta'}>
                                {c.delta > 0 ? '+' : ''}{formatNumberCompact(c.delta)}
                              </span>
                            {/if}
                          </span>
                        </li>
                      {/each}
                    </ul>
                  </details>
                {/if}
                <p class="mt-3 text-[11px] leading-relaxed text-fg-faint">
                  Counters are Torn's own cumulative personalstats values, snapshot-sampled hourly — provenance exact, deltas cover the tracked span.
                </p>
              {/if}
            {/if}
          </Panel>

    <!-- ═══ B · Training ═══ -->
    <section class="space-y-5">
      <SectionHeader index="B" title="Training — sessions inferred from energy declines and stat gains" />
      {#if progression.training.sessions.length === 0}
        <StateMessage state="empty" title="No training sessions inferred in this range" hint="Sessions need bar history (energy declines) and hourly stat snapshots. Both accumulate automatically." />
      {:else}
        <StatStrip>
          <KpiCard label="Gain per energy (median)" value={progression.training.medianGainPerEnergy !== null ? progression.training.medianGainPerEnergy.toFixed(1) : "—"} provenance="estimated" confidence={progression.training.confidence} title="Observed battlestat gain divided by attributed training energy — an estimate, not an exact gym figure" />
          <KpiCard label="Training days" value={String(progression.training.daysTrained)} provenance="estimated" confidence={progression.training.confidence} sub={`${progression.summary.sessions} session${progression.summary.sessions === 1 ? "" : "s"}`} />
          <KpiCard label="Energy trained" value={progression.summary.energyTrained.value !== null ? `~${formatNumberCompact(progression.summary.energyTrained.value)}` : formatKpiValue(progression.summary.energyTrained, formatNumberCompact)} provenance="estimated" confidence={progression.training.confidence} sub={progression.training.avgEnergyPerTrainingDay !== null ? `~${formatNumberCompact(progression.training.avgEnergyPerTrainingDay)} per training day` : null} />
          <KpiCard label="Happy jumps" value={String(progression.happyJumps.jumps.length)} provenance="estimated" confidence={progression.happyJumps.confidence} sub={`${progression.summary.likelyJumps} likely`} />
        </StatStrip>

        {#if ratioSentence}
          <p class="rounded-tile border border-border bg-surface px-5 py-3 text-xs leading-relaxed text-fg-muted">
            Current gain per energy is <span class="font-medium text-fg">{ratioSentence}</span> — a personal comparison, never a universal judgment.
          </p>
        {/if}

        {#if progression.trainingIntelligence}
          {@const ti = progression.trainingIntelligence}
          <Panel
            title="Training intelligence"
            caption="Trailing windows anchored at the end of the selected range — same inferred sessions, compared side by side"
          >
            <div class="overflow-x-auto">
              <table class="tsv-table">
                <thead>
                  <tr>
                    <th>Window</th>
                    <th class="text-right">Sessions</th>
                    <th class="text-right">Energy (inferred)</th>
                    <th class="text-right">Stat gain</th>
                    <th class="text-right">Gain / E (median)</th>
                    <th class="text-right">Hours at cap</th>
                  </tr>
                </thead>
                <tbody>
                  {#each [ti.current, ti.previous, ti.baseline30d] as period (period.label)}
                    <tr>
                      <td>{period.label}</td>
                      <td class="text-right tnum">{period.sessions}</td>
                      <td class="text-right tnum">{period.energyTrained !== null ? `~${formatNumberCompact(period.energyTrained)}` : "—"}</td>
                      <td class="text-right tnum">{period.statGain !== null ? formatNumberCompact(period.statGain) : "—"}</td>
                      <td class="text-right tnum">{period.gainPerEnergyMedian !== null ? period.gainPerEnergyMedian.toFixed(1) : "—"}</td>
                      <td class="text-right tnum">{period.cappedHours > 0 ? `${Math.round(period.cappedHours)}h` : "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <div class="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs text-fg-muted">
              {#if ti.records.bestGainPerEnergyDay}
                <span>Best gain/E day: <span class="tnum font-medium text-fg">{ti.records.bestGainPerEnergyDay.value.toFixed(1)}</span></span>
              {/if}
              {#if ti.records.bestStatGainDay}
                <span>Best gain day: <span class="tnum font-medium text-fg">{formatNumberCompact(ti.records.bestStatGainDay.value)}</span></span>
              {/if}
              {#if ti.records.bestWeek}
                <span>Best week: <span class="tnum font-medium text-fg">{formatNumberCompact(ti.records.bestWeek.value)}</span></span>
              {/if}
            </div>
            {#if ti.timeOfDay?.best}
              <p class="mt-3 rounded-tile border border-border bg-surface-2 px-4 py-2.5 text-xs leading-relaxed text-fg-muted">
                Sessions between <span class="font-medium text-fg">{ti.timeOfDay.best.label}</span> showed
                <span class="tnum font-medium text-fg">+{formatPercentFixed(ti.timeOfDay.best.upliftPct, 0)}%</span> observed gain/E versus your 30-day median
                (over {ti.timeOfDay.best.sessions} sessions). Observational only — it does not imply the time of day caused the difference.
              </p>
            {/if}
          </Panel>
        {/if}

        {#if progression.training.normalVsJump.normalSamples >= 2 || progression.training.normalVsJump.jumpSamples >= 2}
          <Panel title="Normal training vs happy jumps" caption="Personal medians only — compared when there are enough reliable sessions">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <KpiCard
                flat
                label={`Normal sessions (${progression.training.normalVsJump.normalSamples} with gain/E)`}
                valueSize="md"
                value={progression.training.normalVsJump.normalMedianGainPerEnergy !== null ? `${progression.training.normalVsJump.normalMedianGainPerEnergy.toFixed(1)} / E` : "—"}
              />
              <KpiCard
                flat
                label={`Happy-jump sessions (${progression.training.normalVsJump.jumpSamples} with gain/E)`}
                valueSize="md"
                tone="accent"
                value={progression.training.normalVsJump.jumpMedianGainPerEnergy !== null ? `${progression.training.normalVsJump.jumpMedianGainPerEnergy.toFixed(1)} / E` : "—"}
              />
            </div>
          </Panel>
        {/if}

        <Panel title="Recent training sessions" caption="Inferred bursts — energy observed from bar deltas, gains observed across the hourly stat bracket">
          <div class="overflow-x-auto">
            <table class="tsv-table">
              <thead>
                <tr>
                  <th>Window</th>
                  <th class="text-right">Energy (inferred)</th>
                  <th class="text-right">Gym gain</th>
                  <th class="text-right">Gain / E</th>
                  <th>Stat</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {#each progression.training.sessions.slice().reverse().slice(0, 12) as session (session.startedAt)}
                  <tr>
                    <td class="tnum whitespace-nowrap text-xs text-fg-faint"><span title={td.alternateTimeTooltip(session.startedAt)}>{td.displayDateTime(session.startedAt)}</span> → {td.displayTime(session.endedAt)}</td>
                    <td class="tnum text-right {session.energySpent !== null ? 'text-negative' : 'text-fg-faint'}" title={session.energySpent !== null ? "Bounded inference: includes Xanax energy delivered between snapshots; regeneration inside the burst is not separable" : undefined}>{session.energySpent !== null ? `~${formatNumberCompact(session.energySpent)}` : "—"}</td>
                    <td class="tnum text-right {session.gymGain !== null && session.gymGain > 0 ? 'text-positive' : 'text-fg-faint'}" title={session.nonGymJobGain > 0 ? `+${formatNumberCompact(session.totalGain ?? 0)} observed, of which ${formatNumberCompact(session.nonGymJobGain)} was job/company gains — not gym` : session.friendTrains > 0 ? `${session.friendTrains} stat trains received in the bracket — gym share not separable` : undefined}>{session.gymGain !== null ? `+${formatNumberCompact(session.gymGain)}` : "—"}{#if session.nonGymJobGain > 0}<span class="ml-1 text-[10px] text-fg-faint" title="Job/company stat gains inside the bracket — excluded from gym attribution">{formatNumberCompact(session.nonGymJobGain)} job</span>{/if}</td>
                    <td class="tnum text-right text-fg-muted">{session.gainPerEnergy !== null ? session.gainPerEnergy.toFixed(1) : "—"}</td>
                    <td>
                      {#if session.primaryStat === "mixed"}
                        <span class="chip chip-quiet chip-xs">mixed</span>
                      {:else if session.primaryStat}
                        <span class="chip chip-quiet chip-xs">{session.primaryStat}</span>
                      {:else}
                        <span class="text-fg-faint">—</span>
                      {/if}
                    </td>
                    <td>
                      <span class="chip {session.inference === 'likely' ? 'chip-positive' : 'chip-warning'} chip-xs" title={session.evidence.join(" · ")}>{session.inference}</span>
                      {#if session.bracketShared}<span class="ml-1 text-[10px] text-fg-faint">shared window</span>{/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <p class="mt-4 text-[11px] text-fg-faint">
            Torn has no gym-training log: sessions are TornScope's inference from energy declines that no competing activity (like attacks) explains. Energy is a bounded estimate ("~") — Xanax energy delivered between snapshots is included and regeneration inside a burst is not separable. Gain shows the gym-attributable share; exact job/company gains are listed separately and never counted as gym.
          </p>
        </Panel>
      {/if}
    </section>


    <!-- ═══ C · Happy jumps ═══ -->
    <section class="space-y-5">
      <SectionHeader index="C" title="Happy jumps — inferred, evidence on request" />
      {#if progression.happyJumps.jumps.length === 0}
        <StateMessage state="empty" title="No happy jumps inferred in this range" hint="A jump needs a large training burst plus preparation evidence (Xanax cluster, Ecstasy, refill) — Torn has no direct happy-jump record." />
      {:else}
        <div class="space-y-4">
          {#each progression.happyJumps.jumps as jump (jump.trainedFrom)}
            <details class="group rounded-card border {jump.confidence === 'likely' ? 'border-accent/40' : 'border-border'} bg-surface shadow-panel">
              <summary class="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
                <div class="min-w-0">
                  <p class="text-[13px] font-semibold text-fg">
                    {td.displayDate(jump.trainedFrom)}
                    <span class="ml-2 font-normal text-fg-muted">Likely happy jump</span>
                    <span class="ml-2 chip {jump.confidence === 'likely' ? 'chip-positive' : 'chip-warning'} chip-xs">{jump.confidence}</span>
                  </p>
                  <p class="mt-1 text-[11.5px] text-fg-faint">
                    Preparation
                    {jump.xanaxCount > 0 ? `${jump.xanaxCount}× Xanax` : "—"}
                    {jump.ecstasyCount > 0 ? "· Ecstasy" : ""}
                    {jump.refillUsed ? "· Refill" : ""}
                    · Training {jump.energySpent !== null ? `${formatNumberCompact(jump.energySpent)} E` : "—"}
                    · Observed gain {jump.totalGain !== null ? `+${formatNumberCompact(jump.totalGain)}` : "—"}{jump.primaryStat === "mixed" ? " (mixed)" : jump.primaryStat ? ` ${jump.primaryStat.toUpperCase()}` : ""}
                  </p>
                </div>
                <span class="text-fg-faint transition-transform group-open:rotate-180">▾</span>
              </summary>
              <div class="grid gap-px overflow-hidden border-t border-border bg-border sm:grid-cols-4">
                <Stat label="Energy used" valueSize="md" value={jump.energySpent !== null ? formatNumberCompact(jump.energySpent) : "—"} tone="negative" />
                <Stat label="Observed gain" valueSize="md" value={jump.totalGain !== null ? `+${formatNumberCompact(jump.totalGain)}` : "—"} tone="positive" />
                <Stat label="Gain per energy" valueSize="md" value={jump.gainPerEnergy !== null ? jump.gainPerEnergy.toFixed(1) : "—"} />
                <Stat label="Peak observed happy" valueSize="md" value={jump.peakHappyObserved !== null ? String(jump.peakHappyObserved) : "—"} />
              </div>
              <div class="border-t border-border px-5 py-4">
                <p class="text-[11px] font-medium uppercase tracking-[0.14em] text-fg-faint">Why TornScope classified this as a {jump.confidence} happy jump</p>
                <ul class="mt-2 space-y-1 text-xs leading-relaxed text-fg-muted">
                  {#each jump.evidence as line (line)}
                    <li>· {line}</li>
                  {/each}
                </ul>
                <p class="mt-3 text-[11px] font-medium uppercase tracking-[0.14em] text-fg-faint">Missing</p>
                <ul class="mt-1 space-y-1 text-xs leading-relaxed text-fg-faint">
                  {#each jump.missing as line (line)}
                    <li>· {line}</li>
                  {/each}
                </ul>
              </div>
            </details>
          {/each}
        </div>
      {/if}
    </section>
    <!-- ═══ D · Energy flow ═══ -->
    <section class="space-y-5">
      <SectionHeader index="D" title="Energy flow — where it came from, where it went" />
      {#if energyBlocked && energyAv}
        <StateMessage
          state={availabilityMessage(energyAv).state}
          title={availabilityMessage(energyAv).title}
          hint={availabilityMessage(energyAv).hint}
          action={{ label: "Review API access in Settings", run: () => void goto("/settings?tab=api") }}
        />
      {:else if !progression.energy.covered}
        <StateMessage
          state="empty"
          title="No bar history in this range"
          hint="TornScope snapshots energy and happy every five minutes from the bars resource. Before that snapshot history begins, energy cannot be reconstructed honestly — it stays unavailable rather than estimated."
        />
      {:else}
        <div class="grid gap-5 lg:grid-cols-[1fr_auto_1fr] lg:items-stretch">
          <Panel title="Energy in" caption="Gains recorded by Torn logs plus regeneration derived from bar deltas">
            <ul class="space-y-2.5 text-[13px]">
              {#each progression.energy.sources as source (source.category)}
                <li class="flex items-baseline justify-between gap-3">
                  <span class="flex items-center gap-2 text-fg">
                    {source.category}
                    <ProvenanceBadge level={source.provenance} />
                  </span>
                  <span class="tnum font-medium text-positive">+{formatNumberCompact(source.amount)}</span>
                </li>
              {/each}
              {#if progression.energy.sources.length === 0}
                <li class="text-fg-faint">No energy gains recorded in this range.</li>
              {/if}
              {#if xanaxLine}
                <li
                  class="border-t border-border/60 pt-2.5 text-[11px] leading-relaxed text-fg-faint"
                  title="Torn's Xanax gives +250 energy per use (documented game mechanic — the log itself carries no energy field), and Torn's energy bar can hold up to 1,000 — so a Xanax delivers in full even at a full natural bar. Energy not attributable to a specific training session is 'unresolved': still in the bar, consumed between snapshots, or taken before bar history began. It is never counted as lost."
                >
                  {xanaxLine.uses} Xanax taken · ~{formatNumberCompact(xanaxLine.delivered)} E delivered{#if xanaxLine.parts.length}{" — " + xanaxLine.parts.join(", ")}{/if}. Uses are exact from your drug log; +250 per use is the documented mechanic, not a per-use reading.
                </li>
              {/if}
            </ul>
            {#if progression.energy.potentialRegen !== null}
              <p class="mt-4 text-[11px] leading-relaxed text-fg-faint">
                Potential natural regeneration while full: ~{formatNumberCompact(progression.energy.potentialRegen)} (estimated from your observed regen rate of {progression.energy.regenPerHour !== null ? progression.energy.regenPerHour.toFixed(1) : "—"} per hour — never counted as banked energy).
              </p>
            {/if}
          </Panel>

          <div class="flex items-center justify-center" aria-hidden="true">
            <span class="flex h-10 w-10 items-center justify-center rounded-full border border-rule/40 bg-surface text-rule"><span class="rotate-90 text-lg leading-none lg:rotate-0">→</span></span>
          </div>

          <Panel title="Energy out" caption="Inferred spend: observed declines plus delivered energy consumed between snapshots — unattributed stays unattributed">
            <ul class="space-y-2.5 text-[13px]">
              {#each progression.energy.uses as use (use.category)}
                <li class="flex items-baseline justify-between gap-3">
                  <span class="flex items-center gap-2 text-fg">
                    {use.category}
                    <ProvenanceBadge level={use.provenance} />
                  </span>
                  <span class="tnum font-medium text-negative">-{formatNumberCompact(use.amount)}</span>
                </li>
              {/each}
              {#if progression.energy.uses.length === 0}
                <li class="text-fg-faint">No energy declines observed in this range.</li>
              {/if}
            </ul>
            <p class="mt-4 text-[11px] leading-relaxed text-fg-faint">
              Attacks carry no energy cost in Torn's data, so their spend stays unattributed — drops during attacks are never called training.
            </p>
          </Panel>
        </div>

        <Panel title="Energy reconciliation" caption="Opening plus delivered gains plus derived regeneration, minus inferred spend and unresolved gains, against what the bars show">
          <div class="grid grid-cols-2 gap-3 md:grid-cols-6">
            <KpiCard flat label="Opening energy" valueSize="md" value={progression.energy.reconciliation.opening !== null ? String(progression.energy.reconciliation.opening) : "—"} />
            <KpiCard flat label="Delivered gains" valueSize="md" tone="positive" title="Delivered energy from logs (refills exact, Xanax +250 per use) inside bar coverage" value={progression.energy.sources.filter((s) => s.category !== "Natural regen (derived)").reduce((sum, s) => sum + s.amount, 0) !== 0 ? `+${formatNumberCompact(progression.energy.sources.filter((s) => s.category !== "Natural regen (derived)").reduce((sum, s) => sum + s.amount, 0))}` : "0"} />
            <KpiCard flat label="Derived regen" valueSize="md" tone="positive" value={progression.energy.derivedRegen !== null ? `+${formatNumberCompact(progression.energy.derivedRegen)}` : "—"} />
            <KpiCard flat label="Inferred spend" valueSize="md" tone="negative" title="Observed declines plus delivered energy credited inside them (consumption between snapshots)" value={progression.energy.uses.reduce((sum, u) => sum + u.amount, 0) !== 0 ? `-${formatNumberCompact(progression.energy.uses.reduce((sum, u) => sum + u.amount, 0))}` : "0"} />
            <KpiCard flat label="Unresolved" valueSize="md" title="Delivered gains that cannot be placed between two snapshots — consumed, banked above the natural max, or wasted; not observable" value={progression.energy.unresolvedGains !== null ? `±${formatNumberCompact(progression.energy.unresolvedGains)}` : "0"} />
            <KpiCard flat label="Closing energy" valueSize="md" value={progression.energy.reconciliation.closing !== null ? String(progression.energy.reconciliation.closing) : "—"} />
          </div>
          <div class="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-fg-faint">
            <span class="{energyQualityChip.cls} chip chip-xs">{energyQualityChip.label}</span>
            {#if capTimeSentence}<span>{capTimeSentence}.</span>{/if}
            {#if progression.energy.unresolvedGains !== null}
              <span title="Delivered gains (mostly Xanax) that cannot be placed between two snapshots. Verified mechanic: Torn's energy bar can hold up to 1,000, so a Xanax delivers in full even at a full natural bar — when the player trains before the next poll, the energy is consumed unobserved. Unresolved is not lost: it may have been spent, or may still be banked above the natural maximum.">{formatNumberCompact(progression.energy.unresolvedGains)} of delivered gains can't be placed between snapshots (consumed between polls, banked above the natural max, or wasted) — shown, never silently dropped.</span>
            {/if}
          </div>
        </Panel>
      {/if}
    </section>

    <!-- ═══ E · Account timeline — total growth, milestone pins, recent events (D-01) ═══ -->
    <section class="space-y-5">
      <SectionHeader index="E" title="Account timeline — how the account developed" />
      <div class="grid gap-5 lg:grid-cols-3">
        <Panel
          class="lg:col-span-2"
          title="Total battlestats over time"
          caption="Every point is a real hourly Torn observation — nothing is interpolated. Pins mark total-battlestat milestone crossings; the exact moment is only known within the window listed below."
        >
          {#if timelineChartOption}
            <Chart option={timelineChartOption} height={240} />
          {:else}
            <StateMessage state="empty" compact title="Not enough observations in this range" hint="Stat snapshots collect hourly — widen the range or wait for the next syncs." />
          {/if}
          {#if totalMilestones.length > 0}
            <ul class="mt-3 space-y-1.5 text-[13px]">
              {#each totalMilestones as m (m.threshold + m.crossedBetween[0])}
                <li class="flex items-baseline justify-between gap-3">
                  <span class="text-fg">Total crossed {formatNumberCompact(m.threshold)}</span>
                  <span class="tnum text-[11px] text-fg-faint" title="Crossed between these two observations">{td.displayDate(m.crossedBetween[0])} → {td.displayDate(m.crossedBetween[1])}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </Panel>
        <Panel title="Recent account events" caption="Latest timeline entries in this range — full history lives on the Timeline page">
          {#if timelineEvents.length === 0}
            <StateMessage state="empty" compact title="Quiet in this range" hint="No timeline entries match this range, or timeline history is not available with the current API permissions." />
          {:else}
            <ul class="space-y-2.5 text-[13px]">
              {#each timelineEvents as ev (ev.id)}
                <li class="flex items-baseline justify-between gap-3">
                  <span class="min-w-0 truncate text-fg" title={ev.title}>{ev.title}</span>
                  <span class="tnum shrink-0 text-[11px] text-fg-faint">{td.displayDate(ev.occurredAt)}</span>
                </li>
              {/each}
            </ul>
          {/if}
          <p class="mt-3 text-[12px]">
            <a class="text-link" href="/timeline">Open full timeline →</a>
          </p>
        </Panel>
      </div>
    </section>

  {/if}
</div>
