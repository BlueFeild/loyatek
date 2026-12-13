import { prisma } from "../../config/db";
import { computeExpiryDate, normalizeModules } from "../../utils/modules";
import { createLinkedCompany } from "../tenants/company-creation.service";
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
    // نقفل الطلب الأول (ACTIVATED) عشان طلبين في نفس اللحظة مايعملوش شركتين
    const claimed = await prisma.subscriptionOrder.updateMany({ where: { id: order.id, status: { in: ["PENDING", "PAID"] } }, data: { status: "ACTIVATED" } });
    if (claimed.count === 0) return { ok: true as const, alreadyActive: true };
    const newTenant = await createLinkedCompany(owner.id, order.extraCompanyName, order.extraCompanyIndustry);
    // رسوم الشركة مدفوعة لآخر المدة دي، وبعدها بتتجدد مع الخدمات
    await prisma.tenant.update({ where: { id: newTenant.id }, data: { isExtraCompany: true, companyFeePaidUntil: nextCompanyFeeEnd(null, order.billingCycle) } });
    order.selectedModules = normalizeModules(order.selectedModules);
    if (order.selectedModules.length > 0) {
      const expiry = computeExpiryDate(order.billingCycle).toISOString();
      const plan = order.selectedModules.includes("ai") ? await getPlatformConfig() : null;
      // الموديولات ونقاط الذكاء الاصطناعي مع بعض (transaction واحدة)
      await prisma.$transaction(async (tx: any) => {
        await tx.tenant.update({
          where: { id: newTenant.id },
          data: { subscribedModules: order.selectedModules, moduleExpirations: Object.fromEntries(order.selectedModules.map((m: string) => [m, expiry])) },
        });
        if (plan) await grantIncludedAiCredits(container.creditLedger, tx, newTenant.id, order.billingCycle, order.id, plan);
        // رصيد رسايل SMS المشمول في الاشتراك (مرة واحدة لكل طلب)
        if (order.selectedModules.includes("sms")) await grantIncludedSms(tx, newTenant.id, order.billingCycle, order.id, (await getPlatformConfig()).smsMonthlyIncluded);
      });
    }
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

  const tenant = order.tenant;
  // طلبات قديمة فيها ads / audit = خدمة السوشيال دلوقتي
  order.selectedModules = normalizeModules(order.selectedModules);
  const merged = Array.from(new Set([...tenant.subscribedModules, ...order.selectedModules]));
  // لو الموديول عنده اشتراك لسه شغال، بنمدّ من تاريخ انتهائه (مفيش ضياع مدة)
  const existingExpirations = (tenant.moduleExpirations as Record<string, string>) ?? {};
  const nextExpirations: Record<string, string> = { ...existingExpirations };
  for (const moduleId of order.selectedModules) {
    const currentExpiry = existingExpirations[moduleId] ? new Date(existingExpirations[moduleId]) : null;
    const startFrom = currentExpiry && currentExpiry > new Date() ? currentExpiry : new Date();
    nextExpirations[moduleId] = computeExpiryDate(order.billingCycle, startFrom).toISOString();
  }
  const plan = order.selectedModules.includes("ai") ? await getPlatformConfig() : null;
  // الطلب فيه رسوم الشركة الإضافية → مدفوعة مدة كمان
  const feeUntil = order.companyFeeAmount != null ? { companyFeePaidUntil: nextCompanyFeeEnd(tenant.companyFeePaidUntil, order.billingCycle) } : {};
  // القفل + الموديولات + نقاط الذكاء الاصطناعي في transaction واحدة: يا كله يا ولا حاجة،
  // والقفل بيضمن إن النقاط تتضاف مرة واحدة بس حتى لو التفعيل اتنادى مرتين في نفس اللحظة
  const done = await prisma.$transaction(async (tx: any) => {
    const claimed = await tx.subscriptionOrder.updateMany({ where: { id: order.id, status: { in: ["PENDING", "PAID"] } }, data: { status: "ACTIVATED" } });
    if (claimed.count === 0) return false;
    await tx.tenant.update({ where: { id: tenant.id }, data: { subscribedModules: merged, moduleExpirations: nextExpirations, ...feeUntil } });
    if (plan) await grantIncludedAiCredits(container.creditLedger, tx, tenant.id, order.billingCycle, order.id, plan);
    // رصيد رسايل SMS المشمول في الاشتراك (مرة واحدة لكل طلب - القفل فوق بيضمن ده)
    if (order.selectedModules.includes("sms")) await grantIncludedSms(tx, tenant.id, order.billingCycle, order.id, (await getPlatformConfig()).smsMonthlyIncluded);
    return true;
  });
  if (!done) return { ok: true as const, alreadyActive: true };
  await createNotification({ tenantId: tenant.id, type: "SUBSCRIPTION_ACTIVATED", title: "Your services are active", body: `Activated: ${order.selectedModules.join(", ")}. Thank you!`, link: "/dashboard" }).catch(() => {});
  return { ok: true as const, subscribedModules: merged, moduleExpirations: nextExpirations };
}

// بنسأل MyFatoorah عن فاتورة الطلب نفسها (برقمها)، ولو اتدفعت: PAID + تفعيل على
// طول. ده اللي بيشتغل لوحده كل دقيقتين (jobs/payment-sync.ts) ومن زرار
// "Check payment" في السوبر أدمن - من غير ما يعتمد إن العميل رجع للموقع
export async function syncOrderPayment(orderId: string) {
  const order = await prisma.subscriptionOrder.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("Order not found");
  if (order.paymentProvider === "SKIPCASH") return syncSkipCashOrder(order);
  if (!order.myFatoorahInvoiceId) return { status: order.status, gateway: "no MyFatoorah invoice on this order" };
  if (order.status !== "PENDING" && order.status !== "PAID") return { status: order.status, gateway: "already handled" };
  const check = await checkPlatformInvoice(order.myFatoorahInvoiceId);
  if (check.error && !check.status) return { status: order.status, gateway: check.error };
  // الرد لازم يكون عن نفس الفاتورة
  if (check.invoiceId && check.invoiceId !== String(order.myFatoorahInvoiceId)) return { status: order.status, gateway: "MyFatoorah answered about a different invoice" };
  if (!check.paid) return { status: order.status, gateway: check.status || "unknown" };
  if (order.status === "PENDING") {
    // رقم الدفعة unique (تدقيق PAY-01): لو اتستخدم لطلب تاني مانفعّلش
    const claimed = await zeroOnUniqueClash(
      prisma.subscriptionOrder.updateMany({
        where: { id: order.id, status: "PENDING" },
        data: { status: "PAID", ...(check.paymentId ? { myFatoorahPaymentId: check.paymentId } : {}) },
      })
    );
    if (claimed.count === 0) {
      const now = await prisma.subscriptionOrder.findUnique({ where: { id: order.id }, select: { status: true } });
      if (now?.status !== "PAID") return { status: now?.status ?? order.status, gateway: "payment already used for another order" };
    }
  }
  await activateSubscriptionOrder(order.id);
  return { status: "ACTIVATED", gateway: check.status };
}

// SkipCash: بنسأل SkipCash عن دفعة الطلب نفسه (رقمها متخزن عندنا) - المبلغ والعملة ورقم الطلب لازم يطابقوا.
// الطلب ده بيتنادى من رجوع العميل، والـ webhook، والـ sync كل دقيقتين، وزرار "Check payment" - التفعيل مرة واحدة بس
async function syncSkipCashOrder(order: NonNullable<Awaited<ReturnType<typeof prisma.subscriptionOrder.findUnique>>>) {
  if (!order.skipcashPaymentId) return { status: order.status, gateway: "no SkipCash payment on this order" };
  if (order.status !== "PENDING" && order.status !== "PAID") return { status: order.status, gateway: "already handled" };
  const skipcash = container.skipcash;
  if (!skipcash.platformReady()) return { status: order.status, gateway: "SkipCash is not set up on the server" };
  const check = await skipcash.check(skipcash.platformCredentials(), { paymentId: order.skipcashPaymentId, amountQar: Number(order.amount), reference: order.id });
  if (!check.ok) return { status: order.status, gateway: check.error };
  const label = SKIPCASH_STATUS_LABELS[check.payment.statusId] ?? `status ${check.payment.statusId}`;
  if (check.problem) {
    console.warn(`[checkout] SkipCash order ${order.id} not activated: ${check.problem}`);
    return { status: order.status, gateway: check.problem };
  }
  if (!check.paid) return { status: order.status, gateway: label };
  if (order.status === "PENDING") {
    await prisma.subscriptionOrder.updateMany({ where: { id: order.id, status: "PENDING" }, data: { status: "PAID", skipcashVisaId: check.payment.visaId } });
  }
  await activateSubscriptionOrder(order.id);
  return { status: "ACTIVATED", gateway: label };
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
