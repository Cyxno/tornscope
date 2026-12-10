# TornScope 2.12 — Baseline & Complete UI Audit

**Baseline:** `main` @ `9b836aa` (`docs(2.11.0): record final-tree validation in
release notes`), tag `v2.11.0` points at the same tree. Working tree was clean
before this branch (`feat/ui-refresh-2.12.0-prototype`) was cut from it.
**Method:** read-only source audit of every route and shared component on
2026-12-10, plus live screenshots of the 2.11.0 build against the built-in
demo seed (`screenshots/before/`).

## 1. Architecture baseline (verified, not assumed)

| Layer | Reality |
|---|---|
| App | SvelteKit 2 (`@sveltejs/kit ^2.27`), Svelte 5 runes, Vite 7, adapter-node |
| CSS | Tailwind CSS 4 (`@tailwindcss/vite`), `@theme inline` mapping runtime `--ds-*` custom properties to utilities — theme/accent/canvas/density restyle the whole product from `<html data-*>` attributes |
| Charts | ECharts 6 via one wrapper (`lib/components/Chart.svelte`); shared option fragments in `lib/charts.ts`; palettes in `lib/chart-palettes.ts`; canvas-safe accent colors in `lib/chart-colors.ts` (legacy `rgba()` only — zrender rejects modern syntax) |
| Icons | **No icon package.** `lib/components/Icon.svelte` is a custom inline 24×24 / 1.75px-stroke set (35 icons) whose paths follow the Lucide style. The brief's "Lucide iconography" is therefore satisfied by extending this set, not by adding a dependency |
| Fonts | `@fontsource-variable/inter` (UI) + `@fontsource-variable/newsreader` (editorial display), self-hosted |
| Theme | Browser-local (`localStorage tornscope.appearance.v1`), applied pre-paint by `static/appearance-bootstrap.js`; reactive mirror in `lib/appearance-state.svelte.ts`. Dark is default; light is a designed theme, not an inversion. 7 accent presets × dark/light, 7 canvas presets, compact density, motion preference |
| Data | Fastify API + PostgreSQL (Prisma) + worker; web proxies `/api/*` same-origin. **This project changes none of it.** |
| Shell | `NavRail` (desktop, icon-only lg–xl, labelled ≥xl) + `Header` context bar + `MobileNav` bottom tabs/More sheet (<lg). One semantic nav model (`lib/nav.ts`), test-pinned: every route exactly once, hub-first families |

**Design-system state:** v0.2 "precision calm" already exists in
`apps/web/src/app.css` (warm graphite, serif display + sans UI, hairline
borders, tonal surfaces, restrained teal accent, tabular numerals). It is
real and mostly followed — the audit below is about *inconsistency of
application*, not absence. 2.12 is a refinement pass on a working system,
not a rebrand (see `01-DESIGN-SYSTEM.md` §1).

## 2. Component inventory

### Shared primitives (exist, canonical)
`Panel` (surface/outlined/quiet), `PageHeader`, `Stat`, `DeltaChip`,
`ConfidenceBadge`, `ProvenanceBadge`, `Chart`, `SegmentedDateRange`,
`CompareToggle`, `LensSwitcher` (the only correct tablist), `StateMessage`
(loading skeletons page/strip/chart/rows + empty/error/permission/stale),
`Countdown`, `Icon`, `ComingSoon` (effectively dead — see faction stubs),
CSS classes `.btn*`, `.chip*`, `.input`, `.tsv-table`, `.section-label`,
`.section-rule`, `.hero-num`, `.delta-bar`, `.page-shell`, `.skeleton`.

### Composites
`LiveNow`, `CommandCenter`, `HeadsUp` (Overview cockpit), `GoalsMini`,
`SignalCard`, `DailySummary`, `WeeklySummary`, `WalletEquation`,
`EconomySimple`, `InstallHint`, `NotificationsSettings`,
`alerts/{AlertsInbox,AlertsRules,AlertsChannels}`, `settings/AppearanceTab`.

### Missing as shared components (re-implemented per route today)
Notice/banner (5 variants), SegmentedControl/tabs (6 reimplementations),
StatStrip/KPI row (hand-rolled `<dl>` at 4 scales), Disclosure (15 native
`<details>` styled ad hoc + manual toggles), ProgressBar (3 variants),
ConfirmDialog (native `confirm()` ×3, `alert()` ×1, bespoke two-click ×1),
tooltip (native `title=` ×150 — touch-inaccessible), ExpandableLedgerRow
(stocks≈merits), AccountEffects (merits≈education), LabelValueRow (~15 copies),
CompositionBar/ProgressBar (CSS bars in merits/education/drugs/money).

### Known defects found during audit (fix in migration phases, not prototype, unless noted)
- `AlertsInbox.svelte:363,402` uses `border-edge`/`bg-edge` — no `--color-edge` token exists; renders nothing.
- `progression/+page.svelte:550` dead class `text-warn` (token is `--color-warning`).
- `data-motion` is set on `<html>` but no CSS selector consumes it; only charts honor the preference (`app.css` gates animations on the media query only).
- Appearance "Reset" omits `canvas` (`settings/AppearanceTab.svelte:69-71`).
- `ConfidenceBadge` claims focus-reachability but has no `tabindex` (`ConfidenceBadge.svelte:38-44`).
- `SegmentedDateRange` active segment lacks `aria-pressed` (its goals-page copy has it); custom date inputs force `[color-scheme:dark]` ×5 — breaks the light-theme calendar.
- `accent-teal-400` checkboxes ×9 ignore the accent presets (settings uses token-aware `accent-accent`).
- Rail footer Alerts unread badge is dead code: it checks the *system* section entries, but Alerts lives in Intelligence (`NavRail.svelte:289-294` vs `nav.ts:99`).
- `faction/organized-crimes` + `faction/ranked-wars` are 5-line `ComingSoon` stubs permanently shadowed by `+page.ts` 308-redirects to `/faction` tabs.

## 3. Route audit (27 user-facing pages + 2 redirect stubs)

Verdict key: **Strong** = token-faithful, shared components; **Mixed** =
works, with duplicated patterns; **Divergent** = bypasses shared patterns.

### Overview (core)
- `/` Overview — **Strong, densest route.** Masthead (greeting, sync health, SegmentedDateRange + CompareToggle + Simple/Advanced mode pill), Zone A cockpit (`LiveNow` 1.55fr + `CommandCenter`/`GoalsMini`), Zone B financial snapshot (hero net-worth numeral + hand-rolled `<dl>` KPI strip), Zone C (net-worth trend chart, Today story with diverging bars, decision strip, recent activity, "Beyond the wallet" rows). Loads via cache-first cockpit snapshot; analytics zone fails independently. Inconsistencies: KPI strip duplicates `Stat` ad hoc; mode pill is a 4th segmented variant; section headers repeated hand markup ×6.
- `/today` — **Mixed.** No PageHeader/date-range (by design: live status + own day/week picker). Bespoke alert cards, gradient bars, `!` overrides concentrated here; per-section "Unavailable" plain text instead of `StateMessage` permission; `DailySummary` hand-rolls skeleton/error. Opportunity: LiveBarRow, StatusBanner, unavailable-section pattern.

### Economy
- `/money` Economy — **Mixed.** Most complete analytical page (4 lenses, Stat strips, 3 chart types, per-lens permission states, URL-synced range/lens). Duplication: hand-rolled stat tiles ×4, micro-chip `!` overrides, hardcoded donut "others" hex, 3 custom `<details>`. Header wraps 3 controls — tall on phones.
- `/stocks` — **Mixed.** Clean summary sentence + expandable ledger; ledger shell hand-builds `Panel`; micro-chips via `!`; chevron expand affordance hidden <sm.
- `/travel` — **Mixed.** Richest visualisation (hero, diverging bars, chart + lens chips, dual desktop-table/mobile-card trip log — same expanded haul rendered twice). 9-col table scrolls horizontally on phones.

### Progression
- `/progression` — **Mixed.** Sections A–E; `Stat` used for summary but hand-copied tiles elsewhere; inline chart-toggle chips with hardcoded alpha colors; dead `text-warn`; sessions table has no mobile column strategy (`whitespace-nowrap` guaranteed scroll).
- `/energy` — **Mixed.** Hand-rolled KPI `<dl>` (5th cell orphans on mobile), identical Sources/Uses/Losses markup ×3, permission note below KPIs instead of replacing.
- `/education` — **Divergent.** Loads against the global date range but renders no picker (copy even says "not a date-range view"); search input bypasses `.input`; only audited route with no permission state.
- `/merits` — **Mixed.** Tinted one-off effects card; ledger duplicates stocks; category label `w-36` squeezes bars at 320px.
- `/drugs` — **Mixed.** Provenance segment colors are hardcoded dark-theme hex (won't follow light/accent); rehab CSS bar trend beside ECharts; `grid-cols-3` with no breakpoint cramped <360px.

### Activities
- `/activity` — **Mixed.** KPI strip hand-rolled at a 5th scale; tables silently *drop* columns <md/lg instead of scrolling (data loss on mobile); compare absent.
- `/timeline` — **Mixed.** Consumes global range but mounts no picker; type pill reimplements segmented styling; description column `hidden lg:inline` drops content on mobile; truncated text relies on `title=`.
- `/logs` — **Strong.** Most token-conformant route (Panel flush, `.input`, `.tsv-table`, debounced search, export). Load-more failure replaces the loaded table (same top-level `error`).
- `/faction` — **Mixed.** Only audited route using `Stat` — then hand-copies it for trend/war cells. Hand tab bar (3rd tab copy), tab state not URL-synced (deep links to OC/wars lost — the reason the stub redirects drop context), per-tab permission leaves blank space, 8-col tables scroll fully on phones.

### Combat & Crimes
- `/crimes`, `/combat` — **Mixed, near-duplicate templates.** Coverage banners + KPI strips duplicated verbatim at ad-hoc scales (40px/26px/20px); crimes' skill table bypasses `.tsv-table` *and* `Panel` and lacks `overflow-x-auto`; combat directional KPIs are fixed `grid-cols-4` at all widths (cramped phones). Otherwise disciplined (charts via shared tokens, per-panel states).

### Records & Insights
- `/insights` — **Mixed.** Correct `StateMessage compact` use; hand-copied ProvenanceBadge markup for "inferred"; personal-records card hand-built.
- `/goals` — **Mixed.** Best form example (`Panel`+`.input`); goal cards hand-rolled; delete via native `confirm()`; hand-copied segmented control (with better a11y than the original).
- `/alerts` — **Mixed.** Hand tab rail byte-similar to settings'; no arrow-key tablist semantics; notice markup copy-pasted across the three alerts components.

### Notifications & settings
- `/settings` — **Mixed.** Panel-per-section; chip-toggle group reimplemented 5× in-page; 5th notice variant; danger zone double-borders a Panel; delete uses bespoke two-click confirm. Mounts `NotificationsSettings` (734 lines) whose inputs bypass `.input`, checkboxes hardcode teal, buttons hand-roll `.btn-primary`.
- `/sync` — **Mixed.** Good responsive Resources grid; backfill restart via native `confirm()`; errors truncated with full text only in `title=`.
- `/system` — **Strong-ish.** Cleanest open-canvas page; hand `rounded-xl` cards instead of `Panel`; freshness table lacks overflow wrapper (low risk, 3 cols).

### Specialty & misc
- `/casino`, `/rewards`, `/hunting` — **Mixed.** Same template ×3: hand `<dl>` strips, `hidden md:table-cell` columns dropped on phones, definitions only in `title=` on `<dt>`.
- `/rewards-games` — hub of 3 hand anchor cards (non-token radius), chevron rotated as "→" hack.
- `/changelog` — **Strong.** Static, stacks cleanly.
- `/welcome` — **Divergent (intentionally bespoke onboarding).** Uses none of PageHeader/Panel/StateMessage; hand buttons ×5. Leave largely alone; only fix button-token reuse if touched.
- `+error` — bespoke centered layout, raw error message. Acceptable; align to StateMessage in P2.
- `/faction/organized-crimes`, `/faction/ranked-wars` — dead `ComingSoon` stubs behind 308 redirects. Delete + `?tab=` deep-link when faction tabs become URL-synced (P2).

## 4. Cross-cutting findings

1. **KPI duplication is the largest consistency gap.** `Stat` exists, is used by money/progression/faction — and bypassed beside its own usage. Four hand scales (22/26/40px) plus `.hero-num`.
2. **Segmented/tab controls ×6**, inconsistent a11y (LensSwitcher is the only correct tablist).
3. **Notices ×5 variants, no toast system.** No shared `role=status/alert` banner.
4. **Tables:** `.tsv-table` + `overflow-x-auto` is universal, but mobile strategy splits three ways (drop columns / scroll all / dual markup restated twice in travel).
5. **Tooltips are native `title=` ×150** — unreachable on touch; ECharts tooltips are the only rich ones.
6. **Dialogs:** one custom sheet (MobileNav, no trap/scroll-lock), native confirm/alert elsewhere. No `<dialog>` anywhere.
7. **Token bypass cluster:** `!` overrides ×61, arbitrary `text-[…]` ×446, `accent-teal-400` ×9, `[color-scheme:dark]` ×5, hardcoded hex in drugs/money charts, undefined `border-edge`, dead `text-warn`.
8. **States vocabulary is shared** (`StateMessage`) but permission derivation has 3 implementations (availability DTO / capabilities / per-section text) and stale warnings are ad-hoc tiles.
9. **Charts are disciplined** (shared `charts.ts` fragments, theme-reactive) but heights are ad-hoc per page (170–380px) and `dataZoom` appears on only 2 routes.
10. **Tests pin source strings** (18 files in `apps/web/tests/` read `.svelte` sources). Markup changes must preserve or deliberately update these contracts — listed in `03-ROADMAP-AND-RISKS.md`.
