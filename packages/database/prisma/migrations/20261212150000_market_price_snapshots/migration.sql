-- Additive: TornItemPriceSnapshot stores forward-only historical observations
-- of Torn's reported item market prices (2.14.1 Market Intelligence). One
-- global row per item per UTC day at most — enforced by the unique
-- (itemId, observedDay) constraint, independent of worker topology — written
-- by the worker's catalog sync from the same payload that refreshes
-- TornItemCatalog. No existing table is touched, nothing is backfilled:
-- history starts at the first collection run. No foreign key on itemId by
-- design (loose reference, house precedent: Trading* models) so price
-- history survives catalog churn.
CREATE TABLE "TornItemPriceSnapshot" (
    "id" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL,
    "price" BIGINT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "observedDay" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "quality" TEXT NOT NULL DEFAULT 'observed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TornItemPriceSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TornItemPriceSnapshot_itemId_observedDay_key" ON "TornItemPriceSnapshot"("itemId", "observedDay");
CREATE INDEX "TornItemPriceSnapshot_itemId_observedAt_idx" ON "TornItemPriceSnapshot"("itemId", "observedAt");
CREATE INDEX "TornItemPriceSnapshot_observedAt_idx" ON "TornItemPriceSnapshot"("observedAt");
