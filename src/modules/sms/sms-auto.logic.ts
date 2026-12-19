// رسايل SMS التلقائية من الخدمات التانية (2026-12-03) - منطق صافي من غير قاعدة بيانات:
// الأحداث، النصوص الافتراضية EN/AR، قراءة إعدادات التاجر، وقرار "نبعت ولا لأ"
import { z } from "zod";
import { countSegments } from "./sms-text";

export const AUTO_EVENTS = [
  "booking_confirmed",
  "booking_reminder",
  "booking_cancelled",
  "order_ready",
  "store_shipped",
  "ticket_confirmed",
  "ticket_reminder",
  "wallet_card",
] as const;
export type AutoEvent = (typeof AUTO_EVENTS)[number];
// always = SMS دايمًا، if_whatsapp_fails = بس لو رسالة الواتساب ماوصلتش (أوفر)
export type AutoMode = "always" | "if_whatsapp_fails";
export type AutoLang = "en" | "ar";

export interface AutoRule {
  enabled: boolean;
  mode: AutoMode;
  text: string | null; // null = النص الافتراضي
}
export type AutoRules = Record<AutoEvent, AutoRule>;

export const AUTO_TEXT_MAX = 480;

// الكلمات اللي ممكن تتكتب بين {} في كل حدث
export const AUTO_PLACEHOLDERS: Record<AutoEvent, string[]> = {
  booking_confirmed: ["name", "business", "date", "time", "link"],
  booking_reminder: ["name", "business", "date", "time"],
  booking_cancelled: ["name", "business", "date", "time", "link"],
  order_ready: ["name", "business", "number"],
  store_shipped: ["name", "business", "number", "link"],
  ticket_confirmed: ["name", "event", "date", "time", "seats", "link"],
  ticket_reminder: ["name", "event", "date", "time", "link"],
  wallet_card: ["name", "business", "link"],
};

// نصوص قصيرة (رسالة واحدة لو الأسامي مش طويلة)
export const AUTO_DEFAULT_TEXTS: Record<AutoEvent, Record<AutoLang, string>> = {
  booking_confirmed: {
    en: "Hi {name}, your booking at {business} is confirmed: {date} {time}. Change/cancel: {link}",
    ar: "مرحبًا {name}، تم تأكيد حجزك في {business}: {date} {time}. للتغيير: {link}",
  },
  booking_reminder: {
    en: "Reminder: {name}, your appointment at {business} is {date} at {time}. See you!",
    ar: "تذكير {name}: موعدك في {business} يوم {date} الساعة {time}",
  },
  booking_cancelled: {
    en: "{name}, your appointment at {business} on {date} {time} was cancelled. Book again: {link}",
    ar: "{name}، تم إلغاء موعدك في {business} يوم {date} {time}. للحجز من جديد: {link}",
  },
  order_ready: {
    en: "{name}, your order {number} at {business} is ready!",
    ar: "{name}، طلبك {number} من {business} جاهز!",
  },
  store_shipped: {
    en: "{name}, your {business} order #{number} has shipped. Track it: {link}",
    ar: "{name}، شُحن طلبك رقم {number} من {business}. تابعه: {link}",
  },
  ticket_confirmed: {
    en: "{name}, your tickets for {event} ({date} {time}) are ready: {link}",
    ar: "{name}، تذاكرك لـ {event} ({date} {time}) جاهزة: {link}",
  },
  ticket_reminder: {
    en: "Reminder: {event} is {date} at {time}. Your ticket: {link}",
    ar: "تذكير: {event} يوم {date} الساعة {time}. تذكرتك: {link}",
  },
  wallet_card: {
    en: "{name}, your {business} loyalty card: {link}",
    ar: "{name}، بطاقة ولائك من {business}: {link}",
  },
};

export function defaultRules(): AutoRules {
  const out = {} as AutoRules;
  for (const e of AUTO_EVENTS) out[e] = { enabled: false, mode: "if_whatsapp_fails", text: null };
  return out;
}

const ruleSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(["always", "if_whatsapp_fails"]),
  text: z.string().trim().max(AUTO_TEXT_MAX).nullable(),
});

// قراءة JSON المخزّن (أي حاجة غلط = الافتراضي)
export function parseRules(raw: unknown): AutoRules {
  const out = defaultRules();
  if (!raw || typeof raw !== "object") return out;
  for (const e of AUTO_EVENTS) {
    const r = ruleSchema.partial().safeParse((raw as Record<string, unknown>)[e]);
    if (r.success) out[e] = { ...out[e], ...(r.data as Partial<AutoRule>) };
  }
  return out;
}

// دمج تعديل التاجر - نص فاضي = يرجع للافتراضي
export function mergeRules(current: AutoRules, patch: Partial<Record<AutoEvent, Partial<AutoRule>>>): AutoRules {
  const out = { ...current };
  for (const e of AUTO_EVENTS) {
    const p = patch[e];
    if (!p) continue;
    const next = { ...out[e], ...p };
    if (typeof next.text === "string" && !next.text.trim()) next.text = null;
    out[e] = next;
  }
  return out;
}

export type AutoDecision = "send" | "off" | "whatsapp_delivered";
export function decide(rule: AutoRule, whatsappDelivered: boolean): AutoDecision {
  if (!rule.enabled) return "off";
  if (rule.mode === "if_whatsapp_fails" && whatsappDelivered) return "whatsapp_delivered";
  return "send";
}

// {name} وغيره. قيمة فاضية = تتشال من غير ما تسيب مسافات غريبة
export function renderAutoText(text: string, vars: Record<string, string | null | undefined>): string {
  return text
    .replace(/\{(\w+)\}/g, (all, key: string) => {
      const v = vars[key.toLowerCase()];
      if (v === undefined) return all;
      return String(v ?? "").replace(/\s+/g, " ").trim();
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,!.،؟?:])/g, "$1")
    .trim();
}

export function textFor(event: AutoEvent, rule: AutoRule, lang: AutoLang) {
  return rule.text ?? AUTO_DEFAULT_TEXTS[event][lang];
}

// للتحذير في الشاشة: أكتر من رسالتين = غالي
export function segmentsOf(text: string) {
  return countSegments(text).segments;
}
