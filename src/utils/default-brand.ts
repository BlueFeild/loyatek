import { prisma } from "../config/db";

// أول مرة الخدمة تتفتح: اسم الصفحة = اسم الشركة (قبل كده كان بيظهر للزباين "My Business" / "My Restaurant" لحد ما التاجر يغيره).
// undefined = الشركة من غير اسم، فتفضل القيمة الافتراضية بتاعة الجدول
export async function defaultBrand(tenantId: string): Promise<string | undefined> {
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
  return t?.name.trim().slice(0, 80) || undefined;
}
