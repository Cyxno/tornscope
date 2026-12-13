# TornScope 2.15.0 — Companion Foundation

## Fase 0: Architecture Audit & Product Blueprint

| | |
|---|---|
| **Datum** | 13 december 2026 |
| **Basis** | TornScope 2.14.3, git `06dd1ef`, database-migratie 40 |
| **Repo** | `work/tornscope-trading` (branch `main`, schoon) |
| **Fase** | Fase 0 — uitsluitend onderzoek en ontwerp. Geen code-, database- of configuratiewijzigingen. |
| **Methode** | Read-only code-inspectie van userscript, API, database, web-Settings, worker/sync, tests en docs. Er zijn in deze fase **geen tests uitgevoerd**, geen dependencies geïnstalleerd en geen productieverbindingen gemaakt. Alle bevindingen verwijzen naar concrete bestanden en regels in de 2.14.3-codebase. |
| **Oordeel** | **GO-WITH-FIXES** (zie §1.3 en §13) |

> Statuslabels in dit rapport: **Geïmplementeerd** = aantoonbaar aanwezig in code op `06dd1ef`. **Gedeeltelijk** = aanwezig met beperkingen of alleen in niet-productiepaden. **Niet geïmplementeerd** = geen code gevonden. Voorstellen in hoofdstuk 6 t/m 10 zijn *ontwerp*, geen bestaande functionaliteit.

---

## 1. Executive summary

### 1.1 Kernconclusie

De bestaande Trading Companion (2.14.3) is een dunne, read-only userscript-overlay met een verrassend volwassen fundament: strikte gedeelde contracten (`packages/shared/src/companion.ts`), een least-privilege pairing-tokenmodel met hash-opslag, defensieve DOM-parsers, een shadow-DOM-paneel en server-side hergebruik van de Deal Finder-economiemotor. Er is **geen tweede backend, geen Companion-database buiten één tokentabel en geen Torn-API-key in het userscript**. Die architectuurkeuze — één bestaande TornScope-API, alles server-side berekend — is ook voor de ambitie van 2.15.x de juiste basis. Uitbreiding naar een modulaire Companion vereist geen nieuwe backend en, mits scopes als JSON-uitbreiding worden gebruikt, **geen database-migratie vóór 2.15.3**.

De belangrijkste belemmeringen zitten niet in de kernarchitectuur maar in distributie en volwassenheid: het update­mechanisme is niet expliciet geïmplementeerd (`@updateURL`/`@downloadURL` ontbreken), de userscript-bundle wordt alleen in de Docker-build gemaakt (root-build en CI slaan die stap over), Greasemonkey-compatibiliteit is gedocumenteerd maar technisch onbewezen (alleen legacy `GM_*`-globals, geen moderne `GM.*`-API), en de live Torn.com-validatie is nog een handmatige checklist zonder gecommitte browser-testharness. Daarnaast zijn er twee concrete codebevindingen (sticky-error-handtekening en onbewaakte `document.body`-toegang) en een beveiligingsasymmetrie (`http:`-instance-URL's worden geaccepteerd; de web-UI waarschuwt daar niet voor, ondanks dat de docs dat wel claimen).

### 1.2 Wat 2.15.0 moet worden

Gebaseerd op deze audit wordt aanbevolen 2.15.0 smal te houden: **Companion Core** (module registry, lifecycle, persistente inklapbare staat, settings-schema v2), de distributie-fixes als harde entreecriteria, een uitbreidbare scope-taxonomie en de herstructurering van Settings. Player HUD, Market Intelligence-uitbreiding, Travel & Faction en Smart Notifications volgen als afzonderlijke fasen (2.15.1 → 2.16.0, zie §10), omdat hun databronnen sterk verschillen in versheid en beschikbaarheid: marktdata is volwassen en direct herbruikbaar, terwijl nerve/life/cooldowns alleen live (Today-payload) bestaan, er geen live chain-feed is en buitenlandse winkelprijzen alleen voor de eigen aankopen van de gebruiker in de database staan.

### 1.3 Oordeel: GO-WITH-FIXES

**GO-WITH-FIXES** — start de implementatiefase voor 2.15.0, mits de zes fixes hieronder als entreecriteria van 2.15.0 worden opgenomen. Een onvoorwaardelijke GO is niet verdedigbaar zolang het updatepad onbewezen is: gebruikers op 2.14.3 zouden anders mogelijk nooit automatisch naar de uitgebreide Companion migreren. Een NO-GO is evenmin gerechtvaardigd: er is geen structurele blokkade (geen ontbrekende backend, geen onoplosbare Torn-API-limiet, geen beveiligingslek dat het tokenmodel ondermijnt); alle bevindingen zijn begrensd en mechanisch oplosbaar binnen de 2.15.0-scope.

| # | Fix (entreecriterium 2.15.0) | Ernst | Bewijs |
|---|---|---|---|
| F1 | `@updateURL`/`@downloadURL` toevoegen en updategedrag per manager verifiëren; installatiedoc corrigeren tot het bewezen is | **Hoog** | `apps/companion/scripts/build.mjs:22-37` (banner zonder updatevelden); `docs/COMPANION-INSTALL.md:22-25` claimt automatische updates |
| F2 | Userscript-bundle in root-build én CI opnemen (nu alleen Docker-pad); CI-smoke moet `/companion/tornscope-companion.user.js` + `@version` verifiëren | **Hoog** | `package.json:21` (root build = `tsc -b && web build`); `docker/web.Dockerfile:29-31` (alleen daar gebundeld); geen companion-probe in `scripts/ci/docker-smoke-test.sh` |
| F3 | Managercompatibiliteit beslissen en bewijzen: óf moderne `GM.*`-adapter toevoegen, óf support expliciet beperken tot Tampermonkey/Violentmonkey en Greasemonkey-claims uit UI/docs verwijderen | **Hoog** | `apps/companion/src/gm.ts:10-26` (alleen legacy sync-globals); geen `GM.xmlHttpRequest`-fallback (grep: nul hits) |
| F4 | Live-validatieharness committeren (fixture-browser- of manager-smoke) ter vervanging van de ongecommitte E2E-claim; handmatige checklist (`docs/COMPANION-LIVE-TEST.md`) pas als openstaand markeren tot uitgevoerd | Middel | `docs/RELEASE-NOTES-2.14.3.md:67,76-77` claimt "browser fixture E2E 38/38"; geen harness in repo (zie §3.11) |
| F5 | Sticky-error-signature herstellen (`lastSignature` pas ná succesvolle fetch vastleggen) en `document.body` bewaken vóór theme-resolutie/observer | Middel | `apps/companion/src/main.ts:28,52,88-89,157` |
| F6 | `http:`-instance-URL's afwijzen of hard waarschuwen in userscript-paneel én web-UI; doc-claim hierover corrigeren | Middel | `apps/companion/src/gm.ts:126` accepteert `http:`; `CompanionSettings.svelte` bevat geen enkele "https"-waarschuwing (grep: 0) terwijl `docs/TRADING-COMPANION.md:103-105` dat wel claimt |

Aanbevolen maar niet-blokkerend voor 2.15.0: scope-keuze bij tokenaanmaak (nu krijgt élke token beide scopes), expiry in de tokenlijst tonen, en de README/docs-index bijwerken (Companion ontbreekt daar volledig).

---

## 2. Huidige architectuur

```
Torn.com (pagina's: imarket / bazaar / trade)
  │  DOM-parsing (identity + quantity ONLY, nooit prijzen voor waardering)
  ▼
Userscript  apps/companion/src/  (esbuild → 1 bestand, ~39 KB)
  main.ts bootstrap + MutationObserver + signature-dedupe
  parsers.ts/dom.ts  defensieve heuristics, unlabeled-fallback
  panel.ts  closed shadow DOM, graphite/paper/ink, textContent-only
  api.ts  GM_xmlhttpRequest, Bearer-token, 15s timeout, typed errors
  gm.ts  GM-storage (token) + memory-fallback (tests)
  │  POST /api/companion/context/* + /watchlist   (Bearer pairing-token)
  ▼
API  apps/api/src/  Fastify
  routes.ts preHandler: Bearer-only pad, rate limits, COMPANION_ENABLED-killswitch
  services/companion.ts  token-lifecycle + context-loader (Deal Finder summarizer + calculateDeal)
  │  Prisma
  ▼
PostgreSQL  CompanionToken-tabel (migratie 40) + alle bestaande trading/travel/faction-data
  ▲
Worker  apps/worker/src/sync/  haalt Torn API-data op (server-side, met key)
  packages/torn-api  endpoints + rate-limiter (700 ms spacing, ~85/min per proces)
Web  apps/web  SvelteKit; Settings-tab "API & Data" bevat CompanionSettings;
     statische file /companion/tornscope-companion.user.js wordt door de web-image geserveerd
```

Architectuurprincipes die al gelden en behouden moeten blijven:

1. **Het userscript bevat geen financiële logica** behalve display-formatting (`apps/companion/src/format.ts`, 51 regels). Alle bedragen komen van `summarizeDealObservations` + `calculateDeal` (`packages/shared/src/companion.ts:4-9`, `apps/api/src/services/companion.ts:13-15`).
2. **Eén backend.** Er is geen Companion-database of -deployment naast de tokentabel (`docs/TRADING-COMPANION.md:3-9`).
3. **De Torn-API-key verlaat de server nooit.** Het userscript houdt uitsluitend een herroepbaar TornScope-pairing-token vast (`apps/companion/src/main.ts:4-8`, `apps/companion/src/gm.ts:3-8`).
4. **Onbekend geld is `null`, nooit 0.** Onbekende cost basis wordt nooit vervangen door een actuele marktprijs (`packages/shared/src/companion.ts:16-19`; getest in `apps/api/tests/companion.test.ts:171-233`).

---

## 3. Inventarisatie bestaande functionaliteit (Fase A)

### 3.1 Userscript-structuur en entrypoints

**Geïmplementeerd.** Eén entrypoint: `apps/companion/scripts/build.mjs:43` bundelt `src/main.ts` (dat zichzelf aanroept via `bootstrap();` op regel 163 — geen manager-ready-wait). De `src/`-map is plat met 7 modules (1.229 regels totaal):

| Bestand | Regels | Rol |
|---|---|---|
| `main.ts` | 163 | Bootstrap, refresh-loop, MutationObserver, SPA-listeners, theme-resolutie |
| `panel.ts` | 414 | Closed-shadow-DOM-overlay, alle render-states |
| `parsers.ts` | 280 | Paginaparsers (itemMarket/bazaar/trade) + page-signature |
| `gm.ts` | 131 | GM\*-bridge + settings-storage |
| `api.ts` | 117 | API-client over `GM_xmlhttpRequest` |
| `dom.ts` | 73 | `DomNodeLike`-abstractie + selector-/hoeveelheidshelpers |
| `format.ts` | 51 | Display-formatting (geld/percent/age) |

`apps/companion/package.json`: naam `@tornscope/companion`, versie `2.14.3`, `private:true`, enige dependency `@tornscope/shared` (workspace), devDependency `esbuild 0.28.2` (exact gepind). Scripts: alleen `build` en `typecheck` — geen `test`-script (tests draaien via root-vitest). `tsc -b` (root) typecheckt de Companion via project-references (`tsconfig.json` verwijst naar `apps/companion`) en emitteert `dist/*` — dat is **niet** de userscript-bundle; de bundle komt uitsluitend uit `scripts/build.mjs`.

**Metadata-blok** (`build.mjs:22-37`, overgenomen in het gebouwde artefact): `@name`, `@namespace`, `@version` (geïnjecteerd uit het Companion-manifest, `build.mjs:20`), `@description`, `@author`, `@match https://www.torn.com/*`, `@run-at document-end`, vijf `@grant`s (`GM_xmlhttpRequest`, `GM_getValue`, `GM_setValue`, `GM_deleteValue`, `GM_registerMenuCommand`), `@connect *`, `@noframes`. **Niet aanwezig: `@updateURL` en `@downloadURL`** (repo-brede grep: nul hits) — zie fix F1. Ook afwezig: `@icon`, `@license`, `@supportURL`, `@require`. De `@match` dekt alleen `www.torn.com` — kaal `torn.com` matcht nooit. `@connect *` is breder dan nodig (code post uitsluitend naar de geconfigureerde origin, `api.ts:26,40` via `normalizeApiBase`), maar noodzakelijk omdat instances op willekeurige self-hosted hosts draaien; zie §8.3.

### 3.2 DOM-integratie met Torn.com

**Geïmplementeerd, defensief — maar live markup is nooit geverifieerd** (`docs/COMPANION-LIVE-TEST.md:3-7` verklaart de handmatige live-validatie expliciet nog openstaand; release-notes claimen een fixture-E2E die niet in de repo staat, zie D6 in §3.13).

- **Paginadetectie** (`parsers.ts:39-45`): `pathname` eindigt op `/imarket.php`, `/itemmarket.php` of `/item.php` → itemMarket; `/bazaar.php` → bazaar; `/trade.php` → trade; anders `null`. Extensieloze/hash-router-paden (bv. `/itemmarket`) worden gemist.
- **Item-identiteit uit meerdere signalen** (`parsers.ts:47-51,128-152`): `a[href]`-regexes (`item|type=`, `/item/N`, `#/type=`), `[data-item-id]`-attributen, en hash/search-params (`extractItemIdFromParams`). Dedupe per (row, itemId) voorkomt dubbeltelling als een rij zowel link als icoon bevat (`parsers.ts:131-143`).
- **Hoeveelheden** (`parsers.ts:93-126`): inputs tellen alleen mee als `name/id/placeholder/aria-label` op `qty|quantity|amount|count|stock` matcht — een ongelabelde input is in een bazaarrij meestal de *prijs*-editor en wordt bewust genegeerd (review M1, getest `parsers.test.ts:106`). Anders rijtekst-patronen (`xN`, `N in stock`, `qty: N`). Onparseerbare rijen worden geteld als `skippedLines` en in de UI getoond — nooit geraden als 1.
- **Trade-zijden** (`parsers.ts:172-205`): heading-regexes ("your items/offer" vs. "their items/other player") over de binnenste headings; overlap tussen beide zijden → item gaat naar **geen** van beide zijden maar naar `unlabeled` (review M2, `parsers.ts:243-259`). Zonder headings: alles `unlabeled`. Eigendom wordt nooit geraden.
- **Injectiepunt** (`panel.ts:132-172`): `div#ts-companion-host` met **closed** shadow DOM, aangehecht aan `document.documentElement` (buiten Torn's body-content), `position:fixed; inset:0; pointer-events:none` op de host; het paneel zelf is `pointer-events:auto`, vast rechts-onder. Dubbele bootstrap wordt bewaakt via `getElementById`-check (`main.ts:126`).
- **MutationObserver/SPA** (`main.ts:156-160`): observer op `document.body` (`childList+subtree`), 400 ms debounce, `hashchange`/`popstate`-listeners, in-flight-guard met `dirtyDuringFlight`-herscheduling, en een inhouds-`pageSignature` (`parsers.ts:269-280`) die onveranderde parses van een refetch vrijwaart. **Beperkingen:** geen `pushState`-hook (SPA-padoptimalisatie leunt volledig op DOM-mutaties), observer observeert geen `characterData`/`attributes` (pure tekstupdates triggeren geen refresh), elke mutatiebatch scant het hele document opnieuw (CPU-kosten, geen netwerk), observer wordt nooit `disconnect()`ed (geen teardown — aanvaardbaar voor een userscript met paginaleving, maar relevant voor Core-lifecycle in 2.15.0).
- **Foutafhandeling**: selectors falen stil naar `[]/null` (`dom.ts:19-51`), `parsePage` vangt alles en retourneert een lege basis (`parsers.ts:263-265`), API-fouten zijn getypeerd (`api.ts:15-23`).
- **Bevindingen (F5)**: (a) `lastSignature` wordt vóór de fetch vastgelegd (`main.ts:52`); bij fetch-fout blijft de handtekening staan, waardoor identieke latere mutaties vroegtijdig retourneren en het paneel op de error blijft hangen tot navigatie of handmatige force-refresh. (b) `document.body` wordt ongelabeld gederefereerd in theme-resolutie (`main.ts:28`) en als observer-target (`main.ts:157`) — bij `@run-at document-end` normaal veilig, maar een null-body doodt de hele bootstrap (geen try/catch rond `bootstrap()`-body).

### 3.3 UI-componenten en injectiepunten

**Geïmplementeerd.** Eén zwevend paneel (`panel.ts:16-89` CSS in shadow-`<style>`; thema's graphite/paper/ink via `data-theme`, auto-resolutie uit Torn's `light`-class of `prefers-color-scheme`, `main.ts:26-31`):

- Inklapbare header met ⚙-settingsknop en collapse-toggle (`panel.ts:145-166`). **Inklapstaat wordt niet gepersisteerd** (alleen in-memory `collapsed`-vlag, `panel.ts:129,182-184`) — elke volledige pagina­herlaad reset het paneel naar open. Dit is een concreet gat t.o.v. de 2.15.0-eis "persistent maar inklapbaar dashboard".
- States: loading / message / error (`panel.ts:196-208`).
- Settingsformulier: TornScope-URL, pairing-token (`type=password`, `panel.ts:225`), thema-select, Save + Test connection (`panel.ts:210-255`). Test = dummy `fetchItemContexts([1])` (`main.ts:113-123`).
- Item-kaarten (max 12, of 1 bij single-item-focus) met score/confidence/liquidity-chips, prijsrijen en de **enige schrijfactie**: "+ Add to TornScope watchlist" (`panel.ts:257-322`). Trade-receipt-tabellen per zijde met totalen (`panel.ts:324-377`), bazaar-tabel met totalen (`panel.ts:379-413`).
- Alle server-strings via `textContent` — grep bevestigt **nul** `innerHTML`/`eval`/`document.write` in `src/`. Itemnamen zijn onvertrouwde invoer en zo behandeld.
- `panel.mount()` is dode code (geen aanroeper). Het paneel mount op **elke** `torn.com/*`-pagina; niet-doelpagina's tonen alleen de hint "open an item-market, bazaar, or trade page…" (`main.ts:42-45`). Er is geen navigatie tussen modules, geen modulairstate en geen eventbus — de huidige structuur is één procedurele `refresh()`-flow in `main.ts`.

### 3.4 Tokencreatie, pairing en authenticatie

**Geïmplementeerd; pairing is handmatig plakken, er is geen handshake/code-exchange.**

- **Creatie** (`apps/api/src/services/companion.ts:79-109`): `tsc_` + 32 random bytes base64url (256-bit, `randomBytes`, regel 98). Alleen `hashToken(token)` (SHA-256 hex, zelfde helper als browsersessies, `apps/api/src/auth.ts:36-38`) wordt opgeslagen; plaintextkeert **exact eenmaal** terug in de creatieresponse (regel 108). Max **10 actieve** tokens per gebruiker (regel 43, 90-97); demo-profiel geblokkeerd (regel 86-88, plus bestaande demo-mutatieguard). Optionele `expiresInDays` (1–365, `packages/shared/src/companion.ts:42`); weggelaten = `expiresAt=null` → **token verloopt standaard nooit** (bewuste keuze, revoke is het beëindigingsmechanisme). Creatie-rate-limit: 10/10 min/user (`routes.ts:881`).
- **Scopes**: `["context:read", "watchlist:write"]` (`packages/shared/src/companion.ts:27-31`). **Elke uitgegeven token krijgt beide** — het create-schema (`label?`, `expiresInDays?`, strict) en de UI bieden geen scope-keuze. Enforcement is echt (`assertCompanionScope`, `companion.ts:165-169`; read-only token in tests krijgt 403 op watchlist-add, `companion.test.ts:287-294`), maar uitgifte-granulariteit is vast. Gevolg voor 2.15.x: er is vandaag geen manier om een strikt read-only token uit te geven dat géén watchlist-writes kan doen — relevant vóór bredere modules (HUD/notificaties) worden toegevoegd.
- **Authenticatie** (`routes.ts:170-232`, preHandler): context/watchlist-paden branchén vóór sessieresolutie; **Bearer-only** — sessie-cookie alleen → 403 (getest, `companion.test.ts:262-276`). Bearer op management- of niet-Companion-routes wordt genegeerd (token kan nooit als sessie-substituut dienen; getest `:310-332`). Geen `assertSameOrigin` op het tokenpad (gedocumenteerde rationale: custom header ≠ ambient authority, `routes.ts:172-177`). Lookup via unieke `tokenHash`-index; revoked/verlopen → generieke `null` (geen oracle); `lastUsedAt`-touch max ~1×/min/token in-process (`companion.ts:152-161`).
- **Herroeping** (`companion.ts:122-130`): zet `revokedAt`; idempotent voor de eigenaar; vreemde id → 404 (geen existence-oracle). Direct effectief (per-request DB-check).
- **Killswitch**: `COMPANION_ENABLED=false` (`apps/api/src/env.ts:125-127`) laat alle 7 routes 404 antwoorden, per request gecontroleerd (getest `companion.test.ts:334-354`).
- **Ontbrekend**: token-rotatie/update-endpoint, rename na creatie, auditlog van create/revoke, IP/user-agent-metadata, per-token scope-keuze. Rate limiting is in-process in-memory (`apps/api/src/ratelimit.ts`) — reset bij herstart, niet gedeeld tussen replicas (voldoende voor de huidige single-node-aanname; zie risicoregister R10).

### 3.5 API-endpoints en database-entiteiten

**Geïmplementeerd — exact 7 routes** (`apps/api/src/routes.ts:874-921`):

| Methode | Pad | Auth | Scope | Rate limit | Handler |
|---|---|---|---|---|---|
| GET | `/api/companion/tokens` | Sessie (same-origin) | n/a (beheer) | globaal 300/min | routes:874-877 |
| POST | `/api/companion/tokens` | Sessie | n/a | 10/10 min/user + globaal | routes:879-886 |
| DELETE | `/api/companion/tokens/:id` | Sessie | n/a | globaal | routes:888-893 |
| POST | `/api/companion/context/items` | Bearer-only | `context:read` | 60/min/IP pre-auth + 120/min/token | routes:895-900 |
| POST | `/api/companion/context/trade` | Bearer-only | `context:read` | idem | routes:902-907 |
| POST | `/api/companion/context/bazaar` | Bearer-only | `context:read` | idem | routes:909-914 |
| POST | `/api/companion/watchlist` | Bearer-only | `watchlist:write` | idem | routes:916-921 |

Contracten (`packages/shared/src/companion.ts`, strikt Zod, `.strict()`, ≤100 regels/ids, positieve int32-bounds): `context/items {itemIds[1..100]}` → volledige Deal Finder-evaluatie per item (prijs, 30d-mediaan-referentie, afwijking, theoretisch netto na gelabelde fee-preset, Opportunity Score **alleen** als de harde datagates slagen, beide confidences, actieve price targets, watchlist-status). `context/trade {own?|counterparty?|unlabeled?}` → per-zijde marktwaarde/aankoopwaarde/geschat netto + volledigheidsvlaggen + `feeBps` (item-market preset). `context/bazaar {stock[1..100]}` → voorraadwaardering tegen **bekende** historische kostenbasis (gecapt op geregistreerde positiehoeveelheid; excess = onbekend, nooit huidige prijs gesubstitueerd) + bazaar-fee-preset (0 bps) schattingen. `watchlist {itemId}` → `{itemId, onWatchlist, reactivated}`; actieve dupe → 409.

**Database**: migratie **40** is geverifieerd — van de 40 migratiemappen is de laatste `20261212171745_companion_tokens` (additief, één tabel). Tabel `CompanionToken`: `id TEXT PK`, `userId TEXT FK→User ON DELETE CASCADE`, `label TEXT NULL`, `tokenHash TEXT NOT NULL UNIQUE`, `scopes JSONB NOT NULL`, `createdAt`, `lastUsedAt`, `expiresAt`, `revokedAt` (TIMESTAMP(3)), index op `userId`. Prisma-mirror: `packages/database/prisma/schema.prisma:204-222`. Omdat `scopes` JSON is, kan de scope-taxonomie in 2.15.0 worden uitgebreid **zonder migratie** (alleen de allowlist in `packages/shared/src/companion.ts:27` wijzigt; `sanitizeScopes` filtert onbekende scopes al weg, `companion.ts:49-53`).

Geen andere Companion-routes bestaan. Er is geen GET/PUT op tokens buiten list/create/delete, geen pairing-handshake en geen websocket/SSE (grep in api/companion/worker: schoon).

### 3.6 Communicatie userscript ↔ TornScope-API

**Geïmplementeerd: POST-contract; refresh is DOM-mutatie-gedreven, géén polling of realtime.** Client: `apps/companion/src/api.ts` — uitsluitend `GM_xmlhttpRequest`, `Authorization: Bearer` naar de geconfigureerde origin, 15 s timeout, 256 KB bodylimit server-side (`apps/api/src/server.ts:44`). Foutmapping: 401/403→`unauthorized`, 404→`disabled`, overig→`server`, netwerk/timeout→`network` (alleen 403 is unit-getest). Refresh-model: MutationObserver + hash/popstate, 400 ms debounce, page-signature-dedupe, in-flight-guard (`main.ts:38-107`). Er is **geen timer-gebaseerde polling en geen WebSocket/SSE** — een bewuste eigenschap die 2.15.x moet behouden (zie §6.4): `GM_xmlhttpRequest` kan geen WS openen en polling tegen de token-bucket (120/min/token) moet expliciet begrensd blijven.

Wire-hygiëne die al bewezen is: parser-`name`-velden worden aan de wire-boundary gestript (`api.ts:85-92`; een smoke-test vond dat `name` meezenden 400 gaf) — getest in `apps/companion/tests/api.test.ts:31,48`.

### 3.7 Settings-integratie

**API-zijde geïmplementeerd** (zie §3.4/3.5). **Web-zijde gedeeltelijk**: `CompanionSettings.svelte` (186 regels) hangt onderaan de Settings-tab `?tab=api` ("API & Data", `apps/web/src/routes/settings/+page.svelte:690`, na Privacy/Your-data, vóór Danger zone) — er is **geen** dedicated tab "Settings → Trading Companion" zoals de docs op drie plaatsen claimen (D2). Tabs zijn `general|appearance|notifications|api|devices|advanced` (`settings/+page.svelte:201-208`).

Wat de gebruiker vandaag kan: tokenlijst (label, revoked-badge, created/last-used relatief, scopes — **expiry wordt niet getoond** ondanks dat DTO/service het meedragen), creatie met label (max 60) + expiry-select (Never/30/90/365d) + max-10-UI-gate, plaintext-eenmalig in een `<code>`-blok (niet gemaskeerd, geen auto-clear-timer) met Copy-knop (`navigator.clipboard`; falen valt stil terug op handmatige selectie), revoke in 2 stappen (Confirm/Cancel), install-link als relatieve URL `/companion/tornscope-companion.user.js` (token zit er bewust **niet** in), disabled-melding bij 404. Geen rename/edit, geen her-kopiëren van bestaande tokens (by design).

Userscript-zijde: settings (`apiBase`, `token`, `theme`) leven alleen in GM-storage (`gm.ts:97-131`, sleutels `ts_companion_api_base/token/theme`); `normalizeApiBase` retourneert de origin en accepteert `http:` én `https:` (`gm.ts:121-131`). Theme-resolutie: `paper`/`ink`/`graphite` expliciet, anders `auto` uit Torn-light-class/`prefers-color-scheme` (`main.ts:26-31`).

### 3.8 Build-, release- en distributieproces

**Gedeeltelijk — het Docker-pad werkt; het root/CI-pad bouwt de bundle niet (F2).**

- Bundle: esbuild `bundle:true, format:iife, target:es2020`, banner met metadata, output `apps/web/static/companion/tornscope-companion.user.js` (~39 KB, niet-geminificeerd — leesbaar artefact, `build.mjs:42-51`). Beide output-locaties (`dist/`, `apps/web/static/companion/`) zijn gitignored en worden **niet** gecommit; het artefact ontstaat alleen tijdens builds.
- Docker (werkend pad): `docker/web.Dockerfile:11-12` installeert gefilterde deps, `:26-31` kopieert bron en draait `shared build && companion build && web build` vóór de web-build. De web-image serveert het bestand statisch op `/companion/tornscope-companion.user.js`; de install-link in Settings wijst ernaartoe. Geen custom route/handler in `apps/web/src` nodig (SvelteKit static).
- Root/CI: `package.json:21` `"build": "tsc -b && pnpm --filter @tornscope/web build"` — `tsc -b` emitteert alleen `dist/*`; de esbuild-bundlestap wordt nooit aangeroepen. Hetzelfde geldt voor `pnpm dev`. CI (`ci.yml`) draait `pnpm build` zonder companion-assertie; alleen de docker-job oefent het pad indirect, en `scripts/ci/docker-smoke-test.sh` bevat **geen** companion/`user.js`-probe. Lokale non-Docker-dev serveert daarom een stale of ontbrekende userscript tot men handmatig `pnpm --filter @tornscope/companion build` draait.
- Release: `scripts/version-check.mjs:37` bewaakt versie-coherentie inclusief `apps/companion`; `publish-images.yml` publiceert de web-image (dus de bundle) op `v*`-tags; `create-github-release.yml` publiceert alleen notes — geen los `.user.js`-asset op GitHub Releases.

### 3.9 Updatemechanisme

**Niet geïmplementeerd (F1).** Geen `@updateURL`/`@downloadURL` in de banner of elders in de repo. Managers *kunnen* de install-URL als fallback-updatebron gebruiken, maar niets in code garandeert dat en het is nergens getest. `docs/COMPANION-INSTALL.md:22-25` claimt desalniettemin "Updates arrive automatically through the manager's normal update check" — een doc-overclaim tot F1 bewezen is. Versiecoherentie steunt op `version-check.mjs` + manifest-injectie (`build.mjs:20`).

### 3.10 Browsercompatibiliteit: Tampermonkey en Greasemonkey

**Gedeeltelijk (F3).** Gebruikte GM-API's (`gm.ts:10-26`): `GM_getValue`, `GM_setValue`, `GM_deleteValue`, `GM_registerMenuCommand`, `GM_xmlhttpRequest` — exact de vijf grants. Alle call-sites zijn bewaakt (`typeof`-check + try/catch, `gm.ts:30-91`); menucommando's: settings + refresh (`main.ts:150-154`).

Kritieke asymmetrie: er is **alleen de legacy synchrone globale API** (`GM_getValue(): T` synchroon gedeclareerd). Nergens een moderne `GM.getValue`/`GM.setValue`/`GM.xmlHttpRequest`-Promise-fallback (grep: nul hits). Tampermonkey en Violentmonkey leveren beide API-vormen en werken dus met de legacy-globals. Greasemonkey ≥ 4 gebruikt daarentegen de `GM.*`-namespace met Promises; de legacy-globals ontbreken daar grotendeels, waardoor `GM_xmlhttpRequest` onbeschikbaar is en de kernfunctionaliteit faalt (de code degradeert dan netjes naar een foutmelding via `gm.ts:86-89`, en settings vallen terug op de in-memory `Map` — die in een echte manager-loze pagina de token alsnog in JS-geheugen zou houden, in tegenstrijd met de eigen discipline in `gm.ts:4-7`; in de praktijk zonder manager werkt er toch niets). De Greasemonkey-claim in `docs/COMPANION-INSTALL.md:11-12` en `CompanionSettings.svelte:129` is daarmee **ongeverifieerd tegenover huidige managers**.

Overig: `gmDeleteValue` heeft geen aanroeper (token wissen kan alleen via leeg opslaan, `panel.ts:239-241` → `gm.ts:115-119`); de script draait in de manager-sandbox zonder page-context-injectie (geen `unsafeWindow`, grep: nul); UI-CSS is een inline `<style>` in de shadow root in plaats van `GM_addStyle` — of Torn's CSP dat verdraagt is niet in-repo getest (alleen de handmatige live-checklist dekt het).

### 3.11 Unit-, integratie- en browser-tests

**Gedeeltelijk: unit-tests sterk, browser/manager-tests afwezig (F4).** Runner: root-vitest (`environment:"node"`, include `apps/*/tests/**` + `packages/*/tests/**`); CI draait `pnpm test` met verplichte TEST_DATABASE_URL-guard. Totaal 210 testbestanden in de repo (alleen geteld, niet gedraaid in deze audit).

Companion-rakende tests (4 bestanden):

| Bestand | Dekking |
|---|---|
| `apps/api/tests/companion.test.ts` (388 regels, DB-gated) | Hash-eenmalig (`:103`), expiry-verloop (`:116`), revoke/idempotent/vreemde-404 (`:124`), items-honesty (`:136`), trade-gescheiden-cijfers (`:171`), unlabeled-trade (`:199`), bazaar-cost-cap (`:210`), watchlist create/409/reactivate (`:234`), HTTP missing-token + sessie-cookie-afwijzing (`:248`), Bearer≠niet-companion (`:310`), `COMPANION_ENABLED=false`→404 (`:334`), sessiebeheer (`:356`) |
| `apps/companion/tests/parsers.test.ts` (195 regels, 15 tests) | Paginadetectie, item-id-extractie, imarket/bazaar-parsing, hoeveelheidseerlijkheid (prijs-editor genegeerd `:106`), trade-zijdtoekenning/overlap/unlabeled (`:127-181`), signature (`:187`) — via handgemaakte `fake-dom.ts` (135 regels), **geen echte DOM** |
| `apps/companion/tests/api.test.ts` (64 regels) | Wire-format stript namen (`:31,48`); 403→typed error zonder tokenlek (`:57`) |
| `apps/companion/tests/format-gm.test.ts` (45 regels) | Null→`unavailable` nooit `$0` (`:7`), geld-formatting, hoeveelheidparsing, settings-normalisatie/round-trip via mock-GM-storage (`:35`) |

Afwezigheden: géén tests voor `main.ts` (bootstrap/observer/theme), `panel.ts`-rendering, `GM_xmlhttpRequest`-foutpaden (behalve 403), menucommando's, `build.mjs`-banner/versie, of enig echt browser-/manager-gedrag. Geen jsdom/happy-dom/Playwright/Puppeteer-dependency in root/web/companion-manifests; `scripts/ui-visual-check.mjs` is een dev-tool (niet-CI) voor TornScope-webpagina's, niet voor Torn/Companion. `apps/web/tests/` heeft **nul** companion-hits — `CompanionSettings.svelte` heeft geen componenttest. De fake-DOM (parser-throwt op unsupported selectors, `fake-dom.ts:38`) wijkt bewust af van productie-`dom.ts` (stil `[]/null`): parserwijzigingen kunnen in tests anders falen dan in de browser. De release-notes-claim "browser fixture E2E 38/38 … in a real browser" (`RELEASE-NOTES-2.14.3.md:67`) heeft **geen gecommitte harness** ter onderbouwing (D6).

### 3.12 Beveiligingsmaatregelen en privacygrenzen

**Geïmplementeerd op de kern; restpunten in §8.** Token: 256-bit random, SHA-256 alleen-opslag, plaintext eenmaal, max-10, optionele expiry, directe herroeping, scoped enforcement, Bearer-only contextoppervlak, sessie-cookie weigering op tokenpaden, demo-tokenblokkade, `COMPANION_ENABLED`-killswitch (404 op beide oppervlakken). Transport: token alleen als `Authorization`-header naar de geconfigureerde origin; nooit naar Torn.com, nooit in cookies/localStorage van de pagina; GM-storage is onleesbaar voor Torn-page-scripts. Logging: `authorization` geredacteerd in pino-configs (`apps/api/src/env.ts:6-9`, `server.ts:23-26`), request-serializer stript querystrings, Companion-service heeft nul logger-calls, rate-limit-deny logs alleen bucketnaam. Input: Zod `.strict()`, ≤100 regels, 256 KB bodylimit, helmet met `no-referrer`, `cache-control: private,no-store` op `/api/*`, foutenvelope zonder interne details (5xx alleen correlation-id). CORS: browser-calls vanaf torn.com zijn CORS-geblokkeerd; het userscriptpad werkt omdat `GM_xmlhttpRequest` page-CORS omzeilt — de beveiliging rust op Bearer-geheimhouding, niet op Origin (gedocumenteerd, `routes.ts:170-177`).

Privacygrenzen die gelden: het userscript leest alleen Torn-paginastructuur (identity/quantity), stuurt geen Torn-pagina-inhoud naar derden, voert geen kliks/trades uit en bevat geen Torn-API-key. Demo-asymmetrie (gedocumenteerd): een eenmaal uitgegeven token handelt op het echte profiel van de eigenaar, ook als diens browsersessie toevallig in demo-view zit; de synthetische demo-identiteit zelf kan nooit tokens bezitten.

### 3.13 Doc-vs-code-discrepanties (gevonden, niet verzonnen)

| # | Discrepantie | Bewijs |
|---|---|---|
| D1 | README (257 regels), `docs/README.md`-index en `SECURITY.md` vermelden de Companion **nergens** (grep: 0 hits); SECURITY.md-supported-versions noemt nog `v0.1.0-beta.x` | `grep -i companion README.md docs/README.md SECURITY.md` → leeg |
| D2 | Docs zeggen "Settings → Trading Companion" (3 plaatsen); code heeft geen tab — sectie onderaan `?tab=api` | `docs/COMPANION-INSTALL.md:29`, `COMPANION-LIVE-TEST.md:19`, `TRADING-COMPANION.md:21` vs `settings/+page.svelte:201-208,690` |
| D3 | `TRADING-COMPANION.md:103-105` claimt dat UI + installgids voor http-risico waarschuwen; de web-UI bevat geen "https"-string en het userscript accepteert `http:` | `CompanionSettings.svelte` grep "https" = 0; `gm.ts:126` |
| D4 | "Users die nooit installeren zien geen verandering" klopt niet voor de Settings-UI: het creatieformulier rendert altijd (`settings/+page.svelte:690`) | `TRADING-COMPANION.md:23-25` vs code |
| D5 | `TRADING-COMPANION.md` §4 documenteert alleen `POST {label?}`; `expiresInDays` (schema + UI) ontbreekt daar en in INSTALL stap 3 | `TRADING-COMPANION.md:126` vs `shared/companion.ts:42`, `CompanionSettings.svelte:111-116` |
| D6 | Release-notes claimen browser-fixture-E2E 38/38 "in a real browser"; geen harness gecommit; LIVE-TEST-doc verklaart live-validatie nog openstaand | `RELEASE-NOTES-2.14.3.md:67,76-77` vs repo-inventaris (§3.11) |
| D7 | Install-doc belooft automatische manager-updates; geen update-URL's in metadata | `COMPANION-INSTALL.md:22-25` vs `build.mjs:22-37` (→ F1) |

### 3.14 Samenvatting Fase A per onderzoeksitem

| # | Item | Status |
|---|---|---|
| 1 | Userscript-structuur/entrypoints | **Geïmplementeerd** (plat, 7 modules, 1 entrypoint) |
| 2 | DOM-integratie Torn.com | **Geïmplementeerd** defensief; live-markup ongevalideerd; 2 codebevindingen (F5) |
| 3 | UI-componenten/injectiepunten | **Geïmplementeerd** (1 paneel); persistentie van UI-staat **niet** |
| 4 | Tokencreatie/pairing/authenticatie | **Geïmplementeerd** (handmatig plakken); scope-keuze/per-token-granulariteit **niet** |
| 5 | API-endpoints/DB-entiteiten | **Geïmplementeerd** (7 routes, 1 tabel, migratie 40) |
| 6 | Communicatie userscript↔API | **Geïmplementeerd** POST-contract; WebSocket/SSE/timer-polling **niet** (bewust) |
| 7 | Settings-integratie | **Gedeeltelijk** (API volledig; web-sectie zonder tab/expiry-list/https-waarschuwing/masking) |
| 8 | Build/release/distributie | **Gedeeltelijk** (Docker-pad werkt; root/CI-pad bouwt bundle niet — F2) |
| 9 | Updatemechanisme | **Niet geïmplementeerd** expliciet (F1) |
| 10 | Tampermonkey/Greasemonkey-compat | **Gedeeltelijk** (legacy GM\* werkt in TM/VM; GM4 onbewezen — F3) |
| 11 | Tests | **Gedeeltelijk** (unit/integratie sterk; browser/manager/web-component **niet** — F4) |
| 12 | Beveiliging/privacy | **Geïmplementeerd** kern; restpunten F6 + §8.2 |

---

## 4. Herbruikbare componenten

Alles hieronder is direct inzetbaar voor 2.15.x zonder herschrijven:

**Userscript-zijde**
- `gm.ts` GM-bridge met bewaakte fallbacks en GM-storage-discipline (§3.10) — uitbreiden met moderne `GM.*`-adapter is de enige wijziging die F3 vraagt; de bestaande interface (`loadSettings/saveSettings/normalizeApiBase`) blijft het contract.
- `api.ts` typed-error client + wire-stripping (§3.6) — generaliseerbaar naar extra endpoints zonder patroonwijziging.
- `dom.ts`/`parsers.ts` defensieve parser-discipline (meerdere identiteitssignalen, `unlabeled`-fallback, skipped-counting, signature-dedupe) — het patroon voor elke nieuwe pagina-parser in 2.15.x.
- `panel.ts` closed-shadow-DOM + `textContent`-only rendering + graphite/paper/ink-thema's (`data-theme`) — direct herbruikbaar als shell voor modules; CSS-variabelen zijn al thematiseerbaar.
- `format.ts` display-only formatting met null-eerlijkheid.
- Menucommando-registratiepatroon (`main.ts:150-154`).

**Contracten & server**
- `packages/shared/src/companion.ts` — strikte Zod-contracten als patroon voor elke nieuwe DTO; scope-allowlist is het enige uitbreidingspunt voor nieuwe scopes (JSON-kolom, geen migratie).
- `services/companion.ts` — token-lifecycle + batched context-loader als patroon voor nieuwe aggregated endpoints (load-facts → shared summarizer/calculator → DTO).
- Bestaande datadiensten als aggregatiebronnen: `getToday` (SWR-cache 30 s TTL, refetch-minimum 15 s, single-flight; `services/today.ts:48-99`), `getEnergySummary`, `getTravelSummary/History`, `getFactionOverview/Members/Chains/Ocs/Ledger`, `getOpportunities/getItemAnalysis`, `listWatchlist/listPriceTargets/createPriceTarget`, `getItemIntelligence/getItemPriceHistory` (§5 per module).
- Worker-sync (§5): catalogus+prijssnapshots dagelijks uit één payload, bars 300 s, travel-logs 600 s, events 300 s, attacks 1800 s, faction 3600 s basic 21600 s, chains/OC historisch.
- Web: `CompanionSettings.svelte`-patroon (list/create-once/revoke-2step/disabled-state), `LiveStatusStrip`/`ResourceBars`/`HeadsUp`/`TimerLedger`-componenttaal (`apps/web/src/lib/components/editorial/`), notificatie-engine + push (`services/notifications.ts`, worker `notifications/engine.ts` met dedupe/retries/stale-guards) en alert-engine met trigger-configuratie (`apps/worker/src/alerts/engine.ts`).

**Niet herbruikbaar zonder werk:** er is geen module-registry, geen eventbus, geen gepersisteerde UI-staat, geen browser-testharness en geen updatekanaal — die vier zijn precies de 2.15.0-kernlevering (§6, §10).

## 5. Productmogelijkheden per module (Fase B)

Beoordeling per module op: databronnen (wat de server al heeft), bestaande API-ondersteuning, nieuwe API-vereisten, Torn-API-limieten (100/min/user, 1000/min/IP; worker-limiter 700 ms spacing ≈ 85/min **per proces**, `packages/torn-api/src/rate-limiter.ts` — Companion mag Torn nooit direct aanroepen, dus limiet-impact loopt altijd via bestaande servercaching), DOM-afhankelijkheid, complexiteit en risico. Versheidsniveaus zijn expliciet gemaakt omdat "live" in HUD-context anders snel een belofte wordt die de data niet kan waarmaken.

### 5.1 Companion Core (B1)

| Aspect | Bevinding |
|---|---|
| Databronnen | N.v.t. (infrastructuur). Bron van waarheid voor voorkeuren: GM-storage (client) — serveropslag is een latere optie (§6.3). |
| Bestaande ondersteuning | Paneel-shell, thema's, settingsformulier, menucommando's, signature-dedupe en in-flight-guard bestaan (§3.3). **Ontbreekt:** module registry, lifecycle/teardown, eventbus, gepersisteerde collapsed-/layout-staat, multi-module-navigatie. |
| Nieuwe API | Geen vereist voor 2.15.0. Optioneel later: voorkeuren-sync (nieuwe tabel — bewust uitgesteld, §6.3). |
| Torn-limieten | Geen (geen Torn-calls). |
| DOM-afhankelijkheid | Observer-basispad bestaat; Core moet `pushState`-detectie + `characterData`-beslissing en document-brede scans inkapselen (F5 + §3.2). Versie 2.14.3 scant bij elke mutatie het hele document — een module-lifecycle moet parsers alleen laten draaien op hun eigen pagina-kinds. |
| Complexiteit / risico | **Laag-middel.** Risico = regressie in het werkende refreshpad; daarom behavior-preserving refactor (§6.2). |

### 5.2 Player HUD (B2: energy/nerve/happy/life, chain, travel, cooldowns, events/berichten)

| Aspect | Bevinding |
|---|---|
| Databronnen | **Energy/happy**: `BarsSnapshot` (worker `syncBars` 300 s, `handlers.ts:305-317`; tabel bewaart alleen energy/happy, `schema.prisma:396-409`). **Nerve/life**: Torn-client vraagt ze (`endpoints.ts:145-160`) maar ze worden **niet gepersisteerd** — alleen live in de Today-payload met regen-wiskunde (`full_time`, increment/interval; `services/today.ts:510-530` assembleBars/assembleCooldowns). **Cooldowns** (drug/medical/booster): Torn levert *seconden resterend*, geen timestamps (`endpoints.ts:173-180`) — ready-at moet server-side worden afgeleid, zoals Today al doet. **Chain**: `bars.chain` is een loos schema-veld; er is geen live chain-feed (`syncChains` 21600 s = historisch). **Travel live**: Today `assembleTravel` (`today.ts:596+`) uit `UserTravelSchema` (destination/departed/arrival/time_left). **Events**: `syncEvents` 300 s-cadans met `UserEventSchema`; berichten als zodanig hebben geen eigen gesynchroniseerde tabel (events ≠ inbox). |
| Bestaande API | `GET /api/today` (sessie) bevat alles live; `GET /api/energy/summary` historisch. Token-paden bestaan hiervoor **niet**. |
| Nieuwe API | Eén geaggregeerd, token-gescreped endpoint (bv. `POST /api/companion/player/state`, scope `player:read`) dat: (1) bars/cooldowns/travel levert uit de Today-SWR-cache (30 s TTL / 15 s refetch-minimum, single-flight — dus gedeeld met de webapp, geen extra Torn-calls), (2) energy/happy verrijkt met de laatste `BarsSnapshot` als die verser is, (3) een expliciete `asOf`/`stale`-markering meestuurt. Client pollt begrensd (zie §6.4). |
| Torn-limieten | Geen toename mits cache-first: Today-refresh is al single-flight per gebruiker. Zonder cache-discipline zou HUD-polling de gevaarlijkste consument worden — dit is de belangrijkste ontwerpconstraint van 2.15.1. |
| DOM-afhankelijkheid | Laag (HUD is paginaneutraal; geen Torn-DOM-parsing nodig behalve paginadetectie). |
| Complexiteit / risico | **Middel.** Grootste risico: onbewust "live" labelen van 300 s-oude snapshotdata. Mitigatie: verplichte versheidslabels per veld (nu/≤5 min verouderd), nerve expliciet als live-cache of "niet beschikbaar" — nooit geraden. Events/berichten in HUD: alleen teller/lijst uit gesynchroniseerde events; volledige inbox-uitlezing uit Torn is een aparte, zwaardere beslissing (buiten 2.15.1-scope houden). |

### 5.3 Market Intelligence (B3: Deal Finder, prijzen/historie, watchlists/targets, bazaar/trade-analyse, Item Intelligence op itempagina's)

| Aspect | Bevinding |
|---|---|
| Databronnen | Volwassenste domein: `TornItemCatalog` (dagelijks, `syncTornCatalog`), `TornItemPriceSnapshot` ≤1/item/dag uit dezelfde payload (`priceSnapshots.ts:109-142` — nul marginale Torn-calls), `TradingWatchlistItem`, `TradingPriceTarget`, `TradingPosition` (journal-costbasis), `SavedDeal`. Deal-economie: `summarizeDealObservations` + `calculateDeal` (shared). |
| Bestaande API | Context-endpoints (items/trade/bazaar) + watchlist-add via token; sessie: opportunities, item-analysis, item-intelligence, price-history, watchlist/targets-CRUD (`routes.ts:666-833`). |
| Nieuwe API | Breid context uit i.p.v. nieuwe endpoints waar mogelijk: (a) item-context verrijken met prijshistorie-reeks (dagelijkse snapshots — server-side al aanwezig via `getItemPriceHistory`) in een compacte vorm; (b) read-endpoints voor watchlist/targets onder token (scope-beslissing §6.3); (c) optioneel: top-opportunities widget-data op imarket-pagina's (hergebruik `getOpportunities`, begrensde respons). Schrijfacties uitbreiden (target aanmaken) alleen met expliciete nieuwe scope. |
| Torn-limieten | Geen: alles uit DB. Historische reeks is dagelijks — intraday-trendclaims zijn dus **niet** te onderbouwen en moeten als dag-trend gelabeld worden. |
| DOM-afhankelijkheid | Bestaand (itemMarket/bazaar/trade-parsers). Itempagina-uitbreiding (`/item.php` single-focus bestaat al) is de goedkoopste eerste stap; nieuwe pagina-kinds (bv. shop-/travel-pagina's) zijn apart parserwerk. |
| Complexiteit / risico | **Laag-middel.** Risico = scope-creep naar transactie-acties. Harde grens blijft: geen kliks op Torn-controls, geen trades/bazaar-acties (Fase E, §8.1). |

### 5.4 Travel Assistant (B4: reis-/landingstijden, buitenlandse prijzen, winstpotentieel, timers/notificaties)

| Aspect | Bevinding |
|---|---|
| Databronnen | **Live**: Today `assembleTravel` (bestemming, vertrek/aankomst, time_left) + worker-notificatie-engine kent al landing-pre-alerts (`engine.ts:974` `legacyTravelPreAlert`). **Historie**: `TravelEvent`/`TravelItemEvent`/`TravelTransition` uit gesynchroniseerde logs (600 s) — inclusief eigen buitenland-aankopen met eenheidskosten en geschatte/gerealiseerde waarde. **Buitenlandse winkelprijzen voor items die de gebruiker nooit kocht: niet aanwezig.** Er is geen foreign-shop-catalogussync in de worker. |
| Bestaande API | Sessie: `GET /api/travel/summary|history` (`routes.ts:571,577`); live in `/api/today`. Token-pad: geen. |
| Nieuwe API | `player:read`-aggregatie dekt live-timer. Voor **eigen-trip-historieprijzen** volstaat een token-endpoint over bestaande TravelItemEvent-data. Voor **volledige buitenlandse marktprijzen/winstpotentie** is eerst een spike nodig: Torn API-dekking voor travel-shop-prijzen is in deze codebase nergens geïmplementeerd (de torn-api-client bevat geen travel-shop-endpoint); dat zou nieuwe worker-sync + mogelijk migratie vereisen. Aanbeveling: 2.15.3 levert landingstimer + eigen-historiecontext; volledige foreign-price-catalogus is een expliciete follow-up-beslissing, geen impliciete belofte. |
| Torn-limieten | Live-timer via Today-cache: geen extra calls. Een eventuele foreign-shop-sync zou dag-cadans moeten volgen (dagelijkse catalogus) — nooit per-companion-polling. |
| DOM-afhankelijkheid | Middel: reis-pagina (`page.php?sid=travel`) heeft geen parser; een contextuele widget daar is nieuw parserwerk met onbekende Torn-markup-stabiliteit. Timer-only HUD-variant (B2) vermijdt dit aanvankelijk. |
| Complexiteit / risico | Timer: **laag**. Volledige buitenlandprijzen: **hoog/onzeker** (API-spike vereist; risico op onbeschikbare data). Winstpotentieel mag alleen uit eigen gedocumenteerde trips worden afgeleid en moet als zodanig gelabeld worden. |

### 5.5 Faction Intelligence (B5: status/leden, chain/war, OC-timers, beschikbaarheid/cooldowns)

| Aspect | Bevinding |
|---|---|
| Databronnen | `syncFaction` (3600 s: basic/members/balance/armory), `syncFactionBasic` (21600 s), `syncRankedWars` (21600 s), `syncChains` (21600 s, **historisch**), `syncOrganizedCrimes` (3600 s; `OrganizedCrime.readyAt/planningAt/executedAt`, `schema.prisma:981-1004`). Ledenbeschikbaarheid/cooldowns van *andere* leden worden door TornScope niet gesynchroniseerd (alleen eigen bars/cooldowns). |
| Bestaande API | Sessie: `/api/faction/overview|members|ranked-wars|chains|organized-crimes|ledger` (`routes.ts:504-536`). Token-pad: geen. |
| Nieuwe API | Token-endpoint(s) met scope `faction:read` die bestaande faction-services aggregeren (overview-snapshot, OC-readyAt-timers, chain-historie, war-status) met cache-leeftijdslabels. **Live huidige chain** vereist nieuwe Torn-polling (≤60 s) — bewuste limietbeslissing: aanbeveling is die níet in 2.15.3 te nemen; toon chain-historie + laatste bekende stand met timestamp. Als live-chain later komt: server-side gedeelde cache (max 1 call/60 s per faction), nooit per-companion-call. |
| Torn-limieten | Bestaande cadansen ongemoeid laten. Elke live-chain-variant consumeert budget van dezelfde 100/min/user-enveloppe en moet tegen de worker-limiter worden afgewogen. |
| DOM-afhankelijkheid | Middel: faction-pagina's (`factions.php`) zijn hash-routed SPA — detectie moet hash-tolerant zijn (huidige `detectPageKind` matcht alleen `.php`-paden, §3.2). Contextuele widget pas na parser-validatie. |
| Complexiteit / risico | Data-aggregatie: **middel**. Live chain/beschikbaarheid van leden: **hoog** (data bestaat niet of vereist nieuwe polling) — eerlijke labelling is de mitigerende maatregel, geen technische truc. |

### 5.6 Smart Notifications (B6: configureerbare triggers, regen, reis, markt, faction)

| Aspect | Bevinding |
|---|---|
| Databronnen | Server-side al rijk: notificatie-engine met producers (`energy_full`, `energy_near_full`, sync-degradatie, progression, cash/networth-bewegingen, daily/weekly summary; `apps/worker/src/notifications/producers.ts`), timer-evaluator met dedupe/occurrence-identiteit en stale-guards (`engine.ts:774+`), push-levering met retries, en een alert-engine met configureerbare triggers/kanalen (`apps/worker/src/alerts/engine.ts`, cooldown-ready-events). `NotificationPreference`-model bestaat. |
| Bestaande API | Sessie: `/api/notifications*`, history, VAPID, preferences (`routes.ts:1138-1221`). Token-pad: geen. Browser-`Notification`-API vanuit TornScope-web is een ander kanaal dan userscript-notificaties. |
| Nieuwe API | Companion heeft een leesbare gebeurtenissen-feed nodig: token-endpoint (scope `notify:read`, bv. "sinds timestamp X, max N, alleen types uit voorkeursset") dat de bestaande `NotificationEvent`-tabel uitleest. **Geen** nieuwe trigger-engine: triggers blijven server-side in worker-engine/alerts; de Companion toont en (via bestaande Notification-API in de browser) meldt alleen. Voorkeuren blijven primair in TornScope-web beheren (§7); companion-lokale mutes zijn client-only. |
| Torn-limieten | Geen (DB-read). Pollingintervallen en `since`-cursor zijn de begrenzing (§6.4). |
| DOM-afhankelijkheid | Laag (geen Torn-DOM nodig; browser-Notification-permissie is de interactie). |
| Complexiteit / risico | **Middel.** Risico's: meldingsmoeheid (dedupe bestaat server-side — hergebruik verplicht), permissie-prompts per browser, en UX-verwachting van realtime terwijl het polling is (label intervallen eerlijk). Energy/nerve-regen-meldingen kunnen óók client-side uit HUD-data worden afgeleid (geen serverevent nodig) — dat is een presentatiekeuze per trigger, geen tweede engine. |

## 6. Voorgestelde doelarchitectuur (Fase C)

### 6.1 Principes

1. **Eén userscript-bestand blijft de delivery-vorm** (zie §8.4 voor de analyse één-vs-meerdere-scripts). Modulariteit wordt *intern* afgedwongen (registry), niet via meerdere installs.
2. **Geen tweede backend, geen microservices.** Alle nieuwe endpoints landen in `apps/api`, alle datatoegang hergebruikt bestaande services; de worker-sync blijft ongewijzigd in cadans tenzij een fase expliciet anders beslist (§5.4/5.5-spikes).
3. **Het userscript rekent nooit met geld.** Parsers extraheren identiteit/hoeveelheid; de server berekent. Deze grens maakt elke module toetsbaar.
4. **Elke module is optioneel en crash-isolabel.** Een defecte parser of module mag nooit Torn.com of andere modules breken (defensive-catch per module, zoals `parsePage` dat nu per pagina doet).
5. **Versheid is data.** Elk veld dat uit caching komt draagt `asOf`-semantiek; de UI toont leeftijd i.p.v. "live" te claimen.

### 6.2 Componenten

```
apps/companion/src/
  main.ts            bootstrap (behouden + F5-fixes)
  core/
    registry.ts      ModuleRegistry: register(meta, init) / enable-disable / lifecycle (mount unmount)
    lifecycle.ts     PageObserver (pushState+hash+popstate+MutationObserver), debounce,
                     signature-dedupe, per-kind parser-dispatch, teardown
    events.ts        interne EventBus (pub/sub tussen modules; geen DOM-events nodig)
    settings.ts      schema-v2 in GM-storage (migratie van v1-sleutels, zie §6.3)
    api-client.ts    gegeneraliseerde api.ts ( typed errors, scope-aware helpers)
    gm-bridge.ts     gm.ts + moderne GM.*-adapter (F3) + unpair (GM_deleteValue eindelijk benut)
    notify.ts        companion-notificatiepresentatie (titel/body uit serverevents; browser-Notification)
  ui/
    shell.ts         paneel-shell (uit panel.ts): header, module-nav, collapse (gepersisteerd),
                     settings-view, connection-state
    widgets.ts       gedeelde UI-primitieven (rij, chip, kaart, tabel, leeg/fout-staat) uit panel.ts
    theme.ts         graphite/paper/ink + auto-resolutie (uit main.ts:26-31)
  parsers/           dom.ts + page-parsers per kind (itemMarket/bazaar/trade behouden;
                     travel/faction pas met eigen validatie in hun fase)
  modules/
    market.ts        bestaande item/trade/bazaar-contexts (geëxtraheerd uit main.ts-refreshflow)
    player-hud.ts    2.15.1
    travel.ts        2.15.3
    faction.ts       2.15.3
    notifications.ts 2.16.0 (feed-ui; triggers blijven server-side)
  format.ts          behouden
```

Modulecontract (ontwerp): `{ id, title, scope(s), pageKinds|Nowhere, init(ctx), onPage(ctx, parsed), render(ctx, data), destroy() }` waarbij `ctx` toegang geeft tot EventBus, api-client, settings en notify. De bestaande `refresh()`-flow wordt de `market`-module; `main.ts` wordt dunne bootstrap + lifecycle. Dit is een behavior-preserving extractie — de 2.14.3-tests voor parsers/api/gm blijven onveranderd groen als entreetoets.

Serverzijde (patroon, geen nieuwe diensten): nieuwe token-endpoints als dunne aggregatorenibling van `services/companion.ts`, die bestaande services aanroept (`getToday`-cache, faction-services, travel-services, `listWatchlist` e.a.) en hun output naar strikte shared-DTO's mapt. Scopes staan in de bestaande allowlist-vorm; `assertCompanionScope` blijft de enige enforcement.

### 6.3 Settings & scopes (ontwerpbeslissingen)

- **Client-voorkeuren** (module aan/uit, paneelpositie/-collapse, HUD-compactness, thema): GM-storage schema v2 met eenmalige migratie van de v1-sleutels (`ts_companion_api_base/token/theme` blijven de namen; nieuwe sleutels krijgen `ts_companion_v2_*`-prefix en een `schemaVersion`-veld). Cross-device sync van voorkeuren vereist serveropslag — bewust **uitgesteld** buiten 2.15.0 (voorkeuren zijn per-browser-installetiegedrag; een migratie volgt pas als er een concrete multi-device-behoefte is).
- **Scopes** (uitbreiding van de allowlist; JSON-kolom, geen migratie): behoud `context:read` + `watchlist:write` (backwards-compatibel voor bestaande tokens), voeg `player:read`, `faction:read`, `notify:read` toe in hun respectievelijke fasen en overweeg `trading:write` als opvolger die watchlist+targets dekt (server accepteert dan beide voor compat). Tokenaanmaak-UI krijgt een scope-keuze (minstens: read-only vs. huidig volledig), waarmee de huidige "elke token kan alles" beperking (§3.4) wordt opgeheven. Bestaande tokens behouden hun twee scopes tot ze worden vervangen.
- **Tokenhygiëne-verbeteringen** (klein, in 2.15.0 meenemen): expiry tonen in tokenlijst, `http:`-waarschuwing/afwijzing (F6), tokenpaneel-clear via het bestaande maar onbenutte `GM_deleteValue`, en (optioneel) redaction-paths `token`/`tokenHash` toevoegen aan pino-redaction (§3.12-restpunt).

### 6.4 Polling & realtime — bewuste afwijzing van WebSocket/SSE

Er is nergens WS/SSE in de stack en `GM_xmlhttpRequest` kan er geen betrouwbaar opbouwen. Het doelmodel blijft **begrensde polling met cursors**: HUD/state-poll minimaal 30–60 s, alleen in zichtbare tabbladen (`visibilitychange`-pauze), met `since`/versie-cursor waar de server die kan leveren, signature-dedupe client-side, en de bestaande server-buckets (120/min/token, 60/min/IP pre-auth) als vangnet. Browser-notificaties in de Companion worden getriggerd door veranderingen in die poll-antwoorden (client-side diff op occurrence-id's die de server al meegeeft) — geen tweede trigger-systeem. Dit houdt Torn-API-last, serverlast en batterijlast voorspelbaar begrensd; realtime-claims zijn expliciet niet gemaakt.

## 7. UX- en Settings-ontwerp (Fase D)

### 7.1 TornScope Settings → TornScope Companion

Herstructurering van de huidige sectie (§3.7) naar een **dedicated tab** "TornScope Companion" (lost D2 op; de component zelf — lijst/create-eenmalig/revoke-2step/disabled-state — wordt hergebruikt). Voorgestelde opbouw, van boven naar beneden:

1. **Statuskaart**: verbindingsstatus van dit instance (`COMPANION_ENABLED`), geïnstalleerde userscriptversie zoals uit de gebouwde bundle bekend ("versie X wordt aangeboden op /companion/…"), en een eerlijke noot dat installatiestatus in de browser zelf per manager verschilt. *Wireframe:* kaart met statusstip (groen = enabled), regel "Aangeboden versie: 2.15.0", regel "Installeren: [Tampermonkey] [Violentmonkey]" (manager-specifieke linktekst), waarschuwing bij http-instance zonder TLS.
2. **Installatie**: manager-keuze (Tampermonkey / Violentmonkey als ondersteund; Greasemonkey alleen tonen als F3 naar ondersteuning uitwijst), stap-voor-stap installatie (verwijs naar bestaande `COMPANION-INSTALL.md`-stappen), update-uitleg pas na F1-bewijs.
3. **Pairing & verbinding**: token aanmaken (label + expiry + **scope-keuze** nieuw), plaintext-eenmalig-blok met Copy + Dismiss + verplichte https-waarschuwing (lost D3 op), instructie "plak in Companion-⚙ samen met deze instance-URL".
4. **Tokenbeheer**: tabel uit huidige lijst + expiry-kolom (nieuw), scopes-chips, last-used, revoke-2step (behouden). Max-10-waarschuwing.
5. **Modulebeheer**: weergave van beschikbare modules + hun vereiste scopes; aan/uit gebeurt in de Companion zelf (GM-voorkeuren, §6.3) — Settings toont daarom de *capabiliteiten* van tokens ("deze token kan Player HUD lezen") in plaats van een tweede voorkeurenscherm dat kan divergeren. Waar een module een scope vereist die de geselecteerde token niet heeft, toont de Companion de mismatch.
6. **Notificatievoorkeuren**: verwijzing naar bestaande Notifications-tab (voorkeuren blijven dáár één bron van waarheid; geen duplicatie).
7. **Dashboardpersonalisatie**: uitleg + verwijzing naar Companion-⚙ (thema, paneelplaatsing) — web-Settings bewaart hier geen client-state.
8. **Troubleshooting**: bestaande INSTALL-FAQ (token geweigerd → re-pair; 404 → instance disabled; pagina wordt niet herkend → skippedLines-teller in paneel) + "test connection"-gedrag uit het paneel.

Privacy-blok in Settings (bestaand, `settings/+page.svelte:670-681`) moet Companion-tokens expliciet noemen (nu ontbreekt dat; D-gerelateerd restpunt §3.13).

### 7.2 Browserervaring op Torn.com

- **Paneel-shell** (evolutie van het huidige paneel): vaste, inklapbare kaart rechts-onder (bestaande plaatsing — geen obstructie van Torn's eigen navigatie), header met titel, verbindingsstip, module-nav (Market / Player / Travel / Faction / Meldingen — alleen actieve modules), ⚙ en collapse-chevron. **Collapse-staat, actieve module en paneelpositie worden gepersisteerd** in GM-storage (lost het §3.3-gat op). Ingeklapte staat toont alleen een compacte statusstrook (badges: bv. travel-landingsminuten, chain-alert) i.p.v. te verdwijnen.
- **Minimalistische HUD** (2.15.1): een strook bovenaan het paneel (of als ingeklapte-strip) met energy/happy/life-balkjes + nerve, cooldown-ready-chips (drug/medical/booster), travel-status en events-teller, elk met leeftijdlabel ("2m oud" / "live"). Geen modalen, geen overlay over Torn-content zelf.
- **Contextuele widgets** per pagina-type: bestaande market-contexten op imarket/bazaar/trade (ongewijzigd gedrag als basis); later travel-/faction-widgets op hun pagina's, elk met harde "niet herkend → nette leeg-staat" semantiek (bestaande `showMessage`-stijl).
- **Nul-obstructiecontract**: Torn.com blijft volledig bruikbaar zonder Companion (geen DOM van Torn wordt verwijderd/verborgen; host is `pointer-events:none` behalve het paneel zelf); modulefouten tonen een inline foutstaat in het paneel, nooit een pagina-brede breuk; elke parser faalt naar leeg (`parsers.ts:263-265`-patroon).

*Wireframe (paneel, uitgeklapt):*
```
┌──────────────────────────────────────────────┐
│ ⚙ TornScope Companion          ●  [_]  [^]   │  ● = token geldig
│ [Market] [Player] [Travel] [Faction] [🔔]    │  alleen ingeschakelde modules
├──────────────────────────────────────────────┤
│ HUD:  ⚡ 78% · ♥ 64% · ✚ 100% · ⛓ 12   1m oud │  (2.15.1; leeftijd verplicht)
│        💊 klaar · 🩺 04:12 · 🚀 landt 12:03   │
├──────────────────────────────────────────────┤
│ module-content (kaarten/tabellen zoals nu)   │
│                                              │
│ [generator: serverdata — nooit Torn-DOM]     │
└──────────────────────────────────────────────┘
```
*Wireframe (itempagina-context, bestaand gedrag behouden):* huidige itemkaart(en) met score-chips alleen bij geslaagde datagates, anders concrete gate-redenen; `+ Watchlist`-knop alleen bij `watchlist:write`.

## 8. Security- en compatibiliteitsanalyse (Fase E)

### 8.1 Harde grenzen — verifieerbaar in code vandaag, contract voor 2.15.x

- **Geen Torn-API-key in het userscript** — er is geen codepad dat er een kan bevatten; tokens zijn uitsluitend TornScope-pairing (`gm.ts:3-8`, `shared/companion.ts:11-15`). Test: `api.test.ts:57` bewijst tokenlek-vrijheid aan de clientzijde; serverzijde bewijst via `companion.test.ts:310-332` dat tokens nergens anders authenticeren.
- **Geen automatische gameplay-acties.** De enige schrijfactie is watchlist-add naar TornScope zelf (server-service). Nergens kliks op Torn-controls, trades of bazaar-acties; trade/bazaar zijn strikt lezende waarderingen (`main.ts:4-8`). Voor 2.15.x blijft dit een harde review-gate: elk nieuw schrijfpad vereist een eigen scope én een expliciete productbeslissing.
- **Torn.com volledig bruikbaar zonder Companion** — installatie is opt-in per browser; instance-killswitch (`COMPANION_ENABLED=false`) maakt ook bestaande tokens per direct ongeldig (404, per-request gecheckt).
- **Defensieve DOM-afhandeling** — zie §3.2; onbekende Torn-structuren degraderen naar "niet herkend", nooit naar crashes of verzonnen data (`unlabeled`, `skippedLines`, null-geld). F5-fixes versterken dit op de twee gevonden zwakke plekken.

### 8.2 Restrisico's om te adresseren (in prioriteitsvolgorde)

1. **`http:`-cleartext** (F6): `normalizeApiBase` accepteert http; een token naar een http-instance reist onversleuteld. Minimaal waarschuwen in paneel + web-UI; sterker: http afwijzen tenzij expliciete "ik begrijp het"-bevestiging. Server heeft geen TLS-enforcement op het tokenpad — zelf-hosters achter http-LAN zijn het risicoprofiel; de waarschuwing moet dat benoemen.
2. **Nooit-verlopende tokens als default**: acceptabel in 2.14.3-modellering (revoke als beëindiging), maar met bredere scopes (player/faction/notify) stijgt de impact van een gelekt token. Mitigatie in 2.15.x: expiry-aanbeveling in UI (default-voorselectie 90 dagen met "nooit" als expliciete keuze) + expiry zichtbaar in lijst.
3. **`@connect *`**: nodig voor willekeurige self-hosted origins; het daadwerkelijke verzenddoel is de door de gebruiker geconfigureerde origin (origin-normalisatie `gm.ts:121-131`). Restrisico is begrensd tot de eigen gebruikersconfiguratie; documenteren, niet "fixen" door hosts af te snijden (dat zou self-hosting breken). Alternatief overwegen: `@connect`-patroon per instance is onmogelijk in één centraal script — zie §8.4.
4. **In-memory rate limits** (reset bij herstart, niet replica-gedeeld): geaccepteerd voor single-node; gedocumenteerd als schaalvoorwaarde (R10).
5. **Ontbrekende audit-trail** voor token-create/revoke: toevoegen zodra scopes breder worden (minimaal in serverlog met userId/tokenId/tijd — nóóit tokenmateriaal).

### 8.3 Compatibiliteit

- **Managers**: Tampermonkey/Violentmonkey (legacy-globals) = werkend naar code; Greasemonkey 4+ vereist `GM.*`-adapter (F3). Ondersteuning moet per manager bewezen worden (harness/manager-smoke, F4), niet gedocumenteerd op hoop.
- **CSP**: script draait gesandboxed; shadow-root `<style>`-injectie is ongetest tegen Torn-CSP in de huidige validatie (handmatige checklist). De harness uit F4 moet dit expliciet dekken (fixture-pagina mét restrictieve CSP).
- **Torn-DOM-churn**: de parserlaag is het enige aanraakvlak; multi-signaal-identiteit + unlabeled-fallback degraderen graceful bij markup-wijzigingen. Residurisico blijft dat paginadetectie (`.php`-suffixen) bij Torn-routerwijzigingen stil niets meer vindt — de leeg-staat-melding maakt dat zichtbaar voor gebruikers.
- **Browser-updates**: hookt uitsluitend op gestandaardiseerde DOM/manager-API's (MutationObserver, hash/popstate, GM-storage); geen browser-specifieke hacks. De `GM.*`-adapter (F3) moet beide API-generaties achter één interface verbergen.

### 8.4 Eén centraal userscript vs. meerdere losse scripts

| | Eén centraal script (aanbevolen, huidig) | Meerdere losse scripts per module |
|---|---|---|
| Tokenbeheer | Eén pairing, één storageplek (GM-storage per script!) | Elke install bewaart eigen tokenkopie → meer lekoppervlak, revoke moet overal landen |
| Updates | Eén `@updateURL` (na F1), één versie (version-check.coherentie bestaat al) | Versiedrift tussen scripts; partial updates; support-meldingen over "welke versie" |
| Grants/@connect | Eén grantset, één sandbox | Grants vermenigvuldigen (elk script × GM_xmlhttpRequest/@connect) |
| UX | Eén paneel, module-navigatie, gedeelde HUD | Meerdere zwevende panelen → obstructie van Torn-UI |
| Modulariteit | Intern via registry (§6.2); uitschakelen per module in settings | Externe modulariteit = installeren/verwijderen — boter, maar zonder gedeelde state/polling-discipline; elke script pollt onafhankelijk (serverlast/Torn-cache-druk) |
| Foutisolatie | Registry-discipline vereist (module-crash → catch per module) | Natuurlijke isolatie per install |
| Distributie | Eén URL, één artefact (bestaand Docker-pad) | N bestanden in static + install-UX per stuk |

**Besluit: één centraal userscript behouden**, met interne module-registry en per-module aan/uit. De nadelen van meervoud (tokenfragmentatie, updatechaos, dubbele polling) wegen zwaarder dan het isolatievoordeel, dat via registry-catch ook centraal haalbaar is. "Companion Ecosystem" (2.16.0) betekent daarom: versioned module-contract + gedocumenteerde interne API voor toekomstige eigen modules — geen derde-scripts-model.

## 9. API- en database-impact

| Fase | Nieuwe endpoints (token-pad) | Scopes | Migraties | Worker/Torn-calls |
|---|---|---|---|---|
| 2.15.0 Core | Geen nieuwe data-endpoints; evt. `GET /api/companion/capabilities` (versie/scope-info voor paneel) | Allowlist-uitbreiding voorbereid (`player:read` etc. pas geactiveerd in hun fasen); scope-keuze in create-UI | **Geen** (scopes=JSON) | Geen |
| 2.15.1 Player HUD | `POST /api/companion/player/state` (aggregatie uit Today-cache + BarsSnapshot; `asOf` per veld) | `player:read` | Geen (nerve-persistentie bewust **niet** in deze fase; live-via-cache) | Geen extra (gedeelde Today-SWR) |
| 2.15.2 Market | Bestaande context-endpoints verrijkt (historie-reeks compact); evt. read-watchlist/targets onder token | `context:read` (bestaand); targets-schrijven alleen met nieuwe `trading:write`-scopebeslissing | Geen | Geen (DB-only) |
| 2.15.3 Travel & Faction | `travel`-aggregatie (live + eigen historie) en `faction`-aggregatie (overview/OC/chains-historie/wars) onder `player:read`/`faction:read` | `faction:read` nieuw; travel valt onder `player:read` | Geen, **tenzij** foreign-shop-spike (§5.4) tot catalogus-sync besluit → dan pas migratie + sync beoordelen | Geen in basisvariant; live-chain-polling alleen na expliciete limietbeslissing |
| 2.16.0 Ecosystem | Notificatie-feed `GET /api/companion/notifications?since=` (max N, type-filter uit voorkeuren) | `notify:read` nieuw | Geen (bestaande NotificationEvent-tabel) | Geen |

Alle nieuwe endpoints: Bearer-only, scope-check per route, strikt-Zod inputs, bestaande buckets (60/min/IP pre-auth, 120/min/token), `COMPANION_ENABLED`-gating, generieke auth-fouten zonder oracle. Contracten in `packages/shared` eerst; client-types volgen eruit.

## 10. Gefaseerde roadmap (Fase F)

De voorgestelde indeling uit de opdracht wordt **behouden met één aanscherping**: distributie-fixes (F1/F2/F3/F4) zijn entreecriteria van 2.15.0 in plaats van doorlopend werk, omdat zonder werkend update-/managerpad elke latere module op een onbereikbare installatie landt. Verder geen herfasering nodig — de audit bevestigt de volgorde (markt is rijp, HUD-data vraagt cache-discipline, travel/faction bevat bewust uitgestelde spikes).

### 10.1 2.15.0 — Companion Foundation

- **Functionele scope**: module-registry + lifecycle (paint-observer inclusief pushState-detectie, teardown); paneel-shell met module-navigatie; gepersisteerde collapse/modulekeuze/thema (GM schema v2 + migratie v1→v2); instellingenpaneel ongewijzigd-kern (url/token/thema) + unpair-actie; dedicated Settings-tab "TornScope Companion" met statuskaart, scope-keuze bij creatie, expiry in lijst, https-waarschuwing; docs-herstel (D1/D2/D3/D5, README + docs-index + SECURITY-sectie); browser-fixture-harness gecommit (F4).
- **Technische wijzigingen**: extractie `main.ts refresh→market-module`, `panel.ts→shell+widgets`, `gm.ts` → bridge met `GM.*`-adapter (of expliciete TM/VM-alleen-support, F3-beslissing vóór bouw); F1 (`@updateURL/@downloadURL` relatief naar instance-origin — let op: metadata kan geen relatieve URL's; updateURL moet absoluut zijn. Oplossing: banner-template met build-time bekende basis óf gedocumenteerd gedrag per manager verifiëren én installpad als updatebron bewijzen. Dit is een open ontwerpvraagstuk voor de implementatiefase — zie §13, beslispunt 1 en risicoregister R11); F2 (root-build + CI bundelen companion; docker-smoke probeert `/companion/…user.js` + `@version` == releaseversie); F5-fixes; scope-allowlistuitbreiding + create-UI scope-keuze (bestaande tokens ongewijzigd).
- **API/DB-impact**: geen nieuwe data-endpoints, geen migraties (§9).
- **Tests**: bestaande companion-suites groen (regressiepoort); nieuwe unit-tests voor registry/lifecycle/settings-migratie; fixture-browserharness (gesimuleerde Torn-pagina's + nep-GM) in CI; CI-assertie op bundle-versie.
- **Afhankelijkheden**: F3-beslissing (ondersteuning uitbreiden vs. claim inperken) vóór implementatie; F1-ontwerpantwoord (§13, beslispunt 1).
- **Acceptatiecriteria**: (1) bestaande 2.14.3-gedragingen onveranderd op imarket/bazaar/trade; (2) paneel-collapse + modulekeuze overleven herlaad; (3) token met alleen `context:read` kan geen watchlist-add (HTTP-bewijs); (4) `pnpm build` + CI produceren en controleren de `.user.js`; (5) updatepad per ondersteunde manager gedemonstreerd óf claim aangepast; (6) Settings-tab bevat alle §7.1-onderdelen inclusief https-waarschuwing en expiry-kolom.
- **Release-risico**: **middel** — refactor van het refreshpad + distributiewijzigingen raken installatiebasis; mitigatie: behavior-preserving extractie, killswitch ongewijzigd, tokens backward-compatible.

### 10.2 2.15.1 — Player Intelligence

- **Scope**: Player-HUD-module (§5.2): bars (energy/happy/nerve/life met regen-indicatie), cooldown-ready-chips + timers, travel-live-status, events-teller; versheidslabels per veld; compacte ingeklapte strip.
- **Technisch**: `POST /api/companion/player/state` (scope `player:read`) als aggregator over Today-SWR-cache + `BarsSnapshot`; client-polling 30–60 s zichtbaarheid-gated met diff; geen nieuwe worker-resource.
- **API/DB**: geen migratie; nerve blijft cache-only (persistentiebeslissing expliciet uitgesteld tot er een behoefte uit historie-analytics blijkt).
- **Tests**: aggregatie-contracttests (stale-vlaggen, null-pad live-falen), HUD-render tests op fixture-DOM, polling-budgettest (geen requests bij verborgen tab / ongewijzigde cursor).
- **Afhankelijkheden**: 2.15.0 (registry/persist): scope-uitgiftepad.
- **Acceptatie**: HUD toont nooit positievere versheid dan de payload draagt; bij Today-falen blijft laatste bekende staat met "verouderd"-label zichtbaar (nooit leeg-crash); nul extra Torn-calls aantoonbaar via bestaande cache-dom (single-flight-getuige in test).
- **Risico**: middel — cache-gedrag is de enige limietrisico-plek; eerlijkheidsrisico (levend labelen van snapshotdata) via labels gemitigeerd.

### 10.3 2.15.2 — Market Integration

- **Scope**: item-context verrijken met compacte dagelijkse prijshistorie-reeks; watchlist-/targets-leesweergave in paneel (indien scope-beslissing); Deal-Finder-topkansen-widget op imarket (begrensd aantal, gesorteerd server-side); bazaar/trade ongewijzigd.
- **Technisch**: uitbreidingen op bestaande context-DTO's (versioneren via nieuwe optionele velden; oude clients blijven werken); evt. `trading:write` voor target-creatie uit paneel (aparte scopebeslissing).
- **API/DB**: geen migraties (§9).
- **Tests**: contracttests op historie-eerlijkheid (gaps → null-gaten, nooit geïnterpoleerd als meting), widget-render, scope-negatief-tests.
- **Afhankelijkheden**: 2.15.0; scopebeslissing targets-write.
- **Acceptatie**: historie is zichtbaar dagelijks gelabeld; opportuniteit-scores volgen dezelfde gate-eerlijkheid als web-Deal-Finder (server-summarizer, geen client-rekenwerk).
- **Risico**: laag-middel (volwassen domein; UI-dichtheid is het aandachtspunt).

### 10.4 2.15.3 — Travel & Faction

- **Scope**: Travel-module (landingstimer + eigen-trip-historiecontext; foreign-shopprijzen alleen via spike-beslissing §5.4); Faction-module (overview, OC-readyAt-timers, ranked-war-status, chain-historie met timestamps; géén live chain zonder aparte limietbeslissing §5.5).
- **Technisch**: aggregators over bestaande services; hash-tolerante paginadetectie voor faction/SPA-paden; nieuwe parsers pas na fixture-validatie.
- **API/DB**: geen migraties in basisvariant; spike-uitkomst foreign-shop kan sync+migratie vereisen (aparte fasebeslissing).
- **Tests**: aggregatie op seed-data met versheidslabels; parser-fixtures voor travel/faction-pagina's; leeg-staat-tests bij ontbrekende faction/geen trips.
- **Afhankelijkheden**: 2.15.1 (player-state-patroon), 2.15.0 (shell).
- **Acceptatie**: elke faction/travel-claim draagt herkomst + leeftijd; OC-timer toont readyAt-afleiding expliciet; geen live-chain-belofte in UI/copy.
- **Risico**: middel-hoog voor de spike-onderdelen (data-onzekerheid), laag voor timer/historie-basis.

### 10.5 2.16.0 — Companion Ecosystem

- **Scope**: notificatie-feed-module (§5.6: serverevents via `notify:read`, browser-`Notification`-presentatie, client-mutes); module-contract stabiliseren + intern documenteren (eigen modules kunnen daarna zonder core-wijziging landen); pas dán eventuele voorkeuren-sync/multidevice overwegen.
- **Technisch**: `GET /api/companion/notifications?since=` over bestaande `NotificationEvent`-tabel met voorkeurenfilter; occurrence-id-diff in client; geen nieuwe trigger-engine.
- **API/DB**: geen migraties.
- **Tests**: feed-cursor/dedupe-tests, permissie-afwijzing-degradatie (paneel-badge i.p.v. browsermelding), contracttests module-API.
- **Afhankelijkheden**: 2.15.1–2.15.3 (pollingdiscipline + scopes).
- **Acceptatie**: meldingen komen uit dezelfde server-engine als web-push (één waarheid); gemiste meldingen bij gesloten tab zijn geen dataverlies (feed-cursor haalt in).
- **Risico**: middel (UX-verwachting realtime vs. pollingrealiteit; eerlijke intervalcommunicatie mitigeert).

## 11. Teststrategie

Huidige basis (§3.11): 22 companion-unit-tests (fake-DOM), 388-regelige DB-gated API-integratiesuite, 210 testbestanden repo-breed — geen browserlaag. Doelstrategie per laag:

1. **Unit (node/vitest, bestaand)**: parsers/format/gm/api-client behouden; toevoegen: registry/lifecycle, settings-schema-migratie, polling-budgetlogica (zuiver te testen), aggregatie-mappers server-side. Fake-DOM-divergentie (§3.11) expliciet begrenzen: de fake-DOM selectorvocabulaire is het contract; productie-`dom.ts` mag nooit stiller worden dan de fake kan uitdrukken — nieuwe selectors vereisen fake-uitbreiding in dezelfde PR.
2. **Contract/integratie (bestaand patroon)**: uitbreiden naar nieuwe endpoints met dezelfde eerlijkheidstests (null-vsersus-0, scope-negatief, disabled-404, sessie-vs-bearer-scheiding). DB-gated suites blijven verplicht in CI (bestaande guard).
3. **Browser-fixture (nieuw in F4/2.15.0)**: gecommitte harness met opgeslagen Torn-paginafixtures (HTML-snapshots, geen live Torn in CI), nep-GM-omgeving (in-memory storage + stub `GM_xmlhttpRequest`), echte browser-engine (Playwright — nieuwe devDependency = expliciete beslissing in implementatiefase; er is er nu geen). Dekking: bootstrap op elke pagina-kind, paneel-render-states, settings-formulier, shadow-DOM + strikte CSP-fixture, manager-legacy-vs-`GM.*`-pad. Live-Torn-validatie blijft een handmatige releasechecklist (`COMPANION-LIVE-TEST.md` actualiseren), nooit een CI-vereiste.
4. **Web-component**: `CompanionSettings` krijgt componenttests (lijst/expiry-weergave, create-eenmalig-flow, revoke-2step, disabled-staat, https-waarschuwing aanwezig) — momenteel nul dekking.
5. **Distributie**: CI-assertie dat root-build de bundle bouwt en docker-smoke pad + `@version` verifieert (F2); manager-smoke (Tampermonkey + Violentmonkey, Greasemonkey per F3-beslissing) als releasechecklist met vastgelegde stappen — geen claim zonder bewijs meer (D6/D7-les).

## 12. Risicoregister

| # | Risico | Kans | Impact | Mitigatie |
|---|---|---|---|---|
| R1 | Updatekanaal bereikt bestaande installs niet (geen `@updateURL`) → versnipperde basis op écht 2.14.3 | Hoog (huidige staat) | Hoog | F1 als 2.15.0-entreecriterium; eerlijke docs tot bewezen |
| R2 | Greasemonkey-gebruikers installeren een niet-werkend script | Middel | Middel | F3: adapter óf claim intrekken; per-manager smoke vóór releasenoote |
| R3 | Torn-markupwijziging breekt parsers stil | Middel | Middel | Multi-signaal-parsers bestaan; leeg-staat + skipped-teller maakt degradatie zichtbaar; fixture-updates bij bekende wijzigingen |
| R4 | Stale data wordt als live gelezen (HUD/faction) → verkeerde beslissingen | Middel | Hoog | Verplichte `asOf`-labels (§5.2/5.5); nooit "live" zonder cache-bewijs |
| R5 | Live-chain-of foreign-price-verwachtingen die data niet kan dragen | Middel | Middel | Spikes expliciet buiten basis-scope (§5.4/5.5); productcopy toetst aan dataherkomst |
| R6 | Tokenlekkage via http-instance of screenshot van plaintext | Laag | Hoog | F6 + expiry-defaults + masking in web-UI verbeteren; revoke-pad kort houden |
| R7 | Polling-versterking belast API (token-buckets) bij veel companion-klanten | Laag | Middel | Client-budget (§6.4) + bestaande server-buckets; geen per-klant Torn-calls |
| R8 | Scope-creep naar gameplay-automatisering (klikken/traden) | Laag | Hoog | Harde grens Fase E (§8.1); review-gate per schrijfpad; geen Torn-control-clicks ooit |
| R9 | Refactor-regressie in werkend 2.14.3-refreshpad tijdens Core-extractie | Middel | Middel | Behavior-preserving extractie; bestaande suites als poort; killswitch als terugval |
| R10 | In-memory rate limits + proces-lokale Torn-limiter schalen niet mee bij multi-replica | Laag (single-node) | Middel | Bestaande gedocumenteerde aanname (`rate-limiter.ts`-header); herbeoordelen bij schaalwijziging |
| R11 | Open ontwerpvraag updateURL voor self-hosted instances (metadata vereist absolute URL; één centraal script, willekeurige instance-hosts) | Zeker (ontwerp) | Hoog | Implementatiefase-beslissing met opties: (a) build-time placeholder vervangen per distributiekanaal, (b) bewijzen dat managers install-URL als updatebron gebruiken en dat documenteren, (c) instance-specifieke installatiepagina die script met ingebakken updateURL aanbiedt. Niet uitstellen tot ná 2.15.0-build |

## 13. Concrete aanbeveling voor 2.15.0

**Aanbeveling: GO-WITH-FIXES.** Start 2.15.0 uitsluitend als Companion Foundation in de afgebakende vorm van §10.1, met F1–F6 als entreecriteria en de twee beslispunten hieronder vóór de eerste codewijziging beantwoord:

1. **UpdateURL-ontwerp (R11/F1).** Kies en bewijs één mechanisme voor self-hosted instances; documenteer alleen bewezen gedrag. Zonder dit blijft de installatiebasis op 2.14.3 stranden en is elke modulefase erboven onbereikbaar voor bestaande gebruikers.
2. **Managerondersteuning (F3).** Beslis: `GM.*`-adapter bouwen (Greasemonkey-inclusief) of ondersteuning expliciet beperken tot Tampermonkey/Violentmonkey en alle Greasemonkey-claims uit UI/docs verwijderen. Beide zijn acceptabele uitkomsten; de huidige onbewezen claim is dat niet.

**Bewust níet in 2.15.0:** Player HUD (2.15.1), marktuitbreidingen (2.15.2), travel/faction (2.15.3, incl. foreign-price- en live-chain-spikes), notificatie-feed (2.16.0), voorkeuren-sync over devices, en elke vorm van meerdere losse scripts (§8.4) of realtime-transport (§6.4).

**Waarom geen NO-GO:** het tokenmodel, de contractdiscipline (`null`-eerlijkheid, strikte Zod, ≤100-regelgrenzen), de defensieve parsers en shadow-DOM-shell zijn bewezen en serverdata voor alle fasen behalve de twee benoemde spikes bestaat al (§5). **Waarom geen onvoorwaardelijke GO:** distributie (F1/F2), managerbewijs (F3/F4) en twee codebevindingen (F5) plus de http-asymmetrie (F6) zijn aantoonbare gaten in precies het pad dat 2.15.0 moet verbreden.

---

*Einde Fase 0. Geen code, migratie, configuratie of dependency is in deze fase gewijzigd. Wacht op expliciete goedkeuring voor de implementatiefase.*
