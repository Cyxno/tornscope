<script lang="ts">
  import { formatMoneyCompact, formatNumberCompact } from "@tornscope/shared";
  import Chart from "$lib/components/Chart.svelte";
  import EditorialFigure from "./EditorialFigure.svelte";
  import { C, ct, AXIS_LABEL, AXIS_LINE, SPLIT_LINE, TOOLTIP, LEGEND, MOTION, tealArea, dayLabel } from "$lib/charts";
  import { displayDateTime, alternateTimeTooltip, displayDate } from "$lib/time-display.svelte.js";

  /**
   * Then & Now (2.13 signature figure) — net-worth development and total
   * battlestat development on ONE shared date axis, drawn as two aligned
   * grids in a single chart so the axisPointer/tooltip link both series at
   * the same moment. Honesty rules: points are bucketed by Torn day using
   * the LAST real observation in each day; days without an observation are
   * null (the line breaks — nothing is interpolated); differing coverage
   * between the two series is stated in the caption.
   */
  interface Pt { t: number; total: number | null }
  let {
    wealth,
    battle,
    height = 420,
    figureLabel = "Then & Now",
  }: {
    wealth: Array<{ t: number; total: number }> | null;
    battle: Pt[] | null;
    height?: number;
    figureLabel?: string;
  } = $props();

  const DAY = 86400;
  function bucketLast(points: Array<{ t: number; total: number | null }>): Map<number, number> {
    const m = new Map<number, number>();
    for (const p of points) {
      if (p.total === null) continue;
      m.set(Math.floor(p.t / DAY), p.total); // later points overwrite: last observation of the day
    }
    return m;
  }

  const model = $derived.by(() => {
    const w = bucketLast(wealth ?? []);
    const b = bucketLast(battle ?? []);
    const keys = [...new Set([...w.keys(), ...b.keys()])].sort((x, y) => x - y);
    return {
      keys,
      labels: keys.map((k) => dayLabel(k * DAY)),
      times: keys.map((k) => k * DAY),
      wealthData: keys.map((k) => w.get(k) ?? null),
      battleData: keys.map((k) => b.get(k) ?? null),
      hasWealth: w.size >= 2,
      hasBattle: b.size >= 2,
      wealthFrom: wealth && wealth.length > 0 ? wealth[0]!.t : null,
      wealthTo: wealth && wealth.length > 0 ? wealth[wealth.length - 1]!.t : null,
      battleFrom: battle && battle.length > 0 ? Math.min(...battle.map((p) => p.t)) : null,
      battleTo: battle && battle.length > 0 ? Math.max(...battle.map((p) => p.t)) : null,
    };
  });

  function fmt(v: unknown, name: string): string {
    if (typeof v !== "number") return "—";
    return name === "Net worth" ? formatMoneyCompact(v) : formatNumberCompact(v);
  }

  const option = $derived.by(() => {
    if (!model.hasWealth && !model.hasBattle) return null;
    const both = model.hasWealth && model.hasBattle;
    const battleColor = ct().battlestats.defense;
    const tooltip = {
      ...TOOLTIP,
      trigger: "axis" as const,
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as Array<{ dataIndex?: number; marker?: string; seriesName?: string; value?: unknown }>;
        const ts = list[0]?.dataIndex !== undefined ? model.times[list[0].dataIndex] : undefined;
        if (ts === undefined) return "";
        const alt = alternateTimeTooltip(ts);
        const head = `${displayDateTime(ts)}${alt ? `<span style="opacity:.65"> · ${alt}</span>` : ""}`;
        const rows = list
          .filter((p) => p.value !== null && p.value !== undefined)
          .map((p) => `${p.marker ?? ""} ${p.seriesName ?? ""} <b>${fmt(p.value, p.seriesName ?? "")}</b>`)
          .join("<br/>");
        return rows ? `${head}<br/>${rows}` : head;
      },
    };
    const xBase = { type: "category" as const, data: model.labels, boundaryGap: false, axisTick: { show: false } };
    if (!both) {
      // Single-series fallback: one honest chart, caption carries the gap note.
      const onlyWealth = model.hasWealth;
      return {
        ...MOTION,
        tooltip,
        legend: { ...LEGEND, top: 0, left: 0, right: undefined, data: [onlyWealth ? "Net worth" : "Total battlestats"] },
        grid: { left: 8, right: 34, top: 30, bottom: 4, containLabel: true },
        xAxis: { ...xBase, axisLabel: { ...AXIS_LABEL, hideOverlap: true }, axisLine: AXIS_LINE },
        yAxis: onlyWealth
          ? { type: "value" as const, scale: true, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatMoneyCompact(v) }, splitLine: SPLIT_LINE, axisLine: { show: false } }
          : { type: "value" as const, scale: true, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatNumberCompact(v) }, splitLine: SPLIT_LINE, axisLine: { show: false } },
        series: [{
          name: onlyWealth ? "Net worth" : "Total battlestats",
          type: "line" as const,
          data: onlyWealth ? model.wealthData : model.battleData,
          showSymbol: model.keys.length < 40,
          smooth: 0.25,
          lineStyle: { color: onlyWealth ? C.accent : battleColor, width: 2.5 },
          itemStyle: { color: onlyWealth ? C.accent : battleColor },
          ...(onlyWealth ? { areaStyle: tealArea() } : {}),
        }],
      };
    }
    return {
      ...MOTION,
      tooltip,
      legend: { ...LEGEND, top: 0, left: 0, right: undefined, data: ["Net worth", "Total battlestats"] },
      grid: [
        { left: 8, right: 34, top: 30, height: "48%", containLabel: true },
        { left: 8, right: 34, top: "68%", height: "22%", containLabel: true },
      ],
      xAxis: [
        { ...xBase, gridIndex: 0, axisLabel: { show: false }, axisLine: AXIS_LINE },
        { ...xBase, gridIndex: 1, axisLabel: { ...AXIS_LABEL, hideOverlap: true }, axisLine: AXIS_LINE },
      ],
      yAxis: [
        { type: "value" as const, scale: true, gridIndex: 0, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatMoneyCompact(v) }, splitLine: SPLIT_LINE, axisLine: { show: false } },
        { type: "value" as const, scale: true, gridIndex: 1, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatNumberCompact(v) }, splitLine: SPLIT_LINE, axisLine: { show: false } },
      ],
      series: [
        {
          name: "Net worth", type: "line" as const, xAxisIndex: 0, yAxisIndex: 0,
          data: model.wealthData, showSymbol: model.keys.length < 40, smooth: 0.25,
          lineStyle: { color: C.accent, width: 2.5 }, itemStyle: { color: C.accent }, areaStyle: tealArea(),
          markPoint: {
            symbol: "circle", symbolSize: 8,
            itemStyle: { color: C.accent, borderColor: C.tooltipBg, borderWidth: 2 },
            label: { fontSize: 10.5, fontWeight: 600, color: C.label, formatter: (p: { value?: unknown }) => (typeof p.value === "number" ? formatMoneyCompact(p.value) : "") },
            emphasis: { disabled: true },
            data: [
              { type: "max", name: "High", label: { position: "top", offset: [0, -4] } },
              { type: "min", name: "Low", label: { position: "bottom", offset: [0, 4] } },
            ],
          },
        },
        {
          name: "Total battlestats", type: "line" as const, xAxisIndex: 1, yAxisIndex: 1,
          data: model.battleData, showSymbol: model.keys.length < 40, smooth: 0.25,
          lineStyle: { color: battleColor, width: 2 }, itemStyle: { color: battleColor },
        },
      ],
    };
  });

  const caption = $derived.by(() => {
    const parts: string[] = [];
    // Only claim an observed window for a series that actually renders
    // (≥2 day-buckets); a single-bucket range falls through to the
    // honest "no line is drawn" notes below instead of contradicting them.
    if (model.hasWealth && model.wealthFrom !== null) parts.push(`Wealth observed ${displayDate(model.wealthFrom)}${model.wealthTo !== null && model.wealthTo !== model.wealthFrom ? ` → ${displayDate(model.wealthTo)}` : ""}`);
    if (model.hasBattle && model.battleFrom !== null) parts.push(`Battlestats observed ${displayDate(model.battleFrom)}${model.battleTo !== null && model.battleTo !== model.battleFrom ? ` → ${displayDate(model.battleTo)}` : ""} (hourly Torn observations; each day shows its last)`);
    if (!model.hasBattle) parts.push("No character history in this range yet — no line is drawn rather than estimated");
    if (!model.hasWealth) parts.push("No wealth snapshots in this range yet — no line is drawn rather than estimated");
    return parts.join(" · ") + ". Gaps are hours without observations — the lines break rather than interpolate, and alignment implies a shared timeline, never causation.";
  });
</script>

<EditorialFigure label={figureLabel} caption={caption} source="Official Torn snapshots · hourly stat observations">
  {#if option}
    <Chart {option} {height} />
  {:else}
    <div class="flex h-44 items-center justify-center text-center text-[13px] text-fg-faint">
      No observations in this range yet — history appears as the worker runs.
    </div>
  {/if}
</EditorialFigure>
