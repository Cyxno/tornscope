# TornScope Companion 2.15.1 — Player HUD Implementation Plan

## Fase 2.0: Implementation Readiness (onderzoek/ontwerp — geen code)

| | |
|---|---|
| **Datum** | 13 december 2026 |
| **Basis** | `docs/COMPANION-2.15.1-PLAYER-HUD-PLAN.md` (Fase 1.9), branch `feat/companion-2.15.0-foundation` @ `2ba46d8` (lokaal) / remote `b5650da` |
| **Advies** | **GO** — mits de vier voorwaarden uit §2 als acceptatiegates in de stappen van §7 worden ingebouwd (ze zijn onderdeel van dit plan, geen losse wenslijst) |
| **Omvang** | 1 endpoint + 1 scope + 1 clientmodule + 1 shell-slot. Geen migratie, geen worker-resource, geen nieuwe Torn-calls. |

Dit document vertaalt het GO-WITH-FIXES-advies van Fase 1.9 naar een uitvoerbaar
implementatieplan met exacte bestanden/functies, contracten en acceptatiecriteria.

---

## 1. Uitgangspunten (geverifieerd in code)

- Today-assemblers zijn herbruikbare pure functies: `assembleBars` (`today.ts:510`),
  `assembleCooldowns` (`:520`), `assembleTravel` (`:596`), `collectUpcoming` (`:786`),
  capability-gating via `capAllowed` (`fetchToday`, `:396-404`), per-sectie
  `sectionFailure`/`skippedFailure` + `isSectionFailure` (`:341-360`).
- `fetchToday` faalt globaal bij ontbrekende key (`noApiKey()`, `:364-365`) en bij
  profielfout (`mapProfileError`, `:375-379`) — voor het HUD-endpoint expliciet **niet**
  overnemen (zie §3.2).
- Companion-tokenpad-predicaat: `isCompanionTokenPath` (`routes.ts:179-181`) matcht alleen
  `/api/companion/context*` en exact `/api/companion/watchlist` — het nieuwe pad moet hierbij.
- `COMPANION_DEFAULT_SCOPES = [...COMPANION_SCOPES]` (`shared/companion.ts:31`) — spread
  uitbreiden zou nieuwe tokens impliciet `player:read` geven. Wordt expliciet gemaakt (§5).
- Shell: panelkinderen `head, nav, body` (`shell.ts:193`); body splitst in
  `moduleBody`/`settingsBody` (1.8A-fix). Registry dispatcht naar álle enabled modules
  (nav-selectie is visueel), `pageKinds: []` = elke pagina incl. `kind === null`.
- Settings-schema v2: `sanitize()` (`settings.ts:56-77`) whitelisted bekende velden;
  nieuwe booleans vereisen expliciete defaults-regels. `modules`-record stuurt enablement.
- Bucket: 120/min/token gedeeld (`routes.ts:218`); Today-cache 30 s + refetch-floor 15 s +
  single-flight (`today.ts:48,55,69-74`).

## 2. De vier voorwaarden — concreet uitgewerkt (Fase A)

### 2.1 Shell-strip-slot

**Positie:** nieuw element `.ts-hud-strip` ín de paneelstructuur, tussen `nav` en `body`:

```
panel
 ├─ head            (titel, status-dot, gear, collapse)   [bestaand]
 ├─ nav             (moduleknoppen)                       [bestaand]
 ├─ hudStrip        (NIEUW: #ts-hud-strip, eigen container)
 └─ body            (moduleBody | settingsBody)           [bestaand]
```

- Strip is een **zusterelement van body, nooit kind van moduleBody** — Market-renders
  (`clearBody()` → moduleBody) kunnen de strip per constructie niet wissen; HUD-renders
  raken moduleBody/settingsBody niet.
- **Collapse-gedrag:** collapse verbergt nav+body (bestaand); de strip blijft zichtbaar als
  éénregelige samenvatting (dat is zijn functie). `setCollapsed` togglet strip dus níet mee;
  in plaats daarvan rendert de HUD-module in collapsed-toestand een compacte regel
  (meest urgente timer + energie%).
- **Settings-geopend:** strip blijft renderen (ongewijzigd); settingsBody-wissel onaangetast.
- **Modulewissel:** strip is module-onafhankelijk; alleen zichtbaar als
  `settings.modules.playerHud !== false && settings.hudStrip`.
- **Dubbele listeners/renders:** strip-content wordt uitsluitend door de HUD-module beschreven
  (shell exposeert `hudStripEl()` + `setHudStripVisible(bool)`); geen andere module raakt hem.
  Lifecycle-teardown via bestaande `destroyAll()`; HUD-timers worden in `destroy()` gewist.
- **Navigatie:** strip overleeft paginawissels (shell leeft in de userscript-sandbox, niet in
  Torn-DOM); bij SPA-dispatch forceert de module alleen een data-poll (§4.3), nooit een remount.

### 2.2 Degradatiecontract (`POST /api/companion/player/state`)

**Response (200 zodra auth+scope ok):** elke sectie onafhankelijk:

```ts
PlayerStateSection<T> =
  | { state: "live";        data: T; fetchedAt: number }
  | { state: "unavailable"; data: null; reason: string; requiredAccess?: string }
  | { state: "stale";       data: T; fetchedAt: number; staleSince: number }

CompanionPlayerStateResponse {
  generatedAt: number;          // unix sec (server)
  serverTime: number;           // unix sec — client skew-correctie
  bars:      Section<Record<BarKey, LiveBar|null>>   // null-sectie of per-bar nulls zoals Today
  cooldowns: Section<Record<CooldownKind, CooldownState>>
  travel:    Section<TravelStatus>
  player:    Section<{ name, level, status }>        // uit profiel; sectie faalt onafhankelijk
  upcoming:  UpcomingEvent[]                          // afgeleid; leeg ≠ fout
  deltas?:   { energy?: {sinceSnapshotAt, spent? gained?}, happy?: …, battlestatGain?... }  // fase 2, zie §3.4
}
```

Regels:

- **Per-sectie isolatie:** elke assembler in eigen try/catch; een profielfout maakt alleen
  `player` (+ travel-statusafhankelijkheid) unavailable, bars/cooldowns blijven live.
  Ontbrekende key → alle live-secties `unavailable` met `reason: "no_api_key"` en
  `requiredAccess`-hint naar TornScope-web — **nooit** 409/500 voor dit HUD-contract.
- **Geen verzonnen nullen:** unavailable ⇒ `data: null` + reden; nooit 0-waarden.
- **Freshness:** `fetchedAt` per sectie (ms epoch) + globale `stale`-afleiding client-side
  (leeftijd > 120 s ⇒ "verouderd"-label; Today-cachevenster 30 s is de bron).
- **Fouten buiten het contract:** 401/403 (preHandler/scope), 404 (killswitch), 429 (bucket) —
  bestaande client-mapping (incl. servertekst uit `d958d5b`) blijft gelden; 429 krijgt
  backoff in de poller (§4.3) en wordt niet als unavailable-staat gerenderd.
- **Geen nieuwe velden verzinnen:** bar/cooldown/travel/upcoming-shapes zijn 1-op-1 de
  bestaande shared-schema's uit `packages/shared/src/today.ts`.

### 2.3 Cadans-discipline

| Mechanisme | Regel |
|---|---|
| Poll | **45 s**, alleen als `document.visibilityState === "visible"` én HUD-module enabled; bij `visibilitychange → visible` directe poll |
| Countdown-tick | **1 s** lokale timer; herberekent remaining uit `endsAt`/`fullAt` minus skew-gecorrigeerde klok (`offset = serverTime − Date.now()` bij fetch; monotonic-projectie zoals web `monotonic-remaining.ts`) |
| Navigatie-trigger | Lifecycle-dispatch: poll alleen als laatste poll > 20 s geleden (bundelt SPA-churn) |
| Fouten | In-flight guard; backoff 5 s → 15 s → 45 s; signature/`fetchedAt`-dedupe (identieke `generatedAt` ⇒ geen re-render) |
| Cleanup | `destroy()`: beide timers + visibility-listener weg; module-disabled ⇒ geen timers (registry-verwijdering) |
| Torn-calls | **Nul extra**: uitsluitend bestaande Today-cache/single-flight; client pollt de TornScope-API, nooit Torn |

### 2.4 Scope-timing

- `player:read` wordt aan `COMPANION_SCOPES` toegevoegd **in dezelfde commit** als het
  endpoint dat hem afdwingt (stap 2/3 in §7). Vóór dat endpoint bestaat de scope niet.
- `COMPANION_DEFAULT_SCOPES` wordt expliciet `["context:read","watchlist:write"]` (geen
  spread) — tokens die zonder `scopes`-veld worden aangemaakt krijgen dus **nooit**
  impliciet `player:read`; bestaande tokenrijen blijven ongewijzigd (geen impliciete
  uitbreiding, geen migratie).
- Settings-preset „Current + Player HUD" verschijnt pas in stap 4 (web + client gelijktijdig).
- Enforcement: `assertCompanionScope(req, "player:read")` op de route (403 met servertekst →
  client toont scope-melding uit `d958d5b`-pad). Bestaande `context:read`-tokens zonder
  `player:read` krijgen nette 403 — de HUD-module toont dan een eenmalige hintregel i.p.v.
  te blijven pollen (stop polling na scope-403 tot settingswijziging).

## 3. Backend-implementatieplan (Fase B)

### 3.1 Exacte bestanden/functies

| Bestand | Wijziging |
|---|---|
| `packages/shared/src/companion.ts` | `COMPANION_SCOPES` += `"player:read"`; `COMPANION_DEFAULT_SCOPES` expliciet zonder player; `CompanionPlayerStateRequestSchema` (strict, leeg object); `CompanionPlayerStateResponse` + sectie-types (hergebruik `LiveBarSchema`/`CooldownStateSchema`/`TravelStatusSchema`/`UpcomingEventSchema`/`PlayerStatusSchema` uit `shared/today.ts`) |
| `apps/api/src/services/today.ts` | Sectie-fetch uit `fetchToday` herbruikbaar maken: interne helpers `fetchPlayerSections(userId, credential, caps)` teruggevend per-sectie results (bestaande `sectionFailure`/`skippedFailure`/`assemble*` ongewijzigd hergebruiken); `fetchToday` blijft gedragsgelijk (regressie via bestaande Today-tests) |
| `apps/api/src/services/companion.ts` | `getCompanionPlayerState(userId)`: credential/caps laden; per sectie try/catch → unavailable-vorm; **geen** `noApiKey`-throw (contract §2.2); last-known uit `TodayLastKnown` als stale-fallback per sectie waar toepasselijk (bars/cd/travel uit persisted payload strippen? — bewuste keuze: stale-fallback alleen als volledige sectie, gemarkeerd `stale` met oude `fetchedAt`) |
| `apps/api/src/routes.ts` | `isCompanionTokenPath` += `url.startsWith("/api/companion/player")`; route `POST /api/companion/player/state` met `assertCompanionScope(..., "player:read")` + Zod-strict body; rate-limit buckets ongewijzigd hergebruikt |
| `apps/web/src/lib/api.ts` + `CompanionSettings.svelte` | Derde scope-preset in de creatie-select („Current + Player HUD"); tokenslijst toont scopes al generiek (geen wijziging nodig) |
| Worker | **Geen wijziging** (geen nieuwe sync-resources in v1) |
| Proxy (`apps/web/.../+server.ts`) | Geen wijziging (`Authorization` forwardt al; POST gedekt) |

### 3.2 Per-sectie foutisolatie (kern van stap 1–2)

Volgorde per request: sessie ↔ token-owner uit preHandler (bestaand) → credential laden
(ontbrekend/ingetrokken ⇒ alle secties unavailable `no_api_key`) → caps normaliseren
(`normalizeCapabilitiesWithFallback`, bestaand) → secties parallel fetchen met bestaande
`sectionFailure`-vangnetten → assemblers → response met per-sectie `fetchedAt`.
Profielfout raakt alleen `player` (+ travel-deels) — bars/cooldowns-calls zijn onafhankelijk.

### 3.3 Logging/privacy

Geen payload-logging in de nieuwe service (patroon van `companion.ts`: nul logger-calls met
data); alleen bestaande request-logs (paden/statusen, `authorization` geredacteerd). Geen
tokens of Torn-waarden in logs.

### 3.4 Delta's (optioneel binnen 2.15.1, achter payload-veld)

Server-side uit bestaande uur-snapshots: energy/happy-delta t.o.v. laatste `BarsSnapshot`
en `getProgressionGlimpse`-battlestatgain — alleen als `deltas`-sectie met eigen
`state: unavailable` bij <2 snapshots. Nerve/life: expliciet **geen** delta (geen historie).
Mag in stap 3 landen of naar patch-release; blokkeert de kern-HUD niet.

## 4. Frontend-implementatieplan (Fase C)

### 4.1 Nieuwe componenten

| Bestand | Inhoud |
|---|---|
| `apps/companion/src/modules/player-hud.ts` (nieuw) | `PlayerHudModule implements CompanionModule`: `pageKinds: []`, poll-timer (45 s, visibility-gated), tick-timer (1 s), in-flight guard, backoff, dedupe op `generatedAt`; rendert strip + Player-tab via widgets; meldingen via `ctx.notify` alleen als `hudAlerts` aan (one-shot keys `type:dueAt` uit upcoming-ids, sessie-in-memory dedupe) |
| `apps/companion/src/core/api-client.ts` | `fetchPlayerState(settings)` postJson naar `/api/companion/player/state` (zelfde typed-errorpad incl. 403-servertekst) |
| `apps/companion/src/ui/shell.ts` (wijziging) | `#ts-hud-strip` container tussen nav en body; `hudStripEl()`, `setHudStripVisible()`, CSS voor strip/chips/minibars (bestaande thema-variabelen); collapse laat strip staan (§2.1) |
| `apps/companion/src/core/settings.ts` (wijziging) | Velden `hudStrip: boolean = true`, `hudAlerts: boolean = false` in schema/sanitize/defaults (additief, schemaVersion blijft 2) |
| `apps/companion/src/ui/shell.ts` settings-view | Twee checkboxes in ⚙-formulier (Strip tonen / Meldingen) naast bestaande velden |
| `apps/companion/src/main.ts` (wijziging) | Module registreren (`createPlayerHudModule`, scopes `["player:read"]` display), `BrowserNotifier`-gate van `() => false` naar `() => getSettings().hudAlerts`, module-toggles-refresh dekt `playerHud` automatisch mee |

### 4.2 State-management & rendering

- Module-state: `lastState: CompanionPlayerStateResponse | null`, `lastPollAt`,
  `skewOffsetMs`, `pollTimer`, `tickTimer`, `inFlight`, `failureBackoffUntil`,
  `alertedKeys: Set<string>`. Geen globale mutable exports; context via `ModuleContext`
  (bestaand patroon, Market als referentie voor inFlight/dirty-retry).
- Tick-render: herberekent remaining per render uit `endsAt/fullAt` − (`Date.now()+skew`);
  geen netwerk. Bij `document.hidden`: timers pauzeren (zichtbaar-worden ⇒ directe poll).
- **States:** loading (eerste poll: strip-skelet „—"), live, stale (label + leeftijd),
  unavailable per sectie (hintregel: permissie/key ontbreekt → verwijs naar TornScope-web),
  scope-denied (eenmalige hint + polling stop tot settings-save), network/server (laatste
  goede staat + verouderd-label), disabled-instance (404 → `disabled`-melding zoals Market).
- **Toegankelijkheid/breedte:** strip-tekst gebruikt bestaande `.ts-*` klassen; minibars zijn
  divs met breedte-% (geen canvas); contrast via bestaande thema-variabelen; paneelbreedte
  ongewijzigd (380 px), strip wrapt naar 2 regels op smalle breedte.

### 4.3 Integratie met Market

Geen gedeelde rendercontainer meer nodig (strip apart). Market blijft ongewijzigd werken:
registry-dispatch stuurt beide modules aan; HUD negeert pagina-kind en gebruikt dispatch
alleen als poll-triggersignaal (§2.3). Settings-open (1.8A-split) blijft onaangetast:
HUD-renders gaan naar strip/moduleBody, nooit settingsBody.

## 5. Scope-uitgifte (web)

- `CompanionSettings.svelte`: scope-preset-select krijgt derde optie
  „Current + Player HUD" → scopes `[context:read, watchlist:write, player:read]`;
  bestaande twee opties ongewijzigd. Module-overzichtstekst bijwerken (Player HUD: beschikbaar,
  vereist `player:read`).
- Server: `CompanionTokenCreateSchema.scopes` accepteert `player:read` automatisch via de
  enum-uitbreiding; service-sanitize ongewijzigd. Bestaande tokens: ongewijzigd.

## 6. Test- en acceptatieplan (Fase D)

| # | Test | Niveau/bestand | Acceptatie |
|---|---|---|---|
| T1 | Bars live (4 bars, over-cap, fullAt-conversie) | API-integratie `apps/api/tests/companion.test.ts` | payload==Today-semantiek, `fetchedAt` vers |
| T2 | Cooldowns ready/active (`endsAt` absoluut) | idem | ready ⇒ `endsAt:null`, active ⇒ toekomstige `endsAt` |
| T3 | Travel live + unavailable-pad | idem | state/country/landsAt; zonder cap `requiredAccess` |
| T4 | Gedeeltelijke fout (bars ok, cooldowns Torn-fout) | idem (stubtransport) | bars live, cooldowns unavailable m/reden; geen 500 |
| T5 | Ontbrekende data/geen key | idem | alle secties unavailable `no_api_key`, HTTP 200 |
| T6 | Verouderde data | idem | last-known ⇒ `stale` + oude fetchedAt zichtbaar |
| T7 | Token zonder `player:read` | idem | 403 + scope-tekst; client toont forbidden-hint |
| T8 | Token mét `player:read` | idem | 200 volledig contract; read-only-token (alleen context) krijgt 403 |
| T9 | Bestaande tokens backward-compat | idem | oude tokens (zonder player) blijven context/watchlist werken; creatie zonder scopes = legacy-default |
| T10 | Poll alleen zichtbaar; 45 s-cadans | client-unit (fake timers) | hidden ⇒ geen calls; visible ⇒ directe poll; geen calls bij module uit |
| T11 | Tick zonder netwerk | client-unit / harness S10 | remaining daalt lokaal; request-teller stabiel |
| T12 | Timer cleanup | client-unit | destroy/settings-off ⇒ timers weg, geen renders meer |
| T13 | SPA-navigatie triggert geen storm | harness S10 | pushState → max 1 poll (20 s-dedupe), geen dubbele strip |
| T14 | Modulewissel strip↔tab | harness S10 | strip persistent over tabs; settings-open strip stabiel (S9 blijft groen) |
| T15 | Geen Market-regressie | volledige harness S1–S9 + unit | alles groen ongewijzigd |
| T16 | Geen extra Torn-calls | API-test (teller op torn-stubfetch) | player/state doet ≤ bestaande Today-calls, gedeeld via cache/single-flight |
| T17 | Scope-stopgedrag client | client-unit | 403-scope ⇒ polling stopt tot settings-save, hint zichtbaar |

Gates per stap: gerichte suites lokaal; vóór merge volledige CI (verify + docker) zoals Fase 1.7B.

## 7. Gefaseerde implementatievolgorde (Fase E)

| Stap | Inhoud | Afhankelijkheden | Risico | Definition of Done |
|---|---|---|---|---|
| 1 | Shell-strip-slot (+ CSS, `hudStripEl`, settings-velden sanitize) | — | Laag (shell-refactor; S5/S9-harness als vangnet) | Strip-container rendert leeg; collapse/nav/settings ongewijzigd groen (S5, S9) |
| 2 | Backend `player/state`: shared DTO, sectie-assemblers uit Today hergebruikt, degradatiecontract, `player:read` in enum + route + padpredicaat | 1 (onafhankelijk te bouwen, volgorde backend-veilig) | Middel (today.ts-refactor raakt bestaande Today — regressietests verplicht) | T1–T9 groen; Today-bestaande tests ongewijzigd groen |
| 3 | Scope-enforcement & uitgifte: Settings-preset, defaults expliciet, 403-gedrag | 2 | Laag | T7/T8/T9 groen; bestaande tokens onaangetast (DB-snapshotvergelijking in test) |
| 4 | Frontend HUD-module: poll/tick/state-machine, strip-render, Player-tab, unavailable/stale-states | 1, 2, 3 | Middel (timer-gedrag) | T10–T14 groen in unit + harness S10 |
| 5 | Polling/countdown lifecycle-hardening: visibility, backoff, dedupe, notify-opt-in, cleanup | 4 | Middel | T10–T12, T17 groen; geen timerlek bij teardown (harness-assert) |
| 6 | Regressiepack: volledige suites, harness S1–S10, Market ongewijzigd | 4, 5 | Laag | Alle gates groen lokaal |
| 7 | Browser- + live-validatie: fixture-uitbreidingen + hertest op testinstance (token met player:read, geen-key-degradatie, scope-403-beeld) | 6 | Middel (live markup/data-schaarste) | §18-achtige live-checklist getekend; geen productieaanraking |

Volgorde-noot: scope-enum en endpoint landen samen (stap 2) zodat er nooit een issuable
scope zonder enforcement bestaat; de gebruikersinterface-preset volgt in stap 3/4.

## 8. Risico's en afhankelijkheden (samenvatting)

- **Strip-slot in de shell** is de enige structurele verbouwing; volledige harness (S1–S10)
  is entreecriterium per stap.
- **Today-refactor** mag `getToday` gedragsneutraal houden — bestaande Today-tests zijn het vangnet.
- **Bucket-deling:** Market + HUD delen 120/min/token; 45 s-cadans = ~1,3/min/tab — ruim binnen.
- **Geen DB-migratie** in dit plan; nerve/life-historie en live chain zijn bewust géén scope.

## 9. Definitief advies

## **GO**

De vier voorwaarden uit Fase 1.9 zijn in dit plan als harde stappen/gates ingebouwd
(strip-slot §2.1/stap 1, degradatiecontract §2.2/stappen 2–3, cadans §2.3/stap 5,
scope-timing §2.4/stappen 2–3). Er is geen onderzoeksblokker over: alle benodigde data,
assemblers en contracten bestaan al; de enige nieuwe oppervlakken zijn het endpoint,
de scope en de strip. Implementatie kan starten zodra expliciete toestemming volgt —
zonder dit plan te wijzigen.

---

*Fase 2.0 oplevering — alleen planning. STOP: wacht op expliciete toestemming voor 2.15.1-implementatie.*
