import { z } from "zod";

/**
 * 2.18.4 AI Trading Analyst — provider-independent, read-only contracts.
 * Every claim carries an evidence class and citations; numeric claims are
 * validated against read-only tool outputs. No provider is hardcoded; the
 * deterministic path works with zero AI configuration.
 */
export const ANALYST_EVIDENCE_CLASSES = [
  "verified_data",
  "calculated_metric",
  "historical_observation",
  "estimate",
  "inference",
  "missing_information",
] as const;
export type AnalystEvidenceClass = (typeof ANALYST_EVIDENCE_CLASSES)[number];

/** 2.18.7: why an attempted provider answer fell back to deterministic synthesis. */
export type AnalystProviderFallbackReason = "provider_error" | "empty_claims" | "rejected_claims";

export interface AnalystCitation {
  /** Exact metric name from a read-only analytics tool. */
  metric: string;
  window: string;
  asOf: number;
  source: string;
  tool: string;
}

export interface AnalystClaim {
  text: string;
  evidenceClass: AnalystEvidenceClass;
  citations: AnalystCitation[];
  /** When present, must match an exact numeric fact returned by a tool. */
  numericValue: number | null;
}

export interface AnalystAnswer {
  question: string;
  mode: "deterministic" | "provider";
  providerModel: string | null;
  claims: AnalystClaim[];
  evidenceCounts: Record<AnalystEvidenceClass, number>;
  insufficientData: boolean;
  toolsCalled: string[];
  asOfSec: number;
  /** 2.18.7: true only when an attempted provider path fell back to deterministic synthesis. */
  providerFallback: boolean;
  /** Explicit fallback metadata; null when no fallback occurred. */
  providerFallbackReason: AnalystProviderFallbackReason | null;
  /**
   * 2.18.11: number of attempted provider claims rejected by adapter or
   * grounding validation, including partial rejection while provider mode is
   * still retained. Zero when no provider claims were attempted/rejected.
   */
  providerRejectedClaims: number;
  disclosures: string[];
  grounded: boolean;
}

export interface AiToolDescriptor {
  name: string;
  description: string;
  readOnly: true;
}

export interface AiAnalystStatusResponse {
  /** True only when AI_ANALYST_ENABLED=true and a provider is fully configured. */
  enabled: boolean;
  configured: boolean;
  mode: "deterministic" | "provider";
  providerModel: string | null;
  tools: AiToolDescriptor[];
  limits: {
    maxQuestionChars: number;
    maxToolCalls: number;
    maxToolOutputBytes: number;
    asksPer10Min: number;
    providerTimeoutMs: number;
  };
  disclosures: string[];
}

export const AnalystAskInputSchema = z.object({
  question: z.string().trim().min(3, "Ask at least 3 characters.").max(400, "Keep the question under 400 characters."),
}).strict();
export type AnalystAskInput = z.infer<typeof AnalystAskInputSchema>;

export const AI_ANALYST_SAMPLE_QUESTIONS = [
  "How has my portfolio performed and what is my realized P&L?",
  "Am I concentrated in any category or position?",
  "What trading signals are active right now?",
  "Are there any informational risk flags on my holdings?",
  "What are the results of my latest backtest runs?",
] as const;

export const AI_ANALYST_DISCLOSURES = [
  "Read-only analyst: no orders, transactions, record edits or Torn API calls are ever executed.",
  "Every numeric statement is grounded in read-only analytics tool outputs and carries evidence class + citations (metric, window, asOf).",
  "Provider mode is disabled by default (AI_ANALYST_ENABLED); deterministic grounded synthesis works with no provider configured.",
  "Questions are stored only as SHA-256 hashes in the bounded audit log — never raw prompts, provider keys or personal journal rows.",
  "Analytical descriptions and estimates are informational, not trading, tax or investment advice.",
] as const;
