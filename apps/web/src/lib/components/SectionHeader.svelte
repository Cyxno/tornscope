<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * Section header (v0.3): the one "label + quiet link" row that pages
   * hand-copied per section (Overview alone had six). Title is a
   * `.section-label` heading; `children` renders badges/meta beside it;
   * `href`/`linkLabel` render the standard right-aligned text link;
   * `actions` overrides/adds right-side controls.
   */
  let {
    title,
    index,
    href,
    linkLabel,
    children,
    actions,
    class: cls = "",
  }: {
    title: string;
    /** Optional accent step number ("1", "2"…) before the title (Economy lenses). */
    index?: string;
    href?: string;
    linkLabel?: string;
    children?: Snippet;
    actions?: Snippet;
    class?: string;
  } = $props();
</script>

<div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 {cls}">
  <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
    <h2 class="font-display text-[20px] font-medium leading-tight tracking-tight text-fg">{#if index}<span class="mr-2.5 text-[17px] italic text-rule">{index}</span>{/if}{title}</h2>
    {@render children?.()}
  </div>
  {#if actions}
    <div class="flex max-w-full min-w-0 flex-wrap items-center gap-3">{@render actions()}</div>
  {:else if href && linkLabel}
    <a {href} class="text-link shrink-0 text-xs font-medium">{linkLabel}</a>
  {/if}
</div>
