import { lookup } from "node:dns/promises";
import { z } from "zod";
import { ANALYST_EVIDENCE_CLASSES, type AnalystClaim, type AnalystEvidenceClass } from "@tornscope/shared";

/**
 * 2.18.4 — provider-independent AI adapter contract + optional
 * OpenAI-compatible HTTP implementation. Zero new runtime dependencies:
 * global `fetch`, AbortSignal.timeout, Zod and node:dns only.
 *
 * Security invariants:
 *  - No provider is hardcoded; `AI_ANALYST_ENABLED` defaults to false.
 *  - SSRF-guarded URL (https only outside loopback dev, no credentials/query,
 *    DNS-resolved addresses must be public unicast).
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

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const lower = ip.toLowerCase();
    return lower === "::" || lower === "::1" || lower.startsWith("fe80") || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("::ffff:127.");
  }
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19));
}

/** SSRF guard: https-only outside loopback dev; DNS must resolve to public IPs. */
export async function validateProviderEndpoint(rawUrl: string): Promise<string> {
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
  if (!isLoopbackDev) {
    const records = await lookup(host, { all: true });
    if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
      throw new Error("AI_ANALYST_BASE_URL resolves to a non-public address");
    }
  }
  return url.toString().replace(/\/+$/, "");
}

async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Provider response exceeded the byte budget");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id = "openai-compatible";
  readonly model: string;
  private readonly endpoint: string;
  private readonly apiKey: string;

  constructor(opts: { endpoint: string; apiKey: string; model: string }) {
    this.endpoint = opts.endpoint.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.model = opts.model;
  }

  async ask(req: AiProviderRequest): Promise<AiProviderResult> {
    const url = this.endpoint.endsWith("/chat/completions") ? this.endpoint : `${this.endpoint}/chat/completions`;
    const body = {
      model: this.model,
      temperature: 0,
      max_tokens: 900,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: req.systemPrompt },
        { role: "user", content: req.userPrompt },
      ],
    };
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AI_PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Provider returned HTTP ${res.status}`);
    const raw = await readCappedText(res, AI_PROVIDER_MAX_BYTES);
    const parsed = JSON.parse(raw) as { choices?: Array<{ message?: { content?: string } }> };
    const content = parsed.choices?.[0]?.message?.content;
    if (!content) throw new Error("Provider returned no content");
    const claims = ProviderResponseSchema.parse(JSON.parse(content)).claims;
    return { model: this.model, claims };
  }
}

/** Build an AnalystClaim only when its cited fact actually exists. */
export function draftToClaim(
  draft: AiProviderClaimDraft,
  facts: readonly { metric: string; tool: string; window: string; asOf: number; source: string }[]
): AnalystClaim | null {
  const fact = facts.find(
    (f) => f.metric === draft.metric && f.tool === draft.tool && f.window === draft.window && f.asOf === draft.asOf
  );
  if (!fact) return null;
  return {
    text: draft.text,
    evidenceClass: draft.evidenceClass,
    citations: [{ metric: fact.metric, window: fact.window, asOf: fact.asOf, source: fact.source, tool: fact.tool }],
    numericValue: draft.numericValue,
  };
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
    const endpoint = await validateProviderEndpoint(baseUrl);
    return { enabled: true, configured: true, provider: new OpenAiCompatibleProvider({ endpoint, apiKey, model }), error: null };
  } catch (err) {
    return { enabled: true, configured: false, provider: null, error: (err as Error).message };
  }
}
