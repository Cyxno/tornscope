# Concept A — Intelligence Command Center

Prototype: `/challenge/a` · Branch: `feat/ui-redesign-2.13.0-design-challenge` (2.12.0 base)
Screenshots: [desktop dark](screenshots/concept-a/concept-a-desktop-dark.png) ·
[desktop light](screenshots/concept-a/concept-a-desktop-light.png) ·
[mobile dark](screenshots/concept-a/concept-a-mobile-dark.png) ·
[mobile light](screenshots/concept-a/concept-a-mobile-light.png) ·
[full page](screenshots/concept-a/concept-a-desktop-dark-full.png) ·
[rail expanded](screenshots/concept-a/concept-a-rail-expanded.png)

## Visual identity
A disciplined operations console: blue-graphite surfaces (`#0b0e12` field,
`#11161d` panels, `#223040` hairlines), mono tabular numerals, 10px tracked
micro-labels, accent reserved for the live line/active states. Light mode is a
washed console (cool grey field `#e9edf1`, white panels, firmer blue-grey
lines) — separately tuned, not inverted.

## Navigation architecture (the structural bet)
No permanent labelled sidebar. A **64px icon rail** carries every route
(section groups from the existing nav model); hovering/focusing it **expands
to 252px and pushes the workspace** (animated padding, labels fade in).
Mobile replaces the rail with a bottom command tab bar. A sticky **command
bar** owns period presets, the Compare switch, the concept switcher, player
identity and the alerts bell with unread count.

## Composition & hierarchy
Workspace + **inspector column** (the Datadog move): the main column answers
“where am I?” — divided KPI strip (net worth + sparkline, change, true
income, true costs), integrated 320px trajectory chart whose header carries
series statistics (OPEN/HIGH/LOW/CLOSE computed from the series), then
Today-drivers and Progression-signal worksheets. The 332px inspector holds
live status bars/timers, Needs Attention, Goals progress and Recent activity
— live state is persistently visible without pushing history down the page.

## Charts & KPIs
Chart is a worksheet, not a picture: mean line, high/low pins, dual-zone
tooltip, series stats in the header, cash/asset context in the footer rule.
KPIs are divided cells with mono numerals and one-line semantic subtexts —
no identical tiles, no shadows-as-depth.

## Strengths
- Best information density and scannability; every route reachable in one hover.
- Live state never scrolls away (inspector); power users read at a glance.
- Scales to all ~25 routes with zero new IA; mobile tabs are a proven pattern.

## Trade-offs
- Closest of the three to a “monitoring product” idiom — powerful, but the
  least ownable identity; a TornScope user may read it as a better admin tool.
- Density punishes narrative: history is data here, never a story.
- Hover-expansion needs a touch fallback (mobile tabs cover it, tablet less so).

## Anti-superficial check vs 2.12.0
Nav changed (icon rail + push-expand + command bar + inspector IA) ✓ ·
composition changed (workspace/inspector) ✓ · hierarchy changed (strip →
chart → worksheets, live exiled to inspector) ✓ · KPIs divided mono cells ✓ ·
viz integrated with stats header ✓ · space used as console grid ✓ · identity:
cool-graphite mono console — distinct but genre-familiar ~ · mobile: own tab
bar + stacked strip ✓ · light: designed cool console ✓ · “different
generation?” — **clearly yes operationally, moderately as brand**.
