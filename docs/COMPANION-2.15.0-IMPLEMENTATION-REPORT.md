# TornScope 2.15.0 — Companion Foundation

## Fase 1: Implementation Report

| | |
|---|---|
| **Datum** | 13 december 2026 |
| **Branch** | `feat/companion-2.15.0-foundation` (niet gepusht, geen PR/merge/tag/release) |
| **Basis** | `main` @ `06dd1ef` (2.14.3, migratie 40) + Fase 0-audit (`docs/COMPANION-2.15.0-ARCHITECTURE-AUDIT.md`) |
| **Migraties** | **Geen.** Geen database-, productie- of configuratiewijzigingen in productie. |
| **Stopmoment** | Na dit rapport. Push/PR/merge/tag/release/GHCR/deployment alleen met afzonderlijke expliciete toestemming. |

Commits op de branch (8): auditdoc → Core foundation → scope-keuze + Settings-tab → F1-endpoint + F2-build/CI → Playwright harness → docs D1–D7 → lint-config → review-fixes. Totaal t.o.v. `06dd1ef`: 51 bestanden, +4407/−942 regels (incl. auditrapport en nieuwe tests/harness).

---

## 1. Geïmplementeerde onderdelen

### Fase A — distributie & compatibiliteit (F1–F6)

- **F1 — Instance-specifiek updatekanaal.** Nieuw web-endpoint `GET /companion/tornscope-companion.user.js`
  (`apps/web/src/routes/companion/tornscope-companion.user.js/+server.ts` +
  `apps/web/src/lib/server/companion-userscript.ts`). De gebouwde bundle wordt niet langer als static
  file geserveerd, maar via dit endpoint met absolute `@updateURL`/`@downloadURL` geïnjecteerd vanuit
  uitsluitend operator-config (`ORIGIN`, fallback `APP_BASE_URL` — nooit de request-Host; geverifieerd
  met een vervalste Host-header). Zonder geldige canonieke config wordt de bundle ongewijzigd geserveerd
  met header `x-tornscope-update-channel: unconfigured` (i.p.v. beloofde updates); ontbrekende bundle →
  `missing-bundle`. Geen globale update-URL; de URL wijst altijd naar de eigen instance.
- **F2 — Build & CI.** Root `build` bouwt nu de Companion vóór de web-build en draait
  `scripts/ci/companion-bundle-check.mjs` (bundle bestaat; `@version` == manifest; `@name`/`@match`;
  geen `@require`). `pnpm dev` bouwt de bundle vooraf. CI heeft een expliciete bundle-checkstap en de
  Playwright-stap; de Docker-smoke probeert nu status, content-type, update-channelheader en `@version`
  op het live endpoint.
- **F3 — GM-compatibiliteitsadapter.** Nieuw `core/gm-bridge.ts`: één interne interface over legacy
  `GM_*`-globals en moderne Promise-`GM.*`, per-operatie gestapeld (modern eerst, legacy fallback) voor
  storage, HTTP en menucommando's. Banner grant nu beide generaties. Managerloze omgeving: HTTP faalt
  typed (`GmUnavailableError` → `network`-fout in UI) i.p.v. stille page-fetch. Schrijf-/leesfouten in de
  manager-backend propageren (na review-fix) i.p.v. stil als "leeg" behandeld te worden.
- **F4 — Browser-fixtureharness.** `apps/companion/tests/browser/run.mjs` (Playwright-core, echte
  Chromium): gesimuleerde Torn-pagina's (imarket/bazaar/trade/unlabeled/CSP), legacy- én modern-GM-stubs,
  19 checks groen (zie §5). Inhoudsasserties via CDP omdat de paneel-shadow-root bewust **closed** is
  (token-inputbescherming). Expliciet géén claim van echte managerintegratie — die blijft de handmatige
  checklist (`docs/COMPANION-LIVE-TEST.md`), nu met update-/persistentiechecks.
- **F5 — Robuustheid.** Signature wordt pas vastgelegd ná succesvolle verwerking (deterministische
  leeg-staat-posities committeren wél); begrensde retry met 5 s backoff die bij gewijzigde pagina-inhoud
  direct opnieuw probeert plus één geschedule retry; force-vlag behouden bij mid-flight wijzigingen.
  `<body>`-wachter in de lifecycle (poll tot ~5 s) + null-bewaking in theme-resolutie.
- **F6 — HTTPS & configuratie.** `normalizeApiBase` weigert `http:` tenzij expliciete
  `allowInsecureHttp`-opt-in; paneel toont live waarschuwing (en geblokkeerde-save-boodschap), web-Settings
  waarschuwt bij HTTP-instance. HTTPS is de enige stille route. Token/apiBase worden getrimd bij opslag
  (pasted-whitespace-regressie uit review hersteld).

### Fase B — Companion Core

Structuur volgens ontwerp (`core/`, `ui/`, `parsers/`, `modules/market.ts`, `format.ts`):
registry met modulecontract (id/titel/scopes/page-kinds/init/onPage/onSettingsSaved/destroy, uniforme
foutisolatie), lifecycle (body-wait, MutationObserver, hash/popstate, pushState/replaceState-wrap met
herstel, gedeelde debounce incl. navigatie), eventbus, API-client (typed errors incl. aparte
`forbidden`/scope-fout), notifier-plumbing (geen feed in 2.15.0), shell met module-navigatie, gepersisteerde
collapse/positie/actieve-module en module-toggles in het settingsformulier. De bestaande
Market-functionaliteit is ongewijzigd gedrag (parsers zijn 100%-renames; render-output identiek).

**Settings-schema v2** (`core/settings.ts`): één JSON-document in GM-storage; migratie v1→v2 behoudt
apiBase/token/thema zonder opnieuw pairen. V1-sleutels worden pas verwijderd ná een gelezen-en-geverifieerde
v2-write; bij storagefalen wordt er niets geschreven/verwijderd (degraded-modus, in-memory defaults).
Save doet een reload-merge tegen de backend (multi-tab veiligheid); collapse/actieve module/positie
overleven pagina-herlaad (browser-fixture-bewijs S5).

### Fase C — Settings → TornScope Companion

Dedicated tab (`?tab=companion`); de oude sectie in "API & Data" is vervangen door een doorverwijzing.
De component toont: instance-status, **feitelijk aangeboden** userscriptversie + update-channelstatus
(opgehaald van het endpoint, incl. `missing-bundle`), absolute instance-install-URL, managerinstructies
(TM/VM/GM4), creatie met scope-keuze en expiry, eenmalige plaintext + Copy/Dismiss, tokenlijst mét expiry
en verlopen-badge, revoke-2-step, HTTPS-waarschuwing, module-overzicht (Market nu; HUD/Travel/Faction/
Notifications expliciet als toekomstig gelabeld), troubleshooting, en de expliciete notitie dat
browser-installatiestatus niet betrouwbaar vanuit web-Settings vaststelbaar is. Privacy-paneel documenteert
Companion-tokenopslag. Notificatievoorkeuren blijven uitsluitend in de Notifications-tab.

### Fase D — Token- en scopehygiëne

`CompanionTokenCreateInputSchema` krijgt optionele `scopes` (niet-lege subset van bestaande scopes);
weggelaten = legacy-default (beide scopes). Service sanitized + dedupliceert; leeg/ongeldig → 400.
Bestaande tokens en hun rechten ongewijzigd; server-side enforcement per route ongewijzigd
(`assertCompanionScope`); geen migratie (bestaande JSON-kolom). Toekomstige scopes worden pas issuable
wanneer hun functionaliteit bestaat. Read-only tokens krijgen in het paneel nu een correcte
scope-foutmelding i.p.v. "token rejected".

### Fase E — Documentatie (D1–D7 opgelost)

README (feature + boom + docs-tabel), SECURITY.md (Companion-tokenmodel), `docs/README.md`-index,
`COMPANION-INSTALL.md` (managers, instance-endpoint + eerlijk updategedrag, scopes/expiry, HTTPS-opt-in,
unpair), `TRADING-COMPANION.md` (§6 update/managers, §7 testdekking, compose-`ORIGIN`-caveat),
`COMPANION-LIVE-TEST.md` (updatecheck per manager, persistentiechecks, http-weigering), `docs/TRADING.md`
§10 bijgewerkt. Releasehistorie ongewijzigd.

## 2. Gewijzigde bestanden (samenvatting)

- **Companion**: `apps/companion/src/{main,format}.ts` herschreven/verplaatst naar `core/{gm-bridge,settings,api-client,events,registry,lifecycle,notify}.ts`, `ui/{shell,widgets,theme}.ts`, `parsers/{dom,parsers}.ts` (renames), `modules/market.ts`; `scripts/build.mjs` (banner grants + outdir `apps/web/companion-dist`); `package.json` (+`test:browser`, +playwright-core devDep); tests: 6 bestanden (53 tests) + browserharness.
- **API/shared**: `packages/shared/src/companion.ts` (scopes in create-schema), `apps/api/src/services/companion.ts` (scope-keuze), `apps/api/tests/companion.test.ts` (+scope-creatietest, DB-gated).
- **Web**: `src/lib/server/companion-userscript.ts` (nieuw), endpoint-route (nieuw), `CompanionSettings.svelte` (herschreven), `routes/settings/+page.svelte` (tab + doorverwijzing + privacybullet), `lib/api.ts` (scopes-param), `tests/companion-userscript.test.ts` (nieuw).
- **Build/CI/docs**: root `package.json` (build/dev), `.github/workflows/ci.yml`, `scripts/ci/{companion-bundle-check.mjs,docker-smoke-test.sh}`, `docker/web.Dockerfile` (comment), `.gitignore`, `eslint.config.js` (harness-globals), README/SECURITY/docs.

## 3. Architectuurverschillen t.o.v. het auditontwerp

1. **Bundle-locatie**: `apps/web/companion-dist/` i.p.v. `static/companion/` — nodig zodat het endpoint
   (niet de static server) de instance-metadata injecteert zonder padbotsing in adapter-node.
2. **Update-metadata server-side geïnjecteerd** i.p.v. build-time placeholders: instance-specifiek zonder
   per-instance builds; de ongewijzigde bundle blijft de fallback zonder update-URL's.
3. **GM-bridge met write-through cache + throw-semantiek** (review-fix): synchrone settings-reads blijven
   werken over async moderne storage; backendfouten worden nooit als "leeg" geïnterpreteerd.
4. **Settings-save flow**: persist → status/theme → navigatie-refresh → "Saved"-boodschap → module
   force-refresh overschrijft (blocker-fix; volgorde was in eerste versie omgekeerd).
5. **Failure-backoff in Market** i.p.v. lifecycle-breed: signature-eerst, changed-content bypass +
   geschedule retry (review-fix).
6. **Module-toggles in het paneel-settingsformulier** toegevoegd (oorspronkelijk alleen in ontwerp beloofd).
7. **EventBus/Notifier/atomic plumbing** aanwezig maar nog zonder subscribers/feeds — bewust als
   Fase-B-fundament voor 2.16.0, in 2.15.0 gedrag-neutraal.
8. **Versie blijft 2.14.3 overal** (coherent; geen bump in deze fase — zie §8, release-readiness).

## 4. Update- en managercompatibiliteitsbewijs

**Bewezen in deze omgeving:**

- Endpoint op gebouwde adapter-node server: `200`, `application/javascript; charset=utf-8`,
  `cache-control: no-cache`, `x-content-type-options: nosniff`, `x-tornscope-update-channel: instance`,
  absolute `@updateURL`/`@downloadURL` naar de geconfigureerde origin; zonder env: `unconfigured` +
  geen update-regels; met vervalste `Host: evil.example.com`: metadata blijft de geconfigureerde origin.
- Bundle-check (CI + root-build): banner/`@version` == manifest, geen `@require`.
- Adapter-contracten: 13 unit-tests (legacy/modern/memory, per-operatie fallback, foutpropagatie,
  menucommando's) + browserfixtures S1/S2 in echte Chromium met beide GM-vormen.
- Greasemonkey 4.7+ ondersteunt automatische updates (Greasespot release notes) — de installgids-claim is
  daarmee accuraat, maar **niet** in een echte manager-instantie gedemonstreerd.

**Niet bewezen (bewust geen garantie geclaimd):** werkelijke installatie/update-cycli in Tampermonkey,
Violentmonkey of Greasemonkey met extensies; dit vereist de handmatige checklist in
`docs/COMPANION-LIVE-TEST.md` (§ Update check per manager). Eveneens onbewezen: live Torn.com-markup
(fixture-tests gebruiken gesimuleerde pagina's). Documentatie belooft uitsluitend het endpointgedrag zoals
hierboven geverifieerd.

## 5. Tests en resultaten

| Gate | Commando | Resultaat |
|---|---|---|
| Volledige suite | `pnpm test` | **exit 0** — 2265 passed, 422 skipped (DB-gated; zie onder), 214 bestanden |
| Companion unit | `vitest run apps/companion/tests` | 53 passed (was 22) |
| Web endpoint-unit | `vitest run apps/web/tests/companion-userscript.test.ts` | 7 passed |
| Browser-fixtures | `pnpm --filter @tornscope/companion test:browser` | **19/19 checks passed** (legacy+modern, CSP, persistentie, F5-recovery, pushState, managerless) — 2× gedraaid |
| Lint | `pnpm lint` | **exit 0** — 0 errors, 49 pre-existente warnings (geen in gewijzigde bestanden) |
| Typecheck | `pnpm typecheck` | exit 0 |
| Svelte-check | `svelte-check --tsconfig ./tsconfig.json` | 0 errors, 0 warnings |
| Productiebuild | `pnpm build` | exit 0 (incl. companion-bundle + bundle-check) |
| Version-check | `node scripts/version-check.mjs` | exit 0 (alle 10 manifests == 2.14.3, pnpm-coherentie) |
| Route-integrity | `node scripts/ci/route-integrity.mjs` | PASS |
| Endpoint-probe | curl op gebouwde server | 200/JS/`instance` (+ host-spoof-bestendig) |

**Niet gedraaid in deze omgeving (transparant):**

- **Docker-build & docker-smoke**: geen Docker/Podman-binary in de omgeving. Scripts/CI zijn bijgewerkt
  (smoke-probe op het endpoint) maar de docker-job moet in CI groen bewijzen.
- **DB-gated suites** (o.a. de nieuwe scope-test in `apps/api/tests/companion.test.ts`): geen
  Postgres/Redis beschikbaar; lokaal geskipt (422 skipped). CI heeft de services en zal ze draaien.
- **Echte managers/live Torn.com**: handmatige checklist, nog uit te voeren door een mens met browser.

Geen flakes waargenomen; de browserharness is tweemaal volledig groen gedraaid.

## 6. Resterende beperkingen

- **Versie-bump naar 2.15.0 ontbreekt bewust** (geen release in deze fase): managers vergelijken
  `@version`, dus vóór publicatie moet de bump over alle manifests landen, anders "ziet" niemand een update.
- **Updategarantie is conditioneel**: zelf-hosters zonder canonieke `ORIGIN`/`APP_BASE_URL` (bv. compose-
  default `http://localhost:5173` op een remote host) krijgen installatie zonder werkend updatekanaal —
  Settings toont de staat, docs instrueren de operator. Dit is een bewuste consequentie van
  "nooit Host-vertrouwen".
- **Settings-voorkeuren zijn per-browser** (GM-storage); cross-device sync vereist serveropslag + migratie
  en is uitgesteld.
- **Scopes zijn client-zichtbaar alleen via tokenkeuze**; het paneel kent zijn scopes niet — een read-only
  token ziet de watchlist-knop en krijgt bij klik een correcte scope-foutmelding (geen stille weigering).
- **EventBus/Notifier** zijn fundament zonder huidige subscribers/feeds (2.16.0-terrein).
- Compose-default `ORIGIN`-localhost-caveat is gedocumenteerd maar niet afgedwongen in code (endpoint
  gebruikt de operatorconfig zoals opgegeven).

## 7. Security-review (zelf + onafhankelijk)

- Kernmodel ongewijzigd en herbevestigd: hash-only tokens, eenmalige plaintext, Bearer-only contextoppervlak,
  scope-enforcement server-side, demo-blokkade, killswitch-404, geen Torn-key in de browser, token nooit
  gelogd, input strikt-Zod/begrensd. XSS: closed shadow root + `textContent`-only overal (grep-bewijs).
- Nieuw oppervlak beoordeeld: update-endpoint (alleen env-vertrouwen, geen Host; `nosniff`; `no-cache`);
  HTTP-opt-in is expliciet, gewaarschuwd in paneel én Settings, en default uit; migratie verwijdert v1-token
  pas na geverifieerde v2-write — storagefouten propageren i.p.v. stil te falen.
- Write-through cache in de bridge is een bewuste, gedocumenteerde afwijking van 2.14.3 (token stond al in het
  settings-object in dezelfde sandbox; cache is een spiegel, manager-storage blijft bron van waarheid).

## 8. Onafhankelijke review

Onafhankelijke review (subagent, read-only) over de volledige diff `06dd1ef..HEAD`: **1 blocker, 3 major,
9 minor, 4 nits**, allen geadresseerd in commit `7968689` met tests — waaronder: settings-save-volgorde
(blocker), storagefout-propagatie + verified migration, http-migratieboodschap, vacueuze S6-assert
(paneel-unieke tekst), bootstrap-guard/teardown, per-operatie GM-fallbacks, token-trim, 403-vs-401,
backoff-herontwerp, multi-tab merge, `missing-bundle`-status, navigate-debounce, werkende module-toggles.
Expliciete no-findings van de reviewer: Host-vertrouwen, XSS, token-scope/back-compat, parserbehoud,
bundle-resolutie, scope-creep (geen migratie/automatisering/feeds). Nits bewust gelaten: dead-seam-plumbing
(EventBus/Notifier voor 2.16.0) en de versie-bump (release-stap, zie §9).

## 9. Release readiness

**Niet release-klaar zonder:** (1) versie-bump 2.14.3 → 2.15.0 over alle manifests (+ changelog/release
notes), (2) groene CI incl. docker-job en DB-gated suites, (3) handmatige live-checklist met echte
manager(s) (install + updatecheck + Torn-markup). Daarna pas: tag/release/GHCR volgens de bestaande
releaseflow — buiten deze fase.

**Wel klaar:** volledige lokale gate-set groen (2265 tests, lint/typecheck/svelte-check/build/version),
browserfixtures 19/19, endpoint live geverifieerd incl. host-spoof, review bevindingen opgelost,
documentatie eerlijk over bewezen vs. onbewezen gedrag.

---

## 10. Fase 1.5 — Verification & Reconciliation (13 december 2026)

Uitsluitend verificatie; geen nieuwe functionaliteit, geen versie-bump, geen push/PR/merge/tag/release.

### 10.1 Git-baseline en discrepantieverklaring

- Branch: `feat/companion-2.15.0-foundation`; HEAD bij aanvang: `944360d`; werkboom schoon.
- `merge-base HEAD main` = `06dd1ef6c3e…` en `merge-base HEAD origin/main` = eveneens `06dd1ef…`:
  de branch is een lineaire reeks van 9 commits boven de exacte 2.14.3-basis.
- Lokale `main` en `origin/main` (remote-tracking ref) staan beiden op `06dd1ef`.
  Een verse `git fetch origin main` was in deze omgeving **niet mogelijk** (SSH:
  "Please make sure you have the correct access rights" — deze omgeving heeft geen
  repo-toegang). Of de GitHub-`main` buiten deze omgevingen om is verplaatst, kan hier
  dus niet worden uitgesloten; er is niets gerebased of gecherry-pickt. Vóór een eventuele
  merge moet de actuele remote-`main` vanaf een geauthenticeerde omgeving worden gecontroleerd.
- **De 8-vs-9 / 51-vs-52 discrepantie is volledig verklaard en inhoudelijk onschadelijk:**
  dit rapport (§hoofding) is geschreven toen HEAD `7968689` was — 8 commits, diff
  `06dd1ef..HEAD~1` = **51 bestanden, +4407/−942** (nageverifieerd). De commit die het
  rapport zelf vastlegt (`944360d`) voegt exact **1 bestand / +218 regels** toe
  (`git show --stat HEAD`), waarmee de eindstand **9 commits, 52 bestanden, +4625/−942**
  wordt — exact de in de Fase-1-samenvatting gerapporteerde cijfers. Het rapport beschreef
  dus correct de boom van vóór zijn eigen commit; er is geen verdwenen of extra werk.

### 10.2 Docker-validatie — blokkade + equivalent bewijs

Een letterlijke `docker build` was in deze omgeving **niet uitvoerbaar**: er is geen
container-runtime geïnstalleerd (`docker`/`podman`/`buildah`/`nerdctl`: geen binaries gevonden;
apt-install vereist root dat deze omgeving niet heeft). Een rootless Podman-stack uit losse
`.deb`-extracties is in deze sandbox niet betrouwbaar op te bouwen en is niet geprobeerd als
bewijsroute. In plaats daarvan is het exacte runtimepad van de web-image nagebootst en geprobed:

- `docker/web.Dockerfile` geïnspecteerd: build-stage draait `shared build && companion build &&
  web build` (bundle → `apps/web/companion-dist/`), runtime-stage kopieert volledige `/app`,
  `WORKDIR /app/apps/web`, `CMD ["node", "build/index.js"]`, read-only rootfs.
- Diezelfde layout + CMD/cwd zijn lokaal gestart en geprobed:
  1. **Geconfigureerd** (`ORIGIN=https://ts.example.com`): `200`,
     `application/javascript; charset=utf-8`, `cache-control: no-cache`, `nosniff`,
     `x-tornscope-update-channel: instance`, `@version 2.14.3` (== manifest),
     `@updateURL`/`@downloadURL` = `https://ts.example.com/companion/tornscope-companion.user.js`.
  2. **Ongeconfigureerd** (geen `ORIGIN`/`APP_BASE_URL`): `200`, channel `unconfigured`,
     0× `@updateURL` in de body.
  3. **Host-spoofing** (`Host: evil.example.com`): update-URL's blijven naar de
     geconfigureerde canonieke origin wijzen.
- Resterend docker-bewijs voor CI: de docker-job bouwt de images en de smoke-test probeert nu
  status/content-type/channel/`@version` op dit endpoint. Er zijn geen containers of images
  aangemaakt in deze fase (er kon geen runtime starten); productie is niet aangeraakt.

### 10.3 Databasevalidatie (disposable omgeving)

Omdat er geen Docker/Postgres-binary in de omgeving aanwezig was, zijn PostgreSQL 15.20 en
Redis 7.0.15 als Debian-`.deb`s naar een lokale map geëxtraheerd en disposable gedraaid in
`/tmp` (poorten 55432/6379, trust-auth, daarna volledig opgeruimd). `vitest.setup.ts` forceert
`REDIS_URL=redis://127.0.0.1:6379/15` — de disposable Redis is daarom op 6379 gezet (CI-pariteit).
Er is geen productie-Postgres benaderd; testdata is deterministisch gereset via de bestaande
global-setup (schema-drop → migratie → demo-seed), dus geen externe gegevens.

Resultaten:

- **Volledige suite mét DB: 214 bestanden, 2687 tests — allemaal passed, 0 skipped, exit 0.**
  Inclusief `apps/api/tests/companion.test.ts` (13 tests): tokenhash-eenmalig, expiry,
  revoke/foreign-404, honesty-nulls, **nieuwe scope-creatietest** (read-only token leest context
  maar krijgt 403 op watchlist-add; ongeldige/leeg scopes → 400; weggelaten scopes → beide
  legacy-scopes), Bearer≠sessie, killswitch-404. Oude tokens blijven backward-compatible;
  **geen migratie nodig** (scopes-JSON-kolom ongewijzigd).
- Eerste DB-run had 4 failures die allen als **omgevingsartefacten** zijn geïsoleerd en daarna
  groen zijn:
  1. `privacy-rehab` xanax-freshness (−8h): disposable Postgres draaide in systeem-TZ
     `Asia/Shanghai` terwijl de testrunner UTC parst (naive-timestamp-kolommen). Met
     `timezone=UTC` groen — geen branchcode betrokken.
  2./3. `privacy-rehab` validateApiKey + `sync-operational` retryNow timeouts: vitest forceert
     Redis op poort 6379; de eerste disposable Redis stond op 56379 → BullMQ-connectie hangt.
     Standalone reproductie van `validateApiKey` slaagde in <0,5 s; na poortcorrectie groen.
  4. `snapshot-trigger-db` TTL-claim: load-flake onder volledige parallelle suite; geïsoleerd
     tweemaal groen.

### 10.4 Volledige kwaliteitsgates (opnieuw gedraaid)

| Gate | Resultaat (Fase 1.5) |
|---|---|
| `pnpm test` (met disposable DB+Redis) | exit 0 — 2687 passed, 0 skipped |
| `pnpm test` (zonder DB, Fase 1-ter vergelijking) | exit 0 — 2265 passed, 422 skipped |
| `pnpm lint` | exit 0 — 0 errors, 49 pre-existente warnings |
| `pnpm typecheck` | exit 0 |
| `svelte-check` | 0 errors, 0 warnings |
| `pnpm build` (productie) | exit 0, incl. companion bundle-check |
| `version-check` | exit 0 (alle manifests 2.14.3) |
| `route-integrity` | PASS |
| Browserharness (Playwright) | 19/19 checks passed (3e volledige run) |
| Endpoint-probes (zie 10.2) | geconfigureerd / ongeconfigureerd / Host-spoof allemaal als verwacht |

### 10.5 Managerchecklist — bewijsclassificatie (`docs/COMPANION-LIVE-TEST.md`)

| Checklistitem | Fixture/unit bewezen | Echte manager bewezen | Nog niet bewezen |
|---|---|---|---|
| Paneel mount, verstoort Torn-pagina niet | ✅ (S1/S8 Chromium-fixtures, closed shadow) | ❌ | Echte Torn-markup + echte manager |
| Itemdetectie + score-gate-presentatie | ✅ (S1 + parser-unit) | ❌ | Live imarket-markup |
| Watchlist-knop | API ✅ (DB-suite), knop-render ✅ (S1) | ❌ | Klik end-to-end in echte manager |
| Bazaar-hoeveelheden (incl. prijs-editor-val) | ✅ (S2 + parser-unit M1) | ❌ | Live bazaar-markup |
| Trade-zijden / unlabeled | ✅ (S3) | ❌ | Live trade-markup |
| Updatecheck per manager + versie in manager | ❌ | ❌ | **Volledig onbewezen** — handmatig uit te voeren |
| Collapse/positie persistent over reload | ✅ (S5 Chromium, GM-stub) | ❌ | Persistentie via echte manager-storage |
| Wrong-token afwijzing | ✅ unit + DB-suite (401/403) | ❌ | Paneelweergave in echte manager |
| http-weigering zonder opt-in | ✅ unit (normalize) | ❌ | ⚙-flow in echte manager |
| Console vrij van token/fouten | ✅ code-inspectie (geen `console.*` in src) | ❌ | Live consolesessie |

Geen enkel item wordt op basis van mocks als echte managervalidatie gepresenteerd; alle
manageritems blijven openstaand tot de handmatige checklist met een echte
Tampermonkey/Violentmonkey/Greasemonkey-installatie is uitgevoerd.

### 10.6 Resterende blokkades voor release

1. **Docker-buildbewijs** moet in CI geleverd worden (deze omgeving heeft geen runtime).
2. **Echte-managerchecklist** (install + updatecheck + live Torn-markup) is niet uitgevoerd.
3. **Remote `main` verifiëren** vanaf een geauthenticeerde omgeving (hier fetch onmogelijk);
   bij verschuiving eerst reconciliëren vóór merge.
4. **Versie-bump naar 2.15.0** (+ changelog/release notes) bewust nog niet gedaan.

---

## 11. Fase 1.6 — Remote Reconciliation & CI Readiness (13 december 2026)

Uitsluitend verificatie via de geauthenticeerde Unraid-omgeving (SSH-host `Homelab`); geen
push/PR/merge/rebase/bump. Productiecontainers op Unraid zijn niet aangeraakt (alleen lezende
`docker ps`-inspectie).

### 11.1 GitHub-authenticatie — afwijkende bevinding t.o.v. de opdrachtpremis

- **`gh` is op Unraid níét geïnstalleerd** (geen binary in PATH; zoekactie in `/usr`, `/opt`,
  `/home`, `/root`, `/mnt/user` tot diepte 6 leverde niets op). `gh auth status` was daardoor
  niet uitvoerbaar. De veronderstelling "gh beschikbaar" klopt dus niet voor de huidige staat.
- **SSH-authenticatie naar GitHub werkt wel:** vanaf Unraid (`homeserver`, root) authenticeert
  `/root/.ssh/config` Host `github.com` met key `gh_arr_health_dashboard` als account **Cyxno**
  ("Hi Cyxno! You've successfully authenticated"). Alle git-feiten hieronder komen uit
  `git ls-remote` over deze SSH-verbinding; PR-/CI-/releasefeiten uit de (publieke,
  unauthenticated) GitHub REST API — uitsluitend-lezen, geen secrets getoond of gebruikt.
- Eerdere faalpogingen vanaf de lokale container (permission denied) kwamen door het ontbreken
  van die key/config in díe omgeving, niet door een accountprobleem.

### 11.2 Remote Git-status (gemeten 2026-12-13)

| Ref | SHA |
|---|---|
| Remote `HEAD` / `refs/heads/main` | `06dd1ef6c3e18b05f4ee76502e79992abdf55b08` |
| Lokaal `main` / `origin/main` (remote-tracking) | `06dd1ef6c3e18b05f4ee76502e79992abdf55b08` |
| Feature-branch HEAD (lokaal, vóór deze rapportage-commit) | `e4c0bd50d095c17fcebfc9a584fb3dfc081fc8d5` |
| Merge-base feature ↔ remote `main` | `06dd1ef6c3e18b05f4ee76502e79992abdf55b08` |
| Tag `v2.14.3` (annotated, remote-only) | `ad2bbaf49b72f19f03613414a3b56950870ca20d` → commit `06dd1ef…` |

- **`main` is niet verschoven:** remote `main` is byte-identiek aan de basis `06dd1ef`.
  `06dd1ef` blijft dus de juiste basis; er zijn geen onbekende commits op `main`.
- **Feature-branch bestaat remote nog niet** (geen `feat/companion-2.15.0-foundation` in
  `ls-remote --heads`) — er is nooit gepusht, conform de grenzen.
- Remote branches (15): `main`, `develop` (`fd025c31…`, aantoonbaar ancestor van `main`,
  151 commits achter — stale, geen reconciliatie-impact), `docs/2.14.3-release-notes-final`
  en diverse reeds-gemergde feature-branches die nog remote staan.
- **Tags:** remote 50 tagnamen vs lokaal 49 — het enige verschil is **`v2.14.3`**, remote-only
  (wijst naar `06dd1ef`). Lokaal ophalen bij de eerstvolgende fetch/push; inhoudelijk geen verrassing.
- **Releases:** `v2.14.3` is gepubliceerd (2026-12-12, niet-draft); laatste 5 releases gecontroleerd.
- **PR's:** 8 in totaal (#1–#8), allen gesloten/gemerged; **geen open PR's** en geen PR voor
  deze feature (branch is nooit gepusht).

### 11.3 CI-readiness (read-only, remote `main` @ `06dd1ef`)

- **Workflow aanwezig:** `.github/workflows/ci.yml` op remote `main` bevat twee jobs:
  `verify` (Postgres 16- + Redis 7-services, migraties, demo-seed, lint, typecheck,
  svelte-check, route-integrity, `pnpm test` mét expliciete "DB-suites actually ran"-assert,
  productiebuild, compose-config-validatie) en `docker` (compose-build van alle images +
  smoke-test met productie-non-interferentiebewijs).
- **DB-gated tests worden daadwerkelijk uitgevoerd** in CI (services + guard-stap); de laatste
  CI-run op `main@06dd1ef` (2026-12-12T21:25Z) is `completed / success` — dus mét groene
  verify- én docker-job. Lokale disposable pariteit uit Fase 1.5 (2687/2687) sluit hierop aan.
- **Companion-specifieke stappen** (bundle-check, Playwright-browserharness, docker-smoke-probe
  op het userscript-endpoint) bestaan alleen in de `ci.yml` van déze feature-branch. Hun eerste
  echte CI-uitvoering kan pas na push van de branch plaatsvinden; er wordt hier **geen**
  CI-resultaat voor de feature-branch geclaimd.
- **Recente mislukte runs:** "Publish GitHub Release" faalde twee keer op eerdere SHA's en één
  keer op `06dd1ef` (21:25Z), daarna succesvol op dezelfde SHA (23:40Z) — release-flow-retries,
  geen CI-failures. Alle geobserveerde CI-runs zijn `success`.
- **Secrets/permissions:** de workflows refereren uitsluitend aan de ingebouwde
  `secrets.GITHUB_TOKEN` (3× in publish-workflows; geen custom secrets in beeld). Een inventaris
  van repo-secret-namen vereist admin-authenticatie (`gh` ontbreekt) en is hier niet
  geverifieerd; de geslaagde publish-runs bewijzen dat de tokenrechten in de praktijk werken.

### 11.4 Handmatige managercheck — voorbereiding

`docs/COMPANION-LIVE-TEST.md` heeft een compacte Fase-1.6-procedure gekregen (13 stappen,
menselijke browseracties gemarkeerd 👤): installatie via de instance-URL, versiecontrole in de
manager, pairing, live market/bazaar/trade, watchlist-klik, persistentie na reload, token-/
http-foutpaden, consolecontrole en een gecontroleerde update-test met een wegwerp-versiebump
op een dev-instance (nooit productie). Klasse-indeling blijft zoals in §10.5: fixture-bewijs ≠
managerbewijs; de updatecheck is volledig onbewezen tot een mens dit uitvoert.

### 11.5 Oordeel

## **SAFE**

De feature-branch is gebaseerd op de actuele remote `main` (`06dd1ef` = remote HEAD, merge-base
identiek). Er is geen reconciliatie nodig; er kan geen conflict uit `main`-beweging ontstaan
omdat `main` niet is bewogen. Kanttekeningen (geen blokkades voor de git-basis): (1) `gh`
ontbreekt op Unraid — verificatie liep via SSH-git + publieke API; (2) de remote-only tag
`v2.14.3` ontbreekt lokaal; (3) CI-bewijs voor díéze branch bestaat pas na push.

**Aanbevolen volgende stap:** na expliciete toestemming de branch pushen (of PR openen), waarmee
CI (incl. browserharness + docker-smoke-probe) alsnog het ontbrekende bewijs levert; parallel de
handmatige managerchecklist uitvoeren. Rebase/cherry-pick is niet nodig.

---

## 12. Fase 1.7 — GitHub Push & CI Validation (13 december 2026)

Eerste expliciet toegestane publicatiestap. Pre-pushcontrole (Fase A) volledig groen:
branch `feat/companion-2.15.0-foundation`, schone werkboom, 11 commits boven `06dd1ef`,
remote `main` ongewijzigd (`06dd1ef…`, via Unraid-SSH opnieuw bevestigd), feature-branch
bestond remote nog niet, geen secrets/`env`-bestanden/artefacten in de diff (generates zijn
gitignored; scan op sleutelmateriaal-patronen leeg).

### Pushresultaat

- **Gepushte branch:** `feat/companion-2.15.0-foundation`
- **Remote HEAD na push:** `23eac7128dc44376960d358ac7bec2a73717d2e0` — byte-identiek aan de
  lokale HEAD vóór push (geverifieerd via `git ls-remote`).
- **Remote `main`:** ongewijzigd `06dd1ef6c3e18b05f4ee76502e79992abdf55b08`.
- **Methode:** uitsluitend deze branch, geen force-push, geen tags. De push liep via
  SSH-authenticatie vanaf Unraid (deze omgeving heeft geen GitHub-key; `gh` is op Unraid
  afwezig, zie §11.1): een `git bundle` (122.623 bytes, SHA-256 lokaal/remotelijk identiek
  gecontroleerd) is overgebracht, in een blobless clone op Unraid gefetcht en als
  `feat/companion-2.15.0-foundation` gepusht. Tijdelijke clone/bundle op Unraid en de lokale
  HTTP-bron zijn daarna verwijderd. Productiecontainers zijn niet aangeraakt.

### PR- en CI-status

- **PR:** geen (bewust niet aangemaakt — vereist afzonderlijke toestemming).
  Compare-URL: `https://github.com/Cyxno/tornscope/compare/main...feat/companion-2.15.0-foundation`
  Voorgestelde PR-titel: `feat(companion): Companion Foundation 2.15.0 — modular Core, GM adapter, instance update endpoint, Settings tab`
- **CI-triggers (geverifieerd in beide workflowversies):** `push: branches: [main, develop]`
  plus een ongefilterde `pull_request`-trigger. Een push op deze feature-branch triggert dus
  **geen** CI — bevestigd via de API: `total_count: 0` runs voor deze branch na de push.

| CI-onderdeel | GitHub-status voor deze branch |
|---|---|
| verify-job (lint/typecheck/svelte-check/tests/build) | **NOT RUN** |
| PostgreSQL/Redis-gated tests | **NOT RUN** (lokaal disposable bewezen, §10.3) |
| Companion bundle-check | **NOT RUN** (lokaal groen, §10.4) |
| Playwright browserharness | **NOT RUN** (lokaal 19/19, §10.4) |
| Docker web-image build | **NOT RUN** |
| Docker smoke-test (incl. endpoint-probe) | **NOT RUN** |
| Route-integrity / version-check | **NOT RUN** (lokaal PASS) |

Niets hiervan wordt als PASS geclaimd: er is voor deze branch nog geen GitHub Actions-run
uitgevoerd. De eerstvolgende bewijsbron is een PR-run (zelfde workflow, `pull_request`-trigger).

### Fixes tijdens Fase 1.7

Geen. Er waren geen CI-failures om te analyseren (er is geen run gestart) en er zijn geen
codewijzigingen gemaakt. Deze §12-rapportagecommit is bewust **alleen lokaal** vastgelegd;
pushen ervan is pas nodig zodra de PR geopend wordt, zodat de PR de definitieve branch bevat.

### Resterende blokkades & oordeel

- **CI-readiness: NOT YET PROVEN op GitHub.** Push is gelukt en de branch staat correct remote;
  alle resterende bewijslast (verify + docker + browserharness in CI) hangt aan het openen van
  de PR — daarvoor is afzonderlijke toestemming nodig.
- Daarna: eventuele CI-failures lokaal reproduceren en gericht fixen (Fase D-procedure), de
  handmatige managerchecklist uitvoeren, versie-bump 2.15.0 vóór release, en remote-only tag
  `v2.14.3` lokaal ophalen bij de eerstvolgende fetch.
- **Oordeel:** push ✓ (exacte SHA), CI = **NOT RUN** (trigger vereist PR). STOP in afwachting
  van PR-toestemming.

---

*Addendum Fase 1.7 (eerste publicatie): branch gepusht als `23eac712…`; CI bewust niet gestart
(push-trigger dekt deze branch niet) — PR openen vereist afzonderlijke toestemming. STOP.*

## 13. Fase 1.7B — Pull Request & CI Validation (13 december 2026)

### PR

- **PR:** [#9](https://github.com/Cyxno/tornscope/pull/9) —
  `feat(companion): Companion Foundation 2.15.0 — modular Core, GM adapter, instance update endpoint, Settings tab`
- **Base/head:** `main` @ `06dd1ef6c3e18b05f4ee76502e79992abdf55b08` ←
  `feat/companion-2.15.0-foundation` @ `87d92b9361562ce7104b3cdc162348a2bbea062b`
  (13 commits, mergeable: clean). Aangemaakt via geauthenticeerde `gh` op GamePC
  (Unraid heeft geen `gh`, zie §11.1); de ontbrekende rapportagecommit `a541af4` is vooraf
  gepusht. **Niet gemerged.**

### CI-resultaten (GitHub Actions, workflow `CI`)

| Run | SHA | verify | docker | Opmerking |
|---|---|---|---|---|
| `49124025580` attempt 1 | `a541af4` | ✅ PASS | ❌ FAIL | Smoke-probe: eigen grep-bug (zie fixes) |
| `49125055139` attempt 1 | `87d92b9` | ❌ FAIL | ⏭️ SKIPPED | 1 flake in `walk-resume.test.ts` (49≠50) |
| `49125055139` attempt 2 (`rerun --failed`) | `87d92b9` | ✅ PASS | ✅ PASS | Definitief groen |

Verify-job (groen in run 1 én rerun): lint, typecheck, svelte-check, route-integrity,
volledige testsuite mét PostgreSQL/Redis-services (incl. "DB-backed suites actually ran"-assert),
productiebuild, Companion bundle-check, **Playwright browserharness**, compose-config.
Docker-job (groen in rerun): productie-images gebouwd (api/worker/web) en smoke-test volledig
groen — inclusief de nieuwe endpoint-probe op `/companion/tornscope-companion.user.js`
(status 200, JavaScript-content-type, update-channelheader, `@version` == manifest) en de
bestaan-de productie-non-interferentiechecks.

### Fixes

1. **`87d92b9` — smoke-probe grep (codeprobleem in eigen CI-script, 1 regel):** het
   `@version`-patroon `[[:space:]]` matchte exact één spatie terwijl de userscript-banner
   meerdere spaties gebruikt; daardoor faalde alleen de nieuwe Companion-probe in de
   docker-job. Gefixt naar `-E` met `[[:space:]]+…[[:space:]]*`, lokaal end-to-end
   gereproduceerd en geverifieerd (compose-default `ORIGIN`-condities) vóór push.
2. **Geen codefix voor de walk-resume-flake:** `apps/worker/tests/walk-resume.test.ts` en de
   worker-synccode worden door deze branch niet aangeraakt (`git diff` leeg); dezelfde suite
   was groen in run `49124025580` (verify) en in de lokale disposable volledige run
   (§10.3, 2687/2687). Classificatie: timing-gevoelige bestaande test onder CI-load
   (overblijvende telling 49/50 in een walk met een 119 s durende C2-voorloper). Geadresseerd
   via `gh run rerun --failed` → attempt 2 volledig groen. Als de flake terugkeert hoort hij
   in een aparte hardening-issue thuis, niet in deze PR.

### Resterende blokkades & readiness-oordeel

- **CI: groen voor de definitieve code-SHA `87d92b9`** (verify + docker, na één rerun).
  Deze §13-commit is docs-only en triggert een laatste rerun op de PR; codepaden zijn ongewijzigd.
- **Nog open vóór release:** handmatige managerchecklist met echte Tampermonkey/Violentmonkey/
  Greasemonkey (install + updatecheck + live Torn-markup, §10.5/§11.4), versie-bump naar 2.15.0
  met changelog/release-notes, en de merge-beslissing zelf (expliciete toestemming vereist).
- **Oordeel:** PR #9 is CI-green en mergeable; release-readiness vereist nog de managercheck +
  versie-bump. **Niet gemerged.**

---

## 15. Fase 1.8A — Live Browser Findings & Fixes (13 december 2026)

Aanleiding: eerste echte-browserinstallatie (Firefox 157, Tampermonkey 5.5.1, GamePC) op de
geïsoleerde testinstance `http://192.168.1.2:15173` (project
`tornscope-companion-test` op Unraid; productie onaangeroerd). Twee afwijkingen; geen
v2.14.4-updatebundel gedeployed vóór deze fixes.

### 15.1 Naamverschil manager ↔ paneel — oorzaak vastgesteld

- Bron (`apps/companion/scripts/build.mjs`), gebouwde bundle én live endpoint zijn consistent:
  `@name TornScope Trading Companion` overal. Geen metadata-cache- of buildprobleem; Tampermonkey
  toont simpelweg de `@name` die het script altijd had (sinds 2.14.3).
- Het paneel zelf heet sinds 2.14.3 verkort “TornScope Companion” (shelltitel) en alle 2.15.0-
  dragers (Settings-tab, docs) gebruiken “TornScope Companion”. De waargenomen mismatch is dus
  een naamalign­ment-inconsistentie, geen verouderde installatie.
- **Fix (`0729055`):** `@name` → `TornScope Companion` (identiek aan paneel/productnaam vóór
  release, dus geen update-identiteitskosten voor nieuwe installaties). Bestaande 2.14.3-
  installaties heten nog "TornScope Trading Companion" en hebben geen update-URL (handmatig
  herinstalleren; oude entry verwijderen — gedocumenteerd in `COMPANION-INSTALL.md`).

### 15.2 Settingsmenu sluit automatisch (~2 s) — oorzaak en fix

**Reproductie (fixture, vóór fix):** nieuwe harness-scenario S9 faalde op beide paden —
formulier verdween **~440 ms** na een DOM-mutatie (400 ms lifecycle-debounce + fetch/render;
live Torn.com met echte latentie ≈ de gerapporteerde ~2 s).

**Oorzaak:** settingsformulier en modulecontent deelden één container (`.ts-body`).
Elke module-render (`clearBody()` + inhoud) vernietigde het open formulier:
1. signature-wijziging → market-fetch → render (elke Torn-mutatie die de pagina-handtekening
   wijzigt, bv. hoeveelheden/nieuwe items), en
2. niet-marketpagina's → hint-dispatch in `main` overschreef het formulier bij elke mutatie.
Typen in het formulier veranderde daar niets aan: Torn's eigen SPA-mutaties op de achtergrond
volstonden.

**Fix (`0729055`, `ui/shell.ts` + `main.ts`):** gesplitste containers — modules renderen in
`moduleBody`, het formulier leeft in `settingsBody`; module-renders kunnen het formulier nooit
meer wissen. Gear togglet nu open/dicht, er is een expliciete Close-knop, en save/test/unpair
sluiten het formulier eerst terug naar de module-area vóór de resultaatmelding (behoudt de
Fase-1-reviewfix tegen het gestrande "Saved…"-paneel).

**Acceptatie, geverifieerd in de harness (S9 groen ná fix):** formulier blijft open over
signature-refreshes én hint-dispatches, getypte invoer blijft behouden, market-render vindt
parallel plaats in de module-area; geen regressie in S1–S8 (market/bazaar/trade/CSP/
persistentie/recovery/SPA/managerless — 23/23).

**Harness-integriteit mee gecorrigeerd:** CDP-tekstzoeken matchte óók de bundle-broncode zelf,
waardoor S1–S3/S6-probes deels vacuüm groen waren. Probes zijn aangescherpt naar DOM-node-
bestaan + gerenderde `textContent`; dat legde twee fixturefouten bloot (onlabelled-trade-fixturepad
matchte `detectPageKind` niet; S6 verwachtte nog de oude 401-tekst i.p.v. de 403-scopefout) —
beide in de harness hersteld, geen productcodewijziging.

### 15.3 Validatie

- Lokaal: companion+web unit suites 62/62; typecheck/lint schoon; productiebuild + bundle-check
  groen; browserharness **23/23** (was 19).
- CI: run `49133194667` op `0729055` — **verify ✅ + docker ✅** (incl. endpoint-probe).
- De gefixte bundle is in de testinstance gedeployed (container `companion-dist` bijgewerkt;
  endpoint serveert nu `@name TornScope Companion`). Hertest door gebruiker: oude TM-entry
  verwijderen en opnieuw installeren vanaf het endpoint, daarna settings-open-proef herhalen.
- **Nog open:** volledige live her-validatie (Fase 1.8B) incl. updategang met de gestagede
  v2.14.4-testbundel; pas daarna oordeel over installatie/updates/kernfunctionaliteit.

---

## 16. Fase 1.8B — Pairing Scope Failure Investigation (13 december 2026)

Melding uit de live test: paneel toont
`TornScope refused this request — this pairing token may lack the scope it needs…`.
Diagnose eerst, codewijziging pas na bewijs.

### Bewijs (testinstance, alleen-lezen)

- **Endpoint:** alle 7 paneelcalls zijn `POST /api/companion/context/items` → **403**
  (API-logs testinstance, req-correlatie; geen andere companion-403 in het venster).
- **Vereiste scope:** `context:read` (`routes.ts` context/items → `assertCompanionScope`).
- **Tokentabel (test-DB):** er bestaan drie tokens. De actuele `live-test-18`
  (`cmxm3ys6s001fp401xxe82ov0`, aangemaakt 17:19:04) heeft exact
  `["context:read","watchlist:write"]`, geen expiry, niet ingetrokken — correct.
  Een eerdere `live-test-18` is om **17:19:01 ingetrokken** (revoke in dezelfde sessie),
  daarna pas hergenereerd. **Geen** van de tokens heeft een `lastUsedAt`: de actuele token is
  nooit succesvol geresolveerd.
- **Conclusie oorzaak (primair):** het paneel presenteert níét de actuele token — vrijwel
  zeker nog de ingetrokken eerste token (of een onvolledig gekopieerde waarde). De server
  resolve't die hash niet (ingetrokken) en antwoordt generiek 403
  “A valid Trading Companion token is required.”. Server-scope-enforcement en tokenconfiguratie
  zijn aantoonbaar correct; testinstance draait de verwachte branchcode.
- **Contribuerende clientfout:** de client gooide de servermelding weg en plakte bij élke 403
  de scope-template — de gebruiker werd naar een scopeprobleem gestuurd dat niet bestond.

### Directe remedie voor de gebruiker (geen code nodig)

Maak in **Settings → TornScope Companion op de testinstance** (`http://192.168.1.2:15173`) een
verse token aan (label `live-test-18b`, Current Companion), kopieer de plaintext exact één keer,
plak die in het paneel (⚙) samen met de URL `http://192.168.1.2:15173` (+ HTTP-opt-in), Save →
Test connection. Oude tokens kunnen daarna ingetrokken worden.

### Gerichte fix (`d958d5b`)

Alleen client (`core/api-client.ts`): de `{error:{code,message}}`-envelop wordt nu gelezen —
scope-403 (`…does not grant…`) blijft `forbidden` mét serverspecifieke tekst; ongeldige-token-403
wordt `unauthorized` mét de werkelijke serverreden (“A valid Trading Companion token is
required.”) i.p.v. een gegokte scope-melding. Geen servercontractwijziging.
Regressietests: beide envelopvormen in `api.test.ts`; harness-S6-fixture naar de echte envelop
bijgewerkt. Browserharness 23/23, unit 63/63 (companion+web), bundle-check groen.
Gefixte bundle is in de testinstance gedeployed (endpoint serveert hem al).

### CI

Run `49140032676` op `d958d5b`: attempt 1 verify ❌ op één bestaande flake
(`economy-analytics` compare=prev deep-equal; bestand/code onaangeraakt door deze branch,
groen in alle eerdere runs) → `gh run rerun --failed` attempt 2: **verify ✅ + docker ✅**.
Dezelfde IPC-grap als §13: bestaande, tijd-/load-gevoelige suites af en toe; geen branchcode.

### Status

Diagnose rond: tokenconfiguratie en server-enforcement correct; paneel hield een ingetrokken
token vast en de client meldde dat verkeerd. Met frisse token (instructies hierboven) moet de
live test hervat kunnen worden. **STOP** — hervatting live check + updategang (v2.14.4 gestaged)
in Fase 1.8C op uw sein.

---

## 17. Fase 1.8C — Nieuwe token-authenticatie onderzocht (13 december 2026)

Melding na verse pairing (`live-test-18b`, testinstance Settings, HTTP-opt-in aan):
nog steeds de rode scope-melding. Volledige keten onderzocht met bewijs per schakel:

| Schakel | Bevinding |
|---|---|
| Tokencreatie | `live-test-18b` bestaat in test-DB: scopes `["context:read","watchlist:write"]`, geen expiry, niet ingetrokken. Vorige `live-test-18` is 17:57:37 ingetrokken door de gebruiker zelf. |
| Resolutie | `lastUsedAt` van **alle** tokens leeg; context-items-calls ná 17:57:46 (18b-creatie) alsnog 7× 403. De API resolve't de aangeboden token nooit. |
| Endpoint/status | Uitsluitend `POST /api/companion/context/items` → 403 "A valid Trading Companion token is required." (ongeldige-tokenpad in preHandler, géén scopeweigering). |
| Proxy | **Oorzaak gevonden:** de SvelteKit `/api`-proxy bouwde een verse headerset en forwardde `Authorization` **niet**. Lokale echo-repro: via proxy `authorization: null`, direct aan de API wel aanwezig. De Companion (Bearer-only, geen cookie) arriveerde dus altijd unauthenticated bij de API — elke token, hoe vers ook, moest falen. API-directe tests konden dit nooit zien. |
| Browserbundle | Geserveerde bundle bevat de `d958d5b`-fix (geverifieerd), maar de browser draait nog de eerder geïnstalleerde versie (zelfde `@version` 2.14.3 → Tampermonkey update niet automatisch). Vandaar dat de getoonde melding nog de oude scope-template was. |
| Instances | Testinstance draaide de verwachte branchbuild (endpoint + API bereiken elkaar via proxy; host-header in logs = `192.168.1.2:15173`). API/-web-configuratie verder correct. |

**Classificatie:** geen token-/scopeconfiguratiefout en geen instance-mismatch — een
**proxy-headerdrop in de webserver** (echte codefout, alleen in de volledige browserketen
zichtbaar), gemaskeerd door de misleidende clientmelding uit §16.

### Fix (`f3cf452`)

`apps/web/src/routes/api/[...path]/+server.ts` forwardt nu `Authorization` als aanwezig
(vertrouwde single hop, zelfde patroon als cookie-forwarding). Regressietests
`api-proxy-auth.test.ts` (forwarded + absent). Post-fix echo-repro: header arriveert intact.
Nieuwe web-image op de testinstance gedeployed en geverifieerd (ready 200, endpoint intact);
met de bestaande `live-test-18b`-pairing in Tampermonkey moet het paneel nu direct werken
zonder her-pairen — de uiteindelijke end-to-end bevestiging is de hertest door de gebruiker.
Aanbevolen daarbij: oude TM-entry verwijderen en vers installeren vanaf het endpoint, zodat
ook de `d958d5b`-meldingstekst actief is.

### CI

Run `49144217263` op `f3cf452`: attempt 1 verify ❌ op de bekende pre-existente
`walk-resume`-flake (49≠50; bestand onaangeraakt door deze branch, groen in vier eerdere runs)
→ `rerun --failed` attempt 2: **verify ✅ + docker ✅**. De flake is nu tweemaal gezien in
ongewerkerd-gewijzigde code en hoort thuis in een aparte hardening-issue, niet in deze PR.

### Status

Authenticatieketen hersteld en bewezen. **STOP** — hertest in de browser (bestaande pairing
of herinstallatie) in Fase 1.8D; daarna updategang (v2.14.4 gestaged) en volledige live check.

---

## 18. Fase 1.8D — Final Live Validation (13 december 2026)

PR #9 open (`head c5bcc1e…`, mergeable, CI groen op die SHA), testinstance
`tornscope-companion-test` (Unraid, poort 15173) live en bereikbaar. Server-side bewijs
verzameld t/m 18:40 UTC; menselijke GUI-stappen zijn expliciet als zodanig gemarkeerd —
er is niets als PASS gemarkeerd dat alleen de gebruiker kan waarnemen.

| # | Test | Status | Bewijs / notitie |
|---|---|---|---|
| A1 | Token resolveert via proxy (`lastUsedAt`) | ✅ PASS | `live-test-18b` lastUsedAt 18:36:18 UTC (vóór 1.8C altijd leeg) |
| A2 | Succesvolle context-requests | ✅ PASS | 2× `POST /api/companion/context/items` → 200 (alle 403's van vóór de proxyfix) |
| A3 | Proxy forwardt Authorization | ✅ PASS | Echo-repro pre/post fix (§17) + live 200's door de proxy |
| A4 | Geen plaintext tokens in logs | ✅ PASS | API-logs bevatten alleen paden/statusen; header-redactie actief |
| B1 | Item Market live | ✅ PASS (server-side) | items-200's vanuit echte browser; catalogusdata aanwezig (1514 items/947 snapshots) |
| B2 | Bazaar live | NOT TESTED | Nog geen bazaar-calls in logs — pagina nog niet bezocht in testsessie |
| B3 | Trade live | NOT TESTED | Idem |
| B4 | Unlabeled trade | NOT TESTED | Idem (fixture-dekking S3 staat) |
| B5 | Navigatie/duplicaten | NOT TESTED | Visueel; geen calls die het tegenspreken |
| C1 | Settings blijft open | NOT TESTED (live) | Fixture S9 groen; live hertest vereist (oude installatie in TM) |
| C2 | Collapse/positie persistentie | NOT TESTED (live) | Fixture S5 groen; visueel te bevestigen |
| C3 | Pairing blijft behouden | NOT TESTED | Hgbruik van herinstallatie/update af |
| C4 | Ongeldig-tokenmelding | NOT TESTED (live) | Server/envelope + unit-tests bewezen (`d958d5b`) |
| C5 | Scopeweigering-melding | NOT TESTED (live) | Idem; read-only token nog aan te maken door gebruiker |
| C6 | HTTP-opt-in | ✅ PASS (impliciet) | Pairing op de HTTP-testinstance werkt alleen mét de opt-in (vóór fix onmogelijk, nu 200's) |
| D1 | Updatecheck in Tampermonkey | NOT TESTED | v2.14.4-testbundel is gedeployed en wordt door het endpoint geserveerd; TM-klik + dialoogresultaat vereist |
| D2 | Instellingen/pairing na update | NOT TESTED | Volgt uit D1 (observatie gebruiker + `lastUsedAt`-controle daarna) |

### Oordeel: GO-WITH-FIXES (validatie-resterend)

Code, CI en authenticatieketen zijn bewezen; er zijn geen openstaande code-defecten uit
deze validatie. Wat resteert is de menselijke live-check (D1-updategang, B2–B5, C1–C5-visueel)
— geen merge-/release-kwalificatie tot die zijn uitgevoerd. De testinstance blijft bewust
staan tot dat bewijs compleet is; productie is in alle fasen onaangeroerd gebleven
(alleen de productie-images op Unraid kregen een bijkomende `:latest`-tag door de
testbuild — productie draait gepind op `2.14.3`).

**Volgende stap:** gebruiker voert de resterende GUI-checks uit (instructies in de
1.8D-samenvatting), daarna §18-finalisatie + teardown van de testinstance.

---

## 19. Fase 1.9 — Statusaddendum & 2.15.1-voorbereiding (13 december 2026)

- **Actuele stand:** branch `feat/companion-2.15.0-foundation` @ `b5650da` = remote HEAD;
  PR #9 OPEN/MERGEABLE; CI op die SHA groen (verify + docker). Alle 1.8A/1.8B/1.8C-fixes in code aanwezig.
- **Live bevestigd:** installatie, authenticatie, Item Market, Settings-stabiliteit,
  update-infrastructuur (gebruikerssessies Fase 1.8/1.8D).
- **Bazaar-classificatie (correctie op eerdere losse melding):** "No bazaar stock recognised"
  is bij een lege eigen bazaar de correcte leeg-staat. De testinstance toont voor dit account
  0 posities/transacties en 0 bazaar-calls — er is simpelweg geen voorraad om te herkennen.
  Herkenning van een **gevulde** bazaar blijft fixture-bewezen en live **niet volledig
  gevalideerd** (zie checklist-onderscheid in `COMPANION-LIVE-TEST.md`). Geen defect vastgesteld.
- **2.15.1 Player HUD:** onderzoek en ontwerp vastgelegd in
  `docs/COMPANION-2.15.1-PLAYER-HUD-PLAN.md` (data-audit, endpoint/scope-voorstel,
  shell-strip, cadans 45 s + lokale tick, roadmap t/m 2.16.0).
  **Advies: GO-WITH-FIXES** met vier ontwerpvoorwaarden (§10 van het plan).

---

*Einde Fase 1.9-addendum. STOP — geen implementatie, merge of release zonder afzonderlijke toestemming.*
