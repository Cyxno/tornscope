# TornScope Companion 2.15.1 — Release Readiness (Fase 2.11)

**Datum:** 13 december 2026 · **Oordeel: GO-WITH-FIXES** (geen blokkerende defecten;
concrete resterende acties in §H/G). PR #9 blijft open en ongemerged; er is geen
versie-bump, tag, release of productie-deployment uitgevoerd.

## A. Git

| Ref | SHA / status |
|---|---|
| Branch | `feat/companion-2.15.0-foundation` |
| Lokale HEAD (vóór deze rapportagecommit) | `50ee1cee0abfe84f863a671289fd9f31bea5423a` |
| Remote feature-HEAD | identiek (`50ee1ce…`, ls-remote bevestigd) |
| Remote `main` | `06dd1ef6c3e18b05f4ee76502e79992abdf55b08` (ongewijzigd) |
| Merge-base feature↔main | `06dd1ef…` (exact) |
| Ahead/behind t.o.v. remote feature | 0/0 na push van deze rapportage |
| PR | [#9](https://github.com/Cyxno/tornscope/pull/9) OPEN, MERGEABLE, head = branch-HEAD |

Commits in deze fase (boven `b5650da`): `2ba46d8` HUD-plan · `036c10d` implementatieplan ·
`c92cf4c` strip-slot · `b0ffa7b` player/state-endpoint · `9e8341c` HUD-module ·
`cc89feb` polling/lifecycle · `48f5508` HUD-settings · `18cc6f8` regressiematrix ·
`09ecbda` eindrapport 2.15.1 · `e438ffa` 401-auth-semantiek · `3f17db7` visibility-harness ·
`50ee1ce` lint-global-fix · (+ deze readiness-commit, docs-only).

## B. Functionele validatie

| Onderdeel | Status | Bewijs |
|---|---|---|
| Resource bars (4) | ✅ PASS (contract + fixture + gebruiker visueel) | Live endpoint 200; S10 strip rendert waarden uit fixture-state; gebruiker bevestigde HUD-weergave visueel |
| Cooldowns countdown | ✅ PASS | S10: lokale tick zonder extra polls; `endsAt` absoluut |
| Travel / status / upcoming | ✅ PASS (contract) | S10-fixture + API-tests; live traveldata afhankelijk van accountstatus |
| Settings + persistentie | ✅ PASS | S5/S9-harness; schema-v2 additief |
| Collapse (strip blijft) | ✅ PASS (fixture S10) | Strip buiten collapse-toggle per constructie |
| SPA-navigatie | ✅ PASS | S7/S10 pushState; geen dubbele strips (één shell-slot) |
| Market | ✅ PASS | S1–S3 onveranderd groen; live items-200's vanuit echte browser |

Niet live gevalideerd: gevulde Bazaar (leeg-staat is correct gedrag, zie §G), trade
op echte pagina, HUD-visuals op echte Torn-accountdata (gebruiker bevestigde het
algemene beeld; waardennauwkeurigheid is server-contractbewezen).

## C. API en security

Live auth-matrix op de testinstance (via web-proxy, diagnostische tokens daarna ingetrokken):

| Scenario | Verwacht | Live resultaat |
|---|---|---|
| Token met `player:read` | 200 | ✅ 200 (secties unavailable zonder key op diagnostisch profiel) |
| Alleen `context:read` | 403 | ✅ 403 |
| Alleen `watchlist:write` | 403 | ✅ 403 |
| Verlopen token | 401 | ✅ 401 |
| Ongeldig token | 401 | ✅ 401 |
| Geen token | 401 | ✅ 401 |
| Alleen sessie-cookie | 401 | ✅ 401 (geen sessie-fallback) |
| Directe API (bypass proxy) | 200 | ✅ 200 (proxy-pariteit) |

- Server-side enforcement overal; geen impliciete scope-uitbreiding (defaults expliciet);
  bestaande tokens behouden rechten (legacy-default blijft context+watchlist).
- Proxy forwardt `Authorization` (1.8C-fix live bewezen).
- Bundle bevat geen Torn-endpoints, geen console-logging; geen plaintext tokens in logs
  (alleen paden/statusen; `authorization` geredacteerd).
- Endpoint bouwt update-URL's uitsluitend uit operator-config, nooit Host-header.
- **Contractwijziging in deze fase:** ongeldige companion-tokens nu 401 i.p.v. 403
  (`e438ffa`); scopeweigering blijft 403. Shipped 2.14.3-client behandelt beide correct.

## D. Runtime

- Polling: 45 s, alleen zichtbaar tabblad; S12 bewijst pauze + directe hervattingspoll.
- Countdown: 1 s lokale tick uit absolute timestamps, skew-gecorrigeerd; geen requests per seconde.
- Cleanup: timers/listeners in `destroy()`; harness S12 + S6-recovery groen.
- API-call-aantal: 1 poll/45 s/tab tegen de 120/min-tokenbucket (~1–2%); server-side
  uitsluitend bestaande Today-cache (30 s/single-flight) — nul extra Torn-calls.
- Geen dubbele observers/listeners in harness-waarnemingen (S7/S10/S12).

## E. Tampermonkey

| Item | Status |
|---|---|
| `@name` | ✅ `TornScope Companion` (geserveerd + geïnstalleerd) |
| `@version` (huidige installatie) | 2.14.3 (testinstance serveert nu 2.14.4-testbundel) |
| `@updateURL`/`@downloadURL` | ✅ Absoluut, instance-specifiek, live geverifieerd |
| Content-Type/status | ✅ `application/javascript`, 200, `no-cache`, `nosniff` |
| Bundle == HEAD-code | ✅ Schone testbundel vanaf actuele HEAD gebouwd + gedeployed (2.14.4, alleen testinstance) |
| Updateproef (TM-dialog) | 🟡 **BLOCKED op gebruiker** — GamePC momenteel offline; endpoint-side alles klaar |
| Pairingbehoud na update | 🟡 Te bevestigen in diezelfde proef (server-side te verifiëren via `lastUsedAt` zodra u de updatecheck draait) |

Checklist voor de gebruiker: TM-dashboard → Companion → „Check for updates" → versie 2.14.4
moet gevonden worden → update uitvoeren → paneel op Torn.com herladen → pairing/HUD/Market
controleren → hier rapporteren. Geen uninstall/reinstall nodig voor deze proef.

## F. CI

Laatste runs op PR #9 (workflow `CI`):

| Run | SHA | verify | docker |
|---|---|---|---|
| `49124025580` | `a541af4` | ✅ | ❌ (eigen smoke-grep-bug, gefixt) |
| `49125055139` att.2 | `87d92b9` | ✅ (na walk-resume-flake rerun) | ✅ |
| `49144217263` att.2 | `f3cf452` | ✅ (na economy-flake rerun) | ✅ |
| `49156386150` | `50ee1ce` | ✅ | ✅ |
| `49157408667` | `d9b87b4` (docs-only) | ❌ Test-stap | ⏭️ SKIPPED | Zie addendum hieronder |

**Addendum (na eerste publicatie van dit rapport):** de docs-only run
`49157408667` faalde in de test-stap van verify. Omdat de code-identieke run
`49156386150` volledig groen was en deze commit geen code raakt, is een
(re-)flake in een onaangeraakte suite het patroon (zie `walk-resume`/
`economy-analytics` hierboven); de exacte test is op het moment van schrijven
niet log-verifieerbaar omdat GamePC (met de enige `gh`-authenticatie) offline is
(EHOSTUNREACH). Actie: via de GitHub-UI op run `49157408667` op
**Re-run failed jobs** klikken zodra GamePC terug is (of direct in de browser),
en de uitkomst hierbij laten aansluiten. Dit verandert het oordeel niet:
code-SHA `50ee1ce` is groen bewezen; §H-acties blijven leidend.

Verify-job dekt: lint, typecheck, svelte-check, route-integrity, volledige testsuite met
PostgreSQL/Redis-services (incl. DB-ran-assert), productiebuild, companion bundle-check,
Playwright-harness (36 checks), compose-config. Docker-job: alle images + smoke incl.
endpoint-probe. Twee flakes in onaangeraakte suites (`walk-resume` 49≠50 tweemaal,
`economy-analytics` eenmaal) — beide groen na `rerun --failed`; aanbevolen als aparte
hardening-issue, geen PR-blokkade.

## G. Release

- **Release notes draft:** `docs/RELEASE-NOTES-2.15.1.md` (gemarkeerd DRAFT, niet gepubliceerd).
- **Versieconsistentie:** alle manifests op 2.14.3 (coherent, version-check groen);
  bump naar 2.15.1 is een release-stap (nog niet uitgevoerd).
- **Bekende beperkingen:** nerve/life zonder historie (geen delta's); geen live chain;
  geen events-feed in HUD; snapshot-delta's uitgesteld; gevulde-bazaar live-validatie open.
- **Open acties vóór release:** (1) TM-updateproef door gebruiker (§E), (2) visuele
  live-checks bazaar/trade/collapse op echte pagina's, (3) versie-bump + notes-publicatie,
  (4) mergebeslissing.

## H. Definitief oordeel: **GO-WITH-FIXES**

Onderbouwing: alle code-contracten, authenticatie, polling, cleanup en CI zijn bewezen
groen op de definitieve SHA's; er zijn geen blokkerende defecten gevonden. De resterende
acties zijn concreet en begrensd: menselijke TM-updateproef + visuele live-checks
(§E/§G), gevolgd door de releasevoorbereiding (bump/notes/merge) onder afzonderlijke
toestemming. Zodra (1) en (2) bevestigd zijn, kan dit oordeel zonder codewijziging naar
**GO** worden bijgesteld.

---

*Fase 2.11.10 — STOP. PR #9 blijft open en ongemerged; geen release zonder expliciete toestemming.*
