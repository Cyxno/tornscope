<script lang="ts">
  import type { CasinoSummaryResponse } from "@tornscope/shared";
  import { formatMoneyCompact, formatSignedMoneyCompact } from "@tornscope/shared";
  import { createLoadGuard } from "$lib/loadGuard";
  import { activities as activitiesApi, ApiClientError } from "$lib/api";
  import { dateRange } from "$lib/state.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import StatStrip from "$lib/components/StatStrip.svelte";
  import EditorialSection from "$lib/components/editorial/EditorialSection.svelte";
  import SegmentedDateRange from "$lib/components/SegmentedDateRange.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import * as td from "$lib/time-display.svelte.js";

  let data = $state<CasinoSummaryResponse | null>(null);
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
      const res = await activitiesApi.casino({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal });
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
</script>

<svelte:head><title>Casino · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Activity · Rewards"
    title="Casino"
    description="A retrospective ledger of your logged casino play — exact cash wagers and returns where Torn records them. Descriptive history only: past outcomes say nothing about future ones."
  >
    {#snippet actions()}
      <SegmentedDateRange />
    {/snippet}
  </PageHeader>

  {#if loading && !data}
    <StateMessage state="loading" />
  {:else if error}
    <StateMessage state="error" title="Could not load casino analytics" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else if data}
    <StatStrip>
      <KpiCard label="Activities" value={String(data.activities)} />
      <KpiCard label="Total wagered" provenance="exact" value={data.totalWagered.value !== null ? formatMoneyCompact(data.totalWagered.value) : "—"} />
      <KpiCard label="Cash returned" value={data.cashReturned.value !== null ? formatMoneyCompact(data.cashReturned.value) : "—"} />
      <KpiCard label="Net cash" tone={data.netCash.value === null ? "neutral" : data.netCash.value >= 0 ? "positive" : "negative"} value={data.netCash.value !== null ? formatSignedMoneyCompact(data.netCash.value) : "—"} />
    </StatStrip>

    {#if data.bestResult || data.worstResult}
      <p class="fig-caption max-w-3xl border-t border-border pt-3 text-[14px]">
        {#if data.bestResult}Best session: <span class="text-positive tnum">{formatSignedMoneyCompact(data.bestResult.net)}</span> ({data.bestResult.label}, {td.displayDate(data.bestResult.occurredAt)}).{/if}
        {#if data.worstResult} Worst session: <span class="text-negative tnum">{formatSignedMoneyCompact(data.worstResult.net)}</span> ({data.worstResult.label}, {td.displayDate(data.worstResult.occurredAt)}).{/if}
      </p>
    {/if}
    {#if data.activities === 0}
      <StateMessage
        state="empty"
        title="No logged casino activity in this range"
        hint="Casino plays appear as Torn logs sync. Games without exact cash payloads in the logs stay untracked rather than estimated."
      />
    {:else}
      <EditorialSection title="By game">
        <div class="mt-3 overflow-x-auto">
          <table class="tsv-table">
            <thead>
              <tr>
                <th>Game</th>
                <th class="text-right">Events</th>
                <th class="text-right">Wagered</th>
                <th class="text-right">Cash won</th>
                <th class="text-right">Net</th>
                <th class="text-right">Last played</th>
              </tr>
            </thead>
            <tbody>
              {#each data.games as game (game.game)}
                <tr>
                  <td class="font-medium text-fg">{game.label}</td>
                  <td class="tnum text-right text-fg-muted" title="ActivityEvent rows — multi-event games (placement + settlement) have more rows than plays">{game.plays}</td>
                  <td class="tnum text-right text-fg-muted">{game.wagered !== null ? formatMoneyCompact(game.wagered) : "—"}</td>
                  <td class="tnum text-right text-fg-muted">{game.cashWon !== null ? formatMoneyCompact(game.cashWon) : "—"}</td>
                  <td class="tnum text-right font-semibold {game.net === null ? 'text-fg-faint' : game.net >= 0 ? 'text-positive' : 'text-negative'}">
                    {game.net !== null ? formatSignedMoneyCompact(game.net) : "—"}
                  </td>
                  <td class="tnum text-right text-fg-faint">{game.lastPlayedAt !== null ? td.displayDate(game.lastPlayedAt) : "—"}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="fig-caption mt-2 max-w-3xl">
          All cash figures are exact values from Torn's own logs. "Events" counts ActivityEvent rows — multi-event games (bookie, blackjack, high-low, wheel) have one row per placement and per settlement, so rows exceed plays. Stakes are counted once (owned by the placement/start). Bookie withdrawals are balance movements, excluded from winnings and net. Pending placements are never losses. Past results never imply future outcomes.
        </p>
      </EditorialSection>
    {/if}
  {/if}
</div>
