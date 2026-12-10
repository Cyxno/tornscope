#!/usr/bin/env node
/* global process, console, URL, document, window, NodeFilter, localStorage */
/**
 * Live/Today redesign screenshot capture (before/after evidence).
 *
 * Renders the REAL TornScope web app (Vite dev server) in headless Chromium
 * and intercepts only the JSON API calls the Today route already makes
 * (/api/me, /api/today, /api/daily-summary, /api/alerts/unread-count,
 * /api/faction/organized-crimes) with payloads in the exact shared-schema
 * shapes, generated relative to the real clock so countdowns tick live.
 * No backend, database or API behavior is involved or changed; this only
 * proves how the shipped presentation components lay out given a payload.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:5199 node capture-screenshots.mjs --label before
 *   BASE_URL=http://127.0.0.1:5199 node capture-screenshots.mjs --label after
 *
 * Env:
 *   PLAYWRIGHT_MODULE  path to playwright-core (default /tmp/ts213/…)
 *   PLAYWRIGHT_CHROMIUM path to a Chromium executable (default ~/.cache/…)
 *
 * Output: screenshots/<label>/today-{mobile,desktop}-{dark,light}.png
 * (viewport), …-full.png (full page), plus metrics-<label>.json with page
 * heights and the on-page offset of each live section — the quantitative
 * "how much scrolling" evidence.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:5199";
const labelIdx = process.argv.indexOf("--label");
const LABEL = labelIdx >= 0 ? process.argv[labelIdx + 1] : "before";
const OUT = join(HERE, "screenshots", LABEL);
mkdirSync(OUT, { recursive: true });

const pwPath = process.env.PLAYWRIGHT_MODULE ?? "/tmp/ts213/node_modules/playwright-core/index.mjs";
const { chromium } = await import(pwPath);
const exe =
  process.env.PLAYWRIGHT_CHROMIUM ??
  `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;

/* ------------------------------------------------------------------ */
/* Mock payloads (shared-schema shapes, clock-relative)                */
/* ------------------------------------------------------------------ */

function bar(nowSec, key, label, current, max, fullInSec) {
  const fullAt = fullInSec === null ? null : nowSec + fullInSec;
  return {
    key, label, current, max,
    percent: max > 0 ? Math.min(100, Math.round((current / max) * 1000) / 10) : 0,
    overCap: Math.max(0, current - max),
    increment: 1, intervalSeconds: 60,
    fullAt,
    remainingSeconds: fullInSec,
    regenPerHour: 60,
    regenState: current > max ? "paused" : current >= max ? "full" : fullAt ? "regenerating" : "paused",
    provenance: "exact",
  };
}
function cd(kind, label, endsInSec) {
  return endsInSec === null
    ? { kind, label, state: "ready", endsAt: null, remainingSeconds: null, provenance: "exact" }
    : { kind, label, state: "active", endsAt: endsInSec.at, remainingSeconds: endsInSec.left, provenance: "exact" };
}

function todayPayload(scenario) {
  const nowMs = Date.now();
  const s = Math.floor(nowMs / 1000);
  const base = {
    fetchedAt: nowMs, serverTime: s, demo: false, stale: false,
    player: { name: "Cyxno", level: 87, status: { state: "Okay", description: "Okay", details: null, until: null } },
    access: { level: 4, type: "Full Access", note: null },
    hospital: null, jail: null,
  };
  if (scenario === "traveling") {
    const landsAt = s + 2 * 3600 + 41 * 60;
    return {
      ...base,
      bars: {
        energy: bar(s, "energy", "Energy", 112, 150, 38 * 60),
        nerve: bar(s, "nerve", "Nerve", 34, 40, 9 * 60),
        happy: bar(s, "happy", "Happy", 2500, 2500, null),
        life: bar(s, "life", "Life", 1711, 2000, 2 * 3600 + 5 * 60),
      },
      cooldowns: {
        drug: cd("drug", "Drug cooldown", { at: s + 47 * 60, left: 47 * 60 }),
        booster: cd("booster", "Booster cooldown", null),
        medical: cd("medical", "Medical cooldown", { at: s + 3 * 3600 + 12 * 60, left: 3 * 3600 + 12 * 60 }),
      },
      travel: {
        state: "traveling", country: "Japan", direction: "outbound", method: "Flight",
        departedAt: s - (3600 + 19 * 60), landsAt, remainingSeconds: landsAt - s,
        durationSeconds: 4 * 3600, provenance: "exact", unavailableReason: null, requiredAccess: null, syncedAt: s,
      },
      bank: {
        state: "active", amount: 12_480_000, principal: 12_170_000, profit: 310_000,
        returnPct: 2.55, annualizedPct: 31.1, durationDays: 30,
        investedAt: s - 24 * 86400, maturesAt: s + 6 * 86400 + 3600,
        remainingSeconds: 6 * 86400 + 3600, provenance: "exact", unavailableReason: null, requiredAccess: null,
      },
      education: {
        state: "active", courseId: 42, courseName: "BSc Computing", categoryName: "Software Engineering",
        completesAt: s + 2 * 86400 + 5 * 3600, remainingSeconds: 2 * 86400 + 5 * 3600,
        provenance: "exact", unavailableReason: null, requiredAccess: null,
      },
      upcoming: [
        { id: "bar:nerve", category: "bar", title: "Nerve full", at: s + 9 * 60, remainingSeconds: 9 * 60, severity: "info" },
        { id: "bar:energy", category: "bar", title: "Energy full", at: s + 38 * 60, remainingSeconds: 38 * 60, severity: "info" },
        { id: "cooldown:drug", category: "cooldown", title: "Drug cooldown ready", at: s + 47 * 60, remainingSeconds: 47 * 60, severity: "success" },
        { id: "travel:landing", category: "travel", title: "Landing in Japan", at: landsAt, remainingSeconds: landsAt - s, severity: "warning" },
      ],
    };
  }
  if (scenario === "home-ready") {
    return {
      ...base,
      bars: {
        energy: bar(s, "energy", "Energy", 400, 150, null),
        nerve: bar(s, "nerve", "Nerve", 40, 40, null),
        happy: bar(s, "happy", "Happy", 2412, 2500, 11 * 60),
        life: bar(s, "life", "Life", 2000, 2000, null),
      },
      cooldowns: {
        drug: cd("drug", "Drug cooldown", null),
        booster: cd("booster", "Booster cooldown", null),
        medical: cd("medical", "Medical cooldown", null),
      },
      travel: {
        state: "home", country: null, direction: null, method: null,
        departedAt: null, landsAt: null, remainingSeconds: null, durationSeconds: null,
        provenance: "exact", unavailableReason: null, requiredAccess: null, syncedAt: s,
      },
      bank: {
        state: "mature", amount: 12_480_000, principal: 12_170_000, profit: 310_000,
        returnPct: 2.55, annualizedPct: 31.1, durationDays: 30,
        investedAt: s - 30 * 86400, maturesAt: null, remainingSeconds: null,
        provenance: "exact", unavailableReason: null, requiredAccess: null,
      },
      education: {
        state: "complete", courseId: 42, courseName: "BSc Computing", categoryName: "Software Engineering",
        completesAt: s - 3600, remainingSeconds: null,
        provenance: "exact", unavailableReason: null, requiredAccess: null,
      },
      upcoming: [
        { id: "bar:happy", category: "bar", title: "Happy full", at: s + 11 * 60, remainingSeconds: 11 * 60, severity: "info" },
      ],
    };
  }
  // stale-unavailable: honest missing/unknown states
  return {
    ...base, stale: true, fetchedAt: nowMs - 120_000,
    bars: {
      energy: null,
      nerve: bar(s, "nerve", "Nerve", 12, 40, null),
      happy: bar(s, "happy", "Happy", 1800, 2500, null),
      life: bar(s, "life", "Life", 900, 2000, null),
    },
    cooldowns: {
      drug: cd("drug", "Drug cooldown", null),
      booster: null,
      medical: cd("medical", "Medical cooldown", { at: s + 22 * 60, left: 22 * 60 }),
    },
    travel: {
      state: "unavailable", country: null, direction: null, method: null,
      departedAt: null, landsAt: null, remainingSeconds: null, durationSeconds: null,
      provenance: "exact", unavailableReason: null, requiredAccess: "Minimal", syncedAt: null,
    },
    bank: {
      state: "unavailable", amount: null, principal: null, profit: null, returnPct: null,
      annualizedPct: null, durationDays: null, investedAt: null, maturesAt: null,
      remainingSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: "Limited",
    },
    education: {
      state: "none", courseId: null, courseName: null, categoryName: null,
      completesAt: null, remainingSeconds: null,
      provenance: "exact", unavailableReason: null, requiredAccess: null,
    },
    upcoming: [],
  };
}

const meta = (s) => ({
  confidence: "complete", reason: null, lastRefreshedAt: s,
  coverage: { from: null, to: null, hasKnownGaps: false },
});
const kpi = (value) => ({ value, provenance: "exact", availability: "ok" });

function dailySummary() {
  const s = Math.floor(Date.now() / 1000);
  const dayStart = s - (s % 86400);
  const date = new Date().toISOString().slice(0, 10);
  return {
    date, timezone: "Europe/Amsterdam",
    range: { from: dayStart, to: s },
    generatedAt: Date.now(), ongoingDay: true,
    netWorth: {
      start: 412_000_000, startAt: dayStart, end: 413_850_000, endAt: s,
      delta: 1_850_000, changePct: 0.45, coverage: "full",
      drivers: [
        { kind: "cash_flow", label: "Cash", magnitude: 1_240_000, certainty: "exact" },
        { kind: "bank_move", label: "Bank", magnitude: 410_000, certainty: "exact" },
        { kind: "travel_profit", label: "Travel profit (est.)", magnitude: 200_000, certainty: "estimated" },
      ],
      activity: [], confidence: meta(s),
    },
    cashFlow: { received: kpi(4_210_000), spent: kpi(2_360_000), net: kpi(1_850_000), topInflow: [], topOutflow: [], confidence: meta(s) },
    economicEffect: { trueIncome: kpi(2_900_000), trueExpense: kpi(1_050_000), net: kpi(1_850_000), confidence: meta(s) },
    assetConversions: { convertedIn: kpi(900_000), convertedOut: kpi(1_310_000), bankTransfers: 12_170_000, rows: [], confidence: meta(s) },
    travel: { trips: 1, estimatedProfit: kpi(200_000), confidence: meta(s) },
    drugs: {
      uses: 2, estimatedConsumptionValue: kpi(2_100_000), valueUnknownCount: 0,
      xanax: { consumed: 1, confirmedPersonal: 1, confirmedFaction: 0, confirmedOther: 0, openingInventoryUnknown: 0, unknown: 0, estimatedValue: 2_100_000 },
      confidence: meta(s),
    },
    rehab: { visits: 0, cost: kpi(0), sessionsUnavailable: 0 },
    highlights: [
      { kind: "large_cash_in", label: "Bazaar sales", amount: 1_850_000, occurredAt: s - 3600, tone: "positive" },
      { kind: "travel_profit", label: "Hawaii run", amount: 200_000, occurredAt: s - 7200, tone: "accent" },
    ],
    progression: null,
    overallConfidence: meta(s),
  };
}

function me() {
  return {
    userId: "shot-user", displayName: "Cyxno", timezone: "Europe/Amsterdam",
    isDemo: false,
    headsUp: { travelPreMin: 30, drugPreMin: 15, boosterPreMin: 15, medicalPreMin: 15, ocPreMin: 60, bankPreMin: 1440 },
    capabilities: null, accessType: "Full Access", accessLevel: 4,
    torn: { tornId: 1816206, name: "Cyxno", level: 87, rank: "Professional", factionId: 1234, factionName: "Example Faction" },
    hasApiKey: true, needsOnboarding: false, demoAvailable: false, activeSessions: 1,
    syncHealth: { lastSuccessAt: Math.floor(Date.now() / 1000), running: false, errorCount: 0 },
    setupPhase: "caught_up",
  };
}

function ocs(scenario) {
  if (scenario !== "traveling") return { ocs: [], note: null };
  const s = Math.floor(Date.now() / 1000);
  return {
    ocs: [{
      ocId: 7, name: "Museum Exhibit Heist", status: "Planning", state: "active",
      difficulty: 5, tier: 5, executedAt: null, planningAt: s - 3600, readyAt: s + 65 * 60,
      slotsFilled: 8, slotsTotal: 10, myParticipation: true, myPosition: "Muscle",
      participantsIdentifiable: true, rewardMoney: 4_000_000, rewardRespect: 120,
      rewardItems: null, rewardItemsDetailed: null, rewardEstimatedTotal: null,
      rewardValueComplete: true, payoutPercentage: 100, paidBy: null, paidAt: null,
      payoutType: null, participants: [],
    }],
    note: null,
  };
}

/* ------------------------------------------------------------------ */

const VIEWPORTS = [
  ["mobile", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 800 }],
];
const THEMES = ["dark", "light"];
const SCENARIOS = ["traveling", "home-ready", "stale-unavailable"];

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const metrics = [];

for (const scenario of SCENARIOS) {
  const payload = todayPayload(scenario);
  const ocPayload = ocs(scenario);
  for (const theme of THEMES) {
    for (const [vpName, viewport] of VIEWPORTS) {
      // Primary evidence set is scenario A at every combo; B/C at mobile-dark
      // and mobile-light only (keeps the set reviewable).
      const primary = scenario === "traveling";
      if (!primary && vpName !== "mobile") continue;
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      await ctx.addInitScript((th) => {
        localStorage.setItem(
          "tornscope.appearance.v1",
          JSON.stringify({ theme: th, accent: "teal", palette: "default", density: "comfortable", motion: "system", canvas: th === "dark" ? "graphite" : "paper" })
        );
      }, theme);
      const page = await ctx.newPage();
      await page.route("**/api/**", async (route) => {
        const url = new URL(route.request().url());
        const json = (body) =>
          route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
        if (url.pathname === "/api/me") return json(me());
        if (url.pathname === "/api/today") return json(payload);
        if (url.pathname === "/api/daily-summary") return json(dailySummary());
        if (url.pathname === "/api/alerts/unread-count") return json({ count: 2 });
        if (url.pathname === "/api/faction/organized-crimes") return json(ocPayload);
        return json({});
      });
      const tag = `today-${scenario}-${vpName}-${theme}`;
      page.on("pageerror", (e) => console.log(`  pageerror(${tag}): ${String(e).slice(0, 160)}`));
      await page.goto(`${BASE}/today`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(2500);
      const m = await page.evaluate(() => {
        const topOfText = (needle) => {
          const root = document.querySelector("main") ?? document.body;
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (node.textContent && node.textContent.includes(needle)) {
              const el = node.parentElement;
              if (el && el.offsetParent !== null) return Math.round(el.getBoundingClientRect().top + window.scrollY);
            }
          }
          return null;
        };
        return {
          scrollHeight: document.documentElement.scrollHeight,
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          energyTop: topOfText("Energy"),
          drugTop: topOfText("Drug"),
          travelTop: topOfText("Travel"),
          upcomingTop: topOfText("Upcoming"),
        };
      });
      metrics.push({ tag, label: LABEL, ...m });
      await page.screenshot({ path: join(OUT, `${tag}.png`) });
      await page.screenshot({ path: join(OUT, `${tag}-full.png`), fullPage: true });
      console.log(`${tag}: h=${m.scrollHeight} energy@${m.energyTop} drug@${m.drugTop} travel@${m.travelTop} upcoming@${m.upcomingTop} overflowX=${m.scrollWidth > m.clientWidth}`);
      await ctx.close();
    }
  }
}
await browser.close();
writeFileSync(join(OUT, `metrics-${LABEL}.json`), JSON.stringify(metrics, null, 1));
console.log(`done — ${metrics.length} shots in ${OUT}`);
