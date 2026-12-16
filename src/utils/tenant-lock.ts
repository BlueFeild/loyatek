import type { Prisma } from "@prisma/client";

// قفل صف الشركة جوه transaction قبل ما نقرا خدماتها ونكتبها تاني (تدقيق PAY-R-01): تفعيل طلبين في نفس
// اللحظة (العميل رجع + الـ job، أو السوبر أدمن بيعدّل) كان التاني بيمسح خدمات الأول.
// لازم القراءة تحصل بعد القفل. NO KEY UPDATE عشان مايوقفش إضافة صفوف تانية للشركة (حجوزات، إشعارات...)
export async function lockTenantForModules(tx: Pick<Prisma.TransactionClient, "$queryRaw">, tenantId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "tenants" WHERE "id" = ${tenantId} FOR NO KEY UPDATE`;
}
