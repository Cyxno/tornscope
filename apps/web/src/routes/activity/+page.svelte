<script lang="ts">
  import type { ActivitySummaryResponse } from "@tornscope/shared";
  import { formatMoneyCompact, formatSignedMoneyCompact } from "@tornscope/shared";
  import { createLoadGuard } from "$lib/loadGuard";
  import { activities as activitiesApi, ApiClientError } from "$lib/api";
  import { dateRange } from "$lib/state.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import StatStrip from "$lib/components/StatStrip.svelte";
  import SectionHeader from "$lib/components/SectionHeader.svelte";
  import EditorialSection from "$lib/components/editorial/EditorialSection.svelte";
  import SegmentedDateRange from "$lib/components/SegmentedDateRange.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import * as td from "$lib/time-display.svelte.js";

  let data = $state<ActivitySummaryResponse | null>(null);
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
      const res = await activitiesApi.activity({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal });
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

  function subtypeLabel(row: { activityType: string; subtype: string | null }): string {
    if (row.subtype) return row.subtype.replace(/-/g, " ");
    return row.activityType;
  }
</script>

<svelte:head><title>Activity · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Activity · Overview"
    title="Activity & value"
    description="What your logged activity was worth, per domain: exact cash from Torn's own logs, item value estimated at current catalog prices, and rewards that stay unpriced rather than guessed. Exact and estimated are never merged."
  >
    {#snippet actions()}
      <SegmentedDateRange />
    {/snippet}
  </PageHeader>

  {#if loading && !data}
    <StateMessage state="loading" />
  {:else if error}
    <StateMessage state="error" title="Could not load activity analytics" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else if data}
    <StatStrip>
      <KpiCard label="Activity events" value={String(data.activities)} title="ActivityEvent rows — multi-event plays (placement + settlement) have one row per event" />
      <KpiCard label="Exact cash net" tone={data.exactNetCash === null ? "neutral" : data.exactNetCash >= 0 ? "positive" : "negative"} value={data.exactNetCash !== null ? formatSignedMoneyCompact(data.exactNetCash) : "—"} sub="exact — from Torn's own logs" />
      <KpiCard label="Item rewards (est.)" value={data.estimatedItemValue.value !== null ? formatMoneyCompact(data.estimatedItemValue.value) : "—"} sub="estimated — current market prices" />
      <KpiCard label="Unpriced activities" value={String(data.unpricedActivities)} sub="kept visible — never counted as zero" />
    </StatStrip>

    {#if data.activities === 0}
      <StateMessage
        state="empty"
        title="No normalized activity in this range"
        hint="Activity appears as Torn logs sync and the historical repair runs."
      />
    {:else}
      <EditorialSection title="Value by activity">
        <div class="mt-3 overflow-x-auto">
          <table class="tsv-table">
            <thead>
              <tr>
                <th>Domain</th>
                <th class="text-right">Activities</th>
                <th class="text-right">Cash in</th>
                <th class="text-right">Cash out</th>
                <th class="text-right">Exact net</th>
                <th class="text-right">Items (est.)</th>
                <th class="text-right">Progression</th>
                <th class="text-right">Ledger</th>
              </tr>
            </thead>
            <tbody>
              {#each data.domains as d (d.domain)}
                <tr>
                  <td class="font-medium text-fg">{d.label}</td>
                  <td class="tnum text-right text-fg-muted">{d.activities}</td>
                  <td class="tnum text-right text-fg-muted">{d.cashReceived !== null ? formatMoneyCompact(d.cashReceived) : "—"}</td>
                  <td class="tnum text-right text-fg-muted">{d.cashSpent !== null ? formatMoneyCompact(d.cashSpent) : "—"}</td>
                  <td class="tnum text-right font-semibold {d.exactNetCash === null ? 'text-fg-faint' : d.exactNetCash >= 0 ? 'text-positive' : 'text-negative'}">{d.exactNetCash !== null ? formatSignedMoneyCompact(d.exactNetCash) : "—"}</td>
                  <td class="tnum text-right text-fg-muted">{d.estimatedItemValue !== null ? formatMoneyCompact(d.estimatedItemValue) : "—"}</td>
                  <td class="tnum text-right text-fg-muted">
                    {#if d.progressionTokens !== null}{d.progressionTokens.toLocaleString()} credits{:else if d.progressionPoints !== null}{d.progressionPoints.toLocaleString()} points{:else}—{/if}
                  </td>
                  <td class="text-right text-[11px] {d.ledgerLinked ? 'text-fg-muted' : 'text-fg-faint'}">{d.ledgerLinked ? "ledger + semantic" : "semantic-only"}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="fig-caption mt-2 max-w-3xl">
          "Cash in" is what the activity paid you; "cash out" is what it cost. Semantic-only domains have no money logs in Torn's API — their cash is reported here once, never added to the ledger totals again.
        </p>
      </EditorialSection>

      {#each data.domains as d (d.domain)}
        {#if d.breakdown.length > 1 || (d.breakdown.length === 1 && d.breakdown[0] && (d.breakdown[0].subtype !== null || d.breakdown[0].cashSpent !== null))}
          <section class="section-rule" aria-label={d.label}>
            <SectionHeader title={d.label} />
            <div class="mt-3 overflow-x-auto">
              <table class="tsv-table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th class="text-right">Count</th>
                    <th class="text-right">Cash in</th>
                    <th class="text-right">Cash out</th>
                    <th class="text-right">Net</th>
                    <th class="text-right">Last activity</th>
                  </tr>
                </thead>
                <tbody>
                  {#each d.breakdown as b (b.activityType + (b.subtype ?? ""))}
                    <tr>
                      <td class="font-medium text-fg capitalize">{subtypeLabel(b)}</td>
                      <td class="tnum text-right text-fg-muted">{b.count}</td>
                      <td class="tnum text-right text-fg-muted">{b.cashReceived !== null ? formatMoneyCompact(b.cashReceived) : "—"}</td>
                      <td class="tnum text-right text-fg-muted">{b.cashSpent !== null ? formatMoneyCompact(b.cashSpent) : "—"}</td>
                      <td class="tnum text-right font-semibold {b.net === null ? 'text-fg-faint' : b.net >= 0 ? 'text-positive' : 'text-negative'}">{b.net !== null ? formatSignedMoneyCompact(b.net) : "—"}</td>
                      <td class="tnum text-right text-fg-faint">{d.lastActivityAt !== null ? td.displayDate(d.lastActivityAt) : "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </section>
        {/if}
      {/each}

      {#if data.reconciliation.length > 0}
        <section class="section-rule" aria-label="Ledger reconciliation">
          <SectionHeader title="Ledger reconciliation" />
          <div class="mt-3 overflow-x-auto">
            <table class="tsv-table">
              <thead>
                <tr>
                  <th>Domain</th>
                  <th class="text-right">Semantic cash</th>
                  <th class="text-right">Ledger cash</th>
                  <th class="text-right">Difference</th>
                </tr>
              </thead>
              <tbody>
                {#each data.reconciliation as r (r.domain)}
                  <tr>
                    <td class="font-medium text-fg capitalize">{r.domain}</td>
                    <td class="tnum text-right text-fg-muted">{r.activityCash !== null ? formatSignedMoneyCompact(r.activityCash) : "—"}</td>
                    <td class="tnum text-right text-fg-muted">{r.ledgerCash !== null ? formatSignedMoneyCompact(r.ledgerCash) : "n/a"}</td>
                    <td class="tnum text-right text-fg-muted">{r.difference !== null ? formatSignedMoneyCompact(r.difference) : "—"}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          {#each data.reconciliation as r (r.domain)}
            {#if r.note}
              <p class="fig-caption mt-2 max-w-3xl">{r.domain}: {r.note}</p>
            {/if}
          {/each}
        </section>
      {/if}
    {/if}
  {/if}
</div>
