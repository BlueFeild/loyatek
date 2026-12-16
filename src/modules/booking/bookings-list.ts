import { prisma } from "../../config/db";
import { phoneMatch } from "../../utils/phone";

// قائمة الحجوزات في لوحة التاجر. كانت بترجّع كل الحجوزات من أول يوم (20,000 حجز = السيرفر بيقف ثواني على كل
// الشركات، باين في اختبار الضغط). دلوقتي: أحدث BOOKINGS_LIST_MAX بالتاريخ (القادم الأول) + أي حجز أقدم لسه مستني
// دفع عشان مايضيعش من شاشة التحصيل. البحث برقم موبايل بيرجّع كل حجوزات العميل.
export const BOOKINGS_LIST_MAX = 3000;

// من غير صورة الموظف: كانت بتتكرر مع كل حجز - OPS-R-14
const include = { resource: { select: { id: true, name: true, title: true, type: true } } } as const;
const orderBy = [{ date: "desc" as const }, { id: "desc" as const }];

export async function listBookings(tenantId: string, phone?: string, max = BOOKINGS_LIST_MAX) {
  const where = { tenantId, ...(phone ? phoneMatch(phone) : {}) };
  const recent = await prisma.booking.findMany({ where, include, orderBy, take: max });
  if (recent.length < max) return recent;
  const seen = new Set(recent.map((b) => b.id));
  const older = await prisma.booking.findMany({
    where: { ...where, paymentStatus: "AWAITING_PAYMENT", status: { not: "CANCELLED" }, date: { lte: recent[recent.length - 1].date } },
    include, orderBy, take: 500,
  });
  return [...recent, ...older.filter((b) => !seen.has(b.id))];
}
