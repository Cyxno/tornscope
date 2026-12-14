/**
 * Market module — the 2.14.3 Trading Companion behavior, moved behind
 * the module contract unchanged: read-only TornScope context on the
 * Item Market, Bazaar and Trade pages. It never clicks Torn controls,
 * never sends or accepts trades, never touches the Torn API, and holds
 * no Torn credential — only the revocable pairing token in manager
 * storage (see core/gm-bridge.ts + core/settings.ts).
 *
 * F5 fix carried over from the audit: the page signature is recorded
 * only after a fetch succeeds (or a deterministic no-fetch state was
 * rendered). A failed fetch therefore retries on the next dispatch —
 * bounded by a short failure backoff so persistent errors cannot turn
 * Torn page churn into a request hammer.
 */
import type {
  CompanionBazaarContextResponse,
  CompanionItemContextView,
  CompanionTradeContextResponse,
  CompanionTradeSideView,
} from "@tornscope/shared";
import { CompanionApiError } from "../core/api-client.js";
import { isInsecureHttpUrl, normalizeApiBase, type CompanionSettings } from "../core/settings.js";
import type { CompanionModule, ModuleContext, PageDispatchInfo } from "../core/registry.js";
import { fmtAge, fmtGateReason, fmtInt, fmtMoney, fmtPct, fmtSignedMoney } from "../format.js";
import { detectPageKind, pageSignature, parsePage, type ParsedPage } from "../parsers/parsers.js";
import { chip, confidenceChipClass, el, liquidityChipClass, row } from "../ui/widgets.js";

const FAILURE_BACKOFF_MS = 5_000;

function describeError(err: unknown): string {
  if (err instanceof CompanionApiError) return err.message;
  return "Something went wrong while loading TornScope context.";
}

export class MarketModule implements CompanionModule {
  readonly id = "market";
  readonly title = "Market";
  readonly requiredScopes = ["context:read", "watchlist:write"] as const;
  readonly pageKinds = ["itemMarket", "bazaar", "trade"] as const;

  private lastSignature = "";
  private inFlight = false;
  private dirtyDuringFlight = false;
  private dirtyForce = false;
  private lastFailureAt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCtx: ModuleContext | null = null;
  private lastPage: PageDispatchInfo | null = null;

  init(): void {
    /* stateless at init; first render happens on page dispatch */
  }

  destroy(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.lastCtx = null;
    this.lastPage = null;
  }

  async onSettingsSaved(ctx: ModuleContext): Promise<void> {
    this.lastSignature = "";
    this.lastFailureAt = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.lastPage && this.lastCtx === ctx) {
      await this.refresh(ctx, { ...this.lastPage, force: true });
    }
  }

  async onPage(ctx: ModuleContext, page: PageDispatchInfo): Promise<void> {
    this.lastCtx = ctx;
    this.lastPage = page;
    await this.refresh(ctx, page);
  }

  /** Force a re-render of the last dispatched page (menu command, watchlist add). */
  async refreshForced(ctx: ModuleContext): Promise<void> {
    this.lastSignature = "";
    this.lastFailureAt = 0;
    const page = this.lastPage ?? { kind: detectPageKind(location.pathname), force: true };
    await this.refresh(ctx, page, true);
  }

  private async refresh(ctx: ModuleContext, page: PageDispatchInfo, forceOverride = false): Promise<void> {
    const shell = ctx.shell;
    const force = forceOverride || page.force;
    if (this.inFlight) {
      this.dirtyDuringFlight = true;
      this.dirtyForce = this.dirtyForce || force;
      return;
    }
    const settings: CompanionSettings = ctx.settings();
    const kind = detectPageKind(location.pathname);
    this.lastPage = { kind, force };
    if (!kind) {
      shell.showMessage("TornScope Companion: open an item-market, bazaar, or trade page to see context. Use the ⚙ menu (userscript menu) for settings.");
      return;
    }
    let parsed: ParsedPage;
    try {
      parsed = parsePage(kind, document as unknown as Parameters<typeof parsePage>[1], {
        hash: location.hash,
        search: location.search,
      });
    } catch {
      shell.showMessage("TornScope Companion: this page could not be read yet.");
      return;
    }
    const signature = pageSignature(parsed);
    if (!force && signature === this.lastSignature) return;

    // Bounded retry after a failed fetch (F5): same content inside the
    // backoff window waits for one scheduled retry; CHANGED content
    // (SPA navigation to a new page) attempts immediately.
    if (!force && this.lastFailureAt > 0 && Date.now() - this.lastFailureAt < FAILURE_BACKOFF_MS) {
      this.scheduleRetry(ctx);
      return;
    }

    const commitSignature = (): void => {
      this.lastSignature = signature;
      this.lastFailureAt = 0;
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
    };

    if (!normalizeApiBase(settings.apiBase, { allowInsecureHttp: settings.allowInsecureHttp }) || !settings.token) {
      if (settings.token && settings.apiBase && !settings.allowInsecureHttp && isInsecureHttpUrl(settings.apiBase)) {
        shell.showMessage("This TornScope URL uses unencrypted HTTP, so the pairing token is not sent. Switch to an https:// instance URL, or tick “Allow insecure HTTP” in ⚙ settings if you understand the risk.");
      } else {
        shell.showMessage("Pair this Companion first: click ⚙ in the panel (or the userscript menu) and enter your TornScope URL + pairing token from TornScope Settings → TornScope Companion.");
      }
      shell.setStatus("unknown");
      commitSignature();
      return;
    }

    this.inFlight = true;
    shell.showLoading();
    try {
      if (kind === "itemMarket") {
        if (parsed.itemIds.length === 0) {
          shell.showMessage("No items recognised on this page yet.", "ts-note");
          commitSignature();
          return;
        }
        const resp = await ctx.api.fetchItemContexts(settings, parsed.itemIds);
        this.renderItems(ctx, resp.items, parsed.singleItemId, resp.generatedAt);
      } else if (kind === "bazaar") {
        if (parsed.bazaarLines.length === 0) {
          shell.showMessage("No bazaar stock recognised on this page.", "ts-note");
          commitSignature();
          return;
        }
        const resp = await ctx.api.fetchBazaarContext(settings, parsed.bazaarLines);
        this.renderBazaar(ctx, resp, parsed.skippedLines, resp.generatedAt);
      } else {
        const input: Parameters<typeof ctx.api.fetchTradeContext>[1] = {};
        if (parsed.tradeOwn?.length) input.own = parsed.tradeOwn;
        if (parsed.tradeCounterparty?.length) input.counterparty = parsed.tradeCounterparty;
        if (parsed.tradeUnlabeled?.length) input.unlabeled = parsed.tradeUnlabeled;
        if (!input.own && !input.counterparty && !input.unlabeled) {
          shell.showMessage("No trade items recognised on this page yet.", "ts-note");
          commitSignature();
          return;
        }
        const resp = await ctx.api.fetchTradeContext(settings, input);
        this.renderTrade(ctx, resp, parsed.skippedLines, resp.generatedAt);
      }
      shell.setStatus("ok");
      commitSignature();
    } catch (err) {
      this.lastFailureAt = Date.now();
      if (err instanceof CompanionApiError && err.kind === "unauthorized") shell.setStatus("bad");
      shell.showError(describeError(err));
      /* signature intentionally NOT committed — next dispatch retries (F5) */
    } finally {
      this.inFlight = false;
      if (this.dirtyDuringFlight) {
        const wasForced = this.dirtyForce;
        this.dirtyDuringFlight = false;
        this.dirtyForce = false;
        void this.refresh(ctx, { kind, force: wasForced });
      }
    }
  }

  private scheduleRetry(ctx: ModuleContext): void {
    if (this.retryTimer) return;
    const remaining = Math.max(0, FAILURE_BACKOFF_MS - (Date.now() - this.lastFailureAt)) + 50;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      const page = this.lastPage;
      if (page && this.lastCtx === ctx) void this.refresh(ctx, page);
    }, remaining);
  }

  private addToWatchlist(ctx: ModuleContext, itemId: number): void {
    const settings = ctx.settings();
    ctx.shell.showLoading();
    void ctx.api
      .addToWatchlist(settings, itemId)
      .then(async () => {
        this.lastSignature = "";
        this.lastFailureAt = 0;
        const page = this.lastPage ?? { kind: detectPageKind(location.pathname), force: true };
        await this.refresh(ctx, page, true);
      })
      .catch((err: unknown) => ctx.shell.showError(describeError(err)));
  }

  /* ------------------------------------------------------------------ */
  /* Rendering (moved from the 2.14.3 panel, behavior unchanged)         */
  /* ------------------------------------------------------------------ */

  private renderItemCard(ctx: ModuleContext, item: CompanionItemContextView, nowSec: number, showAddButton: boolean): HTMLElement {
    const card = el("div", "ts-card");
    const nameRow = el("div");
    nameRow.appendChild(el("span", "ts-name", item.name ?? `Item #${item.itemId}`));
    card.appendChild(nameRow);

    const chips = el("div");
    if (item.opportunityScore !== null) {
      chip(chips, `Score ${item.opportunityScore}`, "accent");
      // AUD-46 review: disclose the confidence cap like web does — factors
      // above the cap are not part of the shown score.
      if (item.scoreCap != null && item.scoreCap < 100) chip(chips, `capped at ${item.scoreCap}`, "warn");
    }
    chip(chips, `Data ${item.dataConfidence}`, confidenceChipClass(item.dataConfidence));
    chip(chips, `Liquidity ${item.liquidityTier}`, liquidityChipClass(item.liquidityTier));
    if (item.onWatchlist) chip(chips, "Watchlist", "good");
    card.appendChild(chips);

    row(card, "Current price", fmtMoney(item.currentPrice));
    row(card, "Reference (30d median)", fmtMoney(item.referencePrice));
    row(card, "Deviation", fmtPct(item.deviationPct));
    row(card, "Theoretical net / unit", fmtSignedMoney(item.theoreticalNetPerUnit));
    row(card, "Margin after fees", fmtPct(item.theoreticalNetPct));
    row(card, "Observations (30d)", fmtInt(item.points30d));
    row(card, "Last observation", fmtAge(item.lastObservedAt, nowSec));
    // 2.15.2 P0.4: render the evaluation detail the API already sends
    // (no new endpoint, no client-side math). Nulls stay honest.
    if (item.min30d !== null && item.max30d !== null) {
      row(card, "30d range", `${fmtMoney(item.min30d)} – ${fmtMoney(item.max30d)}`);
    }
    if (item.average30d !== null) {
      row(card, "30d average", fmtMoney(item.average30d) + (item.volatilityCv30d !== null ? ` · CV ${item.volatilityCv30d.toFixed(2)}` : ""));
    }
    if (item.opportunityScore !== null && item.scoreFactors.length > 0) {
      const short: Record<string, string> = {
        deviation: "Dev",
        margin: "Margin",
        confidence: "Conf",
        freshness: "Fresh",
        liquidity: "Liq",
        volatility: "Vol",
      };
      row(card, "Score factors", item.scoreFactors.map((f) => `${short[f.key] ?? f.key} ${f.points}/${f.max}`).join(" · "));
    }
    if (item.signals.length > 0) {
      const labels: Record<string, string> = {
        sharp_7d_drop: "Sharp 7d drop",
        sharp_7d_rise: "Sharp 7d rise",
        below_30d_range: "Below 30d range",
        above_30d_range: "Above 30d range",
      };
      row(card, "Signals", item.signals.map((s) => labels[s] ?? s).join(" · "));
    }
    if (item.dataConfidence === "partial" && item.confidenceReasons.length > 0) {
      row(card, "Confidence notes", item.confidenceReasons.map(fmtGateReason).join("; "));
    }

    if (item.opportunityScore === null) {
      const why = el("div", "ts-note ts-warn");
      why.textContent =
        "Opportunity score unavailable: " +
        (item.gateReasons.length ? item.gateReasons.map(fmtGateReason).join("; ") : "insufficient data") +
        ". No score is shown until the data gates pass.";
      card.appendChild(why);
    } else {
      card.appendChild(el("div", "ts-note", "Score ranks theoretical candidates — it is not a profit probability."));
    }

    for (const t of item.priceTargets) {
      const label = `${t.direction === "below" ? "≤" : "≥"} ${fmtMoney(t.thresholdPrice)}` +
        (t.satisfiedNow === null ? " (no current price)" : t.satisfiedNow ? " — reached" : "");
      row(card, "Your price target", label);
    }

    if (showAddButton && !item.onWatchlist) {
      const btn = el("button", "ts-btn primary", "+ Add to TornScope watchlist");
      btn.style.marginTop = "7px";
      btn.addEventListener("click", () => this.addToWatchlist(ctx, item.itemId));
      card.appendChild(btn);
    }
    return card;
  }

  private renderItems(ctx: ModuleContext, items: CompanionItemContextView[], singleItemId: number | null, nowSec: number): void {
    const b = ctx.shell.clearBody();
    const single = singleItemId !== null ? items.find((i) => i.itemId === singleItemId) : undefined;
    const ordered = single ? [single, ...items.filter((i) => i.itemId !== single.itemId)] : items;
    if (ordered.length === 0) {
      b.appendChild(el("div", "ts-note", "No TornScope data for the items on this page yet."));
      return;
    }
    const shown = single ? ordered.slice(0, 1) : ordered.slice(0, 12);
    for (const item of shown) b.appendChild(this.renderItemCard(ctx, item, nowSec, true));
    if (!single && ordered.length > shown.length) {
      b.appendChild(el("div", "ts-note", `Showing ${shown.length} of ${ordered.length} items — open an item page for full detail.`));
    }
    b.appendChild(
      el("div", "ts-note", "Reference = median of Torn's reported daily market prices in TornScope snapshots. Theoretical figures assume the preset sale fee; they are not sale guarantees.")
    );
  }

  private renderSide(
    parent: HTMLElement,
    title: string,
    side: CompanionTradeSideView,
    opts: { costLabel: string; proceedsLabel: string }
  ): void {
    parent.appendChild(el("div", "ts-sec", title));
    const table = el("table", "ts-table");
    const headRow = el("tr");
    for (const h of ["Item", "Qty", "Market", "Purchase", "Est. net"]) {
      headRow.appendChild(el("th", undefined, h));
    }
    table.appendChild(headRow);
    for (const line of side.lines) {
      const tr = el("tr");
      // 2.15.2: per-line deal context is already on the wire — surface the
      // score (or its absence) compactly next to the item name.
      const ctxSuffix =
        line.context.opportunityScore !== null
          ? ` (Score ${line.context.opportunityScore})`
          : line.context.dataConfidence === "partial"
            ? " (thin data)"
            : "";
      tr.append(
        el("td", undefined, (line.name ?? `Item #${line.itemId}`) + ctxSuffix),
        el("td", undefined, fmtInt(line.quantity)),
        el("td", undefined, fmtMoney(line.marketValue)),
        el("td", undefined, fmtMoney(line.purchaseValue)),
        el("td", undefined, fmtSignedMoney(line.estimatedNetProceeds))
      );
      table.appendChild(tr);
    }
    parent.appendChild(table);
    const totals = el("div");
    row(totals, "Market value", side.marketValueTotal === null ? "unavailable" : fmtMoney(side.marketValueTotal) + (side.marketValueComplete ? "" : " (partial)"), true);
    row(totals, opts.costLabel, side.purchaseValueTotal === null ? "unknown" : fmtMoney(side.purchaseValueTotal) + (side.purchaseValueComplete ? "" : " (partial)"));
    row(totals, opts.proceedsLabel, side.estimatedNetTotal === null ? "unavailable" : fmtSignedMoney(side.estimatedNetTotal) + (side.estimatedNetComplete ? "" : " (partial)"));
    parent.appendChild(totals);
  }

  private renderTrade(ctx: ModuleContext, resp: CompanionTradeContextResponse, skippedLines: number, _nowSec: number): void {
    void _nowSec;
    const b = ctx.shell.clearBody();
    b.appendChild(el("div", "ts-sec", "Trade receipt — TornScope valuation"));
    const opts = { costLabel: "Purchase value (known)", proceedsLabel: "Estimated proceeds after fees" };
    if (resp.own) this.renderSide(b, "Your items", resp.own, opts);
    if (resp.counterparty) this.renderSide(b, "Counterparty items", resp.counterparty, opts);
    if (resp.unlabeled) {
      this.renderSide(b, "Trade items (side not recognised)", resp.unlabeled, opts);
      b.appendChild(el("div", "ts-note ts-warn", "Page structure did not expose which side offers these items — they are valued but not attributed."));
    }
    if (skippedLines > 0) {
      b.appendChild(el("div", "ts-note ts-warn", `${skippedLines} row(s) skipped: quantity not recognised.`));
    }
    b.appendChild(
      el(
        "div",
        "ts-note",
        `Market value = Torn catalog price. Purchase value uses your recorded TornScope cost basis only (unknown stays unknown). Estimated proceeds sell at the 30d reference median with the Item Market fee preset (${resp.feeBps} bps) — theoretical, not a guaranteed sale. Money amounts in the trade form are not included. Nothing here sends or accepts a trade.`
      )
    );
  }

  private renderBazaar(ctx: ModuleContext, resp: CompanionBazaarContextResponse, skippedLines: number, _nowSec: number): void {
    void _nowSec;
    const b = ctx.shell.clearBody();
    b.appendChild(el("div", "ts-sec", "Your bazaar — TornScope valuation"));
    const table = el("table", "ts-table");
    const headRow = el("tr");
    for (const h of ["Item", "Qty", "Market", "Known cost", "Est. net"]) headRow.appendChild(el("th", undefined, h));
    table.appendChild(headRow);
    for (const line of resp.lines) {
      const tr = el("tr");
      const ctxSuffix =
        line.context.opportunityScore !== null
          ? ` (Score ${line.context.opportunityScore})`
          : line.context.dataConfidence === "partial"
            ? " (thin data)"
            : "";
      tr.append(
        el("td", undefined, (line.name ?? `Item #${line.itemId}`) + ctxSuffix),
        el("td", undefined, fmtInt(line.quantity)),
        el("td", undefined, fmtMoney(line.marketValue)),
        el("td", undefined, line.knownCostBasis === null ? "unknown" : fmtMoney(line.knownCostBasis)),
        el("td", undefined, fmtSignedMoney(line.estimatedNetProceeds))
      );
      table.appendChild(tr);
    }
    b.appendChild(table);
    const totals = el("div");
    row(totals, "Stock market value", resp.stockMarketValueTotal === null ? "unavailable" : fmtMoney(resp.stockMarketValueTotal) + (resp.stockMarketValueComplete ? "" : " (partial)"), true);
    row(totals, "Known historical cost", resp.knownCostBasisTotal === null ? "unknown" : fmtMoney(resp.knownCostBasisTotal) + (resp.knownCostBasisComplete ? "" : " (partial)"));
    row(totals, "Estimated net (bazaar fees)", resp.estimatedNetTotal === null ? "unavailable" : fmtSignedMoney(resp.estimatedNetTotal) + (resp.estimatedNetComplete ? "" : " (partial)"));
    b.appendChild(totals);
    if (skippedLines > 0) {
      b.appendChild(el("div", "ts-note ts-warn", `${skippedLines} row(s) skipped: quantity not recognised.`));
    }
    b.appendChild(
      el(
        "div",
        "ts-note",
        `Unknown cost stays unknown — the current market price is never substituted for historical cost. Estimated net sells at the 30d reference median with the bazaar fee preset (${resp.feeBps} bps).`
      )
    );
  }
}

export function createMarketModule(): MarketModule {
  return new MarketModule();
}
