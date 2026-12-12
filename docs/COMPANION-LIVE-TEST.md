# Trading Companion — guided live test (your own Torn.com session)

Goal: confirm the Companion overlay works against **real** Torn.com
markup (the release was validated against fixture pages; this is the
one remaining acceptance check). ~10 minutes. You need: a userscript
manager (Tampermonkey/Greasemonkey/Violentmonkey), a running TornScope
2.14.3 instance you can log into, and this checklist.

**Safety rules:** never accept/send/modify a trade during this test;
never edit bazaar listings; use a temporary pairing token and revoke
it when done (Settings → Trading Companion → Revoke). Your Torn API
key is never entered into the userscript — pairing uses only the
`tsc_…` token TornScope issues.

## Setup (once)

1. Install the script from your instance:
   `https://<your-instance>/companion/tornscope-companion.user.js`
2. In TornScope **Settings → Trading Companion**, create a token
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
- [ ] Stock lines recognized with correct quantities. **Specifically
      confirm a price-editor input is never read as quantity.**
- [ ] Totals: stock market value; known cost total flagged
      `(partial)` when some lines have unknown basis; lines without a
      recorded TornScope cost basis show `unknown` — never a current
      price substituted as cost.
- [ ] Skipped-row note appears if any row's quantity was unrecognized.

### Trade (trade.php — view only, do not act on the trade)
- [ ] Receipt shows both sides separately **or** one explicitly
      unlabelled group (never items duplicated on both sides).
- [ ] Market value, known purchase value and estimated proceeds are
      separate figures; `(partial)` flags where data is missing;
      unknown purchase value stays `unknown`.

### Pairing/security spot-checks
- [ ] Wrong token → panel shows rejection (no crash, no data).
- [ ] Revoke the token in Settings → panel stops receiving data
      immediately (reload a page).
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
