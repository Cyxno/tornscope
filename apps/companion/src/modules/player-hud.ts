/**
 * Player HUD module (2.15.1) — global strip + Player tab.
 *
 * Data comes exclusively from `POST /api/companion/player/state`
 * (scope `player:read`): bars/cooldowns/travel/status/upcoming with
 * per-section live/stale/unavailable states. The module holds no Torn
 * credential and makes no Torn calls; countdowns render from the
 * absolute timestamps the server already computed (`fullAt`, `endsAt`)
 * against a skew-corrected local clock.
 *
 * Rendering split (shell-owned): the strip lives in the shell's
 * dedicated HUD slot (never inside moduleBody/settingsBody), the
 * Player tab renders into moduleBody like every other module. Market
 * renders can therefore never destroy the strip (and vice versa).
 */
import type {
  CompanionPlayerSection,
  CompanionPlayerStateResponse,
  LiveBar,
} from "@tornscope/shared";
import { CompanionApiError } from "../core/api-client.js";
import type { CompanionModule, ModuleContext, PageDispatchInfo } from "../core/registry.js";
import { chip, el, row } from "../ui/widgets.js";

const BAR_ICONS: Record<string, string> = { energy: "⚡", nerve: "💪", happy: "🍀", life: "❤️" };
const BAR_LABELS: Record<string, string> = { energy: "Energy", nerve: "Nerve", happy: "Happy", life: "Life" };
const COOLDOWN_LABELS: Record<string, string> = { drug: "Drug", booster: "Booster", medical: "Medical" };

/** Seconds remaining until an absolute unix-seconds timestamp (≥0). */
export function remainingSeconds(endsAtSec: number | null | undefined, nowMs: number): number | null {
  if (endsAtSec === null || endsAtSec === undefined) return null;
  return Math.max(0, Math.floor(endsAtSec - nowMs / 1000));
}

/** Compact countdown: "ready" handled by callers; here mm:ss / h:mm:ss. */
export function formatRemaining(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return h > 0 ? `${h}:${mm}:${String(sec).padStart(2, "0")}` : `${mm}:${String(sec).padStart(2, "0")}`;
}

/** Exponential-ish poll backoff ladder (seconds), capped. */
export function backoffDelaySeconds(step: number): number {
  return [5, 15, 45, 90][Math.min(Math.max(0, step), 3)]!;
}

function barText(bar: LiveBar, nowMs: number): string {
  const parts = [`${bar.current}/${bar.max}`];
  if (bar.overCap > 0) parts.push(`(+${bar.overCap})`);
  if (bar.regenState === "regenerating" && bar.fullAt !== null) {
    const rem = remainingSeconds(bar.fullAt, nowMs);
    if (rem !== null) parts.push(`full ${formatRemaining(rem)}`);
  } else if (bar.regenState === "full") {
    parts.push("full");
  }
  return parts.join(" ");
}

export class PlayerHudModule implements CompanionModule {
  readonly id = "playerHud";
  readonly title = "Player";
  readonly requiredScopes = ["player:read"] as const;
  readonly pageKinds = [] as const;

  private ctx: ModuleContext | null = null;
  private state: CompanionPlayerStateResponse | null = null;
  private skewMs = 0;
  private lastPollAt = 0;
  private inFlight = false;
  private backoffStep = 0;
  private backoffUntil = 0;
  private scopeDenied = false;
  private alertedKeys = new Set<string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private onVisibilityChange = (): void => {
    if (!this.ctx) return;
    if (typeof document !== "undefined" && document.hidden) {
      this.stopTimers();
    } else {
      this.startTimers();
      void this.poll(this.ctx);
    }
  };

  init(ctx: ModuleContext): void {
    this.ctx = ctx;
    this.updateStripVisibility();
    this.startTimers();
    void this.poll(ctx);
  }

  destroy(): void {
    this.stopTimers();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.ctx?.shell.setHudStripVisible(false);
    this.ctx = null;
    this.state = null;
    this.alertedKeys.clear();
  }

  private startTimers(): void {
    if (!this.ctx || this.pollTimer !== null) return;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.pollTimer = setInterval(() => {
      if (this.ctx && !document.hidden) void this.poll(this.ctx);
    }, 45_000);
    this.tickTimer = setInterval(() => {
      if (this.ctx && !document.hidden) this.render(this.ctx);
    }, 1_000);
  }

  private stopTimers(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private styledNowMs(): number {
    return Date.now() + this.skewMs;
  }

  private updateStripVisibility(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const settings = ctx.settings();
    const enabled = settings.modules[this.id] !== false;
    // hudStrip preference lands with the settings slice; until the
    // field exists the strip follows module enablement.
    const hudStrip = (settings as { hudStrip?: boolean }).hudStrip !== false;
    ctx.shell.setHudStripVisible(enabled && hudStrip);
  }

  async onSettingsSaved(ctx: ModuleContext): Promise<void> {
    this.ctx = ctx;
    this.scopeDenied = false;
    this.backoffStep = 0;
    this.backoffUntil = 0;
    this.lastPollAt = 0;
    this.updateStripVisibility();
    if (ctx.settings().modules[this.id] === false) {
      this.stopTimers();
      return;
    }
    this.startTimers();
    await this.poll(ctx);
  }

  async onPage(ctx: ModuleContext, _page: PageDispatchInfo): Promise<void> {
    this.ctx = ctx;
    this.updateStripVisibility();
    if (ctx.settings().modules[this.id] === false) {
      this.stopTimers();
      return;
    }
    this.startTimers();
    if (Date.now() - this.lastPollAt > 20_000) {
      await this.poll(ctx);
    } else if (this.state) {
      this.render(ctx);
    }
  }

  private async poll(ctx: ModuleContext): Promise<void> {
    if (this.inFlight || this.scopeDenied) return;
    if (Date.now() < this.backoffUntil) return;
    this.inFlight = true;
    try {
      const fresh = await ctx.api.fetchPlayerState(ctx.settings());
      this.state = fresh;
      this.skewMs = fresh.serverTime * 1000 - Date.now();
      this.lastPollAt = Date.now();
      this.backoffStep = 0;
      this.backoffUntil = 0;
      this.fireDueAlerts(ctx, fresh);
    } catch (err) {
      if (err instanceof CompanionApiError && err.kind === "forbidden") {
        this.scopeDenied = true;
      } else {
        this.backoffUntil = Date.now() + backoffDelaySeconds(this.backoffStep) * 1000;
        this.backoffStep += 1;
      }
    } finally {
      this.inFlight = false;
    }
    this.render(ctx);
  }

  private fireDueAlerts(ctx: ModuleContext, fresh: CompanionPlayerStateResponse): void {
    const nowMs = this.styledNowMs();
    for (const item of fresh.upcoming) {
      const key = `${item.id}:${item.at}`;
      if (this.alertedKeys.has(key)) continue;
      const rem = remainingSeconds(item.at, nowMs);
      if (rem !== null && rem <= 60) {
        this.alertedKeys.add(key);
        ctx.notify.show(item.title, `Due in ${formatRemaining(rem)}`);
      }
    }
    if (this.alertedKeys.size > 500) this.alertedKeys.clear();
  }

  private render(ctx: ModuleContext): void {
    this.updateStripVisibility();
    this.renderStrip(ctx);
    if (ctx.settings().activeModule === this.id) {
      this.renderTab(ctx);
    }
  }

  private renderStrip(ctx: ModuleContext): void {
    const strip = ctx.shell.hudStripEl();
    strip.textContent = "";
    const settings = ctx.settings();
    if (settings.modules[this.id] === false) return;
    const nowMs = this.styledNowMs();
    const state = this.state;
    if (this.scopeDenied) {
      strip.appendChild(el("span", "ts-hud-item ts-hud-warn", "Player HUD needs the player:read scope — re-pair with a Player HUD token."));
      return;
    }
    if (!state) {
      strip.appendChild(el("span", "ts-hud-item ts-hud-dim", "Player HUD loading…"));
      return;
    }
    if (state.bars.state === "live" || state.bars.state === "stale") {
      for (const key of ["energy", "nerve", "happy", "life"] as const) {
        const bar = state.bars.data[key];
        if (!bar) continue;
        const label = `${BAR_ICONS[key] ?? ""} ${BAR_LABELS[key]} ${barText(bar, nowMs)}`;
        strip.appendChild(el("span", "ts-hud-item", label));
      }
    } else {
      strip.appendChild(el("span", "ts-hud-item ts-hud-dim", `Bars unavailable — ${state.bars.reason}`));
    }
    if (state.cooldowns.state === "live" || state.cooldowns.state === "stale") {
      for (const kind of ["drug", "booster", "medical"] as const) {
        const cd = state.cooldowns.data[kind];
        if (!cd) continue;
        const rem = cd.state === "ready" ? null : remainingSeconds(cd.endsAt, nowMs);
        strip.appendChild(
          el("span", `ts-hud-item${cd.state === "ready" ? "" : " ts-hud-dim"}`, rem === null ? `${COOLDOWN_LABELS[kind]} ready` : `${COOLDOWN_LABELS[kind]} ${formatRemaining(rem)}`)
        );
      }
    }
    if (state.travel.state === "live" || state.travel.state === "stale") {
      const t = state.travel.data;
      if (t.state === "traveling" || t.state === "abroad") {
        const where = t.country ? ` ${t.country}` : "";
        const rem = t.landsAt !== null ? remainingSeconds(t.landsAt, nowMs) : null;
        strip.appendChild(el("span", "ts-hud-item", `✈${where}${rem !== null ? ` · lands ${formatRemaining(rem)}` : ""}`));
      }
    }
    if (state.bars.state === "stale" || state.cooldowns.state === "stale" || state.travel.state === "stale") {
      strip.appendChild(el("span", "ts-hud-item ts-hud-warn", "(stale)"));
    }
  }

  private sectionNote<T>(section: CompanionPlayerSection<T>): string {
    return section.state === "unavailable" ? section.reason : "";
  }

  private renderTab(ctx: ModuleContext): void {
    const b = ctx.shell.clearBody();
    const nowMs = this.styledNowMs();
    const state = this.state;
    b.appendChild(el("div", "ts-sec", "Player"));
    if (this.scopeDenied) {
      b.appendChild(el("div", "ts-note ts-warn", "This pairing token lacks the player:read scope. Create a token with Player HUD in TornScope Settings → TornScope Companion and paste it here."));
      return;
    }
    if (!state) {
      b.appendChild(el("div", "ts-sub", "Loading player state…"));
      return;
    }

    if (state.player.state === "live" || state.player.state === "stale") {
      const p = state.player.data;
      const bits = [p.name ?? "Player", p.level !== null ? `level ${p.level}` : null, p.status ? p.status.state : null].filter(Boolean);
      b.appendChild(el("div", "ts-name", bits.join(" · ")));
      if (p.status?.state && p.status.state !== "Okay") {
        b.appendChild(el("div", "ts-note ts-warn", `${p.status.state}${p.status.until ? ` · until ${new Date(p.status.until * 1000).toLocaleTimeString()}` : ""}`));
      }
    } else {
      b.appendChild(el("div", "ts-note", `Player status unavailable — ${this.sectionNote(state.player)}`));
    }

    b.appendChild(el("div", "ts-sec", "Bars"));
    if (state.bars.state === "unavailable") {
      b.appendChild(el("div", "ts-note", `Bars unavailable — ${state.bars.reason}.`));
    } else {
      for (const key of ["energy", "nerve", "happy", "life"] as const) {
        const bar = state.bars.data[key];
        if (!bar) {
          row(b, BAR_LABELS[key]!, "unavailable");
          continue;
        }
        const suffix = bar.regenState === "regenerating" && bar.fullAt !== null
          ? ` · full in ${formatRemaining(remainingSeconds(bar.fullAt, nowMs) ?? 0)}`
          : bar.regenState === "full" ? " · full" : "";
        row(b, BAR_LABELS[key]!, `${barText(bar, nowMs)}${suffix}`);
      }
    }

    b.appendChild(el("div", "ts-sec", "Cooldowns"));
    if (state.cooldowns.state === "unavailable") {
      b.appendChild(el("div", "ts-note", `Cooldowns unavailable — ${state.cooldowns.reason}.`));
    } else {
      for (const kind of ["drug", "booster", "medical"] as const) {
        const cd = state.cooldowns.data[kind];
        if (!cd) row(b, COOLDOWN_LABELS[kind]!, "unavailable");
        else if (cd.state === "ready") row(b, COOLDOWN_LABELS[kind]!, "ready");
        else row(b, COOLDOWN_LABELS[kind]!, formatRemaining(remainingSeconds(cd.endsAt, nowMs) ?? 0));
      }
    }

    b.appendChild(el("div", "ts-sec", "Travel"));
    if (state.travel.state === "unavailable") {
      b.appendChild(el("div", "ts-note", `Travel unavailable — ${state.travel.reason}.`));
    } else {
      const t = state.travel.data;
      const rem = t.landsAt !== null ? remainingSeconds(t.landsAt, nowMs) : null;
      row(b, "Status", t.state === "home" ? "Home" : `${t.state}${t.country ? ` · ${t.country}` : ""}${rem !== null ? ` · lands in ${formatRemaining(rem)}` : ""}`);
    }

    if (state.upcoming.length > 0) {
      b.appendChild(el("div", "ts-sec", "Upcoming"));
      for (const item of state.upcoming.slice(0, 6)) {
        const rem = remainingSeconds(item.at, nowMs);
        row(b, item.title, rem !== null ? `in ${formatRemaining(rem)}` : "");
      }
    }

    const chips = el("div");
    chip(chips, state.bars.state, state.bars.state === "unavailable" ? "bad" : state.bars.state === "stale" ? "warn" : "good");
    b.appendChild(chips);
    const ageSec = Math.max(0, Math.floor((Date.now() - state.generatedAt * 1000) / 1000));
    b.appendChild(el("div", "ts-note", `Updated ${ageSec}s ago · live TornScope cache (Torn calls: shared) · figures are your TornScope account data.`));
  }
}

export function createPlayerHudModule(): PlayerHudModule {
  return new PlayerHudModule();
}
