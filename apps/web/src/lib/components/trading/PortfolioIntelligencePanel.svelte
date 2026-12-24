<script lang="ts">
  import {
    PORTFOLIO_INTELLIGENCE_WINDOWS,
    type PortfolioIntelligenceResponse,
    type PortfolioIntelligenceWindow,
  } from "@tornscope/shared";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";

  /**
   * 2.18.2 Portfolio Intelligence — journal-authoritative performance,
   * capital allocation, investment analysis and informational risk flags.
   * All figures are computed server-side from the same replay as Portfolio.
   */
  interface Props {
    data: PortfolioIntelligenceResponse | null;
    window: PortfolioIntelligenceWindow;
    loading: boolean;
    error: string | null;
    onWindowChange?: (w: PortfolioIntelligenceWindow) => void;
    onRetry?: () => void;
  }
  let { data, window: selWindow, loading, error, onWindowChange, onRetry }: Props = $props();

  const money = (v: number | null | undefined): string => (v == null ? "—" : `$${v.toLocaleString("en-US")}`);
  const pct = (v: number | null | undefined): string => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);
</script>

<div class="mt-6 flex flex-wrap items-end justify-between gap-3">
  <div>
    <label class="section-label" for="pi-window">Intelligence window</label>
    <div class="mt-1 flex gap-1" id="pi-window">
      {#each PORTFOLIO_INTELLIGENCE_WINDOWS as w (w)}
        <button class="btn btn-sm {selWindow === w ? 'btn-primary' : ''}" onclick={() => onWindowChange?.(w)} disabled={loading}>{w}</button>
      {/each}
    </div>
  </div>
  <span class="text-xs text-fg-faint">Journal-authoritative · strict no look-ahead · market valuations estimated</span>
</div>

{#if loading && !data}
  <StateMessage state="loading" title="Loading portfolio intelligence" />
{:else if error && !data}
  <StateMessage state="error" title="Could not load portfolio intelligence" hint={error} action={onRetry ? { label: "Retry", run: onRetry } : undefined} />
{:else if data}
  <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
    <KpiCard label="Invested (known basis)" value={money(data.performance.investedCost)} sub={`${data.performance.unknownBasisPositions} position(s) with unknown basis`} />
    <KpiCard label="Market value ~" value={money(data.performance.marketValue)} sub={`${data.performance.pricedPositions} priced · ${data.performance.unpricedPositions} unpriced`} />
    <KpiCard label="Realized / unrealized" value={`${money(data.performance.realizedPnl)} / ${money(data.performance.unrealizedPnl)}`} sub={data.performance.realizedPnlComplete ? "realized complete" : "realized incomplete (unknown basis)"} />
    <KpiCard label="Total return / ROI" value={money(data.performance.totalReturn)} sub={`${pct(data.performance.roiPct)} · avg held ${data.performance.averageHoldingDays ?? "—"}d`} />
  </div>

  <div class="mt-4">
    <Notice tone="info">
      Journal cash <strong>{money(data.allocation.cashBalance)}</strong>
      {data.allocation.cashComplete ? "(known cash flows)" : "(incomplete — unknown cash amount or priced buy/sell unit price)"} ·
      concentration HHI <strong>{data.allocation.hhi ?? "—"}</strong>
      {#if data.allocation.valuationBasis}({data.allocation.valuationBasis === "cost_basis" ? "cost-basis basis" : "market-value basis"}){/if} ·
      {data.investmentAnalysis.opportunityCost.statement}
    </Notice>
  </div>

  {#if data.truncation?.transactions.truncated || data.truncation?.priceSnapshots.truncated}
    <div class="mt-4">
      <Notice tone="warning">
        {#if data.truncation.transactions.truncated}
          <span class="block">
            Transaction journal truncated: retained the newest {data.truncation.transactions.returned} entries within the
            {data.truncation.transactions.limit}-entry limit ({data.truncation.transactions.order}). Earlier cash, equity and holding
            history is incomplete, and acquisition dates are unavailable.
          </span>
        {/if}
        {#if data.truncation.priceSnapshots.truncated}
          <span class="block">
            Price snapshot history truncated: retained {data.truncation.priceSnapshots.returned} rows under a water-filled fair
            per-item budget (base {data.truncation.priceSnapshots.perItemLimit}, up to {data.truncation.priceSnapshots.maxPerItemLimit} rows/item;
            {data.truncation.priceSnapshots.limit} total limit; {data.truncation.priceSnapshots.order}, observedAt ≤ as-of).
            Historical equity, allocation and coverage are partial, not complete.
          </span>
        {/if}
      </Notice>
    </div>
  {/if}

  <div class="mt-6 grid gap-6 lg:grid-cols-2">
    <Panel title="Capital allocation" caption={data.allocation.valuationComplete ? `Current exposure on a consistent ${data.allocation.valuationBasis === "cost_basis" ? "known cost-basis" : "estimated market-value"} basis` : "Current exposure — shares unavailable with incomplete valuation"}>
      {#if data.allocation.categories.length === 0}
        <StateMessage state="empty" compact title="No allocations yet" />
      {:else}
        <div class="tsv-wrap">
          <table class="tsv-table">
            <thead><tr><th>Category</th><th class="num">Positions</th><th class="num">Invested</th><th class="num">Value ~</th><th class="num">Share</th></tr></thead>
            <tbody>
              {#each data.allocation.categories as c (c.category)}
                <tr>
                  <td>{c.category}</td>
                  <td class="num">{c.positionCount}</td>
                  <td class="num">{money(c.invested)}</td>
                  <td class="num">{money(c.marketValue)}</td>
                  <td class="num">{pct(c.sharePct)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
      {#if data.allocation.allocationChanges.length > 0}
        <p class="mt-2 text-xs text-fg-faint">
          Historical checkpoints: {data.allocation.allocationChanges.length} as-of point(s). Historical category attribution is unavailable (Torn has no daily historical item categories); today's labels are never backfilled onto past days.
        </p>
      {/if}
    </Panel>

    <Panel title="Performance & equity curve" caption="As-of replays from journal + observed prices only (coverage disclosed)">
      {#if data.performance.equityCurve.length === 0}
        <StateMessage state="empty" compact title="No checkpoints yet" />
      {:else}
        <div class="tsv-wrap">
          <table class="tsv-table">
            <thead><tr><th>Day</th><th class="num">Invested</th><th class="num">Value ~</th><th class="num">Cash</th><th class="num">Coverage</th></tr></thead>
            <tbody>
              {#each [...data.performance.equityCurve].reverse().slice(0, 14) as p (p.day)}
                <tr>
                  <td>{p.day}</td>
                  <td class="num">{money(p.investedCost)}</td>
                  <td class="num">{money(p.marketValue)}</td>
                  <td class="num">{money(p.cashBalance)}</td>
                  <td class="num">{p.coveragePct}%</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Panel>
  </div>

  <div class="mt-6 grid gap-6 lg:grid-cols-2">
    <Panel title="Investment analysis" caption="Best / worst / underperformers / long-held (estimated, not advice)">
      <div class="space-y-3 text-xs">
        {#each [
          { title: "Best performers", rows: data.investmentAnalysis.bestPerformers },
          { title: "Worst performers", rows: data.investmentAnalysis.worstPerformers },
          { title: "Long-held", rows: data.investmentAnalysis.longHeld },
        ] as group (group.title)}
          <div>
            <p class="section-label">{group.title}</p>
            {#if group.rows.length === 0}
              <p class="text-fg-faint">None with sufficient evidence</p>
            {:else}
              <ul class="mt-1 space-y-1">
                {#each group.rows as r (r.itemId)}
                  <li>{r.name} · unrealized {pct(r.unrealizedPct)} · total {pct(r.totalRoiPct)} · held {r.holdingDays ?? "—"}d</li>
                {/each}
              </ul>
            {/if}
          </div>
        {/each}
      </div>
    </Panel>

    <Panel title="Informational risk flags" caption="Concentration, thin observed liquidity, large losses, unknown basis, stale valuation">
      {#if data.riskFlags.length === 0}
        <StateMessage state="empty" compact title="No risk flags" hint="Flags require journal positions and observed evidence; absence is not a guarantee." />
      {:else}
        <div class="space-y-2">
          {#each data.riskFlags.slice(0, 12) as f, i (i)}
            <div class="rounded border border-[var(--ts-border)] p-2 text-xs">
              <span class="chip {f.severity === 'high' ? 'chip-negative' : ''}">{f.kind.replaceAll("_", " ")} · {f.severity}</span>
              <p class="mt-1 text-fg-faint">{f.evidence}</p>
            </div>
          {/each}
        </div>
      {/if}
    </Panel>
  </div>

  <div class="mt-6">
    <Notice tone="info">
      <strong>Definitions &amp; provenance.</strong>
      {#each data.disclosures as note}<span class="block">{note}</span>{/each}
    </Notice>
  </div>
{/if}
