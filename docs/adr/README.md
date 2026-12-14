# Architecture Decision Records

Short, dated records of decisions that would otherwise live only in code
comments. Template exemplar: the "V1 ARCHITECTURE DECISION (explicit, do
not re-litigate silently)" header in
[`packages/torn-api/src/rate-limiter.ts`](../../packages/torn-api/src/rate-limiter.ts)
(Context → Decision → Consequences, with the accepted bound written down).

New ADRs: copy the shape of an existing record, number sequentially
(`NNNN-short-title.md`), mark **Status: Accepted / Superseded by NNNN**.
Records below are retroactive (rückwirkend) for decisions already
implemented and proven in code.

| ADR | Decision |
|---|---|
| [0001](0001-expand-only-migrations.md) | Expand-only migrations; additive schema, app-only rollback |
| [0002](0002-shared-queue-factory.md) | One shared BullMQ queue factory in `@tornscope/shared` (plain options, apps own their clients) |
| [0003](0003-scheduler-deadline-heartbeat.md) | Scheduler tick under a hard deadline; heartbeat only after a completed tick |
| [0004](0004-companion-token-default-expiry.md) | Companion tokens default to 90-day expiry; explicit `null` is the only opt-out |
