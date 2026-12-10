# Navigation architecture

## Masthead (every route)
Newspaper front-page furniture, in-flow (not fixed): three tap targets ≥36–44px.

- **Dateline row** — display-zone date · player name · level · environment chip;
  centered serif **TornScope** wordmark (→ Overview); right cluster: sync pill
  (live dot + label, → `/sync`), alerts bell with unread count (→ `/alerts`),
  gold-outlined **Sections** button (→ `/sections`), identity chip (→ `/settings`).
- **Gold double rule**, then the **section row**: Overview · Economy ·
  Progression · Combat · Timeline · Today — small-caps, active link gold-underlined.
- **LiveStatusStrip** sticks beneath it on scroll (`sticky top-0`, slim):
  bars + relative timers + ready chips + “Today →”. One `/today` fetch on mount
  (server SWR/single-flight unchanged; Overview keeps its cache-first flow);
  applies the same plausible server-clock offset guard as Overview; hides
  silently when live data is unavailable. Never polls.

Mobile: wordmark + alerts/Sections/identity row, dateline collapses to the
player name, section row scrolls horizontally (no shrink), live strip scrolls
horizontally with tracks hidden <sm. No bottom tab bar — the page-shell’s
tab-bar padding reservation was removed.

## Sections Index (`/sections`)
The contents page. Every route in the pinned nav model (`lib/nav.ts`,
filesystem-verified by `nav.test.ts`) appears exactly once under five desks,
each a ruled list with a one-line description and a “Reading” marker on the
current page:

| Desk | Routes |
|---|---|
| Finance | Economy `/money`, Stocks, Travel |
| Character | Progression, Energy, Education, Merits, Drugs |
| Play | Combat, Crimes, Faction, Activity, Casino, Rewards & games, Rewards, Hunting |
| Record | Today, Timeline, Logs, Insights, Goals |
| System | Alerts, Settings, Sync, System health, Changelog, Sections, Welcome (first run) |

`/sections` joined the model as a persistent affordance (masthead button),
keeping the exactly-once invariant; IA/hrefs/ids for all existing routes are
unchanged. Onboarding redirect explicitly exempts `/sections` (and settings)
so contents/settings are never trapped behind first-run.

## Footer (colophon)
Double rule, serif-italic tagline (“Play Torn. Track everything. Understand
your progress.”), Sections/Sync/Settings/Contact links, then the production
status/maintainer line (exact original contact title text retained).
