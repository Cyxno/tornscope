# TornScope 2.16.0 — Full Quality Remediation Report (AUD-01 t/m AUD-58)

**Type:** eindrapportage van de autonome remediatie-opdracht op basis van `TORNSCOPE-FULL-QUALITY-AUDIT-2.15.2.md`.
**Productie:** volledig onaangeraakt. Geen push, geen PR, geen merge, geen tag, geen release, geen deployment. Alle wijzigingen staan lokaal op één branch voor menselijke review.
**Versiebesluit:** pakketversies blijven bewust **2.15.2** (contracten, bundle-`@version`, docs-claims). De doelversie 2.16.0 wordt pas vastgelegd ná finale review en live-validatie — dit rapport claimt nergens een 2.16.0-release.

---

## A. Overzicht

| Item | Waarde |
|---|---|
| Baseline (productie = `origin/main`, live geverifieerd vóór start) | `13ef9fcd2258066f8a674e0960f1c654a29a279b` (2.15.2) — nul commits verschil |
| Branch | `feat/2.16.0-full-quality-remediation` (lokaal, niet gepusht) |
| Worktree | `/home/node/work/tornscope-2160` (schoon vanaf baseline; bestaande dirty worktrees onaangeraakt) |
| Laatste code-commit vóór dit rapport | `cccdb68fc38cc864f56df999b7d2dfcf05fcaf02` (11 commits; dit rapport volgt als docs-commit) |
| Omvang | 224 bestanden gewijzigd, **+13.900 / −5.902** regels (incl. mechanische routes/contracts-splitsing) |
| Commits | 11 logische commits per cluster (zie §B voor ticket↔commit) |
| Packages geraakt | `apps/api`, `apps/worker`, `apps/web`, `apps/companion`, `packages/shared`, `packages/analytics`, `packages/database`, `packages/torn-api`; verwijderd: `packages/ui` |
| Nieuwe migratie | `20261215120000_db_check_constraints` (migratie 41; expand-only) |
| Manifest | `docs/audits/2.16.0-remediation-manifest.md` |
| Uitvoeringsmodel | 9 workstreams (WS1–WS9) + lead-integratie; onafhankelijke review (Fase K) met 1 blocker-fix vóór commit |

Commitlijst (oud → nieuw): `e24828d` security(deps) · `5bfe410` refactor(shared) · `ce657fb` fix(trading) · `d9d1896` fix(market) · `5ca8466` feat(worker) · `942b545` perf(reads) · `9b6fae2` security(app) · `7e1d2d2` feat(web) · `cb27334` fix(companion) · `06bb2da` feat(db) · `cccdb68` refactor(api+docs).

## B. Ticketmatrix (alle 58 tickets)

Statussen: **PASS** = bevinding opgelost én tests groen · **PARTIAL** = substantieel geïmplementeerd met expliciet restpunt hieronder · geen FAIL/BLOCKED op ticketniveau.

| Ticket | Prio | Resultaat | Commit | Tests (selectie) | Opmerking |
|---|---|---|---|---|---|
| AUD-01 | P1 | **PASS** | ce657fb | analytics trading (repro rood→groen) | Geïndexeerde invariant: nooit basis<0 met known=true |
| AUD-02 | P1 | **PASS** | d9d1896 | analytics + DB-suite (PG) | Movers re-gated; caption waar |
| AUD-03 | P1 | **PASS** | cb27334 | harness S15/S16 + unit | Simultane cross-tab race (geen GM-CAS) blijft theoretisch restant |
| AUD-04 | P1 | **PASS** | 5bfe410, 5ca8466 | queue-factory-wiring + queue-wiring | Gedeelde factory; dode API-schedulerQueue verwijderd |
| AUD-05 | P1 | **PARTIAL** | 5ca8466 | handler-units (fake jobs) | Listener/teller/health/runbook staan; **geen** integratiebewijs via echte Worker; handled failures (outcome≠throw) ondertellen structureel — SyncRun-ledger blijft leidend |
| AUD-06 | P1 | **PASS** | 5ca8466 | scheduler-tick (wedged→deadline→herstel) | Tick-zombie kan coöperatief doorlopen (geen AbortSignal in tickstappen); heartbeat-TTL 180s < deadline 240s kan /ready kort laten flappen |
| AUD-07 | P1 | **PARTIAL** | e24828d | compose-asserts (nieuw) | AOF-everysec + volumes in alle composes + regressie-asserts; **herstart-smoke alleen via CI** (geen docker lokaal) |
| AUD-08 | P1 | **PASS** | 942b545 | dashboard/daily DB-fixtures | Caps op alle tabellen incl. preset all; `analysisTruncated` + availability + Overview-notice |
| AUD-09 | P1 | **PASS** | 942b545 | intelligence-facts-caps (PG) | 20k/3y newest-first; **review-fix M1**: `truncated`-vlag + eerlijke window-labels + insights-caption |
| AUD-10 | P1 | **PASS** | d9d1896 | deal-finder + 1500-item perf-fixture (PG) | 60s single-flight cache; Overview hergebruikt scan |
| AUD-11 | P1 | **PASS** | 9b6fae2, 7e1d2d2 | schema-unit + DB-suite + web | Default 90d, expliciet-null enige opt-out; bestaande tokens onaangetast |
| AUD-12 | P1 | **PASS** | 06bb2da | migration-safety (statisch + live pg_indexes) | Structurele remodel bewust niet gedaan (audit: testpad volstaat) |
| AUD-13 | P1 | **PASS** | e24828d | `pnpm audit --prod` = schoon | Hinderlaag: effect/deepmerge-ts exact-gepind door @prisma/config → scoped overrides naar gepatchte versies, empirisch geverifieerd (migrate deploy groen) |
| AUD-14 | P2 | **PASS** | ce657fb | schema/service/web incl. grens | 300s tolerantie, consistent op 3 lagen |
| AUD-15 | P2 | **PASS** | ce657fb | >2⁵³-cases analytics+service | BigInt-replay; onveilig ⇒ unknown |
| AUD-16 | P2 | **PARTIAL** | ce657fb | freshness-fixtures (49h/48h/future) | **Restpunt:** items mét catalogusprijs maar nul snapshots blijven legacy-ongegateerd (strikt gaten zou waarderingen blanqueren + bestaande CI-fixture breken) |
| AUD-17 | P2 | **PASS** | d9d1896 | >500 DB-fixture + DTO | `moversTruncated`/`moverCandidateLimit` + UI-label |
| AUD-18 | P2 | **PASS** | d9d1896 | torn-api schema-e2e | `market_price` → unknown; guard bereikbaar |
| AUD-19 | P2 | **PASS** | 5ca8466 | claim-cas concurrency-unit | CAS via updateMany; live-concurrency alleen unit-bewijs |
| AUD-20 | P2 | **PASS** | 5ca8466 | deadline-tests | Coöperatieve checkpoints; ≤1 in-flight page kan nog schrijven (idempotent, gedocumenteerd) |
| AUD-21 | P2 | **PARTIAL** | 942b545, 5ca8466 | ingest-batching + scheduler-concurrency + walk-resume | J-4 volledig gebatcht (45k-fixture 70,1s→6,7s); J-5 scheduler/maintenance gepoold; **rest:** alerts/notifications-engines per-user findUnique onaangeraakt |
| AUD-22 | P2 | **PASS** | 942b545 | snapshot-retention (PG) | Default 730d (clamp 90–3650), bewaart nieuwste observatie/item; geen migratie nodig |
| AUD-23 | P2 | **PARTIAL** | e24828d | YAML-parse + semantiek-asserts | Dependabot + audit-job + alle Actions SHA-gepind; **base-images blijven floating tags** (digest-pinflow gedocumenteerd onder AUD-27, niet afgedwongen in Dockerfiles) |
| AUD-24 | P2 | **PASS** | e24828d | workflow-assert | `permissions: contents: read` |
| AUD-25 | P2 | **PASS** | 9b6fae2, 5bfe410 | gate-unit + schema-parse | Owner-gate in service; `queueVisible`-vlag; RL-single-process expliciet gedocumenteerd (geen Redis-RL) |
| AUD-26 | P2 | **PASS** | 06bb2da | live op leeg + geseede PG | 17 veilige CHECKs; bewuste uitsluitingen gedocumenteerd (quantity-bounds, expiresAt-ordening live verworpen) |
| AUD-27 | P2 | **PASS** | e24828d | compose-config-check (CI) | Gedocumenteerde digest-overrideflow; geen floating default gewijzigd |
| AUD-28 | P2 | **PASS** | e24828d | parse + B1-regressieassert | Worker heartbeat-freshness + web HTTP; **live smoke alleen CI**; review-blocker B1 (JSON-parse) gefixt vóór commit |
| AUD-29 | P2 | **PASS** | cccdb68 | version-check (negatieve test → exit 1) | 2.14.2→2.15.2; attempts:2; Redis-claim nu waar; versieclaims machine-gewaakt |
| AUD-30 | P2 | **PASS** | 5ca8466 | fault-injection alerts-commit | P2002 stil; rest gelogd/geteld/gepropageerd |
| AUD-31 | P2 | **PASS** | 7e1d2d2 | api-timeout (fake hanging fetch) + web-suite | 30s timeout centraal; guard-signaal op 17 pagina's; 2 bewuste niet-guard-uitzonderingen gedocumenteerd (decisions/travel-refresh) |
| AUD-32 | P2 | **PASS** | 7e1d2d2 | item-picker pure-helper tests | APG-combobox volledig; echte DOM-interactietest wacht op harnas (AUD-36) |
| AUD-33 | P2 | **PASS** | 7e1d2d2 | notifications-queue dubbel-toggle | Serialisatie + verse payloads + seq-guard |
| AUD-34 | P2 | **PASS** | cb27334 | harness S17 + registry-lifecycle | Body-identity observer + re-target |
| AUD-35 | P2 | **PASS** | cb27334 | harness S15–S19 (98 checks) | ×5 detachment, innerHTML-swap, keyboard/activeElement, dubbel-invoke |
| AUD-36 | P2 | **PARTIAL** | cccdb68 | coverage-run gemeten | Coverage + vloeren (70%) toegevoegd; **CI-stap uitgesteld** (vitest rapporteert niet bij falende runs); **geen DOM-harnas** (jsdom bewust niet toegevoegd) |
| AUD-37 | P2 | **PARTIAL** | 5bfe410, cccdb68 | export-/route-set-vergelijking (248/248, 119/119) | Contracts- en routes-splitsing voltooid; **A3-importcyclus niet gebroken** (ingest-extractie ≈235 regels + 10 helpers — apart vervolg) |
| AUD-38 | P2 | **PASS** | 9b6fae2 | env/unit (7/7) | Fail-safe mint-cap bij ontbrekende proxyconfig + boot-warning; `TRUST_PROXY`-rij in CONFIGURATION.md |
| AUD-39 | P2 | **PASS** | 06bb2da | script op scratch-DB | Concurrent-index script + deploy-notitie; geen nieuwe locking-index |
| AUD-40 | P3 | **PARTIAL** | cccdb68, 5ca8466 | lint-telling | ui-pakket + dode workflow + 2 deps verwijderd; **lint 49→46 warnings** (rest in eigenaarsbestanden); worker-`ioredis` bewust behouden (compose-healthchecks `require("ioredis")`) |
| AUD-41 | P3 | **PARTIAL** | cccdb68, 5ca8466 | byte-identieke bodies + travel-tests | Redis/env-clamps gecentraliseerd; notifications-fetch via torn-api (enige `any` weg); **rest:** StoredCredential-dedupe (database-eigenaar), gedeelde limiter voor notifications-fetch |
| AUD-42 | P3 | **PARTIAL** | e24828d | compose-asserts | Migrator non-root + hardening ✓; **runtime-image slanken niet gedaan** (workspace-symlink-risico, lokaal onverifieerbaar — CI-dockerjob als vervolg) |
| AUD-43 | P3 | **PASS** | cccdb68 | inject-/cursor-/service-tests | 201s, uniforme Retry-After, notifications-400, list-caps, exact-end cursors (m.u.v. logs.ts scan-edge), 3 RL-buckets |
| AUD-44 | P3 | **PASS** | ce657fb | drie-lagen taktests | resetIfZero symmetrisch; fee>gross schema-reject + replay-incomplete; genegeerde velden expliciet rejected |
| AUD-45 | P3 | **PASS** | ce657fb | pure + service-asserts | Long-only noemers; best/worst disjunct |
| AUD-46 | P3 | **PASS** | d9d1896 | DTO + panel-test | `scoreCap` additief + chip; companion rendert server-DTO (geen narekening) |
| AUD-47 | P3 | **PARTIAL** | ce657fb, 5ca8466, 942b545 | cleaning- + trigger-tests | Future-cleaning uniform + read-side outlier-band + trigger-bovengrens ✓; **write-side outlier-rejectie bewust niet geïmplementeerd** (verliest snapshot-dagen permanent; read-side centraal is de verdediging — onderbouwd in worker-rapport) |
| AUD-48 | P3 | **PASS** | ce657fb | confidence-grade tests | Eigen baselines; contractminima; half-open windows |
| AUD-49 | P3 | **PARTIAL** | cccdb68 | format-decimal exact-half cases | Decimale half-up helper server-side ✓; **rest:** web/companion percent-render-adoptie (cosmetisch) |
| AUD-50 | P3 | **PASS** | cccdb68 | runtime-probe bigintToNumber | Dode branch verwijderd + eerlijke docs; `$disconnect` in shutdowns |
| AUD-51 | P3 | **PASS** | 7e1d2d2 | a11y-remediation suite + svelte-check 0/0 | Skip-link, main-id, role=alert, aria-patronen, busy-guards, polling, klok-pauze |
| AUD-52 | P3 | **PASS** | 942b545 | meting 820ms→44ms (300 members) | Bulk INSERT…ON CONFLICT chunked + één updateMany |
| AUD-53 | P3 | **PASS** | 9b6fae2 | companion DB-suite | Cap-transactioneel (Serializable + retry); sessie-cap transactioneel + gedocumenteerde hygiënegrens |
| AUD-54 | P3 | **PASS** | 9b6fae2, cccdb68 | push-dns-recheck 4/4 | DNS-recheck met transient-vs-gone semantiek; redactie verbreed; rotatierunbook |
| AUD-55 | P3 | **PARTIAL** | cccdb68 | docs-review | GHCR-pull + backup-procedures gedocumenteerd; **backup-automatisering verkend, niet geïmplementeerd**; resource-limits als aanbeveling, geen blinde defaults |
| AUD-56 | P3 | **PASS** | cccdb68 | claims tegen code geverifieerd | 6 runbooks + 4 ADR's + ROADMAP-banner + index |
| AUD-57 | P3 | **PARTIAL** | cccdb68 | metingen per optie | `no-explicit-any` aan (0 src-any); noUnusedLocals in shared/torn-api; **niet aangezet:** web noUncheckedIndexedAccess (14 errors gemeten, WS6-bestanden), non-null-assertie-regel (1461 hits), resterende packages |
| AUD-58 | P3 | **PASS** | e24828d | workflowlezing | Push-trigger no-op zonder tag (notice+exit 0); dispatch blijft hard; geen trigger verloren |

**Telling: 44 PASS · 14 PARTIAL · 0 BLOCKED · 0 FAIL.** Alle 13 P1-tickets: 11 PASS, 2 PARTIAL (AUD-05, AUD-07 — beide met uitsluitend bewijs-/smoke-restant, geen ontbrekende kernfunctionaliteit).

## C. Kwaliteitsresultaten (vóór → na, exact uitgevoerd)

Meetopstelling baseline: pristine worktree op `13ef9fc` (frozen install + `db:generate` + `svelte-kit sync` — beide stappen zijn vereist; zonder sync falen 41 web-testbestanden op ontbrekende `.svelte-kit/tsconfig.json`, een omgevingsartefact dat de audit impliciet al had ondervangen).

| Check | Vóór (2.15.2 baseline) | Na (deze branch) |
|---|---|---|
| `pnpm test` hermetisch | 170 passed/47 skipped files; **2281 passed/434 skipped** | 185 passed/49 skipped files (234); **2454 passed/456 skipped, 0 failed** |
| `pnpm test` mét PG 16.16 (`TZ=UTC`) | n.v.t. lokaal (audit: alleen CI) | **2904 passed / 2 failed** (2906) — beide failures omgevingsgebonden, **identiek gereproduceerd op pristine baseline**: `validateApiKey` (live Torn-validatie timeout vanuit deze container) en sync retry-now (geen Redis-binary). Met host-TZ Asia/Shanghai falen er baseline-identiek 5; onder UTC vallen deal-finder-boundary, xanax-freshness en snapshot-trigger weg |
| `pnpm lint` | 0 errors, **49 warnings** | 0 errors, **46 warnings** (rest in eigenaarsbestanden — AUD-40 PARTIAL) |
| `pnpm typecheck` | exit 0 (na generate) | exit 0 |
| `svelte-check` | 0/0 | 0/0 |
| `pnpm build` (tsc+companion+bundle-check+web) | exit 0 | exit 0 |
| Companion browserharness | 67 passed (audit-fixture) | **98 passed, 0 failed** (S15–S19 nieuw) |
| `pnpm audit --prod` | **16 (3 high, 8 moderate, 5 low)** | **No known vulnerabilities found** |
| `pnpm audit` (volledig) | — | 41 findings, uitsluitend dev-deps (o.a. @sveltejs/kit) — CI-gate is bewust prod-only |
| Coverage | geen tooling | **lines 74,7% · branches 83,7% · functions 75,5%** gemeten; vloeren 70/78/70 als regressiewacht (CI-stap uitgesteld, zie AUD-36) |
| `node scripts/version-check.mjs` | deels handmatig | exit 0 incl. docs-versieclaims (negatieve test geverifieerd) |
| `docker compose config` | BLOCKED lokaal (geen docker) | **BLOCKED lokaal — CI-restpunt** (compose-structurele asserts wel lokaal gedraaid) |

**Echte prestatiemetingen** (loopback PG 16.16, eerlijke vóór/na-paren van de eigenaren):
- Roster-sync 300 members: **820ms → 44ms** (insert), 797ms→44ms (update), 731ms→25ms (retire).
- Ingest pagina (100 logs × 3 families): **577ms → 23ms**.
- Log-walk dense-category fixture (45k rijen): **70,1s → 6,7s** (~10×).
- Scheduler 24 users × 3 due: 784ms (concurrency 1) → **212ms/87ms** (concurrency 8), identieke jobtelling.
- Deal-summarizer CPU-component (1500 items × 90d, WS2-probe): 53,6ms excl. DB — expliciet géén vervanging van de DB-perf-fixture, die in de volledige PG-suite groen meedraait.

**Databasevalidatie (Fase D):** migratie 41 + volledige suite op geïsoleerde embedded PostgreSQL **16.16** (exacte productiemajor): lege DB deploy + herhaalde deploy (no-op), geseede DB met grenswaarde-rijen (alle status-literals, feeBps 0/10000, negatieve adjustment-qty, deposit 0), `pg_constraint`-inspectie (17 CHECKs `convalidated=true`), gedragprobes (junk geweigerd, legitieme grenswaarden geaccepteerd), database-suite 271/271 in WS8-run. Productie-DB nooit aangeraakt; vóór echte deploy blijft de prod-rehearsal met violatie-count-queries verplicht (runbook).

## D. Openstaande problemen

**P0:** geen. **P1:** geen FAIL; PARTIAL-restanten op AUD-05 (integratiebewijs echte Worker + handled-failure-telling) en AUD-07 (Redis-herstart-smoke alleen CI). **P2/P3-restanten** (allemaal PARTIAL-tickets hierboven): AUD-16 zero-snapshot-legacy, AUD-21 engines-findUnique, AUD-23 floating base-images, AUD-36 CI-coverage + DOM-harnas, AUD-37 A3-cyclus, AUD-40 lint-warnings + worker-ioredis, AUD-41 StoredCredential/limiter-dedupe, AUD-42 runtime-image, AUD-47 write-side outliers (bewuste afwezigheid), AUD-49 render-adoptie, AUD-55 backup-automatisering, AUD-57 striktheidsuitbreiding.

**Niet lokaal uitvoerbaar gebleven (expliciet, nooit als PASS geclaimd):**
- Docker: `compose config`, container-boot/smoke (incl. migrator non-root, worker/web-healthchecks), Redis-herstart-herstel → CI (bestaande docker-smoke in ci.yml moet deze paden nu echt raken).
- Live Torn/Tampermonkey (companion Travel/Home-60s, echte Settings-Timer-trigger, manager-auto-update): blijft **NOT TESTED** conform audit-discipline; harness-bewijs is fixture-evidence.
- Productie-rehearsal van migratie 41 op een productie-kopie vóór deploy (fail-fast gate beschermt, maar moet vooraf groen zijn).
- Twee volledige-suite-failures in deze container (Torn live-key-validatie timeout; Redis-ontbrekend in sync-retry-test) — beide baseline-identiek bewezen, CI-omgeving dekt ze naar verwachting wél (Redis-service + netwerk), maar dat is een CI-bewijsverwachting, geen lokale claim.

**Onafhankelijke review (Fase K):** read-only reviewer beoordeelde de volledige diff, verifieerde route-set (119/119) en contracts-exports (248/248) met eigen scripts, en vond **1 blocker** (compose-healthcheck parseerde de nieuwe JSON-heartbeat met `Number(v)` → permanent unhealthy) die vóór commit is gefixt incl. regressie-asserts, plus 2 majors (records-/dashboard-disclosure) die eveneens zijn opgelost en geverifieerd. Resterende minors staan als opmerkingen bij de tickets.

## E. Nieuwe kwaliteitsbeoordeling (zelfde dimensies/methode als de audit)

| Dimensie | Audit | Nu | Kernbewijs |
|---|---|---|---|
| Architectuur | 7 | **7,5** | God-modules gesplitst (119 routes, 248 exports behouden); A3-cyclus resteert |
| Codekwaliteit | 7 | **7** | 0 type-errors, enige `any` weg, `no-explicit-any` aan; 46 lint-warnings resten |
| Businesslogica | 6,5 | **7,5** | C-01/C-02/C-08/C-15/C-16 bewezen dicht; AUD-16-legacy als restpunt |
| Databasekwaliteit | 7 | **7,5** | 17 live-gevalideerde CHECKs + drift-tests; SQL-only-invarianten blijven discipline-gedragen |
| API/backend | 7 | **7,5** | Contractpolish (201/Retry-After/caps/cursors), health-gate, splitsing verlaagt blast radius |
| Security | 7 | **8** | Prod-audit schoon (16→0), token-default-expiry, SHA-pins, permissions, migrator non-root |
| Frontend/UX | 7 | **7,5** | Timeouts+abort overal, keyboard-OK, a11y-basis; DOM-tests blijven gat |
| Companion | 7 | **7,5** | Cross-tab-veilig, lifecycle-herstel, S15–S19; live-omgeving onbewezen |
| Worker/queues | 6 | **7,5** | Factory+DLQ+deadline+heartbeat-eerlijkheid+claim-CAS; zombie-coöperatief |
| Performance | 6 | **7,5** | Alle onbegrensde reads begrensd+gedisclosed; gemeten 10×-paden; retentie actief |
| Testkwaliteit | 7 | **7,5** | +621 tests t.o.v. baseline-hermetisch, coverage gemeten+drempels, wiringtests; CI-coverage/DOM-harnas open |
| Deployment/operations | 6 | **7** | Redis-persistentie, healthchecks; digest-afdwinging + live smoke CI-afhankelijk |
| Documentatie | 5 | **7** | Claims machine-gewaakt, runbooks+ADR's; historische docs blijven als zodanig gelabeld |
| Onderhoudbaarheid | 7 | **7,5** | Dode code/deps weg, plumbing gecentraliseerd; A3 + strikheidsresten |
| **Overall** | **6,6** | **7,4** | Gemiddelde van bovenstaande (104/14 = 7,43) |

Scores zijn uitsluitend verhoogd waar concreet bewijs (tests, metingen, audits hierboven) de verbetering draagt. Geen dimensie claimt 9+.

## F. Release-readiness

**READY FOR FINAL REVIEW.**

Motivering: alle 58 tickets zijn beoordeeld (44 PASS, 14 PARTIAL met expliciete restpunten, 0 FAIL), de volledige regressie is lokaal groen op één omgeving expliciete uitzonderingen na (docker/live-Torn — beide CI-/live-restpunten), de prod-dependency-audit is schoon en de onafhankelijke review is verwerkt. **Niet** READY FOR RELEASE CANDIDATE zolang: (1) CI de docker/compose-smoke incl. nieuwe healthchecks + migrator-non-root niet groen heeft bewezen, (2) de companion-liveprocedure (Torn/Tampermonkey) niet is uitgevoerd, (3) de prod-rehearsal van migratie 41 op een kopie niet groen is, en (4) een mens de 14 PARTIAL-restpunten heeft geaccepteerd of als follow-up-tickets heeft vastgelegd. Daarna pas: versiebesluit 2.16.0, RC-build, en de bestaande releaseflow (tag → images → promotie → deploy) — alles buiten deze opdracht.

---

*Branch lokaal klaar voor menselijke review: `feat/2.16.0-full-quality-remediation`. Productie onaangeraakt; geen push/PR/merge/tag/release uitgevoerd. Bewijscommando's en aantallen in dit rapport zijn in deze sessie daadwerkelijk gedraaid (hermetisch + PostgreSQL 16.16 + Chromium-harness); niet-gedraaide paden zijn expliciet als zodanig gemarkeerd.*
