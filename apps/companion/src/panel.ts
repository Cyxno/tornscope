/**
 * Companion overlay panel (shadow DOM — Torn.com CSS cannot leak in and
 * panel CSS cannot leak out). Graphite Ledger visual language with
 * Paper/Ink theme variants. All server-supplied strings are rendered via
 * textContent (never innerHTML): item names are untrusted input here.
 */
import type {
  CompanionBazaarContextResponse,
  CompanionItemContextView,
  CompanionTradeContextResponse,
  CompanionTradeSideView,
} from "@tornscope/shared";
import { fmtAge, fmtGateReason, fmtInt, fmtMoney, fmtPct, fmtSignedMoney } from "./format.js";
import type { CompanionSettings } from "./gm.js";

const CSS = `
:host { all: initial; }
.ts-root {
  --bg: #1d1c1a; --panel: #262522; --panel2: #2e2c29; --ink: #ece7df;
  --muted: #a49c8f; --line: #403d37; --accent: #2dd4bf; --accent-dim: #134e4a;
  --warn: #f5b454; --bad: #f87171; --good: #34d399;
  font-family: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
  color-scheme: dark;
}
.ts-root[data-theme="paper"] {
  --bg: #f7f3ec; --panel: #fffdf8; --panel2: #f1ebdf; --ink: #292620;
  --muted: #756c5e; --line: #ddd3bf; --accent: #0f766e; --accent-dim: #ccfbf1;
  --warn: #b45309; --bad: #b91c1c; --good: #047857;
  color-scheme: light;
}
.ts-root[data-theme="ink"] {
  --bg: #101110; --panel: #171817; --panel2: #1e1f1e; --ink: #e8e6e1;
  --muted: #8f8d87; --line: #2c2d2b; --accent: #2dd4bf; --accent-dim: #134e4a;
}
.ts-panel {
  position: fixed; right: 14px; bottom: 14px; z-index: 2147483000;
  width: min(380px, calc(100vw - 28px)); max-height: min(72vh, 640px);
  display: flex; flex-direction: column;
  background: var(--panel); color: var(--ink);
  border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0,0,0,.45);
  font-size: 13px; line-height: 1.45; overflow: hidden;
}
.ts-head {
  display: flex; align-items: center; gap: 8px; padding: 9px 12px;
  background: var(--bg); border-bottom: 1px solid var(--line); cursor: pointer;
  user-select: none;
}
.ts-title { font-weight: 650; letter-spacing: .02em; font-size: 13px; }
.ts-title em { color: var(--accent); font-style: normal; }
.ts-head .spacer { flex: 1; }
.ts-btn {
  background: var(--panel2); color: var(--ink); border: 1px solid var(--line);
  border-radius: 7px; padding: 3px 9px; font-size: 12px; cursor: pointer;
}
.ts-btn:hover { border-color: var(--accent); }
.ts-btn.primary { background: var(--accent-dim); border-color: var(--accent); color: var(--ink); }
.ts-gear { background: none; border: none; color: var(--muted); cursor: pointer; font-size: 14px; padding: 2px 4px; }
.ts-body { overflow-y: auto; padding: 10px 12px 12px; }
.ts-card { background: var(--panel2); border: 1px solid var(--line); border-radius: 9px; padding: 9px 10px; margin-bottom: 8px; }
.ts-name { font-weight: 650; font-size: 13px; }
.ts-sub { color: var(--muted); font-size: 11px; }
.ts-row { display: flex; justify-content: space-between; gap: 10px; padding: 1.5px 0; }
.ts-row .k { color: var(--muted); }
.ts-row .v { font-variant-numeric: tabular-nums; text-align: right; }
.ts-total { border-top: 1px solid var(--line); margin-top: 5px; padding-top: 5px; font-weight: 650; }
.chip {
  display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 11px;
  border: 1px solid var(--line); background: var(--bg); margin: 1px 2px 1px 0;
}
.chip.good { border-color: var(--good); color: var(--good); }
.chip.warn { border-color: var(--warn); color: var(--warn); }
.chip.bad { border-color: var(--bad); color: var(--bad); }
.chip.accent { border-color: var(--accent); color: var(--accent); }
.ts-note { color: var(--muted); font-size: 11px; margin-top: 6px; }
.ts-err { color: var(--bad); }
.ts-warn { color: var(--warn); }
.ts-sec { font-weight: 650; margin: 8px 0 4px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.ts-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.ts-table td, .ts-table th { padding: 3px 4px; border-bottom: 1px solid var(--line); text-align: right; font-variant-numeric: tabular-nums; }
.ts-table td:first-child, .ts-table th:first-child { text-align: left; }
.ts-table th { color: var(--muted); font-weight: 600; }
.ts-input {
  width: 100%; box-sizing: border-box; background: var(--bg); color: var(--ink);
  border: 1px solid var(--line); border-radius: 7px; padding: 6px 8px; font-size: 12px; margin: 3px 0 8px;
}
.ts-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }
.ts-hidden { display: none !important; }
`;

export interface PanelCallbacks {
  onAddToWatchlist(itemId: number): void;
  onSaveSettings(settings: CompanionSettings): void;
  onTestConnection(): void;
  onOpenSettings(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(parent: HTMLElement, key: string, value: string, strong = false): void {
  const r = el("div", "ts-row");
  r.append(el("span", "k", key), el("span", "v", value));
  if (strong) r.classList.add("ts-total");
  parent.appendChild(r);
}

function chip(parent: HTMLElement, text: string, cls: string): void {
  parent.appendChild(el("span", `chip ${cls}`, text));
}

function confidenceChipClass(c: string): string {
  return c === "complete" ? "good" : c === "partial" ? "warn" : "bad";
}

function liquidityChipClass(t: string): string {
  return t === "strong" ? "good" : t === "moderate" ? "accent" : t === "limited" ? "warn" : "bad";
}

export class CompanionPanel {
  private readonly shadow: ShadowRoot;
  private readonly root: HTMLElement;
  private readonly body: HTMLElement;
  private readonly head: HTMLElement;
  private collapsed = false;
  private callbacks: PanelCallbacks | null = null;

  constructor() {
    const host = document.createElement("div");
    host.id = "ts-companion-host";
    // Minimal footprint on the page: fixed wrapper ignores pointer events
    // except on the panel itself, so Torn controls underneath stay usable.
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483000;";
    this.shadow = host.attachShadow({ mode: "closed" });
    const style = el("style");
    style.textContent = CSS;
    this.root = el("div", "ts-root");
    this.root.setAttribute("data-theme", "graphite");
    const panel = el("div", "ts-panel");
    panel.style.pointerEvents = "auto";
    this.head = el("div", "ts-head");
    const title = el("span", "ts-title");
    title.innerHTML = "";
    const t1 = document.createElement("span");
    t1.textContent = "TornScope ";
    const t2 = document.createElement("em");
    t2.textContent = "Companion";
    title.append(t1, t2);
    const spacer = el("span", "spacer");
    const gear = el("button", "ts-gear", "⚙");
    gear.title = "Companion settings";
    gear.addEventListener("click", (e) => {
      e.stopPropagation();
      this.callbacks?.onOpenSettings();
    });
    const toggle = el("button", "ts-btn", "–");
    toggle.title = "Collapse panel";
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setCollapsed(!this.collapsed);
    });
    this.head.append(title, spacer, gear, toggle);
    this.head.addEventListener("click", () => this.setCollapsed(!this.collapsed));
    this.body = el("div", "ts-body");
    panel.append(this.head, this.body);
    this.root.appendChild(panel);
    this.shadow.append(style, this.root);
    document.documentElement.appendChild(host);
  }

  setCallbacks(cb: PanelCallbacks): void {
    this.callbacks = cb;
  }

  setTheme(theme: "graphite" | "paper" | "ink"): void {
    this.root.setAttribute("data-theme", theme);
  }

  private setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.body.classList.toggle("ts-hidden", collapsed);
  }

  mount(): void {
    this.setCollapsed(false);
  }

  private clearBody(): HTMLElement {
    this.body.textContent = "";
    return this.body;
  }

  showLoading(): void {
    const b = this.clearBody();
    b.appendChild(el("div", "ts-sub", "Loading TornScope context…"));
  }

  showMessage(text: string, cls = ""): void {
    const b = this.clearBody();
    b.appendChild(el("div", cls, text));
  }

  showError(text: string): void {
    this.showMessage(text, "ts-err");
  }

  showSettings(current: CompanionSettings): void {
    const b = this.clearBody();
    const title = el("div", "ts-sec", "Companion settings");
    b.appendChild(title);

    const baseLabel = el("label", "ts-label", "TornScope URL");
    const baseInput = el("input", "ts-input") as HTMLInputElement;
    baseInput.placeholder = "https://your-tornscope.example.com";
    baseInput.value = current.apiBase;
    baseInput.type = "url";

    const tokenLabel = el("label", "ts-label", "Pairing token");
    const tokenInput = el("input", "ts-input") as HTMLInputElement;
    tokenInput.placeholder = "tsc_… (from TornScope Settings → Trading Companion)";
    tokenInput.value = current.token;
    tokenInput.type = "password";
    tokenInput.autocomplete = "off";

    const themeLabel = el("label", "ts-label", "Theme");
    const themeSelect = el("select", "ts-input") as HTMLSelectElement;
    for (const t of ["auto", "graphite", "paper", "ink"]) {
      const opt = document.createElement("option");
      opt.value = t;
      opt.textContent = t;
      if (current.theme === t) opt.selected = true;
      themeSelect.appendChild(opt);
    }

    const saveBtn = el("button", "ts-btn primary", "Save");
    saveBtn.addEventListener("click", () => {
      this.callbacks?.onSaveSettings({ apiBase: baseInput.value, token: tokenInput.value, theme: themeSelect.value });
    });
    const testBtn = el("button", "ts-btn", "Test connection");
    testBtn.addEventListener("click", () => this.callbacks?.onTestConnection());
    const btnRow = el("div");
    btnRow.style.cssText = "display:flex;gap:8px;margin-top:4px;";
    btnRow.append(saveBtn, testBtn);

    const note = el(
      "div",
      "ts-note",
      "The token is stored only in your userscript manager (never in this page), is revocable in TornScope Settings, and grants read access plus watchlist-add only. Your Torn API key is never involved."
    );
    b.append(baseLabel, baseInput, tokenLabel, tokenInput, themeLabel, themeSelect, btnRow, note);
    this.setCollapsed(false);
  }

  renderItemCard(ctx: CompanionItemContextView, nowSec: number, showAddButton: boolean): HTMLElement {
    const card = el("div", "ts-card");
    const nameRow = el("div");
    nameRow.appendChild(el("span", "ts-name", ctx.name ?? `Item #${ctx.itemId}`));
    card.appendChild(nameRow);

    const chips = el("div");
    if (ctx.opportunityScore !== null) {
      chip(chips, `Score ${ctx.opportunityScore}`, "accent");
    }
    chip(chips, `Data ${ctx.dataConfidence}`, confidenceChipClass(ctx.dataConfidence));
    chip(chips, `Liquidity ${ctx.liquidityTier}`, liquidityChipClass(ctx.liquidityTier));
    if (ctx.onWatchlist) chip(chips, "Watchlist", "good");
    card.appendChild(chips);

    row(card, "Current price", fmtMoney(ctx.currentPrice));
    row(card, "Reference (30d median)", fmtMoney(ctx.referencePrice));
    row(card, "Deviation", fmtPct(ctx.deviationPct));
    row(card, "Theoretical net / unit", fmtSignedMoney(ctx.theoreticalNetPerUnit));
    row(card, "Margin after fees", fmtPct(ctx.theoreticalNetPct));
    row(card, "Observations (30d)", fmtInt(ctx.points30d));
    row(card, "Last observation", fmtAge(ctx.lastObservedAt, nowSec));

    if (ctx.opportunityScore === null) {
      const why = el("div", "ts-note ts-warn");
      why.textContent =
        "Opportunity score unavailable: " +
        (ctx.gateReasons.length ? ctx.gateReasons.map(fmtGateReason).join("; ") : "insufficient data") +
        ". No score is shown until the data gates pass.";
      card.appendChild(why);
    } else {
      const note = el("div", "ts-note", "Score ranks theoretical candidates — it is not a profit probability.");
      card.appendChild(note);
    }

    for (const t of ctx.priceTargets) {
      const label = `${t.direction === "below" ? "≤" : "≥"} ${fmtMoney(t.thresholdPrice)}` +
        (t.satisfiedNow === null ? " (no current price)" : t.satisfiedNow ? " — reached" : "");
      row(card, "Your price target", label);
    }

    if (showAddButton && !ctx.onWatchlist && this.callbacks) {
      const btn = el("button", "ts-btn primary", "+ Add to TornScope watchlist");
      btn.style.marginTop = "7px";
      btn.addEventListener("click", () => this.callbacks?.onAddToWatchlist(ctx.itemId));
      card.appendChild(btn);
    }
    return card;
  }

  renderItems(items: CompanionItemContextView[], singleItemId: number | null, nowSec: number): void {
    const b = this.clearBody();
    const single = singleItemId !== null ? items.find((i) => i.itemId === singleItemId) : undefined;
    const ordered = single ? [single, ...items.filter((i) => i.itemId !== single.itemId)] : items;
    if (ordered.length === 0) {
      b.appendChild(el("div", "ts-note", "No TornScope data for the items on this page yet."));
      return;
    }
    const shown = single ? ordered.slice(0, 1) : ordered.slice(0, 12);
    for (const ctx of shown) b.appendChild(this.renderItemCard(ctx, nowSec, true));
    if (!single && ordered.length > shown.length) {
      b.appendChild(el("div", "ts-note", `Showing ${shown.length} of ${ordered.length} items — open an item page for full detail.`));
    }
    const note = el("div", "ts-note", "Reference = median of Torn's reported daily market prices in TornScope snapshots. Theoretical figures assume the preset sale fee; they are not sale guarantees.");
    b.appendChild(note);
  }

  private renderSide(
    parent: HTMLElement,
    title: string,
    side: CompanionTradeSideView,
    nowSec: number,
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
      tr.append(
        el("td", undefined, line.name ?? `Item #${line.itemId}`),
        el("td", undefined, fmtInt(line.quantity)),
        el("td", undefined, fmtMoney(line.marketValue)),
        el("td", undefined, fmtMoney(line.purchaseValue)),
        el("td", undefined, fmtSignedMoney(line.estimatedNetProceeds))
      );
      table.appendChild(tr);
      void nowSec;
    }
    parent.appendChild(table);
    const totals = el("div");
    row(totals, "Market value", side.marketValueTotal === null ? "unavailable" : fmtMoney(side.marketValueTotal) + (side.marketValueComplete ? "" : " (partial)"), true);
    row(totals, opts.costLabel, side.purchaseValueTotal === null ? "unknown" : fmtMoney(side.purchaseValueTotal) + (side.purchaseValueComplete ? "" : " (partial)"));
    row(totals, opts.proceedsLabel, side.estimatedNetTotal === null ? "unavailable" : fmtSignedMoney(side.estimatedNetTotal) + (side.estimatedNetComplete ? "" : " (partial)"));
    parent.appendChild(totals);
  }

  renderTrade(resp: CompanionTradeContextResponse, skippedLines: number, nowSec: number): void {
    const b = this.clearBody();
    b.appendChild(el("div", "ts-sec", "Trade receipt — TornScope valuation"));
    const opts = { costLabel: "Purchase value (known)", proceedsLabel: "Estimated proceeds after fees" };
    if (resp.own) this.renderSide(b, "Your items", resp.own, nowSec, opts);
    if (resp.counterparty) this.renderSide(b, "Counterparty items", resp.counterparty, nowSec, opts);
    if (resp.unlabeled) {
      this.renderSide(b, "Trade items (side not recognised)", resp.unlabeled, nowSec, opts);
      b.appendChild(el("div", "ts-note ts-warn", "Page structure did not expose which side offers these items — they are valued but not attributed."));
    }
    if (skippedLines > 0) {
      b.appendChild(el("div", "ts-note ts-warn", `${skippedLines} row(s) skipped: quantity not recognised.`));
    }
    const note = el(
      "div",
      "ts-note",
      `Market value = Torn catalog price. Purchase value uses your recorded TornScope cost basis only (unknown stays unknown). Estimated proceeds sell at the 30d reference median with the Item Market fee preset (${resp.feeBps} bps) — theoretical, not a guaranteed sale. Money amounts in the trade form are not included. Nothing here sends or accepts a trade.`
    );
    b.appendChild(note);
  }

  renderBazaar(resp: CompanionBazaarContextResponse, skippedLines: number, nowSec: number): void {
    const b = this.clearBody();
    b.appendChild(el("div", "ts-sec", "Your bazaar — TornScope valuation"));
    const table = el("table", "ts-table");
    const headRow = el("tr");
    for (const h of ["Item", "Qty", "Market", "Known cost", "Est. net"]) headRow.appendChild(el("th", undefined, h));
    table.appendChild(headRow);
    for (const line of resp.lines) {
      const tr = el("tr");
      tr.append(
        el("td", undefined, line.name ?? `Item #${line.itemId}`),
        el("td", undefined, fmtInt(line.quantity)),
        el("td", undefined, fmtMoney(line.marketValue)),
        el("td", undefined, line.knownCostBasis === null ? "unknown" : fmtMoney(line.knownCostBasis)),
        el("td", undefined, fmtSignedMoney(line.estimatedNetProceeds))
      );
      table.appendChild(tr);
      void nowSec;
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
    const note = el(
      "div",
      "ts-note",
      `Unknown cost stays unknown — the current market price is never substituted for historical cost. Estimated net sells at the 30d reference median with the bazaar fee preset (${resp.feeBps} bps).`
    );
    b.appendChild(note);
  }
}
