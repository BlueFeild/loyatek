import { prisma } from "../../config/db";
import { AppError } from "../../core/errors";
import { container } from "../../core/container";
import { isModuleLive } from "../../utils/platform-config";
import { WaLoginService } from "./wa-login.service";

// الصفحات العامة اللي التاجر يقدر يطلب فيها كود الواتساب قبل ما العميل يكمّل
export const WA_LOGIN_PAGES = ["booking", "menu", "store", "tickets", "wallet", "properties", "catering"] as const;
export type WaLoginPage = (typeof WA_LOGIN_PAGES)[number];

// كل صفحة تبع أنهي خدمة (لو الشركة مش مشتركة فيها السويتش بيتقفل)
export const PAGE_MODULE: Record<WaLoginPage, string> = {
  booking: "booking",
  menu: "catalog",
  store: "store",
  tickets: "tickets",
  wallet: "wallet",
  catering: "catering",
  properties: "properties",
};

export function cleanPages(list: unknown): WaLoginPage[] {
  if (!Array.isArray(list)) return [];
  return WA_LOGIN_PAGES.filter((p) => list.includes(p));
}

// القايمة الحالية (requireOnBooking القديم بيتحسب "booking" كمان)
export async function requiredPages(tenantId: string): Promise<WaLoginPage[]> {
  const row = await prisma.waLoginSettings.findUnique({ where: { tenantId }, select: { requirePages: true, requireOnBooking: true } });
  const pages = cleanPages(row?.requirePages ?? []);
  if (row?.requireOnBooking && !pages.includes("booking")) pages.unshift("booking");
  return pages;
}

// حفظ القايمة + مزامنة requireOnBooking (عشان الفرونت القديم يفضل شغال)
export async function saveRequiredPages(tenantId: string, pages: WaLoginPage[]) {
  const clean = cleanPages(pages);
  const requireOnBooking = clean.includes("booking");
  await prisma.waLoginSettings.upsert({
    where: { tenantId },
    create: { tenantId, requirePages: clean, requireOnBooking },
    update: { requirePages: clean, requireOnBooking },
  });
  return clean;
}

// الفرونت القديم بعت requireOnBooking بس → نزامن القايمة
export async function syncBookingFlag(tenantId: string, requireOnBooking: boolean) {
  const pages = (await requiredPages(tenantId)).filter((p) => p !== "booking");
  await saveRequiredPages(tenantId, requireOnBooking ? ["booking", ...pages] : pages);
}

type LiveTenant = Parameters<typeof isModuleLive>[0] & { id: string };

// الصفحة دي محتاجة كود؟ (الخدمة شغالة فعلًا + التاجر مشغّلها + الصفحة في القايمة)
export async function needsWaLogin(tenant: LiveTenant, page: WaLoginPage): Promise<boolean> {
  if (!(await isModuleLive(tenant, "walogin"))) return false;
  const s = await container.waLoginStore.settings(tenant.id);
  if (!s.enabled) return false;
  return (await requiredPages(tenant.id)).includes(page);
}

export async function needsWaLoginBySlug(slug: string, page: WaLoginPage): Promise<boolean> {
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  return tenant ? needsWaLogin(tenant, page) : false;
}

// لازم توكن سليم لنفس الشركة ونفس الرقم، غير كده 401 WA_LOGIN_REQUIRED
export async function assertWaLogin(tenant: LiveTenant, page: WaLoginPage, token: unknown, phone: string) {
  if (!(await needsWaLogin(tenant, page))) return;
  const verified = container.waLogin.readToken(tenant.id, typeof token === "string" ? token : undefined);
  if (!verified || !WaLoginService.samePhone(verified, phone)) {
    throw new AppError(401, "WA_LOGIN_REQUIRED", "Please confirm your WhatsApp number with the code first.");
  }
}

export async function assertWaLoginBySlug(slug: string, page: WaLoginPage, token: unknown, phone: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (tenant) await assertWaLogin(tenant, page, token, phone);
}
