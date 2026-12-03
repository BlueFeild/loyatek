import { prisma } from "../../config/db";
import { normalizePhone } from "./sms-text";

// قايمة "ماتبعتليش SMS" لكل شركة (العميل بعت STOP). أي إرسال SMS (حملة / رسالة واحدة / أوتوماتيك) لازم يسأل هنا
export async function smsOptedOutSet(tenantId: string, phones: string[]): Promise<Set<string>> {
  const list = Array.from(new Set(phones.map((p) => normalizePhone(p)).filter((p): p is string => Boolean(p))));
  if (list.length === 0) return new Set();
  const rows = await prisma.smsOptOut.findMany({ where: { tenantId, phone: { in: list } }, select: { phone: true } });
  return new Set(rows.map((r) => r.phone));
}

export async function isSmsOptedOut(tenantId: string, phone: string): Promise<boolean> {
  return (await smsOptedOutSet(tenantId, [phone])).size > 0;
}

// العميل ده بعت STOP/START لرقم المنصة (رقم Twilio واحد لكل الشركات): بنطبّقها على كل شركة
// بعتتله SMS آخر 180 يوم - لأن Twilio نفسه بيوقف الرقم ده عن رقمنا كله بعد STOP
export async function applySmsOptIntent(rawPhone: string, intent: "OUT" | "IN", now = new Date()): Promise<{ phone: string | null; tenants: number }> {
  const phone = normalizePhone(rawPhone);
  if (!phone) return { phone: null, tenants: 0 };
  const since = new Date(now.getTime() - 180 * 24 * 3600_000);
  const senders = await prisma.smsMessage.findMany({ where: { to: phone, createdAt: { gte: since } }, distinct: ["tenantId"], select: { tenantId: true } });
  const ids = senders.map((s) => s.tenantId);
  if (intent === "OUT") {
    if (ids.length) await prisma.smsOptOut.createMany({ data: ids.map((tenantId) => ({ tenantId, phone })), skipDuplicates: true });
  } else {
    // START بيرجّع الرقم عند Twilio كله، فبنشيله من كل الشركات
    await prisma.smsOptOut.deleteMany({ where: { phone } });
  }
  return { phone, tenants: ids.length };
}
