/**
 * Contracts barrel (AUD-37/A2): the former 3.4k-line god-module split by
 * domain into `./contracts/<domain>.ts`, in the original section order.
 * This file re-exports everything so ALL existing import paths keep
 * working (`@tornscope/shared` barrel, direct `./contracts.js`, and
 * `packages/shared/src/today.ts`'s ProvenanceSchema import).
 *
 * Dependency rule for the domain files: a file may import from EARLIER
 * sections only (DAG — no cycles, no initialization-order surprises).
 * `TrainingPeriodStatsSchema`/`TrainingRecordSchema` moved into records.ts
 * (their only consumer) as unexported helpers.
 */
export * from "./contracts/core.js";
export * from "./contracts/identity.js";
export * from "./contracts/dashboard.js";
export * from "./contracts/transfers.js";
export * from "./contracts/period-compare.js";
export * from "./contracts/daily-summary.js";
export * from "./contracts/crimes-combat.js";
export * from "./contracts/faction.js";
export * from "./contracts/networth-money-drugs.js";
export * from "./contracts/travel-timeline.js";
export * from "./contracts/sync.js";
export * from "./contracts/notifications-push.js";
export * from "./contracts/progression.js";
export * from "./contracts/records.js";
export * from "./contracts/merits-stocks.js";
export * from "./contracts/system-health.js";
export * from "./contracts/deep-analytics.js";
export * from "./contracts/decision-intelligence.js";
