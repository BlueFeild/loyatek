import { prisma } from "../../config/db";
import { computeExpiryDate, normalizeModules } from "../../utils/modules";
import { afterCompanyCreated, createLinkedCompanyInTx, withCompanyDetails, type NewCompanyDetails } from "../tenants/company-creation.service";
import { createNotification } from "../notifications/notifications.service";
import { checkPlatformInvoice } from "./myfatoorah";
import { container } from "../../core/container";
import { grantIncludedAiCredits } from "../ai/ai-subscription";
import { grantIncludedSms } from "../sms/sms-subscription";
import { grantSmsPack } from "../sms/sms-packs";
import { grantAiCreditPack } from "../ai/ai-credit-packs";
import { nextCompanyFeeEnd } from "./company-fee";
import { getPlatformConfig } from "../../utils/platform-config";
import { zeroOnUniqueClash } from "../../utils/prisma-errors";
import { lockTenantForModules } from "../../utils/tenant-lock";
import { notifySuperAdmins } from "../notifications/notifications.service";

// تفعيل طلب اشتراك: بيتنادى أوتوماتيك أول ما الدفع يتأكد من البوابة (SkipCash / MyFatoorah)، أو
// يدويًا من السوبر أدمن (طلبات اتدفعت بره البوابة مثلًا). نفس المنطق للاتنين
export async function activateSubscriptionOrder(orderId: string) {
  const order = await prisma.subscriptionOrder.findUnique({ where: { id: orderId }, include: { tenant: { include: { users: true } } } });
  if (!order) throw new Error("Order not found");
  if (order.status === "CANCELLED") throw new Error("This order was cancelled");
  if (order.status === "ACTIVATED") return { ok: true as const, alreadyActive: true };

  // طلب "شركة إضافية" - الشركة الجديدة بتتعمل هنا بس (بعد الدفع)، مش وقت الطلب
  if (order.orderType === "EXTRA_COMPANY") {
    if (!order.extraCompanyName || !order.extraCompanyIndustry) throw new Error("This order is missing the new company's name/industry");
    const owner = order.tenant.users.find((u: (typeof order.tenant.users)[number]) => u.role === "OWNER" && !u.isLinkedCompany);
    if (!owner) throw new Error("Couldn't find the account owner to link the new company to");
    const modules = normalizeModules(order.selectedModules);
    const plan = modules.includes("ai") || modules.includes("sms") ? await getPlatformConfig() : null;
    // القفل + الشركة + الخدمات + الأرصدة في transaction واحدة (تدقيق PAY-R-02): لو أي خطوة فشلت الطلب
    // يفضل مدفوع ويتعاد تفعيله - مش "مفعّل" من غير شركة. والقفل بيمنع شركتين من طلب واحد
    const createAndActivate = (details: NewCompanyDetails) => prisma.$transaction(
      async (tx) => {
        const claimed = await tx.subscriptionOrder.updateMany({ where: { id: order.id, status: { in: ["PENDING", "PAID"] } }, data: { status: "ACTIVATED" } });
        if (claimed.count === 0) return null;
        const company = await createLinkedCompanyInTx(tx, owner.id, order.extraCompanyName!, order.extraCompanyIndustry!, details);
        const expiry = computeExpiryDate(order.billingCycle).toISOString();
        await tx.tenant.update({
          where: { id: company.id },
          data: {
            // رسوم الشركة مدفوعة لآخر المدة دي، وبعدها بتتجدد مع الخدمات
            isExtraCompany: true,
            companyFeePaidUntil: nextCompanyFeeEnd(null, order.billingCycle),
            ...(modules.length > 0 ? { subscribedModules: modules, moduleExpirations: Object.fromEntries(modules.map((m) => [m, expiry])) } : {}),
          },
        });
        if (plan && modules.includes("ai")) await grantIncludedAiCredits(container.creditLedger, tx, company.id, order.billingCycle, order.id, plan);
        // رصيد رسايل SMS المشمول في الاشتراك (مرة واحدة لكل طلب)
        if (plan && modules.includes("sms")) await grantIncludedSms(tx, company.id, order.billingCycle, order.id, plan.smsMonthlyIncluded);
        return company;
      },
      { timeout: 20_000 }
    );
    const created = await withCompanyDetails(order.extraCompanyName, {}, createAndActivate);
    if (!created) return { ok: true as const, alreadyActive: true };
    const newTenant = created;
    // الشركة اتعملت خلاص بخدماتها - مشكلة هنا (نقاط التجربة) ماتوقفش إشعار صاحب الحساب
    await afterCompanyCreated(newTenant.id).catch((err) => console.warn(`[checkout] extra company ${newTenant.id}: ${(err as Error).message}`));
    await createNotification({ tenantId: order.tenantId, type: "SUBSCRIPTION_ACTIVATED", title: "Your new company is ready", body: `${newTenant.name} has been created and its services are active.`, link: "/dashboard" }).catch(() => {});
    return { ok: true as const, createdTenantId: newTenant.id, createdTenantName: newTenant.name };
  }

  // باقة رسايل SMS: القفل + الرصيد في transaction واحدة (مرة واحدة بس لكل طلب)
  if (order.orderType === "SMS_PACK") {
    const messages = order.smsPackMessages ?? 0;
    const added = await prisma.$transaction(async (tx: any) => {
      const claimed = await tx.subscriptionOrder.updateMany({ where: { id: order.id, status: { in: ["PENDING", "PAID"] } }, data: { status: "ACTIVATED" } });
      if (claimed.count === 0) return null;
      return grantSmsPack(tx, order.tenantId, messages, order.id);
    });
    if (added === null) return { ok: true as const, alreadyActive: true };
    await createNotification({ tenantId: order.tenantId, type: "SUBSCRIPTION_ACTIVATED", title: "Your SMS messages were added", body: `${messages} SMS were added to your balance. Thank you!`, link: "/sms" }).catch(() => {});
    return { ok: true as const, smsAdded: added };
  }

  // باقة نقاط ذكاء اصطناعي: القفل + النقاط في transaction واحدة (مرة واحدة بس لكل طلب)
  if (order.orderType === "AI_CREDITS") {
    const credits = order.aiCreditPackCredits ?? 0;
    const added = await prisma.$transaction(async (tx: any) => {
      const claimed = await tx.subscriptionOrder.updateMany({ where: { id: order.id, status: { in: ["PENDING", "PAID"] } }, data: { status: "ACTIVATED" } });
      if (claimed.count === 0) return null;
      return grantAiCreditPack(container.creditLedger, tx, order.tenantId, credits, order.id);
    });
    if (added === null) return { ok: true as const, alreadyActive: true };
    await createNotification({ tenantId: order.tenantId, type: "SUBSCRIPTION_ACTIVATED", title: "Your AI credits were added", body: `${credits} credits were added to your balance. Thank you!`, link: "/ai-studio" }).catch(() => {});
    return { ok: true as const, creditsAdded: added };
  }

  // طلبات قديمة فيها ads / audit = خدمة السوشيال دلوقتي
  const modules = normalizeModules(order.selectedModules);
  const plan = modules.includes("ai") || modules.includes("sms") ? await getPlatformConfig() : null;
  // القفل + الموديولات + نقاط الذكاء الاصطناعي في transaction واحدة: يا كله يا ولا حاجة،
  // والقفل بيضمن إن النقاط تتضاف مرة واحدة بس حتى لو التفعيل اتنادى مرتين في نفس اللحظة
  const done = await prisma.$transaction(async (tx) => {
    const claimed = await tx.subscriptionOrder.updateMany({ where: { id: order.id, status: { in: ["PENDING", "PAID"] } }, data: { status: "ACTIVATED" } });
    if (claimed.count === 0) return null;
    // خدمات الشركة بتتقري بعد القفل مش قبله (تدقيق PAY-R-01): طلبين للشركة نفسها في نفس اللحظة الاتنين يتحسبوا
    await lockTenantForModules(tx, order.tenantId);
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: order.tenantId }, select: { subscribedModules: true, moduleExpirations: true, companyFeePaidUntil: true } });
    const merged = Array.from(new Set([...tenant.subscribedModules, ...modules]));
    // لو الموديول عنده اشتراك لسه شغال، بنمدّ من تاريخ انتهائه (مفيش ضياع مدة)
    const existingExpirations = (tenant.moduleExpirations as Record<string, string>) ?? {};
    const nextExpirations: Record<string, string> = { ...existingExpirations };
    for (const moduleId of modules) {
      // خدمة شغالة من غير تاريخ انتهاء (السوبر أدمن مديها مفتوحة): الدفع مايحوّلهاش لاشتراك بينتهي (تدقيق N2)
      if (tenant.subscribedModules.includes(moduleId) && !existingExpirations[moduleId]) continue;
      const currentExpiry = existingExpirations[moduleId] ? new Date(existingExpirations[moduleId]) : null;
      const startFrom = currentExpiry && currentExpiry > new Date() ? currentExpiry : new Date();
      nextExpirations[moduleId] = computeExpiryDate(order.billingCycle, startFrom).toISOString();
    }
    // الطلب فيه رسوم الشركة الإضافية → مدفوعة مدة كمان
    const feeUntil = order.companyFeeAmount != null ? { companyFeePaidUntil: nextCompanyFeeEnd(tenant.companyFeePaidUntil, order.billingCycle) } : {};
    await tx.tenant.update({ where: { id: order.tenantId }, data: { subscribedModules: merged, moduleExpirations: nextExpirations, ...feeUntil } });
    if (plan && modules.includes("ai")) await grantIncludedAiCredits(container.creditLedger, tx, order.tenantId, order.billingCycle, order.id, plan);
    // رصيد رسايل SMS المشمول في الاشتراك (مرة واحدة لكل طلب - القفل فوق بيضمن ده)
    if (plan && modules.includes("sms")) await grantIncludedSms(tx, order.tenantId, order.billingCycle, order.id, plan.smsMonthlyIncluded);
    // باقة رسايل اتدفعت مع الاشتراك في نفس الطلب
    if (order.smsPackMessages) await grantSmsPack(tx, order.tenantId, order.smsPackMessages, order.id);
    return { subscribedModules: merged, moduleExpirations: nextExpirations };
  });
  if (!done) return { ok: true as const, alreadyActive: true };
  await createNotification({ tenantId: order.tenantId, type: "SUBSCRIPTION_ACTIVATED", title: "Your services are active", body: `Activated: ${modules.join(", ")}.${order.smsPackMessages ? ` ${order.smsPackMessages} SMS were added to your balance.` : ""} Thank you!`, link: "/dashboard" }).catch(() => {});
  return { ok: true as const, ...done };
}

// العميل دفع طلب اشتراك اتلغى (تدقيق PAY-R-06): الطلب يفضل ملغي (مانفعّلش حاجة اتلغت)، بس رقم الدفعة
// بيتسجّل عليه والسوبر أدمن بيتبلّغ مرة واحدة بس (القفل = رقم الدفعة كان فاضي) عشان يفعّل بإيده أو يرجّع الفلوس
export const PAID_AFTER_CANCEL = "paid, but this order was cancelled - activate it with a new order or refund the customer";
async function recordPaidAfterCancel(
  order: { id: string; tenantId: string; amount: unknown; currency: string },
  empty: { myFatoorahPaymentId: null } | { skipcashVisaId: null },
  ref: { myFatoorahPaymentId: string } | { skipcashVisaId: string }
) {
  const claimed = await zeroOnUniqueClash(prisma.subscriptionOrder.updateMany({ where: { id: order.id, status: "CANCELLED", ...empty }, data: ref }));
  if (claimed.count === 0) return;
  await tellPaidAfterCancel(order);
}

async function tellPaidAfterCancel(order: { id: string; tenantId: string; amount: unknown; currency: string }) {
  const company = await prisma.tenant.findUnique({ where: { id: order.tenantId }, select: { name: true } });
  console.warn(`[checkout] order ${order.id} was paid after it was cancelled`);
  await notifySuperAdmins({
    type: "SUBSCRIPTION_ACTIVATED",
    title: "Payment received for a cancelled order",
    body: `${company?.name ?? "A company"} paid ${Number(order.amount)} ${order.currency} for order ${order.id.slice(0, 8)}, which was already cancelled. Please activate their services or refund them.`,
    link: "/super-admin?tab=payments",
  });
}

// التفعيل لوحده للطلبات الجديدة بس (تدقيق N2): طلب مدفوع من شهور ممكن يكون اتحل بإيد السوبر أدمن أو اترجعت فلوسه.
// الأقدم بيفضل PAID والسوبر أدمن بيتبلّغ (jobs/payment-sync.ts) ويفعّله بإيده من "Check payment" أو "Activate"
export const AUTO_ACTIVATE_DAYS = 30;
export const autoActivateSince = (now = Date.now()) => new Date(now - AUTO_ACTIVATE_DAYS * 86400_000);
export const TOO_OLD_TO_ACTIVATE = `paid, but the order is older than ${AUTO_ACTIVATE_DAYS} days - a super admin has to activate it`;

// الطلب بقى PAID: نفعّله. justPaid = إحنا اللي سجّلنا الدفع دلوقتي
export async function activatePaidOrder(order: { id: string; tenantId: string; amount: unknown; currency: string; createdAt: Date }, justPaid: boolean, manual = false): Promise<{ status: string; gateway?: string }> {
  if (!manual && order.createdAt < autoActivateSince()) return { status: "PAID", gateway: TOO_OLD_TO_ACTIVATE };
  const failed = await activateSubscriptionOrder(order.id).then(() => null, (err: Error) => err);
  const now = await prisma.subscriptionOrder.findUnique({ where: { id: order.id }, select: { status: true } });
  // السوبر أدمن لغى الطلب بين تسجيل الدفع والتفعيل (تدقيق N8): الفلوس وصلت ولازم يعرف
  if (now?.status === "CANCELLED") {
    if (justPaid) await tellPaidAfterCancel(order);
    return { status: "CANCELLED", gateway: PAID_AFTER_CANCEL };
  }
  if (failed) throw failed;
  return { status: now?.status ?? "ACTIVATED" };
}

// بنسأل MyFatoorah عن فاتورة الطلب نفسها (برقمها)، ولو اتدفعت: PAID + تفعيل على
// طول. ده اللي بيشتغل لوحده كل دقيقتين (jobs/payment-sync.ts) ومن زرار
// "Check payment" في السوبر أدمن - من غير ما يعتمد إن العميل رجع للموقع
// manual = السوبر أدمن داس "Check payment" بنفسه: بيفعّل مهما كان عمر الطلب
export async function syncOrderPayment(orderId: string, opts: { manual?: boolean } = {}): Promise<{ status: string; gateway: string }> {
  const order = await prisma.subscriptionOrder.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("Order not found");
  if (order.paymentProvider === "SKIPCASH") return syncSkipCashOrder(order, opts.manual);
  if (!order.myFatoorahInvoiceId) return { status: order.status, gateway: "no MyFatoorah invoice on this order" };
  if (order.status === "ACTIVATED") return { status: order.status, gateway: "already handled" };
  const check = await checkPlatformInvoice(order.myFatoorahInvoiceId);
  if (check.error && !check.status) return { status: order.status, gateway: check.error };
  // الرد لازم يكون عن نفس الفاتورة
  if (check.invoiceId && check.invoiceId !== String(order.myFatoorahInvoiceId)) return { status: order.status, gateway: "MyFatoorah answered about a different invoice" };
  if (!check.paid) return { status: order.status, gateway: check.status || "unknown" };
  if (order.status === "CANCELLED") {
    await recordPaidAfterCancel(order, { myFatoorahPaymentId: null }, { myFatoorahPaymentId: check.paymentId ?? `invoice-${order.myFatoorahInvoiceId}` });
    return { status: order.status, gateway: PAID_AFTER_CANCEL };
  }
  let justPaid = false;
  if (order.status === "PENDING") {
    // رقم الدفعة unique (تدقيق PAY-01): لو اتستخدم لطلب تاني مانفعّلش
    const claimed = await zeroOnUniqueClash(
      prisma.subscriptionOrder.updateMany({
        where: { id: order.id, status: "PENDING" },
        data: { status: "PAID", ...(check.paymentId ? { myFatoorahPaymentId: check.paymentId } : {}) },
      })
    );
    justPaid = claimed.count === 1;
    if (claimed.count === 0) {
      const now = await prisma.subscriptionOrder.findUnique({ where: { id: order.id }, select: { status: true } });
      if (now?.status !== "PAID") return { status: now?.status ?? order.status, gateway: "payment already used for another order" };
    }
  }
  const r = await activatePaidOrder(order, justPaid, opts.manual);
  return { status: r.status, gateway: r.gateway ?? check.status };
}

// SkipCash: بنسأل SkipCash عن دفعة الطلب نفسه (رقمها متخزن عندنا) - المبلغ والعملة ورقم الطلب لازم يطابقوا.
// الطلب ده بيتنادى من رجوع العميل، والـ webhook، والـ sync كل دقيقتين، وزرار "Check payment" - التفعيل مرة واحدة بس
async function syncSkipCashOrder(order: NonNullable<Awaited<ReturnType<typeof prisma.subscriptionOrder.findUnique>>>, manual?: boolean) {
  if (!order.skipcashPaymentId) return { status: order.status, gateway: "no SkipCash payment on this order" };
  if (order.status === "ACTIVATED") return { status: order.status, gateway: "already handled" };
  const skipcash = container.skipcash;
  if (!skipcash.platformReady()) return { status: order.status, gateway: skipcash.platformProblem() ?? "SkipCash is not set up on the server" };
  const check = await skipcash.check(skipcash.platformCredentials(), { paymentId: order.skipcashPaymentId, amountQar: Number(order.amount), reference: order.id });
  if (!check.ok) return { status: order.status, gateway: check.error };
  const label = SKIPCASH_STATUS_LABELS[check.payment.statusId] ?? `status ${check.payment.statusId}`;
  if (check.problem) {
    console.warn(`[checkout] SkipCash order ${order.id} not activated: ${check.problem}`);
    return { status: order.status, gateway: check.problem };
  }
  if (!check.paid) return { status: order.status, gateway: label };
  // العميل اختار يحفظ بطاقته في صفحة SkipCash - من غير ما نأخّر التفعيل
  void container.savedCards.capture(order.tenantId, check.payment.tokenId).catch((err) => console.warn(`[checkout] saving the card of order ${order.id} failed: ${(err as Error).message}`));
  if (order.status === "CANCELLED") {
    await recordPaidAfterCancel(order, { skipcashVisaId: null }, { skipcashVisaId: check.payment.visaId || "paid" });
    return { status: order.status, gateway: PAID_AFTER_CANCEL };
  }
  let justPaid = false;
  if (order.status === "PENDING") {
    const claimed = await prisma.subscriptionOrder.updateMany({ where: { id: order.id, status: "PENDING" }, data: { status: "PAID", skipcashVisaId: check.payment.visaId || "paid" } });
    justPaid = claimed.count === 1;
  }
  const r = await activatePaidOrder(order, justPaid, manual);
  return { status: r.status, gateway: r.gateway ?? label };
}

const SKIPCASH_STATUS_LABELS: Record<number, string> = {
  0: "new (not paid yet)",
  1: "pending",
  2: "paid",
  3: "canceled",
  4: "failed",
  5: "rejected",
  6: "refunded",
  7: "pending refund",
  8: "refund failed",
  12: "customer is on the payment page",
};
