import { describe, expect, it, vi } from "vitest";

vi.mock("../config/db", () => ({ prisma: {} }));

import { hashOtp, newOtpCode, otpText, OTP_PURPOSES, sameHash } from "../modules/sms/sms-otp.logic";
import type { OtpRow, OtpStore } from "../modules/sms/sms-otp.repository";
import { SmsOtpService } from "../modules/sms/sms-otp.service";
import { organizeNumbers, toInternational } from "../modules/sms/sms-numbers";
import { docMime, safeDocName } from "../modules/sms/sms-sender.logic";
import { SenderRequestService } from "../modules/sms/sms-sender.service";
import { deliveryRate } from "../modules/sms/sms-dashboard.service";
import { SmsRates } from "../modules/sms/sms-rates";
import { SMS_CUSTOM_PACK } from "../modules/sms/sms-packs";
import { countSegments, SENDER_NAME_RE } from "../modules/sms/sms-text";

const T0 = new Date("2026-12-15T10:00:00Z");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

function setup(opts: { balance?: number; failSend?: boolean; optedOut?: boolean; noProvider?: boolean } = {}) {
  const rows: (OtpRow & { tenantId: string; createdAt: Date })[] = [];
  const st = { balance: opts.balance ?? 10, messages: [] as Record<string, unknown>[], sent: [] as { to: string; body: string }[] };
  const store: OtpStore = {
    reserve: async (i) => {
      const mine = rows.filter((r) => r.tenantId === i.tenantId && r.phone === i.phone && r.createdAt.getTime() > i.now.getTime() - 3600_000);
      const last = mine[mine.length - 1];
      if (last && i.now.getTime() - last.createdAt.getTime() < i.resendAfterMs) return { ok: false, reason: "WAIT", retryAfterSec: 10 };
      if (mine.length >= i.perPhoneHour) return { ok: false, reason: "PHONE_LIMIT", retryAfterSec: 10 };
      if (rows.filter((r) => r.tenantId === i.tenantId).length >= i.perTenantHour) return { ok: false, reason: "TENANT_LIMIT", retryAfterSec: 10 };
      for (const r of mine) r.usedAt ??= i.now;
      const id = `o${rows.length}`;
      rows.push({ id, tenantId: i.tenantId, phone: i.phone, purpose: i.purpose, codeHash: i.codeHash, expiresAt: i.expiresAt, attempts: 0, usedAt: null, createdAt: i.now });
      return { ok: true, id };
    },
    cancel: async (id) => void (rows.find((r) => r.id === id)!.usedAt = T0),
    latest: async (t, p) => {
      const r = [...rows].reverse().find((x) => x.tenantId === t && x.phone === p && !x.usedAt);
      return r ? { ...r } : null;
    },
    takeAttempt: async (t, id, max, now) => {
      const r = rows.find((x) => x.id === id && x.tenantId === t)!;
      if (r.usedAt || r.expiresAt <= now || r.attempts >= max) return false;
      r.attempts++;
      return true;
    },
    use: async (t, id, now) => {
      const r = rows.find((x) => x.id === id && x.tenantId === t)!;
      if (r.usedAt) return false;
      r.usedAt = now;
      return true;
    },
  };
  const svc = new SmsOtpService({
    store,
    ledger: {
      account: async () => ({ balance: st.balance, senderName: "Brand", unlimited: false }),
      spend: async (_t, n) => (st.balance < n ? false : ((st.balance -= n), true)),
      adjust: async (_t, n) => (st.balance += n),
      createMessage: async (m) => (st.messages.push({ ...m }), { id: m.id! }),
      updateMessage: async (id, d) => void Object.assign(st.messages.find((m) => m.id === id)!, d),
      smsOptedOut: async () => !!opts.optedOut,
    },
    provider: () =>
      opts.noProvider ? null : ({ name: "fake", send: async (m: { to: string; body: string }) => (opts.failSend ? { ok: false, error: "nope" } : (st.sent.push(m), { ok: true, providerId: "x" })) } as never),
    units: async () => (_p, s) => s,
    businessName: async () => "Rose Cafe",
    secret: () => "s",
    code: () => "042137",
  });
  return { svc, rows, st };
}
const P = "+974 5555 1234";
const req = { phone: P, purpose: "confirm_account" as const, lang: "ar" as const };

describe("SMS verification codes", () => {
  it("makes 6-digit codes and binds the hash to company, phone and purpose", () => {
    for (let i = 0; i < 50; i++) expect(newOtpCode()).toMatch(/^\d{6}$/);
    const h = hashOtp("s", "t1", "9745", "confirm_account", "111111");
    expect(sameHash(h, hashOtp("s", "t1", "9745", "confirm_account", "111111"))).toBe(true);
    for (const other of [hashOtp("s", "t2", "9745", "confirm_account", "111111"), hashOtp("s", "t1", "9746", "confirm_account", "111111"), hashOtp("s", "t1", "9745", "confirm_payment", "111111")]) expect(sameHash(h, other)).toBe(false);
    expect(sameHash("", "")).toBe(false);
  });

  it("always fits one SMS, even with a very long company name", () => {
    for (const lang of ["ar", "en"] as const)
      for (const p of OTP_PURPOSES) {
        const t = otpText("123456", "شركة الورود الدولية للتجارة العامة والمقاولات المحدودة ذ.م.م", p, lang);
        expect(t).toContain("123456");
        expect(countSegments(t).segments).toBe(1);
      }
  });

  it("sends once, charges the balance, and never shows the code", async () => {
    const { svc, st, rows } = setup();
    const r = await svc.send("t1", req, null, T0);
    expect(r).toMatchObject({ ok: true, phone: "+97455551234", expiresInSec: 300, segments: 1, balance: 9 });
    expect(st.sent[0].body).toContain("042137");
    expect(JSON.stringify([r, st.messages, rows])).not.toContain("042137");
    expect(st.messages[0]).toMatchObject({ status: "SENT", autoEvent: "otp_confirm_account" });
  });

  it("works once, accepts Arabic digits, and dies after 5 minutes", async () => {
    const a = setup();
    await a.svc.send("t1", req, null, T0);
    expect(await a.svc.verify("t1", { phone: P, code: "٠٤٢١٣٧" }, at(10))).toMatchObject({ verified: true, purpose: "confirm_account" });
    await expect(a.svc.verify("t1", { phone: P, code: "042137" }, at(11))).rejects.toMatchObject({ code: "OTP_EXPIRED" });
    const b = setup();
    await b.svc.send("t1", req, null, T0);
    await expect(b.svc.verify("t1", { phone: P, code: "042137" }, at(301))).rejects.toMatchObject({ code: "OTP_EXPIRED" });
  });

  it("stops after 5 wrong tries, even with the right code", async () => {
    const { svc } = setup();
    await svc.send("t1", req, null, T0);
    for (let i = 4; i >= 0; i--) await expect(svc.verify("t1", { phone: P, code: "999999" }, at(5))).rejects.toMatchObject({ code: "OTP_INVALID", details: { attemptsLeft: i } });
    await expect(svc.verify("t1", { phone: P, code: "042137" }, at(5))).rejects.toMatchObject({ code: "OTP_TOO_MANY_ATTEMPTS", status: 429 });
  });

  it("refuses another company, another phone and another purpose", async () => {
    const { svc } = setup();
    await svc.send("t1", req, null, T0);
    await expect(svc.verify("t2", { phone: P, code: "042137" }, at(5))).rejects.toMatchObject({ code: "OTP_EXPIRED" });
    await expect(svc.verify("t1", { phone: "+97455559999", code: "042137" }, at(5))).rejects.toMatchObject({ code: "OTP_EXPIRED" });
    await expect(svc.verify("t1", { phone: P, code: "042137", purpose: "confirm_payment" }, at(5))).rejects.toMatchObject({ code: "OTP_INVALID" });
  });

  it("limits how often a phone gets a code", async () => {
    const { svc } = setup({ balance: 50 });
    await svc.send("t1", req, null, T0);
    await expect(svc.send("t1", req, null, at(10))).rejects.toMatchObject({ code: "OTP_WAIT", status: 429 });
    for (let i = 1; i < 5; i++) await svc.send("t1", req, null, at(i * 40));
    await expect(svc.send("t1", req, null, at(300))).rejects.toMatchObject({ code: "OTP_PHONE_LIMIT" });
  });

  it("gives the balance back when sending fails, and charges nothing without balance / provider / consent", async () => {
    const f = setup({ failSend: true });
    await expect(f.svc.send("t1", req, null, T0)).rejects.toMatchObject({ code: "SMS_SEND_FAILED" });
    expect(f.st.balance).toBe(10);
    await expect(f.svc.verify("t1", { phone: P, code: "042137" }, at(1))).rejects.toMatchObject({ code: "OTP_EXPIRED" });
    await expect(setup({ balance: 0 }).svc.send("t1", req, null, T0)).rejects.toMatchObject({ code: "INSUFFICIENT_SMS_BALANCE", status: 402 });
    await expect(setup({ optedOut: true }).svc.send("t1", req, null, T0)).rejects.toMatchObject({ code: "SMS_OPTED_OUT" });
    await expect(setup({ noProvider: true }).svc.send("t1", req, null, T0)).rejects.toMatchObject({ code: "SMS_NOT_CONFIGURED" });
  });
});

describe("number organizer", () => {
  it("reads the sample from the screen (default Saudi Arabia)", () => {
    const r = organizeNumbers("أحمد محمد, 0501234567\n055-987-6543\n+966 50 123 4567\nسارة علي - 0541112223\n٠٥٠٠٠٠١١١١", "966");
    expect(r.contacts).toEqual([
      { phone: "966501234567", name: "أحمد محمد" },
      { phone: "966559876543", name: "" },
      { phone: "966541112223", name: "سارة علي" },
      { phone: "966500001111", name: "" },
    ]);
    expect(r.duplicates).toBe(1);
    expect(r.invalidCount).toBe(0);
  });
  it("knows local, international and wrong numbers", () => {
    expect(toInternational("55551234", "974")).toBe("97455551234");
    expect(toInternational("97455551234", "974")).toBe("97455551234");
    expect(toInternational("00974 5555 1234", "966")).toBe("97455551234");
    expect(toInternational("966501234567", "974")).toBe("966501234567");
    expect(toInternational("01012345678", "20")).toBe("201012345678");
    expect(toInternational("0501234567", "974")).toBeNull();
    expect(toInternational("5555123", "974")).toBeNull();
    expect(toInternational("+9745555", "974")).toBeNull();
  });
  it("handles CSV headers, several numbers in a line, junk lines and the maximum", () => {
    const r = organizeNumbers("Name,Phone\nSara,55551111\n55552222, 55553333\nhello\n\n123", "974");
    expect(r.contacts.map((c) => c.phone)).toEqual(["97455551111", "97455552222", "97455553333"]);
    expect(r.contacts[0].name).toBe("Sara");
    expect(r.invalidCount).toBe(2);
    expect(organizeNumbers("55551111 55552222 55553333", "974").contacts).toHaveLength(3);
    expect(organizeNumbers("55551111\n55552222\n55553333", "974", 2)).toMatchObject({ tooMany: true });
  });
});

describe("sender name requests", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  it("name rule: 3–11 letters, digits or spaces with a letter", () => {
    for (const ok of ["BlueField", "Blue Field", "1Blue", "ABC"]) expect(SENDER_NAME_RE.test(ok)).toBe(true);
    for (const bad of ["ab", "123456", "Blue-Field", "بلوفيلد", " Blue", "TwelveLetter"]) expect(SENDER_NAME_RE.test(bad)).toBe(false);
  });
  it("trusts the file's first bytes, not its name", () => {
    expect(docMime(Buffer.from("%PDF-1.7 hello"))).toBe("application/pdf");
    expect(docMime(png)).toBe("image/png");
    expect(docMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(docMime(Buffer.from("<html><script>"))).toBeNull();
    expect(safeDocName('../..\\"cr".exe', "application/pdf")).not.toMatch(/["/\\]|exe/);
  });
  it("refuses a bad name, a fake file and a rejection without a reason", async () => {
    const repo = { find: async () => ({ id: "r", tenantId: "t", name: "Rose" }), reject: vi.fn(async () => true), approve: vi.fn(async () => false), create: vi.fn(async () => ({ id: "r" })) };
    const svc = new SenderRequestService(repo as never, { requested: async () => null, decided: async () => null });
    const base = { name: "Rose", companyName: "Rose", crNumber: "123", usage: "both", documentName: "cr.png", documentBase64: png.toString("base64") };
    await expect(svc.create("t", { ...base, name: "روز" })).rejects.toMatchObject({ status: 400 });
    await expect(svc.create("t", { ...base, documentBase64: Buffer.from("<html>evil page").toString("base64") })).rejects.toMatchObject({ status: 400 });
    expect(repo.create).not.toHaveBeenCalled();
    await svc.create("t", base);
    expect(repo.create).toHaveBeenCalledTimes(1);
    await expect(svc.decide("r", false, null)).rejects.toMatchObject({ status: 400 });
    await expect(svc.decide("r", true, null)).rejects.toMatchObject({ code: "ALREADY_REVIEWED" });
  });
});

describe("numbers on the page", () => {
  it("delivery rate only from real reports", () => {
    expect(deliveryRate(0, 0)).toBeNull();
    expect(deliveryRate(99, 1)).toBe(99);
    expect(deliveryRate(2, 1)).toBe(66.7);
  });
  it("a custom quantity costs the same per SMS as a pack and never less than our cost", () => {
    const r = new SmsRates();
    for (const c of ["QA", "SA", "EG"]) {
      for (const n of [SMS_CUSTOM_PACK.min, 1234, SMS_CUSTOM_PACK.max]) {
        expect(r.packPrice(n, c)).toBeGreaterThanOrEqual(n * r.cost(c));
        expect(r.packPrice(n, c) / n).toBeCloseTo(r.packPrice(500, c) / 500, 3);
      }
    }
  });
});
