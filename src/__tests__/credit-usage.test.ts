import { describe, expect, it } from "vitest";
import { CreditUsageService, summarizeUsage, usagePeriods, type UsageRow, type UsageStore } from "../modules/credits/credit-usage";

const row = (p: Partial<UsageRow>): UsageRow => ({ tenantId: "a", userId: "u1", reason: "AI_IMAGE", note: null, amount: -3, count: 1, ...p });

describe("summarizeUsage", () => {
  it("30 images = 90 credits", () => {
    expect(summarizeUsage([row({ count: 30 })])).toEqual({ credits: 90, videoSeconds: 0, tools: [{ tool: "image", count: 30, credits: 90 }] });
  });
  it("failed work that was refunded does not count; buying and gifts are not use", () => {
    const r = summarizeUsage([
      row({ count: 5 }), row({ reason: "REFUND", note: "AI_IMAGE", amount: 3, count: 2 }),
      row({ reason: "PACK", amount: 100 }), row({ reason: "AI_SUBSCRIPTION", amount: 100 }), row({ reason: "TRIAL", amount: 20 }), row({ reason: "DEDUCT", amount: -7 }),
    ]);
    expect(r.tools).toEqual([{ tool: "image", count: 3, credits: 9 }]);
  });
  it("video seconds: 5 s = 10 credits, 10 s = 20 credits; never below zero", () => {
    expect(summarizeUsage([row({ reason: "AI_VIDEO", amount: -10, count: 2 }), row({ reason: "AI_VIDEO", amount: -20 })])).toMatchObject({ credits: 40, videoSeconds: 20 });
    expect(summarizeUsage([row({ reason: "REFUND", note: "AI_VIDEO", amount: 20 })])).toEqual({ credits: 0, videoSeconds: 0, tools: [] });
  });
});

describe("usagePeriods", () => {
  it("starts the day and month at midnight of the company's timezone", () => {
    const p = usagePeriods(new Date("2026-12-31T22:30:00Z"), "Asia/Qatar"); // 1:30 صباحًا 1 يناير في قطر
    expect(p.today.toISOString()).toBe("2026-12-31T21:00:00.000Z");
    expect(p.month.toISOString()).toBe("2026-12-31T21:00:00.000Z");
    const q = usagePeriods(new Date("2026-12-23T10:00:00Z"), "Africa/Cairo");
    expect([q.today.toISOString(), q.month.toISOString()]).toEqual(["2026-12-22T22:00:00.000Z", "2026-11-30T22:00:00.000Z"]);
    expect(usagePeriods(new Date("2026-12-23T10:00:00Z"), "Bad/Zone").today.toISOString()).toBe("2026-12-22T21:00:00.000Z");
  });
});

describe("CreditUsageService", () => {
  const store: UsageStore = {
    rows: async (_since, tenantId) => [row({ count: 4 }), row({ userId: null, reason: "AI_AGENT", amount: -1, count: 6 }), row({ tenantId: "b", count: 1 })].filter((r) => !tenantId || r.tenantId === tenantId),
    timezone: async () => null,
    userNames: async () => new Map([["u1", "Sara"]]),
    accounts: async () => [{ id: "c", name: "C", balance: 5, unlimited: false }, { id: "b", name: "B", balance: 0, unlimited: false }, { id: "a", name: "A", balance: 9, unlimited: false }],
  };
  it("shows people only when asked", async () => {
    const s = new CreditUsageService(store);
    expect((await s.forTenant("a", true)).people).toEqual([{ name: "Sara", today: 12, month: 12 }, { name: null, today: 6, month: 6 }]);
    expect((await s.forTenant("a", false)).people).toEqual([]);
  });
  it("overview: every company with its own use, biggest first", async () => {
    expect((await new CreditUsageService(store).overview()).map((a) => [a.id, a.month.credits])).toEqual([["a", 18], ["b", 3], ["c", 0]]);
  });
});
