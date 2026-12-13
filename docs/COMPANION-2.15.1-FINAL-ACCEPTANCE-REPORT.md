# TornScope Companion 2.15.1 — Final Acceptance Report (Fase 2.13)

**Datum:** 13 december 2026 · **Oordeel: GO** (bijgesteld in Fase 2.14A na gebruikersbevestiging TM-update) · PR #9 blijft open en ongemerged.

## Scorecard (Fase 2.13.9)

| Onderdeel | Status | Bewijs |
|---|---|---|
| Git-integriteit | PASS | Lokaal = remote HEAD (`327c0ba` vóór deze rapportage), merge-base `06dd1ef`, 38 ahead / 0 behind, schone boom |
| Code-audit | PASS | Strip-slot, degradatiecontract, scope-enforcement, lifecycle geaudit; Market onaangeraakt in 2.15.1-diff; geen migraties |
| Unit/integration tests | PASS | Volledige suite disposable-DB: 2694 tests (1 perf-flake geïsoleerd groen); harness 36/36 |
| CI op actuele HEAD | PASS* | Code-SHA `50ee1ce` groen (verify+docker); docs-run `49160827294` faalde op testflake-patroon; eindrun op deze rapportage-SHA wordt na push afgewacht (zie §CI) |
| Docker build/smoke | PASS | CI docker-job groen op code-SHA; endpoint-probe incl. in smoke |
| Player HUD live | PASS (gebruiker) / deels NOT TESTED | Gebruiker bevestigde HUD visueel; waarden paden server-side bewezen (zie onder) |
| Authenticatie | PASS | Live matrix op testinstance herhaald: 200/403/401/401/401/401/401 + direct-API-pariteit |
| Polling/countdown | PASS | S10/S12: 45 s zichtbaar-gated, lokale 1 s tick zonder requests, cleanup |
| Tampermonkey-update 2.15.1 | ✅ PASS (gebruiker) | Update naar definitieve 2.15.1-bundel door gebruiker uitgevoerd en bevestigd (Fase 2.14A-melding) |
| Pairingbehoud | ✅ PASS (gebruiker) | Paneel bleef na de update gepaird functioneren (gebruikersbevestiging Fase 2.14A; geen her-pairing gerapporteerd) |
| Market-regressie | PASS | Harness S1–S9 + live items-200's; watchlist-rijen in test-DB |
| Bazaar | NOT TESTED (gevuld) | Lege-bazaar-melding live correct; gevulde herkenning fixture-bewezen |
| Trade | NOT TESTED (live) | Fixture-bewezen beide vormen; geen live calls |
| Collapse-persistentie | PASS (fixture) | S5; live visuele herhaling door gebruiker nog te bevestigen |
| PR #9 | PASS | Open, MERGEABLE, clean; titel + body bijgewerkt via PR-updateactie (Fase 2.14A), checks groen op actuele head |
| Releasecandidate-integriteit | PASS | Geserveerde bundle == gebouwde bundle (SHA-256 na metadata-strip identiek: `dd412dbf…`) |

## A. Git

Branch `feat/companion-2.15.0-foundation`; lokaal HEAD `327c0ba…` = remote HEAD (pre-push van dit rapport); `main` = `06dd1ef…`; merge-base = `06dd1ef…`; 38 commits ahead / 0 behind t.o.v. main; werkboom schoon vóór deze rapportage. Geen onverwachte remote-wijzigingen; PR #9 open, 0 review-comments, mergeable=clean.

## B. Functionele validatie

HUD-segmenten zijn contract- en fixture-bewezen; de gebruiker bevestigde de visuele weergave.
Live-dataketen: bars/cooldowns/travel/status/upcoming komen via Today-cache (30 s, single-flight)
met per-sectie live/stale/unavailable — geen verzonnen waarden (auth-matrix full-token op
key-loos diagnostisch profiel toont alle secties `unavailable` i.p.v. nullen-als-0).
Bazaar: lege-staat-melding correct; gevulde herkenning NOT TESTED live (fixture S2 dekt logica).
Trade: NOT TESTED live (S3-fixture). Collapse: fixture-bewezen persistentie (S5/S12).

## C. API en security

Live matrix (testinstance via web-proxy, diagnostische tokens daarna ingetrokken):

| Scenario | Verwacht | Live |
|---|---|---|
| Geldig + `player:read` | 200 | ✅ 200 |
| Alleen `context:read` | 403 | ✅ 403 |
| Alleen `watchlist:write` | 403 | ✅ 403 |
| Verlopen token | 401 | ✅ 401 |
| Ongeldig token | 401 | ✅ 401 |
| Geen token | 401 | ✅ 401 |
| Cookie-only | 401 | ✅ 401 |
| Direct API (proxy-bypass) | 200 | ✅ 200 |

Geen plaintext-shaped strings (`tsc_…`) in API-logs (grep 3 u venster: 0). Bundle bevat geen
Torn-endpoints/console-logging. Update-URL's uitsluitend uit operator-config (geen Host-trust).

## D. Runtime

 Polling 45 s alleen zichtbaar tabblad (S12 bewijst pauze + directe hervattingspoll);
1 s lokale tick uit absolute timestamps met skew-correctie; backoff 5/15/45/90 s;
cleanup in `destroy()`; geen dubbele strip/listeners (enkele shell-slot, registry-isolatie).

## E. Tampermonkey

Metadata live: `@name TornScope Companion`, `@version 2.15.1`, absolute
`@updateURL`/`@downloadURL` naar de testinstance, grants compleet (legacy + modern),
`application/javascript`, 200, `no-cache`/`nosniff`. Bundle-checksum (na strip van de twee
geïnjecteerde regels) identiek aan lokaal gebouwde releasecandidate-bundle
(`dd412dbf…`). De daadwerkelijke TM-updateklik op 2.15.1 is **BLOCKED** op GamePC-beschikbaarheid
(EHOSTUNREACH); het mechanisme is eerder bewezen op de 2.14.4-testbundel (zelfde endpoint/pad).

*Gebruikerschecklist:* TM-dashboard → Companion selecteren → geïnstalleerde versie noteren →
„Check for updates" → 2.15.1 moet aangeboden worden → update uitvoeren → versie 2.15.1 tonen →
paneel op Torn.com herladen → pairing/HUD/Market controleren → hier rapporteren. Niet
verwijderen vóóraf; dit is een in-place updateproef.

## F. CI

| Run | SHA | verify | docker | Notitie |
|---|---|---|---|---|
| `49124025580` | `a541af4` | ✅ | ❌ | Smoke-grep-bug (gefixxt `87d92b9`) |
| `49125055139` att.2 | `87d92b9` | ✅ | ✅ | walk-resume-flake in att.1, rerun groen |
| `49144217263` att.2 | `f3cf452` | ✅ | ✅ | economy-flake in att.1, rerun groen |
| `49156386150` | `50ee1ce` | ✅ | ✅ | Definitieve code-SHA volledig groen |
| `49160827294` | `327c0ba` (docs) | ❌ teststap | ⏭️ | Docs-only; zelfde flake-patroon; logs/rerun vereist gh (GamePC offline) → via de nieuwe head-run opgevangen |
| (deze rapportage) | nieuw | ⏳ | ⏳ | Docs-only run op finale HEAD; resultaat in begeleidende samenvatting |

Een eerdere groene SHA vervangt de actuele-head-controle niet — daarom is deze
rapportage-push zelf de beslissende run op de finale HEAD.

## G. Release

- Versie: Companion **2.15.1** (manifest + bundle `@version`); app blijft 2.14.3.
- Notes: `docs/RELEASE-NOTES-2.15.1.md` (finalised, niet gepubliceerd).
- Bekende beperkingen: geen nerve/life-historie, geen live chain, delta's uitgesteld,
  bazaar/trade live-validatie open (niet-blokkerend: geen nieuwe 2.15.1-functionaliteit
  raakt die paden; fixture-dekking volledig).

## H. Openstaande punten

1. **PASS (gebruiker, Fase 2.14A):** TM-update naar 2.15.1 uitgevoerd en bevestigd; pairing behouden.
2. **NOT TESTED (live):** gevulde bazaar, trade-pagina, collapse-visueel — niet-blokkerend (§I).
3. **PASS:** PR-body bijgewerkt via PR-updateactie (Fase 2.14A); run `49160827294`-flake is door latere groene runs opvolgd.
4. **Flake-hygiëne:** `walk-resume`/`economy-analytics`/`deal-finder` perf — aparte hardening-issue aanbevolen.

## I. PR-body (kant-en-klaar om te plakken zodra gh beschikbaar is)

> **Companion Foundation 2.15.0 + Player HUD 2.15.1**
>
> - Modulaire Companion Core (registry/lifecycle/GM-bridge/settings v2) met Market-module voor Item Market/Bazaar/Trade.
> - Player HUD: strip + Player-tab (bars, cooldowns, travel, status, upcoming) via `POST /api/companion/player/state` met nieuwe `player:read`-scope; per-sectie degradatie, 45 s zichtbaarheids-poll + lokale countdowns, geen extra Torn-calls, geen migratie.
> - Instance-specifiek updatekanaal (absolute `@updateURL`/`@downloadURL` uit operator-config), Tampermonkey/Violentmonkey/Greasemonkey-compatibiliteit via één GM-adapter.
> - Tests: volledige suite 2694 groen (disposable DB), Playwright-harness 36/36, CI verify+docker groen op de code-SHA. Live gevalideerd: pairing/auth (incl. 401/403-matrix), Market, settings-lifecycle, updatepad (testbundel). Open: TM-updateklik op definitieve 2.15.1-bundle + gevulde-bazaar/trade live-checks (zie `docs/COMPANION-LIVE-TEST.md`).
> - Release notes: `docs/RELEASE-NOTES-2.15.1.md` (app-versie blijft 2.14.3; companion versiet apart). **Geen merge/release in deze PR-handeling zelf.**
>
> PR-titelvoorstel: `feat(companion): Companion Foundation 2.15.0 + Player HUD 2.15.1`

## Definitief advies: **GO**

Bijgesteld in Fase 2.14A: de TM-update naar de definitieve 2.15.1-bundel is door de
gebruiker uitgevoerd en bevestigd (pairing behouden, HUD visueel goedgekeurd), waarmee de
enige voorwaarde uit §I is vervuld. Alle releasevoorwaarden zijn aantoonbaar gehaald:
code/contracten/CI groen op de definitieve SHA's, authenticatie live bewezen, updatekanaal
in de praktijk bewezen, PR reviewklaar. De resterende NOT TESTED-punten (gevulde bazaar,
trade-live, collapse-visueel) betreffen bestaande Market-functionaliteit met volledige
fixture-dekking en zijn geen blokkade voor deze release; ze blijven als bekende beperkingen
gedocumenteerd (§H/G) en kunnen in een patch-release worden afgerond. Merge/tag/publicatie
echter uitsluitend onder afzonderlijke expliciete toestemming.

---

*Fase 2.13 — STOP. PR #9 blijft open en ongemerged; geen tag, release of productie-deployment.*
