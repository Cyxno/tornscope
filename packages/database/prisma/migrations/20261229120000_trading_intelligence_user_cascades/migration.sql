-- 2.18.5 corrective patch: add real user FKs with ON DELETE CASCADE to the
-- two 2.18.3/2.18.4 audit tables. Previously loose `userId` strings left
-- backtest runs and AI query audit rows orphaned when a user was deleted.
--
-- EXPAND ONLY (ADR-0001): two additive FK constraints; no table, column,
-- index or existing row is dropped or rewritten. Rehearsal on a production
-- copy must confirm zero orphan rows before deploy (a non-zero count causes
-- the migration to fail fast rather than silently deleting history). Old
-- application code tolerates the constraints; rollback is application-only.

ALTER TABLE "TradingBacktestRun"
    ADD CONSTRAINT "TradingBacktestRun_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AiAnalystQuery"
    ADD CONSTRAINT "AiAnalystQuery_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
