<script lang="ts">
  import { onMount } from "svelte";
  import type { TodayResponse } from "@tornscope/shared";
  import { endpoints } from "$lib/api";
  import { deriveLiveBoard } from "$lib/live-now";
  import { dashboardNow, setDashboardClockOffset } from "$lib/dashboard-clock.svelte";
  import { plausibleClockOffsetMs } from "$lib/live";
  import { displayTime } from "$lib/time-display.svelte.js";

  /**
   * Live status strip (2.13 editorial shell) — replaces the cockpit's
   * dominance on Overview with a persistent slim strip under the masthead:
   * bars + ready timers at a glance on every route, sticky while reading.
   * Data behavior: fetch of /today on mount, then a 60s poll (server
   * SWR/single-flight and the Overview's own cache-first flow are
   * untouched). AUD-51 (G-5): the strip previously fetched once and froze
   * for the whole SPA session. Polls pause while the tab is hidden and
   * resume immediately on return; overlapping loads are skipped. The
   * strip hides itself silently if the payload is unavailable.
   * The server-clock offset is applied exactly as the Overview does
   * (plausible-offset guard, stale payloads ignored) so countdowns agree.
   */
  const POLL_MS = 60_000;

  let today = $state<TodayResponse | null>(null);
  let loadInFlight = false;

  async function loadStrip(): Promise<void> {
    if (loadInFlight) return;
    loadInFlight = true;
    try {
      const res = await endpoints.today();
      today = res;
      if (res.stale !== true) {
        const offset = plausibleClockOffsetMs(res.fetchedAt, Date.now());
        if (offset !== null) setDashboardClockOffset(offset);
      }
    } catch {
      // unavailable live data: no strip, no error surface
    } finally {
      loadInFlight = false;
    }
  }

  onMount(() => {
    void loadStrip();
    const poll = setInterval(() => {
      if (!document.hidden) void loadStrip();
    }, POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void loadStrip();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  const board = $derived(deriveLiveBoard(today, null, dashboardNow(), displayTime));
  const readyTimers = $derived(board.timers.filter((t) => t.ready));
  const shownTimers = $derived(board.timers.filter((t) => !t.ready).slice(0, 3));
</script>

{#if today && (board.bars.length > 0 || board.timers.length > 0)}
  <div class="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur-sm">
    <!-- 2.13.3: below lg the strip is the familiar swipeable single row
         (overflow-x-auto, scrollbar hidden — unchanged touch behaviour).
         At lg+ the content (bars + ready pills + timers + Live link)
         exceeds the capped container, so it WRAPS instead: every item
         stays reachable with no hidden clipping and no scroll hunting.
         Row gap stays tight (gap-y-1) so the sticky strip grows by at
         most one slim row, and only when content actually overflows. -->
    <div class="no-scrollbar mx-auto flex max-w-7xl items-center gap-4 overflow-x-auto px-4 py-1.5 sm:px-6 lg:flex-wrap lg:overflow-visible lg:gap-y-1" aria-label="Live status">
      <span class="kicker shrink-0">Live</span>
      {#each board.bars as bar (bar.key)}
        <span class="flex shrink-0 items-center gap-2 text-[11.5px]">
          <span class="font-semibold uppercase tracking-wide text-fg-muted">{bar.label}</span>
          <span class="tnum font-bold text-fg">{bar.state}</span>
          <span class="hidden h-1.5 w-7 overflow-hidden rounded-full bg-surface-3 sm:block" aria-hidden="true">
            <span class="block h-full rounded-full bg-accent" style="width: {Math.max(0, Math.min(100, bar.pct ?? 0))}%"></span>
          </span>
          {#if bar.relative}<span class="tnum hidden text-fg-faint xl:inline">{bar.relative}</span>{/if}
        </span>
      {/each}
      {#each readyTimers as t (t.key + t.label)}
        <span class="shrink-0 rounded-full border border-positive/40 bg-positive/10 px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide text-positive">{t.label.replace(/ cooldown$/i, "")} ready</span>
      {/each}
      {#each shownTimers as t (t.key + t.label)}
        <span class="flex shrink-0 items-baseline gap-1.5 text-[11.5px] text-fg-muted">
          <span class="truncate">{t.label}</span><span class="tnum font-semibold text-fg">{t.relative ?? ""}</span>
        </span>
      {/each}
      <a href="/today" class="text-link ml-auto shrink-0 text-[11px] font-semibold">Live →</a>
    </div>
  </div>
{/if}

<style>
  .no-scrollbar { scrollbar-width: none; }
  .no-scrollbar::-webkit-scrollbar { display: none; }
</style>
