<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * Expandable ledger row (v0.3): the stocks/merits accordion row —
   * full-width toggle button with aria-expanded, expanded detail region
   * below a hairline. Header and detail content stay page-owned snippets;
   * only the toggle semantics and row chrome are shared.
   */
  let {
    expanded,
    ontoggle,
    children,
    detail,
    buttonClass = "",
    detailClass = "py-4",
  }: {
    expanded: boolean;
    ontoggle: () => void;
    /** Header content (inside the toggle button). */
    children?: Snippet;
    /** Expanded detail content. */
    detail?: Snippet;
    buttonClass?: string;
    detailClass?: string;
  } = $props();
</script>

<button
  type="button"
  class="flex w-full flex-col gap-2 px-4 py-3.5 text-left transition-colors hover:bg-surface-2 sm:flex-row sm:items-center sm:gap-4 sm:px-5 {buttonClass}"
  aria-expanded={expanded}
  onclick={ontoggle}
>
  {@render children?.()}
</button>
{#if expanded}
  <div class="border-t border-border/40 bg-bg-raise/40 px-4 sm:px-5 {detailClass}">
    {@render detail?.()}
  </div>
{/if}
