import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { buildApplePassContent, passColors } from "../modules/wallet/apple-wallet/apple-pass.builder";
import { applePassAuthToken, checkApplePassAuth } from "../modules/wallet/apple-wallet/apple-wallet.auth";
import { AppleWalletService } from "../modules/wallet/apple-wallet/apple-wallet.service";
import { FakePackager } from "../modules/wallet/apple-wallet/apple-pass.packager";
import { FakePusher } from "../modules/wallet/apple-wallet/apns.pusher";
import { createAppleWalletRouter } from "../modules/wallet/apple-wallet/apple-wallet.routes";
import type { AppleWalletStore, PassCustomer } from "../modules/wallet/apple-wallet/apple-wallet.repository";
import { loadAppleWalletConfig } from "../modules/wallet/apple-wallet/apple-wallet.config";

const A = "11111111-1111-4111-8111-111111111111"; // عميل الشركة t1
const B = "22222222-2222-4222-8222-222222222222"; // عميل الشركة t2
const PT = "pass.test.loyalty";
const cfg = { passTypeId: PT, teamId: "ABCDE12345", certPem: "x", keyPem: "y", wwdrPem: "z" };

// داتابيز في الذاكرة (نفس شكل الـ repository)
class MemStore implements AppleWalletStore {
  customers: PassCustomer[] = [
    { id: A, tenantId: "t1", name: "Sara", balance: 4, memberCode: "codeA123456", createdAt: new Date("2026-01-01") },
    { id: B, tenantId: "t2", name: "Omar", balance: 1, memberCode: "codeB123456", createdAt: new Date("2026-01-01") },
  ];
  live = new Set(["t1", "t2"]);
  regs: { tenantId: string; device: string; passTypeId: string; serial: string; pushToken: string }[] = [];
  passes = new Map<string, { tenantId: string; updatedAt: Date }>();
  async findCustomer(id: string) { return this.customers.find((c) => c.id === id) ?? null; }
  async findCustomerInTenant(t: string, id: string) { return this.customers.find((c) => c.id === id && c.tenantId === t) ?? null; }
  async isTenantLive(t: string) { return this.live.has(t); }
  async passData(t: string) {
    return { tenant: { name: t === "t1" ? "Karak House" : "Other", slug: t }, settings: { engine: "stamp", stampCount: 9, rewardText: "Free karak", themeColor: "#0F172A", termsText: "Terms", waTemplateLang: "en", logoDataUrl: null, updatedAt: new Date("2026-01-01") }, rewardsAvailable: 0 };
  }
  async passUpdatedAt(t: string, s: string) { const p = this.passes.get(s); return p && p.tenantId === t ? p.updatedAt : null; }
  async register(r: { tenantId: string; device: string; passTypeId: string; serial: string; pushToken: string }) {
    this.regs.filter((x) => x.device === r.device && x.tenantId === r.tenantId).forEach((x) => (x.pushToken = r.pushToken));
    if (!this.passes.has(r.serial)) this.passes.set(r.serial, { tenantId: r.tenantId, updatedAt: new Date(Date.now() - 60_000) });
    if (this.regs.some((x) => x.device === r.device && x.passTypeId === r.passTypeId && x.serial === r.serial)) return false;
    this.regs.push({ ...r });
    return true;
  }
  async unregister(t: string, d: string, p: string, s: string) { this.regs = this.regs.filter((x) => !(x.tenantId === t && x.device === d && x.passTypeId === p && x.serial === s)); }
  async serialsForDevice(d: string, p: string, since: Date | null) {
    const serials = this.regs.filter((x) => x.device === d && x.passTypeId === p).map((x) => x.serial).filter((s) => !since || this.passes.get(s)!.updatedAt > since);
    const lastUpdated = serials.map((s) => this.passes.get(s)!.updatedAt).sort((a, b) => +b - +a)[0] ?? null;
    return { serials, lastUpdated };
  }
  async touch(t: string, c?: string) { for (const [s, p] of this.passes) if (p.tenantId === t && (!c || s === c)) p.updatedAt = new Date(); }
  async pushTokens(t: string, c?: string) { return [...new Set(this.regs.filter((x) => x.tenantId === t && (!c || x.serial === c)).map((x) => x.pushToken))]; }
  async dropPushToken(t: string, tok: string) { this.regs = this.regs.filter((x) => !(x.tenantId === t && x.pushToken === tok)); }
}

let store: MemStore, packager: FakePackager, pusher: FakePusher, svc: AppleWalletService, on: boolean;
beforeEach(() => {
  store = new MemStore();
  packager = new FakePackager();
  pusher = new FakePusher((tok) => (tok === "dead" ? { ok: false, status: 410, reason: "Unregistered" } : { ok: true, status: 200 }));
  on = true;
  svc = new AppleWalletService({ config: () => (on ? cfg : null), store, packager: () => packager, pusher: () => pusher, apiBaseUrl: () => "https://api.test", cardUrl: (s, id) => `https://site.test/card/${s}/${id}` });
});

const auth = (id: string) => `ApplePass ${applePassAuthToken(id)}`;

describe("Apple Wallet - محتوى الكارت", () => {
  it("storeCard فيه الأختام x / N والهدية والـ QR = memberCode", () => {
    const c = buildApplePassContent({ passTypeId: PT, teamId: "T", webServiceURL: "https://api/x", authToken: "a".repeat(40), business: { name: "Karak" }, settings: { engine: "stamp", stampCount: 9, rewardText: "Free karak", themeColor: "#ffffff", termsText: "t", lang: "en" }, customer: { id: A, name: "Sara", balance: 4, memberCode: "m123" }, rewardsAvailable: 1, cardUrl: "u" });
    expect(c.headerFields[0].value).toBe("4 / 9");
    expect(c.primaryFields[0].value).toBe("Free karak");
    expect(c.barcode.message).toBe("m123");
    expect(c.props.serialNumber).toBe(A);
    expect(c.props.webServiceURL).toBe("https://api/x");
    expect(c.props.foregroundColor).toBe("rgb(15, 23, 42)"); // خلفية فاتحة → كتابة غامقة
    expect(passColors("#0F172A").foregroundColor).toBe("rgb(255, 255, 255)");
  });
  it("نقاط + عربي", () => {
    const c = buildApplePassContent({ passTypeId: PT, teamId: "T", webServiceURL: "w", authToken: "a", business: { name: "X" }, settings: { engine: "points", stampCount: 9, rewardText: "r", themeColor: "#000000", termsText: "", lang: "ar" }, customer: { id: A, name: "S", balance: 120, memberCode: "m" }, rewardsAvailable: 0, cardUrl: "u" });
    expect(c.headerFields[0]).toMatchObject({ label: "النقاط", value: "120" });
  });
});

describe("Apple Wallet - توكن الكارت", () => {
  it("صح للعميل بتاعه بس", () => {
    expect(applePassAuthToken(A).length).toBeGreaterThanOrEqual(16);
    expect(checkApplePassAuth(auth(A), A)).toBe(true);
    expect(checkApplePassAuth(auth(A), B)).toBe(false);
    expect(checkApplePassAuth("ApplePass nope", A)).toBe(false);
    expect(checkApplePassAuth(undefined, A)).toBe(false);
  });
  it("من غير متغيرات Railway الميزة مقفولة (مافيش crash)", () => {
    const keys = ["APPLE_PASS_TYPE_ID", "APPLE_TEAM_ID", "APPLE_PASS_CERT_PEM_B64", "APPLE_PASS_KEY_PEM_B64", "APPLE_WWDR_PEM_B64"];
    const old = keys.map((k) => process.env[k]);
    keys.forEach((k) => delete process.env[k]);
    expect(loadAppleWalletConfig()).toBeNull();
    keys.forEach((k, i) => old[i] !== undefined && (process.env[k] = old[i]));
  });
});

async function serve() {
  const app = express();
  app.use(express.json());
  app.use("/aw", createAppleWalletRouter(() => svc));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/aw`;
  return { url, close: () => new Promise((r) => server.close(r)) };
}

describe("Apple Wallet - خدمة الويب (مواصفات Apple)", () => {
  it("تسجيل → قايمة المتغير → آخر نسخة → إلغاء", async () => {
    const s = await serve();
    try {
      const reg = `${s.url}/v1/devices/dev1/registrations/${PT}/${A}`;
      const post = (h: Record<string, string>) => fetch(reg, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify({ pushToken: "tok1" }) });
      expect((await post({})).status).toBe(401);
      expect((await post({ authorization: auth(B) })).status).toBe(401);
      expect((await post({ authorization: auth(A) })).status).toBe(201);
      expect((await post({ authorization: auth(A) })).status).toBe(200);
      // نوع كارت غريب
      expect((await fetch(`${s.url}/v1/devices/dev1/registrations/pass.other/${A}`, { method: "POST", headers: { authorization: auth(A), "content-type": "application/json" }, body: "{}" })).status).toBe(404);

      const list = await fetch(`${s.url}/v1/devices/dev1/registrations/${PT}`);
      expect(list.status).toBe(200);
      const body: any = await list.json();
      expect(body.serialNumbers).toEqual([A]);
      const tag = body.lastUpdated;
      expect((await fetch(`${s.url}/v1/devices/dev1/registrations/${PT}?passesUpdatedSince=${tag}`)).status).toBe(204);

      // ختم جديد → push + الكارت يظهر في المتغير
      await svc.passChanged("t1", A);
      expect(pusher.pushed).toEqual(["tok1"]);
      const after = await fetch(`${s.url}/v1/devices/dev1/registrations/${PT}?passesUpdatedSince=${tag}`);
      expect(((await after.json()) as any).serialNumbers).toEqual([A]);

      const pass = await fetch(`${s.url}/v1/passes/${PT}/${A}`, { headers: { authorization: auth(A) } });
      expect(pass.status).toBe(200);
      expect(pass.headers.get("content-type")).toContain("application/vnd.apple.pkpass");
      const lm = pass.headers.get("last-modified")!;
      expect((await fetch(`${s.url}/v1/passes/${PT}/${A}`, { headers: { authorization: auth(A), "if-modified-since": lm } })).status).toBe(304);
      expect((await fetch(`${s.url}/v1/passes/${PT}/${A}`, { headers: { authorization: auth(B) } })).status).toBe(401);

      expect((await fetch(reg, { method: "DELETE", headers: { authorization: auth(A) } })).status).toBe(200);
      expect((await fetch(`${s.url}/v1/devices/dev1/registrations/${PT}`)).status).toBe(204);
      expect((await fetch(`${s.url}/v1/log`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ logs: ["x"] }) })).status).toBe(200);
    } finally {
      await s.close();
    }
  });

  it("شركة تانية: push الختم مايوصلش لموبايلات شركة تانية، والكارت مايتنزلش من شركة غلط", async () => {
    await svc.register("devA", PT, A, auth(A), "tokA");
    await svc.register("devB", PT, B, auth(B), "tokB");
    await svc.passChanged("t1", A);
    expect(pusher.pushed).toEqual(["tokA"]);
    await svc.passChanged("t2", A); // tenant غلط للعميل A → ولا push
    expect(pusher.pushed).toEqual(["tokA"]);
    expect(await svc.passForCustomer("t2", A)).toBeNull();
    expect(await svc.passForCustomer("t1", A)).not.toBeNull();
    await svc.designChanged("t2");
    expect(pusher.pushed).toEqual(["tokA", "tokB"]);
  });

  it("الشركة اشتراكها خلص ← 404، والتوكن الميت (410) بيتشال", async () => {
    await svc.register("devA", PT, A, auth(A), "dead");
    await svc.passChanged("t1", A);
    expect(store.regs).toHaveLength(0);
    store.live.delete("t1");
    expect(await svc.register("devA", PT, A, auth(A), "tok")).toBe(404);
  });

  it("مقفول (مافيش إعدادات) ← 404 ومافيش push", async () => {
    on = false;
    expect(svc.enabled()).toBe(false);
    expect(await svc.register("d", PT, A, auth(A), "t")).toBe(404);
    await svc.passChanged("t1", A);
    expect(pusher.pushed).toEqual([]);
    expect(await svc.passForCustomer("t1", A)).toBeNull();
  });
});

describe("Apple Wallet - شكل البطاقة زي معاينة الاستوديو", () => {
  const studio = { serviceTitle: "وجهتك الأولى", tiersOn: true, tiers: [{ id: "silver", name: "الفضي", min: 0, benefits: "خصم ١٠٪" }, { id: "gold", name: "الذهبي", min: 1000, benefits: "ريلز" }] };
  const withSettings = (patch: object) => { const old = store.passData.bind(store); store.passData = async (t: string) => { const d = await old(t); return { ...d, settings: { ...d.settings, ...patch } } as any; }; };

  it("نقاط: المستوى والمستوى التالي ظاهرين، والرصيد والمزايا في الصورة، والإشعارات شغالة", async () => {
    withSettings({ engine: "points", studio });
    await svc.passForCustomer("t1", A);
    const c = packager.packed[0], im = packager.images[0];
    expect(c.headerFields).toEqual([]);
    expect(c.primaryFields).toEqual([]);
    expect(c.secondaryFields).toEqual([]);
    expect(c.auxiliaryFields).toHaveLength(1);
    expect(c.auxiliaryFields[0].value).toBe("\u200e996 to go · \u2068الذهبي\u2069");
    expect(c.backFields.find((f) => f.key === "balance")).toMatchObject({ value: "4", changeMessage: "Points: %@" });
    expect(c.backFields.find((f) => f.key === "ready")?.changeMessage).toContain("%@");
    expect(im["strip.png"]!.readUInt32BE(16)).toBe(375);
    expect(im["strip@3x.png"]!.readUInt32BE(16)).toBe(1125);
    expect(im["strip@3x.png"]!.readUInt32BE(20)).toBe(432);
  });

  it("الأختام: الصورة بتتغير مع كل ختم، ونص غريب مايكسرش الرسم", async () => {
    withSettings({ studio, rewardText: "<b>&\"قهوة\u0007", stampGlyph: "☕ img:x img:none", stampIconImages: [{ id: "x", dataUrl: "javascript:1" }] });
    await svc.passForCustomer("t1", A);
    store.customers[0].balance = 5;
    await svc.passForCustomer("t1", A);
    const [a, b] = packager.images;
    expect(a["strip.png"]).toBeTruthy();
    expect(packager.packed[0].secondaryFields).toEqual([{ key: "benefits-row", label: "Benefits", value: "خصم ١٠٪" }]);
    expect(a["strip.png"]!.equals(b["strip.png"]!)).toBe(false);
  });
});
