# Companion — Settings-modal sluit bij timer-tick: bugfix-rapport

Datum: 2026-12-14. Branch: `fix/companion-settings-timer-unmount`
(base: `main` @ `ced7b3611710a763df06054e5f07a2b9a78f3df3`). Lokale commits,
niet gepusht, geen PR (conform opdracht). Productie (Companion 2.15.1 /
backend 2.14.3) is niet aangeraakt.

## 1. Bugbeschrijving

De Settings-interface van de TornScope Companion sluit op Travel en Home
automatisch na ~1–2 seconden, samenvallend met een wekelijkse timer-tick.
Op Inventory en Computer blijft Settings geopend. Getypte invoer in het
formulier gaat daarbij verloren.

## 2. Reproductiestappen (geprobeerd)

Test A–D uit de opdracht zijn in de Playwright-fixtureharness voorbereid en
in meerdere varianten uitgevoerd (zie §5): statische pagina, 1s-DOM-churn
(childList), signature-churn op de market-pagina, innerHTML-swap +
`replaceState` per seconde, body-innerHTML-swap, en echte muis/toetsenbord-
invoer. **De exacte echte-Torn-trigger is in de fixtureomgeving niet te
reproduceren: Settings bleef in alle varianten 6s open met invoer behouden**
(except de destructieve documentElement-swap, zie §5). Echte Torn +
Tampermonkey-compatibiliteit in een live browser: **NOT TESTED** (geen
live-Torn-omgeving in deze werkomgeving beschikbaar; de harness bewijst
fixturegedrag, geen TM-isolated-world- of Torn-DOM-gedrag).

## 3. Componentarchitectuur

```
main.ts bootstrap
 ├─ CompanionShell (ui/shell.ts)          ← eigenaar settings-state
 │    ├─ head (titel, status, ⚙ gear, collapse-toggle)
 │    ├─ nav (moduleknoppen, herbouwd bij setModules)
 │    ├─ hudStrip (Player HUD, sibling — nooit in body)
 │    └─ body (.ts-body)
 │         ├─ moduleBody (market/HUD-tab renders → clearBody())
 │         └─ settingsBody (formulier; ts-hidden ↔ moduleBody)
 ├─ ModuleRegistry ─ MarketModule (pageKinds: itemMarket/bazaar/trade)
 │                 └ PlayerHudModule (pageKinds: [] = alle pagina's)
 └─ PageLifecycle (MutationObserver op <body>, debounce 400ms;
                   hashchange/popstate/push+replaceState → dispatch)
```

Beantwoording van de architectuurvragen:

1. **Settings open/closed-state:** `CompanionShell.settingsOpen`
   (privé-boolean, `ui/shell.ts`), gespiegeld in de `ts-hidden`-klassen van
   `settingsBody`/`moduleBody`.
2. **Beheerder:** uitsluitend `CompanionShell` (`showSettings` /
   `closeSettings`); openen via gear-click (toggle in shell) of GM-menu.
3. **Her-mount bij tick:** nee per constructie — settingsBody is een
   apart, permanent DOM-subtree (1.8A-split); module-renders wissen alleen
   `moduleBody`.
4. **Bovenliggende component opnieuw opgebouwd:** de shell wordt eenmalig
   geconstrueerd; alleen nav-knoppen worden herbouwd bij `setModules`
   (bootstrap/save), de head/formulieren nooit.
5. **Component-`key`:** geen framework-keys (handmatige DOM).
6. **Store-reset:** geen centrale store; settings leven in de shell +
   GM-storage via callbacks. HUD/market hebben eigen module-state.
7. **`onClickOutside`/focus-handlers:** geen. Enige click-handlers:
   gear (toggle, stopPropagation), collapse-toggle, head (collapse-toggle),
   nav-knoppen, formulierelementen. Geen blur/focusout-handlers.
8. **Root opnieuw gerenderd:** nee, behalve destructie van het host-node
   zelf door externe DOM-vervanging (zie §5).

Timerketen (Travel/Home): Torn-DOM-mutaties per seconde →
`PageLifecycle` (debounce 400ms) → `dispatch()` → op kind-null-pagina's
`shell.showMessage` (moduleBody) + modules `onPage`. Daarnaast loopt de
HUD-tick elke seconde (`tickTimer` → `render()` → strip herbouwen +
eventueel Player-tab in moduleBody). Inventory/Computer-pagina's muteren
vrijwel niet (geen dispatch-druk) en de marktmodule toont daar geen
periodieke updates — maar de HUD-tick loopt overal, wat aantoont dat de
tick zelf het formulier niet kan sluiten in deze code (zie §5).

## 4. Exacte root cause

| Onderdeel | Bevinding |
|---|---|
| Settings-state owner | `CompanionShell.settingsOpen` + `settingsBody`/`moduleBody`-klassen |
| Timer-state owner | `PlayerHudModule` (1s tick, 45s poll); Torn-timer is extern |
| Timer-update interval | HUD-tick 1000ms; lifecycle-dispatch debounce 400ms na mutaties |
| Settings unmount bij tick | **Niet waargenomen** in harness (V1–V6, V8); instrumentatie toonde nul `closeSettings`/`setCollapsed(true)`-aanroepen tijdens ticks/churn/dispatch |
| Parent unmount bij tick | Alleen bij documentElement-vervanging (V7): volledig host verdwijnt |
| State reset | Geen store; formulier leeft in settingsBody-DOM |
| Event-handler betrokken | Geen externe handler gevonden; gear-toggle is de enige sluitroute |
| **Exacte root cause** | **NOT TESTED (live Torn/TM-trigger niet gereproduceerd).** Bewezen mechanisme-klasse: externe verwijdering/vervanging van het host-node (V7) vernietigt paneel + open formulier definitief zonder herstel, omdat de shell het host nooit opnieuw aan de DOM bevestigt. Daarnaast twee latente paden gedicht: gear/toggle-focusheractivering (Space/Enter) en `showSettings`-heraanroep die getypte invoer wist. |

Met andere woorden: in de fixtureomgeving is er géén tick-pad dat Settings
sluit (getraceerd met tijdelijke logging in `closeSettings`/`setCollapsed`/
`showSettings`: alleen de verwachte open-aanroepen). De enige in de harness
aantoonbare verdwijning is host-destructie. De live Torn-trigger (Torn SPA-
churn/Tampermonkey-isolatie) blijft expliciet **NOT TESTED**; de fix dekt
die klasse + de latente paden structureel af zonder het bestaande gedrag te
veranderen.

## 5. Bewijs van de oorzaak

Instrumentatie (tijdelijke `console.log`-tracing in scratch, daarna
verwijderd) + varianten V1–V8 in de browserharness, settings geopend +
marker-waarde getypt, 6s observatie:

| Variant | Omstandigheid | Resultaat |
|---|---|---|
| V1 | Statisch (index), alleen HUD-ticks | Blijft open, waarde behouden |
| V2 | 1s childList-churn (div append/remove) | Blijft open |
| V3 | Market signature-churn (rij append/remove) | Blijft open |
| V4 | innerHTML-swap container + `replaceState`/s | Blijft open (16 ticks getraceerd, nul close-aanroepen) |
| V5 | `replaceState`/s op marketpagina | Blijft open |
| V6 | Body-innerHTML-swap per seconde | Blijft open, paneel intact |
| V7 | `documentElement.innerHTML`-swap per seconde | **Paneel + settings verdwenen** (host niet meer in DOM) |
| V8 | Echte muis (CDP-boxmodel) + toetsenbord + churn | Blijft open, invoer behouden |

Faalslag-bewijs voor de fix: met de shell-fix tijdelijk teruggedraaid faalt
nieuwe regressietest S14 op de host-verwijderingschecks
(`present=false, value="", mark=null`); met de fix: 67/67 groen.

## 6. Gekozen oplossing

Minimale, structurele hardening in `apps/companion/src/ui/shell.ts`
(alleen daar; geen productiecode elders, geen timerwijzigingen):

1. **Host-survival:** een `MutationObserver` op `document.documentElement`
   bevestigt het host-node opnieuw als externe pagina-churn het heeft
   losgekoppeld — hetzelfde node, dus settings-state en getypte invoer
   overleven intact. Observer wordt in `destroy()` losgekoppeld.
2. **Gear/toggle-blur na click:** voorkomt dat een gefocuste knop later via
   Space/Enter onbedoeld opnieuw wordt geactiveerd (settings toggle/collapse).
3. **`showSettings`-herbetredingsguard:** als Settings al open is, wordt
   alleen uitgeklapt en niet herbouwd — getypte maar niet-opgeslagen invoer
   blijft behouden (bijv. GM-menu-heraanroep).

Timers blijven ongewijzigd (geen vertraging, geen uitschakeling, geen
geforceerd heropenen). Normale re-renders blijven moduleBody-only.

## 7. Gewijzigde bestanden

- `apps/companion/src/ui/shell.ts` — host-survival-observer, blur na
  gear/toggle-click, showSettings-guard, destroy-cleanup.
- `apps/companion/tests/browser/run.mjs` — nieuwe scenario S14 (7 checks).
- `docs/roadmap/COMPANION-SETTINGS-TIMER-BUG.md` — dit rapport.

## 8. Toegevoegde regressietests (harness S14)

1. Settings opent via gear; marker + node-expando gezet in token-input.
2. Na ≥5 HUD-ticks + 1s page-churn-dispatches: settings open, waarde en
   node-identiteit behouden (geen remount — expando-intactheid bewijst het).
3. Externe verwijdering van `#ts-companion-host`: host wordt opnieuw
   bevestigd; settings + getypte waarde + node-identiteit overleven.
4. Handmatig sluiten (gear) blijft gesloten over volgende ticks.
   (Dekt opdracht-tests 1, 2, 5, 7; Inventory/Computer-equivalenten zijn de
   bestaande S9-scenario's op market- en non-marketpagina's; timer-cleanup
   bij verlaten/terugkeren is gedekt door bestaande HUD-lifecycletests
   S12 + unit `player-hud.test.ts`.)

## 9. Testresultaten (vóór/na)

| Controle | Vóór fix | Na fix |
|---|---|---|
| S14 host-verwijdering (2 checks) | FAIL (settings weg) | PASS |
| S14 ticks/churn/handmatig sluiten | PASS (al groen — karakterisatie) | PASS |
| Volledige browserharness | 60/60 (S14 bestond niet) | **67/67** |
| Companion unit tests (7 files) | 59/59 (ongewijzigd) | 59/59 |
| Companion typecheck / lint | — | exit 0 / exit 0 |

Commando's: `pnpm --filter @tornscope/companion build`,
`pnpm --filter @tornscope/companion test:browser` (Chromium + userspace
libs), `pnpm vitest run apps/companion/tests/…`,
`pnpm --filter @tornscope/companion typecheck`, `pnpm lint`.

## 10. Resterende risico's

- **Live Torn/Tampermonkey-trigger: NOT TESTED.** De exacte sluit-trigger
  in de echte Torn-omgeving is in de fixtureharness niet te reproduceren;
  als Torn/TM een ander destructiepatroon gebruikt (bijv. volledige
  body-vervanging inclusief observer-verlies), kan een restant bestaan.
  Aanbevolen live-check na een volgende release: Settings openen op
  Travel/Home, 60s observeren, invoer behouden controleren
  (`docs/roadmap/COMPANION-LIVE-TEST.md`).
- Host-observer voegt een lichte, correct afgebroken observer toe op
  `<html>` (alleen childList); geen interval-duplicatie mogelijk
  (single-shot constructie + destroy-disconnect).
- Als Torn het host-node structureel elke seconde verwijdert, herbevestigt
  de observer het met een zichtbare flits per seconde — nog steeds strikt
  beter dan verdwijning, maar de live-check moet dit uitwijzen.

## 11. Advies voor opname in de 2.15.2-release

**JA — geschikt.** De wijziging is klein, beperkt tot de shell,
gedragsbehoudend voor alle bestaande scenario's (harness 67/67 incl.
S1–S13) en dekt de enige aantoonbare verdwijningsklasse plus twee latente
sluitpaden af. Voorwaarde aan de releasekant: de companion-versiebump naar
2.15.2 moet wél gebeuren (buiten scope van deze bugfix-branch), anders
bereikt de fix bestaande installaties niet via auto-update. Live-check op
Travel/Home na uitrol blijft aanbevolen (zie §10).

---

## Publicatie-update (2026-12-14)

Deze fix is gepubliceerd als onderdeel van **Companion 2.15.2**
(tag `companion-v2.15.2` → commit `13ef9fc…`, dezelfde inhoud als
`af71eb2`-boom). Release:
https://github.com/Cyxno/tornscope/releases/tag/companion-v2.15.2
(artifact SHA-256 `013c235b0a29c359dd5c7a6fc77064aae132b9857b24809ef826aa52b8d52eb1`,
onafhankelijk geverifieerd). De live-test in de echte Torn/
Tampermonkey-omgeving blijft **NOT TESTED** tot de procedure in
`docs/roadmap/COMPANION-LIVE-TEST.md` is uitgevoerd.
