<script lang="ts">
  import type { TradingPricePoint } from "@tornscope/shared";
  import Chart from "$lib/components/Chart.svelte";
  import { C, GRID, MOTION, axisTimeTooltip, dayLabel, moneyTooltipValue, moneyValueAxis, tealArea, timeAxis } from "$lib/charts";

  /**
   * Observed market-price history (2.14.1). Points are actual TornScope
   * observations of Torn's reported market price — missing days are simply
   * absent (never drawn as zero), and the axis carries only observed days.
   * Built with the shared charts.ts language so Paper/Ink themes, accent
   * and motion preferences apply exactly like every other chart.
   */
  let { points, height = 260 }: { points: TradingPricePoint[]; height?: number } = $props();

  const option = $derived.by(() => {
    if (points.length === 0) return null;
    return {
      ...MOTION,
      tooltip: axisTimeTooltip(
        points.map((p) => p.t),
        moneyTooltipValue()
      ),
      grid: { ...GRID, top: 20 },
      xAxis: timeAxis(points.map((p) => dayLabel(p.t))),
      yAxis: moneyValueAxis(),
      series: [
        {
          name: "Observed market price",
          type: "line",
          data: points.map((p) => p.price),
          showSymbol: points.length < 40,
          smooth: 0.2,
          lineStyle: { color: C.accentStrong, width: 2 },
          areaStyle: tealArea(),
        },
      ],
    };
  });
</script>

{#if option}
  <Chart {option} {height} />
{/if}
