# TornScope Companion 2.15.1 — Player HUD

> **Status: DRAFT (Fase 2.11 voorbereiding). Niet gepubliceerd. Versienummers in de
> manifests zijn nog niet gewijzigd; publicatie volgt pas na het releasebesluit.**

## Summary

The Companion gains a Player HUD: your energy, nerve, happy and life bars,
drug/medical/booster cooldowns, travel status and upcoming timers — in a
compact strip that stays visible alongside the Market module on every Torn
page. Data comes from the existing TornScope backend (Today cache) through a
new narrowly-scoped `player:read` pairing scope; the userscript still holds
no Torn API key, makes no Torn calls of its own and performs no gameplay
actions. Missing permissions or data degrade per section with an honest
reason — never fabricated zeros.

## Added

- **Player HUD strip** — always-visible summary under the panel header:
  four resource bars (current/max, over-cap badge, full countdown),
  cooldown chips with live countdowns, travel landing line.
- **Player tab** — detail rows per section: bars with regen rates and full
  times, cooldowns with absolute end times, travel status, player status
  (hospital/jail notices take priority), upcoming timers, and a freshness
  footer. Unavailable sections explain themselves (missing key permission,
  no API key, stale data) instead of rendering empty cards.
- **`player:read` scope** — new token scope gating exactly one endpoint,
  `POST /api/companion/player/state`. Existing tokens keep their rights;
  the scope is never granted implicitly (Settings preset
  "Current + Player HUD" issues it explicitly). No database migration.
- **Countdowns without network chatter** — 45-second visibility-gated
  polling against the shared Today cache plus a 1-second local tick from
  absolute server timestamps (skew-corrected), so timers count down even
  between polls and no extra Torn API calls are made.
- **HUD settings** — strip on/off and opt-in browser notifications for
  imminent timers, stored in the existing Companion settings (schema v2,
  backward-compatible defaults).

## Improved

- **Authentication errors are precise** — an invalid/expired/revoked token
  is now 401 with the server's reason, distinct from a genuine 403 scope
  denial; the panel surfaces the server wording.
- **Web proxy forwards Authorization** — Companion Bearer requests now
  reliably reach the API through the web proxy (previously dropped,
  breaking all pairing in real browsers; fixed in 2.15.1).

## Known limitations

- Nerve and life have no persisted history in TornScope, so no deltas or
  trends are shown for them. Snapshot-based deltas may follow in a later
  release.
- No live chain data exists in TornScope; the HUD intentionally shows no
  chain widget. Historical chain context belongs to the planned Faction
  module (2.15.3).
- Events feed is not part of the HUD; server-side notifications remain the
  alerting surface (browser notifications from the HUD are opt-in and
  display-only).
- Bazaar recognition on a stocked bazaar is fixture-validated; live
  validation requires an account with listed items.
