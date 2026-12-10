<script lang="ts">
  import type { LiveItem } from "$lib/live-now";
  import { resourceTileView } from "$lib/live-today";
  import Icon from "./Icon.svelte";

  /**
   * ResourceBars — the compact resource dashboard (Today redesign).
   * Four tiles (Energy/Nerve/Happy/Life) in one horizontal group on
   * desktop, a readable 2×2 grid on mobile. Each tile is the same Torn.com
   * link the old ruled row carried (gym / crimes / items); values come
   * from the canonical board item untouched — current/max incl. stacking,
   * fill derived current/max at render time, countdown only while the
   * board has a real one ("Full" at cap, "—" when regen is unknown).
   */
  let { bars, unavailable = false }: { bars: LiveItem[]; unavailable?: boolean } = $props();

  const tiles = $derived(bars.map(resourceTileView));
</script>

{#if tiles.length > 0}
  <div class="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3" data-testid="resource-bars">
    {#each tiles as tile (tile.key)}
      <a
        href={tile.tornUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${tile.tornLabel} on Torn.com (opens in a new tab)`}
        class="group min-w-0 border border-border bg-surface px-3 py-2.5 transition-colors hover:border-border-strong"
      >
        <span class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-semibold uppercase tracking-[0.12em] text-fg-muted group-hover:text-accent">{tile.label}</span>
          <Icon name="external" size={10} class="shrink-0 text-fg-faint" />
        </span>
        <span class="mt-1 flex items-baseline gap-1.5">
          <span class="serif-num truncate text-[19px] font-medium leading-none text-fg">{tile.valueText}</span>
          <span class="tnum shrink-0 text-[11px] text-fg-faint">{tile.pctText}</span>
        </span>
        <span
          class="mt-2 block h-1.5 overflow-hidden rounded-full bg-surface-3"
          role="progressbar"
          aria-label={tile.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(tile.pct)}
        >
          <span
            class="block h-full rounded-full {tile.ready ? 'bg-positive' : 'bg-accent'}"
            style={`width:${tile.pct}%`}
          ></span>
        </span>
        <span class="mt-1.5 flex items-baseline justify-between gap-2">
          <span
            class="tnum truncate text-[12px] font-medium {tile.ready
              ? 'text-positive'
              : tile.stacked
                ? 'text-accent'
                : tile.countdownText === '—'
                  ? 'text-fg-faint'
                  : 'text-accent'}"
            title={tile.countdownText}
          >
            {tile.countdownText}
          </span>
          {#if tile.absolute}
            <span class="tnum shrink-0 text-[11px] text-fg-faint">at {tile.absolute}</span>
          {/if}
        </span>
      </a>
    {/each}
  </div>
  {#if unavailable}
    <p class="mt-2 text-[12px] text-fg-faint">Some bars unavailable — this needs a Minimal access API key.</p>
  {/if}
{:else if unavailable}
  <p class="text-[13px] text-fg-faint">Bars unavailable — this needs a Minimal access API key.</p>
{/if}
