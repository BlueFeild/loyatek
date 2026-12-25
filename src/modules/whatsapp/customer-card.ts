// كارت العميل جنب المحادثة (2026-12-01): مين ده من بيانات الشركة نفسها بس
// (جهات الاتصال، الحجوزات، طلبات المنيو، المتجر، التذاكر، كارت الولاء) + لينكات صفحات الشركة الشغالة.
// كل الاستعلامات متفلترة بالـ tenantId، والرقم بيتطابق بالظبط أو بآخر 8 أرقام (أرقام قديمة من غير كود).
import { prisma } from "../../config/db";
import { phoneMatch } from "../../utils/phone";
import { isModuleLive } from "../../utils/platform-config";
import { frontendBaseUrl } from "../booking/booking-manage-link";

function phoneWhere(phone: string, field: string) {
  const m = phoneMatch(phone) as { customerPhone?: unknown; OR?: { customerPhone: unknown }[] };
  if (m.OR) return { OR: m.OR.map((o) => ({ [field]: o.customerPhone })) };
  return { [field]: m.customerPhone };
}

export async function customerCard(tenantId: string, rawPhone: string, now: Date = new Date()) {
  const phone = rawPhone.replace(/[^\d]/g, "");
  if (phone.length < 6) return null;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [tenant, contact, bookings, nextBooking, menu, store, tickets, wallet, walletSettings, lastMessage] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId } }),
    prisma.whatsappContact.findFirst({ where: { tenantId, ...phoneWhere(phone, "phone") }, select: { name: true, tags: true, notes: true, optedOut: true } }),
    prisma.booking.findMany({ where: { tenantId, ...phoneWhere(phone, "customerPhone"), status: { not: "CANCELLED" } }, select: { date: true, hour: true, minute: true, amount: true, customerName: true }, orderBy: { date: "desc" }, take: 50 }),
    prisma.booking.findFirst({ where: { tenantId, ...phoneWhere(phone, "customerPhone"), status: { not: "CANCELLED" }, date: { gte: today } }, orderBy: [{ date: "asc" }, { hour: "asc" }], select: { date: true, hour: true, minute: true, services: true, resource: { select: { name: true } } } }),
    prisma.catalogOrder.aggregate({ where: { tenantId, ...phoneWhere(phone, "customerPhone"), status: { not: "CANCELLED" } }, _count: true, _sum: { totalAmount: true }, _max: { createdAt: true } }),
    prisma.storeOrder.aggregate({ where: { tenantId, ...phoneWhere(phone, "customerPhone"), status: { not: "CANCELLED" } }, _count: true, _sum: { total: true }, _max: { createdAt: true } }),
    prisma.seatOrder.count({ where: { tenantId, ...phoneWhere(phone, "customerPhone"), status: "CONFIRMED" } }),
    prisma.walletCustomer.findFirst({ where: { tenantId, ...phoneWhere(phone, "phone") }, select: { name: true, balance: true } }),
    prisma.walletSettings.findUnique({ where: { tenantId }, select: { engine: true, stampCount: true, rewardText: true } }),
    prisma.whatsappMessage.findFirst({ where: { tenantId, ...phoneWhere(phone, "contactPhone") }, orderBy: { createdAt: "desc" }, select: { contactPhone: true } }),
  ]);
  if (!tenant) return null;

  const pastBookings = bookings.filter((b) => b.date < today);
  const spentUsd = bookings.reduce((n, b) => n + Number(b.amount ?? 0), 0) + Number(menu._sum.totalAmount ?? 0) + Number(store._sum.total ?? 0);
  const name = contact?.name || wallet?.name || bookings[0]?.customerName || null;

  // لينكات صفحات الشركة اللي شغالة فعلًا (عشان التاجر يبعتها بضغطة)
  const base = frontendBaseUrl();
  const links: { kind: "booking" | "menu" | "store"; url: string }[] = [];
  const live = async (m: string) => isModuleLive(tenant, m).catch(() => false);
  if (await live("booking")) links.push({ kind: "booking", url: `${base}/book/${tenant.slug}` });
  if (await live("catalog")) links.push({ kind: "menu", url: `${base}/menu/${tenant.slug}` });
  if (await live("store")) links.push({ kind: "store", url: `${base}/shop/${tenant.slug}` });

  return {
    phone,
    name,
    tags: contact?.tags ?? [],
    notes: contact?.notes ?? null,
    optedOut: contact?.optedOut ?? false,
    bookings: {
      count: bookings.length,
      past: pastBookings.length,
      last: pastBookings[0] ? pastBookings[0].date.toISOString().slice(0, 10) : null,
      next: nextBooking ? { date: nextBooking.date.toISOString().slice(0, 10), hour: nextBooking.hour, minute: nextBooking.minute ?? 0, with: nextBooking.resource?.name ?? null, services: nextBooking.services } : null,
    },
    menuOrders: { count: menu._count, totalUsd: Number(menu._sum.totalAmount ?? 0), last: menu._max.createdAt?.toISOString() ?? null },
    storeOrders: { count: store._count, totalUsd: Number(store._sum.total ?? 0), last: store._max.createdAt?.toISOString() ?? null },
    tickets,
    loyalty: wallet ? { balance: wallet.balance, engine: walletSettings?.engine ?? "stamp", goal: walletSettings?.stampCount ?? null, reward: walletSettings?.rewardText ?? null } : null,
    spentUsd: Math.round(spentUsd * 1e6) / 1e6,
    // رقم المحادثة في صندوق الواتساب (لو فيه محادثة) عشان نفتحها من صفحة الحجز/الطلب
    chatPhone: lastMessage?.contactPhone ?? null,
    links,
  };
}
