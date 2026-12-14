<script lang="ts">
  import type { HuntingSummaryResponse } from "@tornscope/shared";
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

  let data = $state<HuntingSummaryResponse | null>(null);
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
      const res = await activitiesApi.hunting({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal });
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

  function sessionLabel(type: string): string {
    return type.charAt(0).toUpperCase() + type.slice(1);
  }
</script>

<svelte:head><title>Hunting · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Activity · Hunting"
    title="Hunting"
    description="Your logged hunting sessions — exact bait costs and prey-sale income from Torn's own logs, with the hunting-skill trajectory they record."
  >
    {#snippet actions()}
      <SegmentedDateRange />
    {/snippet}
  </PageHeader>

  {#if loading && !data}
    <StateMessage state="loading" />
  {:else if error}
    <StateMessage state="error" title="Could not load hunting analytics" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else if data}
    <StatStrip cols={5}>
      <KpiCard label="Sessions" value={String(data.hunts)} />
      <KpiCard label="Cash earned" value={data.cashEarned !== null ? formatMoneyCompact(data.cashEarned) : "—"} />
      <KpiCard label="Bait spent" value={data.cashSpent !== null ? formatMoneyCompact(data.cashSpent) : "—"} />
      <KpiCard label="Net cash" tone={data.netCash.value === null ? "neutral" : data.netCash.value >= 0 ? "positive" : "negative"} value={data.netCash.value !== null ? formatSignedMoneyCompact(data.netCash.value) : "—"} sub="exact" />
      <KpiCard label="Net per session" value={data.valuePerHunt !== null ? formatSignedMoneyCompact(data.valuePerHunt) : "—"} />
    </StatStrip>

    <section class="section-rule" aria-label="Hunting skill">
      <SectionHeader title="Hunting skill" />
      <StatStrip class="mt-3">
        <KpiCard flat label="Latest recorded skill" valueSize="md" value={data.skill.current !== null ? data.skill.current.toFixed(4) : "—"} />
        <KpiCard flat label="Gain since first session" valueSize="md" value={data.skill.firstSeen !== null && data.skill.current !== null ? (data.skill.current - data.skill.firstSeen).toFixed(4) : "—"} />
        <KpiCard flat label="Sum of logged gains" valueSize="md" value={data.skill.totalGain !== null ? `+${data.skill.totalGain.toFixed(4)}` : "—"} />
        <KpiCard flat label="Skill level-ups" valueSize="md" value={String(data.skill.levelUps)} />
      </StatStrip>
      <p class="fig-caption mt-3 max-w-3xl">
        Skill values are exact strings from Torn's hunting logs. Hunting cash is semantic-only: Torn emits no money logs for prey sales, so these amounts appear here and nowhere else in TornScope — never double counted.
      </p>
    </section>

    {#if data.hunts === 0 && data.levelUps === 0}
      <StateMessage
        state="empty"
        title="No logged hunting activity in this range"
        hint="Hunting sessions appear as Torn logs sync."
      />
    {:else}
      <EditorialSection title="By session type">
        <div class="mt-3 overflow-x-auto">
          <table class="tsv-table">
            <thead>
              <tr>
                <th>Session type</th>
                <th class="text-right">Sessions</th>
                <th class="text-right">Cash earned</th>
                <th class="text-right">Bait spent</th>
                <th class="text-right">Net</th>
              </tr>
            </thead>
            <tbody>
              {#each data.sessionTypes as s (s.type)}
                <tr>
                  <td class="font-medium text-fg">{sessionLabel(s.type)}</td>
                  <td class="tnum text-right text-fg-muted">{s.hunts}</td>
                  <td class="tnum text-right text-fg-muted">{s.cashEarned !== null ? formatMoneyCompact(s.cashEarned) : "—"}</td>
                  <td class="tnum text-right text-fg-muted">{s.cashSpent !== null ? formatMoneyCompact(s.cashSpent) : "—"}</td>
                  <td class="tnum text-right font-semibold {s.net === null ? 'text-fg-faint' : s.net >= 0 ? 'text-positive' : 'text-negative'}">{s.net !== null ? formatSignedMoneyCompact(s.net) : "—"}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if data.bestHunt}
          <p class="fig-caption mt-2 max-w-3xl">
            Best session: {formatSignedMoneyCompact(data.bestHunt.net)} on {td.displayDate(data.bestHunt.occurredAt)}.
          </p>
        {/if}
      </EditorialSection>

      {#if data.recent.length > 0}
        <section class="section-rule" aria-label="Recent sessions">
          <SectionHeader title="Recent sessions" />
          <div class="mt-3 overflow-x-auto">
            <table class="tsv-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th class="">Type</th>
                  <th class="text-right">Earned</th>
                  <th class="text-right">Skill</th>
                  <th class="text-right">Net</th>
                </tr>
              </thead>
              <tbody>
                {#each data.recent as r (r.occurredAt)}
                  <tr>
                    <td class="tnum text-fg-muted">{td.displayDate(r.occurredAt)}</td>
                    <td class=" text-fg-muted">{r.subtype ? sessionLabel(r.subtype) : "—"}</td>
                    <td class="tnum text-right text-fg-muted">{r.cashEarned !== null ? formatMoneyCompact(r.cashEarned) : "—"}</td>
                    <td class="tnum text-right text-fg-faint">
                      {#if r.skillLevel !== null}{r.skillLevel.toFixed(3)}{#if r.skillGain !== null}<span class="text-positive"> +{r.skillGain.toFixed(4)}</span>{/if}{:else}—{/if}
                    </td>
                    <td class="tnum text-right font-semibold {r.net === null ? 'text-fg-faint' : r.net >= 0 ? 'text-positive' : 'text-negative'}">{r.net !== null ? formatSignedMoneyCompact(r.net) : "—"}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      {/if}
    {/if}
  {/if}
</div>
