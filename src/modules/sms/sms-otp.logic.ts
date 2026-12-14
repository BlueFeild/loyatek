import { createHmac, randomInt, timingSafeEqual } from "crypto";
import { countSegments } from "./sms-text";

// قواعد أكواد التحقق عبر SMS (صافية، من غير قاعدة بيانات)
export const OTP_PURPOSES = ["confirm_account", "forgot_password", "confirm_payment"] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];
export type OtpLang = "ar" | "en";

export const OTP_RULES = {
  ttlMs: 5 * 60_000, // الكود شغّال 5 دقايق
  maxAttempts: 5, // 5 محاولات وبس
  resendAfterMs: 30_000, // بين كل كود والتاني لنفس الرقم
  perPhoneHour: 5, // كام كود لنفس الرقم في الساعة (من نفس الشركة)
  perTenantHour: 500, // كام كود للشركة كلها في الساعة
};
export type OtpRules = typeof OTP_RULES;

export function newOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

// الـ hash مربوط بالشركة والرقم والغرض: نفس الكود لرقم تاني أو شركة تانية = hash تاني
export function hashOtp(secret: string, tenantId: string, phone: string, purpose: string, code: string): string {
  return createHmac("sha256", secret).update(`sms-otp:${tenantId}:${phone}:${purpose}:${code}`).digest("hex");
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// أرقام عربية/فارسية → إنجليزية (العميل بيكتب الكود من كيبورد عربي)
export function latinDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

const AR: Record<OtpPurpose, string> = { confirm_account: "رمز تفعيل حسابك", forgot_password: "رمز استعادة كلمة المرور", confirm_payment: "رمز تأكيد الدفع" };
const EN: Record<OtpPurpose, string> = { confirm_account: "account confirmation code", forgot_password: "password reset code", confirm_payment: "payment confirmation code" };

// لازم تفضل رسالة واحدة (70 حرف عربي / 160 إنجليزي): اسم الشركة بيتقص لو طويل
export function otpText(code: string, business: string, purpose: OtpPurpose, lang: OtpLang): string {
  const make = (name: string) =>
    lang === "ar"
      ? `${code} ${AR[purpose]}${name ? ` في ${name}` : ""}. صالح 5 دقائق.`
      : `${code} is your ${name ? `${name} ` : ""}${EN[purpose]}. It works for 5 minutes. Don't share it.`;
  let name = business.trim();
  while (name && countSegments(make(name)).segments > 1) name = Array.from(name).slice(0, -1).join("").trim();
  return make(name);
}
