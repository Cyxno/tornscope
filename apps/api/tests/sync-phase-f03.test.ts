import { describe, expect, it } from "vitest";
import type { SyncStateRow } from "@tornscope/database";
import { deriveResourcePhase } from "../src/services/syncStatus.js";

/**
 * F-03: deriveResourcePhase must surface per-category failures even on a
 * first-ever run (lastSuccessAt still null). Before the fix such a
 * resource fell into the "queued" branch and only later reads could show
 * partial — the dashboard meanwhile presented the run as clean.
 * Pure derivation: no database required.
 */

function state(over: Partial<SyncStateRow> = {}): SyncStateRow {
  return {
    resource: "money_logs",
    status: "idle",
    lastAttemptAt: null,
    lastStartedAt: null,
    lastHeartbeatAt: null,
    lastCompletedAt: null,
    lastSuccessAt: new Date(),
    nextRunAt: null,
    lastTimestamp: null,
    cursor: null,
    recordsCollected: 0,
    errorCount: 0,
    errorMessage: null,
    lastErrorKind: null,
    stopReason: "history_boundary_reached",
    sourceEarliestAt: null,
    lastWalkPages: 1,
    walkBoundary: null,
    walkResumeBefore: null,
    walkInitial: null,
    walkNewestSeen: null,
    frequencySeconds: 600,
    updatedAt: null,
    ...over,
  };
}

const cat = (status: string) => ({ status, lastSuccessAt: new Date() });

describe("deriveResourcePhase category failures (F-03)", () => {
  it("first-ever run with some failed categories is partial, not queued", () => {
    const phase = deriveResourcePhase(state({ lastSuccessAt: null, stopReason: "api_error" }), [
      cat("active"),
      cat("failed"),
      cat("active"),
    ]);
    expect(phase).toBe("partial");
  });

  it("first-ever run with every category failed is failed, not queued", () => {
    const phase = deriveResourcePhase(state({ lastSuccessAt: null }), [cat("failed"), cat("access_denied")]);
    expect(phase).toBe("failed");
  });

  it("established run with one failed category stays partial (unchanged)", () => {
    expect(deriveResourcePhase(state(), [cat("active"), cat("failed")])).toBe("partial");
  });

  it("clean categories keep prior verdicts (caught_up / queued untouched)", () => {
    expect(deriveResourcePhase(state(), [cat("active"), cat("active")])).toBe("caught_up");
    expect(deriveResourcePhase(state({ lastSuccessAt: null, stopReason: null }), [cat("active")])).toBe("queued");
    expect(deriveResourcePhase(state({ lastSuccessAt: null, stopReason: null }), [])).toBe("queued");
  });

  it("non-walk resources ignore category noise (unchanged)", () => {
    expect(deriveResourcePhase(state({ resource: "profile" }), [cat("failed")])).toBe("caught_up");
  });
});
