# Evidence bundle — TornScope 2.18.11 voorbereiding en rehearsal

Deze map bevat een compacte, geheenvrije selectie van het bewijs voor
`docs/roadmap/2.18.11-PRODUCTION-PREPARATION-AND-REHEARSAL.md`.

- **Volledige ruwe bewijsvoering:** `/tmp/opencode/prep-2.18.11/` (niet in Git;
  tijdelijke sandboxopslag). `BRIEF.md` beschrijft de opdracht en de
  productiebeperkingen; `env.json` is de rehearsalconfiguratie zonder
  wachtwoorden (uit `isolated/env.json`).
- **Bronbestanden:** kopieën van de genoemde rapporten/manifesten uit
  `agent1/`, `agent2/`, `agent3/`, `agent4/`, `agent5/`, `isolated/` en
  `BRIEF.md`, plus de secret-free geselecteerde evidence van Agent 5 onder
  `agent5/evidence/`. Bestandsnamen zijn hier vereenvoudigd; de originele
  paden staan in ieder bestand en in het eindrapport.
- **Niet opgenomen:** productie-`.env`, back-up-`.env`, wachtwoorden,
  sessiecookies/HTTP-responses met credentials, volledige ruwe logs,
  container-env-inspecties en de grote OCI-archieven. Deze blijven op de
  genoemde `/tmp`-paden; productie is nooit gewijzigd.
- **Secret-scan:** alle hier opgenomen bestanden zijn gescand tegen de
  waarden uit `isolated/secrets/` en de back-up-`.env`; er zijn **0**
  geheime/credentialwaarden gevonden. Alleen openbare configuratieteksten
  (`tornscope`, `2.17.0`, `ghcr.io`, `https://api.torn.com`) komen overeen.
- **Integriteit:** `SHA256SUMS` dekt elk bestand in deze map behalve zichzelf.
  Na de laatste wijziging is `sha256sum -c SHA256SUMS` vanuit deze map
  uitgevoerd op 2026-12-24T23:47:47Z (2026-12-25 00:47 CET): **64/64 OK**. De SHA-256 van
  `SHA256SUMS` zelf staat in het eindrapport §7/§16 (een bestand kan zijn
  eigen hash niet bevatten).
- **Agent 5:** het onafhankelijke reviewverslag (inclusief de re-review)
  staat in `agent5/report.md`, het eindverdict **`APPROVED`** na correcties
  in `agent5/STATUS.txt`, en de 25 secret-free geselecteerde
  bewijsbestanden in `agent5/evidence/`. Ruwe `agent5/envfiles/` en ruwe
  app-logbestanden zijn bewust **niet** opgenomen.

## Inhoud

| Bestand | Bron / inhoud |
|---|---|
| `BRIEF.md` | Gedeelde opdracht-/isolatiebrief |
| `env.json` | `isolated/env.json`: rehearsalmanifest zonder secrets |
| `agent1-report.md`, `agent1-facts-v2.txt`, `agent1-candidate-v2.json`, `agent1-candidate-v1-historical.json`, `agent1-oci-archives-v2.sha256`, `agent1-rollback-manifest.json` | Release engineering, kandidaat v2, historische v1, 2.17.0-rollbackruntime |
| `agent2-report.md`, `agent2-STATUS.txt`, `agent2-ROLLBACK_STATUS.txt`, `agent2-restore-run.txt`, `agent2-restore.stdout.log`, `agent2-restore-validation-summary.txt`, `agent2-findings-v2.md`, `agent2-app-test-runs-v2-summary.txt`, `agent2-rollback-findings.md`, `agent2-rollback-final-db-summary.txt`, `agent2-rollback-final-state-check.txt` | Back-upinspectie, restore, v2-appvalidatie, rollback en full-restore functionele validatie |
| `agent3-report.md`, `agent3-*.json` | Canonieke migraties 42→47, replay, stress, orphan-negatief, lock-timeout, cascade |
| `agent4-report.md`, `agent4-compose-proposal.md`, `agent4-testdns-summary.md`, `agent4-rollback-guard-summary.md`, `agent4-FINAL_VERIFIED.txt`, `agent4-posttest-status-summary.txt` | Read-only productie/Watchtower-analyse, isolatie, testdns v2, rollback-guard, post-test eindcontrole |
| `agent5/report.md`, `agent5/STATUS.txt`, `agent5/evidence/*` | Onafhankelijke review (initiële bevindingen + herreview), verdict en secret-free reproductie-evidence |
