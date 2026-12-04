import { createHash, randomInt, timingSafeEqual } from "crypto";
import jwt from "jsonwebtoken";
import { AppError, ValidationError } from "../../core/errors";
import { WA_LOGIN_LIMITS, type CodeAttempt, type OtpSender, type SmsOtpSender, type WaLoginChannel, type WaLoginSource, type WaLoginStore } from "./wa-login.types";

// منطق الدخول بالواتساب: كود 6 أرقام (متخزّن hash بس) يوصل على واتساب التاجر،
// صالح 5 دقايق، 5 محاولات، وحدود إرسال لكل رقم ولكل جهاز. لما يتأكد بنرجّع
// توكن موقّع (30 يوم) فيه رقم العميل والشركة - صفحة الحجز أو موقع التاجر بيستخدموه.
export class WaLoginService {
  // بديل الـ SMS (بيتوصّل في core/container.ts). مش موجود = مفيش بديل
  smsSender: SmsOtpSender | null = null;

  constructor(
    private readonly store: WaLoginStore,
    private readonly sender: OtpSender,
    private readonly secret: () => string,
    private readonly now: () => Date = () => new Date()
  ) {}

  static normalizePhone(raw: string): string {
    const digits = String(raw ?? "").replace(/[^\d]/g, "").replace(/^00/, "");
    if (digits.length < 8 || digits.length > 15) throw new ValidationError("Enter your WhatsApp number with the country code, like +974 5555 1234.");
    return digits;
  }

  private hash(tenantId: string, phone: string, code: string) {
    return createHash("sha256").update(`${tenantId}:${phone}:${code}`).digest("hex");
  }

  async start(input: { tenantId: string; phone: string; ip: string | null; source: WaLoginSource }) {
    const settings = await this.store.settings(input.tenantId);
    if (!settings.enabled && input.source !== "test") throw new AppError(403, "WA_LOGIN_OFF", "WhatsApp login isn't switched on for this business.");
    const phone = WaLoginService.normalizePhone(input.phone);
    // رقم ممنوع من التاجر: نفس الرد دايمًا (من غير ما نبعت حاجة)
    if (await this.store.isBlocked?.(input.tenantId, phone)) {
      throw new AppError(403, "PHONE_BLOCKED", "This number can't receive a login code from this business.");
    }
    const now = this.now();
    const since = new Date(now.getTime() - WA_LOGIN_LIMITS.windowMs);
    const [byPhone, byIp] = await Promise.all([
      this.store.countCodesSince(input.tenantId, { phone }, since),
      input.ip ? this.store.countCodesSince(input.tenantId, { ip: input.ip }, since) : Promise.resolve(0),
    ]);
    if (byPhone >= WA_LOGIN_LIMITS.perPhone || byIp >= WA_LOGIN_LIMITS.perIp) {
      throw new AppError(429, "TOO_MANY_CODES", "Too many codes were sent. Please wait a few minutes and try again.");
    }
    const code = String(randomInt(0, 10 ** WA_LOGIN_LIMITS.codeLength)).padStart(WA_LOGIN_LIMITS.codeLength, "0");
    const id = await this.store.createCode({
      tenantId: input.tenantId,
      phone,
      codeHash: this.hash(input.tenantId, phone, code),
      expiresAt: new Date(now.getTime() + WA_LOGIN_LIMITS.ttlMs),
      ip: input.ip,
      source: input.source,
    });
    let channel: WaLoginChannel = "whatsapp";
    const sent = await this.sender.send(input.tenantId, phone, code, settings.templateLang);
    if (!sent.ok) {
      // الواتساب ماوصلش (أو القالب لسه مش معتمد) → SMS لو التاجر مشغّله
      const sms = settings.smsFallback && this.smsSender ? await this.smsSender.send(input.tenantId, phone, code, settings.templateLang) : null;
      if (!sms?.ok) {
        // الكود ماوصلش - مايتحسبش من الحد
        await this.store.deleteCode(id);
        if (sms && !sms.ok) throw new AppError(502, sms.code, sms.error);
        throw new AppError(502, sent.code ?? "WA_SEND_FAILED", sent.error);
      }
      channel = "sms";
      await this.store.setChannel?.(id, "sms");
    }
    return { phone, channel, expiresInSeconds: WA_LOGIN_LIMITS.ttlMs / 1000 };
  }

  async verify(input: { tenantId: string; phone: string; code: string }) {
    const phone = WaLoginService.normalizePhone(input.phone);
    const code = String(input.code ?? "").replace(/\D/g, "");
    if (code.length !== WA_LOGIN_LIMITS.codeLength) throw new ValidationError(`The code has ${WA_LOGIN_LIMITS.codeLength} numbers.`);
    const now = this.now();
    const row = await this.store.latestOpenCode(input.tenantId, phone, now);
    if (!row) throw new AppError(400, "CODE_EXPIRED", "This code expired. Ask for a new one.");
    if (!(await this.store.addAttempt(row.id, WA_LOGIN_LIMITS.maxAttempts))) {
      throw new AppError(429, "TOO_MANY_TRIES", "Too many wrong tries. Ask for a new code.");
    }
    const a = Buffer.from(this.hash(input.tenantId, phone, code), "hex");
    const b = Buffer.from(row.codeHash, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(400, "WRONG_CODE", "That code isn't right. Check the WhatsApp message and try again.");
    if (!(await this.store.markUsed(row.id, now))) throw new AppError(400, "CODE_EXPIRED", "This code was already used. Ask for a new one.");
    const token = jwt.sign({ t: input.tenantId, p: phone }, this.secret(), { audience: "wa-login", expiresIn: `${WA_LOGIN_LIMITS.tokenDays}d` });
    return { token, phone };
  }

  // التوكن ده بتاع الشركة دي فعلًا؟ بيرجّع رقم العميل أو null
  readToken(tenantId: string, token: string | undefined | null): string | null {
    if (!token) return null;
    try {
      const data = jwt.verify(token, this.secret(), { audience: "wa-login" }) as { t?: string; p?: string };
      return data.t === tenantId && data.p ? data.p : null;
    } catch {
      return null;
    }
  }

  // نفس الرقم؟ (بالأرقام بس، أو آخر 8 أرقام لو حد كتب الرقم من غير كود الدولة)
  static samePhone(a: string, b: string): boolean {
    const x = a.replace(/\D/g, "");
    const y = b.replace(/\D/g, "");
    return x === y || (x.length >= 8 && y.length >= 8 && x.slice(-8) === y.slice(-8));
  }
}

// ---------- التقرير (حساب بس، من غير DB) ----------
export interface WaLoginReport {
  days: number;
  sent: number;
  verified: number;
  successPct: number;
  byChannel: { channel: string; sent: number; verified: number }[];
  bySource: { source: string; sent: number; verified: number }[];
  perDay: { day: string; sent: number; verified: number }[];
  metaCost: { currency: "USD"; total: number; byCountry: { country: string; messages: number; rate: number; cost: number }[] };
  recent: { id: string; phone: string; source: string; channel: string; verified: boolean; at: string }[];
}

// +974 •••• 1234 (كود الدولة + آخر 4 أرقام بس)
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, "");
  if (d.length < 6) return "••••";
  // طول كود الدولة حسب أول رقمين (قاعدة ITU)
  const ccLen = /^[17]/.test(d) ? 1 : /^(20|27|3[0-469]|4[0-13-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/.test(d) ? 2 : 3;
  const cc = d.length > 9 ? d.slice(0, ccLen) : "";
  return `${cc ? "+" + cc + " " : ""}•••• ${d.slice(-4)}`;
}

export function buildWaLoginReport(
  rows: CodeAttempt[],
  opts: { days: number; now: Date; rateFor: (phone: string) => { country: string; rate: number } }
): WaLoginReport {
  const real = rows.filter((r) => r.source !== "test");
  const count = (list: CodeAttempt[], key: (r: CodeAttempt) => string) => {
    const m = new Map<string, { sent: number; verified: number }>();
    for (const r of list) {
      const k = key(r);
      const x = m.get(k) ?? { sent: 0, verified: 0 };
      x.sent++;
      if (r.usedAt) x.verified++;
      m.set(k, x);
    }
    return m;
  };
  const verified = real.filter((r) => r.usedAt).length;
  const byChannel = [...count(real, (r) => r.channel || "whatsapp")].map(([channel, v]) => ({ channel, ...v }));
  const bySource = [...count(real, (r) => r.source)].map(([source, v]) => ({ source, ...v })).sort((a, b) => b.sent - a.sent);
  const dayMap = count(real, (r) => r.createdAt.toISOString().slice(0, 10));
  const perDay: WaLoginReport["perDay"] = [];
  for (let i = opts.days - 1; i >= 0; i--) {
    const day = new Date(opts.now.getTime() - i * 86400000).toISOString().slice(0, 10);
    perDay.push({ day, ...(dayMap.get(day) ?? { sent: 0, verified: 0 }) });
  }
  // تكلفة Meta: رسايل الواتساب بس (الـ SMS بيتخصم من رصيد الـ SMS)
  const cost = new Map<string, { messages: number; rate: number }>();
  for (const r of real) {
    if ((r.channel || "whatsapp") !== "whatsapp") continue;
    const { country, rate } = opts.rateFor(r.phone);
    const x = cost.get(country) ?? { messages: 0, rate };
    x.messages++;
    cost.set(country, x);
  }
  const r4 = (n: number) => Math.round(n * 10000) / 10000;
  const byCountry = [...cost].map(([country, v]) => ({ country, messages: v.messages, rate: v.rate, cost: r4(v.messages * v.rate) })).sort((a, b) => b.messages - a.messages);
  const recent = [...rows]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 50)
    .map((r) => ({ id: r.id, phone: maskPhone(r.phone), source: r.source, channel: r.channel || "whatsapp", verified: Boolean(r.usedAt), at: r.createdAt.toISOString() }));
  return {
    days: opts.days,
    sent: real.length,
    verified,
    successPct: real.length ? Math.round((verified / real.length) * 1000) / 10 : 0,
    byChannel,
    bySource,
    perDay,
    metaCost: { currency: "USD", total: r4(byCountry.reduce((s, x) => s + x.cost, 0)), byCountry },
    recent,
  };
}
