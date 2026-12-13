# TornScope Companion — installation guide

The Companion shows your TornScope market context (reference prices,
scores, confidences, your targets and watchlist) directly on Torn.com
Item Market, Bazaar and Trade pages. It is read-only: it never sends,
accepts or changes trades, never calls the Torn API, and your Torn API
key is never involved or stored in the browser.

## 1. Install a userscript manager

Install one of: **Tampermonkey**, **Violentmonkey**, or
**Greasemonkey 4** in your browser. The Companion works through one
compatibility adapter over both the legacy `GM_*` globals and the
modern Promise-based `GM.*` API, so all three managers are supported.

## 2. Install the Companion script

From your own TornScope instance open the instance-specific install URL
(Settings → TornScope Companion shows the absolute URL for this
instance):

```
https://<your-tornscope>/companion/tornscope-companion.user.js
```

Your userscript manager will offer to install "TornScope Trading
Companion". The script is served by your own instance, versioned with
its release.

**Updates:** when the instance operator has configured a canonical
origin (`ORIGIN`/`APP_BASE_URL` — the standard compose settings), the
install response carries absolute `@updateURL`/`@downloadURL` metadata
pointing at this same instance endpoint, and Tampermonkey/Violentmonkey
check it on their normal update schedule; Greasemonkey 4 checks on its
own schedule. Settings → TornScope Companion shows the offered version
and whether this instance's update channel is configured. If it reports
"not configured", installs still work but automatic updates will not
arrive until the operator sets the canonical origin — reinstall from
the URL above after upgrading the instance. (Real-manager update
behavior is verified by the manual checklist in
`docs/COMPANION-LIVE-TEST.md`; fixture tests cannot prove extension
behavior.)

## 3. Create a pairing token

1. In TornScope go to **Settings → TornScope Companion**.
2. Optionally add a label (e.g. "Desktop Chrome"), choose an expiry
   (Never / 30 / 90 / 365 days) and the token's scopes:
   **Read-only** (context reads only) or **Current Companion** (reads
   plus the watchlist-add button). Existing tokens keep their rights.
3. Choose **Create pairing token** and **copy the token immediately** —
   it is shown exactly once. The token starts with `tsc_`. Losing it
   means revoking and creating a new one.

## 4. Pair the script

1. Open any Torn.com page (e.g. the Item Market).
2. Click the userscript menu icon → **"TornScope Companion — settings"**
   (or the ⚙ button in the Companion panel).
3. Enter:
   - **TornScope URL**: your instance origin, e.g.
     `https://tornscope.example.com` (no trailing path needed).
     **HTTPS is required by default**: an `http://` URL is rejected
     unless you explicitly tick “Allow insecure HTTP” in the panel —
     with it, the pairing token travels unencrypted and anyone on the
     network path can read it (only defensible on a fully trusted LAN).
   - **Pairing token**: the token from step 3.
4. Click **Save**, then **Test connection**.

The ⚙ panel can also **Unpair**, which removes the saved URL + token
from this browser (revoke the token in TornScope Settings too if you
want it dead everywhere).

The token is stored only inside your userscript manager's script
storage — not in Torn.com page storage or cookies — and is sent only to
your TornScope instance.

## 5. Using it

- **Item Market**: a collapsible panel (bottom-right) shows the focused
  item's TornScope context; listing pages show cards for the visible
  items. "Score unavailable" with the reason named is normal while an
  item has fewer than 7 observed days — no score is invented.
- **Trade**: the panel renders a valuation receipt (market value,
  known purchase value, estimated proceeds after fees — kept separate).
  If the page does not expose which side offers which items, they are
  shown unlabelled rather than guessed.
- **Bazaar**: your listed stock is valued against your recorded
  historical cost; lines without a known cost basis say `unknown`.

## 6. Revoking / troubleshooting

- **Revoke**: Settings → TornScope Companion → Revoke. The script loses
  access immediately; your Torn API key and TornScope login are
  unaffected.
- **"Pairing token rejected"**: the token was revoked or belongs to a
  different instance/account — re-pair with a fresh token.
- **"Could not reach your TornScope instance"**: check the URL origin
  (scheme + host, no path) and that the instance is reachable from your
  browser.
- **Updates not arriving**: confirm the script was installed from this
  instance's install URL (not a copied file) and that Settings →
  TornScope Companion reports the update channel as configured; then
  use your manager's manual "check for updates".
- **Two Companion entries in your manager**: installs from before
  2.15.0 are named "TornScope Trading Companion" (2.14.3); the current
  script is "TornScope Companion". Remove the old entry — updates only
  flow to the entry installed from this instance's install URL.
- **Panel empty on a page**: the Companion only activates on Item
  Market (`imarket.php`), Bazaar (`bazaar.php`) and Trade (`trade.php`)
  pages, and only recognises items it can identify in the page markup.
- **Instance operators** can disable pairing/API access entirely with
  `COMPANION_ENABLED=false` (all `/api/companion/*` endpoints then answer
  404; the userscript file itself remains installable but cannot pair).

Security details: `docs/TRADING-COMPANION.md`.
