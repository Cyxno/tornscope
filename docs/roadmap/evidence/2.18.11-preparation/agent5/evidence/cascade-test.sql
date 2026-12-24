\set ON_ERROR_STOP on
BEGIN;
INSERT INTO "User"(id,"displayName","updatedAt") VALUES ('agent5_u1','Agent5 One',now()),('agent5_u2','Agent5 Two',now());
INSERT INTO "TradingBacktestRun"(id,"userId",strategy,"window","asOfSec","inputHash","resultHash",metrics,limits) VALUES
 ('agent5_bt1','agent5_u1','s','1d',1,'i','r','{}','{}'),('agent5_bt2','agent5_u2','s','1d',1,'i','r','{}','{}');
INSERT INTO "AiAnalystQuery"(id,"userId",mode,"questionHash","toolsCalled","evidenceClasses","citationCount",status,"durationMs") VALUES
 ('agent5_ai1','agent5_u1','m','q','[]','[]',0,'ok',1),('agent5_ai2','agent5_u2','m','q','[]','[]',0,'ok',1);
-- direct orphan inserts must be rejected (23503)
DO $$ BEGIN
  BEGIN
    INSERT INTO "TradingBacktestRun"(id,"userId",strategy,"window","asOfSec","inputHash","resultHash",metrics,limits) VALUES ('agent5_bad','no_such_user','s','1d',1,'i','r','{}','{}');
    RAISE EXCEPTION 'orphan insert into TradingBacktestRun unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS orphan TradingBacktestRun rejected sqlstate=%', SQLSTATE; END;
  BEGIN
    INSERT INTO "AiAnalystQuery"(id,"userId",mode,"questionHash","toolsCalled","evidenceClasses","citationCount",status,"durationMs") VALUES ('agent5_bad','no_such_user','m','q','[]','[]',0,'ok',1);
    RAISE EXCEPTION 'orphan insert into AiAnalystQuery unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS orphan AiAnalystQuery rejected sqlstate=%', SQLSTATE; END;
END $$;
-- deleting one audit row alone leaves user + other children intact
DELETE FROM "TradingBacktestRun" WHERE id='agent5_bt1';
DO $$ BEGIN
  IF (SELECT count(*) FROM "User" WHERE id='agent5_u1')<>1 THEN RAISE EXCEPTION 'user deleted by child delete'; END IF;
  IF (SELECT count(*) FROM "AiAnalystQuery" WHERE id='agent5_ai1')<>1 THEN RAISE EXCEPTION 'sibling child removed'; END IF;
  RAISE NOTICE 'PASS child-only delete isolated';
END $$;
INSERT INTO "TradingBacktestRun"(id,"userId",strategy,"window","asOfSec","inputHash","resultHash",metrics,limits) VALUES ('agent5_bt1','agent5_u1','s','1d',1,'i','r','{}','{}');
-- ON UPDATE CASCADE propagates user id to both audit tables
UPDATE "User" SET id='agent5_u1x' WHERE id='agent5_u1';
DO $$ BEGIN
  IF (SELECT count(*) FROM "TradingBacktestRun" WHERE "userId"='agent5_u1x')<>1 THEN RAISE EXCEPTION 'BT update cascade failed'; END IF;
  IF (SELECT count(*) FROM "AiAnalystQuery" WHERE "userId"='agent5_u1x')<>1 THEN RAISE EXCEPTION 'AI update cascade failed'; END IF;
  IF (SELECT count(*) FROM "User" WHERE id='agent5_u1')<>0 THEN RAISE EXCEPTION 'old user id remains'; END IF;
  RAISE NOTICE 'PASS ON UPDATE CASCADE propagated to both audit tables';
END $$;
-- ON DELETE CASCADE deletes only user A children; user B untouched
DELETE FROM "User" WHERE id='agent5_u1x';
DO $$ BEGIN
  IF (SELECT count(*) FROM "TradingBacktestRun" WHERE "userId" IN ('agent5_u1','agent5_u1x'))<>0 THEN RAISE EXCEPTION 'BT delete cascade failed'; END IF;
  IF (SELECT count(*) FROM "AiAnalystQuery" WHERE "userId" IN ('agent5_u1','agent5_u1x'))<>0 THEN RAISE EXCEPTION 'AI delete cascade failed'; END IF;
  IF (SELECT count(*) FROM "TradingBacktestRun" WHERE id='agent5_bt2')<>1 THEN RAISE EXCEPTION 'other user BT removed'; END IF;
  IF (SELECT count(*) FROM "AiAnalystQuery" WHERE id='agent5_ai2')<>1 THEN RAISE EXCEPTION 'other user AI removed'; END IF;
  IF (SELECT count(*) FROM "User" WHERE id='agent5_u2')<>1 THEN RAISE EXCEPTION 'other user removed'; END IF;
  RAISE NOTICE 'PASS ON DELETE CASCADE scoped to deleted user only';
END $$;
ROLLBACK;
SELECT 'residue', (SELECT count(*) FROM "User" WHERE id LIKE 'agent5_%'), (SELECT count(*) FROM "TradingBacktestRun" WHERE id LIKE 'agent5_%'), (SELECT count(*) FROM "AiAnalystQuery" WHERE id LIKE 'agent5_%');
