# TornScope 2.18.11 preparation brief (shared, no secrets)

Workspace: /workspace/openchamber-chats/2026-12-24/session-1798134651302-wqhjt5iy7ah
Production: remote Unraid host accessible read-only via:
  /opt/sshroot/usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@192.168.1.2
Production is 2.17.0 / DB42 / PG16.16 / Redis7.4.12. NEVER modify production: no docker pull/up/start/stop/run on production except read-only inspect; no backup creation; no HTTP probes; no Watchtower changes; no compose/.env edits; no migrations on production.

Authorized by user: read-only research; preparation branch changes; local builds/tests; candidate image only in isolated env; inspect and copy existing backup; restore existing backup into isolated storage; run migrations 43-47 only on isolated DB copy; app and rollback tests only isolated. NOT allowed: production deploy/migration/backups/pulls/config/Watchtower/HTTP; release tag, GitHub Release, GHCR push, merge to main, push unless within existing authorization. Do not print secrets/tokens/.env/credentials.

Local sandbox facts (2026-12-24):
- No Docker daemon/socket, no podman; buildah/seccomp cannot unshare user namespaces.
- Network is available; apk repositories reachable.
- Alpine v3.21 main has postgresql16 16.16-r0 (exact prod). Alpine v3.23/3.25 have tools; local host currently runs PG19 and Redis8.8.1.
- Production has existing backup only; do NOT create new production backup.
- Existing latest prod backup: /mnt/cache/appdata/tornscope/backups/pre-20261221-040001 (plain SQL gzip, compose, .env). Copy to isolated storage allowed for restore test; protect secrets.
- Shared evidence dir: /tmp/opencode/prep-2.18.11/. Each agent writes only its own subdir; LEAD integrates report.

Agents: Agent1 Release Engineering; Agent2 Backup & Restore; Agent3 DB Migration & Integrity; Agent4 Infrastructure & Isolation; Agent5 Independent Security & Rollback Reviewer (started after 1-4).
