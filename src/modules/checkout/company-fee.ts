import { computeExpiryDate } from "../../utils/modules";

// رسوم الشركة الإضافية بتتدفع مع كل تجديد (قرار هبة 2026-12-13). كل خدمة ليها ميعاد تجديد
// لوحدها، فالرسوم بتتحسب مرة واحدة للمدة مهما التاجر جدد الخدمات في طلبات منفصلة
const DAY = 24 * 60 * 60 * 1000;

export interface CompanyFeeTenant {
  isExtraCompany?: boolean;
  isPlatformOwner?: boolean;
  companyFeePaidUntil?: Date | null;
  moduleExpirations?: unknown;
}

export function companyFeeDue(tenant: CompanyFeeTenant, modules: string[], billingCycle: string, now = new Date()): boolean {
  if (!tenant.isExtraCompany || tenant.isPlatformOwner) return false;
  const paidUntil = tenant.companyFeePaidUntil ? new Date(tenant.companyFeePaidUntil) : null;
  if (!paidUntil || paidUntil <= now) return true;
  const exp = (tenant.moduleExpirations as Record<string, string> | null) ?? {};
  return modules.some((m) => {
    const cur = exp[m] ? new Date(exp[m]) : null;
    const renewal = cur !== null && cur > now;
    const end = computeExpiryDate(billingCycle, renewal ? cur : now).getTime();
    // تجديد خدمة شغالة لمدة أطول من المدفوع، أو خدمة جديدة لمدة أطول بكتير (سنوي)
    return end > paidUntil.getTime() + (renewal ? 2 * DAY : 32 * DAY);
  });
}

export function nextCompanyFeeEnd(paidUntil: Date | null | undefined, billingCycle: string, now = new Date()): Date {
  return computeExpiryDate(billingCycle, paidUntil && new Date(paidUntil) > now ? new Date(paidUntil) : now);
}
