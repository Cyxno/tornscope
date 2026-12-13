# TornScope Companion 2.15.1 — Player HUD Plan

## Onderzoek & ontwerp (Fase 1.9) — geen implementatie

| | |
|---|---|
| **Datum** | 13 december 2026 |
| **Basis** | PR #9 `feat/companion-2.15.0-foundation` @ `b5650da` (open, CI groen op die SHA) |
| **Status** | Onderzoeksfase. Geen code, migratie of configuratie gewijzigd. |
| **Advies** | **GO-WITH-FIXES** (zie §10) |

---

## 1. Actuele status 2.15.0 (geverifieerd 13 december 2026)

- Branch/PR: `feat/companion-2.15.0-foundation` @ `b5650da`, PR #9 open en mergeable
  (base `main` @ `06dd1ef`); laatste CI-run op deze SHA: verify ✅ + docker ✅.
- In code aanwezig en live bewezen:
  - **Settings-lifecycle** (§15-fix): gesplitste shell-containers; formulier overleeft
    module-renders. Fixture-bewijs S9 (rood→groen) + live herinstallatiebevestiging gebruiker.
  - **Metadata/updatekanaal:** endpoint injecteert absolute `@updateURL`/`@downloadURL` uit
    operator-config; TM-installatie op Firefox toont correcte naam (`TornScope Companion`
    na alignering) en de update-infrastructuur is in de praktijk getest (gebruikersbevestiging).
  - **API-authenticatie via webproxy:** `Authorization` wordt doorgestuurd (§17-fix `f3cf452`);
    live pairing werkt (`lastUsedAt` gezet, context-200's vanuit echte browser).
  - **401/403-verwerking:** client toont nu de serverreden (ongeldige token vs scopeweigering,
    `d958d5b`).
  - **GM-adapter:** legacy `GM_*` én moderne Promise-`GM.*` achter één bridge; Tampermonkey
    5.5.1 (modern-pad) live bewezen op de Market-module.
  - **Market-module:** Item Market live bewezen (detectie + API + render). Testinstance heeft
    catalogusdata (1514 items/947 snapshots); scores blijven eerlijk "unavailable" tot er
    ≥7 observatiedagen zijn.
- Bekende pre-existente CI-flakes (ongeraakt door deze branch, tweemaal gezien):
  `walk-resume` (49≠50) en éénmalig `economy-analytics` compare=prev deep-equal. Beide groen
  na rerun; horen thuis in een aparte hardening-issue, niet in deze PR.

## 2. Openstaande validatiepunten (eerlijk onderscheid)

| Punt | Status | Toelichting |
|---|---|---|
| Bazaar-herkenning bij **gevulde** eigen bazaar | **Niet volledig gevalideerd** | Gebruiker heeft in Torn nog geen handelsdata; eigen bazaar is leeg → "No bazaar stock recognised" is dan de correcte leeg-staat (geen API-call, geen crash). Parser op gevulde bazaar is alleen fixture-bewezen (M1-gedrag incl. prijs-editor). Zie checklist-onderscheid in `COMPANION-LIVE-TEST.md`. |
| Trade live (beide zijden + unlabeled) | Niet getest | Geen trade-calls in testinstance-logs; fixture S3 dekt beide vormen. |
| Updategang (TM-dialog op v2.14.4-testbundel) | Endpoint ✅ / dialoogresultaat gebruiker | Endpoint serveert 2.14.4; het daadwerkelijke TM-update-effect is gebruikersobservatie. |
| Watchlist-knop live | Server-side aantoonbaar | 2 watchlist-rijen in test-DB ontstaan tijdens testsessies; visuele chip-bevestiging bij gebruiker. |
| Settings/persistentie visueel na 1.8A-fix | Gebruiker bevestigt werking algemeen | Collapse/positie-persistentie fixture-bewezen (S5); live visuele bevestiging per punt nog vast te leggen bij volgende sessie. |
| Violentmonkey / Greasemonkey live | Niet getest | Adapter fixture-bewezen in beide API-vormen; alleen Tampermonkey live gedaan. |
| Testinstance | Loopt nog (bewust) | `tornscope-companion-test` op poort 15173; productie (`:2.14.3` gepind) onaangeroerd. Teardown na afronding validatie. |

## 3. Bevindingen API- en technische audit (Fase C)

### 3.1 Beschikbare databronnen per HUD-onderdeel

| HUD-onderdeel | Bron vandaag | Versheid | Sleutelpermissie | Velden (contract) |
|---|---|---|---|---|
| Energy / Happy | Live bars (Today) + snapshots 300 s in DB | ≤30 s cache; historisch 300 s | `canReadUserBars` (≥Minimal) | `current/max/percent/overCap/increment/intervalSeconds/fullAt/remainingSeconds/regenPerHour/regenState/provenance` (`LiveBar`) |
| Nerve / Life | **Alleen live** via Today — géén persisted historie | ≤30 s cache | idem bars | idem |
| Cooldowns (drug/medical/booster) | Live via Today; **geen** worker-resource/tabel | ≤30 s cache; `endsAt` absoluut → lokale countdown betrouwbaar | `canReadUserCooldowns` | `{kind,state,endsAt,remainingSeconds,provenance}` |
| Timers/upcoming | Afgeleid in Today (`collectUpcoming`, max 12): bars vol, cooldowns klaar, landing, education, bank, hospital/jail | Today-cache | gemengd per sectie | `{id,category,title,at,remainingSeconds,severity}` |
| Travel-status (live) | Today `assembleTravel` (profile-status + `/user/travel` + DB-trip) | ≤30 s cache; `syncedAt` = log-sync (600 s) | `canReadUserTravel` (live) vs `canReadUserLogs` (historie) | `{state,country,direction,method,departedAt,landsAt,remainingSeconds,…}` |
| Player-status (hospital/jail/okay) | Today `player.status` + `StatusNotice` | ≤30 s cache | profiel (basis) | `{state,description,details,until}` / `{kind,releasedAt,…}` |
| Persoonlijke stats/delta's | `PersonalStatSnapshot` (3600 s, ruwe JSON) + `BarsSnapshot` (alleen energy/happy) | ≤1 u snapshots | `canReadUserPersonalStats` / bars | Delta-engine bestaat: `getProgressionGlimpse` (uur-granulariteit), géén per-poll delta |
| Events | `TimelineEvent` via events-sync (300 s); **niet in Today** | ≤5 min sync | `canReadUserEvents` | Eigen endpoint nodig voor HUD-feed |
| Chain (live) | **Bestaat niet.** `bars.chain` is een opaak leeg schema, wordt nergens gelezen; alleen historische faction-chains (6 u cadans) | — | faction-chains | Niet in 2.15.1-HUD; eventueel later als gelabelde historie |
| Networth/geld/merits | Live-only services met eigen caches; merits géén sync-resource | service-afhankelijk | diverse | Buiten HUD-v1 (web blijft bron) |

Kernfeiten voor het ontwerp:

- **Today is kant-en-klaar HUD-vormig**: bars/cooldowns/travel/status/upcoming met absolute
  timestamps, `provenance` per veld, honest `null`+`requiredAccess` bij ontbrekende permissies,
  30 s cache + 15 s refetch-floor + single-flight + persisted last-known (`stale`-vlag).
  Hergebruik is verplicht; geen tweede live-pull-machine ontwerpen.
- **Zonder API-key faalt Today in z'n geheel** (409 `no_api_key`; profielfout fataal) — voor een
  Companion-endpoint is dat te grof: het HUD-endpoint moet per-sectie degraderen (§4).
- `full_time`-semantiek leeft in de gedeelde builder (≥1e9 = absoluut; anders seconden-resterend)
  — HUD gebruikt uitsluitend de genormaliseerde `fullAt`/`endsAt`, nooit ruwe Torn-waarden.
- `tick_time` wordt door Torn verzonden maar door onze builders gedropt; tick-countdowns komen
  uit `fullAt`/`intervalSeconds` (zoals web `monotonic-remaining`).

### 3.2 Vereiste permissies/scopes

- Nieuwe companion-scope **`player:read`** — conform Fase-D-discipline uit 2.15.0 pas toevoegen
  aan `COMPANION_SCOPES` zodra het endpoint er is (allowlist in `packages/shared/src/companion.ts`).
- Token-creatie UI krijgt een derde preset: huidige twee + „Player HUD (+ beide huidige scopes)".
  Bestaande tokens behouden hun rechten; geen migratie (scopes-JSON).
- Torn-zijdig vereist de HUD minimaal: bars (+cooldowns aanbevolen), travel optioneel; zonder de
  bijbehorende key-permissies degradeert elke sectie eerlijk (`requiredAccess`), nooit verzonnen.

### 3.3 Lokale DOM-uitlezing zonder API — onderzocht en verworpen voor 2.15.1

Er bestaat **geen** Torn-header/top-bar DOM-parsing in de codebase (parsers dekken alleen
item-market/bazaar/trade). Torn's eigen balkwaarden uit de DOM schrapen zou een nieuwe fragiele
oppervlakte zijn (class-churn, over-cap-weergave onbekend, geen precedent) tegenover een
al-genormaliseerde API-payload. Besluit: **API-only in 2.15.1**; DOM-scrape hooguit als latere,
afzonderlijk te valideren verfijning.

### 3.4 Polling- en limieten discipline

- Server-bucket voor companion-tokens: 120/min/token gedeeld over alle tabs — HUD-poll moet
  daar ruim onder blijven én Market-calls niet starven.
- Today-cachevenster is 30 s: sneller pollen levert dezelfde `fetchedAt`.
- **Vastgestelde client-cadans:** zichtbaarheid-gegate **45 s poll** (web-Today precedent) +
  **1 s lokale tick** die remaining herberekent uit absolute timestamps
  (monotonic-projection zoals `apps/web/src/lib/monotonic-remaining.ts`), skew-guard ±5 min.
  In-flight guard, `fetchedAt`-dedupe, backoff op fouten (Market-patroon: signature pas na
  succes committen), pauze bij `document.hidden` en bij uitgeschakelde module.
- Torn-API-impact: nul extra calls — HUD leest uitsluitend de bestaande Today-cache/last-known;
  de 15 s refetch-floor + single-flight blijft de enige live-pull rem.

### 3.5 Privacy & veiligheid (ongewijzigd kader)

Geen Torn-key in de bundle (blijft zo), HUD-data = eigen data van de tokenhouder via
`player:read`, geen nieuwe logging van waarden, geen gameplay-acties (ook geen "claim"-knoppen —
vergelijkbare web-features blijven web-only), demo-profielen kunnen geen tokens houden.

## 4. Voorgestelde Player HUD-architectuur

### 4.1 Backend (klein, geen migratie)

Nieuw endpoint in de bestaande companion-surface:

```
POST /api/companion/player/state   (Bearer, scope player:read)
→ CompanionPlayerStateResponse (shared DTO):
  { bars{energy,nerve,happy,life} | null per sectie,
    cooldowns{drug,booster,medical} | null,
    travel | null, playerStatus, upcoming[],
    sections: { bars:"live"|"unavailable", … , reason?, requiredAccess? },
    deltas? (fase 2), fetchedAt, serverTime, stale }
```

Implementatieprincipes:

- Bouw voort op de Today-assemblers (`assembleBars/assembleCooldowns/assembleTravel/
  collectUpcoming`) — desnoods de section-fetch uit `fetchToday` herbruikbaar maken i.p.v.
  `getToday` geheel aan te roepen (die gooit bij geen key/profielfout globaal).
  **Degradatiecontract:** ontbrekende key of permissie → 200 met secties `null` +
  reden/`requiredAccess` (HUD toont installeer-key-hint in TornScope-web), nooit 409/500.
  Persisted last-known blijft bruikbaar als `stale`-bron.
- Rate limits ongewijzigd (60/min/IP pre-auth, 120/min/token); client-cadans 45 s.
- Deltas (optioneel, zelfde endpoint): server berekent uit `BarsSnapshot` (energy/happy) en
  `PersonalStatSnapshot` uur-delta's via bestaande engines
  (`getProgressionGlimpse`-patroon) — géén nieuwe tabellen, géén nerve/life-historie verzinnen.

### 4.2 Client-module (`apps/companion/src/modules/player-hud.ts`)

Registry-contract past zonder wijziging: `pageKinds: []` (globaal), eigen poll+tick-timers in
`init()`/`destroy()` (Market-precedent voor retryTimer), catch-isolatie via registry.

**Verplichte shell-uitbreiding (enige structurele wijziging):** een HUD-strip-slot boven
`moduleBody` in de shell (altijd zichtbaar als module aanstaat, ook in collapsed-vorm als
compacte strook). Zonder dit slot vechten HUD en Market om dezelfde container — de audit
bevestigt dat als het hoofdontwerprisico. De strip is onafhankelijk van de actieve
module-tab; de bestaande settings-split blijft intact.

### 4.3 Refreshstrategie per bron

| Bron | Cadans | Mechanisme |
|---|---|---|
| Bars/cooldowns/travel/status/upcoming | 45 s poll (zichtbaar tabblad) | `player/state`; countdowns lokaal 1 s herberekend uit `endsAt/fullAt` |
| Snapshot-delta's (indien meegeleverd) | mee in dezelfde poll | server-uurtabel; client toont als contextregel |
| Navigatie/settings-save | direct | bus-event `settings:saved` + lifecycle-dispatch forceert poll |
| Fouten (network/server/429) | backoff 5 s → oplopend | Market-patroon; laatste goede staat blijft staan met stale-label |

## 5. UX-voorstel

```
Inklapbaar paneel (bestaande shell, ongewijzigde positie/collapse):
┌──────────────────────────────────────────────┐
│ ⚙ TornScope Companion          ●  [_]  [^]   │
│ [Market] [Player]                            │
├──────────────────────────────────────────────┤
│ HUD-strip (altijd, als module aan):          │
│ ⚡1,240/150 (+540) vol 02:11 · 🕊 850/100     │
│ ♥ 96% · ✚ 100% · 💊 klaar · 🩺 04:12          │
│ 🚀 Mexico · landt 12:03 (04:12)              │
├──────────────────────────────────────────────┤
│ module-content (Market óf Player-tab)        │
└──────────────────────────────────────────────┘
```

- **Strip:** 4 minibars (waarde t.o.v. natuurlijke cap + over-cap-badge), cooldown-chips
  (ready groen / resterend mm:ss), travel-regel als actief. Bij ontbrekende permissie: sectie
  toont „—" met titel-uitleg; bij geen key: hintregel naar TornScope-web.
- **Player-tab:** detailrijen per sectie incl. upcoming-timers (max ~6), hospital/jail-notice
  bovenaan (web-precedent), verseheid per sectie („live · 20 s" / „verouderd · 12 min"),
  delta-regels uit snapshot-data zodra beschikbaar.
- **Ingeklapt:** strip blijft als éénregelige samenvatting zichtbaar (laatste poll).
- **Instellingen (schema v2, additief):** `modules.playerHud` (bestaande toggle),
  `hudStrip` (aan/uit, default aan), `hudAlerts` (lokale browsermeldingen, default **uit**).
  Geen aparte sectie-verankering nodig — toggles in de bestaande ⚙-view naast modulelijst.
- **Geen obstructie:** strip zit ín het bestaande paneel (geen Torn-DOM-overlay elders);
  HUD uit = paneel gedraagt zich exact als 2.15.0.

## 6. Implementatiefasen (voorstel voor 2.15.1)

1. **Backend slice:** shared DTO + `player:read`-scope + `POST /api/companion/player/state`
   (Today-assemblers hergebruikt, per-sectie degradatie) + DB/API-contracttests.
2. **Shell-strip:** HUD-slot in shell + module-skeleton (poll/tick/backoff) + strip-render;
   Market-gedrag ongewijzigd (regressie via bestaande harness).
3. **Player-tab + instellingen:** detailweergave, hudStrip/hudAlerts-toggles, optionele
   snapshot-delta's in payload.
4. **Validatie:** unit + fixture-harness (mock player/state incl. stale/no-key/403-scope),
   live hertest op testinstance.

## 7. Test- en acceptatieplan

- **Unit/integratie:** endpoint-contract (secties, degradatie bij geen/no-permissie, scope-403,
  bestaande tokens zonder `player:read` → nette scopefout), aggregator-freshness.
- **Client:** poll-timing (zichtbaarheid, backoff, dedupe), tick-render zonder requests,
  settings-persistentie van toggles, strip/moduleBody-coexistence (S10-fixture: market-render
  wist strip niet en omgekeerd), settings-stabiliteit blijft (S9).
- **Acceptatie:** ≥2 Torn-tabbladen delen 120/min-bucket zonder 429; geen Torn-polling vanuit
  client (alleen TornScope-API); ontbrekende key toont hint i.p.v. foutmuur; countdowns lopen
  lokaal door zonder netwerk; Market/bazaar/trade-gedrag ongewijzigd (harness + CI groen).

## 8. Roadmap 2.15.1 → 2.16.0

| Versie | Doel | Kern | Afhankelijkheden | Complexiteit |
|---|---|---|---|---|
| **2.15.1** | Player HUD | `player/state` + `player:read`, strip + Player-tab, bars/cooldowns/travel/upcoming live uit Today-cache, evt. snapshot-delta's | Shell-stripslot; Today-assembler-hergebruik | Middel |
| **2.15.2** | Market Intelligence | Item-context verrijken (prijshistorie-reeks uit snapshots), watchlist/targets-leesweergave via token, deal-widget op imarket | MD-scopebeslissing targets-write; geen nieuwe Torn-data | Laag-middel |
| **2.15.3** | Travel & Faction | Landingstimer (bestaat al in Today), eigen-trip-historiecontext; faction-overview/OC-timers uit bestaande sync; **spike-gates:** foreign-shop-prijzen + live chain bewust uitgesteld tot API-bewijs er is | Faction-scope; parser-validatie faction-pagina's | Middel (timer-basis) / hoog (spikes) |
| **2.16.0** | Ecosystem & Notifications | Notificatiefeed-endpoint (`notify:read`) over bestaande NotificationEvent-tabel; browsermeldingen uit dezelfde server-engine; module-API stabiliseren | Events-endpoint; voorkeuren blijven server-side in web | Middel |

Consistentiebewaking: één shell, één registry, één tokenmodel — modules groeien binnen dezelfde
assistent i.p.v. losse widgets (strip + tabs, gedeelde lifecycle/settings).

## 9. Risico's en afhankelijkheden

- **Shell-strip-refactor** raakt de net gestabiliseerde shell (1.8A) — regressiebewaking via
  volledige harness (S1–S10) is entreecriterium.
- **Today-assembler-hergebruik** kan per-sectie degradatie breken als profielfout globaal blijft
  gooien — endpoint moet secties isoleren (test met ontbrekende permissie verplicht).
- **Meerdere tabs** delen het token-bucket; 45 s cadans per tab is veilig (~1–1,3 req/min/tab),
  maar agressievere cadans of extra endpoints breken die marge.
- **Dataversheid:** nerve/life hebben geen historie — HUD mag daar nooit delta's of trends
  suggereren; snapshot-delta's alleen voor energy/happy/stats met bronvermelding.
- **Bazaar/trade-livevalidatie** blijft openstaan (§2) en loopt als restpunt mee naar 2.15.2-acceptatie.
- **Pre-existente CI-flakes** (`walk-resume`, éénmaal `economy-analytics`) verdienen een aparte
  hardening-issue; ze vertragen CI-statistiek maar blokkeren de HUD-scope niet.

## 10. Advies: GO-WITH-FIXES

**GO-WITH-FIXES** — start 2.15.1 met de vier voorwaarden hieronder als eerste bouwsels;
het zijn ontwerpverankeringen, geen herontwerp:

1. **Shell-stripslot vóór HUD-rendering** (moduleBody-conflict is het enige structurele risico).
2. **Per-sectie degradatiecontract** op `player/state` (geen key/permissie = genullde secties
   met reden, nooit globaal falen of verzonnen nullen als 0).
3. **45 s zichtbaarheids-poll + lokale 1 s tick**, geen DOM-scrape, geen extra Torn-calls.
4. **`player:read` pas issuable zodra endpoint + Settings-preset gelijktijdig landen.**

Zonder deze voorwaarden zou de HUD óf Market-verdringen, óf de Today-foutsemantiek erven,
óf in polling-verval raken. Met ze erin is 2.15.1 een begrensde, goed geteste stap
(geschatte omvang: 1 endpoint + 1 scope + 1 module + shell-slot; geen migratie).

---

*Fase 1.9 oplevering — alleen onderzoek/ontwerp. STOP: wacht op beoordeling vóór 2.15.1-implementatie.*
