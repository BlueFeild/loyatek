import { ALL_MODULES } from "../../utils/modules";

// مصدر واحد للأسعار - الباك إند هو اللي بيحسب السعر الفعلي، والفرونت
// بيعرضه من نفس الأرقام عن طريق GET /api/checkout/pricing.
// الأرقام دي هي الافتراضي - السوبر أدمن يقدر يغيّرها من اللوحة (بتتخزن في
// platform_settings وبتتقري بـ getPlatformConfig في utils/platform-config.ts)،
// والتغيير بيطبق على الطلبات الجديدة بس
export const MODULE_PRICES: Record<string, number> = {
  catalog: 29,
  booking: 39,
  wallet: 49,
  whatsapp: 79,
  erp: 99,
  linktree: 10,
  ai: 29, // استوديو الذكاء الاصطناعي: كتابة + صور + فيديو (بيشمل نقاط شهرية - ai-pricing.ts)
  // السوشيال كلها: النشر والجدولة + صندوق الرسايل + التقارير + الإعلانات المدفوعة + تحليل الحسابات
  social: 29,
  // الدخول بالواتساب لعملاء التاجر (كود على الواتساب) - رسوم Meta للأكواد بيدفعها التاجر لـ Meta
  walogin: 19,
  catering: 19,
  // التذاكر والمقاعد: عروض/مسرح/VIP - خريطة القاعة + تذاكر QR + تسجيل الدخول على الباب
  tickets: 29,
  // كتالوج العقارات: عرض العقارات بالصور والمواصفات + طلبات الاهتمام
  properties: 29,
  // المتجر الإلكتروني: منتجات + سلة + طلبات توصيل/استلام + طرق دفع التاجر
  store: 39,
  // رسايل SMS: رسالة واحدة وحملات (الاشتراك بيشمل رصيد رسايل شهري - modules/sms)
  sms: 19,
  // الموقع التعريفي: موقع صفحة واحدة للشركة (أقسام + معرض صور + رسايل التواصل)
  website: 19,
};
export const YEARLY_DISCOUNT = 0.2;
// رسوم فتح بروفايل/شركة إضافية شهريًا (من غير أي خدمات) - رقم قابل للتعديل
export const EXTRA_COMPANY_BASE_MONTHLY_PRICE = 19;

export interface Pricing {
  modulePrices: Record<string, number>;
  extraCompanyBasePrice: number;
  yearlyDiscount: number;
  // خصم على خدمات الشركة الإضافية: خدمتين أو أكتر / كل الخدمات (الرسوم الأساسية من غير خصم)
  extraCompanyMultiPct: number;
  extraCompanyFullPct: number;
}

export const DEFAULT_PRICING: Pricing = {
  modulePrices: MODULE_PRICES,
  extraCompanyBasePrice: EXTRA_COMPANY_BASE_MONTHLY_PRICE,
  yearlyDiscount: YEARLY_DISCOUNT,
  extraCompanyMultiPct: 0,
  extraCompanyFullPct: 20,
};

// نسبة الخصم على خدمات الشركة الإضافية: خدمة واحدة = 0، أكتر من خدمة، كل الخدمات (Full)
export function extraCompanyDiscountPct(modules: string[], pricing: Pricing = DEFAULT_PRICING): number {
  const n = new Set(modules).size;
  if (n >= ALL_MODULES.length) return Math.max(pricing.extraCompanyFullPct, pricing.extraCompanyMultiPct);
  return n >= 2 ? pricing.extraCompanyMultiPct : 0;
}

export function modulesMonthlyTotal(modules: string[], pricing: Pricing = DEFAULT_PRICING): number {
  return Array.from(new Set(modules)).reduce((sum, m) => sum + (pricing.modulePrices[m] ?? 0), 0);
}

function applyBilling(monthly: number, billingCycle: "monthly" | "yearly", pricing: Pricing): number {
  return billingCycle === "yearly" ? Math.round(monthly * 12 * (1 - pricing.yearlyDiscount)) : monthly;
}

export function modulesOrderAmount(modules: string[], billingCycle: "monthly" | "yearly", pricing: Pricing = DEFAULT_PRICING): number {
  return applyBilling(modulesMonthlyTotal(modules, pricing), billingCycle, pricing);
}

export interface ExtraCompanyQuote {
  fee: number; // رسوم الشركة في الطلب ده (0 = مدفوعة خلاص)
  services: number; // الخدمات قبل الخصم
  discountPct: number;
  discount: number;
  total: number;
}
// سعر الشركة الإضافية (إنشاء أو تجديد) = رسوم الشركة + الخدمات بعد الخصم
export function extraCompanyQuote(modules: string[], billingCycle: "monthly" | "yearly", pricing: Pricing = DEFAULT_PRICING, withFee = true): ExtraCompanyQuote {
  const discountPct = extraCompanyDiscountPct(modules, pricing);
  const monthly = modulesMonthlyTotal(modules, pricing);
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const fee = withFee ? r(applyBilling(pricing.extraCompanyBasePrice, billingCycle, pricing)) : 0;
  const services = r(applyBilling(monthly, billingCycle, pricing));
  const after = r(applyBilling(monthly * (1 - discountPct / 100), billingCycle, pricing));
  return { fee, services, discountPct, discount: r(services - after), total: r(fee + after) };
}
export function extraCompanyAmount(modules: string[], billingCycle: "monthly" | "yearly", pricing: Pricing = DEFAULT_PRICING): number {
  return extraCompanyQuote(modules, billingCycle, pricing).total;
}
