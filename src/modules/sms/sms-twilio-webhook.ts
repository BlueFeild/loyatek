import { createHmac, timingSafeEqual } from "crypto";
import { optIntent } from "../whatsapp/opt-out";

// Twilio بيوقّع كل webhook: base64(HMAC-SHA1(AuthToken, URL + كل باراميتر مترتب بالاسم: اسم+قيمة))
// في هيدر X-Twilio-Signature. الـ URL لازم يبقى نفس اللي Twilio نادى عليه بالظبط
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + (params[k] ?? ""), url);
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf-8")).digest("base64");
}

export function validTwilioSignature(authToken: string, url: string, params: Record<string, string>, header: string | undefined): boolean {
  if (!authToken || !header) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(String(header));
  return expected.length === got.length && timingSafeEqual(expected, got);
}

// حالة Twilio → حالتنا. null = حالة وسط (queued/sending/accepted) مابنغيّرش عليها
export function mapTwilioStatus(s: string | undefined): "SENT" | "DELIVERED" | "FAILED" | null {
  switch (String(s || "").toLowerCase()) {
    case "sent":
      return "SENT";
    case "delivered":
    case "read":
      return "DELIVERED";
    case "undelivered":
    case "failed":
      return "FAILED";
    default:
      return null;
  }
}

// الحالة بتمشي لقدّام بس: QUEUED → SENT → DELIVERED/FAILED. (Twilio ممكن يبعت "sent" بعد "delivered" لو اتأخر)
const RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, FAILED: 2 };
export function canMoveTo(from: string, to: string): boolean {
  return (RANK[to] ?? -1) > (RANK[from] ?? 0);
}
// الحالات اللي مسموح نتحرك منها للحالة دي (للـ updateMany الذرّي)
export function statusesBelow(to: string): string[] {
  return Object.keys(RANK).filter((s) => canMoveTo(s, to));
}

// STOP / START في رسالة SMS جاية (نفس كلمات الواتساب + كلمات Twilio الافتراضية)
const EXTRA_OUT = new Set(["cancel", "end", "quit", "إلغاء", "إيقاف"]);
export function smsOptIntent(text: string): "OUT" | "IN" | null {
  const t = String(text || "").trim().toLowerCase();
  if (EXTRA_OUT.has(t)) return "OUT";
  if (t === "unstop") return "IN";
  return optIntent(text);
}
