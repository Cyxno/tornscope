/**
 * Companion API client — GM_xmlhttpRequest only. The pairing token is sent
 * as a Bearer header to the configured TornScope origin and nowhere else:
 * no cookies, no Torn.com endpoints, no logging of the token or payloads
 * beyond the request path. Errors surface as typed codes the panel can
 * explain without leaking server internals.
 */
import type {
  CompanionBazaarContextResponse,
  CompanionItemContextResponse,
  CompanionTradeContextResponse,
} from "@tornscope/shared";
import { gmXmlHttpRequest, normalizeApiBase, type CompanionSettings } from "./gm.js";

export class CompanionApiError extends Error {
  constructor(
    readonly kind: "not_configured" | "unauthorized" | "forbidden" | "disabled" | "network" | "server" | "bad_response",
    message: string
  ) {
    super(message);
    this.name = "CompanionApiError";
  }
}

function postJson<T>(settings: CompanionSettings, path: string, body: unknown): Promise<T> {
  const apiBase = normalizeApiBase(settings.apiBase);
  if (!apiBase) {
    return Promise.reject(
      new CompanionApiError("not_configured", "Set your TornScope URL in Companion settings first.")
    );
  }
  if (!settings.token) {
    return Promise.reject(
      new CompanionApiError("unauthorized", "No pairing token saved — paste one from TornScope Settings → Trading Companion.")
    );
  }
  return new Promise<T>((resolve, reject) => {
    gmXmlHttpRequest({
      method: "POST",
      url: `${apiBase}${path}`,
      timeout: 15_000,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${settings.token}`,
      },
      data: JSON.stringify(body),
      onload: (res) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(res.responseText);
        } catch {
          reject(new CompanionApiError("bad_response", `Unexpected response (HTTP ${res.status}) from TornScope.`));
          return;
        }
        if (res.status === 401 || res.status === 403) {
          reject(new CompanionApiError("unauthorized", "Pairing token rejected — re-pair from TornScope Settings."));
          return;
        }
        if (res.status === 404) {
          reject(new CompanionApiError("disabled", "Trading Companion is disabled on this TornScope instance."));
          return;
        }
        if (res.status < 200 || res.status >= 300) {
          reject(new CompanionApiError("server", `TornScope returned HTTP ${res.status}.`));
          return;
        }
        resolve(parsed as T);
      },
      onerror: () => reject(new CompanionApiError("network", "Could not reach your TornScope instance.")),
      ontimeout: () => reject(new CompanionApiError("network", "TornScope request timed out.")),
    });
  });
}

export function fetchItemContexts(settings: CompanionSettings, itemIds: number[]): Promise<CompanionItemContextResponse> {
  return postJson<CompanionItemContextResponse>(settings, "/api/companion/context/items", { itemIds });
}

interface WireLine {
  itemId: number;
  quantity: number;
}

/**
 * Parser lines carry a display `name`; the strict server schemas accept
 * only {itemId, quantity}. Strip everything else at the wire boundary
 * (smoke-test finding: sending `name` made Bazaar/Trade answer 400).
 */
function toWireLines(lines: ReadonlyArray<{ itemId: number; quantity: number }>): WireLine[] {
  return lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity }));
}

export function fetchTradeContext(
  settings: CompanionSettings,
  input: { own?: Array<{ itemId: number; quantity: number }>; counterparty?: Array<{ itemId: number; quantity: number }>; unlabeled?: Array<{ itemId: number; quantity: number }> }
): Promise<CompanionTradeContextResponse> {
  return postJson<CompanionTradeContextResponse>(settings, "/api/companion/context/trade", {
    ...(input.own?.length ? { own: toWireLines(input.own) } : {}),
    ...(input.counterparty?.length ? { counterparty: toWireLines(input.counterparty) } : {}),
    ...(input.unlabeled?.length ? { unlabeled: toWireLines(input.unlabeled) } : {}),
  });
}

export function fetchBazaarContext(
  settings: CompanionSettings,
  stock: Array<{ itemId: number; quantity: number }>
): Promise<CompanionBazaarContextResponse> {
  return postJson<CompanionBazaarContextResponse>(settings, "/api/companion/context/bazaar", { stock: toWireLines(stock) });
}

export function addToWatchlist(
  settings: CompanionSettings,
  itemId: number
): Promise<{ itemId: number; onWatchlist: boolean; reactivated: boolean }> {
  return postJson(settings, "/api/companion/watchlist", { itemId });
}
