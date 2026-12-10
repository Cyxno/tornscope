<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * EditorialFigure — a chart presented as a printed analytical figure:
   * double rule, small-caps figure label right-aligned source line, the
   * chart, then a serif-italic caption. Used by ThenNowFigure and page
   * charts that deserve the full figure treatment.
   */
  let {
    label,
    caption,
    source,
    children,
  }: { label?: string; caption?: string; source?: string; children?: Snippet } = $props();
</script>

<figure class="min-w-0">
  <div class="rule-double flex items-baseline justify-between gap-3 pt-2.5">
    {#if label}<p class="kicker">{label}</p>{/if}
    {#if source}<p class="text-[10px] font-medium uppercase tracking-[0.14em] text-fg-faint">{source}</p>{/if}
  </div>
  {@render children?.()}
  {#if caption}
    <figcaption class="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-border pt-2">
      <span class="fig-caption max-w-3xl">{caption}</span>
    </figcaption>
  {/if}
</figure>
