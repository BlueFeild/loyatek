import { describe, expect, it } from "vitest";
import { buildPlatformCards, computeBestTime, SocialHealthService } from "../modules/social/social-health.service";
import type { HealthStore, ProbeAccount, ProbeResult } from "../modules/social/social-health.service";
import { PlatformHealthProbe } from "../modules/social/social-health.gateway";
import { SocialPlatformError } from "../modules/social/social-types";

const now = new Date("2026-12-05T10:00:00Z");
const cfg = { meta: true, tiktok: true, bluesky: true };

function acc(p: Partial<ProbeAccount> & { id: string; platform: string }): ProbeAccount {
  return { externalId: p.id, name: p.id, username: null, parentId: null, status: "ACTIVE", lastError: null, tokenExpiresAt: null, readToken: async () => "tok", ...p };
}

describe("buildPlatformCards", () => {
  it("shows not connected cards with a connect fix when nothing is connected", () => {
    const cards = buildPlatformCards({ accounts: [], results: new Map(), config: cfg, adsExpiresAt: null, now });
    expect(cards.map((c) => c.state)).toEqual(["not_connected", "not_connected", "not_connected", "unavailable", "not_connected"]);
    expect(cards[0].problems[0].fix).toBe("connect_meta");
    expect(cards[2].problems[0].fix).toBe("connect_tiktok");
  });

  it("explains Instagram isn't linked when only a Facebook page exists", () => {
    const cards = buildPlatformCards({ accounts: [acc({ id: "p", platform: "FACEBOOK" })], results: new Map(), config: cfg, adsExpiresAt: null, now });
    expect(cards[0].state).toBe("connected");
    expect(cards[1].problems[0].code).toBe("INSTAGRAM_NOT_LINKED");
    const linked = buildPlatformCards({ accounts: [acc({ id: "p", platform: "FACEBOOK" })], results: new Map([["p", { problems: [], instagramLinked: true }]]), config: cfg, adsExpiresAt: null, now });
    expect(linked[1].problems[0].code).toBe("INSTAGRAM_NOT_SHARED");
  });

  it("needs reconnect + expiry warning + unavailable", () => {
    const cards = buildPlatformCards({
      accounts: [acc({ id: "p", platform: "FACEBOOK", status: "NEEDS_RECONNECT", lastError: "token expired" }), acc({ id: "b", platform: "BLUESKY", tokenExpiresAt: new Date("2026-12-10T00:00:00Z") })],
      results: new Map(),
      config: { meta: true, tiktok: false, bluesky: true },
      adsExpiresAt: null,
      now,
    });
    expect(cards[0].state).toBe("needs_reconnect");
    expect(cards[0].problems[0].fix).toBe("reconnect_meta");
    expect(cards[2].state).toBe("unavailable");
    expect(cards[4].state).toBe("warning");
    expect(cards[4].problems[0].code).toBe("TOKEN_EXPIRES_SOON");
  });
});

describe("computeBestTime", () => {
  it("falls back to country defaults", () => {
    const r = computeBestTime({ posts: [], inbound: [], timezone: "Asia/Qatar", now });
    expect(r.source).toBe("default");
    expect(r.slots[0]).toEqual({ day: 4, hour: 20 });
    expect(r.next).toHaveLength(3);
    expect(new Date(r.next[0]).getTime()).toBeGreaterThan(now.getTime());
  });

  it("uses inbox hours, then post comments", () => {
    // 25 رسالة الساعة 9 بالليل بتوقيت قطر يوم الاتنين (18:00Z)
    const inbound = Array.from({ length: 25 }, (_, i) => new Date(Date.UTC(2026, 10, 2 + 7 * (i % 3), 18, i)));
    const r = computeBestTime({ posts: [], inbound, timezone: "Asia/Qatar", now });
    expect(r.source).toBe("inbox");
    expect(r.slots[0]).toEqual({ day: 1, hour: 21 });
    const posts = [
      { publishedAt: new Date("2026-11-04T16:00:00Z"), comments: 9 }, // الأربع 7 بالليل
      { publishedAt: new Date("2026-11-05T06:00:00Z"), comments: 0 },
      { publishedAt: new Date("2026-11-06T06:00:00Z"), comments: 1 },
      { publishedAt: new Date("2026-11-07T06:00:00Z"), comments: 0 },
      { publishedAt: new Date("2026-11-08T06:00:00Z"), comments: 0 },
    ];
    const p = computeBestTime({ posts, inbound, timezone: "Asia/Qatar", now });
    expect(p.source).toBe("posts");
    expect(p.slots[0]).toEqual({ day: 3, hour: 19 });
  });
});

describe("SocialHealthService", () => {
  function store(accounts: ProbeAccount[]) {
    const marked: string[] = [];
    const s: HealthStore = {
      accounts: async () => accounts,
      adsTokenExpiry: async () => null,
      markNeedsReconnect: async (id) => void marked.push(id),
      publishedWithComments: async () => [],
      inboundTimes: async () => [],
      timezone: async () => null,
    };
    return { s, marked };
  }

  it("marks a broken account and checks again right after it is reconnected", async () => {
    const account = acc({ id: "p", platform: "FACEBOOK", updatedAt: new Date(1000) });
    const { s, marked } = store([account]);
    let broken = true;
    let calls = 0;
    const svc = new SocialHealthService(s, { check: async (): Promise<ProbeResult> => (calls++, broken ? { needsReconnect: true, reconnectReason: "expired", problems: [] } : { problems: [] }) }, () => cfg, () => now);
    expect((await svc.health("t")).platforms[0].state).toBe("needs_reconnect");
    expect(marked).toEqual(["p"]);
    broken = false; // ربط تاني في نفس الدقيقة
    expect((await svc.health("t")).platforms[0].state).toBe("connected");
    await svc.health("t");
    expect(calls).toBe(2); // السليم بيتحفظ
    account.updatedAt = new Date(2000); // ربط من جديد = فحص جديد
    await svc.health("t");
    expect(calls).toBe(3);
    await svc.health("t", { refresh: true });
    expect(calls).toBe(4);
  });

  it("a platform that doesn't answer is a warning, not a reconnect", async () => {
    const { s, marked } = store([acc({ id: "p", platform: "FACEBOOK" })]);
    const svc = new SocialHealthService(s, { check: async () => { throw new Error("timeout"); } }, () => cfg, () => now);
    const h = await svc.health("t");
    expect(h.platforms[0].state).toBe("warning");
    expect(marked).toEqual([]);
  });
});

describe("PlatformHealthProbe", () => {
  it("TikTok not approved = only SELF_ONLY", async () => {
    const probe = new PlatformHealthProbe({ tiktokCreatorInfo: async () => ({ nickname: "", username: "", avatarUrl: null, privacyLevelOptions: ["SELF_ONLY"], commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoDurationSec: 60 }) });
    const r = await probe.check(acc({ id: "k", platform: "TIKTOK" }));
    expect(r.problems[0].code).toBe("TIKTOK_NOT_APPROVED");
  });

  it("unreadable token = reconnect", async () => {
    const probe = new PlatformHealthProbe();
    const r = await probe.check(acc({ id: "k", platform: "FACEBOOK", readToken: async () => { throw new SocialPlatformError("bad", true); } }));
    expect(r.needsReconnect).toBe(true);
  });
});
