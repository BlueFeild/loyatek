// قايمة الخدمات اللي بتتباع - المصدر الوحيد في الباك إند (الدفع، السوبر أدمن، الأسعار)
// "social" = خدمة السوشيال كلها: النشر + الرسايل + التقارير + الإعلانات المدفوعة + تحليل الحسابات
// (من 2026-11-11 - قبل كده ads و audit كانوا خدمات لوحدهم)
export const ALL_MODULES = ["erp", "booking", "wallet", "whatsapp", "catalog", "linktree", "ai", "social", "walogin", "tickets", "properties", "store", "sms", "website", "catering"] as const;
// 2026-12-10: catering = الكاترينج والبوفيه (إضافة مدفوعة لخدمة المنيو)
// 2026-11-16: properties = كتالوج العقارات، store = المتجر الإلكتروني، sms = رسايل SMS
// 2026-11-19: website = الموقع التعريفي (موقع صفحة واحدة للشركة)
// "tickets" = حجز التذاكر والمقاعد (عروض، مسرح، VIP) - خدمة لوحدها من 2026-11-12 (قبل كده كانت جوه الحجوزات)
export type ModuleId = (typeof ALL_MODULES)[number];

// أسماء قديمة بقت جزء من خدمة تانية (طلبات دفع قديمة، روابط قديمة، خصومات محفوظة)
export const LEGACY_MODULES: Record<string, ModuleId> = { ads: "social", audit: "social" };

export function normalizeModules(list: readonly string[]): string[] {
  return Array.from(new Set(list.map((m) => LEGACY_MODULES[m] ?? m)));
}

// حالة الحساب كله (السوبر أدمن بيتحكم فيها):
// ACTIVE = شغال، SUSPENDED = موقوف مؤقتًا (دخول + صفحات عامة مقفولة، الداتا
// محفوظة)، ARCHIVED = مقفول ومتشال من اللوحة (ممكن يرجع بـ Restore)
export const ACCOUNT_STATUSES = ["ACTIVE", "SUSPENDED", "ARCHIVED"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

interface TenantLike {
  subscribedModules: string[];
  moduleExpirations: unknown;
  trialExpiresAt: Date | null;
  // شركات صاحب المنصة: كل الخدمات مجانية ودايمة
  isPlatformOwner?: boolean;
  accountStatus?: string;
}

export function isAccountOpen(tenant: { accountStatus?: string; isPlatformOwner?: boolean }): boolean {
  if (tenant.isPlatformOwner) return true;
  return !tenant.accountStatus || tenant.accountStatus === "ACTIVE";
}

// تاريخ انتهاء الموديول (لو متسجّل)
export function moduleExpiry(tenant: TenantLike, moduleId: string): Date | null {
  const expirations = (tenant.moduleExpirations as Record<string, string>) ?? {};
  const v = expirations[moduleId];
  return v ? new Date(v) : null;
}

// موديول واحد بيتحسب "شغال حقيقي" لو الحساب مفتوح، وموجود في subscribedModules،
// ومفيهوش تاريخ انتهاء، أو تاريخ الانتهاء + أيام السماح (graceDays) لسه ما جاش
export function isModuleActive(tenant: TenantLike, moduleId: string, now: Date = new Date(), graceDays = 0): boolean {
  if (!isAccountOpen(tenant)) return false;
  if (tenant.isPlatformOwner) return (ALL_MODULES as readonly string[]).includes(moduleId);
  if (!tenant.subscribedModules.includes(moduleId)) return false;
  const expiresAt = moduleExpiry(tenant, moduleId);
  if (!expiresAt) return true; // مفيش تاريخ انتهاء متسجّل (اشتراك يدوي من غير طلب دفع)
  return expiresAt.getTime() + Math.max(0, graceDays) * DAY_MS > now.getTime();
}

// الموديول خلص بس لسه في فترة السماح (شغال مع تنبيه للتاجر)
export function isInGrace(tenant: TenantLike, moduleId: string, now: Date = new Date(), graceDays = 0): boolean {
  if (!isModuleActive(tenant, moduleId, now, graceDays)) return false;
  const expiresAt = moduleExpiry(tenant, moduleId);
  return Boolean(expiresAt && expiresAt <= now && !tenant.isPlatformOwner);
}

export function getRealActiveModules(tenant: TenantLike, now: Date = new Date(), graceDays = 0): string[] {
  return ALL_MODULES.filter((m) => isModuleActive(tenant, m, now, graceDays));
}

// التجربة المجانية شغالة؟ شركات صاحب المنصة مالهاش تجربة أصلًا - كل
// حاجة مجانية ودايمة، فمايظهرلهاش بانر "Free trial" ولا "اشترك"
export function isTrialActive(tenant: TenantLike, now: Date = new Date()): boolean {
  if (tenant.isPlatformOwner) return false;
  if (!isAccountOpen(tenant)) return false;
  return Boolean(tenant.trialExpiresAt && tenant.trialExpiresAt > now);
}

// الوصول الفعلي في واجهة التاجر = الاشتراك الحقيقي الشغال (شامل السماح) +
// كل حاجة مؤقتًا لو التجربة المجانية لسه شغالة
export function getEffectiveModules(tenant: TenantLike, now: Date = new Date(), graceDays = 0): string[] {
  if (isTrialActive(tenant, now)) return [...ALL_MODULES];
  return getRealActiveModules(tenant, now, graceDays);
}

// مدة الاشتراك بالأيام حسب دورة الفوترة + يوم سماح واحد قبل ما يوقف فعليًا
export function computeExpiryDate(billingCycle: string, from: Date = new Date()): Date {
  const days = billingCycle === "yearly" ? 365 + 1 : 30 + 1;
  return new Date(from.getTime() + days * DAY_MS);
}

// أسماء الخدمات في رسايل السيرفر (نفس أسماء صفحة الأسعار)
export const MODULE_NAMES: Record<(typeof ALL_MODULES)[number], string> = {
  erp: "ERP",
  booking: "Booking system",
  wallet: "Wallet Loyalty",
  whatsapp: "WhatsApp CRM",
  catalog: "Active Menu and order",
  linktree: "Link-in-Bio",
  ai: "AI Studio",
  social: "Social Media & Ads",
  walogin: "API WhatsApp login",
  tickets: "Tickets & Seats",
  properties: "Property Catalog",
  store: "Online Store",
  sms: "SMS Messages",
  website: "Informative Website",
  catering: "Catering & Buffet",
};

// خدمات الشركة واخداها من غير تاريخ انتهاء (أو حساب المنصة): الدفع فيها مش هيضيف حاجة
export function unlimitedModules(tenant: { isPlatformOwner?: boolean; subscribedModules: string[]; moduleExpirations: unknown }, modules: string[]): string[] {
  if (tenant.isPlatformOwner) return [...modules];
  const exp = (tenant.moduleExpirations as Record<string, string> | null) ?? {};
  return modules.filter((m) => tenant.subscribedModules.includes(m) && !exp[m]);
}

// 2026-12-19 (قرار هبة): خدمات "إضافة" لا تُشترى إلا مع خدمتها الأساسية.
// الكاترينج والبوفيه = إضافة على المنيو (catalog). الشرط وقت الشراء فقط:
// الشركات اللي معاها كاترينج من غير منيو النهارده بتفضل شغالة لحد ما اشتراكها يخلص (التجديد بيطلب المنيو).
export const ADDON_OF: Partial<Record<ModuleId, ModuleId>> = { catering: "catalog" };

export function addonProblem(tenant: TenantLike, modules: string[], now: Date = new Date()): { error: string; code: string; module: string; requires: string } | null {
  if (tenant.isPlatformOwner) return null;
  for (const m of modules) {
    const base = ADDON_OF[m as ModuleId];
    if (!base || modules.includes(base) || isModuleActive(tenant, base, now)) continue;
    return {
      error: m === "catering" ? "Catering is an add-on of Digital Menu & Orders. Add the menu too." : `${MODULE_NAMES[m as ModuleId] ?? m} is an add-on of ${MODULE_NAMES[base] ?? base}. Add it too.`,
      code: "ADDON_NEEDS_BASE",
      module: m,
      requires: base,
    };
  }
  return null;
}
