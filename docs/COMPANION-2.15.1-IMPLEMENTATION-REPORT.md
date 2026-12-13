# TornScope Companion 2.15.1 — Player HUD Implementation Report

| | |
|---|---|
| **Branch / PR** | `feat/companion-2.15.0-foundation` / PR #9 (open, niet gemerged) |
| **Basis** | `2ba46d8` (Fase 1.9 plan, lokaal) op remote `b5650da` |
| **Plannen** | `docs/COMPANION-2.15.1-PLAYER-HUD-PLAN.md`, `docs/COMPANION-2.15.1-IMPLEMENTATION-PLAN.md` |
| **Push** | Geen push in deze fase (alleen lokale commits; CI volgt later met toestemming) |

## 0. Preflight (Fase 2.1)

Geverifieerd tegen actuele code vóór wijzigingen:

- Branch/boom: schoon op `2ba46d8`; beide plandocumenten volledig gelezen.
- Shell: `panel.append(head, nav, body)`; body splitst in `moduleBody`/`settingsBody`
  (1.8A-fix); collapse togglet nav+body; registry-disptach naar alle enabled modules.
- Market-module: refresh-flow + signature/backoff-patroon als referentie voor HUD-polling.
- Today: `fetchToday` faalt globaal bij geen key/profielfout; secties via
  `Promise.all` + `sectionFailure` per sectie; assemblers `assembleBars` (:510),
  `assembleCooldowns` (:520), `assembleTravel` (:596), `collectUpcoming` (:786) zijn pure herbruikbare functies.
- Tokenpad-predicaat `isCompanionTokenPath` dekt alleen context/watchlist — uitbreiding vereist.
- `COMPANION_DEFAULT_SCOPES` is een spread over `COMPANION_SCOPES` — moet expliciet worden vóór `player:read` bestaat.
- Harness: S1–S9 (23 checks) als regressievangnet.

**Bestandenplan:** nieuw `modules/player-hud.ts`; wijzigingen in `ui/shell.ts` (strip),
`core/settings.ts` (hud-velden), `core/api-client.ts` (fetchPlayerState), `main.ts` (registratie+notify-gate);
`packages/shared/src/companion.ts` (scope+DTO); `apps/api/src/services/companion.ts` (player-state),
`apps/api/src/routes.ts` (predicaat+route), `apps/web` (scope-preset); tests in api/companion/harness.

**Bewuste afwijking van het plan §3.1:** `fetchToday` wordt **niet** gerefactord; de player-service
roept eerst `getToday()` aan (cache/single-flight intact) en valt bij globale fouten terug op
per-sectie directe calls met dezelfde assemblers. Motief: nul regressierisico op Today; de
gedragsduplicatie is ~20 regels gating-logica. Acceptatiecriteria ongewijzigd.

## Fase 2.2 — Shell-strip

- Nieuw `#ts-hud-strip` tussen nav en body (`shell.ts`): zusterelement van body, nooit kind van
  moduleBody/settingsBody; `hudStripEl()`/`setHudStripVisible()`; CSS strip/chips.
- Collapse verbergt nav+body maar niet de strip (compacte samenvatting blijft).
- Tests: bestaande harness 23/23 groen na wijziging (strip default verborgen, geen visuele verandering).


## Fase 2.3/2.4 — Backend player/state + scope (stand)

- `POST /api/companion/player/state` (Bearer, `player:read`) in `routes.ts` + padpredicaat uitgebreid;
  service `getCompanionPlayerState`: primair `getToday()`-mapping (cache intact), `no_api_key` →
  alle secties unavailable (HTTP 200), profielfout → directe per-sectie fallback (bars/cooldowns onafhankelijk).
- Shared: `player:read` toegevoegd aan `COMPANION_SCOPES`; `COMPANION_DEFAULT_SCOPES` expliciet
  `["context:read","watchlist:write"]` (geen impliciete grants). DTO's in `shared/companion.ts` hergebruiken Today-schema's.
- Tests: scope-gating + degradatie in `companion.test.ts` (DB-gated; lokaal typecheck/unit groen, volledige run in Fase 2.8/CI).
- Commit: `feat(api): add companion player state endpoint` (incl. scope-enforcement per plan-atomiciteit; web-preset volgt in Fase 2.7-slice).

## Fase 2.5 — Player HUD-module (stand)

- `modules/player-hud.ts`: globale module (`pageKinds: []`), strip-render in shell-slot,
  Player-tab (bars/cooldowns/travel/status/upcoming, per-sectie unavailable-teksten),
  skew-gecorrigeerde countdowns uit absolute timestamps, scope-denied stopgedrag.
- `api-client.fetchPlayerState` toegevoegd; module in `main.ts` geregistreerd.
- Pure helpers getest (`player-hud.test.ts`); renderpad volgt in Fase 2.6/2.8-harness (S10/S11).

## Fase 2.6 — Polling & timer lifecycle (stand)

- HUD-module: 45 s poll-timer + 1 s lokale tick (zichtbaar gated, skew-gecorrigeerd),
  backoff-ladder, in-flight/dedupe, volledige cleanup in `destroy()`; nav-dispatch
  forceert alleen bij >20 s oude data.
- Harness: player/state-fixture + S10 (strip/market-coexistence, lokale tick zonder
  extra polls, Player-tab, settings-open) en S11 (unavailable + scope-stop) — groen.

## Fase 2.7 — HUD-settings (stand)

- Schema v2 additief: `hudStrip` (default aan), `hudAlerts` (default uit) met sanitize/defaults;
  bestaande documents migreren impliciet via defaults (geen versie-effect).
- ⚙-formulier: twee checkboxes; module-toggle voor Player HUD bestond al generiek via registry-lijst.
- BrowserNotifier-gate leest nu `hudAlerts` (was hard `false`); meldingen blijven opt-in + permissie-gated.
- Web: derde scope-preset „Current + Player HUD" (`player:read`); module-overzicht bijgewerkt.
  Bestaande tokens/presets ongewijzigd.

## Fase 2.8 — Regressie- en kwaliteitsmatrix (stand)

Volledig gedraaid met disposable PostgreSQL 15 + Redis 7 (lokale extractie, TZ=UTC):

- `pnpm test`: **2694 passed / 0 failed / 0 skipped** (216 bestanden; DB-suites incl. nieuwe
  player/state-scope- en degradatietests daadwerkelijk uitgevoerd) — exit 0.
- `pnpm lint`: exit 0 (0 errors; 49 pre-existente warnings).
- `pnpm typecheck` + svelte-check: 0 errors.
- `pnpm build` (productie, incl. companion bundle-check): exit 0. Eerste poging via
  `corepack pnpm` faalde op `ERR_PNPM_BAD_PM_VERSION` (omgevingsartefact, geen codefout);
  herhaald met repo-gepinnee pnpm groen.
- Browserharness: **33/33** (S10 strip/tick/tab/settings-coexistence, S11 degradatie/scope-stop).
- Version-check: coherent (alle manifests 2.14.3 — geen bump in deze fase).

## Fase 2.9 — Testinstance-validatievoorbereiding (stand)

- HUD-bundle (huidige code) gedeployed op de geïsoleerde testinstance
  (`tornscope-companion-test`, poort 15173): endpoint serveert `@name TornScope Companion`
  incl. strip-code; productie onaangeroerd. Instance blijft bewust draaien voor de
  menselijke validatie.
- `COMPANION-LIVE-TEST.md` uitgebreid met HUD-checksectie (strip, tick-zonder-netwerk,
  tab, toggles, scopefouten, console).
- Status per laag: geautomatiseerd bewezen (unit/API/harness zoals hierboven);
  browser-geautomatiseerd bewezen (S10/S11 Chromium-fixtures); handmatig te testen door
  gebruiker (echte TM-installatie van HUD-build, updategang, visuele states op live Torn);
  nog niet bewezen (gevulde bazaar live, trade live, Violentmonkey/Greasemonkey live).

## Eindrapport — Fase 2.10 (13 december 2026)

### 1. Samenvatting

Player HUD (2.15.1) geïmplementeerd als globale module naast Market: live bars,
cooldowns, travel, status en upcoming via één nieuw companion-endpoint
(`player:read`-scope), met per-sectie degradatie, 45 s zichtbaarheids-poll en
lokale 1 s-countdowns uit absolute timestamps. Geen migratie, geen extra Torn-calls,
geen DOM-scraping, Market/Settings/tokenmodel ongewijzigd.

### 2. Geïmplementeerde onderdelen

- Shell-strip-slot (`#ts-hud-strip`) buiten moduleBody/settingsBody.
- `POST /api/companion/player/state` met degradatiecontract (§2.2 plan), hergebruik van
  Today-cache/assemblers; directe per-sectie fallback bij globale Today-fouten.
- Scope `player:read` (enum + enforcement + expliciete defaults; web-preset toegevoegd).
- Player HUD-module: strip + Player-tab, polling/tick/backoff/visibility-lifecycle,
  scope-stopgedrag, opt-in browsermeldingen via bestaande notifier.
- HUD-settings in schema v2 (`hudStrip`, `hudAlerts`) + ⚙-checkboxes.

### 3. Architectuurwijzigingen t.o.v. plan

- Backend hergebruikt `getToday()` als primaire pad i.p.v. `fetchToday` te refactoren
  (preflight-beslissing, §0): nul Today-regressierisico, cache/single-flight intact;
  directe fallback dekt profielfouten per sectie.
- Commit-volgorde 2.5/2.6 samengevoegd qua timers (module + lifecycle in twee commits,
  harness S10/S11 bij de lifecyclecommit) — gedrag/acceptatie ongewijzigd.

### 4–5. Backend/frontend

Zie Fase 2.2/2.3/2.5/2.6/2.7-secties hierboven (bestanden, functies, contracten).

### 6. Scope- en beveiligingswijzigingen

- Nieuwe scope `player:read` uitsluitend op het player/state-endpoint; geen impliciete
  grants (defaults expliciet), bestaande tokens ongewijzigd, geen migratie.
- Geen Torn-key in de bundle; geen gameplay-acties; HTTP-opt-in-model ongewijzigd;
  geen payload-logging in de nieuwe service.

### 7. Cache- en pollinggedrag

Server: bestaande Today-cache (30 s TTL, 15 s refetch-floor, single-flight, last-known SWR).
Client: 45 s poll alleen bij zichtbaar tabblad + ingeschakelde module, 1 s lokale tick,
skew-correctie via `serverTime`, dedupe op `generatedAt`, backoff 5/15/45/90 s,
volledige cleanup in `destroy()`.

### 8–9. Test- en browser-validatieresultaten

- Volledige suite (disposable DB): **2694/2694 passed**, 0 skipped.
- Lint/typecheck/svelte-check/productiebuild/bundle-check/version-check: groen.
- Browserharness: **33/33** (S1–S9 regressie + S10 strip/tick/tab/settings + S11 degradatie/scope-stop).
- Testinstance: HUD-bundle live gedeployed en endpoint-geverifieerd; menselijke live-check
  (echte TM-installatie van deze build, visuele states) staat nog open — zie checklist.

### 10. Gewijzigde bestanden (t.o.v. `b5650da`)

18 bestanden, +1595/−17: shell/settings/api-client/main, nieuwe `modules/player-hud.ts`,
shared companion-DTO/scope, API-service+routes, web-proxy ongewijzigd, Settings-preset,
tests (api/companion/web/harness), documentatie.

### 11. Commitoverzicht (Fase 2.x, lokaal)

`c92cf4c` strip-slot · `b0ffa7b` endpoint · `9e8341c` HUD-module · `cc89feb` polling/lifecycle ·
`48f5508` settings · `18cc6f8` regressiematrix/docs · (deze eindrapportage). Niet gepusht.

### 12. Bekende beperkingen

- Nerve/life: alleen live (geen historie) — HUD toont bewust geen delta's daarvoor.
- Geen live chain-data (bestaat niet in de bron); events-feed zit niet in Today → geen events in HUD v1.
- Snapshot-delta's (`deltas`-veld) zijn conform plan optioneel/fase-2 en nog niet geïmplementeerd.
- HUD op een instance zonder Torn-key toont per-sectie unavailable-hints (by design).

### 13. Openstaande punten

- Menselijke live-validatie op de testinstance (checklist `COMPANION-LIVE-TEST.md`, HUD-sectie):
  installatie van deze build in TM, strip/tab visueel, toggles, scopefouten, console.
- Updategang daarna pas valideren (gestagede v2.14.4-bundle dateert van vóór de HUD-code;
  voor een schone updateproef is een nieuwe testbundel vanaf deze HEAD nodig).
- Gevulde-bazaar-herkenning live (zie Fase 1.9-classificatie).

### 14. Productierisico's

- Web-proxywijziging zit níét in deze fase (Authorization-forwarding was 1.8C, al live-getest).
- Endpoint is additief; Today-pad ongewijzigd; shell-strip default verborgen tot module-data
  aankomt. Risico concentreert zich in shell-refactor — gedekt door volledige harness + CI.

### 15. Definitief advies: **GO-WITH-FIXES**

Code, contracten, tests en CI-basis zijn groen; de resterende "fixes" zijn validatie- en
release-stappen, geen codecorrecties: (1) menselijke live-check op de testinstance,
(2) schone updateproef met bundle vanaf deze HEAD, (3) versie-bump 2.15.1 + notes bij release,
(4) push/PR-CI op deze commits. Merge/release blijft expliciete toestemming vereist.

---

*Einde Fase 2.10. STOP — PR #9 blijft open en ongemerged; geen push in Fase 2.x uitgevoerd.*
