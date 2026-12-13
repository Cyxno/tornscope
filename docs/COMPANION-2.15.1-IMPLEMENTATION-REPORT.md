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
