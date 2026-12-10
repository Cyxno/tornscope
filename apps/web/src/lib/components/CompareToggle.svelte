<script lang="ts">
  import { comparePrev, setComparePrev } from "$lib/state.svelte";

  /**
   * Compare-mode switch (B-03), mounted beside SegmentedDateRange on the
   * Overview / Economy / Progression pages. Session-only state (never
   * persisted): pages refetch with ?compare=prev while on.
   */
  const enabled = $derived(comparePrev.enabled);
</script>

<button
  type="button"
  role="switch"
  aria-checked={enabled}
  title="Compare the selected period with the previous period (same duration, or the previous calendar month/year for calendar presets)"
  onclick={() => setComparePrev(!enabled)}
  class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors {enabled
    ? 'border-accent bg-accent-strong text-bg'
    : 'border-border bg-surface text-fg-muted hover:text-fg'}"
>
  <span aria-hidden="true">{enabled ? "◉" : "○"}</span>
  Compare
</button>
