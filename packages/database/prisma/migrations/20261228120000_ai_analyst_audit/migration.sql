-- 2.18.4 AI Trading Analyst — expand-only bounded query audit log.
-- Records only hashed questions, tool names, evidence-class counts and
-- bounded status/timing metadata. NEVER raw prompts, provider secrets,
-- credentials, personal journal rows or trade instructions.
--
-- EXPAND ONLY (ADR-0001): one new table and two indexes; no existing table,
-- column, constraint or row is touched. Rollback is application-only —
-- older code ignores this table; never drop it in a rollback step.

CREATE TABLE "AiAnalystQuery" (
    "id" VARCHAR NOT NULL,
    "userId" VARCHAR NOT NULL,
    "mode" VARCHAR NOT NULL,
    "questionHash" VARCHAR NOT NULL,
    "toolsCalled" JSONB NOT NULL,
    "evidenceClasses" JSONB NOT NULL,
    "citationCount" INTEGER NOT NULL,
    "status" VARCHAR NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAnalystQuery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiAnalystQuery_userId_createdAt_idx"
    ON "AiAnalystQuery"("userId", "createdAt");

CREATE INDEX "AiAnalystQuery_userId_status_idx"
    ON "AiAnalystQuery"("userId", "status");
