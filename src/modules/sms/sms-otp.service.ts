import { randomUUID } from "crypto";
import { AppError, ValidationError } from "../../core/errors";
import { hashOtp, latinDigits, newOtpCode, OTP_RULES, otpText, sameHash, type OtpLang, type OtpPurpose, type OtpRules } from "./sms-otp.logic";
import type { OtpStore } from "./sms-otp.repository";
import type { SmsProvider } from "./sms-provider";
import type { SmsUnitCounter } from "./sms-pricing.service";
import type { SmsStore } from "./sms.repository";
import { notConfigured } from "./sms.service";
import { countSegments, normalizePhone } from "./sms-text";

type Ledger = Pick<SmsStore, "spend" | "adjust" | "account" | "createMessage" | "updateMessage" | "smsOptedOut">;

export interface OtpDeps {
  store: OtpStore;
  ledger: Ledger;
  provider: () => SmsProvider | null;
  units: (tenantId: string) => Promise<SmsUnitCounter>;
  businessName: (tenantId: string) => Promise<string>;
  secret: () => string;
  rules?: Partial<OtpRules>;
  code?: () => string; // للتيستات بس
}

function phoneOf(raw: string) {
  const p = normalizePhone(latinDigits(raw));
  if (!p) throw new ValidationError("Please enter the phone number with its country code (for example +974 5555 1234).");
  return p;
}

function tooMany(code: string, message: string, retryAfterSec: number) {
  const e = new AppError(429, code, message);
  e.details = { retryAfterSec };
  return e;
}

// أكواد تحقق عبر SMS لموقع/تطبيق التاجر: نفس رصيد ورسوم الرسايل العادية، الكود عمره ما بيرجع في
// الرد ولا بيتكتب في السجل، ومتخزّن كـ hash بس
export class SmsOtpService {
  private readonly rules: OtpRules;
  constructor(private readonly d: OtpDeps) {
    this.rules = { ...OTP_RULES, ...d.rules };
  }

  async send(tenantId: string, input: { phone: string; purpose: OtpPurpose; lang: OtpLang }, userId: string | null = null, now = new Date()) {
    const provider = this.d.provider();
    if (!provider) throw notConfigured();
    const to = phoneOf(input.phone);
    if (await this.d.ledger.smsOptedOut?.(tenantId, to)) throw new AppError(409, "SMS_OPTED_OUT", "This customer replied STOP, so they don't get SMS from you anymore.");

    const code = (this.d.code ?? newOtpCode)();
    const slot = await this.d.store.reserve({
      tenantId,
      phone: to,
      purpose: input.purpose,
      codeHash: hashOtp(this.d.secret(), tenantId, to, input.purpose, code),
      now,
      expiresAt: new Date(now.getTime() + this.rules.ttlMs),
      resendAfterMs: this.rules.resendAfterMs,
      perPhoneHour: this.rules.perPhoneHour,
      perTenantHour: this.rules.perTenantHour,
    });
    if (!slot.ok) {
      if (slot.reason === "WAIT") throw tooMany("OTP_WAIT", `Please wait ${slot.retryAfterSec} seconds before asking for another code.`, slot.retryAfterSec);
      if (slot.reason === "PHONE_LIMIT") throw tooMany("OTP_PHONE_LIMIT", "Too many codes for this number. Please try again later.", slot.retryAfterSec);
      throw tooMany("OTP_TENANT_LIMIT", "Your account sent too many codes in the last hour. Please try again later.", slot.retryAfterSec);
    }

    const body = otpText(code, await this.d.businessName(tenantId), input.purpose, input.lang);
    const segments = (await this.d.units(tenantId))(to, countSegments(body).segments);
    const id = randomUUID();
    if (!(await this.d.ledger.spend(tenantId, segments, { reason: "SEND", refId: id, userId, note: "Verification code" }))) {
      await this.d.store.cancel(slot.id);
      const balance = (await this.d.ledger.account(tenantId)).balance;
      const e = new AppError(402, "INSUFFICIENT_SMS_BALANCE", `Not enough SMS balance — this needs ${segments} SMS, you have ${balance}.`);
      e.details = { required: segments, balance };
      throw e;
    }
    const sender = (await this.d.ledger.account(tenantId)).senderName;
    await this.d.ledger.createMessage({ id, tenantId, to, body: "Verification code (hidden)", segments, status: "QUEUED", provider: provider.name, autoEvent: `otp_${input.purpose}` });
    const r = await provider.send({ to, body, sender }).catch((err) => ({ ok: false, error: String((err as Error)?.message ?? err) }) as const);
    if (!r.ok) {
      await this.d.store.cancel(slot.id);
      await this.d.ledger.updateMessage(id, { status: "FAILED", error: r.error ?? "Provider error" });
      await this.d.ledger.adjust(tenantId, segments, { reason: "REFUND", refId: id, note: "SMS failed" });
      throw new AppError(502, "SMS_SEND_FAILED", "The code couldn't be sent. Your balance was not charged.");
    }
    await this.d.ledger.updateMessage(id, { status: "SENT", providerId: r.providerId ?? null });
    return { ok: true as const, messageId: id, phone: `+${to}`, purpose: input.purpose, expiresInSec: Math.round(this.rules.ttlMs / 1000), segments, balance: (await this.d.ledger.account(tenantId)).balance };
  }

  async verify(tenantId: string, input: { phone: string; code: string; purpose?: OtpPurpose }, now = new Date()) {
    const phone = phoneOf(input.phone);
    const row = await this.d.store.latest(tenantId, phone);
    if (!row || row.expiresAt <= now) throw new AppError(400, "OTP_EXPIRED", "This code has expired. Please ask for a new one.");
    // المحاولة بتتحسب الأول (ذرّي)، فالتخمين بالتوازي مابيعدّيش الخمس محاولات
    if (!(await this.d.store.takeAttempt(tenantId, row.id, this.rules.maxAttempts, now))) {
      throw new AppError(429, "OTP_TOO_MANY_ATTEMPTS", "Too many wrong tries. Please ask for a new code.");
    }
    const code = latinDigits(input.code).replace(/\s/g, "");
    const right = (!input.purpose || input.purpose === row.purpose) && sameHash(hashOtp(this.d.secret(), tenantId, phone, row.purpose, code), row.codeHash);
    if (!right) {
      const e = new AppError(400, "OTP_INVALID", "The code isn't right.");
      e.details = { attemptsLeft: Math.max(0, this.rules.maxAttempts - (row.attempts + 1)) };
      throw e;
    }
    if (!(await this.d.store.use(tenantId, row.id, now))) throw new AppError(400, "OTP_EXPIRED", "This code has expired. Please ask for a new one.");
    return { verified: true as const, phone: `+${phone}`, purpose: row.purpose };
  }
}
