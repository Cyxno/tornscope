<script lang="ts">
  import { goto } from "$app/navigation";
  import { untrack } from "svelte";
  import type { DashboardResponse, TodayResponse, DailySummaryResponse, CommandCenterResponse, GoalsResponse } from "@tornscope/shared";
  import { formatMoneyCompact, formatNumberCompact, formatSignedNumberCompact, formatKpiValue, periodLabel, formatSignedMoneyCompact } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { formatPercentFixed2 } from "$lib/format-percent";
  import ThenNowFigure from "$lib/components/editorial/ThenNowFigure.svelte";
  import Bulletin from "$lib/components/editorial/Bulletin.svelte";
  import GoalsMini from "$lib/components/GoalsMini.svelte";
  import HeadsUp from "$lib/components/HeadsUp.svelte";
  import { dateRange, me, prefs, overviewSectionOrder, setDashboardMode, DASHBOARD_MODES, comparePrev } from "$lib/state.svelte";
  import CompareToggle from "$lib/components/CompareToggle.svelte";
  import DeltaChip from "$lib/components/DeltaChip.svelte";
  import { clientPermissionMessage } from "$lib/capabilities";
  import { confidenceTitle } from "$lib/confidence";
  import { formatDateInZone, formatRelative, greetingForHour } from "$lib/reltime";
  import { explainWealthStory } from "@tornscope/shared";
  import ConfidenceBadge from "$lib/components/ConfidenceBadge.svelte";
  import SectionHeader from "$lib/components/SectionHeader.svelte";
  import SegmentedControl from "$lib/components/SegmentedControl.svelte";
  import SegmentedDateRange from "$lib/components/SegmentedDateRange.svelte";
  import { decisions as decisionsApi } from "$lib/api";
  import type { DecisionSignalsResponse } from "@tornscope/shared";
  import SignalCard from "$lib/components/SignalCard.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  
  import * as td from "$lib/time-display.svelte.js";
  import { loadCockpitSnapshot, saveCockpitSnapshot, shouldSkipTodayRequest, clearCockpitSnapshot, type CockpitSnapshot } from "$lib/cockpit-cache";
  import { isNewerTodayPayload, plausibleClockOffsetMs } from "$lib/live";
  import { setDashboardClockOffset } from "$lib/dashboard-clock.svelte";
  import { createLoadGuard } from "$lib/loadGuard";

  /**
   * Overview — "my live Torn control panel" (dashboard-first redesign, 2.x).
   *
   * Zone A · COCKPIT (top, one grid): the dominant LIVE STATUS bars +
   * cooldown tiles + active states (LiveNow), with Needs Attention (capped
   * at 3) and Goals mini beside them on wide screens. Everything here is
   * NOW: state, timers, actionable attention.
   * Zone B · FINANCIAL SNAPSHOT: net worth + the compact money strip —
   * figures, no chart.
   * Zone C · ANALYTICS: the net-worth trend chart, today's story, recent
   * activity and the beyond-money rows — data over urgency, lower on the
   * page. Focus ordering (prefs.focus) reorders prominence WITHIN this zone.
   */

  let data = $state<DashboardResponse | null>(null);
  let today = $state<TodayResponse | null>(null);
  let todaySummary = $state<DailySummaryResponse | null>(null);
  let battleSeries = $state<Array<{ t: number; total: number | null }> | null>(null);
  let myOcs = $state<Array<{ name: string; tier: number | null; status: string; readyAt: number | null; myParticipation: boolean }> | null>(null);
  let commandCenter = $state<CommandCenterResponse | null>(null);
  let goals = $state<GoalsResponse | null>(null);
  let travelDurations = $state<Record<string, number> | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let liveNotice = $state<string | null>(null);
  let reloadToken = $state(0);
  let cockpitSnapshot = $state<CockpitSnapshot | null>(null);
  let cockpitSnapshotLoaded = false;
  const todayGuard = createLoadGuard();

  // CACHE-FIRST (2.0.7): render the best locally known cockpit immediately.
  // The snapshot is per-user and versioned; a live payload replaces it the
  // moment a newer response lands (monotonic on fetchedAt). The one-shot
  // flag matters: the effect writes the state it reads, and without the
  // flag every run JSON-parses a fresh object → infinite self-rerun
  // (effect_update_depth_exceeded) that froze the whole cockpit.
  const meUserId = $derived(me.data?.userId ?? null);
  // Server-clock sync is applied WHERE A PAYLOAD ARRIVES (plain code, never a
  // $effect): an effect that writes the shared dashboard clock — which this
  // page's whole cockpit renders from — re-renders on its own write and
  // deadlocks the graph at the first clock tick (effect_update_depth_exceeded).
  // An impossible skew is a corrupt stamp, never a reading: applying it
  // fast-forwarded the monotonic shared clock permanently (all countdowns
  // ≤ 0 → every cooldown "Ready"), so it is rejected outright (2.6.2).
  function applyServerClock(payload: TodayResponse): void {
    if (payload.stale === true) return;
    const offset = plausibleClockOffsetMs(payload.fetchedAt, Date.now());
    if (offset !== null) setDashboardClockOffset(offset);
  }
  $effect(() => {
    if (!meUserId || cockpitSnapshotLoaded) return;
    cockpitSnapshotLoaded = true;
    cockpitSnapshot = loadCockpitSnapshot(meUserId);
    if (cockpitSnapshot && shouldSkipTodayRequest(cockpitSnapshot, Date.now())) {
      // Fresh enough (<120s): pure client projection — no today request.
      const snapToday = cockpitSnapshot.today as TodayResponse;
      today = snapToday;
      applyServerClock(snapToday);
      myOcs = (cockpitSnapshot.ocs as typeof myOcs) ?? null;
      travelDurations = cockpitSnapshot.travelDurations ?? null;
    }
  });

  // DB-backed panels render as soon as the dashboard lands. The live-status
  // call can wait on upstream Torn (first-ever load with no persisted
  // last-known copy) — it fills in independently and must never hold the
  // whole page hostage (real-user cold-load finding).
  // Decision strip state — lazy, cockpit-first: loaded after the primary
  // render settles so the strip can never delay the cockpit.
  let decisionsData = $state<DecisionSignalsResponse | null>(null);

  async function loadDecisions() {
    try {
      decisionsData = await decisionsApi.signals();
    } catch {
      // Decision signals are additive: absence must never surface an error.
      decisionsData = null;
    }
  }

  async function load() {
    if (!me.loaded) return; // deferred: snapshot requires the verified user id
    loading = true;
    error = null;
    const seq = todayGuard.begin();
    const signal = todayGuard.signal(seq);
    // CACHE-FIRST: render the persisted browser snapshot immediately; a
    // fresh (<120s) snapshot even skips the today request entirely. The
    // request, when made, stays SWR server-side and never blocks this render.
    if (meUserId && cockpitSnapshot) {
      today = cockpitSnapshot.today as TodayResponse;
      applyServerClock(today);
      myOcs = (cockpitSnapshot.ocs as typeof myOcs) ?? myOcs;
      travelDurations = cockpitSnapshot.travelDurations ?? travelDurations;
    }
    if (!shouldSkipTodayRequest(cockpitSnapshot, Date.now())) {
      void endpoints
        .today({ signal })
        .then((res) => {
          // Response ordering: a slower/older response never replaces a
          // newer one (monotonic on fetchedAt) — but a held payload with an
          // impossible-future fetchedAt is corrupt and must never suppress a
          // fresh one (that suppression made the broken state permanent).
          if (!todayGuard.isCurrent(seq)) return;
          if (!isNewerTodayPayload(today?.fetchedAt ?? null, res.fetchedAt, Date.now())) return;
          today = res;
          applyServerClock(res);
          if (meUserId) saveCockpitSnapshot(meUserId, { fetchedAtMs: res.fetchedAt, today: res, ocs: myOcs, travelDurations });
          liveNotice = res.stale === true ? "Using cached live data — revalidating" : null;
        })
        .catch(() => {
          // Rate limit / transient: the cockpit keeps rendering from the
          // last-known state — never a full-page failure when usable cached
          // data exists.
          if (todayGuard.isCurrent(seq)) liveNotice = "Using cached live data — upstream temporarily unavailable";
        });
    }
    // The Command Center feed fills in independently — a slow or failed
    // attention feed must never hold the dashboard hostage.
    void endpoints
      .commandCenter({ signal })
      .then((res) => (commandCenter = res))
      .catch(() => undefined);
    // Goals mini likewise: a local DB read, never blocking the dashboard.
    void endpoints
      .goals(undefined, { signal })
      .then((res) => (goals = res))
      .catch(() => undefined);
    // Travel/OC conflict input: median flight durations from own history.
    void endpoints
      .travelSummary({ preset: "90d" }, { signal })
      .then((res) => (travelDurations = res.travelDurations))
      .catch(() => undefined);
    scheduleTravelRefresh();
    try {
      const [dash, summaryRes, ocsRes] = await Promise.all([
        endpoints.dashboard({
          preset: dateRange.preset,
          from: dateRange.from,
          to: dateRange.to,
          compare: comparePrev.enabled ? "prev" : undefined,
        }, { signal }),
        endpoints.dailySummary(undefined, { signal }).catch(() => null),
        endpoints.factionOcs({ preset: "30d" }, { signal }).catch(() => null),
      ]);
      if (!todayGuard.isCurrent(seq)) return;
      data = dash;
      todaySummary = summaryRes;
      // Then & Now spine: total-battlestat series over the same range.
      // Additive read; any failure leaves the figure honestly single-series.
      void endpoints
        .progression({ preset: dateRange.preset, from: dateRange.from, to: dateRange.to }, { signal })
        .then((r) => { if (todayGuard.isCurrent(seq)) battleSeries = r.battlestats.series; })
        .catch(() => { if (todayGuard.isCurrent(seq)) battleSeries = null; });
      myOcs = ocsRes?.ocs.filter((o) => o.myParticipation && o.state === "active") ?? null;
      // Snapshot atomicity (2.6.2): the stored fetchedAtMs is ALWAYS the today
      // payload's own fetchedAt — re-stamping with Date.now() here kept a
      // stale payload "fresh" for <120s skips on every later mount (the
      // Overview/travel staleness + "Full at 25/150" root cause). OCS/
      // travel-duration refreshes never refresh the live-status freshness.
      if (meUserId && today) saveCockpitSnapshot(meUserId, { fetchedAtMs: today.fetchedAt, today: today, ocs: myOcs, travelDurations });
    } catch (err) {
      // A failure here only invalidates the ANALYTICS zone; the cockpit
      // (from snapshot/state) keeps rendering — a transient upstream error
      // must never replace a usable dashboard with a full-page error.
      if (!data && !cockpitSnapshot) {
        error = err instanceof ApiClientError ? err.message : (err as Error).message;
      } else {
        error = null;
      }
    } finally {
      loading = false;
    }
  }

  // Deliberate dependency list: ONLY range/reload/me-settling may re-arm this
  // load. load() itself reads AND writes cockpit state (`today`, travel
  // timers); tracking those reads turned every payload arrival into a new
  // load — an unbounded request loop (2.0.7 finding) — so the call runs
  // untracked and the dependency list is explicit. Waiting for me to settle
  // means the cockpit snapshot (keyed per-user) is known BEFORE the first
  // today decision: an F5 storm replays the browser snapshot instead of
  // re-requesting /api/today on every mount.
  $effect(() => {
    void dateRange.preset;
    void dateRange.from;
    void comparePrev.enabled;
    void reloadToken;
    void me.loaded;
    void meUserId;
    void cockpitSnapshot;
    untrack(() => {
      void load();
      // Decision strip: non-blocking, after the cockpit settles.
      setTimeout(() => void loadDecisions(), 1500);
    });
  });

  // ── Landing fast-path (2.0.6): context-aware travel refresh. ──
  // While a flight is in progress and approaching (or just past) its landing,
  // /api/today is re-requested so the cockpit confirms Flying → Landed/
  // Abroad/Home within seconds of the boundary instead of waiting for the
  // next manual load. Cadence: 30s inside T-5m → 15s inside T-1m and during
  // the post-landing confirmation grace; no polling at any other time. Each
  // refetch is one rate-limited live fetch (30s server TTL/single-flight).
  let travelRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleTravelRefresh(): void {
    clearTimeout(travelRefreshTimer);
    const t = today?.travel;
    if (!today || !t) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const landsAt = t.state === "traveling" ? t.landsAt : null;
    if (landsAt === null) return; // home/abroad: normal cadence
    const remaining = landsAt - nowSec;
    let delayMs: number | null = null;
    if (remaining > 5 * 60) return; // ruim voor landing: normale cadence
    if (remaining > 60) delayMs = 30_000; // T-5m → T-1m
    else delayMs = 15_000; // laatste minuut + post-landing bevestiging
    travelRefreshTimer = setTimeout(() => {
      void endpoints
        .today()
        .then((res) => {
          today = res;
          applyServerClock(res);
          scheduleTravelRefresh();
        })
        .catch(() => scheduleTravelRefresh());
    }, delayMs);
  }
  $effect(() => {
    scheduleTravelRefresh();
    return () => clearTimeout(travelRefreshTimer);
  });

  const period = $derived(periodLabel(dateRange.preset));

  // E-02: deep link to the last COMPLETED Torn-UTC week (Monday key).
  const lastWeekKey = (() => {
    const n = new Date();
    const day = (n.getUTCDay() + 6) % 7;
    const monday = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() - day - 7));
    return monday.toISOString().slice(0, 10);
  })();

  // Greeting follows the DISPLAY zone clock — a UTC host/browser must never
  // greet "Good morning" at the user's local noon (V1.0 sanity pass).
  const greeting = $derived(greetingForHour(td.displayHour(Date.now())));

  // The masthead names the PROFILE-timezone day the Today summary covers —
  // the same day semantics as the summary itself (display zone may differ
  // near midnight; the day key is the profile's, the summary is explicit).
  const profileZone = $derived(me.data?.timezone || "UTC");
  const todayHeading = $derived.by(() => {
    if (todaySummary) return formatDateInZone(todaySummary.range.from, profileZone);
    return formatDateInZone(Math.floor(Date.now() / 1000), profileZone);
  });

  const statusLine = $derived.by(() => {
    if (!today) return null;
    const s = today.player.status;
    const state = s.description || s.details || s.state;
    return [state, today.player.level !== null ? `Level ${today.player.level}` : null].filter(Boolean).join(" · ");
  });

  /* Hero net worth split into currency symbol + magnitude */
  const nw = $derived.by(() => {
    const value = data?.netWorth.value ?? null;
    if (value === null || value === undefined) return null;
    const formatted = formatMoneyCompact(value);
    return { symbol: formatted.slice(0, 1), magnitude: formatted.slice(1) };
  });

  /* Today story: drivers scaled to the largest absolute movement */
  const drivers = $derived(todaySummary?.netWorth.drivers ?? []);

  /* Wealth story (V1.0 financial semantics): the one hedged plain-language
     narrative under the trend chart — only when classified asset purchases
     defensibly dominate the wallet outflow. Explains the acceptance case:
     wealth +$5m while the wallet moved −$8.6m must never read as a loss. */
  const wealthStory = $derived(
    data
      ? explainWealthStory({
          netWorthChange: data.networthChange.value,
          trueIncome: data.financial.trueIncome,
          trueCosts: data.financial.trueExpense,
          movedIntoAssets: data.financial.assetPurchases,
          movedBackToCash: data.financial.assetSales,
          walletOutflow: data.financial.cashOutflow.value,
          walletMovement: data.wallet.walletInflow - data.wallet.walletOutflow,
        })
      : null
  );
  const driverMax = $derived(Math.max(1, ...drivers.map((d) => Math.abs(d.magnitude === null ? 0 : d.magnitude))));

  // Permission gates: never a fake zero when the key cannot see the data.
  const caps = $derived(me.data?.capabilities ?? null);
  const logsBlocked = $derived(clientPermissionMessage(caps, "money_cash_flow"));
  const attacksBlocked = $derived(clientPermissionMessage(caps, "combat_history"));
  const networthBlocked = $derived(clientPermissionMessage(caps, "networth_history"));
</script>

<svelte:head><title>Overview · TornScope</title></svelte:head>

<div class="mx-auto max-w-[72rem]">
  {#if loading && !data && !today}
    <StateMessage state="loading" />
  {:else if error && !data && !today}
    <StateMessage state="error" title="Could not load Overview" hint={error} action={{ label: "Retry", run: () => (reloadToken += 1) }} />
  {:else}
    {#if error && !data && !loading}
      <div class="mb-4 flex items-center justify-between gap-3 border border-warning/40 bg-warning/5 px-4 py-2.5 text-[13px]">
        <span class="text-fg-muted">{error} — analytics unavailable right now.</span>
        <button class="btn btn-sm" onclick={() => (reloadToken += 1)}>Retry</button>
      </div>
    {/if}
    {#if data?.analysisTruncated}
      <div class="mb-4 border border-warning/40 bg-warning/5 px-4 py-2.5 text-[13px]">
        <span class="text-fg-muted">Some sections show the most recent stored history only — older rows fall outside this range's bounded analysis caps, so figures may be partial.</span>
      </div>
    {/if}
    {@const order = overviewSectionOrder(prefs.focus)}

    {#if today}
      {#if liveNotice}
        <p class="mb-2 text-[11px] text-fg-faint" title="Live Torn refresh is temporarily unavailable — timer timestamps keep counting locally.">{liveNotice} · {formatRelative(Math.floor(today.fetchedAt))}</p>
      {/if}
      <HeadsUp today={today} ocs={myOcs} travelDurations={travelDurations} thresholds={me.data?.headsUp} />
    {/if}

    <!-- ═══ Account headline ═══ -->
    <header class="rule-double mt-2 pt-4">
      <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div class="min-w-0">
          <p class="kicker">The account, in {period}</p>
          <h1 class="font-display mt-1.5 text-[26px] font-medium leading-tight text-fg sm:text-[30px]">
            {greeting}{today?.player.name ? `, ${today.player.name}` : ""}.
          </h1>
          <p class="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-fg-faint">
            {#if statusLine}<span>{statusLine}</span><span aria-hidden="true">·</span>{/if}
            <span class="inline-flex items-center gap-1.5">
              <span class="h-1.5 w-1.5 rounded-full {me.data?.syncHealth.running ? 'bg-accent live-dot' : me.data?.syncHealth.lastSuccessAt ? 'bg-positive' : 'bg-fg-faint'}"></span>
              {#if me.data?.syncHealth.lastSuccessAt}data synced {formatRelative(me.data.syncHealth.lastSuccessAt)}{:else}awaiting first sync{/if}
            </span>
            <a href="/sync" class="underline decoration-border underline-offset-2 transition-colors hover:text-fg-muted">health</a>
          </p>
        </div>
        <div class="flex min-w-0 max-w-full flex-wrap items-center gap-3 pt-1">
          <SegmentedDateRange />
          <CompareToggle />
          <a class="text-link shrink-0 text-xs font-semibold" href="/today?week={lastWeekKey}">Last week →</a>
          <SegmentedControl
            options={DASHBOARD_MODES.map((m) => ({ value: m.value, label: m.label }))}
            value={prefs.mode}
            onchange={(v) => setDashboardMode(v as (typeof DASHBOARD_MODES)[number]["value"])}
            ariaLabel="Presentation mode"
            activeTone="accent"
          />
        </div>
      </div>

      {#if data}
        {@const snap = data}
        <p class="display-figure mt-4 text-fg">
          {nw ? `${nw.symbol}${nw.magnitude}` : "—"}
          {#if snap.extendedWealth.value !== null}<span class="align-top text-[0.32em] font-normal italic text-fg-faint" title="Official Torn net worth plus wealth Torn does not count in that figure.">extended {formatMoneyCompact(snap.extendedWealth.value)}</span>{/if}
        </p>
        <p class="font-display mt-2 text-[19px] italic leading-snug {snap.networthChange.value === null || snap.networthChange.value === undefined ? 'text-fg-muted' : snap.networthChange.value >= 0 ? 'text-positive' : 'text-negative'}">
          {#if !nw}
            <span class="text-[16px] not-italic text-fg-muted">No snapshot yet — snapshots appear as the worker runs.</span>
          {:else if snap.networthCoverage === "none"}
            <span class="text-fg-muted">Insufficient history</span> <span class="text-[15px] not-italic text-fg-faint">— change needs two snapshots in range</span>
          {:else}
            {snap.networthChange.value === null ? "—" : formatSignedMoneyCompact(snap.networthChange.value)}{#if snap.networthChangePct !== null}<span class="text-fg-muted">&nbsp;({snap.networthChangePct >= 0 ? "+" : ""}{formatPercentFixed2(snap.networthChangePct)}%)</span>{/if}
            <span class="text-[15px] not-italic text-fg-faint">since {snap.financial.netWorthMeasuredFrom !== null ? td.displayDate(snap.financial.netWorthMeasuredFrom) : "—"}</span>
          {/if}
        </p>
        <dl class="mt-5 grid grid-cols-1 gap-4 border-t border-border pt-3 sm:grid-cols-3">
          <div>
            <dt class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Measured</dt>
            <dd class="mt-1 text-[13.5px] text-fg" title="Snapshot delta from official Torn net worth: includes item/stock/property price moves, cash and asset movement. Not a profit figure.">
              {snap.financial.netWorthMeasuredFrom !== null ? td.displayDate(snap.financial.netWorthMeasuredFrom) : "—"} → {snap.financial.netWorthMeasuredTo !== null ? td.displayDate(snap.financial.netWorthMeasuredTo) : "now"}
            </dd>
          </div>
          <div>
            <dt class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Cash on hand</dt>
            <dd class="serif-num mt-0.5 text-[19px] text-fg" title="Liquid cash. In Torn, holding little cash is intentional and healthy — wallet cash is exposed to mugging, so most wealth lives in banks, stocks and items.">{formatKpiValue(snap.cash)} <span class="text-[12px] italic text-fg-faint">liquidity — low cash is normal</span></dd>
          </div>
          <div>
            <dt class="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">The record <ConfidenceBadge meta={snap.confidence?.networth} tooltip={confidenceTitle(snap.confidence?.networth, snap.lastSyncAt !== null ? `last sync ${formatRelative(snap.lastSyncAt)}` : undefined)} /></dt>
            <dd class="mt-1 text-[13.5px] text-fg">{snap.networthCoverage === "none" ? "No record yet in this range" : snap.networthCoverage === "partial" ? "Partial coverage — tracked portion only" : "Complete record"}</dd>
          </div>
        </dl>
      {/if}
    </header>

    {#if data}
      {@const snap = data}
      <!-- ═══ Then & Now ═══ -->
      <div class="mt-8">
        {#if networthBlocked}
          <StateMessage state="permission" compact title={networthBlocked.title} hint={networthBlocked.hint} />
        {:else}
          <ThenNowFigure wealth={data.networthSeries} battle={battleSeries} figureLabel={`Fig. 1 — Then & Now · ${period}`} />
        {/if}
        {#if prefs.mode !== "simple" && data.wallet.coverage !== "unavailable"}
          <p class="mt-1.5 text-[11.5px] text-fg-faint" title="Net cash movement is wallet arithmetic (cash in minus cash out). In Torn most of it is money changing form — not profit or loss.">
            Net cash movement {formatSignedMoneyCompact(data.wallet.walletInflow - data.wallet.walletOutflow)} — transport, not profit/loss{data.wallet.unreconciled !== null ? ` · reconciliation ${formatSignedMoneyCompact(data.wallet.unreconciled)}` : ""}
          </p>
        {/if}
      </div>

      <!-- ═══ Article body: story (8) + bulletin rail (4) ═══ -->
      <div class="mt-10 grid gap-10 lg:grid-cols-12">
        <div class="flex min-w-0 flex-col gap-10 lg:col-span-8">
          <!-- Lede + why it moved -->
          <section aria-label="Today's story" style="order: {order.today * 10};">
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b-2 border-border-strong pb-1.5">
              <h2 class="font-display text-[22px] font-medium text-fg">Why it moved</h2>
              <span class="text-[10px] font-bold uppercase tracking-[0.14em] text-fg-faint">Today — {todayHeading}</span>
            </div>
            {#if wealthStory?.headline}
              <p class="font-display mt-4 max-w-2xl text-[18px] leading-relaxed text-fg" title="Derived from classified money events (earned vs asset conversion) — hedged on purpose; the exact split lives in the Economy reconciliation.">
                <span class="float-left mr-2 text-[44px] font-semibold leading-[0.85] text-rule" aria-hidden="true">{wealthStory.headline.charAt(0)}</span>{wealthStory.headline.slice(1)}
              </p>
            {/if}
            {#if !todaySummary}
              <p class="mt-4 text-[13px] text-fg-faint">The day's recap appears after the first sync — see <a href="/sync" class="text-link">Sync status</a>.</p>
            {:else}
              <p class="mt-4 text-[13px] text-fg-muted">
                Net worth today
                <span class="serif-num ml-1 text-[17px] {todaySummary.netWorth.delta === null ? 'text-fg-faint' : todaySummary.netWorth.delta >= 0 ? 'text-positive' : 'text-negative'}">{todaySummary.netWorth.delta === null ? "insufficient history" : formatSignedMoneyCompact(todaySummary.netWorth.delta)}</span>
                {#if todaySummary.netWorth.changePct !== null && todaySummary.netWorth.delta !== null}<span class="tnum ml-1 text-xs text-fg-muted">({todaySummary.netWorth.changePct >= 0 ? "+" : ""}{formatPercentFixed2(todaySummary.netWorth.changePct)}%)</span>{/if}
                <span class="text-fg-faint"> — category movements, summing to the change{#if todaySummary.netWorth.coverage === "partial"} · tracked portion only{/if}.</span>
              </p>
              <ul class="mt-2 divide-y divide-border/70 border-y border-border">
                {#each drivers as driver (driver.kind + driver.label)}
                  <li class="flex items-baseline justify-between gap-4 py-2 text-[13.5px]">
                    <span class="min-w-0 truncate {driver.certainty === 'unexplained' ? 'text-warning' : 'text-fg'}">{driver.label}{#if driver.certainty === "estimated"}<span class="ml-1.5 text-[10px] font-bold uppercase tracking-wide text-fg-faint">est.</span>{/if}</span>
                    <span class="tnum shrink-0 font-semibold {driver.magnitude === null ? 'text-fg-faint' : driver.magnitude >= 0 ? 'text-positive' : 'text-negative'}">{driver.magnitude === null ? "—" : formatSignedMoneyCompact(driver.magnitude)}</span>
                  </li>
                {/each}
                {#if drivers.length === 0}
                  <li class="py-2 text-[13px] text-fg-faint">A quiet day — nothing notable recorded.</li>
                {/if}
              </ul>
              <dl class="mt-3 grid grid-cols-1 gap-x-8 gap-y-1 text-[12.5px] text-fg-muted sm:grid-cols-3">
                <div class="flex justify-between gap-3"><dt>Cash in / out</dt><dd class="tnum text-fg">{formatKpiValue(todaySummary.cashFlow.received, formatSignedMoneyCompact)} / {formatKpiValue(todaySummary.cashFlow.spent, formatMoneyCompact)}</dd></div>
                <div class="flex justify-between gap-3"><dt>Economic net</dt><dd class="tnum font-semibold {todaySummary.economicEffect.net.value === null ? 'text-fg-faint' : todaySummary.economicEffect.net.value >= 0 ? 'text-positive' : 'text-negative'}">{formatKpiValue(todaySummary.economicEffect.net, formatSignedMoneyCompact)}</dd></div>
                <div class="flex justify-between gap-3"><dt>Travel profit (est.)</dt><dd class="tnum {todaySummary.travel.estimatedProfit.value === null ? 'text-fg-faint' : todaySummary.travel.estimatedProfit.value >= 0 ? 'text-positive' : 'text-negative'}">{formatKpiValue(todaySummary.travel.estimatedProfit, formatSignedMoneyCompact)}</dd></div>
              </dl>
            {/if}
          </section>

          <!-- In brief -->
          <section aria-label="In brief" style="order: {order.today * 10 + 2};">
            <div class="flex items-baseline justify-between gap-x-4 border-b-2 border-border-strong pb-1.5">
              <h2 class="font-display text-[22px] font-medium text-fg">The {period} in brief</h2>
              <span class="text-[10px] font-bold uppercase tracking-[0.14em] text-fg-faint">By the numbers</span>
            </div>
            {#if prefs.mode === "simple"}
              <div class="grid grid-cols-1 gap-6 py-4 sm:grid-cols-3 sm:divide-x sm:divide-border">
                <div class="sm:pr-6">
                  <p class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint" title="Battlestats gained today from hourly Torn snapshots — not a profit figure">Battlestats today</p>
                  <p class="serif-num mt-1 text-[30px] leading-none {(todaySummary?.progression?.battlestatGain.value ?? 0) >= 0 ? 'text-positive' : 'text-negative'}">{todaySummary?.progression?.battlestatGain.value != null ? formatSignedNumberCompact(todaySummary.progression.battlestatGain.value) : "—"}</p>
                </div>
                <div class="sm:px-6">
                  <p class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint" title="Inferred training sessions from bar history — Xanax uses are exact from your drug log">Training today</p>
                  <p class="serif-num mt-1 text-[30px] leading-none text-fg">{todaySummary?.progression ? `${todaySummary.progression.sessions}` : "—"}</p>
                  <p class="mt-1 text-[12px] text-fg-muted">{#if (todaySummary?.progression?.energyTrained.value ?? null) !== null}~{formatNumberCompact(todaySummary?.progression?.energyTrained.value)} E trained{/if}{#if (todaySummary?.drugs.xanax.consumed ?? 0) > 0} · {todaySummary?.drugs.xanax.consumed} Xanax{/if}</p>
                </div>
                <div class="sm:pl-6">
                  <p class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint">Cash on hand</p>
                  <p class="serif-num mt-1 text-[30px] leading-none text-fg">{formatKpiValue(snap.cash)}</p>
                  <p class="mt-1 text-[12px] text-fg-muted">liquidity — low cash is normal</p>
                </div>
              </div>
            {:else}
              <div class="grid grid-cols-1 gap-6 py-4 sm:grid-cols-3 sm:divide-x sm:divide-border">
                <div class="sm:pr-6">
                  <p class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint" title="Earned or received-for-good money — raises economic value directly. Asset sales are NOT income (they are conversion).">True income</p>
                  <p class="serif-num mt-1 text-[30px] leading-none text-positive">{formatMoneyCompact(snap.financial.trueIncome)}</p>
                  <DeltaChip comparison={snap.compare?.money.trueIncome} format="money" baselineLabel={snap.compare?.baselineWindow?.label} />
                  <p class="mt-1 text-[12px] text-fg-muted">Earned — raises total wealth directly.</p>
                </div>
                <div class="sm:px-6">
                  <p class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint" title="Value consumed or lost for good. Asset purchases are NOT costs — the value is still owned in another form.">True costs</p>
                  <p class="serif-num mt-1 text-[30px] leading-none text-negative">{formatMoneyCompact(snap.financial.trueExpense)}</p>
                  <DeltaChip comparison={snap.compare?.money.trueExpense} format="money" baselineLabel={snap.compare?.baselineWindow?.label} />
                  <p class="mt-1 text-[12px] text-fg-muted">Spent or lost for good — the genuine outflow.</p>
                </div>
                <div class="sm:pl-6">
                  <p class="text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint" title="Cash spent acquiring assets you still own, and cash received selling them — a change of form in both directions; neutral, not P&L.">Asset movement</p>
                  <p class="serif-num mt-1 text-[22px] leading-tight text-fg">{formatMoneyCompact(snap.financial.assetPurchases)} <span class="text-[13px] italic text-fg-faint">in</span> · {formatMoneyCompact(snap.financial.assetSales)} <span class="text-[13px] italic text-fg-faint">back</span></p>
                  <p class="mt-1 text-[12px] text-fg-muted">Changes of form — not income or expense.</p>
                </div>
              </div>
            {/if}
          </section>

          {#if decisionsData && decisionsData.signals.length > 0 && decisionsData.prefs.enabled}
            <section aria-label="Decision signals" style="order: {order.activity * 10 + 5};">
              <div class="flex items-baseline justify-between gap-x-4 border-b-2 border-border-strong pb-1.5">
                <h2 class="font-display text-[22px] font-medium text-fg">What deserves attention</h2>
                <a href="/insights" class="text-link text-[11px] font-semibold uppercase tracking-[0.12em]">All signals →</a>
              </div>
              <div class="mt-3 grid gap-3 lg:grid-cols-3">
                {#each decisionsData.signals.filter((sg) => decisionsData!.overviewSignals.includes(sg.id)) as signal (signal.id)}
                  <SignalCard signal={signal} isNew={signal.isNew} compact />
                {/each}
              </div>
            </section>
          {/if}

          <section aria-label="Recent activity" style="order: {order.activity * 10};">
            <div class="flex items-baseline justify-between gap-x-4 border-b-2 border-border-strong pb-1.5">
              <h2 class="font-display text-[22px] font-medium text-fg">Recent activity</h2>
              <a href="/timeline" class="text-link text-[11px] font-semibold uppercase tracking-[0.12em]">The ledger →</a>
            </div>
            {#if logsBlocked}
              <p class="mt-3 text-[13px] text-warning">{logsBlocked.title} — {logsBlocked.hint}</p>
            {:else if data.recentTimeline.length === 0}
              <p class="mt-3 text-[13px] text-fg-faint">No activity recorded in this range yet.</p>
            {:else}
              <ul class="divide-y divide-border/70 border-b border-border">
                {#each data.recentTimeline.slice(0, 6) as event (event.id)}
                  <li class="flex items-baseline gap-4 py-2.5 text-[13.5px]">
                    <span class="tnum w-14 shrink-0 text-[12px] text-fg-faint">{td.displayTime(event.occurredAt)}</span>
                    <span class="min-w-0 flex-1 truncate text-fg" title={event.title}>{event.title}</span>
                    {#if event.amount !== null && event.amount !== undefined}
                      <span class="tnum shrink-0 font-semibold text-fg">{event.amount >= 0 ? '+' : ''}{formatMoneyCompact(event.amount)}</span>
                    {:else}
                      <span class="shrink-0 text-[12px] text-fg-faint">{formatRelative(event.occurredAt)}</span>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </section>

              <!-- ── Beyond money: quiet linked rows ── -->
    <section aria-label="Beyond money" style="order: {order.beyond * 10};">
      <div class="border-b-2 border-border-strong pb-1.5">
        <h2 class="font-display text-[22px] font-medium text-fg">Beyond the wallet</h2>
      </div>
      <div class="grid grid-cols-1 gap-x-12 md:grid-cols-2">
        <!-- Crimes -->
        <a href="/crimes" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Crimes</span>
            <span class="block text-xs text-fg-faint">
              {#if logsBlocked}Unavailable with current permissions{:else if !data.crimes}No attempts in this range{:else}
                {data.crimes.attempts} attempt{data.crimes.attempts === 1 ? "" : "s"} · {data.crimes.successRate !== null ? Math.round(data.crimes.successRate * 100) + "% success" : "rate —"}
              {/if}
            </span>
          </span>
          <span class="tnum shrink-0 text-[15px] font-semibold text-fg">{logsBlocked || !data.crimes || data.crimes.totalValue === null ? "" : formatMoneyCompact(data.crimes.totalValue)}</span>
        </a>
        <!-- Combat -->
        <a href="/combat" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Combat</span>
            <span class="block text-xs text-fg-faint">
              {#if attacksBlocked}Unavailable with current permissions{:else if !data.combat}No attacks in this range{:else}
                Outgoing attacks {data.combat.attacksMade} · Outgoing wins {data.combat.outgoingWins}
              {/if}
            </span>
          </span>
          <span class="shrink-0 text-[13px] text-fg-faint">{#if !attacksBlocked && data.combat}Successful defenses {data.combat.incomingDefended}{/if}</span>
        </a>
        <!-- Progression: one concise glimpse (full analysis on /progression) -->
        <a href="/progression" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Training</span>
            <span class="block text-xs text-fg-faint">
              {#if data.progression.battlestatGain.value === null}No stat history in this range{:else}
                +{formatNumberCompact(data.progression.battlestatGain.value)} battlestats in range
                {#if data.progression.energyTrained.value !== null}· {formatNumberCompact(data.progression.energyTrained.value)} energy trained{/if}
              {/if}
            </span>
          </span>
          <span class="shrink-0 text-[13px] text-fg-faint">estimated · inferred</span>
        </a>
        <!-- Faction -->
        <a href="/faction" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Faction</span>
            <span class="block text-xs text-fg-faint">
              {#if !data.faction}No faction membership{:else}
                {data.faction.name ?? "—"} · {#if data.faction.lastWar}{data.faction.lastWar.result === "ongoing" ? "war ongoing" : "last war: " + data.faction.lastWar.result}{:else}no wars in range{/if}
              {/if}
            </span>
          </span>
          <span class="tnum shrink-0 text-[15px] font-semibold text-fg">{data.faction ? formatMoneyCompact(data.faction.myPayouts) : ""}</span>
        </a>
        <!-- Drugs -->
        <a href="/drugs" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Drug use</span>
            <span class="block text-xs text-fg-faint">
              {#if logsBlocked}Unavailable with current permissions{:else if data.drugsUsed.value === null || data.drugsUsed.value === undefined}No logged use in this range{:else}
                {data.drugsUsed.value} use{data.drugsUsed.value === 1 ? "" : "s"} in range · consumption value estimated
              {/if}
            </span>
          </span>
          <span class="shrink-0"><ConfidenceBadge meta={data?.confidence?.drugs} /></span>
        </a>
        <!-- Travel -->
        <a href="/travel" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Travel profit</span>
            <span class="block text-xs text-fg-faint">Estimated from catalog prices — never exact</span>
          </span>
          <span class="flex shrink-0 items-center gap-2">
            <ConfidenceBadge meta={data?.confidence?.travelProfit} />
            <span class="tnum text-[15px] font-semibold {logsBlocked ? 'text-fg' : (data.travelProfit.value === null || data.travelProfit.value >= 0) ? 'text-positive' : 'text-negative'}">
              {logsBlocked ? "" : formatKpiValue(data.travelProfit)}
            </span>
          </span>
        </a>
        <!-- Timeline -->
        <a href="/timeline" class="group flex items-baseline justify-between gap-4 border-b border-border/60 py-3 transition-colors hover:bg-surface/40">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-fg group-hover:text-accent">Timeline</span>
            <span class="block text-xs text-fg-faint">Every log and event, in order</span>
          </span>
          <span class="shrink-0 text-fg-faint" aria-hidden="true">→</span>
        </a>
      </div>
    </section>
        </div>

        <!-- Bulletin rail -->
        <div class="min-w-0 space-y-8 lg:col-span-4">
          {#if commandCenter}
            <Bulletin items={commandCenter.items} maxItems={3} />
          {/if}
          <section aria-label="Progression in brief">
            <div class="flex items-baseline justify-between gap-3 border-b-2 border-border-strong pb-1.5">
              <h2 class="kicker">Progression</h2>
              <a href="/progression" class="text-link text-[11px] font-semibold uppercase tracking-[0.12em]">Full analysis →</a>
            </div>
            <p class="font-display mt-3 text-[16px] leading-relaxed text-fg" title="Battlestats gained today from hourly Torn snapshots">
              {#if todaySummary?.progression?.battlestatGain.value != null}
                Today's training added <span class="serif-num font-semibold text-positive">{formatSignedNumberCompact(todaySummary.progression.battlestatGain.value)}</span> battlestat points
                across <span class="serif-num font-semibold">{todaySummary.progression.sessions} session{todaySummary.progression.sessions === 1 ? "" : "s"}</span>{#if todaySummary.progression.energyTrained.value !== null}, on <span class="serif-num font-semibold">~{formatNumberCompact(todaySummary.progression.energyTrained.value)}</span> energy trained{/if}.
              {:else if data.progression.battlestatGain.value !== null}
                <span class="serif-num font-semibold text-positive">+{formatNumberCompact(data.progression.battlestatGain.value)}</span> battlestats in {period}.
              {:else}
                No stat history in this range yet.
              {/if}
            </p>
            <p class="mt-1 text-[12px] text-fg-faint">Estimated · inferred from hourly snapshots and bar history.</p>
          </section>
          <GoalsMini goals={goals} />
        </div>
      </div>
    {/if}
  {/if}
</div>
