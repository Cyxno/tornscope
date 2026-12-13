# TornScope Companion — guided live test (your own Torn.com session)

Goal: confirm the Companion overlay works against **real** Torn.com
markup in a **real userscript manager** (fixture tests with stubbed GM
APIs run in CI — `apps/companion/tests/browser/` — but they cannot
prove extension integration or live markup; this checklist is that
remaining acceptance check). ~15 minutes. You need: a userscript
manager (Tampermonkey, Violentmonkey or Greasemonkey 4), a running
TornScope instance you can log into, and this checklist.

**Safety rules:** never accept/send/modify a trade during this test;
never edit bazaar listings; use a temporary pairing token and revoke
it when done (Settings → TornScope Companion → Revoke). Your Torn API
key is never entered into the userscript — pairing uses only the
`tsc_…` token TornScope issues.

## Compact procedure (Fase 1.6) — 👤 = human browser action required

Fixture tests in CI cannot prove real manager behavior; every step
below needs a person in a real browser. Do not substitute mocks.

1. 👤 Install Tampermonkey, Violentmonkey or Greasemonkey 4 in a
   throwaway browser profile.
2. 👤 On a **dev/test instance** (never production), open
   `https://<instance>/companion/tornscope-companion.user.js` and
   install via the manager dialog. Note the offered `@version`.
3. 👤 In the manager dashboard confirm the script name + version match
   the instance's offered version (Settings → TornScope Companion).
4. 👤 Pair with a temporary token (Settings → TornScope Companion;
   instance URL over HTTPS) and click Test connection.
5. 👤 Open live `imarket.php`: panel mounts, item detected, score only
   when gates pass (detailed checks below).
6. 👤 Open your live `bazaar.php`: quantities correct; a price-editor
   input is never read as quantity; unknown cost shows `unknown`.
7. 👤 Open a live `trade.php` you are part of (view only): sided or
   explicitly unlabelled receipt; never act on the trade.
8. 👤 Click "+ Add to TornScope watchlist" once; verify in TornScope;
   verify the Watchlist chip replaces the button.
9. 👤 Collapse the panel, reload the Torn page: still collapsed.
   Change panel position in ⚙, reload: position persisted.
10. 👤 Forced token errors: revoke the token (panel stops within one
    reload); try an `http://` instance URL in ⚙ (rejected unless the
    override is ticked, and warned when ticked); paste a wrong token.
11. 👤 DevTools console on a market page: no token text, no Companion
    errors.
12. 👤 **Update test:** on the dev instance only, build a throwaway
    bundle with `@version` bumped (e.g. +0.0.1) in the Companion
    manifest — never on a production instance — and serve it from the
    same instance path after backing up the previous bundle. Trigger
    the manager's update check: the new version must be offered from
    this instance's origin; install it and re-run step 5. Restore.
13. 👤 Revoke the temporary token; note ✅/❌ per detailed section
    below (screenshots for every ❌).

## Player HUD checks (2.15.1)

Prerequisite: paired with a token that includes `player:read`
(Settings → TornScope Companion → “Current + Player HUD” preset).

- [ ] Strip zichtbaar onder de paneelheader: 4 bars met waarden, cooldown-chips, eventuele travel-regel.
- [ ] Countdowns lopen per seconde af (zonder netwerkverkeer in DevTools → Network).
- [ ] Player-tab: detailrijen per sectie; ontbrekende secties tonen eerlijke unavailable-tekst (geen 0-waarden, geen lege kaarten).
- [ ] Settings openen/sluiten beïnvloedt de strip niet; ⚙-toggles (strip aan/uit, meldingen) werken en blijven na reload bewaard.
- [ ] Tabblad verbergen/vertoont: geen polling op achtergrond, directe verversing bij terugkeer.
- [ ] Token zonder `player:read`: strip toont scope-hint en stopt met pollen; met de juiste scope werkt alles.
- [ ] Market blijft tegelijk werken (itemkaart + strip naast elkaar); geen dubbele panelen na SPA-navigatie.
- [ ] Console: geen Companion-errors, geen tokenwaarden.

## Setup (once)

1. Install the script from your instance:
   `https://<your-instance>/companion/tornscope-companion.user.js`
   (Settings → TornScope Companion shows the absolute URL + offered
   version + update-channel state for this instance.)
2. In TornScope **Settings → TornScope Companion**, create a token
   (label e.g. `live-test`, expiry 30 days is plenty) and copy it.
3. Open any Torn.com page → userscript menu → “TornScope Companion —
   settings” (or the panel ⚙): enter instance URL + token → Save →
   Test connection (expect “Connection OK”).

## Checks — confirm each and note ✅/❌ + a screenshot if ❌

### Item Market (imarket.php)
- [ ] Panel appears (bottom-right, collapsible) without disturbing the page.
- [ ] Focused/listed item detected: name, current price, reference
      price (or explicit `unavailable`), deviation, theoretical net.
- [ ] Score chip present **only** when data gates pass; otherwise the
      panel names the missing-data reason(s) (no invented score).
- [ ] Data/Liquidity confidence chips; your price target shown with
      reached/not-reached state if you have one set.
- [ ] “Add to TornScope watchlist” button works (item appears in
      TornScope watchlist afterwards); already-watched items show the
      Watchlist chip instead.
- [ ] Changing item (hash/page navigation) updates the card.

### Bazaar (your bazaar.php)
- [ ] **Empty own bazaar:** if you have never listed items, the correct
      result is exactly "No bazaar stock recognised on this page." —
      that is the honest empty state, **not** a parser failure. Do not
      report it as a defect; note it as "empty stock (expected)".
- [ ] Stock lines recognized with correct quantities **(requires a
      non-empty bazaar — only validatable with items actually listed;
      fixture-proven only until then)**. **Specifically confirm a
      price-editor input is never read as quantity.**
- [ ] Totals: stock market value; known cost total flagged
      `(partial)` when some lines have unknown basis; lines without a
      recorded TornScope cost basis show `unknown` — never a current
      price substituted as cost.
- [ ] Skipped-row note appears if any row's quantity was unrecognized.
- [ ] Distinguish in your report: (a) empty bazaar → expected message;
      (b) stocked bazaar but items not recognised → parser defect,
      screenshot the bazaar area (no credentials visible).

### Trade (trade.php — view only, do not act on the trade)
- [ ] Receipt shows both sides separately **or** one explicitly
      unlabelled group (never items duplicated on both sides).
- [ ] Market value, known purchase value and estimated proceeds are
      separate figures; `(partial)` flags where data is missing;
      unknown purchase value stays `unknown`.

### Update check (per manager)
- [ ] The manager shows the script version matching the instance's
      offered version (Settings → TornScope Companion).
- [ ] Install was from this instance's URL (manager shows that source);
      “check for updates” completes without error. (If the instance
      reports its update channel as unconfigured, note it — updates
      will not arrive until the operator sets ORIGIN/APP_BASE_URL;
      manual reinstall is the workaround.)

### Panel behavior
- [ ] Collapse the panel, reload the page: it stays collapsed
      (settings v2 persistence). Expand again for the checks above.
- [ ] Panel position can be changed in ⚙ and persists.

### Pairing/security spot-checks
- [ ] Wrong token → panel shows rejection (no crash, no data).
- [ ] Revoke the token in Settings → panel stops receiving data
      immediately (reload a page).
- [ ] An `http://` instance URL is rejected in ⚙ unless the explicit
      insecure-HTTP override is ticked (and warns when ticked).
- [ ] Browser console shows no token and no Companion errors
      (DevTools → Console; the script logs nothing sensitive).

## Report back

For every ❌: page URL (without credentials), a screenshot of the
panel + page area, and the panel text. Empty panel on a page that
should match = selector mismatch — the screenshot is exactly what is
needed to tighten the parser. “Nothing recognised” is a safe outcome;
wrong quantities/prices are the ones to flag urgently.

After the test: revoke the temporary token. You can keep the script
installed for regular use afterwards.
