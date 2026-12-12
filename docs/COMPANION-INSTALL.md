# Trading Companion — installation guide

The Companion shows your TornScope market context (reference prices,
scores, confidences, your targets and watchlist) directly on Torn.com
Item Market, Bazaar and Trade pages. It is read-only: it never sends,
accepts or changes trades, never calls the Torn API, and your Torn API
key is never involved or stored in the browser.

## 1. Install a userscript manager

Install one of: **Tampermonkey**, **Greasemonkey**, or **Violentmonkey**
in your browser.

## 2. Install the Companion script

From your own TornScope instance open:

```
https://<your-tornscope>/companion/tornscope-companion.user.js
```

Your userscript manager will offer to install "TornScope Trading
Companion". Updates arrive automatically through the manager's normal
update check (the script is served by your instance, versioned with its
release).

## 3. Create a pairing token

1. In TornScope go to **Settings → Trading Companion**.
2. Optionally add a label (e.g. "Desktop Chrome") and choose
   **Create pairing token**.
3. **Copy the token immediately** — it is shown exactly once. The token
   starts with `tsc_`. Losing it means revoking and creating a new one.

## 4. Pair the script

1. Open any Torn.com page (e.g. the Item Market).
2. Click the userscript menu icon → **"TornScope Companion — settings"**
   (or the ⚙ button in the Companion panel).
3. Enter:
   - **TornScope URL**: your instance origin, e.g.
     `https://tornscope.example.com` (no trailing path needed). Use
     `https://` — with `http://` the pairing token would travel
     unencrypted (only acceptable on a fully trusted LAN).
   - **Pairing token**: the token from step 3.
4. Click **Save**, then **Test connection**.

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

- **Revoke**: Settings → Trading Companion → Revoke. The script loses
  access immediately; your Torn API key and TornScope login are
  unaffected.
- **"Pairing token rejected"**: the token was revoked or belongs to a
  different instance/account — re-pair with a fresh token.
- **"Could not reach your TornScope instance"**: check the URL origin
  (scheme + host, no path) and that the instance is reachable from your
  browser.
- **Panel empty on a page**: the Companion only activates on Item
  Market (`imarket.php`), Bazaar (`bazaar.php`) and Trade (`trade.php`)
  pages, and only recognises items it can identify in the page markup.
- **Instance operators** can disable the feature entirely with
  `COMPANION_ENABLED=false` (all Companion endpoints then answer 404).

Security details: `docs/TRADING-COMPANION.md`.
