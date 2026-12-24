<script lang="ts">
  import {
    BACKTEST_STRATEGIES,
    BACKTEST_WINDOWS,
    type BacktestCreatePayload,
    type BacktestRunView,
    type BacktestStrategy,
    type BacktestWindow,
  } from "@tornscope/shared";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";

  /** 2.18.3 Backtesting — deterministic simulated `backtest` runs only. */
  interface Props {
    runs: BacktestRunView[];
    selected: BacktestRunView | null;
    comparison: { runs: BacktestRunView[]; disclosures: string[] } | null;
    compareIds: string[];
    loading: boolean;
    running: boolean;
    error: string | null;
    onRun: (input: BacktestCreatePayload) => void;
    onSelect: (run: BacktestRunView) => void;
    onToggleCompare: (id: string) => void;
    onCompare: () => void;
    onClearCompare: () => void;
    onRetry?: () => void;
  }
  let {
    runs, selected, comparison, compareIds, loading, running, error,
    onRun, onSelect, onToggleCompare, onCompare, onClearCompare, onRetry,
  }: Props = $props();

  let strategy = $state<BacktestStrategy>("dip_reversion");
  let window = $state<BacktestWindow>("90d");
  let capital = $state(100_000);
  let feeBps = $state(500);
  let maxHoldingDays = $state(14);
  let entryDipPct = $state(15);
  let exitGainPct = $state(10);
  let breakoutPct = $state(10);
  let stopLossPct = $state(10);
  let takeProfitPct = $state(20);

  const money = (v: number | null | undefined): string => (v == null ? "—" : `$${v.toLocaleString("en-US")}`);
  const pct = (v: number | null | undefined): string => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);

  function submit() {
    onRun({
      strategy,
      window,
      capital,
      feeBps,
      maxHoldingDays,
      entryDipPct,
      exitGainPct,
      breakoutPct,
      stopLossPct,
      takeProfitPct,
    });
  }
</script>

<Panel title="Run a simulated backtest" caption="Deterministic, strict-no-look-ahead replay of observed catalog prices — never paper, actual or personal trades">
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <label class="text-xs">Strategy
      <select class="input mt-1" bind:value={strategy}>
        {#each BACKTEST_STRATEGIES as s (s)}<option value={s}>{s.replaceAll("_", " ")}</option>{/each}
      </select>
    </label>
    <label class="text-xs">Window
      <select class="input mt-1" bind:value={window}>
        {#each BACKTEST_WINDOWS as w (w)}<option value={w}>{w}</option>{/each}
      </select>
    </label>
    <label class="text-xs">Initial capital ($)
      <input class="input mt-1" type="number" min="1000" max="100000000" step="1000" bind:value={capital} />
    </label>
    <label class="text-xs">Fee assumption (bps, both sides)
      <input class="input mt-1" type="number" min="0" max="1000" step="50" bind:value={feeBps} />
    </label>
    <label class="text-xs">Max holding (days)
      <input class="input mt-1" type="number" min="1" max="90" bind:value={maxHoldingDays} />
    </label>
    {#if strategy === "momentum_breakout"}
      <label class="text-xs">7d breakout (%)
        <input class="input mt-1" type="number" min="1" max="200" bind:value={breakoutPct} />
      </label>
      <label class="text-xs">Stop loss (%)
        <input class="input mt-1" type="number" min="1" max="90" bind:value={stopLossPct} />
      </label>
      <label class="text-xs">Take profit (%)
        <input class="input mt-1" type="number" min="1" max="200" bind:value={takeProfitPct} />
      </label>
    {:else}
      <label class="text-xs">Entry dip vs 30d median (%)
        <input class="input mt-1" type="number" min="1" max="80" bind:value={entryDipPct} />
      </label>
      <label class="text-xs">Exit gain (%)
        <input class="input mt-1" type="number" min="1" max="200" bind:value={exitGainPct} />
      </label>
    {/if}
  </div>
  <div class="mt-3 flex flex-wrap items-center gap-3">
    <button class="btn btn-accent" onclick={submit} disabled={running}>{running ? "Simulating…" : "Run simulation"}</button>
    <span class="text-xs text-fg-faint">Torn publishes no order book, bid/ask spread or fee schedule — assumptions are explicit.</span>
  </div>
  {#if error}
    <div class="mt-3"><Notice tone="error">{error}</Notice></div>
  {/if}
</Panel>

{#if loading && runs.length === 0}
  <StateMessage state="loading" title="Loading backtest runs" />
{:else if runs.length === 0}
  <StateMessage state="empty" compact title="No runs yet" hint="Run a simulation to store a reproducible, hashed result in this profile." />
{:else}
  <div class="mt-6 grid gap-6 lg:grid-cols-3">
    <Panel title="Run history" caption="Hashed inputs & results; scoped to this profile">
      <div class="space-y-2">
        {#each runs as r (r.id)}
          <div class="rounded border border-[var(--ts-border)] p-2 text-xs">
            <div class="flex items-center justify-between gap-2">
              <button class="text-left font-medium underline-offset-2 hover:underline" onclick={() => onSelect(r)}>
                {r.strategy.replaceAll("_", " ")} · {r.window}
              </button>
              <label class="flex items-center gap-1 text-fg-faint">
                <input type="checkbox" checked={compareIds.includes(r.id)} onchange={() => onToggleCompare(r.id)} /> Compare
              </label>
            </div>
            <p class="mt-1 text-fg-faint">
              {pct(r.metrics.totalReturnPct)} · {r.metrics.trades} trade(s) · {r.metrics.completenessPct}% coverage
            </p>
          </div>
        {/each}
      </div>
      <div class="mt-3 flex gap-2">
        <button class="btn btn-sm" disabled={compareIds.length < 2 || compareIds.length > 5} onclick={onCompare}>Compare selected ({compareIds.length})</button>
        {#if compareIds.length > 0}<button class="btn btn-sm" onclick={onClearCompare}>Clear</button>{/if}
      </div>
    </Panel>

    <div class="lg:col-span-2">
      {#if selected}
        {@const m = selected.metrics}
        <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard label="Simulated return" value={pct(m.totalReturnPct)} sub={`${money(m.realizedPnl)} on ${money(m.initialCapital)}`} />
          <KpiCard label="Max drawdown" value={pct(m.maxDrawdownPct)} sub="mark-to-market peak-to-trough" />
          <KpiCard label="Trades / win rate" value={`${m.trades} / ${m.winRatePct ?? "—"}%`} sub={`avg P&L ${money(m.avgPnl)}`} />
          <KpiCard label="Buy & hold benchmark" value={pct(m.benchmark.totalReturnPct)} sub={`${m.completenessPct}% day coverage · ${m.wins} win(s)`} />
        </div>
        <div class="mt-4">
          <Notice tone="info">
            <strong>backtest only</strong> · input hash <code>{selected.inputHash.slice(0, 12)}</code> · result hash <code>{selected.resultHash.slice(0, 12)}</code>.
            {m.benchmark.note}
          </Notice>
        </div>
        <div class="mt-6 grid gap-6 lg:grid-cols-2">
          <Panel title="Equity curve" caption="Mark-to-market at observed points (as-of only)">
            {#if m.equityCurve.length === 0}
              <StateMessage state="empty" compact title="No equity points" />
            {:else}
              <div class="tsv-wrap max-h-72 overflow-y-auto">
                <table class="tsv-table">
                  <thead><tr><th>Day</th><th class="num">Equity</th><th class="num">Drawdown</th></tr></thead>
                  <tbody>
                    {#each [...m.equityCurve].reverse() as p (p.day)}
                      <tr><td>{p.day}</td><td class="num">{money(p.equity)}</td><td class="num">{pct(p.drawdownPct)}</td></tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </Panel>
          <Panel title="Trade log" caption="Simulated entries/exits at observed catalog prices with explicit flat fees">
            {#if m.tradeLog.length === 0}
              <StateMessage state="empty" compact title="No simulated trades" hint="Sparse history or strict gates can legitimately produce zero trades." />
            {:else}
              <div class="tsv-wrap max-h-72 overflow-y-auto">
                <table class="tsv-table">
                  <thead><tr><th>Item</th><th class="num">Entry</th><th class="num">Exit</th><th class="num">P&L</th><th>Reason</th></tr></thead>
                  <tbody>
                    {#each m.tradeLog as tr, i (i)}
                      <tr>
                        <td>#{tr.itemId}</td>
                        <td class="num">{money(tr.entryPrice)}</td>
                        <td class="num">{money(tr.exitPrice)}</td>
                        <td class="num {tr.pnl >= 0 ? 'text-positive' : 'text-negative'}">{money(tr.pnl)}</td>
                        <td>{tr.exitReason.replaceAll("_", " ")}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </Panel>
        </div>
        <div class="mt-6">
          <Notice tone="info"><strong>Limitations &amp; assumptions.</strong>
            {#each m.limitations as note}<span class="block">{note}</span>{/each}
          </Notice>
        </div>
      {:else}
        <StateMessage state="empty" compact title="Select a run" hint="Pick a run from the history to inspect its metrics and limitations." />
      {/if}
    </div>
  </div>
{/if}

{#if comparison}
  <div class="mt-6">
    <Panel title="Run comparison" caption="Side-by-side simulated metrics only">
      <div class="tsv-wrap">
        <table class="tsv-table">
          <thead><tr><th>Strategy</th><th>Window</th><th class="num">Return</th><th class="num">Drawdown</th><th class="num">Trades</th><th class="num">Coverage</th><th class="num">Benchmark</th></tr></thead>
          <tbody>
            {#each comparison.runs as r (r.id)}
              <tr>
                <td>{r.strategy.replaceAll("_", " ")}</td>
                <td>{r.window}</td>
                <td class="num">{pct(r.metrics.totalReturnPct)}</td>
                <td class="num">{pct(r.metrics.maxDrawdownPct)}</td>
                <td class="num">{r.metrics.trades}</td>
                <td class="num">{r.metrics.completenessPct}%</td>
                <td class="num">{pct(r.metrics.benchmark.totalReturnPct)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#each comparison.disclosures as note}<p class="mt-2 text-xs text-fg-faint">{note}</p>{/each}
    </Panel>
  </div>
{/if}
