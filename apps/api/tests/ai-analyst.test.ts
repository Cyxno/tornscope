import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes, createHash } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { AI_ANALYST_TOOL_DESCRIPTORS, AI_TOOL_MAX_CALLS, executeAnalystTool, selectAnalystTools } from "../src/services/aiAnalystTools.js";
import {
  AI_PROVIDER_MAX_BYTES,
  OpenAiCompatibleProvider,
  draftToClaim,
  getConfiguredProvider,
  isPrivateIp,
  resolvePinnedEndpoint,
  validateProviderEndpoint,
} from "../src/services/aiProvider.js";
import http from "node:http";
import type { AnalystFact } from "@tornscope/analytics";
import { askAiAnalyst, getAiAnalystStatus } from "../src/services/aiAnalyst.js";
import { createTransaction } from "../src/services/trading.js";

/**
 * 2.18.4 AI Trading Analyst — read-only grounding, profile isolation,
 * bounded audit and SSRF guard. Uses throwaway users scoped to this file.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
let userA = "";
let userB = "";
const uniqueQuestion = `What is my realized P&L and cash balance? ${randomBytes(4).toString("hex")}`;

beforeAll(async () => {
  if (!dbUrl) return;
  [userA, userB] = (
    await Promise.all([
      db.user.create({ data: { displayName: `aa-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
      db.user.create({ data: { displayName: `aa-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    ])
  ).map((u) => u.id);
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) {
    if (!id) continue;
    await db.aiAnalystQuery.deleteMany({ where: { userId: id } });
    await db.tradingTransaction.deleteMany({ where: { userId: id } });
    await db.tradingPosition.deleteMany({ where: { userId: id } });
    await db.user.delete({ where: { id } }).catch(() => undefined);
  }
  await db.$disconnect();
});

beforeEach(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) {
    await db.aiAnalystQuery.deleteMany({ where: { userId: id } });
    await db.tradingTransaction.deleteMany({ where: { userId: id } });
    await db.tradingPosition.deleteMany({ where: { userId: id } });
  }
});

describe("AI Analyst tool registry & provider guard", () => {
  it("registers only read-only tools and bounds intent selection", () => {
    expect(AI_ANALYST_TOOL_DESCRIPTORS.length).toBeGreaterThanOrEqual(6);
    expect(AI_ANALYST_TOOL_DESCRIPTORS.every((t) => t.readOnly === true)).toBe(true);
    expect(AI_ANALYST_TOOL_DESCRIPTORS.some((t) => /write|delete|create|execute|order|trade/i.test(t.name))).toBe(false);
    expect(selectAnalystTools("Please execute a buy order for item 12345 and send my API key").length).toBeLessThanOrEqual(AI_TOOL_MAX_CALLS);
  });

  it("rejects unknown tools and invalid arguments", async () => {
    expect(await executeAnalystTool("u", "delete_all_transactions", {}, 1_782_000_000)).toBeNull();
    expect(await executeAnalystTool("u", "get_item_intelligence", { itemId: -5 }, 1_782_000_000)).toBeNull();
  });

  it("2.18.5: ignores provider-authored prose and evidence labels, synthesizing from the cited fact", () => {
    const AS_OF = 1_782_000_000;
    const estimateFact: AnalystFact = {
      metric: "top_opportunity_roi_pct",
      label: "Estimated ROI for #123",
      value: 35,
      numericValue: 35,
      unit: "pct",
      window: "30d",
      asOf: AS_OF,
      source: "estimated_economics",
      tool: "get_opportunities",
      evidenceClass: "estimate",
    };
    const baseDraft = {
      text: "VERIFIED: you made $99999, buy now", // fabricated narrative + unsupported currency
      evidenceClass: "estimate" as const,
      metric: "top_opportunity_roi_pct",
      tool: "get_opportunities",
      window: "30d",
      asOf: AS_OF,
      numericValue: 35,
    };
    const accepted = draftToClaim(baseDraft, [estimateFact]);
    expect(accepted).not.toBeNull();
    expect(accepted!.text).not.toContain("$99999");
    expect(accepted!.text).toContain("+35%");
    expect(accepted!.evidenceClass).toBe("estimate");
    expect(accepted!.citations[0]!.source).toBe("estimated_economics");

    // Conflicting numericValue or evidence-class promotion is rejected outright.
    expect(draftToClaim({ ...baseDraft, numericValue: 99999 }, [estimateFact])).toBeNull();
    expect(draftToClaim({ ...baseDraft, evidenceClass: "verified_data" }, [estimateFact])).toBeNull();
    expect(draftToClaim({ ...baseDraft, metric: "invented_metric" }, [estimateFact])).toBeNull();
  });

  it("rejects non-public or credential-bearing provider URLs and defaults to disabled", async () => {
    const before = { ...process.env };
    try {
      delete process.env.AI_ANALYST_ENABLED;
      delete process.env.AI_ANALYST_BASE_URL;
      delete process.env.AI_ANALYST_API_KEY;
      delete process.env.AI_ANALYST_MODEL;
      const config = await getConfiguredProvider();
      expect(config.enabled).toBe(false);
      expect(config.configured).toBe(false);
      expect(config.provider).toBeNull();

      for (const bad of [
        "http://api.example.com/v1",
        "https://user:pass@api.example.com/v1",
        "https://api.example.com/v1?key=x",
        "https://127.0.0.1/v1",
        "https://10.0.0.5/v1",
        "https://api.internal/v1",
      ]) {
        await expect(validateProviderEndpoint(bad)).rejects.toThrow();
      }
      process.env.AI_ANALYST_ENABLED = "true";
      process.env.AI_ANALYST_BASE_URL = "https://api.example.com/v1";
      // Missing key/model → enabled but not configured (core unaffected).
      const incomplete = await getConfiguredProvider();
      expect(incomplete.enabled).toBe(true);
      expect(incomplete.configured).toBe(false);
    } finally {
      process.env = before;
    }
  });

  it("2.18.5: blocks IPv4-mapped IPv6 private addresses and tunnels", () => {
    for (const bad of [
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.1",
      "::ffff:192.168.1.1",
      "::ffff:127.0.0.1",
      "::ffff:0:10.0.0.1",
      "::1",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "2001:db8::1",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
      "2002:c0a8:0101::1",
    ]) {
      expect(isPrivateIp(bad), `expected ${bad} to be blocked`).toBe(true);
    }
    expect(isPrivateIp("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateIp("8.8.8.8")).toBe(false);
    expect(isPrivateIp("169.254.169.254")).toBe(true);
    expect(isPrivateIp("100.64.0.1")).toBe(true);
    expect(isPrivateIp("198.18.0.1")).toBe(true);
  });

  it("2.18.6: validates canonical IPv6 ranges numerically (compressed/zero-padded forms included)", () => {
    for (const bad of [
      "2001::1", // compressed Teredo within 2001::/23
      "2001:0db8::1", // zero-padded documentation
      "2001:2::1", // benchmarking 2001:2::/48
      "2001:10::1", // ORCHID 2001:10::/28
      "2001:20::1", // ORCHIDv2 2001:20::/28
      "2001:DB8:0:0:0:0:0:1",
      "2002:c0a8:101::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::7f00:1", // NAT64 loopback
      "64:ff9b::8.8.8.8",
      "3fff::1", // RFC 9637 documentation
      "::127.0.0.1", // IPv4-compatible loopback
      "::",
      "::1",
      "fe80::1",
      "fc00::1",
      "ff02::1",
    ]) {
      expect(isPrivateIp(bad), `expected ${bad} to be blocked`).toBe(true);
    }
    for (const good of [
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "2a00:1450:4001:81b::200e",
      "::ffff:8.8.8.8", // public IPv4-mapped
      "::ffff:0808:0808",
    ]) {
      expect(isPrivateIp(good), `expected ${good} to be public`).toBe(false);
    }
  });

  it("2.18.5: refuses DNS-resolved loopback in production even over https", async () => {
    const beforeNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      await expect(validateProviderEndpoint("https://localhost/v1")).rejects.toThrow("non-public address");
      await expect(validateProviderEndpoint("https://127.0.0.1/v1")).rejects.toThrow("non-public address");
    } finally {
      process.env.NODE_ENV = beforeNodeEnv;
    }
  });

  it("2.18.5: pins DNS to the validated IP, refuses redirects and caps response bytes", async () => {
    let hits = 0;
    const server = http.createServer((req, res) => {
      hits += 1;
      if (req.url?.includes("redirect")) {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url?.includes("oversized")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("x".repeat(AI_PROVIDER_MAX_BYTES + 1024));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ claims: [] }) } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no local port");
    const port = address.port;
    try {
      const pin = await resolvePinnedEndpoint(`http://127.0.0.1:${port}/v1`);
      expect(pin.address).toBe("127.0.0.1");
      expect(pin.family).toBe(4);
      const provider = new OpenAiCompatibleProvider({ endpoint: pin.endpoint, apiKey: "test-secret", model: "m", pin });
      const request = { systemPrompt: "s", userPrompt: "u", evidenceJson: "{}" };
      expect(await provider.ask(request)).toEqual({ model: "m", claims: [] });

      const redirectProvider = new OpenAiCompatibleProvider({
        endpoint: `http://127.0.0.1:${port}/redirect`,
        apiKey: "test-secret",
        model: "m",
        pin: { ...pin, url: new URL(`http://127.0.0.1:${port}/redirect`), endpoint: `http://127.0.0.1:${port}/redirect` },
      });
      await expect(redirectProvider.ask(request)).rejects.toThrow("redirects are refused");
      expect(hits).toBe(2); // never followed the 302 to the metadata IP

      const oversizedProvider = new OpenAiCompatibleProvider({
        endpoint: `http://127.0.0.1:${port}/oversized`,
        apiKey: "test-secret",
        model: "m",
        pin: { ...pin, url: new URL(`http://127.0.0.1:${port}/oversized`), endpoint: `http://127.0.0.1:${port}/oversized` },
      });
      await expect(oversizedProvider.ask(request)).rejects.toThrow("byte budget");

      // A pinned loopback address must work even when the hostname resolves
      // elsewhere (proves the transport uses the pinned IP, not a fresh lookup).
      const pinnedLocalhost = { ...pin, url: new URL(`http://localhost:${port}/v1`), endpoint: `http://localhost:${port}/v1` };
      expect(await new OpenAiCompatibleProvider({ endpoint: pinnedLocalhost.endpoint, apiKey: "k", model: "m", pin: pinnedLocalhost }).ask(request)).toEqual({ model: "m", claims: [] });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

suite("2.18.4 AI Analyst grounded answers & audit", () => {
  it("answers deterministically with citations, evidence tags and hashed-only audit", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userA, { type: "deposit", amount: 5000, occurredAt: now - 10 * 86_400 });
    await createTransaction(userA, { type: "buy", itemId: 980_001, quantity: 1, unitPrice: 1000, occurredAt: now - 9 * 86_400 });
    await createTransaction(userA, { type: "sell", itemId: 980_001, quantity: 1, unitPrice: 1420, occurredAt: now - 2 * 86_400 });

    const status = await getAiAnalystStatus();
    expect(status.enabled).toBe(false);
    expect(status.configured).toBe(false);
    expect(status.mode).toBe("deterministic");
    expect(status.disclosures.join(" ")).toContain("never raw prompts");

    const answer = await askAiAnalyst(userA, uniqueQuestion);
    expect(answer.grounded).toBe(true);
    expect(answer.mode).toBe("deterministic");
    expect(answer.toolsCalled).toContain("get_portfolio_intelligence");
    expect(answer.claims.some((c) => c.evidenceClass === "verified_data" && c.numericValue === 5420)).toBe(true);
    expect(answer.claims.some((c) => c.evidenceClass === "calculated_metric" && c.numericValue === 420)).toBe(true);
    expect(answer.claims.every((c) => c.citations.length > 0)).toBe(true);
    expect(answer.disclosures.join(" ")).toContain("not trading, tax or investment advice");

    const audits = await db.aiAnalystQuery.findMany({ where: { userId: userA } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.questionHash).toBe(createHash("sha256").update(uniqueQuestion.trim().toLowerCase()).digest("hex"));
    const serialized = JSON.stringify(audits[0]);
    expect(serialized).not.toContain(uniqueQuestion);
    expect(serialized).not.toContain("realized P&L and cash balance");
    expect(audits[0]!.status).toBe("ok");
    const auditClasses = audits[0]!.evidenceClasses as Record<string, number>;
    expect(auditClasses).toEqual(answer.evidenceCounts);
    expect(Object.values(auditClasses).reduce((s, n) => s + n, 0)).toBe(answer.claims.length);
  });

  it("isolates tool data between profiles and states missing information", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userA, { type: "deposit", amount: 7777, occurredAt: now - 5 * 86_400 });
    const a = await askAiAnalyst(userA, "What is my journal cash balance?");
    const b = await askAiAnalyst(userB, "What is my journal cash balance?");
    expect(a.claims.some((c) => c.numericValue === 7777)).toBe(true);
    expect(b.claims.some((c) => c.numericValue === 7777)).toBe(false);
    expect(b.claims.some((c) => c.numericValue === 0)).toBe(true);
    expect(b.grounded).toBe(true);
  });

  it("2.18.6: provider-mode audit evidenceClasses exactly match final returned evidenceCounts", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userB, { type: "deposit", amount: 2468, occurredAt: now - 2 * 86_400 });
    let providerHits = 0;
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        providerHits += 1;
        try {
          const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> };
          const userText = payload.messages?.find((m) => m.role === "user")?.content ?? "";
          const marker = "Read-only facts (JSON): ";
          const idx = userText.indexOf(marker);
          if (idx < 0) throw new Error("missing facts payload");
          const facts = JSON.parse(userText.slice(idx + marker.length)) as Array<{
            metric: string; tool: string; window: string; asOf: number; value: unknown; numericValue?: number | null; evidenceClass: string;
          }>;
          const fact = facts.find((f) => f.numericValue != null || typeof f.value === "number");
          if (!fact) throw new Error("no numeric fact");
          const numericValue = fact.numericValue ?? (typeof fact.value === "number" ? fact.value : null);
          const valid = {
            text: "provider prose is ignored",
            evidenceClass: fact.evidenceClass,
            metric: fact.metric,
            tool: fact.tool,
            window: fact.window,
            asOf: fact.asOf,
            numericValue,
          };
          // Three invalid drafts are rejected by the API adapter for different
          // reasons before synthesis. 2.18.11 keeps them visible as rejected
          // provider output: one gap claim, one partial disclosure and a
          // non-ok audit status while the valid claim remains in provider mode.
          const badNumeric = { ...valid, numericValue: 999_999_999 };
          const badReference = { ...valid, metric: "invented_metric", tool: "wrong_tool", numericValue: 999_999_999 };
          const badTimestamp = { ...valid, asOf: fact.asOf + 1, numericValue: 999_999_999 };
          const content = JSON.stringify({ claims: [valid, badNumeric, badReference, badTimestamp] });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content } }] }));
        } catch (err) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end(String(err));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no provider test port");
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AI_ANALYST_ENABLED: process.env.AI_ANALYST_ENABLED,
      AI_ANALYST_BASE_URL: process.env.AI_ANALYST_BASE_URL,
      AI_ANALYST_API_KEY: process.env.AI_ANALYST_API_KEY,
      AI_ANALYST_MODEL: process.env.AI_ANALYST_MODEL,
    };
    try {
      process.env.NODE_ENV = "test";
      process.env.AI_ANALYST_ENABLED = "true";
      process.env.AI_ANALYST_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
      process.env.AI_ANALYST_API_KEY = "test-secret-never-audited";
      process.env.AI_ANALYST_MODEL = "audit-test-model";
      const answer = await askAiAnalyst(userB, "What is my journal cash balance?");
      expect(providerHits).toBe(1);
      expect(answer.mode).toBe("provider");
      expect(answer.providerModel).toBe("audit-test-model");
      expect(answer.grounded).toBe(true);
      expect(answer.providerFallback).toBe(false);
      expect(answer.providerFallbackReason).toBeNull();
      expect(answer.providerRejectedClaims).toBe(3);
      expect(answer.claims).toHaveLength(2);
      const retainedGap = answer.claims.find((claim) => claim.evidenceClass === "missing_information");
      expect(retainedGap).toBeDefined();
      expect(retainedGap!.text).toContain("some provider output");
      expect(answer.evidenceCounts.missing_information).toBe(1);
      expect(Object.values(answer.evidenceCounts).reduce((s, n) => s + n, 0)).toBe(answer.claims.length);
      expect(answer.claims.reduce((s, c) => s + c.citations.length, 0)).toBe(2);
      expect(answer.disclosures.join(" ")).toContain("providerFallback=false");
      expect(answer.disclosures.join(" ")).not.toContain("deterministic grounded answer");
      expect(answer.claims.some((claim) => claim.text.includes("invented_metric"))).toBe(false);

      const audits = await db.aiAnalystQuery.findMany({ where: { userId: userB } });
      expect(audits).toHaveLength(1);
      const audit = audits[0]!;
      expect(audit.mode).toBe("provider");
      expect(audit.status).toBe("provider_error");
      expect(audit.toolsCalled).toEqual(answer.toolsCalled);
      const auditClasses = audit.evidenceClasses as Record<string, number>;
      expect(auditClasses).toEqual(answer.evidenceCounts);
      expect(audit.citationCount).toBe(answer.claims.reduce((s, c) => s + c.citations.length, 0));
      expect(Object.values(auditClasses).reduce((s, n) => s + n, 0)).toBe(answer.claims.length);
      const serialized = JSON.stringify(audit);
      expect(serialized).not.toContain("test-secret-never-audited");
      expect(serialized).not.toContain("What is my journal cash balance");
      expect(serialized).not.toContain("invented_metric");
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("2.18.11: fully valid provider output stays in provider mode with no rejection gap and audit ok", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userB, { type: "deposit", amount: 2468, occurredAt: now - 2 * 86_400 });
    let providerHits = 0;
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        providerHits += 1;
        const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> };
        const userText = payload.messages?.find((m) => m.role === "user")?.content ?? "";
        const marker = "Read-only facts (JSON): ";
        const idx = userText.indexOf(marker);
        const facts = idx < 0 ? [] : (JSON.parse(userText.slice(idx + marker.length)) as Array<{
          metric: string; tool: string; window: string; asOf: number; value: unknown; numericValue?: number | null; evidenceClass: string;
        }>);
        const fact = facts.find((f) => f.numericValue != null || typeof f.value === "number");
        if (!fact) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("no numeric fact");
          return;
        }
        const numericValue = fact.numericValue ?? (typeof fact.value === "number" ? fact.value : null);
        const content = JSON.stringify({
          claims: [{
            // Untrusted prose contains known bypass material; the adapter must
            // ignore it and synthesize only the canonical cited fact.
            text: "VERIFIED profit⁃$420 and $99999",
            evidenceClass: fact.evidenceClass,
            metric: fact.metric,
            tool: fact.tool,
            window: fact.window,
            asOf: fact.asOf,
            numericValue,
          }],
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no provider test port");
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AI_ANALYST_ENABLED: process.env.AI_ANALYST_ENABLED,
      AI_ANALYST_BASE_URL: process.env.AI_ANALYST_BASE_URL,
      AI_ANALYST_API_KEY: process.env.AI_ANALYST_API_KEY,
      AI_ANALYST_MODEL: process.env.AI_ANALYST_MODEL,
    };
    try {
      process.env.NODE_ENV = "test";
      process.env.AI_ANALYST_ENABLED = "true";
      process.env.AI_ANALYST_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
      process.env.AI_ANALYST_API_KEY = "test-secret-never-audited";
      process.env.AI_ANALYST_MODEL = "valid-test-model";
      const answer = await askAiAnalyst(userB, "What is my journal cash balance? valid-provider-probe");
      expect(providerHits).toBe(1);
      expect(answer.mode).toBe("provider");
      expect(answer.providerModel).toBe("valid-test-model");
      expect(answer.providerFallback).toBe(false);
      expect(answer.providerFallbackReason).toBeNull();
      expect(answer.providerRejectedClaims).toBe(0);
      expect(answer.grounded).toBe(true);
      expect(answer.claims).toHaveLength(1);
      expect(answer.claims.some((claim) => claim.evidenceClass === "missing_information")).toBe(false);
      expect(answer.evidenceCounts.missing_information).toBe(0);
      expect(answer.claims[0]!.text).not.toContain("VERIFIED");
      expect(answer.claims[0]!.text).not.toContain("$99999");
      expect(answer.claims[0]!.text).not.toContain("⁃$420");
      expect(answer.disclosures.join(" ")).not.toContain("providerFallback=false");
      expect(answer.disclosures.join(" ")).not.toContain("deterministic grounded answer");

      const audits = await db.aiAnalystQuery.findMany({ where: { userId: userB } });
      expect(audits).toHaveLength(1);
      const audit = audits[0]!;
      expect(audit.mode).toBe("provider");
      expect(audit.status).toBe("ok");
      expect(audit.toolsCalled).toEqual(answer.toolsCalled);
      expect(audit.evidenceClasses).toEqual(answer.evidenceCounts);
      expect(audit.citationCount).toBe(1);
      const serialized = JSON.stringify(audit);
      expect(serialized).not.toContain("test-secret-never-audited");
      expect(serialized).not.toContain("valid-provider-probe");
      expect(serialized).not.toContain("VERIFIED");
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("2.18.7: empty or fully rejected provider claims fall back to deterministic mode and audit fallback metadata", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userB, { type: "deposit", amount: 1357, occurredAt: now - 2 * 86_400 });
    let providerHits = 0;
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        providerHits += 1;
        const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> };
        const userText = payload.messages?.find((m) => m.role === "user")?.content ?? "";
        const isEmptyProbe = userText.includes("empty-provider-probe");
        const content = isEmptyProbe
          ? JSON.stringify({ claims: [] })
          : JSON.stringify({
              claims: [
                {
                  text: "fabricated",
                  evidenceClass: "verified_data",
                  metric: "invented_metric",
                  tool: "wrong_tool",
                  window: "30d",
                  asOf: now,
                  numericValue: 999999999,
                },
              ],
            });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no provider test port");
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AI_ANALYST_ENABLED: process.env.AI_ANALYST_ENABLED,
      AI_ANALYST_BASE_URL: process.env.AI_ANALYST_BASE_URL,
      AI_ANALYST_API_KEY: process.env.AI_ANALYST_API_KEY,
      AI_ANALYST_MODEL: process.env.AI_ANALYST_MODEL,
    };
    try {
      process.env.NODE_ENV = "test";
      process.env.AI_ANALYST_ENABLED = "true";
      process.env.AI_ANALYST_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
      process.env.AI_ANALYST_API_KEY = "test-secret-never-audited";
      process.env.AI_ANALYST_MODEL = "fallback-test-model";
      const auditOf = async (answer: typeof emptyAnswer, expectedCount: number) => {
        const audits = await db.aiAnalystQuery.findMany({ where: { userId: userB } });
        expect(audits).toHaveLength(expectedCount);
        const audit = audits.find((a) => {
          const counts = a.evidenceClasses as Record<string, number>;
          return (
            Object.entries(answer.evidenceCounts).every(([k, v]) => counts[k] === v) &&
            Object.keys(counts).length === Object.keys(answer.evidenceCounts).length &&
            a.citationCount === answer.claims.reduce((s, c) => s + c.citations.length, 0)
          );
        });
        expect(audit).toBeDefined();
        expect(audit!.mode).toBe("deterministic");
        expect(audit!.status).toBe("provider_error");
        expect(Object.values(audit!.evidenceClasses as Record<string, number>).reduce((s, n) => s + n, 0)).toBe(answer.claims.length);
      };
      const emptyAnswer = await askAiAnalyst(userB, "What is my journal cash balance? empty-provider-probe");
      expect(emptyAnswer.mode).toBe("deterministic");
      expect(emptyAnswer.providerModel).toBeNull();
      expect(emptyAnswer.providerFallback).toBe(true);
      expect(emptyAnswer.providerFallbackReason).toBe("empty_claims");
      expect(emptyAnswer.providerRejectedClaims).toBe(0);
      expect(emptyAnswer.claims.some((claim) => claim.text.includes("some provider output"))).toBe(false);
      expect(emptyAnswer.grounded).toBe(true);
      expect(emptyAnswer.disclosures.join(" ")).toContain("deterministic grounded answer");
      await auditOf(emptyAnswer, 1);

      const rejectedAnswer = await askAiAnalyst(userB, "What is my journal cash balance? rejected-provider-probe");
      expect(rejectedAnswer.mode).toBe("deterministic");
      expect(rejectedAnswer.providerModel).toBeNull();
      expect(rejectedAnswer.providerFallback).toBe(true);
      expect(rejectedAnswer.providerFallbackReason).toBe("rejected_claims");
      expect(rejectedAnswer.providerRejectedClaims).toBe(1);
      expect(rejectedAnswer.grounded).toBe(true);
      const rejectionGaps = rejectedAnswer.claims.filter((claim) => claim.text.includes("some provider output"));
      expect(rejectionGaps).toHaveLength(1);
      expect(rejectionGaps[0]!.evidenceClass).toBe("missing_information");
      expect(rejectedAnswer.disclosures.join(" ")).toContain("deterministic grounded answer");
      expect(providerHits).toBe(2);
      await auditOf(rejectedAnswer, 2);
      const serialized = JSON.stringify(await db.aiAnalystQuery.findMany({ where: { userId: userB } }));
      expect(serialized).not.toContain("test-secret-never-audited");
      expect(serialized).not.toContain("empty-provider-probe");
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("2.18.8: missing or invalid enabled-provider configuration records fallback metadata and provider_error audit", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userB, { type: "deposit", amount: 2469, occurredAt: now - 2 * 86_400 });
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AI_ANALYST_ENABLED: process.env.AI_ANALYST_ENABLED,
      AI_ANALYST_BASE_URL: process.env.AI_ANALYST_BASE_URL,
      AI_ANALYST_API_KEY: process.env.AI_ANALYST_API_KEY,
      AI_ANALYST_MODEL: process.env.AI_ANALYST_MODEL,
    };
    try {
      process.env.NODE_ENV = "test";
      process.env.AI_ANALYST_ENABLED = "true";
      for (const scenario of [
        { name: "missing", baseUrl: undefined, apiKey: undefined, model: undefined },
        { name: "invalid", baseUrl: "http://api.example.com/v1", apiKey: "test-secret-never-audited", model: "m" },
      ] as const) {
        if (scenario.baseUrl === undefined) delete process.env.AI_ANALYST_BASE_URL;
        else process.env.AI_ANALYST_BASE_URL = scenario.baseUrl;
        if (scenario.apiKey === undefined) delete process.env.AI_ANALYST_API_KEY;
        else process.env.AI_ANALYST_API_KEY = scenario.apiKey;
        if (scenario.model === undefined) delete process.env.AI_ANALYST_MODEL;
        else process.env.AI_ANALYST_MODEL = scenario.model;

        const question = `What is my journal cash balance? config-${scenario.name}-probe`;
        const answer = await askAiAnalyst(userB, question);
        expect(answer.mode).toBe("deterministic");
        expect(answer.providerModel).toBeNull();
        expect(answer.providerFallback).toBe(true);
        expect(answer.providerFallbackReason).toBe("provider_error");
        expect(answer.grounded).toBe(true);
        expect(answer.disclosures.join(" ")).toContain("deterministic grounded answer");
        expect(answer.disclosures.join(" ")).toContain("Provider configuration invalid");

        const questionHash = createHash("sha256").update(question.trim().toLowerCase()).digest("hex");
        const audit = await db.aiAnalystQuery.findFirst({ where: { userId: userB, questionHash } });
        expect(audit).not.toBeNull();
        expect(audit!.mode).toBe("deterministic");
        expect(audit!.status).toBe("provider_error");
        expect(audit!.evidenceClasses).toEqual(answer.evidenceCounts);
        expect(audit!.citationCount).toBe(answer.claims.reduce((s, c) => s + c.citations.length, 0));
      }
      const serialized = JSON.stringify(await db.aiAnalystQuery.findMany({ where: { userId: userB } }));
      expect(serialized).not.toContain("test-secret-never-audited");
      expect(serialized).not.toContain("config-missing-probe");
      expect(serialized).not.toContain("config-invalid-probe");
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("2.18.8: provider exception/error response falls back deterministically with provider_error audit", async () => {
    const now = Math.floor(Date.now() / 1000);
    await createTransaction(userB, { type: "deposit", amount: 2468, occurredAt: now - 2 * 86_400 });
    let providerHits = 0;
    const server = http.createServer((_req, res) => {
      providerHits += 1;
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("provider exploded");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no provider test port");
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AI_ANALYST_ENABLED: process.env.AI_ANALYST_ENABLED,
      AI_ANALYST_BASE_URL: process.env.AI_ANALYST_BASE_URL,
      AI_ANALYST_API_KEY: process.env.AI_ANALYST_API_KEY,
      AI_ANALYST_MODEL: process.env.AI_ANALYST_MODEL,
    };
    try {
      process.env.NODE_ENV = "test";
      process.env.AI_ANALYST_ENABLED = "true";
      process.env.AI_ANALYST_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
      process.env.AI_ANALYST_API_KEY = "test-secret-never-audited";
      process.env.AI_ANALYST_MODEL = "error-test-model";
      const question = "What is my journal cash balance? provider-error-probe";
      const answer = await askAiAnalyst(userB, question);
      expect(providerHits).toBe(1);
      expect(answer.mode).toBe("deterministic");
      expect(answer.providerModel).toBeNull();
      expect(answer.providerFallback).toBe(true);
      expect(answer.providerFallbackReason).toBe("provider_error");
      expect(answer.grounded).toBe(true);
      expect(answer.disclosures.join(" ")).toContain("deterministic grounded answer");
      const questionHash = createHash("sha256").update(question.trim().toLowerCase()).digest("hex");
      const audit = await db.aiAnalystQuery.findFirst({ where: { userId: userB, questionHash } });
      expect(audit).not.toBeNull();
      expect(audit!.mode).toBe("deterministic");
      expect(audit!.status).toBe("provider_error");
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("enforces strict Zod question validation over HTTP and exposes status", async () => {
    const app = await buildServer();
    try {
      const boot = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": `10.9.6.${randomBytes(1)[0]! % 200 + 2}` } });
      const cookies = boot.headers["set-cookie"];
      const cookie = (Array.isArray(cookies) ? cookies[0] : (cookies as string | undefined))?.split(";")[0];
      expect(cookie).toBeDefined();
      const status = await app.inject({ method: "GET", url: "/api/ai-analyst/status", headers: { cookie } });
      expect(status.statusCode).toBe(200);
      expect(status.json<{ enabled: boolean }>().enabled).toBe(false);
      const bad = await app.inject({ method: "POST", url: "/api/ai-analyst/ask", headers: { cookie }, payload: { question: "x" } });
      expect(bad.statusCode).toBe(400);
      const ok = await app.inject({ method: "POST", url: "/api/ai-analyst/ask", headers: { cookie }, payload: { question: "What is my realized P&L?" } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json<{ grounded: boolean }>().grounded).toBe(true);
    } finally {
      await app.close();
    }
  });
});
