import { describe, expect, it, afterAll } from "vitest";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";

/**
 * Dedicated subscribe rate limit: POST /api/notifications/subscribe is
 * limited per client IP (20 per 10 minutes) so endpoint registration can
 * never be spammed. Separate test FILE on purpose — the limiter is
 * in-process and this file gets a fresh one.
 *
 * Runs against a real PostgreSQL when TEST_DATABASE_URL is set.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;

const db = getPrismaClient();
const cleanupUserIds: string[] = [];

function setCookieOf(res: { headers: Record<string, unknown> }): string | undefined {
  const value = res.headers["set-cookie"];
  const first = Array.isArray(value) ? value[0] : (value as string | undefined);
  return first?.split(";")[0];
}

afterAll(async () => {
  for (const id of cleanupUserIds) {
    await db.pushSubscription.deleteMany({ where: { userId: id } }).catch(() => undefined);
    await db.notificationPreference.deleteMany({ where: { userId: id } }).catch(() => undefined);
    await db.userSession.deleteMany({ where: { userId: id } }).catch(() => undefined);
    await db.appSetting.deleteMany({ where: { userId: id } }).catch(() => undefined);
    await db.user.deleteMany({ where: { id, isDemo: false } }).catch(() => undefined);
  }
});

suite("subscribe rate limit", () => {
  it("blocks after 20 subscribe attempts from one address", async () => {
    const app = await buildServer();
    try {
      // Bootstrap a session like a browser would (identity keyed on the
      // forwarded client address), so every attempt below belongs to ONE
      // visitor from ONE address.
      const bootstrap = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { "x-forwarded-for": "198.51.100.10" },
      });
      expect(bootstrap.statusCode).toBe(200);
      cleanupUserIds.push(bootstrap.json().userId);
      const cookie = setCookieOf(bootstrap);
      expect(cookie, "session bootstrap worked").toBeTruthy();

      let sawLimited = false;
      for (let i = 0; i < 25 && !sawLimited; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/api/notifications/subscribe",
          headers: { cookie, "x-forwarded-for": "198.51.100.10" },
          payload: {
            endpoint: `https://fcm.googleapis.com/fcm/send/rl-${Date.now()}-${i}`,
            keys: { p256dh: "p".repeat(20), auth: "a".repeat(20) },
          },
        });
        if (res.json().error?.code === "rate_limited") {
          sawLimited = true;
          // Roadmap #8: limit denials are proper 429s with Retry-After.
          expect(res.statusCode).toBe(429);
          expect(res.headers["retry-after"]).toBeDefined();
        } else {
          // Without VAPID configured the route 404s before touching the
          // subscription table — those attempts still count against the IP.
          expect([400, 404], `unexpected status at attempt ${i + 1}`).toContain(res.statusCode);
        }
      }
      expect(sawLimited, "the dedicated subscribe limiter must engage").toBe(true);
    } finally {
      await app.close();
    }
  });

  // AUD-43/B5: GET /api/notifications with an invalid endpoint query must
  // answer 400 validation_error — never silently degrade to null (which
  // reads as "no current device" and hid client bugs).
  it("GET /api/notifications rejects an invalid endpoint query with 400", async () => {
    const app = await buildServer();
    try {
      const bootstrap = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { "x-forwarded-for": "198.51.100.11" },
      });
      expect(bootstrap.statusCode).toBe(200);
      cleanupUserIds.push(bootstrap.json().userId);
      const cookie = setCookieOf(bootstrap);

      const bad = await app.inject({
        method: "GET",
        url: "/api/notifications?endpoint=not-a-url",
        headers: { cookie },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe("validation_error");

      // No endpoint at all stays valid (currentEndpoint omitted by clients).
      const ok = await app.inject({ method: "GET", url: "/api/notifications", headers: { cookie } });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
