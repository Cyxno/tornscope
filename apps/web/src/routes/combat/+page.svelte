<script lang="ts">
  import { createLoadGuard } from "$lib/loadGuard";
  import { goto } from "$app/navigation";
  import type { CombatSummaryResponse, CombatTimelineResponse } from "@tornscope/shared";
  import { formatMoneyCompact, formatKpiValue, periodLabel, combatEventSemantics } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { dateRange } from "$lib/state.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import EditorialFigure from "$lib/components/editorial/EditorialFigure.svelte";
  import CoverageBanner from "$lib/components/CoverageBanner.svelte";
  import Chart from "$lib/components/Chart.svelte";
  import SegmentedDateRange from "$lib/components/SegmentedDateRange.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import { availabilityMessage, availabilityHasData } from "$lib/capabilities";
  import { C, LEGEND, GRID, timeAxis, valueAxis, dayLabel, axisTimeTooltip } from "$lib/charts";
  import * as td from "$lib/time-display.svelte.js";

  let summary = $state<CombatSummaryResponse | null>(null);
  let timeline = $state<CombatTimelineResponse | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let reloadToken = $state(0);

  /** Whole numbers stay whole ("0 lost"); fractions keep two decimals. */
  function respect(value: number): string {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }

  // Permission gate: combat comes from the attacks endpoint.
  const histAv = $derived(summary?.availability?.history);
  const histBlocked = $derived(histAv !== undefined && !availabilityHasData(histAv));
  const histMsg = $derived(histAv ? availabilityMessage(histAv) : null);

  const guard = createLoadGuard();
  async function load() {
    const seq = guard.begin();
    const signal = guard.signal(seq);
    loading = true;
    error = null;
    try {
      const range = { preset: dateRange.preset, from: dateRange.from, to: dateRange.to };
      const [s, t] = await Promise.all([endpoints.combatSummary(range, { signal }), endpoints.combatTimeline(range, 50, undefined, { signal })]);
      if (!guard.isCurrent(seq)) return; // a newer range superseded this response
      summary = s;
      timeline = t;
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

  const period = $derived(periodLabel(dateRange.preset));

  // Headline share bars — direction-pure ratios, never a merged win rate.
  const outgoingWinShare = $derived(
    summary && summary.attacksMade > 0 ? Math.min(1, Math.max(0, summary.outgoingWins / summary.attacksMade)) : 0,
  );
  const incomingDefendedShare = $derived(
    summary && summary.attacksReceived > 0
      ? Math.min(1, Math.max(0, summary.incomingDefended / summary.attacksReceived))
      : 0,
  );

  const activityOption = $derived.by(() => {
    if (!summary || summary.dailySeries.length === 0) return null;
    return {
      tooltip: axisTimeTooltip(summary.dailySeries.map((p) => p.t)),
      legend: { ...LEGEND, data: ["Outgoing (I attacked)", "Incoming (attacked me)"], top: 0, right: 0 },
      grid: GRID,
      xAxis: timeAxis(summary.dailySeries.map((p) => dayLabel(p.t))),
      yAxis: { type: "value", minInterval: 1, axisLabel: { color: C.label, fontSize: 10.5 }, splitLine: { lineStyle: { color: C.splitLine } }, axisLine: { show: false } },
      series: [
        { name: "Outgoing (I attacked)", type: "bar", stack: "attacks", data: summary.dailySeries.map((p) => p.made), barMaxWidth: 12, itemStyle: { color: C.accent, borderRadius: [3, 3, 0, 0] } },
        { name: "Incoming (attacked me)", type: "bar", stack: "attacks", data: summary.dailySeries.map((p) => p.received), barMaxWidth: 12, itemStyle: { color: C.violet, borderRadius: [3, 3, 0, 0] } },
      ],
    };
  });

  /** Direction-labelled result series — wins/losses never mix directions. */
  const winLossOption = $derived.by(() => {
    if (!summary || summary.dailySeries.length === 0) return null;
    return {
      tooltip: axisTimeTooltip(summary.dailySeries.map((p) => p.t)),
      legend: { ...LEGEND, data: ["Outgoing win", "Outgoing loss", "Defended incoming", "Lost incoming"], top: 0, right: 0 },
      grid: GRID,
      xAxis: timeAxis(summary.dailySeries.map((p) => dayLabel(p.t))),
      yAxis: { type: "value", minInterval: 1, axisLabel: { color: C.label, fontSize: 10.5 }, splitLine: { lineStyle: { color: C.splitLine } }, axisLine: { show: false } },
      series: [
        { name: "Outgoing win", type: "bar", stack: "outgoing", data: summary.dailySeries.map((p) => p.outgoingWins), barMaxWidth: 12, itemStyle: { color: C.positive, borderRadius: [3, 3, 0, 0] } },
        { name: "Outgoing loss", type: "bar", stack: "outgoing", data: summary.dailySeries.map((p) => p.outgoingLosses), barMaxWidth: 12, itemStyle: { color: C.negative, borderRadius: [3, 3, 0, 0] } },
        { name: "Defended incoming", type: "bar", stack: "incoming", data: summary.dailySeries.map((p) => p.incomingDefended), barMaxWidth: 12, itemStyle: { color: C.accentStrong, borderRadius: [3, 3, 0, 0] } },
        { name: "Lost incoming", type: "bar", stack: "incoming", data: summary.dailySeries.map((p) => p.incomingLost), barMaxWidth: 12, itemStyle: { color: C.warning, borderRadius: [3, 3, 0, 0] } },
      ],
    };
  });
</script>

<svelte:head><title>Combat · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Combat"
    title="Attacks"
    description="Every attack from your Torn combat record — exact results and respect, opponents as Torn reports them."
  >
    {#snippet actions()}
      <SegmentedDateRange />
    {/snippet}
  </PageHeader>

  {#if loading && !summary}
    <StateMessage state="loading" />
  {:else if error}
    <StateMessage state="error" title="Could not load combat analytics" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else if summary}
    {#if histBlocked && histAv}
      <!-- Combat needs User Attacks: a permission state, never zeros -->
      <StateMessage
        state={histMsg!.state}
        title={histMsg!.title}
        hint={histMsg!.hint}
        action={{ label: "Review API access in Settings", run: () => void goto("/settings?tab=api") }}
      />
    {:else}
    {#if summary.coverage.trackingSince !== null}
      <CoverageBanner since={summary.coverage.trackingSince}>
        combat events come from your Torn attacks record (kept permanently once stored). Mug cash is tracked in the Economy ledger under the mugging category, never duplicated here.
      </CoverageBanner>
    {/if}

    <!-- Performance report headline: two facing directional columns, never merged.
         Outgoing (I attacked) and incoming (attacked me) keep separate tallies,
         separate share bars, and separate results lines. -->
    <section aria-label="Outgoing and incoming">
      <p class="kicker">Combat record — {period}</p>
      <div class="relative mt-5 grid grid-cols-1 gap-y-7 md:grid-cols-2 md:gap-y-0 md:divide-x md:divide-border">
        <div class="min-w-0 md:pr-12">
          <p class="text-[10.5px] font-bold uppercase tracking-[0.16em] text-fg-faint">I attacked</p>
          <p class="serif-num mt-2 text-[44px] font-medium leading-none text-fg">{summary.attacksMade}</p>
          <div
            class="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-2"
            role="img"
            aria-label={`${Math.round(outgoingWinShare * 100)}% of attacks I initiated were wins`}
          >
            <div class="block h-full rounded-full bg-positive" style={`width: ${outgoingWinShare * 100}%`}></div>
          </div>
          <p class="mt-2.5 text-[13px] leading-relaxed text-fg-muted">
            <span class="tnum text-positive">{summary.outgoingWins} won</span> ·
            <span class="tnum text-negative">{summary.outgoingLosses} lost</span> ·
            <span class="tnum">{summary.mugsMade} mugs</span>
          </p>
        </div>
        <div class="min-w-0 md:pl-12">
          <p class="text-[10.5px] font-bold uppercase tracking-[0.16em] text-fg-faint">Attacked me</p>
          <p class="serif-num mt-2 text-[44px] font-medium leading-none text-fg">{summary.attacksReceived}</p>
          <div
            class="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-2"
            role="img"
            aria-label={`${Math.round(incomingDefendedShare * 100)}% of attacks against me were defended`}
          >
            <div class="block h-full rounded-full bg-accent" style={`width: ${incomingDefendedShare * 100}%`}></div>
          </div>
          <p class="mt-2.5 text-[13px] leading-relaxed text-fg-muted">
            <span class="tnum text-positive">{summary.incomingDefended} defended</span> ·
            <span class="tnum text-negative">{summary.incomingLost} lost</span> ·
            <span class="tnum">{summary.mugsReceived} mugged</span>
          </p>
        </div>
        <!-- Centre medallion (md+): the duel's two directions face each other;
             the win rate of decided attacks sits beneath the “vs”. -->
        <div class="pointer-events-none absolute left-1/2 top-0 hidden -translate-x-1/2 flex-col items-center md:flex">
          <span class="flex h-14 w-14 items-center justify-center rounded-full border border-rule bg-surface shadow-panel">
            <span class="font-display text-[20px] italic leading-none text-fg">vs</span>
          </span>
          <span class="mt-1.5 bg-surface px-1.5 text-center">
            <span class="serif-num block text-[17px] font-medium leading-none text-fg">{summary.winRate !== null ? `${Math.round(summary.winRate * 100)}%` : "—"}</span>
            {#if summary.winRate !== null}<span class="mt-0.5 block text-[9.5px] font-bold uppercase tracking-[0.14em] text-fg-faint">of decided</span>{/if}
          </span>
        </div>
      </div>
      {#if summary.winRate !== null}
        <p class="mt-3 text-[12px] text-fg-faint md:hidden">{Math.round(summary.winRate * 100)}% of decided attacks</p>
      {/if}

      <!-- Footer stat row: each figure stated once, in divided cells. -->
      <dl class="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-border pt-5 lg:grid-cols-4 lg:divide-x lg:divide-border">
        <div class="min-w-0 lg:px-6 lg:first:pl-0">
          <dt class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Hospitalizations caused</dt>
          <dd class="serif-num mt-1 text-[26px] font-medium leading-none text-fg">{summary.hospitalizationsCaused}</dd>
          <dd class="tnum mt-1 text-[11.5px] text-fg-muted">{summary.hospitalizationsReceived} received</dd>
        </div>
        <div class="min-w-0 lg:px-6">
          <dt class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Money mugged</dt>
          <dd class="serif-num mt-1 text-[26px] font-medium leading-none text-fg">{formatKpiValue(summary.moneyMugged)}</dd>
          {#if summary.moneyLostToMugs.value !== null}
            <dd class="tnum mt-1 text-[11.5px] text-fg-muted">{formatMoneyCompact(summary.moneyLostToMugs.value)} lost to mugs</dd>
          {/if}
        </div>
        <div class="min-w-0 lg:px-6">
          <dt class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Respect gained</dt>
          <dd class="serif-num tnum mt-1 text-[26px] font-medium leading-none {summary.respectGained !== null ? 'text-positive' : 'text-fg-faint'}">{summary.respectGained !== null ? `+${respect(summary.respectGained)}` : "—"}</dd>
        </div>
        <div class="min-w-0 lg:px-6 lg:last:pr-0">
          <dt class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Respect lost</dt>
          <dd class="serif-num tnum mt-1 text-[26px] font-medium leading-none {summary.respectLost !== null ? 'text-negative' : 'text-fg-faint'}">{summary.respectLost !== null ? respect(summary.respectLost) : "—"}</dd>
        </div>
      </dl>
      <p class="mt-2.5 text-[11px] leading-relaxed text-fg-faint">Respect figures are exact, from Torn's attack records.</p>
    </section>

    <section class="grid gap-8 lg:grid-cols-2" aria-label="Combat activity charts">
      <EditorialFigure
        label="Fig. 1 — Attack activity"
        caption="Made vs received per day. Stacks are grouped by direction, never merged — attacks I initiated are never added to attacks against me."
        source="Torn attacks record"
      >
        {#if !activityOption}
          <StateMessage state="empty" title="No combat activity in this range" />
        {:else}
          <Chart option={activityOption} height={300} />
        {/if}
      </EditorialFigure>
      <EditorialFigure
        label="Fig. 2 — Results by day"
        caption="Outgoing wins/losses vs defended/lost incoming — grouped by direction, never merged and never mixed."
        source="Torn attacks record"
      >
        {#if !winLossOption}
          <StateMessage state="empty" title="No decided attacks in this range" />
        {:else}
          <Chart option={winLossOption} height={300} />
        {/if}
      </EditorialFigure>
    </section>

    <Panel title="Opponents" caption="Most-encountered first — unknown attackers shown honestly" flush>
      {#if summary.byOpponent.length === 0}
        <StateMessage state="empty" title="No opponents in this range" />
      {:else}
        <div class="overflow-x-auto">
          <table class="tsv-table">
            <thead>
              <tr>
                <th>Opponent</th>
                <th class="text-right">Attacks</th>
                <th class="text-right">Wins</th>
                <th class="text-right">Losses</th>
                <th class="text-right">Win rate</th>
                <th class="text-right">Last encounter</th>
              </tr>
            </thead>
            <tbody>
              {#each summary.byOpponent.slice(0, 12) as row (row.opponentId ?? row.opponent)}
                <tr>
                  <td class="max-w-[220px] truncate text-fg">{row.opponent}</td>
                  <td class="tnum text-right text-fg-muted">{row.attacks}</td>
                  <td class="tnum text-right text-positive">{row.wins}</td>
                  <td class="tnum text-right text-negative">{row.losses}</td>
                  <td class="tnum text-right text-fg-muted">
                    {#if row.winRate !== null}
                      <span class="inline-flex items-center justify-end gap-2">
                        <span class="hidden h-1 w-14 overflow-hidden rounded-full bg-surface-2 min-[420px]:block" aria-hidden="true"><span class="block h-full rounded-full bg-positive" style={`width: ${Math.min(1, Math.max(0, row.winRate)) * 100}%`}></span></span>
                        <span>{Math.round(row.winRate * 100)}%</span>
                      </span>
                    {:else}
                      —
                    {/if}
                  </td>
                  <td class="tnum text-right text-xs text-fg-faint">{td.displayDateTime(row.lastEncounter)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Panel>

    <Panel title="Combat feed" caption="Verbs follow YOUR perspective — Attacked (you acted), Defended (you were attacked); color shows the outcome" flush>
      {#if !timeline || timeline.items.length === 0}
        <div class="px-6 pb-6 pt-2"><StateMessage state="empty" title="No combat events in this range" /></div>
      {:else}
        <div class="overflow-x-auto">
          <table class="tsv-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Event</th>
                <th>Verb</th>
                <th>Result</th>
                <th class="text-right">Respect</th>
              </tr>
            </thead>
            <tbody>
              {#each timeline.items as ev (ev.id)}
                {@const sem = combatEventSemantics(ev.direction, ev.result)}
                <tr>
                  <td class="tnum whitespace-nowrap text-xs text-fg-faint">{td.displayDateTime(ev.occurredAt)}</td>
                  <td class="text-fg">
                    {ev.direction === "outgoing" ? "vs" : "by"}
                    <span class="font-medium">{ev.opponentName ?? "Unknown opponent"}</span>
                  </td>
                  <td class="">
                    <span class={`chip ${sem.outcome === "won" ? "chip-positive" : sem.outcome === "lost" ? "chip-negative" : ""}`}>
                      {sem.verb}
                    </span>
                  </td>
                  <td class="text-fg-muted">{sem.context ?? "—"}</td>
                  <td class="tnum text-right text-fg-muted">{ev.respectDelta !== null ? (ev.respectDelta >= 0 ? "+" : "") + ev.respectDelta.toFixed(2) : "—"}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Panel>
    {/if}
  {/if}
</div>
