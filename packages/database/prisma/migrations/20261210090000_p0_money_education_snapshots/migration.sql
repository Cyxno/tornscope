-- Additive (Phase 0 / P0-01+P0-02): MoneySnapshot + EducationSnapshot persist
-- the /user/money and /user/education live-only states hourly, so bank
-- positions and course completions gain a permanent history. No existing
-- table is touched; both new tables start empty (history is from deploy).
CREATE TABLE "MoneySnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "points" BIGINT NOT NULL DEFAULT 0,
    "wallet" BIGINT NOT NULL DEFAULT 0,
    "company" BIGINT NOT NULL DEFAULT 0,
    "vault" BIGINT NOT NULL DEFAULT 0,
    "caymanBank" BIGINT NOT NULL DEFAULT 0,
    "cityBankAmount" BIGINT,
    "cityBankProfit" BIGINT,
    "cityBankDuration" INTEGER,
    "cityBankInterestRate" DOUBLE PRECISION,
    "cityBankUntil" TIMESTAMP(3),
    "cityBankInvestedAt" TIMESTAMP(3),
    "factionMoney" BIGINT,
    "factionPoints" BIGINT,
    "dailyNetworth" BIGINT NOT NULL DEFAULT 0,
    "raw" JSONB,

    CONSTRAINT "MoneySnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MoneySnapshot_userId_capturedAt_key" ON "MoneySnapshot"("userId", "capturedAt");
CREATE INDEX "MoneySnapshot_userId_capturedAt_idx" ON "MoneySnapshot"("userId", "capturedAt");

ALTER TABLE "MoneySnapshot" ADD CONSTRAINT "MoneySnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EducationSnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "complete" JSONB NOT NULL,
    "currentId" INTEGER,
    "currentUntil" TIMESTAMP(3),
    "raw" JSONB,

    CONSTRAINT "EducationSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EducationSnapshot_userId_capturedAt_key" ON "EducationSnapshot"("userId", "capturedAt");
CREATE INDEX "EducationSnapshot_userId_capturedAt_idx" ON "EducationSnapshot"("userId", "capturedAt");

ALTER TABLE "EducationSnapshot" ADD CONSTRAINT "EducationSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
