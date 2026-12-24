-- 2.18.3 Trading Signals & Backtesting — expand-only persisted runs.
-- Stores reproducible backtest inputs (hashed), result hashes and summary
-- metrics for the user's own read-only run history. NEVER stores personal
-- trades, orders, executions, API keys or raw prompts.
--
-- EXPAND ONLY (ADR-0001): one new table and two indexes; no existing table,
-- column, constraint or row is touched. Rollback is application-only —
-- older code ignores this table; never drop it in a rollback step.

CREATE TABLE "TradingBacktestRun" (
    "id" VARCHAR NOT NULL,
    "userId" VARCHAR NOT NULL,
    "strategy" VARCHAR NOT NULL,
    "window" VARCHAR NOT NULL,
    "asOfSec" BIGINT NOT NULL,
    "inputHash" VARCHAR NOT NULL,
    "resultHash" VARCHAR NOT NULL,
    "metrics" JSONB NOT NULL,
    "limits" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TradingBacktestRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TradingBacktestRun_userId_createdAt_idx"
    ON "TradingBacktestRun"("userId", "createdAt");

CREATE INDEX "TradingBacktestRun_userId_strategy_idx"
    ON "TradingBacktestRun"("userId", "strategy");
