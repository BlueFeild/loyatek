import type { PrismaClient } from "@prisma/client";
import { todayKeyInTimezone } from "../../utils/calendarDate";
import { zonedDateTimeToUtc } from "../../utils/timezone";

// نسبة التوصيل من تقارير المزوّد الحقيقية بس. من غير تقارير = null (الشاشة بتعرض —)
export function deliveryRate(delivered: number, undelivered: number): number | null {
  const n = delivered + undelivered;
  return n === 0 ? null : Math.round((delivered / n) * 1000) / 10;
}

// أرقام الصفحة الرئيسية: النهارده بتوقيت الشركة، والتوصيل آخر 30 يوم
export async function smsDashboard(db: PrismaClient, tenantId: string, now = new Date()) {
  const tz = (await db.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }))?.timezone || "Asia/Qatar";
  const dayStart = zonedDateTimeToUtc(todayKeyInTimezone(tz, now), "00:00", tz) ?? new Date(now.getTime() - 24 * 3600_000);
  const since = new Date(now.getTime() - 30 * 24 * 3600_000);
  const [sentToday, delivered, undelivered, approvedSenders] = await Promise.all([
    db.smsMessage.count({ where: { tenantId, createdAt: { gte: dayStart }, status: { in: ["SENT", "DELIVERED"] } } }),
    db.smsMessage.count({ where: { tenantId, createdAt: { gte: since }, status: "DELIVERED" } }),
    db.smsMessage.count({ where: { tenantId, createdAt: { gte: since }, status: "FAILED", errorCode: { not: null } } }),
    db.smsSenderRequest.count({ where: { tenantId, status: "APPROVED" } }),
  ]);
  return { sentToday, deliveryRate: deliveryRate(delivered, undelivered), deliveryReports: delivered + undelivered, approvedSenders };
}
