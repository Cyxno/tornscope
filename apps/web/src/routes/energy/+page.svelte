<script lang="ts">
  import type { EnergySummaryResponse, EnergyProvenance } from "@tornscope/shared";
  import { formatNumberCompact, formatDecimal } from "@tornscope/shared";
  import { createLoadGuard } from "$lib/loadGuard";
  import { deepAnalytics, ApiClientError } from "$lib/api";
  import { dateRange } from "$lib/state.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import StatStrip from "$lib/components/StatStrip.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import BreakdownList from "$lib/components/BreakdownList.svelte";
  import Chart from "$lib/components/Chart.svelte";
  import EditorialFigure from "$lib/components/editorial/EditorialFigure.svelte";
  import SegmentedDateRange from "$lib/components/SegmentedDateRange.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import { availabilityHasData } from "$lib/capabilities";
  import { C, LEGEND, GRID, timeAxis, countAxis, dayLabel, axisTimeTooltip, MOTION, accentRgba } from "$lib/charts";
  import * as td from "$lib/time-display.svelte.js";

  let data = $state<EnergySummaryResponse | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let reloadToken = $state(0);

  const guard = createLoadGuard();
  async function load() {
    const seq = guard.begin();
    const signal = guard.signal(seq);
    loading = true;
    error = null;
    try {
      const res = await deepAnalytics.energySummary({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal });
      if (!guard.isCurrent(seq)) return;
      data = res;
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
    void reloadToken;
    void load();
  });

  const energy = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : formatNumberCompact(Math.round(v)));

  const provenanceNote: Record<EnergyProvenance, string> = {
    exact: "exact — read from Torn's own log payload",
    derived: "derived — deterministic from exact observations",
    estimated: "estimated — documented game convention, not a recorded value",
    inferred: "bounded inference — bar declines prove the outflow, logs cannot attribute it",
  };

  const chartOption = $derived.by(() => {
    if (!data || data.daily.length === 0) return null;
    const buckets = data.daily;
    const labels = buckets.map((p) => dayLabel(p.t));
    return {
      ...MOTION,
      tooltip: axisTimeTooltip(buckets.map((p) => p.t), (v) => `${formatNumberCompact(Number(v))} E`),
      legend: { ...LEGEND, data: ["Gained", "Spent", "Lost"], top: 0, right: 0 },
      grid: { ...GRID, bottom: 34 },
      dataZoom: [
        { type: "inside" },
        { type: "slider", height: 16, bottom: 4, borderColor: C.axisLine, backgroundColor: "transparent", fillerColor: accentRgba(0.08), handleStyle: { color: C.accent }, textStyle: { color: C.labelFaint } },
      ],
      xAxis: timeAxis(labels, { boundaryGap: true }),
      yAxis: countAxis(),
      series: [
        { name: "Gained", type: "bar", stack: "energy", data: buckets.map((p) => Math.round(p.gained)), barMaxWidth: 16, itemStyle: { color: C.positive, borderRadius: [3, 3, 0, 0] } },
        { name: "Spent", type: "bar", stack: "energy", data: buckets.map((p) => Math.round(p.spent)), barMaxWidth: 16, itemStyle: { color: C.accent, borderRadius: [3, 3, 0, 0] } },
        { name: "Lost", type: "bar", stack: "energy", data: buckets.map((p) => Math.round(p.lost)), barMaxWidth: 16, itemStyle: { color: C.negative, borderRadius: [3, 3, 0, 0] } },
      ],
    };
  });

  const coverageCopy = $derived.by(() => {
    if (!data) return null;
    const c = data.coverage;
    if (c.quality === "unavailable") {
      return "No bar history in this range — sources and losses are still exact where logged, but the balance and inference rows are withheld instead of guessed.";
    }
    const share = c.accountedShare !== null ? `${Math.round(c.accountedShare * 100)}%` : null;
    if (share === null) return "Bar history covers this range, but no energy outflow was observed — nothing to attribute.";
    return `${share} of the observed energy outflow is explicitly attributed by logs (gym, overdoses); the remainder is bounded inference (attacks, reviving, unlogged uses) and stays labelled as such.`;
  });
</script>

<svelte:head><title>Energy · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Personal · Deep analytics"
    title="Energy accounting"
    description="Where your energy came from and where it went — exact where Torn's logs record it, honestly bounded where they do not."
  >
    {#snippet actions()}
      <SegmentedDateRange />
    {/snippet}
  </PageHeader>

  {#if loading && !data}
    <StateMessage state="loading" />
  {:else if error}
    <StateMessage state="error" title="Could not load energy analytics" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else if data}
    {@const logsAv = data.availability?.logs}
    {@const logsBlocked = logsAv !== undefined && !availabilityHasData(logsAv)}

    <!-- Energy balance: the page's summary KPI row -->
    <StatStrip cols={5}>
      <KpiCard label="Natural regen" value={energy(data.balance.generated.value)} provenance={data.balance.generated.provenance} title={provenanceNote[data.balance.generated.provenance]} />
      <KpiCard label="Gained externally" value={energy(data.balance.gainedExternally.value)} provenance={data.balance.gainedExternally.provenance} tone="positive" title="Refills + Xanax + energy drinks delivered inside the range" />
      <KpiCard label="Energy spent" value={energy(data.balance.spent.value)} provenance={data.balance.spent.provenance} title="Gym is exact from logs; the rest is bounded bar-decline inference — withheld when there is no bar coverage" />
      <KpiCard label="Energy lost" value={energy(data.balance.lost.value)} provenance={data.balance.lost.provenance} tone={data.balance.lost.value > 0 ? "negative" : "neutral"} title="Overdose energy losses, exact from the logs' own energy_decreased values" />
      <KpiCard label="Net energy" value={energy(data.balance.net.value)} title="Generated + gained − spent − lost. Only shown when bar history covers the range — never a partial guess" sub={data.balance.net.value === null ? "uncovered" : "net of all four"} />
    </StatStrip>

    {#if logsBlocked && logsAv}
      <StateMessage state="permission" title="Full energy history needs the User Logs permission" hint="Energy sources and losses are read from your own stored Torn logs. Grant the log selection in Settings to deepen this page." />
    {/if}

    {#if coverageCopy}
      <Notice tone="info">
        <span><span class="font-medium text-fg">Coverage:</span> {coverageCopy}</span>
      </Notice>
    {/if}

    <!-- Hero chart: daily/weekly/monthly gained vs spent vs lost -->
    <EditorialFigure label="Fig. — Energy over time" caption="Gained vs spent vs lost per {data.chartInterval === 'day' ? 'day' : data.chartInterval === 'week' ? 'week' : 'month'} — scroll or pinch inside the chart to zoom">
      {#if !chartOption}
        <div class="pt-3">
          <StateMessage state="empty" compact title="No energy activity in this range" hint="Activity appears as Torn logs and bar snapshots sync, or widen the date range." />
        </div>
      {:else}
        <Chart option={chartOption} height={380} />
      {/if}
    </EditorialFigure>

    <!-- Drill-down: sources / uses / losses -->
    <section class="grid gap-6 lg:grid-cols-3">
      <Panel title="Sources" caption="Where the energy came from" class="h-full">
        {#if data.sources.length === 0}
          <StateMessage state="empty" compact title="No energy gains in this range" />
        {:else}
          <BreakdownList
            rows={data.sources.map((row) => ({
              key: row.category,
              label: row.label,
              meta: `${row.events > 0 ? `${row.events} event${row.events === 1 ? "" : "s"}` : "derived from bar observations"}${row.pointsUsed ? ` · ${formatNumberCompact(row.pointsUsed)} points` : ""}`,
              value: `${energy(row.amount)} E`,
              share: row.share !== null ? `${Math.round(row.share * 100)}% of total` : null,
            }))}
          />
          <p class="mt-3 text-[11px] leading-relaxed text-fg-faint">
            Xanax energy applies the documented +250 per use — normal-use logs carry no energy field. Points spent on refills are exact from the log.
          </p>
        {/if}
      </Panel>

      <Panel title="Uses" caption="Where the energy went" class="h-full">
        {#if data.uses.length === 0}
          <StateMessage state="empty" compact title="No energy use observed in this range" />
        {:else}
          <BreakdownList
            rows={data.uses.map((row) => ({
              key: row.category,
              label: row.label,
              meta: row.events > 0 ? `${row.events} recorded event${row.events === 1 ? "" : "s"}` : "bounded inference",
              value: `${row.provenance === "inferred" ? "~" : ""}${energy(row.amount)} E`,
              share: row.share !== null ? `${Math.round(row.share * 100)}% of outflow` : null,
            }))}
          />
          <p class="mt-3 text-[11px] leading-relaxed text-fg-faint">
            Gym energy is exact from Torn's gym-train logs. Attack/revive use cannot be read from logs — it appears only as a bounded share of observed bar declines.
          </p>
        {/if}
      </Panel>

      <Panel title="Losses" caption="Overdose energy drained, exact from the logs" class="h-full">
        {#if data.losses.length === 0}
          <StateMessage state="empty" compact title="No overdose energy losses in this range" hint="Only overdoses whose payload records an energy drain count — never an invented loss." />
        {:else}
          <BreakdownList
            rows={data.losses.map((row) => ({
              key: row.category,
              label: `${row.label} overdose`,
              meta: `${row.events} event${row.events === 1 ? "" : "s"}`,
              value: `-${energy(row.amount)} E`,
              valueClass: "text-negative",
            }))}
          />
        {/if}
      </Panel>
    </section>

    <!-- Intelligence strip -->
    <Panel title="Energy intelligence" caption="Derived habits over this range — labelled estimates stay estimates">
      <div class="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <KpiCard flat label="Average energy / day" valueSize="md" value={data.intelligence.averageEnergyPerDay.value !== null ? formatNumberCompact(Math.round(data.intelligence.averageEnergyPerDay.value)) + " E" : "—"} sub="derived — regen + gains over covered days" />
        <KpiCard flat label="Xanax / day" valueSize="md" title="Xanax uses per calendar day in the range" value={data.intelligence.xanaxPerDay.value !== null ? formatDecimal(data.intelligence.xanaxPerDay.value, 1) : "—"}>
          {#snippet sub()}<span class="text-warning">estimated</span>{/snippet}
        </KpiCard>
        <KpiCard flat label="Refills used" valueSize="md" title="Exact from each refill log's own payload" value={String(data.intelligence.refillCount)} sub={`${formatNumberCompact(data.intelligence.refillEnergy)} E${data.intelligence.refillPointsSpent !== null ? ` · ${formatNumberCompact(data.intelligence.refillPointsSpent)} points` : ""}`} />
        <KpiCard flat label="Regen lost at cap" valueSize="md" title="Lower bound of natural energy generated while your bar sat pinned at maximum — estimated from your observed regen rate" value={data.intelligence.potentialRegenWhileCapped.value !== null ? `~${formatNumberCompact(Math.round(data.intelligence.potentialRegenWhileCapped.value))} E` : "—"} sub={data.intelligence.cappedHoursObserved > 0 ? `${formatDecimal(data.intelligence.cappedHoursObserved, 1)}h observed at cap` : "never capped"} />
      </div>
    </Panel>

    <p class="text-[11px] leading-relaxed text-fg-faint">
      History was last refreshed {td.displayDateTime(data.generatedAt)}. Deep analytics read your locally ingested history — opening this page never triggers Torn API calls.
      Sources: refills and energy drinks are exact (<code class="text-fg-muted">energy_increased</code>), gym is exact (<code class="text-fg-muted">energy_used</code>),
      overdose losses are exact (<code class="text-fg-muted">energy_decreased</code>), Xanax applies the documented +250 convention. Bar coverage: {data.coverage.coveredFrom !== null ? `${td.displayDate(data.coverage.coveredFrom)} → ${td.displayDate(data.coverage.coveredTo)}` : "none in range"}{data.coverage.truncated ? " (truncated)" : ""}.
    </p>
  {/if}
</div>
