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

*Einde Fase 1. STOP — geen push, PR, merge, tag, release, GHCR of deployment zonder afzonderlijke expliciete toestemming.*
