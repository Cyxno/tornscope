<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  /**
   * Disclosure (v0.3): the one styled native <details>. Replaces the
   * hand-copied details/summary blocks (money ×3, progression happy jumps,
   * EconomySimple cash details). Same shell as the money copies; the ▾
   * text glyph becomes the shared chevron icon.
   */
  let {
    title,
    children,
    summaryRight,
    testId,
    class: cls = "",
  }: {
    title: string;
    children?: Snippet;
    /** Optional right-aligned summary content (e.g. a spend figure). */
    summaryRight?: Snippet;
    /** Optional data-testid passthrough (source-pinned tests). */
    testId?: string;
    class?: string;
  } = $props();
</script>

<details data-testid={testId} class="group rounded-tile border border-border bg-surface px-5 py-3 {cls}">
  <summary
    class="flex cursor-pointer items-center justify-between gap-3 text-xs font-medium text-fg-muted transition-colors hover:text-fg [&::-webkit-details-marker]:hidden"
  >
    <span class="min-w-0">{title}</span>
    <span class="flex shrink-0 items-center gap-2">
      {@render summaryRight?.()}
      <Icon name="chevron-down" size={14} class="shrink-0 transition-transform group-open:rotate-180" />
    </span>
  </summary>
  <div class="mt-2.5 border-t border-border pt-2.5 text-xs leading-relaxed text-fg-muted">
    {@render children?.()}
  </div>
</details>
