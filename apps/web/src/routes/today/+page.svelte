<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import {
    remainingSeconds,
    formatMoneyFull,
    TORN_URLS,
    type LiveBar,
    type TodayResponse,
  } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { me } from "$lib/state.svelte";
  import { formatDateInZone, greetingForHour } from "$lib/reltime";
  import * as td from "$lib/time-display.svelte.js";
  import { plausibleClockOffsetMs } from "$lib/live";
  import { deriveLiveBoard } from "$lib/live-now";
  import EditorialSection from "$lib/components/editorial/EditorialSection.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import Countdown from "$lib/components/Countdown.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import DailySummary from "$lib/components/DailySummary.svelte";
  import WeeklySummary from "$lib/components/WeeklySummary.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import ProgressBar from "$lib/components/ProgressBar.svelte";

  /**
   * Today — live account status.
   * The backend returns absolute timestamps once per cache window; everything
   * on this page counts down locally against server-skew-corrected time.
   * Polling pauses while the tab is hidden and refreshes on return.
   */

  const POLL_MS = 45_000;

  let data = $state<TodayResponse | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let error = $state<string | null>(null);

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

  async function load() {
    refreshing = true;
    try {
      data = await endpoints.today();
      // Impossible skew is a corrupt stamp, not a reading (2.6.2): keep the
      // previous offset rather than pointing serverNowMs at a broken clock.
      const offset = plausibleClockOffsetMs(data.fetchedAt, Date.now());
      if (offset !== null) offsetMs = offset;
      error = null;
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

  // Live board (2.13 editorial): the ONE canonical derivation shared with
  // the Overview (deriveLiveBoard → barFullDisplay / cooldownDisplay /
  // barFillPct inside $lib/live-now): identical payload + clock ⇒ identical
  // state on both pages (2.6.2 invariant). current < max is NEVER Full — a
  // cached "full" regenState or an expired fullAt on a stale snapshot
  // renders with no invented timer, and stacking keeps its real numbers.
  const liveBoard = $derived(deriveLiveBoard(data, null, serverNowMs, td.displayTime));
  // Timers whose expanded presentation lives elsewhere on this page are
  // excluded from the compact list to avoid duplication: hospital/jail are
  // the priority Notices above (they carry the reason), travel renders as
  // the typographic block inside this section, and bank/education render
  // as typographic blocks below the daily report. What remains in the
  // compact list is the cooldown timers — the board's presentation of them.
  const boardTimers = $derived(liveBoard.timers.filter((t) => !["hospital", "jail", "travel", "bank", "education"].includes(t.key)));
  /** Cooldown rows drop the wordy " cooldown" suffix — the row IS one. */
  function timerLabel(label: string): string {
    return label.replace(/ cooldown$/i, "");
  }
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

  const flightProgress = $derived.by(() => {
    if (!travel || travel.state !== "traveling" || travel.departedAt === null || travel.landsAt === null) return null;
    const span = travel.landsAt - travel.departedAt;
    if (span <= 0) return null;
    return Math.min(100, Math.max(0, ((serverNowMs / 1000 - travel.departedAt) / span) * 100));
  });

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

<svelte:head><title>Today · TornScope</title></svelte:head>

<div class="space-y-8 lg:space-y-10">
  <!-- Editorial day-report masthead: kicker carries the display date, the
       serif greeting is the headline, the status line is the lede. The
       dated masthead inside Daily Summary below remains the day's record. -->
  <header class="rule-double pt-4">
    <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="min-w-0">
        <p class="kicker" title={`${profileToday} · ${timeZone}`}>Today · {displayHeading}</p>
        <h1 class="font-display mt-1.5 text-[30px] font-medium leading-[1.05] tracking-[-0.01em] text-fg sm:text-[38px]">{greeting}{data?.player.name ? `, ${data.player.name}` : ""}.</h1>
        {#if statusLine}<p class="fig-caption mt-1.5">{statusLine}</p>{/if}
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
      <div class="space-y-3">
        {#each [data.hospital, data.jail] as notice, i (i)}
          {#if notice}
            <Notice tone={notice.kind === "hospital" ? "error" : "warning"}>
              <span class="flex flex-wrap items-center gap-x-5 gap-y-2">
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

    <!-- LIVE BOARD (2.13 editorial day report): deriveLiveBoard bars as
         ruled rows + the cooldown timers list, travel as a typographic
         stat block. Single column on mobile — live rows first. -->
    <EditorialSection kicker="Live state" title="Right now">
      {#if liveBoard.bars.length > 0}
        <div>
          {#each liveBoard.bars as item (item.key)}
            {@const parts = (item.state ?? "").split(" / ")}
            {@const cur = parts[0] ?? item.state ?? ""}
            {@const max = parts[1] ?? ""}
            {@const curNum = Number(cur)}
            {@const maxNum = Number(max)}
            <div class="flex flex-col gap-2 border-b border-border py-3.5 last:border-0 md:flex-row md:items-center md:gap-6">
              <a href={item.tornUrl} target="_blank" rel="noopener noreferrer" aria-label={`${item.tornLabel} on Torn.com (opens in a new tab)`} class="flex w-20 shrink-0 items-center gap-1 text-[13px] font-medium text-fg transition-colors hover:text-accent">
                {item.label} <Icon name="external" size={11} class="text-fg-faint" />
              </a>
              <div class="h-1 min-w-0 flex-1 overflow-hidden bg-surface-2" role="progressbar" aria-label={item.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(item.pct ?? (item.ready ? 100 : 0))}>
                <div
                  class="h-full {item.ready ? 'bg-positive' : 'bg-accent'}"
                  style={`width:${Math.min(100, Math.max(0, item.pct ?? (item.ready ? 100 : 0)))}%`}
                ></div>
              </div>
              <span class="serif-num shrink-0 text-[15px] text-fg md:w-44 md:text-right">
                {Number.isNaN(curNum) ? cur : curNum.toLocaleString("en-US")}{#if max} / {Number.isNaN(maxNum) ? max : maxNum.toLocaleString("en-US")}{/if}
                <span class="text-[12px] text-fg-faint">· {Math.round(item.pct ?? (item.ready ? 100 : 0))}%</span>
              </span>
              <span class="shrink-0 text-[13px] font-medium md:w-36 md:text-right {item.ready ? 'text-positive' : item.tone === 'accent' ? 'text-accent' : item.tone === 'warning' ? 'text-warning' : item.tone === 'negative' ? 'text-negative' : 'text-fg-faint'}">
                {item.relative ?? (item.ready ? "Full" : "—")}
                {#if item.absolute}<span class="tnum ml-1.5 text-[11px] font-normal text-fg-faint">at {item.absolute}</span>{/if}
              </span>
            </div>
          {/each}
        </div>
      {/if}
      {#if barsUnavailable}
        <p class="py-3 text-[13px] text-fg-faint">Bars unavailable — this needs a Minimal access API key.</p>
      {/if}

      {#if boardTimers.length > 0}
        <p class="section-label mt-6">Timers</p>
        <div class="mt-1">
          {#each boardTimers as item (item.key)}
            <a
              class="flex items-center justify-between gap-3 border-b border-border py-3.5 last:border-0 hover:opacity-80"
              href={item.tornUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${item.tornLabel} on Torn.com (opens in a new tab)`}
            >
              <span class="flex items-center gap-1.5 text-[13px] font-medium text-fg">{timerLabel(item.label)}
                <Icon name="external" size={11} class="text-fg-faint" />
              </span>
              {#if item.ready}
                <span class="chip chip-positive">Ready</span>
              {:else if item.relative}
                <span class="flex items-baseline gap-2">
                  {#if item.absolute}<span class="tnum hidden text-[11px] text-fg-faint sm:inline">at {item.absolute}</span>{/if}
                  <span class="serif-num text-[17px] font-semibold text-fg">{item.relative}</span>
                </span>
              {:else}
                <span class="text-[13px] text-fg-faint">Unavailable</span>
              {/if}
            </a>
          {/each}
        </div>
      {/if}

      <!-- Travel: typographic stat block (page-computed headline, sub and
           flight progress kept verbatim — bindings unchanged). -->
      <div class="mt-7 border-t border-border pt-6">
        <div class="flex items-center justify-between gap-2">
          <p class="section-label">Travel</p>
          <a class="flex items-center gap-1 text-xs text-fg-faint transition-colors hover:text-accent" href={TORN_TRAVEL_LINK} target="_blank" rel="noopener noreferrer">Torn <Icon name="external" size={11} /></a>
        </div>
        <div class="mt-3 space-y-3">
          <p class="font-display text-3xl font-medium text-fg">{travelHeadline}</p>
          <p class="text-sm text-fg-muted">{travelSub}</p>
          {#if travel?.state === "traveling" && travel.landsAt !== null}
            <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 pt-1">
              <span class="text-[13px] font-medium text-fg-muted">
                {travel.direction === "returning" ? "Home in" : "Landing in"}
              </span>
              <span class="serif-num text-2xl font-semibold text-accent">
                <Countdown seconds={remainingSeconds(serverNowMs, travel.landsAt)} style="clock" />
              </span>
              {#if flightProgress === null}
                <span class="tnum text-xs text-fg-faint" title={td.alternateTimeTooltip(travel.landsAt)}>at {td.displayDateTime(travel.landsAt)}</span>
              {/if}
            </div>
            {#if flightProgress !== null}
              <ProgressBar class="mt-2" height="h-1" fillClass="bg-accent/70" value={flightProgress} />
              <div class="mt-1 flex justify-between text-[11px] text-fg-faint">
                <span title={td.alternateTimeTooltip(travel.departedAt ?? undefined)}>{travel.departedAt !== null ? td.displayDateTime(travel.departedAt) : ""}</span>
                {#if travel.durationSeconds}
                  <span>flight {Math.round(travel.durationSeconds / 60)}m</span>
                {/if}
                <span title={td.alternateTimeTooltip(travel.landsAt ?? undefined)}>{td.displayDateTime(travel.landsAt)}</span>
              </div>
            {/if}
          {/if}
          {#if travel?.state === "unavailable"}
            <p class="text-[13px] text-warning">{travel.unavailableReason ?? "Live travel data is unavailable."}</p>
          {/if}
        </div>
      </div>
    </EditorialSection>

    <!-- Daily Summary: what actually happened today (or any picked day).
         With ?week=, the weekly summary takes its place instead (E-02).
         The summary components keep their own mastheads; this wrapper
         gives the record its ruled editorial section. -->
    <EditorialSection kicker="Account record" title={weekParam ? "Weekly report" : "Daily report"}>
      {#if weekParam}
        <WeeklySummary week={weekParam} />
      {:else}
        <DailySummary />
      {/if}
    </EditorialSection>

    <!-- Longer-term: bank + education as open columns -->
    <section class="grid gap-x-10 gap-y-7 border-t border-border pt-7 lg:grid-cols-2 lg:divide-x lg:divide-border">
      <div class="min-w-0 lg:pr-10">
        <div class="flex items-center justify-between gap-2">
          <p class="section-label">Bank investment</p>
          <a class="flex items-center gap-1 text-xs text-fg-faint transition-colors hover:text-accent" href={TORN_URLS.bank} target="_blank" rel="noopener noreferrer">Torn <Icon name="external" size={11} /></a>
        </div>
        {#if bank?.state === "active" || bank?.state === "mature"}
          <div class="space-y-2">
            <div>
              <p class="text-[11px] font-medium text-fg-faint">Expected payout</p>
              <p class="serif-num text-[32px] font-medium leading-none text-fg">{formatMoneyFull(bank.amount)}</p>
            </div>
            {#if bank.state === "mature"}
              <p class="text-sm font-semibold text-positive">Ready to collect</p>
            {:else if bank.maturesAt !== null}
              <p class="text-sm text-fg-muted">
                Matures in
                <span class="tnum font-semibold text-fg"><Countdown seconds={remainingSeconds(serverNowMs, bank.maturesAt)} style="compact" /></span>
                <span class="tnum text-xs text-fg-faint" title={td.alternateTimeTooltip(bank.maturesAt)}>· {td.displayDateTime(bank.maturesAt)}</span>
              </p>
            {/if}
            <div class="grid grid-cols-2 gap-x-4 gap-y-1.5 pt-1 text-[13px]">
              {#if bank.principal !== null}
                <span class="text-fg-faint">Principal</span>
                <span class="tnum text-right text-fg">{formatMoneyFull(bank.principal)}</span>
              {/if}
              {#if bank.profit !== null}
                <span class="text-fg-faint">Expected profit</span>
                <span class="tnum text-right font-medium text-positive">+{formatMoneyFull(bank.profit)}</span>
              {/if}
              {#if bank.returnPct !== null}
                <span class="text-fg-faint">Return ({bank.durationDays ?? "?"} days)</span>
                <span class="tnum text-right text-fg">{bank.returnPct}%</span>
              {/if}
              {#if bank.annualizedPct !== null}
                <span class="text-fg-faint" title="Derived: term return scaled to 365 days — an estimate, not a Torn-reported rate.">Annualised (derived)</span>
                <span class="tnum text-right text-fg-muted">≈{bank.annualizedPct}% p.a.</span>
              {/if}
              {#if bank.investedAt !== null}
                <span class="text-fg-faint">Invested</span>
                <span class="tnum text-right text-fg-muted" title={td.alternateTimeTooltip(bank.investedAt)}>{td.displayDateTime(bank.investedAt)}</span>
              {/if}
            </div>
          </div>
        {:else if bank?.state === "none"}
          <p class="mt-3 text-sm text-fg-muted">No active investment.</p>
        {:else if bank}
          <p class="mt-3 text-sm text-warning">{bank.requiredAccess ? `This requires ${bank.requiredAccess} access.` : (bank.unavailableReason ?? "Bank data unavailable.")}</p>
        {:else}
          <p class="mt-3 text-sm text-fg-muted">—</p>
        {/if}
      </div>

      <div class="min-w-0 lg:pl-10">
        <div class="flex items-center justify-between gap-2">
          <p class="section-label">Education</p>
          <a class="flex items-center gap-1 text-xs text-fg-faint transition-colors hover:text-accent" href={TORN_URLS.education} target="_blank" rel="noopener noreferrer">Torn <Icon name="external" size={11} /></a>
        </div>
        {#if education?.state === "active" || education?.state === "complete"}
          <div class="space-y-2">
            <p class="font-display text-2xl font-medium text-fg">{education.courseName ?? "Course in progress"}</p>
            {#if education.categoryName}
              <p class="section-label">{education.categoryName}</p>
            {/if}
            {#if education.state === "complete"}
              <p class="text-sm font-semibold text-positive">Course complete</p>
              {:else if education.completesAt !== null}
              <p class="text-sm text-fg-muted">
                <span class="tnum font-semibold text-fg"><Countdown seconds={remainingSeconds(serverNowMs, education.completesAt)} style="compact" /></span>
                remaining
                <span class="tnum text-xs text-fg-faint" title={td.alternateTimeTooltip(education.completesAt)}>· {td.displayDateTime(education.completesAt)}</span>
              </p>
            {/if}
          </div>
        {:else if education?.state === "none"}
          <p class="mt-3 text-sm text-fg-muted">No active course.</p>
        {:else if education}
          <p class="mt-3 text-sm text-warning">{education.requiredAccess ? `This requires ${education.requiredAccess} access.` : (education.unavailableReason ?? "Education data unavailable.")}</p>
        {:else}
          <p class="mt-3 text-sm text-fg-muted">—</p>
        {/if}
      </div>
    </section>

    <!-- Upcoming: one merged chronological list -->
    <section class="section-rule" aria-label="Upcoming">
      <div class="flex items-baseline justify-between gap-2">
        <p class="section-label">Upcoming</p>
        <span class="text-[11px] text-fg-faint">everything on your account clock, soonest first</span>
      </div>
      {#if upcoming.length === 0}
        <p class="mt-3 text-[13px] text-fg-faint">Nothing scheduled — everything is ready.</p>
      {:else}
        <div class="mt-1">
          {#each upcoming as event (event.id)}
            <div class="flex items-center gap-3 border-b border-border/60 py-3 last:border-0">
              <span class={`h-1.5 w-1.5 shrink-0 rounded-full ${severityDot[event.severity]}`}></span>
              <span class="min-w-0 flex-1 truncate text-[13.5px] text-fg">{event.title}</span>
              <span class="tnum hidden shrink-0 text-xs text-fg-faint sm:inline" title={td.alternateTimeTooltip(event.at)}>{td.displayDateTime(event.at)}</span>
              <span class="serif-num w-20 shrink-0 text-right text-[15px] font-semibold text-fg">
                <Countdown seconds={remainingSeconds(serverNowMs, event.at)} style="compact" />
              </span>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <p class="text-center text-[11px] text-fg-faint">
      Countdowns run in your browser from Torn's absolute timestamps · live state refreshes every {Math.round(POLL_MS / 1000)}s while the tab is open.
    </p>
  {/if}
</div>
