import { describe, expect, it } from "vitest";
import { planDays } from "../modules/ai/ideas-calendar";
import { planSlots, templatePlan } from "../modules/social/social-week-plan";
import { WeekPlanService, type WeekPlanStore } from "../modules/social/social-week-plan.service";
import { monthBounds, summarizeInsights, SocialInsightsService } from "../modules/social/social-insights.service";
import { InsightsUnavailable } from "../modules/social/social-insights.gateways";
import type { InsightRow, InsightsStore } from "../modules/social/social-insights.repository";

describe("week plan logic", () => {
  it("free plan: 7 ideas, occasion day becomes a greeting", () => {
    const days = planDays("2026-12-15", 7); // 18 = Qatar National Day
    const plan = templatePlan(days, "en");
    expect(plan).toHaveLength(7);
    const qnd = plan.find((p) => p.date === "2026-12-18")!;
    expect(qnd.type).toBe("occasion");
    expect(qnd.title).toContain("Qatar National Day");
    expect(templatePlan(days, "ar")[0].title).toMatch(/[؀-ۿ]/);
  });

  it("slots at 19:00 Doha, past slot moves to the next hour", () => {
    const now = new Date("2026-12-15T17:00:00Z"); // 20:00 Doha
    const s = planSlots(["2026-12-15", "2026-12-16"], { hour: 19, minute: 0 }, "Asia/Qatar", now);
    expect(s[0].toISOString()).toBe("2026-12-15T18:00:00.000Z");
    expect(s[1].toISOString()).toBe("2026-12-16T16:00:00.000Z");
  });
});

function fakePlanStore() {
  const posts: any[] = [];
  const store: WeekPlanStore = {
    planPosts: async (t, w) => posts.filter((p) => p.tenantId === t && p.week === w),
    createPlan: async (tenantId, _u, week, drafts) => {
      if (posts.some((p) => p.tenantId === tenantId && p.week === week)) return null;
      return drafts.map((d, i) => {
        const id = `p${posts.length + 1}-${i}`;
        posts.push({ id, tenantId, week, caption: d.caption, status: "DRAFT", scheduledAt: d.scheduledAt, media: null, options: null, targets: d.accountIds.map((accountId) => ({ accountId })) });
        return id;
      });
    },
    activeAccounts: async () => [{ id: "fb", platform: "FACEBOOK" }, { id: "tt", platform: "TIKTOK" }],
    accountsByIds: async (_t, ids) => ids.filter((i) => i === "fb").map((id) => ({ id, platform: "FACEBOOK", status: "ACTIVE" })),
    mediaExists: async () => true,
    updateDraft: async () => true,
    timezone: async () => "Asia/Qatar",
  };
  return { store, posts };
}

describe("WeekPlanService", () => {
  const now = () => new Date("2026-12-15T06:00:00Z");
  it("creates 7 drafts once, AI charged once, TikTok left out by default", async () => {
    const { store, posts } = fakePlanStore();
    let charged = 0;
    const ideas = { isAvailable: true, weekly: async () => (charged++, { id: "g1", creditsUsed: 1, balance: 9, ideas: planDays("2026-12-15", 7).map((d) => ({ date: d.date, type: "tip", occasion: "", title: "AI " + d.date, caption: "c" })) }) };
    const posting = { get: async (_t: string, id: string) => posts.find((p) => p.id === id), update: async (_t: string, id: string) => ((posts.find((p) => p.id === id).status = "SCHEDULED"), posts.find((p) => p.id === id)) };
    const svc = new WeekPlanService(store, ideas, async () => true, posting as any, async () => undefined, now);
    const r = await Promise.allSettled([svc.plan("t1", null, { useAi: true, lang: "en" }), svc.plan("t1", null, { useAi: true, lang: "en" })]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(charged).toBe(1);
    expect(posts).toHaveLength(7);
    expect(posts[0].caption).toContain("AI 2026-12-15");
    expect(posts[0].targets).toEqual([{ accountId: "fb" }]);
    const a = await svc.approveAll("t1");
    expect(a.scheduled).toBe(7);
  });

  it("AI plan refused without AI Studio", async () => {
    const { store } = fakePlanStore();
    const svc = new WeekPlanService(store, { isAvailable: true, weekly: async () => ({}) as any }, async () => false, {} as any, async () => undefined, now);
    await expect(svc.plan("t1", null, { useAi: true, lang: "en" })).rejects.toMatchObject({ status: 403 });
  });
});

const row = (id: string, n: Partial<InsightRow["numbers"]> | null): InsightRow => ({
  targetId: id, postId: id, platform: "FACEBOOK", accountName: "Page", caption: id, mediaId: null, mediaKind: null, permalink: null, publishedAt: new Date(),
  numbers: n ? { reach: null, impressions: null, likes: null, comments: null, shares: null, saves: null, videoViews: null, available: true, reason: null, fetchedAt: new Date(), ...n } : null,
});

describe("insights", () => {
  it("totals + best post", () => {
    const s = summarizeInsights([row("a", { likes: 5, reach: 100 }), row("b", { likes: 9, comments: 2, reach: 50 }), row("c", { available: false, reason: "no permission" }), row("d", null)]);
    expect(s.totals.likes).toBe(14);
    expect(s.totals.reach).toBe(150);
    expect(s.best?.targetId).toBe("b");
    expect(s.notAvailable).toHaveLength(1);
    expect(s.waiting).toBe(1);
    expect(monthBounds("2026-13")).toBeNull();
  });

  it("permission missing is saved as not available, other errors keep old numbers", async () => {
    const saved: any[] = [];
    const due = [1, 2].map((i) => ({ targetId: `t${i}`, postId: "p", tenantId: "x", platform: "FACEBOOK", externalPostId: `e${i}`, mediaKind: null, account: { id: "a", platform: "FACEBOOK" as const, accessToken: "", tokenExpiresAt: null, refreshToken: null } }));
    const store: InsightsStore = { dueTargets: async () => due, save: async (t, r) => void saved.push({ t, r }), rows: async () => [] };
    const source = { fetch: async (t: any) => { if (t.externalPostId === "e1") throw new InsightsUnavailable("nope"); throw new Error("down"); } };
    const svc = new SocialInsightsService(store, source, { accessToken: async () => "tok" });
    const r = await svc.runDue();
    expect(r).toMatchObject({ checked: 2, unavailable: 1, failed: 1 });
    expect(saved).toHaveLength(1);
    expect(saved[0].r.available).toBe(false);
  });
});
