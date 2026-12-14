import { AppError } from "../../core/errors";
import type { WaLoginPurpose } from "./wa-login.types";

// "تدفقات الحساب": ليه العميل طلب الكود؟ (من غير DB - قواعد بس)
// login = دخول · reset_password = نسيت كلمة السر · booking = تأكيد رقم قبل حجز/طلب في صفحاتنا
export const WA_LOGIN_FLOWS = ["login", "reset_password"] as const;
export type WaLoginFlow = (typeof WA_LOGIN_FLOWS)[number];
export const WA_LOGIN_PURPOSES = ["login", "reset_password", "booking"] as const;

// صفحاتنا العامة: الكود فيها دايمًا لتأكيد الحجز/الطلب (ليها سويتشات لوحدها في requirePages)
const PAGE_SOURCES = new Set(["booking", "menu", "store", "tickets", "wallet", "properties", "catering"]);

export function cleanFlows(list: unknown): WaLoginFlow[] {
  return Array.isArray(list) ? WA_LOGIN_FLOWS.filter((f) => list.includes(f)) : [...WA_LOGIN_FLOWS];
}

export function purposeFor(source: string, asked?: WaLoginPurpose | null): WaLoginPurpose {
  return PAGE_SOURCES.has(source) ? "booking" : asked ?? "login";
}

// للتقرير: الصفوف القديمة (قبل عمود purpose) بتاعة صفحاتنا متسجلة login
export function rowPurpose(row: { source: string; purpose?: string | null }): WaLoginPurpose {
  if (PAGE_SOURCES.has(row.source)) return "booking";
  return (WA_LOGIN_PURPOSES as readonly string[]).includes(row.purpose ?? "") ? (row.purpose as WaLoginPurpose) : "login";
}

// التدفق ده التاجر قافله؟ (الكود التجريبي وتأكيد الحجز مش بيتأثروا)
export function assertFlowOn(flows: readonly string[] | undefined, purpose: WaLoginPurpose, source: string) {
  if (purpose === "booking" || source === "test" || !flows || flows.includes(purpose)) return;
  throw new AppError(
    403,
    "WA_FLOW_OFF",
    purpose === "login" ? "Signing in with WhatsApp is switched off for this business." : "Resetting the password with WhatsApp is switched off for this business."
  );
}
