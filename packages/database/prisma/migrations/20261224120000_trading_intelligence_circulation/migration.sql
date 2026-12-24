-- 2.18.0 Trading Intelligence — expand-only circulation capture.
-- Torn's public /torn/items?cat=All payload (already fetched daily by
-- syncTornCatalog) includes a real `circulation` integer per item. Capture it
-- alongside the existing price columns so opportunity scoring and liquidity
-- evidence can use REAL observed circulation with zero extra Torn requests.
--
-- Both columns are NULLABLE: existing rows stay valid (unknown circulation
-- remains unknown, never 0), no row is rewritten, and older application code
-- ignores the new columns. Rollback is application-only (ADR-0001); never
-- drop these columns in the rollback step.
--
-- Lock class: ADD COLUMN with no default is a metadata-only change on
-- PostgreSQL 11+; no table rewrite, brief ACCESS EXCLUSIVE metadata lock.

ALTER TABLE "TornItemCatalog" ADD COLUMN "circulation" BIGINT;
ALTER TABLE "TornItemPriceSnapshot" ADD COLUMN "circulation" BIGINT;
