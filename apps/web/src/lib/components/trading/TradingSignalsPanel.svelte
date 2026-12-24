<script lang="ts">
  import type { SignalEvidenceClass, TradingSignalsResponse } from "@tornscope/shared";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import { formatChangePct } from "$lib/trading-view";

  /** 2.18.3 rule-based signals — evidence-graded, descriptive only. */
  interface Props {
    data: TradingSignalsResponse | null;
    loading: boolean;
    error: string | null;
    onRetry?: () => void;
  }
  let { data, loading, error, onRetry }: Props = $props();
  let filter = $state<SignalEvidenceClass | "all">("all");

  const filtered = $derived(
    data ? (filter === "all" ? data.signals : data.signals.filter((s) => s.evidenceClass === filter)) : []
  );
  const money = (v: number | null | undefined): string => (v == null ? "—" : `$${v.toLocaleString("en-US")}`);
  const kindLabel = (k: string) => k.replaceAll("_", " ");
  const evidenceLabel = (c: SignalEvidenceClass) => c.replaceAll("_", " ");
</script>

{#if loading && !data}
  <StateMessage state="loading" title="Loading trading signals" />
{:else if error && !data}
  <StateMessage state="error" title="Could not load trading signals" hint={error} action={onRetry ? { label: "Retry", run: onRetry } : undefined} />
{:else if data}
  <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
    <KpiCard label="Confirmed observations" value={String(data.evidenceCounts.confirmed_observation)} sub="directly observed Torn facts" />
    <KpiCard label="Statistical indicators" value={String(data.evidenceCounts.statistical_indicator)} sub="robust statistics over observed series" />
    <KpiCard label="Inferred opportunities" value={String(data.evidenceCounts.inferred_opportunity)} sub="estimated economics with assumptions" />
    <KpiCard label="Signals shown" value={String(data.signals.length)} sub="rule-based, descriptive, capped at 100" />
  </div>

  <div class="mt-4">
    <Notice tone="info">
      Evidence-graded signals only — never recommendations or executable listings. Observed prices are Torn catalog
      `market_price` points, never sales. As-of <strong>{new Date(data.asOfSec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</strong>.
      {#if data.truncation?.circulation?.truncated}
        <span class="mt-1 block text-warning">
          Circulation evidence truncated: retained the newest {data.truncation.circulation.returned} rows within the
          {data.truncation.circulation.limit}-row limit (selection order: {data.truncation.circulation.order}); earlier 30d
          observations are excluded, the exact number of excluded rows may be unknown, and circulation-change signals may be incomplete.
        </span>
      {/if}
      {#if data.truncation?.signals?.truncated}
        <span class="mt-1 block text-warning">
          Signals truncated: returned the first {data.truncation.signals.returned} of {data.truncation.signals.produced}
          qualifying signals under the {data.truncation.signals.limit}-signal limit (selection order: {data.truncation.signals.order});
          evidence counts describe only the returned signals.
        </span>
      {/if}
    </Notice>
  </div>

  <Panel title="Signals" caption="Fresh (<=48h) observations with >=7 distinct days in 30d; every signal states its exact evidence and sources">
    {#snippet actions()}
      <select class="input" bind:value={filter} aria-label="Filter signals by evidence class">
        <option value="all">All evidence</option>
        <option value="confirmed_observation">Confirmed observation</option>
        <option value="statistical_indicator">Statistical indicator</option>
        <option value="inferred_opportunity">Inferred opportunity</option>
      </select>
    {/snippet}
    {#if filtered.length === 0}
      <StateMessage state="empty" compact title="No signals" hint="Missing evidence produces no signal rather than a guessed one." />
    {:else}
      <div class="tsv-wrap">
        <table class="tsv-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Signal</th>
              <th>Evidence class</th>
              <th class="num">Observed</th>
              <th class="num">Reference</th>
              <th class="num">Change</th>
              <th>Evidence &amp; sources</th>
            </tr>
          </thead>
          <tbody>
            {#each filtered as s (s.id)}
              <tr>
                <td>{s.name} <span class="text-fg-faint">#{s.itemId}</span></td>
                <td><span class="chip {s.severity === 'high' ? 'chip-negative' : ''}">{kindLabel(s.kind)} · {s.severity}</span></td>
                <td>{evidenceLabel(s.evidenceClass)}</td>
                <td class="num">{s.kind === 'no_sale_streak' ? `${s.observedValue} day(s)` : money(s.observedValue)}</td>
                <td class="num">{money(s.referenceValue)}</td>
                <td class="num">{formatChangePct(s.changePct)}</td>
                <td class="text-xs text-fg-faint">{s.evidence} <span>[{s.sources.join(", ")}]</span></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </Panel>

  <div class="mt-6">
    <Notice tone="info">
      <strong>Definitions &amp; provenance.</strong>
      {#each data.disclosures as note}<span class="block">{note}</span>{/each}
    </Notice>
  </div>
{/if}
