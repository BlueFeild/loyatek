import { describe, expect, it } from "vitest";
import { WaLoginService, buildWaLoginReport, maskPhone } from "../modules/wa-login/wa-login.service";
import { LedgerSmsOtpSender } from "../modules/wa-login/wa-login.sms";
import type { CodeAttempt, OtpSender, SmsOtpSender, WaLoginSettingsView, WaLoginStore } from "../modules/wa-login/wa-login.types";

// store بسيط في الذاكرة
function memStore(over: Partial<WaLoginSettingsView> = {}) {
  const rows: { id: string; phone: string; channel: string; usedAt: Date | null }[] = [];
  const blocked = new Set<string>();
  const store: WaLoginStore & { rows: typeof rows; blocked: Set<string> } = {
    rows,
    blocked,
    async settings() { return { enabled: true, requireOnBooking: false, siteOrigins: [], templateLang: "en", smsFallback: false, ...over }; },
    async saveSettings() { return this.settings(""); },
    async countCodesSince() { return 0; },
    async createCode(r) { const id = "c" + rows.length; rows.push({ id, phone: r.phone, channel: "whatsapp", usedAt: null }); return id; },
    async deleteCode(id) { const i = rows.findIndex((r) => r.id === id); if (i >= 0) rows.splice(i, 1); },
    async latestOpenCode() { return null; },
    async addAttempt() { return true; },
    async markUsed() { return true; },
    async usage() { return { sent: 0, verified: 0 }; },
    async setChannel(id, channel) { rows.find((r) => r.id === id)!.channel = channel; },
    async isBlocked(_t, phone) { return blocked.has(phone); },
  };
  return store;
}
const failingWa: OtpSender = { async send() { return { ok: false, error: "template not approved", code: "TEMPLATE_NOT_APPROVED" }; } };
const okWa: OtpSender = { async send() { return { ok: true }; } };

describe("WhatsApp login - SMS fallback + block list", () => {
  it("blocked number gets 403 and nothing is created", async () => {
    const store = memStore();
    store.blocked.add("97455551234");
    const svc = new WaLoginService(store, okWa, () => "s");
    await expect(svc.start({ tenantId: "t", phone: "+974 5555 1234", ip: null, source: "site" })).rejects.toMatchObject({ code: "PHONE_BLOCKED", status: 403 });
    expect(store.rows.length).toBe(0);
  });

  it("WhatsApp fails + fallback on → SMS used, channel sms", async () => {
    const store = memStore({ smsFallback: true });
    const svc = new WaLoginService(store, failingWa, () => "s");
    let smsCode = "";
    svc.smsSender = { async send(_t, _p, code) { smsCode = code; return { ok: true }; } };
    const r = await svc.start({ tenantId: "t", phone: "97455551234", ip: null, source: "booking" });
    expect(r.channel).toBe("sms");
    expect(smsCode).toMatch(/^\d{6}$/);
    expect(store.rows[0].channel).toBe("sms");
  });

  it("fallback off → WhatsApp error, code not kept", async () => {
    const store = memStore({ smsFallback: false });
    const svc = new WaLoginService(store, failingWa, () => "s");
    svc.smsSender = { async send() { throw new Error("must not be called"); } } as SmsOtpSender;
    await expect(svc.start({ tenantId: "t", phone: "97455551234", ip: null, source: "site" })).rejects.toMatchObject({ code: "TEMPLATE_NOT_APPROVED" });
    expect(store.rows.length).toBe(0);
  });

  it("SMS with no balance → SMS_NO_BALANCE, nothing charged", async () => {
    const store = memStore({ smsFallback: true });
    const svc = new WaLoginService(store, failingWa, () => "s");
    let sent = 0;
    svc.smsSender = new LedgerSmsOtpSender(
      {
        async spend() { return false; },
        async adjust() { return 0; },
        async account() { return { balance: 0, senderName: null } as never; },
        async createMessage() { return { id: "x" }; },
        async updateMessage() {},
        async smsOptedOut() { return false; },
      },
      () => ({ name: "fake", async send() { sent++; return { ok: true }; } }),
      async () => ({ name: "Cafe", smsLive: true })
    );
    await expect(svc.start({ tenantId: "t", phone: "97455551234", ip: null, source: "site" })).rejects.toMatchObject({ code: "SMS_NO_BALANCE" });
    expect(sent).toBe(0);
    expect(store.rows.length).toBe(0);
  });

  it("SMS provider fails → refund", async () => {
    const calls: string[] = [];
    const s = new LedgerSmsOtpSender(
      {
        async spend() { calls.push("spend"); return true; },
        async adjust(_t, n) { calls.push("refund" + n); return 1; },
        async account() { return { balance: 5, senderName: null } as never; },
        async createMessage() { return { id: "x" }; },
        async updateMessage() {},
        async smsOptedOut() { return false; },
      },
      () => ({ name: "fake", async send() { return { ok: false, error: "down" }; } }),
      async () => ({ name: "Cafe", smsLive: true })
    );
    expect(await s.send("t", "97455551234", "123456", "ar")).toMatchObject({ ok: false, code: "SMS_SEND_FAILED" });
    expect(calls).toEqual(["spend", "refund1"]);
  });
});

describe("WhatsApp login report", () => {
  it("counts, success %, channels, cost (WhatsApp only), masked phones", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const at = (d: string) => new Date(d);
    const rows: CodeAttempt[] = [
      { id: "1", phone: "97455551234", source: "booking", channel: "whatsapp", createdAt: at("2026-12-04T10:00:00Z"), usedAt: at("2026-12-04T10:01:00Z") },
      { id: "2", phone: "201001234567", source: "site", channel: "whatsapp", createdAt: at("2026-12-03T10:00:00Z"), usedAt: null },
      { id: "3", phone: "97455559999", source: "booking", channel: "sms", createdAt: at("2026-12-03T11:00:00Z"), usedAt: at("2026-12-03T11:01:00Z") },
      { id: "4", phone: "97455550000", source: "test", channel: "whatsapp", createdAt: at("2026-12-02T10:00:00Z"), usedAt: null },
    ];
    const r = buildWaLoginReport(rows, { days: 7, now, rateFor: (p) => (p.startsWith("974") ? { country: "QA", rate: 0.012 } : { country: "EG", rate: 0.0036 }) });
    expect(r.sent).toBe(3);
    expect(r.verified).toBe(2);
    expect(r.successPct).toBe(66.7);
    expect(r.byChannel.find((c) => c.channel === "sms")).toEqual({ channel: "sms", sent: 1, verified: 1 });
    expect(r.metaCost.total).toBe(0.0156);
    expect(r.perDay.length).toBe(7);
    expect(r.perDay[6]).toEqual({ day: "2026-12-04", sent: 1, verified: 1 });
    expect(r.recent.length).toBe(4);
    expect(r.recent[0].phone).toBe("+974 •••• 1234");
    expect(JSON.stringify(r)).not.toContain("55551234");
  });
  it("masks phones", () => {
    expect(maskPhone("201001234567")).toBe("+20 •••• 4567");
  });
});
