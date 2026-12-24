<script lang="ts">
  import {
    MARKET_WINDOWS,
    type CollectSaleHistoryResponse,
    type MarketAnomaliesResponse,
    type MarketHeatmapResponse,
    type MarketLiquidityResponse,
    type MarketTrendsResponse,
    type MarketWindow,
    type SaleCoverage,
  } from "@tornscope/shared";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";

  /**
   * 2.18.1 Market Intelligence Expansion — window-bounded sale observations
   * from Torn's Unstable /market/{id}/itemhistory endpoint. Catalog-price
   * series and sale series are kept visually and numerically separate;
   * unsupported windows, freshness and coverage are always visible.
   */
  interface Props {
    window: MarketWindow;
    coverage: SaleCoverage | null;
    heatmap: MarketHeatmapResponse | null;
    trends: MarketTrendsResponse | null;
    liquidity: MarketLiquidityResponse | null;
    anomalies: MarketAnomaliesResponse | null;
    loading: boolean;
    error: string | null;
    collecting: boolean;
    collectResult: CollectSaleHistoryResponse | null;
    collectError: string | null;
    onWindowChange?: (w: MarketWindow) => void;
    onCollect?: (itemIds: number[]) => void;
  }
  let {
    window: selWindow,
    coverage,
    heatmap,
    trends,
    liquidity,
    anomalies,
    loading,
    error,
    collecting,
    collectResult,
    collectError,
    onWindowChange,
    onCollect,
  }: Props = $props();

  let collectIds = $state("");
  const money = (v: number | null | undefined): string => (v == null ? "—" : `$${v.toLocaleString("en-US")}`);
  const pct = (v: number | null | undefined): string => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);

  function submitCollect() {
    const ids = collectIds
      .split(/[\s,]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    if (ids.length > 0) onCollect?.(ids.slice(0, 5));
  }
</script>

<div class="mt-6 flex flex-wrap items-end justify-between gap-3">
  <div>
    <label class="section-label" for="market-window">Observation window</label>
    <div class="mt-1 flex gap-1" id="market-window">
      {#each MARKET_WINDOWS as w (w)}
        <button
          class="btn btn-sm {selWindow === w ? 'btn-primary' : ''}"
          onclick={() => onWindowChange?.(w)}
          disabled={loading}
        >{w}</button>
      {/each}
    </div>
  </div>
  <div>
    <label class="section-label" for="market-collect-ids">Collect sale history (≤5 catalog IDs, opt-in)</label>
    <div class="mt-1 flex gap-2">
      <input
        id="market-collect-ids"
        class="input tnum w-56"
        type="text"
        inputmode="numeric"
        placeholder="e.g. 914, 915, 416"
        bind:value={collectIds}
        disabled={collecting}
      />
      <button class="btn btn-sm" onclick={submitCollect} disabled={collecting || !onCollect}>
        {collecting ? "Collecting…" : "Collect"}
      </button>
    </div>
  </div>
</div>

{#if coverage}
  <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
    <KpiCard label="Window status" value={coverage.supported ? "Supported" : "Unsupported"} sub={coverage.unsupportedReason ?? `${coverage.coveragePct}% calendar coverage`} />
    <KpiCard label="Observed days" value={`${coverage.distinctDays}/${selWindow}`} sub={`${coverage.saleDays} sale day(s) · ${coverage.noSaleDays} explicit no-sale day(s)`} />
    <KpiCard label="Freshness" value={coverage.freshness} sub={coverage.ageHours != null ? `latest observation ${coverage.ageHours}h ago` : "no observations yet"} />
    <KpiCard label="First / latest day" value={coverage.firstDay ?? "—"} sub={coverage.latestDay ? `→ ${coverage.latestDay} (UTC)` : "history starts at first collection"} />
  </div>

  {#if !coverage.supported}
    <div class="mt-4">
      <Notice tone="warning">
        The {selWindow} window is <strong>unsupported</strong> ({coverage.unsupportedReason}).
        {coverage.coveragePct}% of its calendar days have real observations. No prices, volumes or
        liquidity are extrapolated to fill the gap — collect sale history for your items or use a
        shorter supported window.
      </Notice>
    </div>
  {/if}
{/if}

{#if collectResult}
  <div class="mt-4">
    <Notice tone={collectResult.errors.length > 0 ? "warning" : "info"}>
      Collected {collectResult.collectedItems.length} item(s), {collectResult.observationRows} new day
      observation(s) ({collectResult.noSaleDays} explicit no-sale day(s)); {collectResult.cachedItems.length}
      cached within 24h. Torn marks <code>/market/{'{id}'}/itemhistory</code> Unstable — per-item failures
      never overwrite stored data.
      {#if collectResult.errors.length > 0}
        <ul class="mt-1 list-disc pl-4">
          {#each collectResult.errors as e (e.itemId)}<li>Item #{e.itemId}: {e.reason}</li>{/each}
        </ul>
      {/if}
    </Notice>
  </div>
{/if}
{#if collectError}
  <div class="mt-4"><Notice tone="warning">Collection failed: {collectError}</Notice></div>
{/if}
{#if error}
  <div class="mt-4"><Notice tone="warning">Could not load market expansion: {error}</Notice></div>
{/if}

<div class="mt-6 grid gap-6 lg:grid-cols-2">
  <Panel title="Category heatmap" caption="Observed sale-day density by type (not sales volume)">
    {#if loading && !heatmap}
      <StateMessage state="loading" compact title="Loading heatmap" />
    {:else if heatmap && heatmap.categories.length > 0}
      <div class="tsv-wrap">
        <table class="tsv-table">
          <thead><tr><th>Category</th><th class="num">Sale days</th><th class="num">No-sale</th><th class="num">Median sale</th><th class="num">Density</th></tr></thead>
          <tbody>
            {#each heatmap.categories as c (c.category)}
              <tr>
                <td>{c.category}<span class="text-fg-faint"> · {c.observedItemCount}/{c.itemCount} observed</span></td>
                <td class="num">{c.saleDayCount}</td>
                <td class="num">{c.noSaleDayCount}</td>
                <td class="num">{money(c.medianSalePrice)}</td>
                <td class="num">{c.activityDensityPct}%</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="mt-2 text-xs text-fg-faint">Density = observed sale days ÷ (items × window days). Missing days stay absent, never zero.</p>
    {:else}
      <StateMessage state="empty" compact title="No category evidence yet" hint="Collect itemhistory for user-relevant items to populate sale observations." />
    {/if}
  </Panel>

  <Panel title="Market trends" caption="Observed sale-price medians vs catalog-price medians (separate series)">
    {#if loading && !trends}
      <StateMessage state="loading" compact title="Loading trends" />
    {:else if trends && trends.series.length > 0}
      <div class="grid grid-cols-2 gap-3">
        <KpiCard label="Sale median change (7d vs prior 7d)" value={pct(trends.change7dSalePct)} sub="observed sale days only" />
        <KpiCard label="Catalog price change (window)" value={pct(trends.change7dCatalogPct)} sub="Torn reported market_price only" />
      </div>
      <div class="tsv-wrap mt-3">
        <table class="tsv-table">
          <thead><tr><th>Day (UTC)</th><th class="num">Sale median</th><th class="num">Catalog median</th><th class="num">Sale / no-sale</th></tr></thead>
          <tbody>
            {#each [...trends.series].reverse().slice(0, 14) as p (p.day)}
              <tr>
                <td>{p.day}</td>
                <td class="num">{money(p.medianSalePrice)}</td>
                <td class="num">{money(p.medianCatalogPrice)}</td>
                <td class="num">{p.saleDays} / {p.noSaleDays}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <StateMessage state="empty" compact title="No trend evidence yet" />
    {/if}
  </Panel>
</div>

<div class="mt-6 grid gap-6 lg:grid-cols-2">
  <Panel title="Observed liquidity" caption="Real sale days, real circulation, explicit estimated days-to-sell">
    {#if loading && !liquidity}
      <StateMessage state="loading" compact title="Loading liquidity" />
    {:else if liquidity && liquidity.items.length > 0}
      <div class="tsv-wrap">
        <table class="tsv-table">
          <thead><tr><th>Item</th><th class="num">Sale days</th><th class="num">Circulation</th><th class="num">Avg sale</th><th class="num">Est. days</th></tr></thead>
          <tbody>
            {#each liquidity.items as it (it.itemId)}
              <tr>
                <td>{it.name}<span class="text-fg-faint"> · {it.tier}</span></td>
                <td class="num">{it.saleDays} <span class="text-fg-faint">/ {it.noSaleDays} none</span></td>
                <td class="num">{it.circulationObserved ?? "—"}</td>
                <td class="num">{money(it.avgSalePrice)}</td>
                <td class="num" title={it.basis}>{it.inferredDaysToSell ?? "—"}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="mt-2 text-xs text-fg-faint">Est. days-to-sell = observed days ÷ sale days — an estimate from historical observation density, not a predicted fill time.</p>
    {:else}
      <StateMessage state="empty" compact title="No liquidity observations yet" />
    {/if}
  </Panel>

  <Panel title="Anomalies & misleading prices" caption="Catalog-price divergence, sale-price outliers and circulation changes">
    {#if loading && !anomalies}
      <StateMessage state="loading" compact title="Loading anomalies" />
    {:else if anomalies && anomalies.anomalies.length > 0}
      <div class="space-y-2">
        {#each anomalies.anomalies.slice(0, 12) as a (a.itemId + '-' + a.kind + '-' + a.observedValue)}
          <div class="rounded border border-[var(--ts-border)] p-2 text-xs">
            <p class="font-medium">
              {a.name} · {a.kind.replaceAll("_", " ")}
              {#if a.misleadingCatalogPrice}<span class="chip chip-negative">misleading catalog price</span>{/if}
              <span class="chip">{a.severity}</span>
            </p>
            <p class="text-fg-faint">{a.evidence}</p>
          </div>
        {/each}
      </div>
    {:else}
      <StateMessage state="empty" compact title="No anomalies detected" hint="Requires real sale observations; nothing is inferred from catalog price alone." />
    {/if}
  </Panel>
</div>

{#if heatmap}
  <div class="mt-6">
    <Notice tone="info">
      <strong>Definitions &amp; provenance.</strong>
      {#each heatmap.disclosures as note}
        <span class="block">{note}</span>
      {/each}
    </Notice>
  </div>
{/if}
