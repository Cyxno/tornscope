<script lang="ts">
  /**
   * Generic pill segmented control (v0.3). Replaces the per-page re-copies of
   * the segmented pattern (SegmentedDateRange original, goals-page copy,
   * Overview mode pill, education pills). Segments mode: every option is a
   * toggle button with aria-pressed (the semantics SegmentedDateRange
   * lacked). `activeTone="accent"` keeps the Overview mode pill's look;
   * default inverts (fg on bg) like the date-range control.
   */
  type Option<V extends string> = { value: V; label: string; title?: string; count?: number };

  let {
    options,
    value,
    onchange,
    ariaLabel,
    activeTone = "invert",
    class: cls = "",
  }: {
    options: Option<string>[];
    value: string;
    onchange: (value: string) => void;
    ariaLabel: string;
    activeTone?: "invert" | "accent";
    class?: string;
  } = $props();

  function activeClass(v: string): string {
    if (value !== v) return "text-fg-muted hover:text-fg";
    return activeTone === "accent" ? "bg-accent-strong font-semibold text-bg" : "bg-fg font-semibold text-bg";
  }
</script>

<div
  class="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-border-strong/70 bg-surface-2 p-1 shadow-panel {cls}"
  role="group"
  aria-label={ariaLabel}
>
  {#each options as opt (opt.value)}
    <button
      type="button"
      class="rounded-[4px] px-3 py-1 text-xs font-medium transition-colors {activeClass(opt.value)}"
      aria-pressed={value === opt.value}
      title={opt.title}
      onclick={() => onchange(opt.value)}
    >
      {opt.label}
      {#if opt.count !== undefined}
        <span class="tnum text-fg-faint">{opt.count}</span>
      {/if}
    </button>
  {/each}
</div>
