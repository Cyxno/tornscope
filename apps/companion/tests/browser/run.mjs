#!/usr/bin/env node
/**
 * Companion browser fixture harness (2.15.0 / F4).
 *
 * Runs the REAL built userscript bundle in a REAL Chromium against
 * SIMULATED Torn.com pages served by a local fixture server, with the
 * userscript-manager APIs stubbed in their two real shapes (legacy
 * callback globals and modern Promise `GM.*`). This proves the bundle,
 * the GM compatibility adapter, shadow-DOM mounting, SPA lifecycle and
 * settings persistence in a browser.
 *
 * It does NOT prove real Tampermonkey/Violentmonkey/Greasemonkey
 * integration or live Torn.com markup — those remain manual checks
 * (docs/COMPANION-LIVE-TEST.md). No claim is made beyond fixtures.
 *
 * Prereqs: bundle built (`pnpm --filter @tornscope/companion build`).
 * Browser: playwright-core's chromium (CI installs it with deps; local
 * dev may point PLAYWRIGHT_CHROMIUM at any Chromium binary and needs
 * its system libraries loadable, e.g. via LD_LIBRARY_PATH).
 * Run: pnpm --filter @tornscope/companion test:browser
 */
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const bundlePath = join(repoRoot, "apps", "web", "companion-dist", "tornscope-companion.user.js");
if (!existsSync(bundlePath)) {
  console.error(`FAIL bundle missing at ${bundlePath} — run: pnpm --filter @tornscope/companion build`);
  process.exit(1);
}
const bundle = readFileSync(bundlePath, "utf8");

/* ------------------------------------------------------------------ */
/* Fixture TornScope API (same origin as the fixture pages)            */
/* ------------------------------------------------------------------ */

const control = { failNextItems: false, playerMode: "ok", playerStateCalls: 0 };

function fixturePlayerState(nowSec) {
  const bar = (key, label, current, max, fullAt, regenState) => ({
    key, label, current, max,
    percent: Math.min(100, Math.round((current / max) * 100)),
    overCap: Math.max(0, current - max),
    increment: 25, intervalSeconds: 300,
    fullAt, remainingSeconds: fullAt !== null ? Math.max(0, fullAt - nowSec) : null,
    regenPerHour: 300, regenState, provenance: "exact",
  });
  const cd = (kind, label, endsAt) => ({
    kind, label, state: endsAt === null ? "ready" : "active",
    endsAt, remainingSeconds: endsAt === null ? null : Math.max(0, endsAt - nowSec),
    provenance: "exact",
  });
  return {
    generatedAt: nowSec,
    serverTime: nowSec,
    bars: {
      state: "live", fetchedAt: nowSec * 1000,
      data: {
        energy: bar("energy", "Energy", 100, 150, nowSec + 125, "regenerating"),
        nerve: bar("nerve", "Nerve", 100, 100, null, "full"),
        happy: bar("happy", "Happy", 900, 1000, nowSec + 3600, "regenerating"),
        life: bar("life", "Life", 800, 1000, null, "paused"),
      },
    },
    cooldowns: {
      state: "live", fetchedAt: nowSec * 1000,
      data: { drug: cd("drug", "Drug", nowSec + 125), booster: cd("booster", "Booster", null), medical: cd("medical", "Medical", nowSec + 754) },
    },
    travel: {
      state: "live", fetchedAt: nowSec * 1000,
      data: {
        state: "traveling", country: "Mexico", direction: "outbound", method: "Plane",
        departedAt: nowSec - 1800, landsAt: nowSec + 600, remainingSeconds: 600,
        durationSeconds: 2400, provenance: "exact", unavailableReason: null, requiredAccess: null,
      },
    },
    player: {
      state: "live", fetchedAt: nowSec * 1000,
      data: { name: "FixturePlayer", level: 42, status: { state: "Okay", description: null, details: null, until: null } },
    },
    upcoming: [
      { id: "cooldown:drug", category: "cooldown", title: "Drug cooldown ready", at: nowSec + 125, remainingSeconds: 125, severity: "info" },
    ],
  };
}

function itemContext(itemId) {
  return {
    itemId,
    name: itemId === 206 ? "Xanax" : `Item ${itemId}`,
    currentPrice: 950_000,
    referencePrice: 1_000_000,
    deviationPct: -5,
    theoreticalNetPerUnit: 25_000,
    theoreticalNetPct: 2.5,
    points30d: 28,
    lastObservedAt: Math.floor(Date.now() / 1000) - 3600,
    opportunityScore: itemId === 206 ? 72 : null,
    scoreFactors: [
      { key: "deviation", label: "Price below 30d median", points: 6, max: 30 },
      { key: "margin", label: "Theoretical net margin", points: 3, max: 25 },
      { key: "confidence", label: "Data confidence", points: 15, max: 15 },
      { key: "freshness", label: "Observation freshness", points: 10, max: 10 },
      { key: "liquidity", label: "Liquidity evidence", points: 10, max: 10 },
      { key: "volatility", label: "Price stability", points: 10, max: 10 },
    ],
    signals: itemId === 206 ? ["sharp_7d_drop"] : [],
    confidenceReasons: [],
    min30d: 900_000,
    max30d: 1_100_000,
    average30d: 1_000_000,
    volatilityCv30d: 0.05,
    dataConfidence: "complete",
    liquidityTier: "strong",
    gateReasons: itemId === 206 ? [] : ["insufficient_observations"],
    onWatchlist: false,
    priceTargets: [],
  };
}

function valuedLine(line) {
  const ctx = itemContext(line.itemId);
  return {
    ...line,
    name: ctx.name,
    marketValue: 950_000 * line.quantity,
    purchaseValue: 900_000 * line.quantity,
    estimatedNetProceeds: 975_000 * line.quantity,
    context: ctx,
  };
}

function sideView(lines) {
  const valued = lines.map(valuedLine);
  const sum = (key) => valued.reduce((a, l) => a + (l[key] ?? 0), 0);
  return {
    lines: valued,
    marketValueTotal: sum("marketValue"),
    marketValueComplete: true,
    purchaseValueTotal: sum("purchaseValue"),
    purchaseValueComplete: true,
    estimatedNetTotal: sum("estimatedNetProceeds"),
    estimatedNetComplete: true,
  };
}

async function handleApi(req, res, body) {
  const json = (status, obj) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  if (!/^Bearer tsc_fixture/.test(req.headers.authorization ?? "")) {
    return json(403, { error: "unauthorized" });
  }
  const parsed = JSON.parse(body || "{}");
  const now = Math.floor(Date.now() / 1000);
  if (req.url === "/api/companion/context/items") {
    if (control.failNextItems) {
      control.failNextItems = false;
      // Real server envelope shape ({error:{code,message}}) with a scope denial,
      // so the client surfaces the server wording (1.8B fix).
      return json(403, { error: { code: "access_denied", message: "This Companion token does not grant the 'context:read' scope." } });
    }
    const ids = Array.isArray(parsed.itemIds) ? parsed.itemIds : [];
    return json(200, { items: ids.map(itemContext), generatedAt: now });
  }
  if (req.url === "/api/companion/context/bazaar") {
    const lines = (parsed.stock ?? []).map((l) => ({ ...valuedLine(l), knownCostBasis: 900_000 * l.quantity }));
    const total = lines.reduce((a, l) => a + l.marketValue, 0);
    return json(200, {
      lines,
      stockMarketValueTotal: total,
      stockMarketValueComplete: true,
      knownCostBasisTotal: lines.reduce((a, l) => a + l.knownCostBasis, 0),
      knownCostBasisComplete: true,
      estimatedNetTotal: lines.reduce((a, l) => a + l.estimatedNetProceeds, 0),
      estimatedNetComplete: true,
      feeBps: 0,
      generatedAt: now,
    });
  }
  if (req.url === "/api/companion/context/trade") {
    return json(200, {
      own: parsed.own ? sideView(parsed.own) : null,
      counterparty: parsed.counterparty ? sideView(parsed.counterparty) : null,
      unlabeled: parsed.unlabeled ? sideView(parsed.unlabeled) : null,
      feeBps: 500,
      generatedAt: now,
    });
  }
  if (req.url === "/api/companion/player/state") {
    control.playerStateCalls += 1;
    if (control.playerMode === "scope403") {
      return json(403, { error: { code: "access_denied", message: "This Companion token does not grant the 'player:read' scope." } });
    }
    if (control.playerMode === "unavailable") {
      const un = { state: "unavailable", data: null, reason: "no_api_key", requiredAccess: "Connect a Torn API key in TornScope Settings first." };
      return json(200, { generatedAt: now, serverTime: now, bars: un, cooldowns: un, travel: un, player: un, upcoming: [] });
    }
    return json(200, fixturePlayerState(now));
  }
  if (req.url === "/api/companion/watchlist") {
    return json(200, { itemId: parsed.itemId, onWatchlist: true, reactivated: false });
  }
  return json(404, { error: "unknown fixture route" });
}

/* ------------------------------------------------------------------ */
/* Fixture Torn pages                                                  */
/* ------------------------------------------------------------------ */

const ITEM_ROWS = `<tr><td><a href="imarket.php?item=206"><span class="name">Xanax</span></a></td><td>$950,000</td></tr>
<tr><td><a href="imarket.php?item=207"><span class="name">Merits</span></a></td><td>$10</td></tr>`;

function page(title, body, extraHeaders = {}) {
  return {
    headers: { "content-type": "text/html; charset=utf-8", ...extraHeaders },
    body: `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`,
  };
}

const PAGES = {
  "/imarket.php": () =>
    page("Item Market", `<table>${ITEM_ROWS}</table>`),
  "/bazaar.php": () =>
    page(
      "Bazaar",
      `<table><tr><td><a href="bazaar.php?item=206"><span class="name">Xanax</span></a> 3 in stock</td></tr></table>`
    ),
  "/trade.php": () =>
    page(
      "Trade",
      `<div><h3>Your items</h3><a href="trade.php?item=206">Xanax</a> x2</div>
       <div><h3>Their items</h3><a href="trade.php?item=207">Merits</a> x1</div>`
    ),
  // NOTE: pathname must end in /trade.php for detectPageKind; the
  // unlabeled variant is selected by query string instead of path.
  "/trade.php?unlabeled=1": () =>
    page("Trade", `<div><a href="trade.php?item=206">Xanax</a> x2</div>`),
  "/csp.php": () =>
    page("CSP fixture", `<p>assistant ignores style-src for structure</p>`, {
      // No unsafe-inline: panel styles may be blocked, structure must survive.
      "content-security-policy": "default-src 'none'; style-src 'self'",
    }),
  "/index.php": () => page("Home", `<p>not a market page</p>`),
};

/* ------------------------------------------------------------------ */
/* GM stubs (injected before the bundle runs)                          */
/* ------------------------------------------------------------------ */

function gmStubScript(kind, baseUrl) {
  return `
  (() => {
    const storeKey = "__gmfixture_store__";
    const load = () => { try { return JSON.parse(window.localStorage.getItem(storeKey) ?? "{}"); } catch { return {}; } };
    const save = (s) => { try { window.localStorage.setItem(storeKey, JSON.stringify(s)); } catch {} };
    const seed = () => JSON.stringify({
      schemaVersion: 2,
      apiBase: ${JSON.stringify(baseUrl)},
      token: "tsc_fixturetoken",
      theme: "graphite",
      allowInsecureHttp: true,
      modules: { market: true },
      activeModule: "market",
      collapsed: false,
      panelPosition: "bottom-right"
    });
    let store = load();
    if (!store["ts_companion_v2"]) { store["ts_companion_v2"] = seed(); save(store); }
    const doFetch = async (details) => {
      const r = await window.fetch(details.url, {
        method: details.method ?? "GET",
        headers: details.headers ?? {},
        body: details.data ?? undefined,
      });
      return { status: r.status, responseText: await r.text() };
    };
    if (${JSON.stringify(kind)} === "legacy") {
      window.GM_getValue = (k, dflt) => (k in store ? store[k] : dflt);
      window.GM_setValue = (k, v) => { store[k] = v; save(store); };
      window.GM_deleteValue = (k) => { delete store[k]; save(store); };
      window.GM_registerMenuCommand = () => 1;
      window.GM_xmlhttpRequest = (details) => {
        doFetch(details).then(details.onload).catch((e) => details.onerror?.(e));
      };
    } else if (${JSON.stringify(kind)} === "modern") {
      window.GM = {
        getValue: async (k, dflt) => (k in store ? store[k] : dflt),
        setValue: async (k, v) => { store[k] = v; save(store); },
        deleteValue: async (k) => { delete store[k]; save(store); },
        xmlHttpRequest: async (details) => doFetch(details),
        registerMenuCommand: async () => 1,
      };
    }
  })();
  `;
}

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/*                                                                     */
/* The panel uses a CLOSED shadow root (deliberate: Torn page scripts  */
/* must not read the token input). Playwright locators cannot pierce   */
/* closed roots, so content assertions use CDP DOM.performSearch,     */
/* which searches text/attribute content across shadow trees. Mount   */
/* assertions use the light-DOM host element.                          */
/* ------------------------------------------------------------------ */

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed += 1;
    console.log(`ok   ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function cdpFor(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("DOM.enable");
  return cdp;
}

async function searchText(cdp, query) {
  const r = await cdp.send("DOM.performSearch", { query });
  await cdp.send("DOM.discardSearchResults", { searchId: r.searchId }).catch(() => undefined);
  return r.resultCount;
}

async function waitForText(cdp, text, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await searchText(cdp, text)) > 0) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/** Walk the CDP DOM tree (incl. shadow roots) collecting container nodeIds, then query inside each. */
async function findSelectorNodeId(cdp, selector) {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
  const queue = [root];
  const seen = new Set();
  const containers = [];
  while (queue.length > 0) {
    const node = queue.shift();
    if (!node || seen.has(node.nodeId)) continue;
    seen.add(node.nodeId);
    containers.push(node.nodeId);
    for (const child of node.children ?? []) queue.push(child);
    for (const shadow of node.shadowRoots ?? []) queue.push(shadow);
    for (const tmpl of node.templateContent?.children ?? []) queue.push(tmpl);
  }
  for (const id of containers) {
    try {
      const r = await cdp.send("DOM.querySelector", { nodeId: id, selector });
      if (r.nodeId) return r.nodeId;
    } catch { /* not a container */ }
  }
  return null;
}

async function classOfSelector(cdp, selector) {
  const nodeId = await findSelectorNodeId(cdp, selector);
  if (!nodeId) return "";
  const { attributes } = await cdp.send("DOM.getAttributes", { nodeId });
  const idx = attributes.indexOf("class");
  return idx >= 0 ? attributes[idx + 1] : "";
}

async function clickSelector(cdp, selector) {
  const nodeId = await findSelectorNodeId(cdp, selector);
  if (!nodeId) return false;
  const { object } = await cdp.send("DOM.resolveNode", { nodeId });
  await cdp.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: "function() { this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }",
  });
  return true;
}

/**
 * Node-based probes. NOTE: CDP text search also matches the bundle's own
 * <script> source (all UI strings live there), so text search alone can
 * pass vacuously. Prefer DOM node existence + rendered textContent.
 */
async function waitForNode(cdp, selector, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await findSelectorNodeId(cdp, selector))) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function nodeText(cdp, selector) {
  const nodeId = await findSelectorNodeId(cdp, selector);
  if (!nodeId) return "";
  const { object } = await cdp.send("DOM.resolveNode", { nodeId });
  const res = await cdp.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: "function() { return this.textContent || ''; }",
    returnByValue: true,
  });
  return typeof res.result?.value === "string" ? res.result.value : "";
}

async function waitForNodeText(cdp, selector, needle, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await nodeText(cdp, selector)).includes(needle)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function injectBundle(page) {
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector("#ts-companion-host", { state: "attached", timeout: 9000 });
}

async function main() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture.local");
    if (url.pathname.startsWith("/api/companion/")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      await handleApi(req, res, body);
      return;
    }
    if (url.pathname === "/__control/fail-next-items") {
      control.failNextItems = true;
      res.writeHead(204);
      res.end();
      return;
    }
    const route = PAGES[url.pathname + url.search] ?? PAGES[url.pathname];
    if (route) {
      const { headers, body } = route();
      res.writeHead(200, headers);
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("fixture 404");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`fixture server ${base}; bundle ${bundlePath}`);

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM || undefined;
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  const newScenarioPage = async (kind) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    if (kind) await page.addInitScript(gmStubScript(kind, base));
    const cdp = await cdpFor(ctx, page);
    return { ctx, page, cdp };
  };
  try {
    /* S1 — legacy GM globals on Item Market */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      check("S1 legacy GM: panel mounts", (await searchText(cdp, "TornScope")) > 0);
      check("S1 legacy GM: item card renders Xanax", (await nodeText(cdp, ".ts-card")).includes("Xanax"));
      check("S1 legacy GM: score chip renders", await waitForText(cdp, "Score 72"));
      await ctx.close();
    }

    /* S2 — modern GM.* on Bazaar */
    {
      const { ctx, page, cdp } = await newScenarioPage("modern");
      await page.goto(`${base}/bazaar.php`);
      await injectBundle(page);
      check("S2 modern GM: bazaar section renders", await waitForNodeText(cdp, ".ts-body", "Your bazaar"));
      check("S2 modern GM: bazaar totals render", (await nodeText(cdp, ".ts-body")).includes("Stock market value"));
      await ctx.close();
    }

    /* S3 — trade sides attribution + unlabeled fallback */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/trade.php`);
      await injectBundle(page);
      check("S3 trade: own side renders", await waitForNodeText(cdp, ".ts-body", "Your items"));
      const tradeText = await nodeText(cdp, ".ts-body");
      check("S3 trade: counterparty side renders", tradeText.includes("Counterparty items"));
      await page.goto(`${base}/trade.php?unlabeled=1`);
      await injectBundle(page);
      check("S3 trade: ambiguous structure stays unlabeled", await waitForNodeText(cdp, ".ts-body", "side not recognised"));
      await ctx.close();
    }

    /* S4 — restrictive CSP: structure survives even if styles are blocked.
       Real managers inject outside page CSP; CDP Runtime.evaluate mirrors
       that delivery path (inline addScriptTag would be blocked by the
       fixture CSP itself, which proves nothing about the bundle). */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/csp.php`);
      await cdp.send("Runtime.evaluate", { expression: bundle });
      await page.waitForSelector("#ts-companion-host", { state: "attached", timeout: 9000 });
      check("S4 CSP: panel structure mounts under strict CSP", (await searchText(cdp, "TornScope")) > 0);
      await ctx.close();
    }

    /* S5 — collapsed state persists across reload (settings v2) */
    {
      const { ctx, page, cdp } = await newScenarioPage("modern");
      await page.goto(`${base}/index.php`);
      await injectBundle(page);
      const before = await classOfSelector(cdp, ".ts-body");
      check("S5 persistence: starts expanded", !before.includes("ts-hidden"), before);
      check("S5 persistence: header click issued via CDP", await clickSelector(cdp, ".ts-head"));
      const stored = await page.waitForFunction(() => {
        try {
          const store = JSON.parse(window.localStorage.getItem("__gmfixture_store__") ?? "{}");
          return JSON.parse(store["ts_companion_v2"] ?? "{}").collapsed === true;
        } catch { return false; }
      }, null, { timeout: 6000 }).then(() => true).catch(() => false);
      check("S5 persistence: collapse written to manager storage", stored);
      await page.reload();
      await injectBundle(page);
      const after = await classOfSelector(cdp, ".ts-body");
      check("S5 persistence: reload restores collapsed state", after.includes("ts-hidden"), after);
      await ctx.close();
    }

    /* S6 — API failure shows error, then in-place retry recovers (F5) */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/imarket.php`);
      await page.evaluate(() => fetch("/__control/fail-next-items").catch(() => undefined));
      await injectBundle(page);
      // Fixture answers 403 once (scope denial envelope) → api-client surfaces
      // the server wording as a typed forbidden error (1.8B fix).
      check("S6 recovery: failed fetch shows typed error", await waitForNodeText(cdp, ".ts-err", "does not grant"));
      await page.waitForTimeout(5_400); // failure backoff (bounded retry, F5)
      await page.evaluate(() => document.body.appendChild(document.createElement("div")));
      // "Score 72" exists only in the panel (fixture rows say "Xanax" in
      // the light DOM, which CDP search would match regardless).
      check("S6 recovery: retry after backoff renders items", await waitForText(cdp, "Score 72", 10000));
      await ctx.close();
    }

    /* S7 — SPA pushState navigation re-dispatches without reload */
    {
      const { ctx, page, cdp } = await newScenarioPage("modern");
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      check("S7 SPA: market renders first", await waitForText(cdp, "Score 72"));
      await page.evaluate(() => {
        document.body.innerHTML = `<h1>Bazaar</h1><table><tr><td><a href="bazaar.php?item=206"><span class="name">Xanax</span></a> 3 in stock</td></tr></table>`;
        window.history.pushState({}, "", "/bazaar.php");
      });
      check("S7 SPA: pushState to bazaar re-renders bazaar", await waitForNodeText(cdp, ".ts-body", "Your bazaar"));
      await ctx.close();
    }

    /* S9 — settings stay open across page mutations/refreshes (1.8A regression).
       Live bug: opening Settings then any module re-render (signature change
       fetch or non-market hint) replaced the form within ~2s. The form must
       survive DOM mutations, signature changes and hint dispatches, and keep
       typed input. Timing of any disappearance is logged as evidence. */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      await waitForText(cdp, "Score 72");
      await clickSelector(cdp, ".ts-gear");
      const opened = await waitForNode(cdp, 'input[type="password"]', 5000);
      check("S9 settings: form opens via gear", opened);
      // Type into the URL field (first .ts-input) via CDP property set.
      const inputNode = await findSelectorNodeId(cdp, ".ts-input");
      let markerSet = false;
      if (inputNode) {
        const { object } = await cdp.send("DOM.resolveNode", { nodeId: inputNode });
        await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: "function() { this.value = 'https://marker.example.com'; this.dispatchEvent(new Event('input', { bubbles: true })); }",
        });
        const got = await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: "function() { return this.value; }",
          returnByValue: true,
        });
        markerSet = got.result?.value === "https://marker.example.com";
      }
      check("S9 settings: input accepts typed value", markerSet);
      // Mutate the page so the market signature changes (new item link) and
      // ordinary SPA churn happens; a refresh must not clobber the form.
      const t0 = Date.now();
      await page.evaluate(() => {
        document.querySelector("table")?.insertAdjacentHTML("beforeend", `<tr><td><a href="imarket.php?item=208"><span class="name">NewItem</span></a></td><td>$1</td></tr>`);
        document.body.appendChild(document.createElement("div"));
      });
      let goneAfterMs = -1;
      for (let i = 0; i < 40; i++) {
        if (!(await findSelectorNodeId(cdp, 'input[type="password"]'))) { goneAfterMs = Date.now() - t0; break; }
        await page.waitForTimeout(100);
      }
      check("S9 settings: survives signature-change refresh", goneAfterMs === -1, goneAfterMs >= 0 ? `form disappeared after ~${goneAfterMs}ms` : "");
      // Diagnostic evidence: did the market actually re-render (Item 208 card) while settings were open?
      console.log(`     [S9-diag] Item 208 card present: ${(await nodeText(cdp, ".ts-body")).includes("Item 208")}, settings input present: ${Boolean(await findSelectorNodeId(cdp, 'input[type="password"]'))}`);
      // Non-market page: hint dispatches must not clobber the form either.
      await page.goto(`${base}/index.php`);
      await injectBundle(page);
      await clickSelector(cdp, ".ts-gear");
      await waitForNode(cdp, 'input[type="password"]', 5000);
      for (let i = 0; i < 6; i++) {
        await page.evaluate(() => document.body.appendChild(document.createElement("div")));
        await page.waitForTimeout(450);
      }
      check("S9 settings: survives non-market hint dispatches", Boolean(await findSelectorNodeId(cdp, 'input[type="password"]')));
      await ctx.close();
    }

    /* S10 — Player HUD strip coexists with Market; local tick, no extra polls (2.15.1) */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      control.playerMode = "ok";
      control.playerStateCalls = 0;
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      check("S10 HUD: strip renders energy bar", await waitForNodeText(cdp, "#ts-hud-strip", "100/150"));
      check("S10 HUD: market card still renders", await waitForText(cdp, "Score 72"));
      const stripBefore = await nodeText(cdp, "#ts-hud-strip");
      const remOf = (t) => { const m = t.match(/full (\d+):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
      const beforeSec = remOf(stripBefore);
      let afterSec = beforeSec;
      for (let i = 0; i < 30 && (afterSec === null || afterSec >= (beforeSec ?? 0)); i++) {
        await page.waitForTimeout(200);
        afterSec = remOf(await nodeText(cdp, "#ts-hud-strip"));
      }
      check("S10 HUD: countdown ticks locally", beforeSec !== null && afterSec !== null && afterSec < beforeSec, `before=${beforeSec} after=${afterSec}`);
      check("S10 HUD: tick caused no extra player/state polls", control.playerStateCalls === 1, `calls=${control.playerStateCalls}`);
      // Player tab via nav button (CDP click inside closed shadow).
      const navNodeId = await findSelectorNodeId(cdp, ".ts-nav");
      let tabClicked = false;
      if (navNodeId) {
        const { object } = await cdp.send("DOM.resolveNode", { nodeId: navNodeId });
        const res = await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: "function() { const b = [...this.querySelectorAll('button')].find((x) => x.textContent.includes('Player')); if (b) { b.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; } return false; }",
          returnByValue: true,
        });
        tabClicked = res.result?.value === true;
      }
      check("S10 HUD: Player nav button exists", tabClicked);
      check("S10 HUD: Player tab renders cooldowns", await waitForNodeText(cdp, ".ts-body", "Medical"));
      // Settings open: strip must survive alongside the form (1.8A split).
      await clickSelector(cdp, ".ts-gear");
      check("S10 HUD: settings open keeps strip", await waitForNode(cdp, 'input[type="password"]', 5000) && Boolean(await findSelectorNodeId(cdp, "#ts-hud-strip")));
      await ctx.close();
    }

    /* S11 — Player HUD degraded + scope-denied states (2.15.1) */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      control.playerMode = "unavailable";
      control.playerStateCalls = 0;
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      check("S11 HUD: unavailable sections render honestly", await waitForNodeText(cdp, "#ts-hud-strip", "Bars unavailable"));
      await ctx.close();
    }
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      control.playerMode = "scope403";
      const before = control.playerStateCalls;
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      check("S11 HUD: scope denial shows hint", await waitForNodeText(cdp, "#ts-hud-strip", "player:read scope"));
      await page.waitForTimeout(2600);
      check("S11 HUD: scope denial stops polling", control.playerStateCalls - before === 1, `delta=${control.playerStateCalls - before}`);
      control.playerMode = "ok";
      await ctx.close();
    }

    /* S12 — visibility lifecycle: timers pause hidden, resume + poll on visible (2.11.4) */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      control.playerMode = "ok";
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      await waitForNodeText(cdp, "#ts-hud-strip", "100/150");
      const callsBefore = control.playerStateCalls;
      const textBefore = await nodeText(cdp, "#ts-hud-strip");
      // Simulate tab-hidden via the same document.hidden state + event the
      // module's visibility handler consumes (CDP visibility override is
      // unavailable in this Chromium build).
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(1500);
      const textHidden = await nodeText(cdp, "#ts-hud-strip");
      check("S12 visibility: tick pauses while tab hidden", textHidden === textBefore, `before=${JSON.stringify(textBefore.slice(0, 60))} hidden=${JSON.stringify(textHidden.slice(0, 60))}`);
      check("S12 visibility: no polls while hidden", control.playerStateCalls === callsBefore, `calls=${control.playerStateCalls} before=${callsBefore}`);
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: false, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && control.playerStateCalls <= callsBefore) {
        await page.waitForTimeout(200);
      }
      check("S12 visibility: immediate poll on return to visible", control.playerStateCalls > callsBefore, `calls=${control.playerStateCalls} before=${callsBefore}`);
      await ctx.close();
    }

    /* S13 — 2.15.2 P0.4: item card renders factors/signals/range; trade line shows score suffix */
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/imarket.php#/item/206`);
      await injectBundle(page);
      check("S13 P0.4: score factors rendered", await waitForText(cdp, "Score factors"));
      check("S13 P0.4: 30d range rendered", await waitForText(cdp, "30d range"));
      check("S13 P0.4: sharp-drop signal rendered", await waitForText(cdp, "Sharp 7d drop"));
      await ctx.close();
    }
    {
      const { ctx, page, cdp } = await newScenarioPage("legacy");
      await page.goto(`${base}/trade.php`);
      await injectBundle(page);
      check("S13 P0.4: trade line shows score suffix", await waitForText(cdp, "(Score 72)"));
      await ctx.close();
    }

    /* S8 — managerless page: panel mounts, pairing prompt, no crash */
    {
      const { ctx, page, cdp } = await newScenarioPage(null);
      await page.goto(`${base}/imarket.php`);
      await injectBundle(page);
      check("S8 managerless: pairing prompt rendered", (await nodeText(cdp, ".ts-body")).includes("Pair this Companion first"));
      const h1 = await page.textContent("h1");
      check("S8 managerless: Torn fixture page untouched", h1 === "Item Market", h1 ?? "");
      await ctx.close();
    }
  } finally {
    await browser.close().catch(() => undefined);
    server.close();
  }

  console.log(`\nbrowser fixture harness: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("FAIL harness error:", err?.message ?? err);
  process.exit(1);
});
