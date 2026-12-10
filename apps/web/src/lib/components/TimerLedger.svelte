<script lang="ts">
  import type { BankStatus, EducationStatus } from "@tornscope/shared";
  import type { LiveItem } from "$lib/live-now";
  import { ledgerDetail, readyText, scopeLinkFor, timerLabel } from "$lib/live-today";
  import Icon from "./Icon.svelte";

  /**
   * TimerLedger — the compact cooldown center (Today redesign).
   * One ruled ledger row per timer (drug / booster / medical / OC /
   * education / bank): Torn.com label link on the left, optional TornScope
   * detail link, countdown/READY on the right. Ready states are chips
   * (bank maturity warns — it is the collect action); a row with neither
   * countdown nor ready state shows its honest state text (e.g.
   * "Requires Limited", "None active") or "Unavailable" — never blank.
   * Rows are ~44px, replacing the old py-3.5 editorial timer list.
   */
  let {
    items,
    bank,
    education,
  }: {
    items: LiveItem[];
    bank: BankStatus;
    education: EducationStatus;
  } = $props();
</script>

{#if items.length > 0}
  <div data-testid="timer-ledger">
    {#each items as item (item.key)}
      {@const detail = ledgerDetail(item, bank, education)}
      {@const scope = scopeLinkFor(item)}
      <div class="flex items-center gap-2.5 border-b border-border py-2 last:border-0 sm:gap-3">
        <div class="min-w-0 flex-1">
          <a
            href={item.tornUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${item.tornLabel} on Torn.com (opens in a new tab)`}
            class="flex items-center gap-1 text-[13px] font-medium text-fg transition-colors hover:text-accent"
          >
            <span class="truncate">{timerLabel(item.label)}</span>
            <Icon name="external" size={10} class="shrink-0 text-fg-faint" />
          </a>
          {#if detail}
            <p class="truncate text-[11px] text-fg-faint" title={detail}>{detail}</p>
          {/if}
        </div>
        {#if scope}
          <a href={scope.href} class="shrink-0 text-[11px] font-medium text-fg-faint transition-colors hover:text-accent">
            {scope.label}<span aria-hidden="true"> →</span>
          </a>
        {/if}
        <span class="shrink-0 text-right">
          {#if item.ready}
            <span class="chip {item.key === 'bank' ? 'chip-warning' : 'chip-positive'}">{readyText(item)}</span>
          {:else if item.relative}
            <span class="flex items-baseline gap-1.5">
              {#if item.absolute}<span class="tnum hidden text-[11px] text-fg-faint md:inline">at {item.absolute}</span>{/if}
              <span class="serif-num text-[15px] font-semibold leading-none text-fg">{item.relative}</span>
            </span>
          {:else}
            <span class="text-[12px] text-fg-faint">{item.state ?? "Unavailable"}</span>
          {/if}
        </span>
      </div>
    {/each}
  </div>
{/if}
