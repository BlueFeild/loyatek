import { describe, it, expect, vi, beforeEach } from "vitest";

// قاعدة بيانات وهمية في الذاكرة (صف إعدادات واحد لكل شركة)
const rows = new Map<string, { requirePages: string[]; requireOnBooking: boolean; enabled: boolean }>();
vi.mock("../../config/db", () => ({
  prisma: {
    waLoginSettings: {
      findUnique: async ({ where }: any) => rows.get(where.tenantId) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const old = rows.get(where.tenantId);
        const row = old ? { ...old, ...update } : { enabled: false, requirePages: [], requireOnBooking: false, ...create };
        rows.set(where.tenantId, row);
        return row;
      },
    },
    tenant: { findUnique: async () => null },
  },
}));
vi.mock("../../utils/platform-config", () => ({ isModuleLive: async (t: any) => t.live !== false }));
const tokens = new Map<string, { t: string; p: string }>();
vi.mock("../../core/container", () => ({
  container: {
    waLoginStore: { settings: async (id: string) => ({ enabled: rows.get(id)?.enabled ?? false }) },
    waLogin: { readToken: (tenantId: string, tok?: string) => { const d = tok ? tokens.get(tok) : null; return d && d.t === tenantId ? d.p : null; } },
  },
}));
vi.mock("./wa-login.service", () => ({
  WaLoginService: { samePhone: (a: string, b: string) => a.replace(/\D/g, "").slice(-8) === b.replace(/\D/g, "").slice(-8) },
}));

import { assertWaLogin, cleanPages, needsWaLogin, requiredPages, saveRequiredPages, syncBookingFlag } from "./wa-login-pages";

describe("wa-login pages", () => {
  beforeEach(() => { rows.clear(); tokens.clear(); });

  it("cleanPages keeps only known pages, no duplicates", () => {
    expect(cleanPages(["menu", "x", "menu", "booking"])).toEqual(["booking", "menu"]);
    expect(cleanPages("menu")).toEqual([]);
  });

  it("old requireOnBooking counts as booking; save keeps both in sync", async () => {
    rows.set("t1", { enabled: true, requirePages: [], requireOnBooking: true });
    expect(await requiredPages("t1")).toEqual(["booking"]);
    await saveRequiredPages("t1", ["menu"]);
    expect(rows.get("t1")!.requireOnBooking).toBe(false);
    await syncBookingFlag("t1", true);
    expect(rows.get("t1")!.requirePages).toEqual(["booking", "menu"]);
    expect(rows.get("t1")!.requireOnBooking).toBe(true);
  });

  it("needs: live + enabled + in list only", async () => {
    rows.set("t1", { enabled: true, requirePages: ["store"], requireOnBooking: false });
    expect(await needsWaLogin({ id: "t1" } as any, "store")).toBe(true);
    expect(await needsWaLogin({ id: "t1" } as any, "menu")).toBe(false);
    expect(await needsWaLogin({ id: "t1", live: false } as any, "store")).toBe(false);
    rows.get("t1")!.enabled = false;
    expect(await needsWaLogin({ id: "t1" } as any, "store")).toBe(false);
  });

  it("assert: no token / other phone / other company refused, right one passes", async () => {
    rows.set("t1", { enabled: true, requirePages: ["wallet"], requireOnBooking: false });
    tokens.set("ok", { t: "t1", p: "97455551234" });
    tokens.set("other", { t: "t2", p: "97455551234" });
    const t = { id: "t1" } as any;
    await expect(assertWaLogin(t, "wallet", undefined, "+97455551234")).rejects.toMatchObject({ status: 401, code: "WA_LOGIN_REQUIRED" });
    await expect(assertWaLogin(t, "wallet", "ok", "+97411112222")).rejects.toMatchObject({ code: "WA_LOGIN_REQUIRED" });
    await expect(assertWaLogin(t, "wallet", "other", "+97455551234")).rejects.toMatchObject({ code: "WA_LOGIN_REQUIRED" });
    await expect(assertWaLogin(t, "wallet", "ok", "55551234")).resolves.toBeUndefined();
    await expect(assertWaLogin(t, "menu", undefined, "x")).resolves.toBeUndefined();
  });
});
