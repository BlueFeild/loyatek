import { prisma } from "../../config/db";

type NotificationType = "BOOKING_CONFIRMED" | "CATALOG_ORDER" | "SUBSCRIPTION_ACTIVATED" | "SUPPORT_REPLY" | "WHATSAPP_MESSAGE";

interface CreateNotificationInput {
  tenantId: string;
  type: NotificationType;
  title: string;
  body: string;
  link?: string;
}

// إنشاء إشعار حقيقي - بيتنادى من جوه أي flow مهم (حجز اتأكد، أوردر
// جديد...). فشل الإشعار (لو حصل) مبيوقفش العملية الأساسية اللي بتنادي
// عليه - الإشعار ثانوي، مش أساسي للعملية
export async function createNotification(input: CreateNotificationInput) {
  try {
    return await prisma.notification.create({
      data: {
        tenantId: input.tenantId,
        type: input.type,
        title: input.title,
        body: input.body,
        link: input.link,
      },
    });
  } catch {
    return null;
  }
}

// إشعار للسوبر أدمن (حساباته على شركة المنصة) - بيتبعت لكل شركة سوبر أدمن مرة واحدة
export async function notifySuperAdmins(input: Omit<CreateNotificationInput, "tenantId">, opts: { onceInDays?: number } = {}) {
  const admins = await prisma.user.findMany({ where: { isSuperAdmin: true, isActive: true }, select: { tenantId: true }, distinct: ["tenantId"] });
  for (const a of admins) {
    if (opts.onceInDays) await createNotificationOnce({ tenantId: a.tenantId, ...input }, opts.onceInDays);
    else await createNotification({ tenantId: a.tenantId, ...input });
  }
}

// إشعار مايتكررش: نفس العنوان لنفس الشركة مرة واحدة كل كام يوم (الـ jobs بتلف كل 5 دقايق).
// القفل عشان نسختين من السيرفر مايبعتوهوش مع بعض
export async function createNotificationOnce(input: CreateNotificationInput, withinDays = 7) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`notify:${input.tenantId}:${input.title}`}))`;
      const since = new Date(Date.now() - withinDays * 86400_000);
      if (await tx.notification.findFirst({ where: { tenantId: input.tenantId, title: input.title, createdAt: { gte: since } }, select: { id: true } })) return null;
      return tx.notification.create({ data: { tenantId: input.tenantId, type: input.type, title: input.title, body: input.body, link: input.link } });
    });
  } catch {
    return null;
  }
}

export async function listNotifications(tenantId: string, limit = 30) {
  const [items, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    }),
    prisma.notification.count({ where: { tenantId, read: false } }),
  ]);
  return { items, unreadCount };
}

export async function markNotificationRead(tenantId: string, id: string) {
  const notification = await prisma.notification.findFirst({ where: { id, tenantId } });
  if (!notification) throw new Error("Notification not found");
  return prisma.notification.update({ where: { id }, data: { read: true } });
}

export async function markAllNotificationsRead(tenantId: string) {
  await prisma.notification.updateMany({ where: { tenantId, read: false }, data: { read: true } });
  return { ok: true };
}
