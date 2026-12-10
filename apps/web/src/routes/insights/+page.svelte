<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import type { InsightsResponse, DecisionSignalsResponse, PersonalRecordsResponse } from "@tornscope/shared";
  import { formatMoneyCompact, formatNumberCompact, formatSignedMoneyCompact } from "@tornscope/shared";
  import ConfidenceBadge from "$lib/components/ConfidenceBadge.svelte";
  import { endpoints, decisions as decisionsApi, ApiClientError } from "$lib/api";
  import { ALL_NAV_ITEMS } from "$lib/nav";
  import { categoryChips, categoryLabel, clickPathLabel, comparisonParts, confidenceChip, evidenceLine, kindLabel, sortInsights } from "$lib/insights-view";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import SignalCard from "$lib/components/SignalCard.svelte";
  import ProvenanceBadge from "$lib/components/ProvenanceBadge.svelte";
  import * as td from "$lib/time-display.svelte.js";

  /**
   * Insights — observed shifts in your own data. Every card compares two
   * measured periods (current window vs baseline) and carries its evidence
   * and confidence. Loaded once: insights are slow-moving, so there is no
   * polling — a manual refresh is always available.
   */

  let data = $state<InsightsResponse | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let error = $state<string | null>(null);
  let category = $state<"all" | string>("all");
  let decisions = $state<DecisionSignalsResponse | null>(null);
  let records = $state<PersonalRecordsResponse | null>(null);
  let recordsError = $state<string | null>(null);
  let decisionError = $state<string | null>(null);
  let signalView = $state<"all" | "TREND" | "OPPORTUNITY" | "RISK">("all");

  const SIGNAL_VIEWS: Array<{ key: "all" | "TREND" | "OPPORTUNITY" | "RISK"; label: string }> = [
    { key: "all", label: "All signals" },
    { key: "OPPORTUNITY", label: "Opportunities" },
    { key: "TREND", label: "Trends" },
    { key: "RISK", label: "Risks & inefficiencies" },
  ];

  async function load(silent = false) {
    if (silent) refreshing = true;
    else loading = true;
    error = null;
    decisionError = null;
    recordsError = null; // M13: stale records error must not survive a successful retry
    try {
      const [insights, dec, rec] = await Promise.all([
        endpoints.insights(),
        decisionsApi.signals().catch((err) => {
          decisionError = err instanceof ApiClientError ? err.message : (err as Error).message;
          return null;
        }),
        endpoints.records({ preset: "30d" }).catch((err) => {
          recordsError = err instanceof ApiClientError ? err.message : (err as Error).message;
          return null;
        }),
      ]);
      data = insights;
      decisions = dec;
      records = rec;
    } catch (err) {
      error = err instanceof ApiClientError ? err.message : (err as Error).message;
      if (!silent) data = null;
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  const visibleSignals = $derived.by(() => {
    if (!decisions) return [];
    if (signalView === "all") return decisions.signals;
    if (signalView === "RISK") return decisions.signals.filter((s) => s.category === "RISK" || s.category === "INEFFICIENCY" || s.category === "ANOMALY");
    return decisions.signals.filter((s) => s.category === signalView);
  });
  const signalCounts = $derived.by(() => {
    const c: Record<string, number> = { all: decisions?.signals.length ?? 0, TREND: 0, OPPORTUNITY: 0, RISK: 0 };
    for (const s of decisions?.signals ?? []) {
      if (s.category === "TREND") c.TREND += 1;
      else if (s.category === "OPPORTUNITY") c.OPPORTUNITY += 1;
      else if (s.category === "RISK" || s.category === "INEFFICIENCY" || s.category === "ANOMALY") c.RISK += 1;
    }
    return c;
  });

  onMount(() => {
    void load();
  });

  const chips = $derived(data ? categoryChips(data.insights, data.kinds) : []);
  const filtered = $derived.by(() => {
    if (!data) return [];
    const rows = category === "all" ? data.insights : data.insights.filter((i) => i.category === category);
    return sortInsights(rows);
  });

  /* Personal Records (C-02): consolidated all-time extremes + training bests.
     Rows exist only when the underlying record is non-null — an absent
     record is omitted, never rendered as a zero. */
  interface RecordRow { label: string; value: string; at: number | null; provenance?: "exact" | "estimated" | "inferred"; note?: string }
  const recordRows = $derived.by((): RecordRow[] => {
    if (!records) return [];
    const rows: RecordRow[] = [];
    const fin = records.financial;
    const pushFin = (label: string, rec: { value: number; at: number; provenance: "exact" | "estimated" } | null, signed = false) => {
      if (rec) rows.push({ label, value: signed ? formatSignedMoneyCompact(rec.value) : formatMoneyCompact(rec.value), at: rec.at, provenance: rec.provenance });
    };
    pushFin("Highest net worth", fin.highestNetWorth);
    pushFin("Highest wallet balance", fin.highestWalletBalance);
    pushFin("Best income day", fin.bestIncomeDay);
    pushFin("Largest expense day", fin.largestExpenseDay);
    pushFin("Largest observed net-worth jump", fin.highestDailyWealthGrowth, true);
    pushFin("Most profitable travel day", fin.mostProfitableTravelDay);
    const pf = records.periodFinancial;
    if (pf) {
      const pushPeriod = (label: string, rec: { value: number; at: number; provenance: "exact" | "estimated" } | null) => {
        if (rec) rows.push({ label: `${label} (${pf.window.label.toLowerCase()})`, value: formatMoneyCompact(rec.value), at: rec.at, provenance: rec.provenance });
      };
      pushPeriod("Best income day", pf.records.bestIncomeDay);
      pushPeriod("Highest net worth", pf.records.highestNetWorth);
    }
    const tr = records.training;
    if (tr.bestWeek) rows.push({ label: "Best training week", value: `+${formatNumberCompact(tr.bestWeek.value)}`, at: tr.bestWeek.at, provenance: "inferred", note: `${tr.bestWeek.sampleSize} sessions that week` });
    if (tr.bestStatGainDay) rows.push({ label: "Best stat-gain day", value: `+${formatNumberCompact(tr.bestStatGainDay.value)}`, at: tr.bestStatGainDay.at, provenance: "inferred" });
    if (tr.bestGainPerEnergyDay) rows.push({ label: "Best gain per energy day", value: tr.bestGainPerEnergyDay.value.toFixed(1), at: tr.bestGainPerEnergyDay.at, provenance: "inferred", note: `median of ${tr.bestGainPerEnergyDay.sampleSize} sessions` });
    const streak = records.streaks.overall;
    if (streak.longest > 0) {
      rows.push({
        label: "Longest drug good-streak",
        value: `${streak.longest} use${streak.longest === 1 ? "" : "s"}`,
        at: streak.longestFrom,
        provenance: "exact",
        note: streak.longestTo && streak.longestFrom ? `${td.displayDate(streak.longestFrom)} → ${td.displayDate(streak.longestTo)}` : undefined,
      });
    }
    const hw = records.tornHighWaters;
    if (hw.killstreakBest) rows.push({ label: "Best killstreak", value: formatNumberCompact(hw.killstreakBest.value), at: hw.killstreakBest.at, provenance: "exact", note: "Torn-reported counter" });
    if (hw.largestMug) rows.push({ label: "Largest mug", value: formatMoneyCompact(hw.largestMug.value), at: hw.largestMug.at, provenance: "exact", note: "Torn-reported counter" });
    return rows;
  });
</script>

<svelte:head><title>Insights · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Intelligence · Insights"
    title="Insights"
    description="Decision signals and observed shifts from your own recorded history — every claim carries its evidence, confidence and provenance. No live optimization, no noise."
  >
    {#snippet actions()}
      <button class="btn btn-sm" disabled={refreshing} onclick={() => void load(true)}>
        {refreshing ? "Refreshing…" : "Refresh"}
      </button>
    {/snippet}
  </PageHeader>

    <!-- ── Decision signals (2.3.0): sections A–D via intent filter ── -->
    <section aria-label="Decision signals" class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="section-label">Decision signals</h2>
        <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Filter signals by intent">
          {#each SIGNAL_VIEWS as view (view.key)}
            <button
              class="chip cursor-pointer {signalView === view.key ? 'chip-accent font-semibold' : 'chip-quiet'}"
              aria-pressed={signalView === view.key}
              onclick={() => (signalView = view.key)}
            >
              {view.label}
              {#if view.key !== "all"}
                <span class="tnum text-fg-faint">{signalCounts[view.key] ?? 0}</span>
              {/if}
            </button>
          {/each}
        </div>
      </div>

      {#if decisionError}
        <StateMessage state="error" compact title="Decision signals unavailable" hint={decisionError} />
      {:else if !decisions || !decisions.prefs.enabled}
        <StateMessage state="empty" compact title="Decision signals are turned off" hint="Enable them in Settings → Decision Intelligence." />
      {:else if decisions.signals.length === 0}
        <StateMessage
          state="empty"
          compact
          title="No decision signals right now"
          hint={decisions.suppressedInsufficientData > 0
            ? `${decisions.suppressedInsufficientData} comparison${decisions.suppressedInsufficientData === 1 ? "" : "s"} suppressed — not enough covered days in your history yet.`
            : "Your recent activity compares cleanly against your own baselines — nothing crosses a threshold."}
        />
      {:else}
        <div class="grid gap-3 lg:grid-cols-2">
          {#each visibleSignals as signal (signal.id)}
            <SignalCard {signal} isNew={signal.isNew} />
          {:else}
            <StateMessage state="empty" compact title="No signals in this view" />
          {/each}
        </div>
        {#if decisions.domainsSuppressed.length > 0}
          <p class="text-[11px] text-fg-faint">
            Suppressed for insufficient coverage: {decisions.domainsSuppressed.join(", ")} — raw absence is never treated as zero.
          </p>
        {/if}
      {/if}
    </section>

    <!-- ── Recently resolved signals ── -->
    {#if decisions && decisions.recentlyResolved.length > 0}
      <section aria-label="Recently resolved" class="space-y-2">
        <h2 class="section-label">Recently resolved</h2>
        <div class="flex flex-wrap gap-2">
          {#each decisions.recentlyResolved as r (r.id + r.resolvedAt)}
            <span class="chip chip-quiet text-[11px]" title="Resolved {td.displayDateTime(r.resolvedAt)}">
              {r.id} · resolved {td.displayDate(r.resolvedAt)}
            </span>
          {/each}
        </div>
      </section>
    {/if}

    <!-- ── Personal records (C-02): consolidated all-time + period extremes ── -->
    <section aria-label="Personal records" class="space-y-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h2 class="section-label">Personal records</h2>
        {#if records}
          <ConfidenceBadge meta={records.confidence} />
        {/if}
      </div>
      <p class="text-[12px] leading-relaxed text-fg-faint">
        Verified extremes from your stored history — every record below is computed from the same snapshots and ledger
        behind the rest of this page, with its date and window shown. Records without enough history are omitted, never
        shown as zero.
      </p>
      {#if recordsError}
        <StateMessage state="error" compact title="Personal records unavailable" hint={recordsError} />
      {:else if !records}
        <StateMessage state="loading" compact title="Loading records…" />
      {:else if recordRows.length === 0}
        <StateMessage state="empty" compact title="No records yet" hint="Records appear as TornScope accumulates snapshots and ledger history — check back after a few syncs." />
      {:else}
        <dl class="divide-y divide-border rounded-tile border border-border bg-surface px-4 shadow-panel">
          {#each recordRows as row (row.label + row.at)}
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
              <dt class="flex items-center gap-2 text-[13px] text-fg-muted">
                {row.label}
                {#if row.provenance}
                  <ProvenanceBadge level={row.provenance} />
                {/if}
                {#if row.note}
                  <span class="text-[11px] text-fg-faint">{row.note}</span>
                {/if}
              </dt>
              <dd class="text-right">
                <span class="tnum text-[15px] font-semibold text-fg">{row.value}</span>
                {#if row.at !== null}
                  <span class="tnum ml-2 text-[11px] text-fg-faint">{td.displayDate(row.at)}</span>
                {/if}
              </dd>
            </div>
          {/each}
        </dl>
      {/if}
    </section>

  {#if loading && !data}
    <StateMessage state="loading" />
  {:else if error}
    <StateMessage state="error" title="Could not load insights" hint={error} action={{ label: "Retry", run: () => void load() }} />
  {:else if data}
    {#if data.insights.length === 0}
      {#if data.insufficientHistory}
        <StateMessage
          state="empty"
          title="Insights need more history"
          hint="Insights compare measured periods of your own data — there is not enough recorded history yet. Keep the sync running and check back in a few days."
        />
      {:else}
        <StateMessage
          state="empty"
          title="Nothing worth flagging right now"
          hint="That's a good thing — your recent activity shows no shifts large enough to surface."
        />
      {/if}
    {:else}
      <!-- Category filter: chips from the kinds registry, grouped by category -->
      <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Filter insights by category">
        {#each chips as chip (chip.category)}
          <button
            class="chip cursor-pointer {category === chip.category ? 'chip-accent font-semibold' : 'chip-quiet'}"
            aria-pressed={category === chip.category}
            onclick={() => (category = chip.category)}
          >
            {chip.label}
            {#if chip.category !== "all"}
              <span class="tnum text-fg-faint">{chip.count}</span>
            {/if}
          </button>
        {/each}
      </div>

      {#if data.insufficientHistory}
        <div class="rounded-tile border border-warning/25 bg-warning/5 px-4 py-2.5 text-[13px] text-warning">
          Your recorded history is still short — only the rules with enough measured data speak up. More insights appear as the history grows.
        </div>
      {/if}

      <section aria-label="Observed shifts" class="space-y-4">
      <div class="flex items-baseline justify-between gap-3">
        <h2 class="section-label">Observed shifts</h2>
      </div>
        {#if filtered.length === 0}
          <StateMessage state="empty" compact title="No insights in this category" hint="Try All, or another category." />
        {:else}
          {#each filtered as insight (insight.id)}
            {@const kind = kindLabel(insight.kind, data.kinds)}
            {@const cmp = comparisonParts(insight.comparison)}
            {@const conf = confidenceChip(insight.confidence)}
            {@const link = clickPathLabel(insight.clickPath, ALL_NAV_ITEMS)}
            <article class="min-w-0 rounded-card border border-border bg-surface p-5 shadow-panel">
              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span class="text-[10px] font-medium uppercase tracking-wide text-fg-faint">{kind}</span>
                <span class="chip chip-quiet !px-1.5 !text-[9px] !uppercase">{categoryLabel(insight.category)}</span>
                <span class={`chip ${conf.class} !px-1.5 !text-[9px] !font-semibold !uppercase !tracking-wide`} title={conf.title}>{conf.label}</span>
                <span class="ml-auto text-[11px] text-fg-faint">{td.displayDate(insight.occurredAt)}</span>
              </div>
              <h3 class="mt-2 text-[14px] font-semibold text-fg">{insight.title}</h3>
              <p class="mt-1 max-w-2xl text-[13px] leading-relaxed text-fg-muted">{insight.detail}</p>
              <p class="tnum mt-2.5 text-[13px] text-fg">
                {insight.comparison.metric}:
                <span class="text-fg-muted">{cmp.baseline}</span>
                → {cmp.current}
                {#if cmp.pct}
                  <span class="text-fg-muted">({cmp.pct})</span>
                {/if}
              </p>
              <p class="mt-1.5 text-[11px] text-fg-faint">{evidenceLine(insight.evidence, td.displayDate)}</p>
              <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                {#if insight.provenance === "inferred"}
                  <span
                    class="inline-flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-fg-faint"
                    title="Concluded from evidence — sessions reconstructed from your logs"
                  >
                    <span class="h-1.5 w-1.5 rounded-full bg-info"></span>
                    inferred
                  </span>
                {:else}
                  <ProvenanceBadge level={insight.provenance} />
                {/if}
                {#if link}
                  <button class="text-link cursor-pointer text-xs font-medium" onclick={() => void goto(insight.clickPath)}>{link} →</button>
                {/if}
              </div>
            </article>
          {/each}
        {/if}
        <p class="text-[11px] text-fg-faint">
          {filtered.length} of {data.insights.length} insight{data.insights.length === 1 ? "" : "s"} shown · every insight compares two measured periods of your own history.
        </p>
      </section>
    {/if}
  {/if}
</div>
