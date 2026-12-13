# TornScope Companion 2.15.1 — Publication Report (Fase 2.15)

**Datum:** 13 december 2026 · PR #9 gemerged, companion-release gepubliceerd qua tag;
GitHub Release-object: zie C (BLOCKED op gh-auth, commando's kant-en-klaar).

## A. Merge

- PR #9 (squash) gemerged 2026-12-13T21:14:31Z door Cyxno; mergecommit
  `3d395027546289e54b9e78fb9c472d4892efb600`; main HEAD na merge = mergecommit.
- Main bevat volledige Companion Foundation 2.15.0 + Player HUD 2.15.1 (63 bestanden in PR-diff).

## B. Release

- **Tag:** `companion-v2.15.1` → `3d395027…` (lichtgewicht, gepusht en remote geverifieerd).
  Bewust géén `v2.15.1`-apptag: de hoofdapplicatie blijft 2.14.3.
- **GitHub Release-object:** 🟡 BLOCKED — `gh` is alleen op GamePC geauthenticeerd en die
  machine was offline (EHOSTUNREACH). Geen alternatieve authenticatie gebruikt.
  Exacte afronding (één commando zodra GamePC terug is):
  `gh release create companion-v2.15.1 --repo Cyxno/tornscope --title "TornScope Companion 2.15.1 — Player HUD" --notes-file docs/RELEASE-NOTES-2.15.1.md`
  gevolgd door asset-upload van de bundle hieronder.
- Bestaande app-releases (`v2.14.3` e.a.) onaangeroerd; geen onbedoelde app-release ontstaan
  (Publish-GitHub-Release-workflow handelt alleen app-`v*`-tags af en was no-op success).

## C. Versiebeheer

- Companion: **2.15.1** (manifest + bundle `@version`), onafhankelijke cyclus.
- Hoofdapplicatie: **2.14.3** ongewijzigd (alle 9 app-packages coherent).
- `scripts/version-check.mjs` modelleert beide sporen expliciet; groen.

## D. Distributie

- Bundle: `tornscope-companion.user.js`, gebouwd vanaf mergecommit `3d39502…` op Unraid-clone.
- SHA-256 (ruwe bundle): `dd412dbf532c4c7c21a66130e08cbe76993b1884f8d9c642e162ae1d562f4ca3`
  — byte-identiek aan de gevalideerde releasecandidate-bundle; geserveerde vorm voegt alleen
  de twee endpoint-metadataregels toe (`@updateURL`/`@downloadURL`, absoluut, instance-specifiek).
- Metadata: `@name TornScope Companion`, `@namespace`, `@version 2.15.1`, `@match torn.com`,
  grants legacy+modern, `@connect *`, `@noframes`. Bundle bevat Player HUD, geen Torn-endpoints,
  geen console-logging, geen API-key.
- Releaseasset: upload van deze bundle is voorbereid meester in de gh-opdracht hierboven
  (`gh release upload companion-v2.15.1 tornscope-companion.user.js`); app-releases dragen
  traditioneel geen assets, maar voor de Companion is de bundle hét distributieartefact.
- Productie-updateendpoint ongewijzigd (productie draait nog 2.14.3; uitrol is een aparte fase).

## E. CI

- Post-merge main-run `49164732835` op `3d39502`: **verify ✅ + docker ✅**.
- Laatste feature-runs op `50ee1ce` eveneens groen; drie flakes in onaangeraakte suites
  (`walk-resume` ×2, `economy-analytics`, `deal-finder` perf lokaal) — alle groen na rerun;
  aanbevolen als aparte hardening-issue.
- Deze rapportagecommit is docs-only op main; de bijbehorende run wordt in de begeleidende
  samenvatting verantwoord.

## F. Security

Geen API-key in bundle/frontend; geen plaintext tokens in logs (grep-bewijs); server-side
scope-enforcement (`player:read` alleen op player/state); bestaande tokens compatibel;
geen productieconfiguratie/-database/-containers gewijzigd in deze fase.

## G. Eindstatus

| Item | Status |
|---|---|
| Merge PR #9 | ✅ PASS (`3d39502`, 2026-12-13T21:14:31Z) |
| Companion-tag `companion-v2.15.1` | ✅ PASS (→ mergecommit) |
| GitHub Release-object | 🟡 BLOCKED (gh/GamePC offline; commando hierboven) |
| Distributieartefact (bundle) | ✅ Gebouwd + checksum; upload volgt met release-object |
| Post-merge CI | ✅ PASS |
| Productie | NIET AANGEPAKT |

*Fase 2.15 — STOP. Merge en tag zijn uitgevoerd; release-object wacht op één gh-commando
zodra GamePC terug is. Geen productie-deployment.*

## Addendum — GitHub Release gepubliceerd (Fase 2.15-vervolg)

- **Release:** https://github.com/Cyxno/tornscope/releases/tag/companion-v2.15.1
  (gepubliceerd 2026-12-13T22:34:00Z, niet-draft, niet-prerelease)
- **Aanmaak:** workflow `Publish Companion Release` (dispatch vanaf `main`, gate-SHA-controle,
  draft→upload→download-verificatie→publicatie in één run), run `49173180356` — success.
- **Asset:** `tornscope-companion.user.js`, 85.558 bytes, SHA-256
  `dd412dbf532c4c7c21a66130e08cbe76993b1884f8d9c642e162ae1d562f4ca3` — onafhankelijk
  gedownload uit de release en byte-identiek bevonden aan de gevalideerde bundle.
- **Tag** wijst naar mergecommit `3d395027…`; PR #10 squash-gemerged als `ed75e06…`;
  post-merge CI (`49172402821`) groen. Productie op Unraid onaangeroerd.
