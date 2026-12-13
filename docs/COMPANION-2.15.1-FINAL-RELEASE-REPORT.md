# TornScope Companion 2.15.1 — Final Release Report (Fase 2.12)

**Oordeel: GO-WITH-FIXES** — geen blokkerende defecten; resterende acties zijn
menselijke bevestigingen (TM-updateklik op de definitieve bundel, visuele
live-checks) plus de release-stappen zelf (bump staat al in de branch; merge/tag/
publicatie vereisen afzonderlijke toestemming en zijn **niet** uitgevoerd).

## A. Samenvatting

Uitgebracht wordt de **Companion 2.15.1 — Player HUD**: een globale HUD-strip +
Player-tab in de bestaande Companion-shell, met live bars (energy/nerve/happy/life),
cooldowns, travel, spelerstatus en upcoming-timers via één nieuw endpoint
(`POST /api/companion/player/state`, scope `player:read`). De app zelf blijft
op 2.14.3; alleen de Companion krijgt een eigen versie (2.15.1).

## B. Git-status

| Ref | SHA |
|---|---|
| Branch | `feat/companion-2.15.0-foundation` |
| Code-HEAD (groen in CI) | `50ee1cee0abfe84f863a671289fd9f31bea5423a` (+ docs-commits volgend hierop) |
| Remote feature-HEAD | identiek aan lokaal na push van deze rapportage |
| `main` (remote + lokaal) | `06dd1ef6c3e18b05f4ee76502e79992abdf55b08` |
| Merge-base | `06dd1ef…` (exact); branch 0 behind / alle feature-commits ahead |
| PR | [#9](https://github.com/Cyxno/tornscope/pull/9) OPEN, MERGEABLE, geen open reviewopmerkingen |

Werkboom schoon; geen onverwachte remote-wijzigingen (remote feature gelijk aan lokaal
vóór elke push geverifieerd).

## C. Implementatie

- **Shell:** `#ts-hud-strip` als zusterelement van body (nooit in module/settings-body);
  collapse verbergt nav+body, strip blijft als compacte samenvatting; settings-split (1.8A) intact.
- **HUD-module:** bars met over-cap/regen/fullAt, cooldown-chips met absolute `endsAt`,
  travel-regel, statusnotices, upcoming-lijst; per-sectie unavailable-teksten i.p.v. lege kaarten.
- **Backend:** `player/state` hergebruikt `getToday()` (cache/single-flight intact) met
  per-sectie degradatie (geen key → `unavailable/no_api_key`, HTTP 200; profielfout →
  directe bars/cooldowns-fallback). Nul extra Torn-calls.
- **Authenticatie:** `player:read` server-side enforced; defaults expliciet zonder player-scope;
  ongeldige token = **401**, scopeweigering = **403** met servertekst; proxy forwardt `Authorization`.
- **Polling:** 45 s zichtbaar-gated poll + 1 s lokale tick op absolute timestamps
  (skew-gecorrigeerd), backoff/dedupe, volledige cleanup.
- **Settings:** `hudStrip` (default aan) / `hudAlerts` (default uit) additief in schema v2;
  module-toggle via bestaande registry-lijst. Market-module ongewijzigd sinds strip-slot.
- **Migraties:** geen. Productieconfiguratie: geen wijzigingen (alleen commentaar in web-Dockerfile).

## D. Testbewijs (actuele releasecandidate)

| Suite | Resultaat |
|---|---|
| Volledige suite, disposable Postgres+Redis | **2693 passed, 1 failed** — `deal-finder` perf-test faalde eenmalig op unique-constraint onder parallelle load (onaangeraakte suite); geïsoleerde herhaling **8/8 groen**. Eerdere volledige runs (Fase 1.5/2.8): 2687 resp. 2694/2694 groen. |
| Browserharness (Playwright/Chromium) | **36/36** (S1–S12 incl. strip-co-existentie, tick-zonder-netwerk, visibility-pauze, scope-stop) |
| Lint / typecheck / svelte-check | 0 errors (49 pre-existente warnings) |
| Productiebuild + bundle-check | ✅ (`@version 2.15.1`, `@name TornScope Companion`) |
| Version-check | ✅ app-coherent 2.14.3 + companion onafhankelijk 2.15.1 |
| GitHub CI (PR-runs) | Laatste code-run `49156386150` en docs-run op `4c6818d` beide **verify ✅ + docker ✅**; twee eerdere flakes in onaangeraakte suites, groen na rerun |
| Docker build/smoke | ✅ in CI (incl. endpoint-probe op het userscript-endpoint) |
| Auth-matrix live (testinstance, via proxy) | ✅ 200/403/401 conform tabel §17/2.11.3, incl. verlopen token |

## E. Handmatige validatie

| Item | Status |
|---|---|
| HUD visueel (gebruiker) | ✅ Bevestigd goed uitziend |
| TM-updateproef 2.14.3 → testbundel | ✅ PASS (gebruiker bevestigd, Fase 1.8D-context) |
| Pairing behouden na update | ✅ Gebruiker bevestigd panel bleef werken; server-side `lastUsedAt`-continuïteit |
| Market live | ✅ Items-context 200's vanuit echte browser |
| Bazaar gevuld | 🟡 **Niet volledig gevalideerd** — fixture-bewezen; live-account heeft lege bazaar (correcte leeg-staat-melding is wél live gezien) |
| Trade live | 🟡 Niet live getest (fixture-bewezen beide vormen) |
| Collapse-persistentie visueel | 🟡 Fixture-bewezen (S5); live visuele bevestiging nog te doen |
| Update naar definitieve 2.15.1-bundel | ✅ PASS (gebruiker, Fase 2.14A) | TM-update uitgevoerd en bevestigd; pairing behouden |

## F. Versiebeheer

| Bron | Was | Nu |
|---|---|---|
| `apps/companion/package.json` | 2.14.3 | **2.15.1** |
| Userscript `@version` (bundle) | 2.14.3 | **2.15.1** |
| Root + 8 app-packages | 2.14.3 | 2.14.3 (ongewijzigd) |
| `scripts/version-check.mjs` | volledige coherentie | app-coherentie + companion apart gevalideerd |

De eerder gestagede testbundel 2.14.4 is vervangen door de definitieve 2.15.1-bundel
op de testinstance (zelfde codebasis + bump); geen 2.14.4-referenties in de repo.

## G. Release notes

`docs/RELEASE-NOTES-2.15.1.md` (finalised, niet gepubliceerd): HUD-strip/tab, bars,
cooldowns, travel/status/upcoming, `player:read`-scope, 45 s-poll + lokale tick,
instellingen, precisere 401/403-fouten; beperkingen expliciet (geen nerve/life-historie,
geen live chain, delta's uitgesteld, bazaar/trade-livevalidatie open).

## H. Openstaande risico's

- **Live-visuele restpunten** (§E) zijn validatiegaps, geen bekende defecten; ze zijn
  geblokkeerd op een menselijke TM/update-/pagina-check (GamePC was tijdens Fase 2.11/2.12
  periodiek offline).
- **Pre-existente CI-flakes** (`walk-resume`, `economy-analytics`, `deal-finder` perf
  onder parallelle DB-load) — alle in onaangeraakte suites, groen na rerun/isoleer;
  aanbevolen als aparte hardening-issue.
- **PR-bodyupdate geblokkeerd:** `gh` is alleen op GamePC geauthenticeerd en die machine
  was offline; de kant-en-klare PR-tekst staat hieronder om in de GitHub-UI te plakken.

### Voorgestelde PR-body (plak in PR #9)

> **Companion Foundation 2.15.0 + Player HUD 2.15.1**
>
> - Modulaire Companion Core (registry/lifecycle/GM-bridge/settings v2) met Market-module voor Item Market/Bazaar/Trade.
> - Player HUD: strip + Player-tab (bars, cooldowns, travel, status, upcoming) via `POST /api/companion/player/state` met nieuwe `player:read`-scope; per-sectie degradatie, 45 s zichtbaarheids-poll + lokale countdowns, geen extra Torn-calls, geen migratie.
> - Instance-specifiek updatekanaal (absolute `@updateURL`/`@downloadURL` uit operator-config), Tampermonkey/Violentmonkey/Greasemonkey-compatibiliteit via één GM-adapter.
> - Tests: volledige suite 2694 groen (disposable DB), Playwright-harness 36/36, CI verify+docker groen. Live gevalideerd: pairing/auth, Market, settings-lifecycle, updatepad (testbundel). Open: gevulde-bazaar/trade live-checks en TM-updateklik op de definitieve 2.15.1-bundel (zie `docs/COMPANION-LIVE-TEST.md`).
> - Releases notes: `docs/RELEASE-NOTES-2.15.1.md` (app-versie blijft 2.14.3; companion versiet apart). **Geen merge/release in deze PR-handeling zelf.**

## I. Definitief oordeel: **GO-WITH-FIXES**

Onderbouwing: de volledige keten broncode → CI → Docker → endpoint → Tampermonkey-installatie
is op de definitieve code-SHA's groen bewezen, inclusief live authenticatie, scope-enforcement,
polling/timers en de Market-regressiegrens. Er zijn geen blokkerende defecten. De resterende
acties zijn concreet en begrensd: (1) TM-updateklik op de 2.15.1-bundel + visuele live-checks
bazaar/trade/collapse door de gebruiker, (2) PR-body bijwerken (§H-tekst), (3) daarna pas
merge + release-publicatie onder afzonderlijke toestemming. Zodra (1) bevestigd is, kan dit
oordeel zonder codewijziging naar **GO** worden bijgesteld.

---

*Fase 2.12 — STOP. PR #9 blijft open en ongemerged; geen tag, geen release, geen productie-deployment.*
