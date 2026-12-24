<script lang="ts">
  import type { IntelligenceDashboard, OpportunityIntelligenceView } from "@tornscope/shared";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";

  /**
   * 2.18.0 Trading Intelligence Dashboard — one overview over the same
   * gated observation scan used by Deal Finder. Every figure is computed
   * server-side; this component only renders provenance, quality and the
   * itemised score explanation. Unknowns render "—", never 0.
   */
  interface Props {
    data: IntelligenceDashboard | null;
    loading: boolean;
    error: string | null;
    onRetry?: () => void;
    onInspectItem?: (itemId: number) => void;
  }
  let { data, loading, error, onRetry, onInspectItem }: Props = $props();

  const money = (v: number | null | undefined): string => (v == null ? "—" : `$${v.toLocaleString("en-US")}`);
  const pct = (v: number | null | undefined): string => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);
  const qualityLabel: Record<string, string> = { high: "High", medium: "Medium", low: "Low", insufficient: "Insufficient" };
</script>

{#if loading && !data}
  <StateMessage state="loading" title="Loading trading intelligence" />
{:else if error && !data}
  <StateMessage state="error" title="Could not load trading intelligence" hint={error} action={onRetry ? { label: "Retry", run: onRetry } : undefined} />
{:else if data}
  <div class="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
    <KpiCard label="Gated opportunities" value={`${data.disclosures.gatedOpportunityCount}`} sub={`of ${data.disclosures.catalogPricedCount} priced catalog items`} />
    <KpiCard label="Observed 7d drops" value={`${data.marketActivity.itemsWithSharpDrop7d}`} sub={`${data.marketActivity.itemsWithSharpRise7d} sharp rises · median ${pct(data.marketActivity.medianChange7dPct)}`} />
    <KpiCard label="Fresh observations" value={`${data.marketActivity.freshObservationCount}`} sub="gated items observed within 24h" />
    <KpiCard label="Portfolio overlap" value={`${data.portfolioExposure.overlappingPositions}`} sub={`of ${data.portfolioExposure.totalHeldPositions} held positions in gated opportunities`} />
  </div>

  <div class="mt-4">
    <Notice tone="info">
      {data.feeAssumptionNote} Every opportunity is a theoretical estimate from observed prices — never a guaranteed sale price, volume or probability of profit.
    </Notice>
  </div>

  {#if data.disclosures.gatedOpportunityCount === 0}
    <div class="mt-4">
      <StateMessage
        state="empty"
        title="No gated opportunities yet"
        hint="An item needs a current catalog price, ≥7 distinct observation days in 30 days and a latest observation no older than 48 hours. Empty is the honest result while history builds."
      />
    </div>
  {/if}

  <div class="mt-6 grid gap-6 lg:grid-cols-2">
    {#each [
      { title: "Best explainable score", caption: "2.18.0 factor score · coverage/quality capped", rows: data.topByScore, value: (v: OpportunityIntelligenceView) => `${v.intelligence.score ?? "—"}` },
      { title: "Best potential ROI", caption: "Theoretical net / capital required · sale price assumption on each row", rows: data.topByRoi, value: (v: OpportunityIntelligenceView) => pct(v.intelligence.economics?.roiPct) },
      { title: "Highest potential net profit", caption: "Theoretical net at 1 unit · sale fee assumption stated above", rows: data.topByNetProfit, value: (v: OpportunityIntelligenceView) => money(v.intelligence.economics?.netProfit) },
    ] as board (board.title)}
      <Panel title={board.title} caption={board.caption}>
        {#if board.rows.length === 0}
          <StateMessage state="empty" compact title="Nothing to show" />
        {:else}
          <div class="tsv-wrap">
            <table class="tsv-table">
              <thead><tr><th>Item</th><th class="num">Buy</th><th class="num">Expected sell</th><th class="num">{board.title.includes("score") ? "Score" : board.title.includes("ROI") ? "ROI" : "Net"}</th><th class="num">Quality</th></tr></thead>
              <tbody>
                {#each board.rows as row (row.itemId)}
                  <tr>
                    <td>
                      {#if onInspectItem}
                        <button class="link-btn" onclick={() => onInspectItem?.(row.itemId)}>{row.name ?? `#${row.itemId}`}</button>
                      {:else}
                        {row.name ?? `#${row.itemId}`}
                      {/if}
                    </td>
                    <td class="num">{money(row.currentPrice)}</td>
                    <td class="num">{money(row.intelligence.economics?.expectedSellPrice)}</td>
                    <td class="num">{board.value(row)}</td>
                    <td class="num">{qualityLabel[row.intelligence.dataQuality] ?? row.intelligence.dataQuality}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </Panel>
    {/each}
  </div>

  <div class="mt-6 grid gap-6 lg:grid-cols-2">
    <Panel title="Watchlist opportunities" caption="Active watchlist items that pass the same hard gates">
      {#if data.watchlistOpportunities.length === 0}
        <StateMessage state="empty" compact title="No watchlist opportunities" hint="Items on your active watchlist appear here once they pass the observation gates." />
      {:else}
        <div class="tsv-wrap">
          <table class="tsv-table">
            <thead><tr><th>Item</th><th class="num">Score</th><th class="num">Deviation</th><th class="num">Target</th></tr></thead>
            <tbody>
              {#each data.watchlistOpportunities as row (row.itemId)}
                <tr>
                  <td>{row.name ?? `#${row.itemId}`}</td>
                  <td class="num">{row.intelligence.score ?? "—"}</td>
                  <td class="num">{pct(row.deviationPct)}</td>
                  <td class="num">{row.targetMatches ? "Matched" : "—"}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Panel>

    <Panel title="Your exposure & price targets" caption="Existing journal positions and enabled targets — informational only">
      <dl class="grid grid-cols-2 gap-3 text-sm">
        <div><dt class="muted">Enabled targets</dt><dd class="font-semibold">{data.targetSummary.enabled}</dd></div>
        <div><dt class="muted">Satisfied now</dt><dd class="font-semibold">{data.targetSummary.satisfiedNow}</dd></div>
        <div><dt class="muted">Overlapping invested</dt><dd class="font-semibold">{money(data.portfolioExposure.overlappingInvested)}</dd></div>
        <div><dt class="muted">Overlapping est. value</dt><dd class="font-semibold">{money(data.portfolioExposure.overlappingMarketValue)}</dd></div>
      </dl>
      <p class="muted mt-3 text-xs">
        Valuation coverage: {data.portfolioExposure.valuedOverlappingPositions} of {data.portfolioExposure.overlappingPositions} overlapping positions priced.
        Unknown cost basis stays unknown; no transaction is ever executed by this view.
      </p>
    </Panel>
  </div>

  <div class="mt-6">
    <Panel title="Score transparency & data disclosures" caption="Quality distribution and the exact assumptions behind these figures">
      <p class="text-sm">
        Data quality: high <strong>{data.disclosures.byDataQuality.high}</strong> · medium <strong>{data.disclosures.byDataQuality.medium}</strong>
        · low <strong>{data.disclosures.byDataQuality.low}</strong>
        {#if data.disclosures.staleOrThinExcluded}<span class="muted"> · thin/stale items excluded from opportunity lists</span>{/if}
      </p>
      <ul class="mt-3 list-disc space-y-1 pl-5 text-xs muted">
        {#each data.disclosures.notes as note (note)}<li>{note}</li>{/each}
      </ul>
      {#if data.topByScore[0]}
        {@const top = data.topByScore[0]}
        <details class="mt-4 rounded border border-[var(--ts-border)] p-3 text-xs">
          <summary class="cursor-pointer font-semibold">Factor breakdown for {top.name ?? `#${top.itemId}`} (cap {top.intelligence.scoreCap})</summary>
          <ul class="mt-2 space-y-1">
            {#each top.intelligence.factors as factor (factor.key)}
              <li><strong>{factor.label}</strong>: {factor.points}/{factor.max} — {factor.evidence}</li>
            {/each}
          </ul>
          <p class="muted mt-2">Liquidity: {top.intelligence.liquidityEvidence.tier} · {top.intelligence.liquidityEvidence.basis}</p>
          <p class="muted">Freshness: {top.intelligence.freshness.status} · quality reasons: {top.intelligence.qualityReasons.join(", ") || "none"}</p>
        </details>
      {/if}
    </Panel>
  </div>
{/if}
