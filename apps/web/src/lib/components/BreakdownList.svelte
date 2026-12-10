<script lang="ts">
  /**
   * Breakdown list (v0.3): label/meta/value rows with hairline dividers —
   * the energy Sources/Uses/Losses lists shared verbatim markup ×3.
   * Callers own all formatting (amounts, shares, signs); this only lays
   * out rows. `meta` is the quiet sub-line; `share` renders under value.
   */
  export interface BreakdownRow {
    key: string;
    label: string;
    meta: string;
    value: string;
    valueClass?: string;
    share?: string | null;
  }

  let { rows }: { rows: BreakdownRow[] } = $props();
</script>

<ul class="divide-y divide-border">
  {#each rows as row (row.key)}
    <li class="flex items-baseline justify-between gap-3 py-2.5">
      <div class="min-w-0">
        <p class="text-[13.5px] font-medium text-fg">{row.label}</p>
        <p class="text-[11px] text-fg-faint">{row.meta}</p>
      </div>
      <div class="shrink-0 text-right">
        <p class="tnum text-[15px] font-semibold {row.valueClass ?? 'text-fg'}">{row.value}</p>
        {#if row.share}<p class="text-[11px] text-fg-faint">{row.share}</p>{/if}
      </div>
    </li>
  {/each}
</ul>
