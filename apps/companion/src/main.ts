/**
 * TornScope Trading Companion — bootstrap.
 *
 * Read-only overlay on Torn.com item-market/bazaar/trade pages. It never
 * clicks Torn controls, never sends or accepts trades, never touches the
 * Torn API, and holds no Torn credential — only a revocable TornScope
 * pairing token in script-manager storage (see gm.ts).
 */
import {
  addToWatchlist,
  fetchBazaarContext,
  fetchItemContexts,
  fetchTradeContext,
  CompanionApiError,
} from "./api.js";
import { loadSettings, normalizeApiBase, saveSettings, gmRegisterMenuCommand, type CompanionSettings } from "./gm.js";
import { CompanionPanel } from "./panel.js";
import { detectPageKind, pageSignature, parsePage } from "./parsers.js";

let panel: CompanionPanel | null = null;
let lastSignature = "";
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;
let dirtyDuringFlight = false;

function resolveTheme(setting: string): "graphite" | "paper" | "ink" {
  if (setting === "paper" || setting === "ink" || setting === "graphite") return setting;
  const tornLight = /\blight\b/i.test(document.documentElement.className + " " + document.body.className);
  if (tornLight) return "paper";
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "paper" : "graphite";
}

function describeError(err: unknown): string {
  if (err instanceof CompanionApiError) return err.message;
  return "Something went wrong while loading TornScope context.";
}

async function refresh(force = false): Promise<void> {
  if (!panel || inFlight) return;
  const kind = detectPageKind(window.location.pathname);
  const settings = loadSettings();
  if (!kind) {
    panel.showMessage("TornScope Companion: open an item-market, bazaar, or trade page to see context. Use the ⚙ menu (userscript menu) for settings.");
    return;
  }
  const parsed = parsePage(kind, document as unknown as Parameters<typeof parsePage>[1], {
    hash: window.location.hash,
    search: window.location.search,
  });
  const signature = pageSignature(parsed);
  if (!force && signature === lastSignature) return;
  lastSignature = signature;

  if (!normalizeApiBase(settings.apiBase) || !settings.token) {
    panel.showMessage("Pair this Companion first: click ⚙ in the panel (or the userscript menu) and enter your TornScope URL + pairing token from TornScope Settings → Trading Companion.");
    return;
  }

  inFlight = true;
  panel.showLoading();
  try {
    if (kind === "itemMarket") {
      if (parsed.itemIds.length === 0) {
        panel.showMessage("No items recognised on this page yet.", "ts-note");
        return;
      }
      const resp = await fetchItemContexts(settings, parsed.itemIds);
      panel.renderItems(resp.items, parsed.singleItemId, resp.generatedAt);
    } else if (kind === "bazaar") {
      if (parsed.bazaarLines.length === 0) {
        panel.showMessage("No bazaar stock recognised on this page.", "ts-note");
        return;
      }
      const resp = await fetchBazaarContext(settings, parsed.bazaarLines);
      panel.renderBazaar(resp, parsed.skippedLines, resp.generatedAt);
    } else {
      const input: Parameters<typeof fetchTradeContext>[1] = {};
      if (parsed.tradeOwn?.length) input.own = parsed.tradeOwn;
      if (parsed.tradeCounterparty?.length) input.counterparty = parsed.tradeCounterparty;
      if (parsed.tradeUnlabeled?.length) input.unlabeled = parsed.tradeUnlabeled;
      if (!input.own && !input.counterparty && !input.unlabeled) {
        panel.showMessage("No trade items recognised on this page yet.", "ts-note");
        return;
      }
      const resp = await fetchTradeContext(settings, input);
      panel.renderTrade(resp, parsed.skippedLines, resp.generatedAt);
    }
  } catch (err) {
    panel.showError(describeError(err));
  } finally {
    inFlight = false;
    // Mutations that arrived mid-flight must not be dropped (review minor).
    if (dirtyDuringFlight) {
      dirtyDuringFlight = false;
      scheduleRefresh();
    }
  }
}

function scheduleRefresh(): void {
  if (inFlight) {
    dirtyDuringFlight = true;
    return;
  }
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refresh(), 400);
}

function openSettings(): void {
  panel?.showSettings(loadSettings());
}

async function testConnection(): Promise<void> {
  if (!panel) return;
  panel.showLoading();
  try {
    const settings = loadSettings();
    await fetchItemContexts(settings, [1]);
    panel.showMessage("Connection OK — token accepted by your TornScope instance.", "ts-note");
  } catch (err) {
    panel.showError(describeError(err));
  }
}

export function bootstrap(): void {
  if (document.getElementById("ts-companion-host")) return;
  panel = new CompanionPanel();
  panel.setTheme(resolveTheme(loadSettings().theme));
  panel.setCallbacks({
    onOpenSettings: openSettings,
    onSaveSettings: (s: CompanionSettings) => {
      saveSettings(s);
      panel?.setTheme(resolveTheme(s.theme));
      panel?.showMessage("Saved. Reloading context…", "ts-note");
      lastSignature = "";
      void refresh(true);
    },
    onTestConnection: () => void testConnection(),
    onAddToWatchlist: (itemId: number) => {
      const settings = loadSettings();
      panel?.showLoading();
      addToWatchlist(settings, itemId)
        .then(() => {
          lastSignature = "";
          return refresh(true);
        })
        .catch((err: unknown) => panel?.showError(describeError(err)));
    },
  });
  gmRegisterMenuCommand("TornScope Companion — settings", openSettings);
  gmRegisterMenuCommand("TornScope Companion — refresh", () => {
    lastSignature = "";
    void refresh(true);
  });

  const observer = new MutationObserver(scheduleRefresh);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", scheduleRefresh);
  window.addEventListener("popstate", scheduleRefresh);
  void refresh(true);
}

bootstrap();
