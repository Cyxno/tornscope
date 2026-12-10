<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * EditorialSection — a ruled newspaper section: gold kicker, serif
   * headline, optional italic lede, then composed content. Pages use it
   * where a section deserves the full treatment; denser pages keep using
   * SectionHeader + Panel (restyled globally) to avoid forcing one shape.
   */
  let {
    kicker,
    title,
    lede,
    actions,
    children,
    class: cls = "",
  }: {
    kicker?: string;
    title: string;
    lede?: string;
    actions?: Snippet;
    children?: Snippet;
    class?: string;
  } = $props();
</script>

<section class="min-w-0 {cls}">
  <div class="rule-double flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pt-3">
    <div class="min-w-0">
      {#if kicker}<p class="kicker">{kicker}</p>{/if}
      <h2 class="font-display mt-1 text-[24px] font-medium leading-tight tracking-tight text-fg sm:text-[28px]">{title}</h2>
    </div>
    {#if actions}<div class="flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
  </div>
  {#if lede}<p class="fig-caption mt-2 max-w-3xl text-[14px]">{lede}</p>{/if}
  <div class="mt-4">{@render children?.()}</div>
</section>
