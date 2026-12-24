import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { z } from "zod";
import { ANALYST_EVIDENCE_CLASSES, type AnalystClaim, type AnalystEvidenceClass } from "@tornscope/shared";
import { claimFromFact, type AnalystFact } from "@tornscope/analytics";

/**
 * 2.18.4/2.18.5 — provider-independent AI adapter contract + optional
 * OpenAI-compatible HTTP implementation. Zero new runtime dependencies:
 * node:http(s), node:dns, node:net and Zod only.
 *
 * Security invariants:
 *  - No provider is hardcoded; `AI_ANALYST_ENABLED` defaults to false.
 *  - SSRF-guarded URL (https only outside loopback dev, no credentials/query,
 *    all DNS-resolved addresses must be public unicast).
 *  - DNS pinning: the exact validated IP is supplied to the HTTP transport's
 *    `lookup` hook while hostname/TLS SNI/Host stay intact, eliminating the
 *    DNS-rebinding TOCTOU gap. Redirects are refused (no second destination,
 *    no credential forwarding).
 *  - Bounded timeout, response bytes and token budget; no secrets in logs,
 *    audit rows or API responses.
 */
export interface AiProviderRequest {
  systemPrompt: string;
  userPrompt: string;
  /** Compact JSON of read-only tool facts — no keys, no raw journal rows. */
  evidenceJson: string;
}

export interface AiProviderClaimDraft {
  text: string;
  evidenceClass: AnalystEvidenceClass;
  metric: string;
  tool: string;
  window: string;
  asOf: number;
  numericValue: number | null;
}

export interface AiProviderResult {
  model: string;
  claims: AiProviderClaimDraft[];
}

export interface AiProvider {
  readonly id: string;
  readonly model: string;
  ask(req: AiProviderRequest): Promise<AiProviderResult>;
}

export const AI_PROVIDER_TIMEOUT_MS = 8_000;
export const AI_PROVIDER_MAX_BYTES = 64 * 1024;

const ProviderClaimSchema = z.object({
  text: z.string().trim().min(1).max(400),
  evidenceClass: z.enum(ANALYST_EVIDENCE_CLASSES),
  metric: z.string().min(1).max(80),
  tool: z.string().min(1).max(80),
  window: z.string().min(1).max(32),
  asOf: z.number().int().positive(),
  numericValue: z.number().finite().nullable(),
}).strict();
const ProviderResponseSchema = z.object({ claims: z.array(ProviderClaimSchema).max(12) }).strict();

function isPrivateIpv4(a: number, b: number, c: number): boolean {
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113);
}

function isPublicIpv6(ip: string): boolean {
  // Strict allowlist: global unicast 2000::/3, with IPv4-mapped/unspecified/
  // loopback/link-local/ULA/multicast/documentation/Teredo/6to4 excluded.
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice(7);
    if (tail.includes(".")) {
      const p = tail.split(".").map(Number);
      if (p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        return !isPrivateIpv4(p[0]!, p[1]!, p[2]!);
      }
    } else {
      const hex = tail.split(":");
      if (hex.length >= 2) {
        const hi = parseInt(hex[hex.length - 2]!, 16);
        const lo = parseInt(hex[hex.length - 1]!, 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          return !isPrivateIpv4(hi >> 8, hi & 255, lo >> 8);
        }
      }
    }
    return false;
  }
  const first = parseInt(ip.split(":")[0] || "0", 16);
  if (Number.isNaN(first) || first < 0x2000 || first > 0x3fff) return false;
  if (ip.startsWith("2001:db8:")) return false; // documentation
  if (ip.startsWith("2001:0:")) return false;   // Teredo (encapsulates IPv4)
  if (ip.startsWith("2002:")) return false;     // 6to4 (encapsulates IPv4)
  return true;
}

/** True for private, loopback, link-local, multicast or reserved addresses (IPv4 and IPv6). */
export function isPrivateIp(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(clean) === 6) return !isPublicIpv6(clean);
  const parts = clean.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return isPrivateIpv4(parts[0]!, parts[1]!, parts[2]!);
}

export interface PinnedProviderEndpoint {
  endpoint: string;
  url: URL;
  /** Validated IP that the HTTP transport is pinned to (no second DNS lookup). */
  address: string;
  family: 4 | 6;
  isLoopbackDev: boolean;
}

function parseProviderUrl(rawUrl: string): { url: URL; isLoopbackDev: boolean } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("AI_ANALYST_BASE_URL must be a valid URL");
  }
  const host = url.hostname.toLowerCase();
  const isLoopbackHost = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const isLoopbackDev = process.env.NODE_ENV !== "production" && isLoopbackHost;
  if (isLoopbackDev && url.protocol !== "http:") throw new Error("Loopback provider URLs must use plain http in local development");
  if (url.protocol !== "https:" && !isLoopbackDev) throw new Error("AI_ANALYST_BASE_URL must use https");
  if (url.username || url.password || url.search || url.hash) throw new Error("AI_ANALYST_BASE_URL must not contain credentials, query or fragment");
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    throw new Error("AI_ANALYST_BASE_URL host is not permitted");
  }
  return { url, isLoopbackDev };
}

/** Resolve and validate ALL DNS answers, returning a pinnable endpoint. */
export async function resolvePinnedEndpoint(rawUrl: string): Promise<PinnedProviderEndpoint> {
  const { url, isLoopbackDev } = parseProviderUrl(rawUrl);
  const records = await lookup(url.hostname.toLowerCase(), { all: true });
  if (records.length === 0) throw new Error("AI_ANALYST_BASE_URL could not be resolved");
  if (!isLoopbackDev && records.some((r) => isPrivateIp(r.address))) {
    throw new Error("AI_ANALYST_BASE_URL resolves to a non-public address");
  }
  const chosen = records[0]!;
  const family: 4 | 6 = isIP(chosen.address) === 6 ? 6 : 4;
  return { endpoint: url.toString().replace(/\/+$/, ""), url, address: chosen.address, family, isLoopbackDev };
}

/** SSRF guard: https-only outside loopback dev; all DNS answers must be public. */
export async function validateProviderEndpoint(rawUrl: string): Promise<string> {
  return (await resolvePinnedEndpoint(rawUrl)).endpoint;
}

/** Single pinned HTTP request; refuses redirects, caps bytes and enforces timeout. */
function requestPinned(
  pinned: PinnedProviderEndpoint,
  path: string,
  headers: Record<string, string>,
  payload: string,
  timeoutMs: number
): Promise<{ status: number; body: string }> {
  const { url, address, family, isLoopbackDev } = pinned;
  const isHttpDev = url.protocol === "http:" && isLoopbackDev;
  const transport = isHttpDev ? http : https;
  const port = url.port ? Number(url.port) : isHttpDev ? 80 : 443;
  const options: https.RequestOptions = {
    protocol: url.protocol,
    hostname: url.hostname,
    port,
    path,
    method: "POST",
    headers: { ...headers, host: url.host, "content-length": Buffer.byteLength(payload) },
    // DNS pinning: never perform a second lookup at connect time. Node still
    // uses `hostname` for TLS SNI + certificate verification and we preserve
    // the original HTTP Host header, so HTTPS hostname validation is intact.
    lookup: ((_hostname: string, opts: unknown, cb: (...args: never[]) => void) => {
      const entry = { address, family };
      if (typeof opts === "object" && opts !== null && (opts as { all?: boolean }).all) {
        (cb as unknown as (err: null, entries: typeof entry[]) => void)(null, [entry]);
      } else {
        (cb as unknown as (err: null, addr: string, fam: number) => void)(null, address, family);
      }
    }) as http.RequestOptions["lookup"],
    servername: isHttpDev ? undefined : url.hostname,
    timeout: timeoutMs,
  };
  return new Promise((resolve, reject) => {
    const req = transport.request(
      options as http.RequestOptions,
      (res) => {
        if (res.statusCode != null && res.statusCode >= 300 && res.statusCode < 400) {
          res.destroy();
          reject(new Error("Provider redirects are refused"));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > AI_PROVIDER_MAX_BYTES) {
            res.destroy();
            reject(new Error("Provider response exceeded the byte budget"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("Provider request timed out")));
    req.on("error", reject);
    req.end(payload);
  });
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id = "openai-compatible";
  readonly model: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly pin?: PinnedProviderEndpoint;

  constructor(opts: { endpoint: string; apiKey: string; model: string; pin?: PinnedProviderEndpoint }) {
    this.endpoint = opts.endpoint.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.pin = opts.pin;
  }

  async ask(req: AiProviderRequest): Promise<AiProviderResult> {
    const pinned = this.pin ?? (await resolvePinnedEndpoint(this.endpoint));
    const path = pinned.url.pathname.replace(/\/+$/, "") + "/chat/completions";
    const payload = JSON.stringify({
      model: this.model,
      temperature: 0,
      max_tokens: 900,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: req.systemPrompt },
        { role: "user", content: req.userPrompt },
      ],
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const res = await Promise.race([
      requestPinned(pinned, path, { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` }, payload, AI_PROVIDER_TIMEOUT_MS),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Provider request timed out")), AI_PROVIDER_TIMEOUT_MS);
      }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (res.status < 200 || res.status >= 300) throw new Error(`Provider returned HTTP ${res.status}`);
    const parsed = JSON.parse(res.body) as { choices?: Array<{ message?: { content?: string } }> };
    const content = parsed.choices?.[0]?.message?.content;
    if (!content) throw new Error("Provider returned no content");
    const claims = ProviderResponseSchema.parse(JSON.parse(content)).claims;
    return { model: this.model, claims };
  }
}

/** Lower rank = stronger evidence. Promotion to a stronger class is forbidden. */
const EVIDENCE_CERTAINTY_RANK: Record<AnalystEvidenceClass, number> = {
  verified_data: 0,
  calculated_metric: 1,
  historical_observation: 2,
  estimate: 3,
  inference: 4,
  missing_information: 5,
};

/**
 * 2.18.5: provider-authored text and evidence labels are UNTRUSTED. Only the
 * cited read-only fact is authoritative: claim text and evidenceClass are
 * deterministically synthesized from that fact (`claimFromFact`). Drafts with
 * a conflicting numeric value or an attempt to promote an estimate/inference
 * to a stronger evidence class are rejected outright. A valid citation can
 * never legitimize unrelated or fabricated prose.
 */
export function draftToClaim(draft: AiProviderClaimDraft, facts: readonly AnalystFact[]): AnalystClaim | null {
  const fact = facts.find(
    (f) => f.metric === draft.metric && f.tool === draft.tool && f.window === draft.window && f.asOf === draft.asOf
  );
  if (!fact) return null;
  const factNumeric = fact.numericValue ?? (typeof fact.value === "number" ? fact.value : null);
  if (draft.numericValue != null && (factNumeric == null || Math.abs(factNumeric - draft.numericValue) > 1e-6)) return null;
  if (EVIDENCE_CERTAINTY_RANK[draft.evidenceClass] < EVIDENCE_CERTAINTY_RANK[fact.evidenceClass]) {
    return null; // rejected attempt to relabel an estimate/inference as verified data
  }
  // Deterministic text + evidence class from the authoritative fact only.
  return claimFromFact(fact);
}

export interface ProviderConfiguration {
  enabled: boolean;
  configured: boolean;
  provider: AiProvider | null;
  error: string | null;
}

/** Read env lazily so tests can vary configuration without module reloads. */
export async function getConfiguredProvider(): Promise<ProviderConfiguration> {
  const enabled = process.env.AI_ANALYST_ENABLED === "true";
  const baseUrl = process.env.AI_ANALYST_BASE_URL;
  const apiKey = process.env.AI_ANALYST_API_KEY;
  const model = process.env.AI_ANALYST_MODEL;
  if (!enabled) return { enabled: false, configured: false, provider: null, error: null };
  if (!baseUrl || !apiKey || !model) {
    return { enabled: true, configured: false, provider: null, error: "Provider is enabled but AI_ANALYST_BASE_URL, AI_ANALYST_API_KEY or AI_ANALYST_MODEL is missing" };
  }
  try {
    // Resolve and pin once at configuration time; ask() then connects directly
    // to this validated IP (no DNS rebinding window).
    const pin = await resolvePinnedEndpoint(baseUrl);
    return {
      enabled: true,
      configured: true,
      provider: new OpenAiCompatibleProvider({ endpoint: pin.endpoint, apiKey, model, pin }),
      error: null,
    };
  } catch (err) {
    return { enabled: true, configured: false, provider: null, error: (err as Error).message };
  }
}
