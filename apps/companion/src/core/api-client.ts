/**
 * Companion API client — manager transport only (via gm-bridge).
 * The pairing token is sent as a Bearer header to the configured
 * TornScope origin and nowhere else: no cookies, no Torn.com endpoints,
 * no logging of token or payloads. Errors surface as typed codes the
 * panel can explain without leaking server internals.
 */
import type {
  CompanionBazaarContextResponse,
  CompanionItemContextResponse,
  CompanionPlayerStateResponse,
  CompanionTradeContextResponse,
} from "@tornscope/shared";
import { gmHttpRequest, type GmHttpDetails, type GmHttpResponse } from "./gm-bridge.js";
import { normalizeApiBase } from "./settings.js";

export interface ApiSettings {
  apiBase: string;
  token: string;
  allowInsecureHttp?: boolean;
}

export type HttpTransport = (details: GmHttpDetails) => Promise<GmHttpResponse>;

export class CompanionApiError extends Error {
  constructor(
    readonly kind: "not_configured" | "unauthorized" | "forbidden" | "disabled" | "network" | "server" | "bad_response",
    message: string
  ) {
    super(message);
    this.name = "CompanionApiError";
  }
}

/** Pull the server's user-facing message out of the {error:{message}} envelope, if present. */
function extractServerErrorMessage(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== "object") return null;
  const err = (parsed as { error?: unknown }).error;
  if (!err || typeof err !== "object") return null;
  const msg = (err as { message?: unknown }).message;
  return typeof msg === "string" && msg.trim() ? msg.trim() : null;
}

export interface CompanionApi {
  fetchItemContexts(settings: ApiSettings, itemIds: number[]): Promise<CompanionItemContextResponse>;
  fetchTradeContext(
    settings: ApiSettings,
    input: { own?: WireLine[]; counterparty?: WireLine[]; unlabeled?: WireLine[] }
  ): Promise<CompanionTradeContextResponse>;
  fetchBazaarContext(settings: ApiSettings, stock: WireLine[]): Promise<CompanionBazaarContextResponse>;
  addToWatchlist(settings: ApiSettings, itemId: number): Promise<{ itemId: number; onWatchlist: boolean; reactivated: boolean }>;
  fetchPlayerState(settings: ApiSettings): Promise<CompanionPlayerStateResponse>;
}

export interface WireLine {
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

export function createCompanionApi(transport: HttpTransport = gmHttpRequest): CompanionApi {
  async function postJson<T>(settings: ApiSettings, path: string, body: unknown): Promise<T> {
    const apiBase = normalizeApiBase(settings.apiBase, { allowInsecureHttp: settings.allowInsecureHttp });
    if (!apiBase) {
      throw new CompanionApiError(
        "not_configured",
        settings.apiBase.trim()
          ? "Instance URL rejected: use an https:// TornScope URL (or explicitly allow insecure HTTP in settings)."
          : "Set your TornScope URL in Companion settings first."
      );
    }
    if (!settings.token) {
      throw new CompanionApiError("unauthorized", "No pairing token saved — paste one from TornScope Settings → TornScope Companion.");
    }
    let res: GmHttpResponse;
    try {
      res = await transport({
        method: "POST",
        url: `${apiBase}${path}`,
        timeout: 15_000,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${settings.token}`,
        },
        data: JSON.stringify(body),
      });
    } catch {
      throw new CompanionApiError("network", "Could not reach your TornScope instance.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.responseText);
    } catch {
      throw new CompanionApiError("bad_response", `Unexpected response (HTTP ${res.status}) from TornScope.`);
    }
    // The server distinguishes invalid token (403 "A valid Trading
    // Companion token is required.") from scope denial (403 "This
    // Companion token does not grant the '…' scope.") ONLY by the
    // envelope message — surface it instead of guessing from status
    // alone (1.8B: a revoked/stale token was misreported as a scope
    // problem, sending the user to hunt for a scope that was correct).
    const serverMessage = extractServerErrorMessage(parsed);
    if (res.status === 401) {
      throw new CompanionApiError("unauthorized", serverMessage ?? "Pairing token rejected — re-pair from TornScope Settings.");
    }
    if (res.status === 403) {
      if (serverMessage && /does not grant/i.test(serverMessage)) {
        throw new CompanionApiError(
          "forbidden",
          `${serverMessage} Re-pair with a token that includes it (Settings → TornScope Companion).`
        );
      }
      throw new CompanionApiError(
        "unauthorized",
        serverMessage
          ? `${serverMessage} Re-pair from TornScope Settings → TornScope Companion on this instance.`
          : "Pairing token rejected — re-pair from TornScope Settings."
      );
    }
    if (res.status === 404) {
      throw new CompanionApiError("disabled", "TornScope Companion is disabled on this instance.");
    }
    if (res.status < 200 || res.status >= 300) {
      throw new CompanionApiError("server", `TornScope returned HTTP ${res.status}.`);
    }
    return parsed as T;
  }

  return {
    fetchItemContexts: (settings, itemIds) =>
      postJson<CompanionItemContextResponse>(settings, "/api/companion/context/items", { itemIds }),
    fetchTradeContext: (settings, input) =>
      postJson<CompanionTradeContextResponse>(settings, "/api/companion/context/trade", {
        ...(input.own?.length ? { own: toWireLines(input.own) } : {}),
        ...(input.counterparty?.length ? { counterparty: toWireLines(input.counterparty) } : {}),
        ...(input.unlabeled?.length ? { unlabeled: toWireLines(input.unlabeled) } : {}),
      }),
    fetchBazaarContext: (settings, stock) =>
      postJson<CompanionBazaarContextResponse>(settings, "/api/companion/context/bazaar", { stock: toWireLines(stock) }),
    addToWatchlist: (settings, itemId) =>
      postJson(settings, "/api/companion/watchlist", { itemId }),
    fetchPlayerState: (settings) =>
      postJson<CompanionPlayerStateResponse>(settings, "/api/companion/player/state", {}),
  };
}

const defaultApi = createCompanionApi();

export const fetchItemContexts = defaultApi.fetchItemContexts;
export const fetchTradeContext = defaultApi.fetchTradeContext;
export const fetchBazaarContext = defaultApi.fetchBazaarContext;
export const addToWatchlist = defaultApi.addToWatchlist;
export const fetchPlayerState = defaultApi.fetchPlayerState;
