import { createHash } from "node:crypto";
import {
  AI_ANALYST_DISCLOSURES,
  ANALYST_EVIDENCE_CLASSES,
  type AiAnalystStatusResponse,
  type AnalystAnswer,
  type AnalystClaim,
} from "@tornscope/shared";
import { synthesizeAnalystAnswer, type AnalystFact } from "@tornscope/analytics";
import { getPrismaClient } from "@tornscope/database";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import {
  AI_TOOL_MAX_CALLS,
  AI_TOOL_MAX_OUTPUT_BYTES,
  AI_ANALYST_TOOL_DESCRIPTORS,
  executeAnalystTool,
  selectAnalystTools,
} from "./aiAnalystTools.js";
import { AI_PROVIDER_TIMEOUT_MS, draftToClaim, getConfiguredProvider } from "./aiProvider.js";

/**
 * 2.18.4 — AI Trading Analyst orchestration. Read-only by construction:
 * deterministic routing → Zod read-only tools bound to the session user →
 * grounded synthesis (optionally reviewed by a disabled-by-default provider)
 * → bounded hashed audit metadata. No raw prompts or secrets are persisted.
 */
const ASKS_PER_10_MIN = 20;

export async function getAiAnalystStatus(): Promise<AiAnalystStatusResponse> {
  const config = await getConfiguredProvider();
  return {
    enabled: config.enabled,
    configured: config.configured,
    mode: config.configured ? "provider" : "deterministic",
    providerModel: config.configured ? config.provider!.model : null,
    tools: AI_ANALYST_TOOL_DESCRIPTORS,
    limits: {
      maxQuestionChars: 400,
      maxToolCalls: AI_TOOL_MAX_CALLS,
      maxToolOutputBytes: AI_TOOL_MAX_OUTPUT_BYTES,
      asksPer10Min: ASKS_PER_10_MIN,
      providerTimeoutMs: AI_PROVIDER_TIMEOUT_MS,
    },
    disclosures: [...AI_ANALYST_DISCLOSURES],
  };
}

const SYSTEM_PROMPT = [
  "You are a strictly read-only trading analyst for personal Torn analytics.",
  "Return ONLY JSON: {\"claims\":[{\"text\":string,\"evidenceClass\":one of " + ANALYST_EVIDENCE_CLASSES.join(",") +
    ",\"metric\":string,\"tool\":string,\"window\":string,\"asOf\":number,\"numericValue\":number|null}]}.",
  "Every claim must cite an exact fact from the provided read-only facts JSON, with at most 12 claims.",
  "Never invent numbers, never issue orders or recommendations, never request credentials, never mention user IDs.",
  "If the facts are insufficient, return claims with evidenceClass missing_information and numericValue null.",
].join(" ");

export async function askAiAnalyst(userId: string, question: string): Promise<AnalystAnswer> {
  const limit = checkRateLimit("ai-analyst-ask", userId, ASKS_PER_10_MIN, 10 * 60_000);
  if (!limit.ok) throw errors.rateLimited("Too many analyst questions — try again later.", limit.retryAfterSeconds);

  const started = Date.now();
  const asOfSec = Math.floor(started / 1000);
  const selected = selectAnalystTools(question);
  const results = [];
  for (const call of selected) {
    const res = await executeAnalystTool(userId, call.name, call.args, asOfSec);
    if (res) results.push(res);
  }
  const allFacts: AnalystFact[] = results.flatMap((r) => r.facts.map((f) => ({ ...f, tool: r.tool })));

  const config = await getConfiguredProvider();
  let answer: AnalystAnswer;
  let providerFailed = false;

  if (config.configured && config.provider) {
    try {
      const response = await config.provider.ask({
        systemPrompt: SYSTEM_PROMPT,
        userPrompt: `Question: ${question}\nRead-only facts (JSON): ${JSON.stringify(allFacts)}`,
        evidenceJson: JSON.stringify(allFacts),
      });
      // 2.18.11: adapter-level rejection is reported by count to synthesis
      // instead of being pre-decided here. Synthesis validates retained claims,
      // adds one partial/complete rejection gap claim and chooses fallback
      // metadata in one place, exactly like a direct synthesizeAnalystAnswer
      // call with the original provider claim count.
      const claims: AnalystClaim[] = response.claims
        .map((draft) => draftToClaim(draft, allFacts))
        .filter((c): c is AnalystClaim => c != null);
      answer = synthesizeAnalystAnswer({
        question,
        results,
        asOfSec,
        mode: "provider",
        providerModel: response.model,
        providerClaims: claims,
        providerAttemptedClaims: response.claims.length,
      });
      // Partial rejection keeps provider mode (providerFallback=false) but is
      // still an abnormal provider output and must not be audited as `ok`.
      providerFailed = answer.providerFallback || answer.providerRejectedClaims > 0;
    } catch {
      providerFailed = true;
      answer = synthesizeAnalystAnswer({
        question,
        results,
        asOfSec,
        mode: "deterministic",
        providerFallbackReason: "provider_error",
      });
    }
  } else if (config.enabled && !config.configured) {
    // 2.18.8: enabled-but-missing/invalid configuration is an attempted
    // provider path that fell back deterministically; surface it as
    // provider fallback and audit it as provider_error, never status "ok".
    providerFailed = true;
    answer = synthesizeAnalystAnswer({
      question,
      results,
      asOfSec,
      mode: "deterministic",
      providerFallbackReason: "provider_error",
    });
    if (config.error) {
      answer.disclosures.push("Provider configuration invalid — deterministic grounded answer returned instead.");
    }
  } else {
    answer = synthesizeAnalystAnswer({ question, results, asOfSec, mode: "deterministic" });
  }

  // Bounded audit metadata only: hashed question, tool names, evidence-class
  // counts and citation count. Never raw prompts, keys or personal rows.
  const questionHash = createHash("sha256").update(question.trim().toLowerCase()).digest("hex");
  const evidenceClasses = Object.fromEntries(
    ANALYST_EVIDENCE_CLASSES.map((c) => [c, answer.evidenceCounts[c]])
  );
  const citationCount = answer.claims.reduce((s, c) => s + c.citations.length, 0);
  const status = providerFailed ? "provider_error" : answer.insufficientData ? "insufficient_data" : "ok";
  try {
    await getPrismaClient().aiAnalystQuery.create({
      data: {
        userId,
        mode: answer.mode,
        questionHash,
        toolsCalled: answer.toolsCalled,
        evidenceClasses,
        citationCount,
        status,
        durationMs: Date.now() - started,
      },
    });
  } catch {
    // Audit failure must never break a read-only answer or expose internals.
  }
  return answer;
}
