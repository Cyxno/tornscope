# Route migration inventory

All 28 pre-existing page routes migrated + 1 new route (`/sections`).
Faction subroutes remain 308 redirects (`?tab=oc`, `?tab=wars`) — verified.
Status key: **R** = composition rebuilt · **P** = polished via shared editorial
components + targeted template edits · logic/endpoints/state preserved on all.

| Route | Group | Status | Notes |
|---|---|---|---|
| `/` Overview | G1 | R | Headline figure, Then & Now, lede+drivers ledger, brief stats, Bulletin rail; cockpit load logic intact; LiveNow panel retired to layout strip |
| `/sections` | G1 | R (new) | Contents index by desk (see 02-NAVIGATION) |
| shell (masthead/strip/footer) | G1 | R | Sidebar/header/tab-bar retired |
| `/progression` | G2 | R | Headline total figure, Then & Now, EditorialSection A, figure-wrapped chart, milestone rail, energy medallion |
| `/energy` | G2 | P | Hero chart as EditorialFigure |
| `/education` | G2 | P | Serif reward figures |
| `/merits` | G2 | P | Open-canvas effects section; **mobile overflow in AccountEffects grid fixed** (explicit 1-col track) |
| `/drugs` | G2 | P | Squared provenance bar |
| `/money` Economy | G3 | R | Headline balance figure, EditorialFigure charts, reconciliation bridge bar, ledger untouched |
| `/stocks` | G3 | P | EditorialSection ledger + sort in header |
| `/travel` | G3 | P | Display-figure hero, chart as figure |
| `/combat` | G4 | R | Facing ruled directions + vs medallion, single-statement footer stats, figure charts, opponent mini-bars |
| `/crimes` | G4 | P | Charts as figures, success mini-bars |
| `/faction` | G4 | P | Overflow hardening (truncate/wrap) |
| `/activity` | G4 | P | EditorialSection primary table |
| `/rewards-games` | G4 | P | Ruled destination columns |
| `/rewards` | G4 | P | EditorialSection + captions |
| `/casino` | G4 | P | EditorialSection + standfirst |
| `/hunting` | G4 | P | EditorialSection + captions |
| `/today` | G5 | R | Editorial day report; live board via deriveLiveBoard ruled rows; Daily/Weekly reports in EditorialSections |
| `/insights` | G5 | P | EditorialSections, ruled records/shifts lists |
| `/goals` | G5 | P | Ruled goal rows, serif figures |
| `/timeline` | G5 | P | Serif day-group headers, firmer rules |
| `/logs` | G5 | P | Dense table kept dense (min-width scroll on mobile) |
| `/alerts` | G6 | P | Ruled tab rail; unread = gold rule + dot + word (via scoped `:global` frame on AlertsInbox — see audit exceptions) |
| `/settings` | G6 | P | Shell polish only; forms/tabs/`?tab=` intact |
| `/sync` | G6 | P | Serif fleet-pulse headline + last-success dateline |
| `/system` | G6 | P | Ruled service rows |
| `/changelog` | G6 | R | Dated-article entries (no fabricated dates — version headlines) |
| `/welcome` | G6 | P | Editorial cover + numbered ruled steps; flows identical |
| `+error` | G6 | P | Editorial error notice, recovery links |

Screenshots: `screenshots/before/` (113: 28 routes × 4 + Overview full) and
`screenshots/after/` (125: 29 routes × 4 + flagship full pages), identical
data/viewports. Route integrity: all 29 routes HTTP 200; both faction
redirects 308 intact.
