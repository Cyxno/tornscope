<script lang="ts">
  import type { ActionItem } from "@tornscope/shared";
  import { deriveCommandCenter } from "$lib/command-center-view";
  import { dashboardNow } from "$lib/dashboard-clock.svelte";
  import Icon from "$lib/components/Icon.svelte";

  /**
   * Bulletin — the editorial attention column. Renders the top command-center
   * items as ruled notices (priority dot + sr text, never color alone).
   * Renders nothing when the feed is empty, like GoalsMini's null contract.
   */
  let { items, maxItems = 3, title = "Bulletin" }: { items: readonly ActionItem[]; maxItems?: number; title?: string } = $props();
  const feed = $derived(deriveCommandCenter(items, Math.floor(dashboardNow() / 1000)).slice(0, maxItems));
</script>

{#if feed.length > 0}
  <section aria-label="Bulletin">
    <div class="flex items-baseline justify-between gap-3 border-b-2 border-border-strong pb-1.5">
      <h2 class="kicker">{title}</h2>
      <span class="tnum text-[11px] text-fg-faint">{feed.length} item{feed.length === 1 ? "" : "s"}</span>
    </div>
    <ul class="divide-y divide-border/70">
      {#each feed as item (item.key)}
        <li class="py-2.5">
          <p class="flex items-start gap-2 text-[13.5px] font-semibold leading-snug text-fg">
            <span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full {item.tone.dot}" aria-hidden="true"></span>
            <span class="sr-only">{item.tone.label}:</span>
            <Icon name={item.icon} size={15} class="mt-0.5 shrink-0 text-rule" />
            {#if item.analyticsUrl}
              <a href={item.analyticsUrl} class="hover:text-rule">{item.title}</a>
            {:else}
              <span>{item.title}</span>
            {/if}
            {#if item.deadline}<span class="tnum ml-1 shrink-0 text-[11px] font-semibold text-warning">{item.deadline}</span>{/if}
          </p>
          <p class="mt-0.5 line-clamp-2 pl-4 text-[12.5px] leading-snug text-fg-muted">{item.explanation}</p>
        </li>
      {/each}
    </ul>
  </section>
{/if}
