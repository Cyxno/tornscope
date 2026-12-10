# Then & Now — implementation

Component: `apps/web/src/lib/components/editorial/ThenNowFigure.svelte`
Used on: **Overview** (Fig. 1, below the headline) and **Progression**
(below the total-battlestats headline). Nowhere else.

## Construction
One ECharts instance, two aligned grids sharing a category axis:
- Upper grid: net worth (accent line + gradient area, peak/low pins).
- Lower grid: total battlestats (battlestat-identity defense blue).
- `axisPointer.link: xAxisIndex "all"` + axis tooltip, so hovering one
  moment reads both series (`{date} · Net worth $X · Total battlestats Y`,
  dual display/Torn-zone timestamps via the shared tooltip helpers).

## Honesty rules (as implemented)
- **Bucketing:** each series is reduced to Torn-day buckets using the
  **last real observation** in the day (wealth snapshots; hourly battlestat
  observations). The axis is the union of days present in either series.
- **No interpolation:** a day with no observation is `null`; ECharts breaks
  the line there. Sparse early history shows as points (`showSymbol` < 40 days).
- **Coverage stated:** the caption names each series’ observed window
  (“Wealth observed … · Battlestats observed … (each day shows its last)”)
  and the no-causation note (“alignment implies a shared timeline, never causation”).
- **Degradation:** if one series is unavailable/short, the figure renders the
  other alone and the caption says the missing history has no line rather
  than an estimate. If both are missing, an honest empty note renders.
- **Range:** follows the page’s global date range (and Compare-independent);
  fetched additively (Overview: alongside the dashboard load; Progression: a
  parallel dashboard fetch for the wealth series, settled-gated so ranges
  never mix mid-flight). Failures degrade to single-series, never fake data.

## Mobile
Same single chart, shorter height (pages pass 420 desktop; grids compress
vertically at 390px with the shared date labels on the lower axis only).
Verified at 390px: no overflow, both series legible, tooltip on touch-drag
via the shared Chart wrapper.
