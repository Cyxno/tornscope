<script lang="ts">
  /**
   * Progress bar (v0.3): the one thin data bar. Replaces the hand-rolled
   * `h-1.5 overflow-hidden rounded-full bg-surface-2` + inner-width divs
   * (money consumption/conversion bars) and the education/merits CSS bars.
   * `value` is a percentage (callers own the scaling math, as before);
   * `fillClass` carries tone (bg-accent/60, bg-negative/70, …).
   */
  let {
    value,
    fillClass = "bg-accent/60",
    fillStyle = "",
    height = "h-1.5",
    class: cls = "",
  }: {
    value: number;
    fillClass?: string;
    /** Optional inline style for data-driven colors (palette hexes). */
    fillStyle?: string;
    height?: string;
    class?: string;
  } = $props();
</script>

<div class="{height} overflow-hidden rounded-full bg-surface-2 {cls}" aria-hidden="true">
  <div class="h-full rounded-full {fillClass}" style="width: {Math.max(0, Math.min(100, value))}%; {fillStyle}"></div>
</div>
