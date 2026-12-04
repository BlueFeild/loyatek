import { PrismaClient } from "@prisma/client";
import type { BusinessContext } from "./copy-generator";

// بيانات الشركة اللي الذكاء الاصطناعي بيكتب/يصمم عنها (الاسم + المجال + "نشاطك التجاري" لو موجود)
export interface BusinessProfileReader {
  business(tenantId: string): Promise<BusinessContext | null>;
}

// مصدر السياق (BrandProfileService.context) - interface صغير عشان الاختبارات
export interface BrandContextSource {
  context(tenantId: string): Promise<{ name: string | null; text: string }>;
}

// الوصول لقاعدة البيانات بس
export class PrismaBusinessProfileReader implements BusinessProfileReader {
  constructor(
    private readonly db: PrismaClient,
    private readonly brand?: BrandContextSource
  ) {}

  async business(tenantId: string): Promise<BusinessContext | null> {
    const t = await this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true, industry: true } });
    if (!t) return null;
    // السياق اختياري: لو فشل لأي سبب الكتابة تكمل بالاسم والمجال بس
    const ctx = this.brand ? await this.brand.context(tenantId).catch(() => null) : null;
    return { name: ctx?.name || t.name, industry: String(t.industry), ...(ctx?.text ? { brand: ctx.text } : {}) };
  }
}
