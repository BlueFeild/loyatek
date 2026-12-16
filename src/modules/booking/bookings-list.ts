import { prisma } from "../../config/db";
import { phoneMatch } from "../../utils/phone";

// قائمة الحجوزات في لوحة التاجر. كانت بترجّع كل الحجوزات من أول يوم (20,000 حجز = السيرفر بيقف ثواني على كل
// الشركات، باين في اختبار الضغط). دلوقتي بحد أقصى BOOKINGS_LIST_MAX، بالأولوية دي:
// 1) من آخر 60 يوم ورايح، الأقرب الأول - حجوزات النهارده عمرها ماتختفي بسبب حجوزات بعيدة
// 2) الأقدم من كده، الأحدث الأول، لحد ما الحد يكمل
// 3) أي حجز أقدم لسه مستني دفع، عشان مايضيعش من شاشة التحصيل
// البحث برقم موبايل بيمشي بنفس الترتيب على حجوزات العميل بس.
export const BOOKINGS_LIST_MAX = 3000;
const KEEP_DAYS = 60;

// من غير صورة الموظف: كانت بتتكرر مع كل حجز - OPS-R-14
const include = { resource: { select: { id: true, name: true, title: true, type: true } } } as const;
const newestFirst = [{ date: "desc" as const }, { id: "desc" as const }];

export async function listBookings(tenantId: string, phone?: string, max = BOOKINGS_LIST_MAX, now = new Date()) {
  const where = { tenantId, ...(phone ? phoneMatch(phone) : {}) };
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - KEEP_DAYS));
  const current = await prisma.booking.findMany({ where: { ...where, date: { gte: from } }, include, orderBy: [{ date: "asc" }, { id: "asc" }], take: max });
  const left = max - current.length;
  const older = left > 0 ? await prisma.booking.findMany({ where: { ...where, date: { lt: from } }, include, orderBy: newestFirst, take: left }) : [];
  const list = [...current.reverse(), ...older];
  if (list.length < max) return list;
  const seen = new Set(list.map((b) => b.id));
  const unpaid = await prisma.booking.findMany({
    where: { ...where, paymentStatus: "AWAITING_PAYMENT", status: { not: "CANCELLED" }, date: { lt: from } },
    include, orderBy: newestFirst, take: 500,
  });
  return [...list, ...unpaid.filter((b) => !seen.has(b.id))];
}
