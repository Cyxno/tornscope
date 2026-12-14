<script lang="ts">
  import type { MarketOverviewResponse } from "@tornscope/shared";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";

  /**
   * 2.15.2 Market Overview — global coverage + catalog-wide 7d movers +
   * top gated signals. All figures are server-computed from recorded
   * snapshots; this component only renders them. Thin history is stated
   * plainly instead of implying a mature market-wide signal set.
   */
  interface Props {
    data: MarketOverviewResponse | null;
    loading: boolean;
    error: string | null;
    onRetry?: () => void;
  }
  let { data, loading, error, onRetry }: Props = $props();

  const money = (v: number | null | undefined): string => (v == null ? "—" : `$${v.toLocaleString("en-US")}`);
  const pct = (v: number | null | undefined): string => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);
  // AUD-02: this caption states the server's per-mover gate verbatim
  // (priced, ≤48h fresh, ≥7 distinct days in the exact 30d window).
  const moverCaption = "Priced · fresh ≤48h · ≥7 distinct days in 30d · ≥2 observations in 7d";
</script>

{#if loading && !data}
  <StateMessage state="loading" title="Loading market overview" />
{:else if error && !data}
  <StateMessage state="error" title="Could not load market overview" hint={error} action={onRetry ? { label: "Retry", run: onRetry } : undefined} />
{:else if data}
  <div class="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
    <KpiCard label="Catalog priced" value={`${data.coverage.catalogPriced}`} sub={`of ${data.coverage.catalogTotal} items · today’s catalog`} />
    <KpiCard label="Items with ≥7-day history" value={`${data.coverage.itemsWith7DistinctDays}`} sub="distinct snapshot days (30d)" />
    <KpiCard label="Items with ≥14-day history" value={`${data.coverage.itemsWith14DistinctDays}`} sub="distinct snapshot days (30d)" />
    <KpiCard
      label="Snapshot history"
      value={`${data.coverage.distinctSnapshotDays}d`}
      sub={data.coverage.lastObservedDay ? `${data.coverage.firstObservedDay ?? "?"} → ${data.coverage.lastObservedDay}` : "no observations yet"}
    />
  </div>

  {#if data.coverage.itemsWith7DistinctDays === 0}
    <div class="mt-4">
      <Notice tone="warning">
        Price history is still building: no item has 7 distinct observation days yet, so movers and
        opportunity scores stay unavailable until daily observations accumulate. Nothing is estimated in the meantime.
      </Notice>
    </div>
  {/if}

  <div class="mt-6 grid gap-6 lg:grid-cols-2">
    <Panel title="Biggest 7-day movers" caption={moverCaption}>
      {#if data.topMovers7d.length === 0}
        <StateMessage state="empty" compact title="No movers yet" hint="Movers appear once priced items have ≥7 distinct days in 30d, a fresh (≤48h) observation and ≥2 observations in 7d." />
      {:else}
        <div class="tsv-wrap">
          <table class="tsv-table">
            <thead><tr><th>Item</th><th class="num">Price</th><th class="num">7d change</th><th class="num">Obs</th></tr></thead>
            <tbody>
              {#each data.topMovers7d as m (m.itemId)}
                <tr>
                  <td>{m.name ?? `#${m.itemId}`}</td>
                  <td class="num">{money(m.currentPrice)}</td>
                  <td class="num"><span class={m.change7dPct >= 0 ? "chip chip-positive" : "chip chip-negative"}>{pct(m.change7dPct)}</span></td>
                  <td class="num">{m.points7d}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
      {#if data.moversTruncated}
        <div class="mt-3">
          <Notice tone="warning">
            Mover candidate scan truncated at {data.moverCandidateLimit} items (lowest item IDs first) — a
            bigger mover beyond the cap may be missing from this list.
          </Notice>
        </div>
      {/if}
    </Panel>

    <Panel title="Strongest signals now" caption="Top gated opportunities (30d median reference)">
      {#if data.topSignals.length === 0}
        <StateMessage state="empty" compact title="No gated signals" hint="Items need ≥7 distinct days and a fresh observation to be scored." />
      {:else}
        <div class="tsv-wrap">
          <table class="tsv-table">
            <thead><tr><th>Item</th><th class="num">Score</th><th class="num">Deviation</th><th>Confidence</th></tr></thead>
            <tbody>
              {#each data.topSignals as s (s.itemId)}
                <tr>
                  <td>{s.name ?? `#${s.itemId}`}</td>
                  <td class="num">{s.opportunityScore}{#if s.scoreCap < 100} <span class="chip" title="Score capped by limited 30d history coverage">capped at {s.scoreCap}</span>{/if}</td>
                  <td class="num">{pct(s.deviationPct)}</td>
                  <td>{s.dataConfidence} · {s.liquidityTier}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Panel>
  </div>
{/if}
