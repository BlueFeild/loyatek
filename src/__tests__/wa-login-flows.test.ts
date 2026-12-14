import { beforeEach, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import { buildWaLoginReport, WaLoginService } from "../modules/wa-login/wa-login.service";
import { assertFlowOn, cleanFlows, purposeFor, rowPurpose } from "../modules/wa-login/wa-login-flows";
import { buildCostRows } from "../modules/wa-login/wa-login-costs";
import type { OtpSender, StoredCode, WaLoginPurpose, WaLoginSettingsView, WaLoginStore } from "../modules/wa-login/wa-login.types";

type Row = StoredCode & { phone: string };
function setup(over: Partial<WaLoginSettingsView> = {}) {
  const rows: Row[] = [];
  const store = {
    async settings() { return { enabled: true, requireOnBooking: false, siteOrigins: [], templateLang: "en", flows: ["login", "reset_password"], ...over }; },
    async countCodesSince() { return 0; },
    async createCode(r: { phone: string; codeHash: string; expiresAt: Date; purpose?: WaLoginPurpose }) {
      rows.push({ id: "c" + rows.length, attempts: 0, usedAt: null, ...r });
      return rows[rows.length - 1].id;
    },
    async deleteCode() {},
    async latestOpenCode(_t: string, phone: string, _n: Date, purpose?: WaLoginPurpose) {
      return [...rows].reverse().find((r) => r.phone === phone && !r.usedAt && (!purpose || r.purpose === purpose)) ?? null;
    },
    async addAttempt() { return true; },
    async markUsed(id: string, now: Date) { const r = rows.find((x) => x.id === id)!; if (r.usedAt) return false; r.usedAt = now; return true; },
  } as unknown as WaLoginStore;
  let code = "";
  const sender: OtpSender = { async send(_t, _p, c) { code = c; return { ok: true }; } };
  return { svc: new WaLoginService(store, sender, () => "secret"), rows, code: () => code };
}
const P = "97455551234";

describe("WhatsApp login purposes", () => {
  let x: ReturnType<typeof setup>;
  beforeEach(() => { x = setup(); });
  const token = async (purpose?: WaLoginPurpose, source: "site" | "menu" | "booking" = "site") => {
    await x.svc.start({ tenantId: "t1", phone: P, ip: null, source, purpose });
    return x.svc.verify({ tenantId: "t1", phone: P, code: x.code() });
  };

  it("default = login; our own pages are always 'booking'", async () => {
    expect((await token()).purpose).toBe("login");
    expect((await token("reset_password", "menu")).purpose).toBe("booking");
    expect(purposeFor("catering", null)).toBe("booking");
    expect(purposeFor("site", "booking")).toBe("booking");
  });

  it("a login token is never accepted as a reset, and a reset token is never a login", async () => {
    const login = (await token("login")).token;
    const reset = (await token("reset_password")).token;
    expect(x.svc.readClaims("t1", login, "reset_password")).toBeNull();
    expect(x.svc.readClaims("t1", reset, "reset_password")).toMatchObject({ phone: P, purpose: "reset_password" });
    expect(x.svc.readClaims("t1", reset)).toBeNull();
    expect(x.svc.readClaims("t1", reset, "login")).toBeNull();
    expect(x.svc.readToken("t1", reset)).toBeNull(); // صفحة الحجز/التذاكر
    expect(x.svc.readToken("t1", login)).toBe(P);
    expect(x.svc.readClaims("t2", reset, "reset_password")).toBeNull();
  });

  it("reset token lives 10 minutes, login token 30 days, ids differ", async () => {
    const a = jwt.decode((await token("reset_password")).token) as jwt.JwtPayload;
    const b = jwt.decode((await token("login")).token) as jwt.JwtPayload;
    expect(a.exp! - a.iat!).toBe(600);
    expect(b.exp! - b.iat!).toBe(30 * 86400);
    expect(a.jti).not.toBe(b.jti);
  });

  it("tokens made before purposes existed still work as login", () => {
    const old = jwt.sign({ t: "t1", p: P }, "secret", { audience: "wa-login", expiresIn: "1d" });
    expect(x.svc.readClaims("t1", old)).toMatchObject({ phone: P, purpose: "login" });
    expect(x.svc.readClaims("t1", old, "reset_password")).toBeNull();
  });

  it("a login code can't be used where a reset code is asked for", async () => {
    await x.svc.start({ tenantId: "t1", phone: P, ip: null, source: "site", purpose: "login" });
    await expect(x.svc.verify({ tenantId: "t1", phone: P, code: x.code(), purpose: "reset_password" })).rejects.toMatchObject({ code: "CODE_EXPIRED" });
  });

  it("a switched-off flow is refused before any message; pages and test codes still work", async () => {
    x = setup({ flows: ["login"] });
    await expect(x.svc.start({ tenantId: "t1", phone: P, ip: null, source: "site", purpose: "reset_password" })).rejects.toMatchObject({ status: 403, code: "WA_FLOW_OFF" });
    expect(x.code()).toBe("");
    x = setup({ flows: [] });
    await expect(x.svc.start({ tenantId: "t1", phone: P, ip: null, source: "site" })).rejects.toMatchObject({ code: "WA_FLOW_OFF" });
    await expect(x.svc.start({ tenantId: "t1", phone: P, ip: null, source: "store" })).resolves.toMatchObject({ purpose: "booking" });
    await expect(x.svc.start({ tenantId: "t1", phone: P, ip: null, source: "test", purpose: "login" })).resolves.toMatchObject({ purpose: "login" });
    expect(() => assertFlowOn(undefined, "login", "site")).not.toThrow();
  });

  it("cleanFlows / rowPurpose", () => {
    expect(cleanFlows(["x", "reset_password"])).toEqual(["reset_password"]);
    expect(cleanFlows(undefined)).toEqual(["login", "reset_password"]);
    expect(rowPurpose({ source: "menu", purpose: "login" })).toBe("booking");
    expect(rowPurpose({ source: "site" })).toBe("login");
    const at = new Date();
    const r = buildWaLoginReport([{ id: "1", phone: P, source: "site", purpose: "reset_password", channel: "whatsapp", createdAt: at, usedAt: at }, { id: "2", phone: P, source: "menu", purpose: "login", channel: "whatsapp", createdAt: at, usedAt: null }], { days: 7, now: at, rateFor: () => ({ country: "QA", rate: 0.01 }) });
    expect(r.byPurpose).toEqual([{ purpose: "reset_password", sent: 1, verified: 1 }, { purpose: "booking", sent: 1, verified: 0 }]);
  });
});

describe("cost table", () => {
  it("SMS codes cost nothing at Meta, test codes do; newest first", () => {
    const g = { verified: 1, test: false };
    const r = buildCostRows(
      [
        { ...g, period: "2026-12-01", channel: "whatsapp", prefix: "974", sent: 10 },
        { ...g, period: "2026-12-01", channel: "sms", prefix: "974", sent: 4 },
        { ...g, period: "2026-12-02", channel: "whatsapp", prefix: "201", sent: 2, test: true },
      ],
      (p) => (p === "974" ? 0.012 : 0.0036)
    );
    expect(r.rows[0]).toEqual({ period: "2026-12-02", whatsapp: 2, sms: 0, test: 2, verified: 1, costUsd: 0.0072 });
    expect(r.rows[1]).toMatchObject({ whatsapp: 10, sms: 4, verified: 2, costUsd: 0.12 });
    expect(r.total).toEqual({ whatsapp: 12, sms: 4, test: 2, verified: 3, costUsd: 0.1272 });
  });
});
