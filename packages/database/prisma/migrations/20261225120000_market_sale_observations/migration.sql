-- 2.18.1 Market Intelligence Expansion — expand-only sale observations.
-- Torn's public /market/{id}/itemhistory (Unstable) reports one entry per
-- day with `price` (nullable: null means NO SALES that day, not missing
-- data) and `circulation` (nullable). We record those real observations in
-- a dedicated table with its own `source`, separate from the daily
-- catalog-price snapshots so the two series are NEVER mixed.
--
-- Collection is opt-in, explicitly user-triggered and bounded (<=5 items
-- per call, 24h per-item cache, per-user rate limit). No background polling.
--
-- EXPAND ONLY (ADR-0001): one new table and its indexes; no existing table,
-- column, constraint or row is touched. Rollback is application-only —
-- older code ignores this table; never drop it in a rollback step.

CREATE TABLE "TornItemSaleObservation" (
    "id" VARCHAR NOT NULL,
    "itemId" INTEGER NOT NULL,
    "observedDay" DATE NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "salePrice" BIGINT,
    "circulation" BIGINT,
    "source" VARCHAR NOT NULL,
    "quality" VARCHAR NOT NULL DEFAULT 'observed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TornItemSaleObservation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TornItemSaleObservation_itemId_observedDay_source_key"
    ON "TornItemSaleObservation"("itemId", "observedDay", "source");

CREATE INDEX "TornItemSaleObservation_itemId_observedDay_idx"
    ON "TornItemSaleObservation"("itemId", "observedDay");

CREATE INDEX "TornItemSaleObservation_observedDay_idx"
    ON "TornItemSaleObservation"("observedDay");
