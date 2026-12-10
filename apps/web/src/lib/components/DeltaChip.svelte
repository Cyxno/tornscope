<script lang="ts">
  import type { NumericComparisonDto } from "@tornscope/shared";
  import { deltaChipView } from "$lib/compare-view";

  /**
   * Period-over-period delta chip (B-03). Renders nothing while compare
   * mode is off (comparison undefined); renders a muted em-dash when the
   * backend could not prove the comparison — never a fabricated zero.
   */
  let {
    comparison,
    format = "money",
    baselineLabel,
  }: {
    comparison?: NumericComparisonDto | null;
    format?: "money" | "number";
    baselineLabel?: string;
  } = $props();

  const view = $derived(deltaChipView(comparison, format, baselineLabel));
  const toneClass = {
    positive: "text-positive",
    negative: "text-negative",
    neutral: "text-fg-faint",
  } as const;
</script>

{#if view}
  <span class="tnum inline-flex items-baseline text-xs font-medium {toneClass[view.tone]}" title={view.title}>
    {view.text}
  </span>
{/if}
