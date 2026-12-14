<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import {
    remainingSeconds,
    TORN_URLS,
    type FactionOcRow,
    type LiveBar,
    type TodayResponse,
  } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { me } from "$lib/state.svelte";
  import { formatDateInZone, greetingForHour } from "$lib/reltime";
  import * as td from "$lib/time-display.svelte.js";
  import { plausibleClockOffsetMs } from "$lib/live";
  import { deriveLiveBoard } from "$lib/live-now";
  import { flightProgressPct, ledgerTimersFor } from "$lib/live-today";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import Countdown from "$lib/components/Countdown.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import DailySummary from "$lib/components/DailySummary.svelte";
  import WeeklySummary from "$lib/components/WeeklySummary.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import ProgressBar from "$lib/components/ProgressBar.svelte";
  import ResourceBars from "$lib/components/ResourceBars.svelte";
  import TimerLedger from "$lib/components/TimerLedger.svelte";

  /**
   * Today — live account status (compact dashboard redesign).
   * The backend returns absolute timestamps once per cache window; everything
   * on this page counts down locally against server-skew-corrected time.
   * Polling pauses while the tab is hidden and refreshes on return.
   *
   * Layout (mobile-first): slim masthead → priority notices → resource
   * tiles (2×2 on mobile, 4-across on desktop) → cooldown-center ledger
   * beside travel/upcoming → the preserved daily/weekly account record.
   * All state decisions come from the ONE canonical derivation
   * (deriveLiveBoard, shared with Overview); $lib/live-today only projects
   * and orders. The OC row uses the Overview's existing faction-OC fetch
   * (best-effort: a failed fetch renders an honest "Unavailable" row).
   */

  const POLL_MS = 45_000;

  let data = $state<TodayResponse | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let error = $state<string | null>(null);

  // Participating organized crimes (same best-effort fetch the Overview
  // cockpit uses). Kept across polls once loaded; a transient failure after
  // a success never blanks a known OC row.
  let ocs = $state<FactionOcRow[] | null>(null);
  let ocsState = $state<"pending" | "loaded" | "failed">("pending");

  let nowMs = $state(Date.now());
  let offsetMs = $state(0); // server clock minus client clock

  const timeZone = $derived(me.data?.timezone || "UTC");
  const serverNowMs = $derived(nowMs + offsetMs);

  let staleRecheck: ReturnType<typeof setTimeout> | null = null;

  // E-02/H4: ?week=YYYY-MM-DD (Torn-UTC Monday) swaps the daily recap for
  // the weekly summary. Read reactively from $app/state so SSR and the
  // client's first render agree (no hydration mismatch on cold load /
  // producer deep links) and back/forward navigation updates the view.
  // The API validates the key and owns week semantics.
  const weekParam = $derived(page.url.searchParams.get("week") ?? "");

  // AUD-51 (G-5): poll (45s) + visibility reload + 4s stale recheck +
  // manual refresh must never run concurrently — overlapping loads are
  // coalesced into one follow-up run instead of racing last-finisher.
  let loadInFlight = false;
  let loadAgain = false;

  async function load() {
    if (loadInFlight) {
      loadAgain = true;
      return;
    }
    loadInFlight = true;
    refreshing = true;
    try {
      data = await endpoints.today();
      // Impossible skew is a corrupt stamp, not a reading (2.6.2): keep the
      // previous offset rather than pointing serverNowMs at a broken clock.
      const offset = plausibleClockOffsetMs(data.fetchedAt, Date.now());
      if (offset !== null) offsetMs = offset;
      error = null;
      // Best-effort OC participation (existing endpoint, Overview pattern):
      // never blocks or errors the live payload; failure before the first
      // success marks the OC ledger row honestly unavailable.
      void endpoints
        .factionOcs({ preset: "30d" })
        .then((res) => {
          ocs = res.ocs.filter((o) => o.myParticipation && o.state === "active");
          ocsState = "loaded";
        })
        .catch(() => {
          if (ocsState !== "loaded") ocsState = "failed";
        });
      // Stale-while-revalidate: the server answered instantly from the
      // persisted last-known copy and is refreshing upstream right now —
      // pick up the fresh payload shortly instead of waiting a full poll.
      if (data.stale) {
        if (staleRecheck) clearTimeout(staleRecheck);
        staleRecheck = setTimeout(() => void load(), 4_000);
      }
    } catch (err) {
      error = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      loading = false;
      refreshing = false;
      loadInFlight = false;
      if (loadAgain) {
        loadAgain = false;
        void load();
      }
    }
  }

  onMount(() => {
    void load();
    const ticker = setInterval(() => (nowMs = Date.now()), 1000);
    let poll: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (poll === null) poll = setInterval(() => void load(), POLL_MS);
    };
    const stopPolling = () => {
      if (poll !== null) {
        clearInterval(poll);
        poll = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) stopPolling();
      else {
        void load();
        startPolling();
      }
    };
    startPolling();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(ticker);
      stopPolling();
      if (staleRecheck) clearTimeout(staleRecheck);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  /* ------------------------------------------------------------------ */
  /* Derived presentation helpers                                        */
  /* ------------------------------------------------------------------ */

  // Greeting follows the DISPLAY zone (the clock the user sees), computed
  // from the skew-corrected server time; never the host/UTC clock.
  const greeting = $derived(greetingForHour(td.displayHour(serverNowMs)));

  const statusLine = $derived.by(() => {
    if (!data) return "";
    const s = data.player.status;
    const state = s.description || s.details || s.state;
    return [state, data.player.level !== null ? `Level ${data.player.level}` : null].filter(Boolean).join(" · ");
  });

  const bars = $derived.by(() => {
    if (!data) return [];
    return [data.bars.energy, data.bars.nerve, data.bars.happy, data.bars.life] as Array<LiveBar | null>;
  });

  // Live board: the ONE canonical derivation shared with the Overview
  // (deriveLiveBoard → barFullDisplay / cooldownDisplay / barFillPct
  // inside $lib/live-now): identical payload + clock ⇒ identical state on
  // both pages (2.6.2 invariant). current < max is NEVER Full — a cached
  // "full" regenState or an expired fullAt on a stale snapshot renders
  // with no invented timer, and stacking keeps its real numbers.
  const liveBoard = $derived(deriveLiveBoard(data, ocs, serverNowMs, td.displayTime));
  // Cooldown-center ledger: board timers in fixed logical order (drugs,
  // booster, medical, OC, education, bank) + honest synthesized rows for
  // states the board omits (null cooldown, none/unavailable bank or
  // education, failed OC fetch). Hospital/jail stay priority notices and
  // travel keeps its own panel below — neither is ledger material.
  const ledgerTimers = $derived(data ? ledgerTimersFor(data, liveBoard, ocsState) : []);
  // The board silently omits unavailable bars; keep the page's honest note
  // for a key that cannot read bars at all (Minimal access).
  const barsUnavailable = $derived(bars.some((b) => b === null));

  // Masthead kicker: the display-zone day heading (same computed heading the
  // Timeline ledger uses), dated in the profile timezone — the zone
  // DailySummary's masthead resolves its date in.
  const displayHeading = $derived(td.displayDayHeading(Math.floor(serverNowMs / 1000)));
  const profileToday = $derived(formatDateInZone(Math.floor(serverNowMs / 1000), timeZone));

  const travel = $derived(data?.travel ?? null);
  const travelHeadline = $derived.by(() => {
    if (!travel) return "—";
    if (travel.state === "traveling") return travel.direction === "returning" ? "Returning home" : (travel.country ?? "Traveling");
    if (travel.state === "abroad") return travel.country ?? "Abroad";
    if (travel.state === "home") return "At home";
    return "Unavailable";
  });
  const travelSub = $derived.by(() => {
    if (!travel) return "";
    if (travel.state === "traveling") {
      return travel.direction === "returning" ? `Flying home from ${travel.country ?? "abroad"}` : `Flying to ${travel.country ?? "destination"}`;
    }
    if (travel.state === "abroad") return `Staying in ${travel.country ?? "abroad"}`;
    if (travel.state === "home") return "No flight in progress";
    return travel.requiredAccess ? `Requires ${travel.requiredAccess} API access` : "Live travel data unavailable";
  });

  const flightProgress = $derived(flightProgressPct(travel, Math.floor(serverNowMs / 1000)));

  const bank = $derived(data?.bank ?? null);
  const education = $derived(data?.education ?? null);

  const upcoming = $derived(data?.upcoming ?? []);

  const severityDot: Record<string, string> = {
    info: "bg-fg-faint",
    success: "bg-positive",
    warning: "bg-warning",
    critical: "bg-negative",
  };

  // NOTE: while the served payload is stale, this label is suppressed: the
  // clock it reads is anchored to the payload's own fetch time, so a stale
  // copy would forever claim "Updated just now" next to the stale chip.
  const updatedAgo = $derived.by(() => {
    if (!data) return "";
    const diff = Math.max(0, Math.floor((serverNowMs - data.fetchedAt) / 1000));
    if (diff < 5) return "just now";
    if (diff < 60) return `${diff}s ago`;
    return `${Math.floor(diff / 60)}m ago`;
  });

  /**
   * Torn links come from the shared, audited TORN_URLS registry (travel.php
   * is dead — the hub is page.php?sid=travel). Board rows carry their own
   * registry destinations from deriveLiveBoard (Energy -> Gym, Nerve ->
   * Crimes, cooldowns -> items), guarded there exactly as on the Overview.
   */
  const TORN_TRAVEL_LINK = TORN_URLS.travel;
</script>

<svelte:head><title>Live · TornScope</title></svelte:head>

<div class="space-y-5 lg:space-y-6">
  <!-- Compact live masthead: gold kicker date, one-line greeting + status,
       sync state + refresh on the right. Readable in one glance; the full
       day record keeps its own dated masthead below. -->
  <header class="rule-double pt-3">
    <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div class="min-w-0">
        <p class="kicker" title={`${profileToday} · ${timeZone}`}>Today · {displayHeading}</p>
        <h1 class="font-display mt-1 text-[24px] font-medium leading-[1.08] tracking-[-0.01em] text-fg sm:text-[30px]">{greeting}{data?.player.name ? `, ${data.player.name}` : ""}.</h1>
        {#if statusLine}<p class="mt-0.5 text-[13px] text-fg-muted">{statusLine}</p>{/if}
      </div>
      <div class="flex items-center gap-3">
        {#if data && !data.stale}
          <span class="hidden text-xs text-fg-faint sm:inline">Updated {updatedAgo}</span>
        {/if}
        {#if data?.stale}
          <span class="chip chip-warning chip-xs" title="Showing your last known live status while a fresh Torn refresh runs in the background.">stale — refreshing</span>
        {/if}
        <button class="btn btn-sm" onclick={() => void load()} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
    </div>
  </header>

  {#if loading && !data}
    <StateMessage state="loading" />
  {:else if error && !data}
    <StateMessage
      state="error"
      title="Could not load live status"
      hint={me.data?.isDemo ? "Live status needs a real Torn API key — the demo dataset only contains historical data. Connect your key in Settings to go live." : error}
      action={{ label: "Retry", run: () => void load() }}
    />
  {:else if data}
    <!-- Hospital / jail: highest priority notices -->
    {#if data.hospital || data.jail}
      <div class="space-y-2">
        {#each [data.hospital, data.jail] as notice, i (i)}
          {#if notice}
            <Notice tone={notice.kind === "hospital" ? "error" : "warning"}>
              <span class="flex flex-wrap items-center gap-x-5 gap-y-1">
                <span class="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] {notice.kind === 'hospital' ? 'text-negative' : 'text-warning'}">
                  <span class="h-1.5 w-1.5 rounded-full {notice.kind === 'hospital' ? 'bg-negative' : 'bg-warning'} live-dot"></span>
                  {notice.kind}
                </span>
                <span class="tnum text-sm font-semibold text-fg">
                  {#if notice.releasedAt !== null}
                    Released in <Countdown seconds={remainingSeconds(serverNowMs, notice.releasedAt)} style="compact" />
                  {:else}
                    Held indefinitely
                  {/if}
                </span>
                {#if notice.reason}
                  <span class="text-xs text-fg-muted">{notice.reason}</span>
                {/if}
                {#if notice.releasedAt !== null}
                  <span class="tnum text-xs text-fg-faint" title={td.alternateTimeTooltip(notice.releasedAt)}>at {td.displayDateTime(notice.releasedAt)}</span>
                {/if}
              </span>
            </Notice>
          {/if}
        {/each}
      </div>
    {/if}

    <!-- Resources: compact tiles, 2×2 on mobile / 4-across on desktop -->
    <section aria-label="Live resources">
      <div class="rule-gold flex items-baseline justify-between gap-3 pt-2.5">
        <h2 class="kicker">Live state — resources</h2>
        <span class="text-[11px] text-fg-faint">full-recovery countdowns</span>
      </div>
      <div class="mt-2.5">
        <ResourceBars bars={liveBoard.bars} unavailable={barsUnavailable} />
      </div>
    </section>

    <!-- Cooldown center + travel/attention rail. Mobile stacks resources →
         cooldowns → travel → upcoming; desktop puts travel/upcoming in a
         contextual right rail beside the ledger. -->
    <div class="grid items-start gap-x-8 gap-y-6 lg:grid-cols-5">
      <section class="min-w-0 lg:col-span-3" aria-label="Cooldown center">
        <div class="rule-gold flex items-baseline justify-between gap-3 pt-2.5">
          <h2 class="kicker">Cooldown center</h2>
          <span class="text-[11px] text-fg-faint">every timer on your account clock</span>
        </div>
        <div class="mt-1.5">
          {#if bank && education}
            <TimerLedger items={ledgerTimers} {bank} {education} />
          {/if}
        </div>
      </section>

      <div class="min-w-0 space-y-6 lg:col-span-2">
        <!-- Travel: compact status band (page-computed headline, sub and
             flight progress kept verbatim — bindings unchanged). -->
        <section aria-label="Travel">
          <div class="rule-gold flex items-center justify-between gap-2 pt-2.5">
            <h2 class="kicker">Travel</h2>
            <span class="flex items-center gap-3 text-[11px]">
              <a class="text-fg-faint transition-colors hover:text-accent" href="/travel">History →</a>
              <a class="flex items-center gap-1 text-fg-faint transition-colors hover:text-accent" href={TORN_TRAVEL_LINK} target="_blank" rel="noopener noreferrer">Torn <Icon name="external" size={11} /></a>
            </span>
          </div>
          <div class="mt-2">
            {#if travel?.state === "traveling" && travel.landsAt !== null}
              <div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <p class="font-display text-[21px] font-medium leading-tight text-fg">{travelHeadline}</p>
                <span class="text-[12px] text-fg-muted">{travel.direction === "returning" ? "home in" : "landing in"}</span>
                <span class="serif-num text-[20px] font-semibold leading-none text-accent">
                  <Countdown seconds={remainingSeconds(serverNowMs, travel.landsAt)} style="clock" />
                </span>
              </div>
              <p class="mt-0.5 text-[12.5px] text-fg-muted">{travelSub}</p>
              {#if flightProgress === null}
                <p class="tnum mt-0.5 text-[12px] text-fg-faint" title={td.alternateTimeTooltip(travel.landsAt)}>at {td.displayDateTime(travel.landsAt)}</p>
              {:else}
                <ProgressBar class="mt-2 !bg-surface-3" height="h-1" fillClass="bg-accent/70" value={flightProgress} />
                <div class="mt-1 flex justify-between text-[11px] text-fg-faint">
                  <span title={td.alternateTimeTooltip(travel.departedAt ?? undefined)}>{travel.departedAt !== null ? td.displayDateTime(travel.departedAt) : ""}</span>
                  {#if travel.durationSeconds}
                    <span>flight {Math.round(travel.durationSeconds / 60)}m</span>
                  {/if}
                  <span title={td.alternateTimeTooltip(travel.landsAt ?? undefined)}>{td.displayDateTime(travel.landsAt)}</span>
                </div>
              {/if}
            {:else}
              <p class="flex flex-wrap items-baseline gap-x-2.5">
                <span class="font-display text-[19px] font-medium text-fg">{travelHeadline}</span>
                <span class="text-[12.5px] text-fg-muted">{travelSub}</span>
              </p>
              {#if travel?.state === "unavailable"}
                <p class="mt-1 text-[12.5px] text-warning">{travel.unavailableReason ?? "Live travel data is unavailable."}</p>
              {/if}
            {/if}
          </div>
        </section>

        <!-- Upcoming: one merged chronological list -->
        <section aria-label="Upcoming">
          <div class="rule-gold flex items-baseline justify-between gap-2 pt-2.5">
            <h2 class="kicker">Upcoming</h2>
            <span class="text-[11px] text-fg-faint">soonest first</span>
          </div>
          {#if upcoming.length === 0}
            <p class="mt-2 text-[12.5px] text-fg-faint">Nothing scheduled — everything is ready.</p>
          {:else}
            <div class="mt-1">
              {#each upcoming as event (event.id)}
                <div class="flex items-center gap-2.5 border-b border-border/60 py-2 last:border-0">
                  <span class={`h-1.5 w-1.5 shrink-0 rounded-full ${severityDot[event.severity]}`}></span>
                  <span class="min-w-0 flex-1 truncate text-[13px] text-fg">{event.title}</span>
                  <span class="tnum hidden shrink-0 text-[11px] text-fg-faint sm:inline" title={td.alternateTimeTooltip(event.at)}>{td.displayDateTime(event.at)}</span>
                  <span class="serif-num w-[4.5rem] shrink-0 text-right text-[14px] font-semibold text-fg">
                    <Countdown seconds={remainingSeconds(serverNowMs, event.at)} style="compact" />
                  </span>
                </div>
              {/each}
            </div>
          {/if}
        </section>
      </div>
    </div>

    <!-- Daily Summary: what actually happened today (or any picked day).
         With ?week=, the weekly summary takes its place instead (E-02).
         Preserved below the live dashboard as the account record; the
         summary components keep their own dated mastheads and pickers. -->
    <section aria-label={weekParam ? "Weekly report" : "Daily report"}>
      <div class="rule-double flex items-baseline justify-between gap-3 pt-3">
        <h2 class="kicker">{weekParam ? "Weekly report" : "Daily report"}</h2>
        <span class="text-[11px] text-fg-faint">account record</span>
      </div>
      <div class="mt-4">
        {#if weekParam}
          <WeeklySummary week={weekParam} />
        {:else}
          <DailySummary />
        {/if}
      </div>
    </section>

    <p class="text-center text-[11px] text-fg-faint">
      Countdowns run in your browser from Torn's absolute timestamps · live state refreshes every {Math.round(POLL_MS / 1000)}s while the tab is open.
    </p>
  {/if}
</div>
