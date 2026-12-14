# Companion Live Test — Settings-Timer Bugfix (2.15.2)

Status: **NOT TESTED** — Companion 2.15.2 is gepubliceerd (2026-12-14),
maar nog niet live geïnstalleerd/getest; de bijbehorende app-uitrol is
op 2026-12-14 geblokkeerd op GHCR-authenticatie (productie nog 2.14.3).
Dit document is de uit te voeren procedure. Geen enkele uitkomst
hieronder mag als PASS worden gemarkeerd voordat de procedure
daadwerkelijk is doorlopen.

## Voorwaarden

- Companion 2.15.2 geïnstalleerd in de userscript-manager (updatepad:
  bestaande 2.15.1-installatie ontvangt 2.15.2 via `@updateURL`; verifieer
  dat de manager de nieuwe versie toont vóór het testen).
- Torn ingelogd in dezelfde browser; panel zichtbaar (⚙ in de header).
- Stopwatch/timer bij de hand; eventueel console-tabblad open voor
  foutmeldingen (geen secrets typen/loggen).

## Procedure per pagina (Home, Travel, Inventory, Computer)

Herhaal onderstaande stappen voor elk van de vier pagina's:

1. Navigeer naar de pagina en wacht tot de pagina stabiel is.
2. Open Settings via de ⚙-knop in de Companion-header.
3. Typ een herkenbare marker in het veld **Pairing token**
   (bijv. `LIVETEST123` — niet opslaan/verwijderen uit de echte waarde:
   noteer de bestaande waarde vooraf en herstel die na de test).
4. Wacht **minimaal 60 seconden** zonder te klikken.
5. Controleer:
   - Settings-formulier is nog zichtbaar/geopend;
   - de getypte marker staat nog in het veld;
   - het paneel knippert niet herhaaldelijk (host-recreatie/flikkering
     observeren en zo nodig met schermopname vastleggen);
   - er is geen dubbele overlay/paneel zichtbaar.
6. Klik **Close**; controleer dat Settings gesloten blijft (ook na
   nogmaals 10s wachten).
7. Navigeer tussen Companion-tabbladen (Market ↔ Player) en controleer
   dat er geen dubbele overlays ontstaan en de HUD-strip normaal blijft.

Specifiek per pagina letten op:

- **Travel:** laat de reistimer minstens 60s meelopen tijdens stap 4.
- **Home:** laat de periodieke verversingen (o.a. energie-timers in de
  zijbalk) minstens 60s meelopen tijdens stap 4.
- **Inventory / Computer:** controletest — zelfde procedure, geen
  periodieke updates verwacht.

## Resultaten (in te vullen na uitvoering)

| Pagina | Settings blijft 60s open | Invoer behouden | Handmatig sluiten blijft | Geen flikkering/dubbele overlay | Status |
|---|---|---|---|---|---|
| Home | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| Travel | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| Inventory | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| Computer | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |

## Mislukcriteria

- Settings sluit vanzelf binnen de 60s (met of zonder tick-synchronisatie):
  FAIL — noteer de exacte pagina, het tijdstip t.o.v. de laatste
  timer-tick en eventuele consolefouten; escaleren als nieuwe bug.
- Getypte marker verdwijnt zonder sluiten: FAIL (formulierreset).
- Paneel verdwijnt volledig: FAIL (host-destructie — noteer welke
  Torn-actie voorafging).
- Dubbele overlays na tabwissel: FAIL.

## Uitrol-update (2026-12-14)

De productie-backend is inmiddels bijgewerkt naar TornScope 2.15.2
en Companion 2.15.2 is gepubliceerd. De live-test hierboven is nog
**niet** uitgevoerd — alle statussen blijven NOT TESTED tot de
procedure in een echte Torn/Tampermonkey-omgeving is doorlopen.
