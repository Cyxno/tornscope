# Runbook: Master-key rotation (`API_KEY_ENCRYPTION_KEY`) (AUD-54 deel)

## What the key protects

`EncryptionService` (`packages/database/src/security/encryption.ts`):
AES-256-GCM, fresh random 12-byte IV per encryption, fields stored as
base64 `encryptedKey` / `iv` / `authTag`. The 64-hex (32-byte) master key
from `.env` encrypts exactly two payload families:

1. Torn API keys — `ApiCredential.encryptedKey/iv/authTag`
   (api `apps/api/src/context.ts`, worker `apps/worker/src/context.ts`).
2. Discord webhook URLs — `AlertChannel.encryptedKey/iv/authTag`
   (api `apps/api/src/services/alerts.ts`, worker `apps/worker/src/alerts/dispatch.ts`).

There is **no key-version column**: rotation is a maintenance-window
decrypt-all / re-encrypt-all. Losing the key without rotation is
unrecoverable — every stored Torn key and webhook URL becomes permanently
undecryptable (users must re-enter keys). Back up `.env` with the database
(see [BACKUP.md](../BACKUP.md)).

## Procedure (maintenance window)

1. **Back up first:** fresh `pg_dump` AND a copy of the current `.env`
   (old key included). Verify the dump restores (BACKUP.md) — this backup
   is the rollback if rotation goes wrong mid-way.
2. **Generate the new key:** `openssl rand -hex 32`.
3. **Stop writers:** `docker compose stop api worker` (web may stay up; it
   will serve errors for key-dependent calls — acceptable inside the window).
4. **Re-encrypt every payload** from a checkout/host with dependencies
   installed (`pnpm install`), old and new keys only via environment:
   ```bash
   OLD_KEY=<current API_KEY_ENCRYPTION_KEY> NEW_KEY=<new key> \
   DATABASE_URL=<prod-or-tunnel-url> pnpm exec tsx -e '
     import { EncryptionService, getPrismaClient } from "@tornscope/database";
     const db = getPrismaClient();
     const oldSvc = new EncryptionService(process.env.OLD_KEY!);
     const newSvc = new EncryptionService(process.env.NEW_KEY!);
     const rotate = (row: { encryptedKey: string; iv: string; authTag: string }) =>
       newSvc.encrypt(oldSvc.decrypt(row));
     for (const cred of await db.apiCredential.findMany()) {
       await db.apiCredential.update({ where: { id: cred.id }, data: rotate(cred) });
     }
     for (const ch of await db.alertChannel.findMany()) {
       await db.alertChannel.update({ where: { id: ch.id }, data: rotate(ch) });
     }
     console.log("rotated");
   '
   ```
   (Field names follow the Prisma models in
   `packages/database/prisma/schema.prisma`; adjust to the deployed
   client if model accessors differ.) A GCM auth-tag failure on any row
   aborts the row update — stop and investigate; do not skip rows silently.
5. **Swap the key:** set `API_KEY_ENCRYPTION_KEY=<new key>` in `.env`;
   destroy the old key copy everywhere except the step-1 backup.
6. **Start + verify:** `docker compose up -d api worker`, then:
   - a sync resource leaves `delayed` / completes (worker decrypted a key);
   - Settings shows the masked key (`••••last4`) unchanged;
   - send a test alert to a Discord channel (decrypt path in worker dispatch);
   - worker/api logs show no `Unsupported state or unable to authenticate data`
     (GCM tag errors) and no decryption exceptions.

## Rollback

Restore the step-1 database dump + old `.env` (rotation is all-or-nothing
per row, so a half-rotated database must NOT be mixed with either key).
Never run old-key and new-key app instances against the same database
during the window.
