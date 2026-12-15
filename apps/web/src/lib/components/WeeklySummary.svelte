<script lang="ts">
  import type { PeriodSummaryResponse } from "@tornscope/shared";
  import {
    formatKpiValue,
    formatMoneyCompact,
    formatNumberCompact,
    formatSignedMoneyCompact,
    formatSignedNumberCompact,
  } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { confidenceTitle } from "$lib/confidence";
  import { formatPercentFixed2 } from "$lib/format-percent";
  import ConfidenceBadge from "./ConfidenceBadge.svelte";
  import WalletEquation from "./WalletEquation.svelte";
  import DeltaChip from "./DeltaChip.svelte";
  import StateMessage from "./StateMessage.svelte";
  import KpiCard from "./KpiCard.svelte";
  import Panel from "./Panel.svelte";
  import * as td from "$lib/time-display.svelte.js";

  /**
   * Weekly Summary (E-02): one Torn-UTC Monday week, computed on view by
   * GET /api/weekly-summary (the same period-agnostic core as the Daily
   * Summary — see buildSummaryForRange). Mounted on /today when ?week=
   * is present; the daily view is untouched when it is absent.
   */
  let { week }: { week: string } = $props();

  let summary = $state<PeriodSummaryResponse | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let loadSeq = 0;

  async function load() {
    const seq = ++loadSeq;
    loading = true;
    error = null;
    try {
      const res = await endpoints.weeklySummary(week || undefined);
      if (seq !== loadSeq) return;
      summary = res;
    } catch (err) {
      if (seq !== loadSeq) return;
      error = err instanceof ApiClientError ? err.message : (err as Error).message;
      summary = null;
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  $effect(() => {
    void week;
    void load();
  });

  const baselineLabel = $derived(summary?.compare?.baselineWindow?.label);
</script>

{#if loading && !summary}
  <StateMessage state="loading" />
{:else if error && !summary}
  <StateMessage state="error" title="Could not load the weekly summary" hint={error} action={{ label: "Retry", run: () => void load() }} />
{:else if summary}
  <section aria-label="Weekly summary" class="space-y-5">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 class="section-label !text-[15px]">{summary.label}</h2>
      <span class="flex items-center gap-2">
        {#if summary.ongoingWeek}
          <span class="chip chip-warning chip-xs">week in progress</span>
        {/if}
        <ConfidenceBadge meta={summary.overallConfidence} tooltip={confidenceTitle(summary.overallConfidence)} />
      </span>
    </div>

    <!-- Net worth: official snapshot delta, never labeled profit. -->
    <div class="rounded-card border border-border bg-surface px-5 py-4 shadow-panel">
      <p class="text-[11px] font-medium uppercase tracking-[0.14em] text-fg-faint">Net worth change</p>
      <p class="tnum mt-1 text-[26px] font-semibold leading-tight {summary.netWorth.delta === null ? 'text-fg' : summary.netWorth.delta >= 0 ? 'text-positive' : 'text-negative'}">
        {summary.netWorth.coverage === "none" || summary.netWorth.delta === null ? "Insufficient history" : formatSignedMoneyCompact(summary.netWorth.delta)}
      </p>
      <p class="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-fg-faint">
        <span>
          {summary.netWorth.start !== null ? formatMoneyCompact(summary.netWorth.start) : "—"} → {summary.netWorth.end !== null ? formatMoneyCompact(summary.netWorth.end) : "—"}
          {#if summary.netWorth.changePct !== null}({summary.netWorth.changePct >= 0 ? "+" : ""}{formatPercentFixed2(summary.netWorth.changePct)}%){/if}
        </span>
        <DeltaChip comparison={summary.compare?.networth.change} format="money" {baselineLabel} />
      </p>
      {#if summary.netWorth.wallet}
        <WalletEquation wallet={summary.netWorth.wallet} />
      {/if}
    </div>

    <!-- Lenses + activity rows (same fields as the Daily Summary). -->
    <div class="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-4">
      <KpiCard flat label="True income" valueSize="md" tone="positive" value={formatKpiValue(summary.economicEffect.trueIncome, formatMoneyCompact)}>
        {#snippet delta()}<DeltaChip comparison={summary?.compare?.money.trueIncome} format="money" {baselineLabel} />{/snippet}
      </KpiCard>
      <KpiCard flat label="True expenses" valueSize="md" tone="negative" value={formatKpiValue(summary.economicEffect.trueExpense, formatMoneyCompact)}>
        {#snippet delta()}<DeltaChip comparison={summary?.compare?.money.trueExpense} format="money" {baselineLabel} />{/snippet}
      </KpiCard>
      <KpiCard flat label="Travel (estimated)" valueSize="md" value={formatKpiValue(summary.travel.estimatedProfit, formatSignedMoneyCompact)} sub={`${summary.travel.trips} trip${summary.travel.trips === 1 ? "" : "s"}`} />
      <KpiCard
        flat
        label="Battlestat gain"
        valueSize="md"
        value={summary.progression?.battlestatGain.value !== null ? formatSignedNumberCompact(summary.progression?.battlestatGain.value) : "—"}
        sub={`${summary.progression?.sessions ?? 0} training session${(summary.progression?.sessions ?? 0) === 1 ? "" : "s"}${summary.progression?.gymGain?.value !== null ? ` · gym ${formatSignedNumberCompact(summary.progression?.gymGain?.value)}` : ""}`}
      />
    </div>

    <div class="grid gap-5 md:grid-cols-2">
      <Panel title="Highlights">
        <ul class="space-y-1.5 text-[13px]">
          {#each summary.highlights as h (h.kind + h.label + (h.occurredAt ?? ""))}
            <li class="flex items-baseline justify-between gap-3">
              <span class="text-fg">{h.label}</span>
              {#if h.amount !== null}
                <span class="tnum font-medium {h.amount >= 0 ? 'text-positive' : 'text-negative'}">{formatSignedMoneyCompact(h.amount)}</span>
              {/if}
            </li>
          {/each}
        </ul>
      </Panel>
      <Panel title="Activity">
        <dl class="space-y-1.5 text-[13px]">
          <div class="flex items-baseline justify-between gap-3">
            <dt class="text-fg-muted">Drug uses</dt>
            <dd class="tnum text-fg">{summary.drugs.uses} <span class="text-fg-faint">· {summary.drugs.xanax.consumed} Xanax{#if summary.drugs.xanax.estimatedValue !== null} · {formatNumberCompact(summary.drugs.xanax.estimatedValue)} est.{/if}</span></dd>
          </div>
          <div class="flex items-baseline justify-between gap-3">
            <dt class="text-fg-muted">Rehab visits</dt>
            <dd class="tnum text-fg">{formatKpiValue(summary.rehab.cost, formatMoneyCompact)} <span class="text-fg-faint">({summary.rehab.visits})</span></dd>
          </div>
          <div class="flex items-baseline justify-between gap-3">
            <dt class="text-fg-muted">Cash received / spent</dt>
            <dd class="tnum text-fg">{formatKpiValue(summary.cashFlow.received, formatMoneyCompact)} / {formatKpiValue(summary.cashFlow.spent, formatMoneyCompact)}</dd>
          </div>
        </dl>
        <p class="mt-3 text-[11px] text-fg-faint">
          Generated {td.displayDateTime(summary.generatedAt)} · Torn-UTC week · estimates use current catalog prices where Torn records no value.
        </p>
      </Panel>
    </div>
  </section>
{/if}
