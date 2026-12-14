# ADR-0003 — Scheduler tick deadline + heartbeat only after completion

- **Status:** Accepted (AUD-06, 2.16.0 remediation)
- **Date:** 2026-12-15

## Context

The scheduler tick was one unbounded sequential chain (enqueue → maintenance
→ snapshot → demo → notifications → alerts) with no deadline, while a
60 s `setInterval` wrote the Redis heartbeat regardless of tick progress.
One wedged engine stalled all ticks invisibly and `/api/ready` kept
reporting healthy — the same failure shape as the 18 h hung-sync incident
(sync jobs by then had hard deadlines; the tick did not).

## Decision

The whole tick runs under `withDeadline` with a 240 s default
(`SCHEDULER_TICK_DEADLINE_MS`, floor 60 s; `apps/worker/src/scheduler-tick.ts`).
The heartbeat (`tornscope:worker:heartbeat`, TTL 180 s) is written **only
after a tick completes**, as JSON `{"at": epoch ms, "durationMs": n}` —
placement is the null-place: success writes, failure/deadline writes
nothing and the previous heartbeat ages out. Legacy bare-timestamp
payloads remain readable in the API probe. Sync jobs keep their separate
15 min deadline (`SYNC_JOB_DEADLINE_MS`).

## Consequences

- A wedged tick is visible in `/api/ready` within one TTL instead of being
  masked forever; the deadline error names the wedged step
  (`scheduler_tick:<step>`).
- `lastTickDurationMs` becomes a trendable health signal in system health.
- Operators must not "fix" staleness by writing the heartbeat key manually;
  the runbook is [worker-wedged-scheduler.md](../runbooks/worker-wedged-scheduler.md).
