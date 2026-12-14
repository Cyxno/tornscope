# Runbooks

Operator procedures for known failure modes. Each runbook: symptom → checks →
action → verification. Code facts cited here are the 2.15.2 + 2.16.0-remediation
branch state (see [docs/audits/2.16.0-remediation-manifest.md](../audits/2.16.0-remediation-manifest.md)).

| Runbook | Failure mode |
|---|---|
| [dlq-replay.md](dlq-replay.md) | Jobs exhausted their attempts (dead-letter); inspect and replay safely |
| [redis-loss-recovery.md](redis-loss-recovery.md) | Redis data/volume lost; queued work is gone, scheduler rebuilds due work |
| [worker-wedged-scheduler.md](worker-wedged-scheduler.md) | Worker heartbeat alive/stale confusion, scheduler tick wedged or failing |
| [ghcr-private-pull.md](ghcr-private-pull.md) | `docker compose pull` denied; GHCR packages are private |
| [master-key-rotation.md](master-key-rotation.md) | Rotating `API_KEY_ENCRYPTION_KEY` (decrypt-all / re-encrypt) |
| [prod-rehearsal-check-migration.md](prod-rehearsal-check-migration.md) | Required rehearsal before the DB CHECK-constraints migration (AUD-26) |

Related: [Sync reliability](../SYNC-RELIABILITY.md) ·
[Backup & restore](../BACKUP.md) ·
[Database migrations](../DATABASE-MIGRATIONS.md)
