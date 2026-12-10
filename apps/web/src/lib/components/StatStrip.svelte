<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * KPI strip layout (v0.3): the responsive grid every hand-rolled
   * `<dl class="grid-cols-2 md:grid-cols-N">` strip converged on, with the
   * mobile rule fixed — one column below 420px (never a cramped fixed
   * 2/3/4-col row), two up to xl, then the page's column count.
   * Children are KpiCard/Stat cells; the strip only arranges them.
   */
  let {
    children,
    cols = 4,
    class: cls = "",
  }: { children?: Snippet; cols?: 3 | 4 | 5 | 6; class?: string } = $props();

  const xlCols = { 3: "xl:grid-cols-3", 4: "xl:grid-cols-4", 5: "xl:grid-cols-5", 6: "xl:grid-cols-6" } as const;
</script>

<div class="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 {xlCols[cols]} {cls}">
  {@render children?.()}
</div>
