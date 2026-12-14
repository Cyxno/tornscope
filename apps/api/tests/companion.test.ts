import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { hashToken } from "../src/auth.js";
import { env } from "../src/env.js";
import { buildServer } from "../src/server.js";
import {
  addCompanionWatchlistItem,
  createCompanionToken,
  getCompanionBazaarContext,
  getCompanionItemContexts,
  getCompanionPlayerState,
  getCompanionTradeContext,
  listCompanionTokens,
  resolveCompanionToken,
  revokeCompanionToken,
} from "../src/services/companion.js";
import { createTransaction, createWatchlistItem } from "../src/services/trading.js";

/**
 * Trading Companion suite (2.14.3). Real PostgreSQL when TEST_DATABASE_URL
 * is set. Reserved catalog range 982xxx; cleaned up afterwards.
 *
 * The security invariants under test: tokens are stored hashed only;
 * a token authenticates ONLY the Companion context surface (a session
 * cookie does NOT); scopes gate watchlist writes; revocation is
 * immediate; foreign tokens are invisible (404); unknown cost basis and
 * missing reference prices stay null — never substituted.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const DAY_MS = 86_400_000;
const STRONG = 982_001;
const THIN = 982_002;
const ZERO = 982_003;
let userA = "";
let userB = "";
let cookieA = "";

const upsertCatalog = (itemId: number, name: string, marketPrice: bigint | null) =>
  db.tornItemCatalog.upsert({
    where: { itemId },
    create: { itemId, name, type: "Plushie", marketPrice },
    update: { name, type: "Plushie", marketPrice },
  });

async function seedSnapshots(itemId: number, series: readonly (readonly [daysAgo: number, price: bigint])[]): Promise<void> {
  const now = Date.now();
  await db.tornItemPriceSnapshot.createMany({
    data: series.map(([daysAgo, price]) => {
      const observedAt = new Date(now - daysAgo * DAY_MS);
      return {
        itemId,
        price,
        observedAt,
        observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
        source: "torn_items_market_price",
        quality: "observed",
      };
    }),
  });
}

const STRONG_SERIES: ReadonlyArray<readonly [number, bigint]> = [
  [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
  [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
];

function setCookieOf(res: { headers: Record<string, unknown> }): string | undefined {
  const value = res.headers["set-cookie"];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

beforeAll(async () => {
  if (!dbUrl) return;
  const [a, b] = await Promise.all([
    db.user.create({ data: { displayName: `comp-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    db.user.create({ data: { displayName: `comp-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
  ]);
  userA = a.id;
  userB = b.id;
  await upsertCatalog(STRONG, "Companion Strong", 800n);
  await upsertCatalog(THIN, "Companion Thin", 500n);
  await upsertCatalog(ZERO, "Companion Zero", 0n);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: 982_000, lt: 983_000 } } });
  await seedSnapshots(STRONG, STRONG_SERIES);
  await seedSnapshots(THIN, [[2, 600n], [1, 550n], [0, 500n]]);
  // Known cost basis for STRONG (2 @ 900); THIN/ZERO have no position.
  await createTransaction(userA, { type: "buy", itemId: STRONG, quantity: 2, unitPrice: 900 });
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const u of [userA, userB]) if (u) await db.user.delete({ where: { id: u } }).catch(() => undefined);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: 982_000, lt: 983_000 } } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: 982_000, lt: 983_000 } } }).catch(() => undefined);
  await db.$disconnect();
});

suite("companion token lifecycle (service)", () => {
  it("stores only the SHA-256 hash; plaintext appears exactly once at creation", async () => {
    const created = await createCompanionToken(userA, { label: "test laptop" });
    expect(created.token.startsWith("tsc_")).toBe(true);
    expect(created.scopes).toEqual(["context:read", "watchlist:write"]);
    const row = await db.companionToken.findUnique({ where: { id: created.id } });
    expect(row?.tokenHash).toBe(hashToken(created.token));
    expect(row?.tokenHash).not.toContain(created.token);
    const listed = await listCompanionTokens(userA);
    expect(JSON.stringify(listed)).not.toContain(created.token);
    const resolved = await resolveCompanionToken(created.token);
    expect(resolved?.userId).toBe(userA);
  });

  it("AUD-11: omitted expiresInDays defaults to 90 days; explicit null never expires", async () => {
    const defaulted = await createCompanionToken(userA, { label: "default-expiry" });
    expect(defaulted.expiresAt).not.toBeNull();
    const lifetimeSec = defaulted.expiresAt! - defaulted.createdAt;
    expect(lifetimeSec).toBeGreaterThan(89 * 86_400);
    expect(lifetimeSec).toBeLessThanOrEqual(90 * 86_400);
    // The defaulted token still authenticates (expiry is in the future).
    expect((await resolveCompanionToken(defaulted.token))?.userId).toBe(userA);

    const permanent = await createCompanionToken(userA, { label: "opt-out", expiresInDays: null });
    expect(permanent.expiresAt).toBeNull();
    expect((await resolveCompanionToken(permanent.token))?.userId).toBe(userA);

    // Hygiene: this suite shares userA across tests and the per-user token
    // cap (10 active) is cumulative — revoke the tokens created above so
    // later HTTP-surface tests are not starved by this test's creates.
    await revokeCompanionToken(userA, defaulted.id);
    await revokeCompanionToken(userA, permanent.id);
  });

  it("expiry: expiresInDays stamps expiresAt; an elapsed token resolves null", async () => {
    const created = await createCompanionToken(userA, { expiresInDays: 30 });
    expect(created.expiresAt).not.toBeNull();
    expect(created.expiresAt! - created.createdAt).toBeGreaterThan(29 * 86_400);
    await db.companionToken.update({ where: { id: created.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await resolveCompanionToken(created.token)).toBeNull();
  });

  it("revocation is immediate and idempotent; foreign revoke answers 404", async () => {
    const created = await createCompanionToken(userA, {});
    expect(await revokeCompanionToken(userA, created.id)).toEqual({ revoked: true });
    expect(await resolveCompanionToken(created.token)).toBeNull();
    expect(await revokeCompanionToken(userA, created.id)).toEqual({ revoked: true });
    await expect(revokeCompanionToken(userB, created.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(resolveCompanionToken("tsc_" + "x".repeat(43))).resolves.toBeNull();
    await expect(resolveCompanionToken(undefined)).resolves.toBeNull();
  });
});

suite("companion contexts (service)", () => {
  it("items: strong item scores with complete confidence; thin/unpriced stay honest nulls", async () => {
    await createWatchlistItem(userA, { itemId: STRONG });
    const { items } = await getCompanionItemContexts(userA, [STRONG, THIN, ZERO, 982_999]);
    const byId = new Map(items.map((i) => [i.itemId, i]));

    const strong = byId.get(STRONG)!;
    expect(strong.gatesPassed).toBe(true);
    expect(strong.opportunityScore).not.toBeNull();
    expect(strong.dataConfidence).toBe("complete");
    expect(strong.referencePrice).toBe(1000);
    expect(strong.currentPrice).toBe(800);
    expect(strong.onWatchlist).toBe(true);
    expect(strong.inPortfolio).toBe(true);

    const thin = byId.get(THIN)!;
    expect(thin.gatesPassed).toBe(false);
    expect(thin.opportunityScore).toBeNull();
    expect(thin.gateReasons).toContain("insufficient_observations");
    expect(thin.referencePrice).toBe(550);
    expect(thin.onWatchlist).toBe(false);

    const zero = byId.get(ZERO)!;
    expect(zero.currentPrice).toBeNull();
    expect(zero.gateReasons).toEqual(
      expect.arrayContaining(["no_current_price", "insufficient_observations", "no_reference_price", "stale_observation"])
    );
    expect(zero.dataConfidence).toBe("unavailable");
    expect(zero.opportunityScore).toBeNull();

    const unknown = byId.get(982_999)!;
    expect(unknown.name).toBeNull();
    expect(unknown.referencePrice).toBeNull();
    expect(unknown.dataConfidence).toBe("unavailable");
  });

  it("trade: market/purchase/estimated figures stay separate; unknown cost is null, totals flag incompleteness", async () => {
    const res = await getCompanionTradeContext(userA, {
      own: [
        { itemId: STRONG, quantity: 2 },
        { itemId: THIN, quantity: 1 },
      ],
    });
    expect(res.counterparty).toBeNull();
    expect(res.unlabeled).toBeNull();
    expect(res.feeBps).toBe(500);
    const own = res.own!;
    const strongLine = own.lines.find((l) => l.itemId === STRONG)!;
    expect(strongLine.marketValue).toBe(1600); // 800 × 2, catalog price
    expect(strongLine.purchaseValue).toBe(1800); // known basis 2 × 900
    expect(strongLine.estimatedNetProceeds).toBe(1900); // sell @ median 1000 ×2 − 5% fee
    const thinLine = own.lines.find((l) => l.itemId === THIN)!;
    expect(thinLine.marketValue).toBe(500);
    expect(thinLine.purchaseValue).toBeNull(); // unknown basis — never substituted
    expect(thinLine.estimatedNetProceeds).toBe(523); // median 550 − floor(5% fee)=27

    expect(own.marketValueTotal).toBe(2100);
    expect(own.marketValueComplete).toBe(true);
    expect(own.purchaseValueTotal).toBe(1800);
    expect(own.purchaseValueComplete).toBe(false); // THIN unknown → incomplete, stated honestly
    expect(own.estimatedNetTotal).toBe(2423);
    expect(own.estimatedNetComplete).toBe(true);
  });

  it("trade: unlabeled group (unidentifiable side) is valued but never attributed to a side", async () => {
    const res = await getCompanionTradeContext(userA, { unlabeled: [{ itemId: ZERO, quantity: 4 }] });
    expect(res.own).toBeNull();
    expect(res.counterparty).toBeNull();
    const unlabeled = res.unlabeled!;
    expect(unlabeled.lines).toHaveLength(1);
    expect(unlabeled.lines[0]!.marketValue).toBeNull();
    expect(unlabeled.marketValueTotal).toBeNull();
    expect(unlabeled.marketValueComplete).toBe(false);
  });

  it("bazaar: known cost basis is capped at the recorded position qty; excess stays unknown (review M3)", async () => {
    const res = await getCompanionBazaarContext(userA, [
      { itemId: STRONG, quantity: 2 },
      { itemId: ZERO, quantity: 5 },
    ]);
    expect(res.feeBps).toBe(0); // bazaar channel preset
    const strongLine = res.lines.find((l) => l.itemId === STRONG)!;
    expect(strongLine.knownCostBasis).toBe(1800); // avg 900 × 2 = recorded position
    expect(strongLine.marketValue).toBe(1600); // 800 × 2
    const zeroLine = res.lines.find((l) => l.itemId === ZERO)!;
    expect(zeroLine.knownCostBasis).toBeNull();
    expect(zeroLine.marketValue).toBeNull();
    expect(zeroLine.estimatedNetProceeds).toBeNull();
    expect(res.knownCostBasisTotal).toBe(1800);
    expect(res.knownCostBasisComplete).toBe(false);
    expect(res.stockMarketValueComplete).toBe(false);

    // Beyond the journal-recorded quantity (position = 2): no known basis.
    const over = await getCompanionBazaarContext(userA, [{ itemId: STRONG, quantity: 3 }]);
    expect(over.lines[0]!.knownCostBasis).toBeNull();
    expect(over.knownCostBasisTotal).toBeNull();
    expect(over.stockMarketValueTotal).toBe(2400); // market value is unaffected
  });

  it("watchlist add: creates once, conflicts when active, reactivates when inactive", async () => {
    const first = await addCompanionWatchlistItem(userB, THIN);
    expect(first).toEqual({ itemId: THIN, onWatchlist: true, reactivated: false });
    await expect(addCompanionWatchlistItem(userB, THIN)).rejects.toMatchObject({ statusCode: 409 });
    const row = await db.tradingWatchlistItem.findFirst({ where: { userId: userB, itemId: THIN } });
    await db.tradingWatchlistItem.update({ where: { id: row!.id }, data: { active: false } });
    const again = await addCompanionWatchlistItem(userB, THIN);
    expect(again.reactivated).toBe(true);
    const after = await db.tradingWatchlistItem.findFirst({ where: { userId: userB, itemId: THIN } });
    expect(after?.active).toBe(true);
  });
});

suite("companion HTTP surface (token-only context, session token management)", () => {
  it("context endpoints reject missing tokens and session cookies; valid token + scope checks pass", async () => {
    const app = await buildServer();
    try {
      const created = await createCompanionToken(userA, { label: "http test" });
      // A read-only-scoped token inserted directly (we need its plaintext):
      const readOnlyPlain = "tsc_" + randomBytes(32).toString("base64url");
      await db.companionToken.create({
        data: { userId: userA, tokenHash: hashToken(readOnlyPlain), scopes: ["context:read"] },
      });

      const payload = JSON.stringify({ itemIds: [STRONG] });
      const noAuth = await app.inject({ method: "POST", url: "/api/companion/context/items", headers: { "content-type": "application/json" }, payload });
      expect(noAuth.statusCode).toBe(401); // unauthenticated (2.11: invalid/missing token is 401, scope denial stays 403)

      // Bootstrap a real session cookie: it must NOT authenticate the context surface.
      const boot = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { "x-forwarded-for": `10.7.1.${(randomBytes(1)[0]! % 200) + 2}` },
      });
      cookieA = setCookieOf(boot) ?? "";
      expect(cookieA).toBeTruthy();
      const withCookie = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: { cookie: cookieA, "content-type": "application/json" },
        payload,
      });
      expect(withCookie.statusCode).toBe(401);

      const ok = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: { authorization: `Bearer ${created.token}`, "content-type": "application/json" },
        payload,
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().items[0].itemId).toBe(STRONG);

      // Scope enforcement: read-only token cannot write the watchlist.
      const scopeDenied = await app.inject({
        method: "POST",
        url: "/api/companion/watchlist",
        headers: { authorization: `Bearer ${readOnlyPlain}`, "content-type": "application/json" },
        payload: JSON.stringify({ itemId: THIN }),
      });
      expect(scopeDenied.statusCode).toBe(403);

      // Revocation takes effect immediately.
      await revokeCompanionToken(userA, created.id);
      const afterRevoke = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: { authorization: `Bearer ${created.token}`, "content-type": "application/json" },
        payload,
      });
      expect(afterRevoke.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("a Bearer token never authenticates non-companion routes or token management", async () => {
    const app = await buildServer();
    try {
      const created = await createCompanionToken(userA, { label: "route-scope probe" });
      const me = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { authorization: `Bearer ${created.token}`, "x-forwarded-for": `10.7.3.${(randomBytes(1)[0]! % 200) + 2}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().id).not.toBe(userA); // session branch ignored the Bearer entirely

      const mgmt = await app.inject({
        method: "GET",
        url: "/api/companion/tokens",
        headers: { authorization: `Bearer ${created.token}`, "x-forwarded-for": `10.7.4.${(randomBytes(1)[0]! % 200) + 2}` },
      });
      expect(mgmt.statusCode).toBe(200);
      expect(mgmt.json().items).toEqual([]); // the anonymous session's (empty) list, not userA's
    } finally {
      await app.close();
    }
  });

  it("COMPANION_ENABLED=false answers 404 on both surfaces", async () => {
    const app = await buildServer();
    const mutable = env.companion as { enabled: boolean };
    const previous = mutable.enabled;
    mutable.enabled = false;
    try {
      const created = await createCompanionToken(userA, {});
      const ctx = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: { authorization: `Bearer ${created.token}`, "content-type": "application/json" },
        payload: JSON.stringify({ itemIds: [STRONG] }),
      });
      expect(ctx.statusCode).toBe(404);
      const mgmt = await app.inject({ method: "GET", url: "/api/companion/tokens", headers: { cookie: cookieA } });
      expect(mgmt.statusCode).toBe(404);
    } finally {
      mutable.enabled = previous;
      await app.close();
    }
  });

  it("token management via session: create shows plaintext once, list hides it, delete revokes", async () => {
    const app = await buildServer();
    try {
      const boot = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { "x-forwarded-for": `10.7.2.${(randomBytes(1)[0]! % 200) + 2}` },
      });
      const cookie = setCookieOf(boot)!;
      const headers = { cookie, origin: "http://localhost:5173", host: "localhost:5173", "content-type": "application/json" };
      const created = await app.inject({ method: "POST", url: "/api/companion/tokens", headers, payload: JSON.stringify({ label: "via http" }) });
      // AUD-43: creations answer 201.
      expect(created.statusCode).toBe(201);
      const body = created.json();
      expect(body.token.startsWith("tsc_")).toBe(true);

      const listed = await app.inject({ method: "GET", url: "/api/companion/tokens", headers: { cookie } });
      expect(listed.statusCode).toBe(200);
      expect(JSON.stringify(listed.json())).not.toContain(body.token);

      const revoked = await app.inject({ method: "DELETE", url: `/api/companion/tokens/${body.id}`, headers });
      expect(revoked.statusCode).toBe(200);
      const ctx = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: { authorization: `Bearer ${body.token}`, "content-type": "application/json" },
        payload: JSON.stringify({ itemIds: [STRONG] }),
      });
      expect(ctx.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("scope choice at creation (2.15.0): read-only token reads context but cannot write the watchlist; invalid scopes rejected", async () => {
    const app = await buildServer();
    try {
      const boot = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { "x-forwarded-for": `10.7.5.${(randomBytes(1)[0]! % 200) + 2}` },
      });
      const cookie = setCookieOf(boot)!;
      const headers = { cookie, origin: "http://localhost:5173", host: "localhost:5173", "content-type": "application/json" };

      const ro = await app.inject({
        method: "POST",
        url: "/api/companion/tokens",
        headers,
        payload: JSON.stringify({ label: "read only", scopes: ["context:read"] }),
      });
      expect(ro.statusCode).toBe(201);
      expect(ro.json().scopes).toEqual(["context:read"]);

      const read = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: { authorization: `Bearer ${ro.json().token}`, "content-type": "application/json" },
        payload: JSON.stringify({ itemIds: [STRONG] }),
      });
      expect(read.statusCode).toBe(200);

      const write = await app.inject({
        method: "POST",
        url: "/api/companion/watchlist",
        headers: { authorization: `Bearer ${ro.json().token}`, "content-type": "application/json" },
        payload: JSON.stringify({ itemId: THIN }),
      });
      expect(write.statusCode).toBe(403);

      // Unknown scope and empty scope list are validation errors, not silent defaults.
      const badScope = await app.inject({
        method: "POST",
        url: "/api/companion/tokens",
        headers,
        payload: JSON.stringify({ scopes: ["admin:all"] }),
      });
      expect(badScope.statusCode).toBe(400);
      const emptyScopes = await app.inject({
        method: "POST",
        url: "/api/companion/tokens",
        headers,
        payload: JSON.stringify({ scopes: [] }),
      });
      expect(emptyScopes.statusCode).toBe(400);

      // Omitted scopes keep the legacy default (both scopes) — existing clients unaffected.
      const legacy = await createCompanionToken(userA, { label: "legacy default" });
      expect(legacy.scopes).toEqual(["context:read", "watchlist:write"]);
    } finally {
      await app.close();
    }
  });

  it("player/state (2.15.1): player:read gates access; no-key profiles degrade per section, never 500", async () => {
    const app = await buildServer();
    try {
      const headersFor = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
      const payload = JSON.stringify({});

      // Tokens without player:read (read-only and legacy-default) are refused.
      const readOnly = await createCompanionToken(userA, { label: "hud-denied", scopes: ["context:read"] });
      const denied = await app.inject({ method: "POST", url: "/api/companion/player/state", headers: headersFor(readOnly.token), payload });
      expect(denied.statusCode).toBe(403);
      expect(JSON.stringify(denied.json())).toContain("player:read");

      const legacyDefault = await createCompanionToken(userA, { label: "hud-legacy" });
      expect(legacyDefault.scopes).not.toContain("player:read");
      const legacyDenied = await app.inject({
        method: "POST",
        url: "/api/companion/player/state",
        headers: headersFor(legacyDefault.token),
        payload,
      });
      expect(legacyDenied.statusCode).toBe(403);
      // …while that same legacy token still works for the original context surface.
      const legacyCtx = await app.inject({
        method: "POST",
        url: "/api/companion/context/items",
        headers: headersFor(legacyDefault.token),
        payload: JSON.stringify({ itemIds: [STRONG] }),
      });
      expect(legacyCtx.statusCode).toBe(200);

      // player:read token: userA has no Torn credential → every section
      // degrades honestly (200 + unavailable/no_api_key), never fabricated.
      const hud = await createCompanionToken(userA, { label: "hud-ok", scopes: ["context:read", "player:read"] });
      const ok = await app.inject({ method: "POST", url: "/api/companion/player/state", headers: headersFor(hud.token), payload });
      expect(ok.statusCode).toBe(200);
      const body = ok.json();
      expect(body.bars.state).toBe("unavailable");
      expect(body.bars.data).toBeNull();
      expect(body.bars.reason).toBe("no_api_key");
      expect(body.cooldowns.state).toBe("unavailable");
      expect(body.travel.state).toBe("unavailable");
      expect(body.player.state).toBe("unavailable");
      expect(body.upcoming).toEqual([]);
      expect(typeof body.generatedAt).toBe("number");
      expect(typeof body.serverTime).toBe("number");

      // Session cookie alone never authenticates the token surface.
      const withCookie = await app.inject({
        method: "POST",
        url: "/api/companion/player/state",
        headers: { cookie: cookieA, "content-type": "application/json" },
        payload,
      });
      expect(withCookie.statusCode).toBe(401);

      // Expired token → 401 as well (unauthenticated, indistinguishable).
      const expired = await createCompanionToken(userA, { label: "hud-expired", scopes: ["player:read"] });
      await db.companionToken.update({
        where: { id: expired.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const expiredRes = await app.inject({
        method: "POST",
        url: "/api/companion/player/state",
        headers: headersFor(expired.token),
        payload,
      });
      expect(expiredRes.statusCode).toBe(401);

      // Service-level: same degradation without HTTP.
      const direct = await getCompanionPlayerState(userA);
      expect(direct.bars.state).toBe("unavailable");
    } finally {
      await app.close();
    }
  });
});
