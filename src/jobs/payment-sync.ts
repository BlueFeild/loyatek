import type { Prisma } from "@prisma/client";
import { prisma } from "../config/db";
import { forEachPage } from "../modules/payments/unpaid-sweep";
import { syncOrderPayment } from "../modules/checkout/order-activation";
import { isShuttingDown } from "../utils/shutdown";

// كل دقيقتين: أي طلب اشتراك لسه PENDING/PAID وليه دفعة SkipCash أو فاتورة MyFatoorah (آخر 3
// أيام) بنسأل عنه MyFatoorah - لو اتدفع بيتفعّل. كده الخدمة بتتفعّل حتى لو
// العميل قفل الصفحة بعد الدفع ومرجعش للموقع. DISABLE_PAYMENT_SYNC=1 يوقفه
let timer: NodeJS.Timeout | null = null;

export async function runPaymentSync() {
  const since = new Date(Date.now() - 3 * 86400000);
  const hasPayment = { OR: [{ myFatoorahInvoiceId: { not: null } }, { skipcashPaymentId: { not: null } }] };
  let checked = 0;
  let activated = 0;
  const run = (where: Prisma.SubscriptionOrderWhereInput) =>
    forEachPage(
      (afterId) => prisma.subscriptionOrder.findMany({ where: { AND: [where, hasPayment], id: { gt: afterId } }, select: { id: true }, orderBy: { id: "asc" }, take: 50 }),
      async (o) => {
        checked++;
        const r = await syncOrderPayment(o.id);
        if (r.status === "ACTIVATED") activated++;
      },
      "payment-sync"
    );
  // المدفوع ومااتفعّلش الأول ومن غير حد للعمر (فلوس وصلت فعلًا)، وبعده المستني دفع آخر 3 أيام - كلهم مش أول 50 بس (تدقيق PAY-R-07)
  await run({ status: "PAID" });
  await run({ status: "PENDING", createdAt: { gte: since } });
  // اتلغى وممكن يكون اتدفع بعدها (تدقيق PAY-R-06): بيتسجّل مرة واحدة والسوبر أدمن بيتبلّغ
  await run({
    status: "CANCELLED",
    createdAt: { gte: since },
    OR: [
      { paymentProvider: "SKIPCASH", skipcashVisaId: null },
      { paymentProvider: { not: "SKIPCASH" }, myFatoorahPaymentId: null },
    ],
  });
  return { checked, activated };
}

export function startPaymentSyncScheduler(intervalMs = 2 * 60 * 1000) {
  if (timer || process.env.DISABLE_PAYMENT_SYNC === "1") return;
  let busy = false;
  const tick = () => {
    if (isShuttingDown() || busy) return;
    busy = true;
    runPaymentSync()
      .then((r) => {
        if (r.activated) console.log(`[payment-sync] activated ${r.activated} paid order(s)`);
      })
      .catch((err) => console.warn(`[payment-sync] run failed: ${(err as Error)?.message}`))
      .finally(() => {
        busy = false;
      });
  };
  setTimeout(tick, 20 * 1000).unref();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}
