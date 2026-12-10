# TornScope 2.13.2 — Live & Today

**Type:** patch, presentation-only. Scoped to the Today route: no API
changes, no database schema migration, no data-collection changes, no new
environment variables and no new dependencies. The annotated tag `v2.13.2`
points to the release (merge) commit; the `web`, `api` and `worker` images
published as `2.13.2` are built from the same commit (multi-arch
`linux/amd64` + `linux/arm64`).

**Positioning:** 2.13.2 makes Today the compact live operations companion of
the 2.13.1 editorial product — not another application-wide redesign. The
Editorial Financial Intelligence identity (Paper/Ink editions, serif display
type, gold rules, restrained teal) is unchanged; only the presentation of
live account state changes. Overview still tells the story of your Torn
life; Today now tells you what is happening right now, at a glance, with
substantially less scrolling on mobile. The full evidence set — data audit,
design decisions, and 32 before/after screenshots across scenarios, themes
and viewports — lives in `docs/ui-redesign-2.13/live-today/`.

---

## 1. What changed

### Resources (`ResourceBars`, new)

- Energy, Nerve, Happy and Life render as compact tiles — a 2×2 grid on
  mobile, four across on desktop — each showing current/maximum, percentage,
  a progress bar and the full-recovery countdown with its absolute
  completion time.
- Semantics are the canonical live-board rules, unchanged: stacked bars
  (current above the natural cap) keep their real numbers with an
  "over cap" note and no invented countdown; a bar at its natural cap reads
  Full; unknown regeneration (paused/stale boundary) reads as an honest
  dash. Fill percentage is still derived from current/max at render time.
- Tiles keep the existing Torn.com actions (Gym, Crimes, Items) and
  `progressbar` semantics; a minimized-access key still gets the explicit
  "bars unavailable" note.

### Cooldown center (`TimerLedger`, new)

- Drug, booster and medical cooldowns, participating Organized Crime,
  education and bank investment read as one compact ruled ledger in a fixed
  logical order (~44px rows instead of oversized per-timer blocks).
- Ready states are unmistakable chips: cooldowns read Ready, a finished
  course reads Complete, and a mature bank investment warns as **Ready to
  collect**. Active rows show the remaining countdown and absolute
  completion time.
- Missing states are stated, never blank: a null cooldown reads
  Unavailable, bank/education read None active or name the required API
  access. Bank rows keep the expected payout and projected profit;
  education rows name the course and category. Secondary links go to the
  TornScope detail pages (Faction, Education, Money).

### Organized Crime on Today

- Your participating OC (name, tier, Planning/Recruiting state and
  ready-at countdown) now appears on Today for the first time, via the same
  best-effort faction-OC fetch the Overview cockpit uses. It never blocks
  or errors the live payload; if the fetch fails before first success, the
  ledger row honestly reads Unavailable.

### Travel

- One compact status band: destination headline, landing countdown,
  arrival time and a thin flight-progress bar (departed → lands, with
  flight duration). On desktop it sits in a right rail beside the cooldown
  ledger; on mobile it is a single glanceable line. At home, abroad and
  unavailable each collapse to one honest line, with links to Travel
  history and Torn. The underlying travel derivation is unchanged.

### Masthead and mobile density

- The Today masthead shrinks to a slim gold-ruled band: display-zone date,
  one-line greeting and status, sync state and Refresh. At 390px the first
  viewport now contains the masthead, all four resources with countdowns,
  every cooldown row, and travel status at the fold (first cooldown row
  moved from 854px to 552px; upcoming list from 3028px to 975px).
- Hospital/jail priority notices and the upcoming list are unchanged in
  behavior, tighter in form.

### Preserved behavior

- Every countdown still derives from the same canonical live board shared
  with Overview (`deriveLiveBoard`): identical payload and clock render
  identical state on both pages, including the 2.6.2 invariants
  (current < max is never Full; expired boundaries never fabricate timers).
- Polling (45s, paused while hidden, refresh on return), stale-while-
  revalidate with its chip and suppressed "updated" label, and
  server-clock skew correction are unchanged.
- The Daily/Weekly account record remains on Today below the live
  dashboard, including `?date=`/`?week=` deep links and pickers, under a
  compact gold-ruled header. Bank principal/return/annualised detail moved
  to the linked Money page (payout and projected profit remain on Today).

## 2. Scope and compatibility

- Presentation only, Today route only. API contracts, shared schemas,
  database schema (baseline stays at 36 migrations,
  `20261210120000_p0_walk_resume_columns`), worker/sync behavior and
  operator topology are unchanged. No migration runs on upgrade.
- The 2.13.1 editorial design system is untouched: no new colors, fonts,
  dependencies or shell changes; Paper and Ink both render from the
  existing edition tokens.

## 3. Validation performed

- Final tree verification (2.13.2): full suite **2055 passed, 376 skipped,
  0 failed** (149 files), including 16 new live-dashboard projection tests
  (resource states full/stacked/unknown, ledger ordering and synthesized
  unavailable/none rows, bank/education detail, flight-progress math,
  composition/live-behavior pins) and the updated board-delegation invariant.
- TypeScript (`tsc -b`) clean; `svelte-check` 0 errors / 0 warnings; lint
  0 errors (49 pre-existing warnings in untouched files); production web
  build successful; `scripts/version-check.mjs` PASS (9 manifests == 2.13.2,
  pnpm pin coherent).
- Visual evidence: 32 before/after captures (traveling, home/ready and
  stale/unavailable scenarios × mobile 390px/desktop 1280px × Paper/Ink,
  viewport + full page) with measured section offsets and zero horizontal
  overflow — `docs/ui-redesign-2.13/live-today/screenshots/`.
- Route inventory unchanged at 29 routes; production HTTP smoke results are
  recorded in the deployment report.

## 4. Known exceptions

- Total Today page height still includes the preserved Daily/Weekly report
  below the live dashboard (deliberate: removing the account record would
  be a feature removal, out of scope for this redesign).
- Bank secondary economics (principal, return %, annualized %, invested
  date) moved off Today to the linked Money page; expected payout and
  projected profit remain in the ledger row.
- The OC ledger row appears once the best-effort faction fetch resolves;
  Torn.com remains the OC action surface.
- Travel freshness copy keeps the Today page's pre-existing raw-field
  derivation (Overview's stale/landing states were not merged in, to avoid
  changing live semantics in a presentation release).

## 10. Operator upgrade runbook (Unraid production)

Identical topology and procedure to §10 of `RELEASE-NOTES-2.13.0.md`, with
`2.13.2` substituted for the target version everywhere (pre-upgrade version
expectation is `2.13.1`; backup names use `pre-2.13.2-…`; rollback restores
the `pre-2.13.2-…` backups and verifies `x-tornscope-build` == the 2.13.1
release commit `bc7136d…`). No migration runs; only `web`/`api`/`worker`
are recreated with `--no-deps` after pulling the verified `2.13.2` GHCR
images (revision == the `v2.13.2` release commit). Never `docker compose
down`; PostgreSQL and Redis stay untouched and keep their original
containers.
