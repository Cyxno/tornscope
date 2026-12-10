<script lang="ts">
  import type { Snippet } from "svelte";
  import * as td from "$lib/time-display.svelte.js";

  /**
   * Coverage banner (v0.3): the "Tracking since …" tile crimes/combat share
   * verbatim. Lead sentence is composed by the caller (semantics differ per
   * dataset: stored raw logs vs attacks record).
   */
  let { since, children }: { since: number; children?: Snippet } = $props();
</script>

<p class="rounded-tile border border-border bg-surface px-5 py-3 text-xs text-fg-muted">
  <span class="font-medium text-fg">Tracking since {td.displayDate(since)}</span>
  — {@render children?.()}
</p>
