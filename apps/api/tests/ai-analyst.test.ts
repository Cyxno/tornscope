import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes, createHash } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { AI_ANALYST_TOOL_DESCRIPTORS, AI_TOOL_MAX_CALLS, executeAnalystTool, selectAnalystTools } from "../src/services/aiAnalystTools.js";
import { getConfiguredProvider, validateProviderEndpoint } from "../src/services/aiProvider.js";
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
