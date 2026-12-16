import { verifyTenantGatewayPayment } from "../checkout/myfatoorah";
import { createNotificationOnce } from "../notifications/notifications.service";
import { isShuttingDown } from "../../utils/shutdown";

// أدوات مشتركة للـ jobs اللي بتراجع الحجوزات/الطلبات المستنية دفع أونلاين (حجوزات، متجر، منيو، تذاكر)

export const AUTO_GATEWAYS = ["MYFATOORAH", "SKIPCASH"];

// كل الصفوف صفحة صفحة بترتيب الـ id (تدقيق PAY-R-03): قبل كده كنا بناخد أقدم 50 بس، ولو الـ 50 دول بوابتهم
// مابتردش كانوا بيسدوا الدور على كل الشركات للأبد. صف فشل مايوقفش اللي بعده
export async function forEachPage<T extends { id: string }>(fetch: (afterId: string) => Promise<T[]>, handle: (row: T) => Promise<void>, label = "payments"): Promise<void> {
  let after = "";
  for (;;) {
    const rows = await fetch(after);
    if (!rows.length) return;
    for (const r of rows) {
      if (isShuttingDown()) return;
      try {
        await handle(r);
      } catch (err) {
        console.warn(`[${label}] ${r.id}: ${(err as Error)?.message}`);
      }
    }
    after = rows[rows.length - 1].id;
  }
}

interface WaitingPayment {
  tenantId: string;
  paymentMethodType: string | null;
  myFatoorahInvoiceId: string | null;
  createdAt: Date;
}

// بعد كام من غير رد نبلّغ التاجر (البوابة ممكن تقع شوية - ده مش محتاج إزعاج)
const TELL_AFTER_MS = 3 * 3600_000;

// اتدفع؟ "unknown" = البوابة مارديتش أو مفاتيح التاجر اتشالت → مانلغيش حاجة ممكن تكون مدفوعة، والتاجر
// بيتبلّغ (مرة كل أسبوع مش كل دورة) يراجعها بنفسه
export async function askGateway(o: WaitingPayment, now = new Date()): Promise<"paid" | "unpaid" | "unknown"> {
  // صفحة الدفع مااتفتحتش أصلًا = مفيش دفعة ممكن تكون اتدفعت
  if (!o.myFatoorahInvoiceId) return "unpaid";
  const check = await verifyTenantGatewayPayment(o.tenantId, { paymentMethodType: o.paymentMethodType, invoiceId: o.myFatoorahInvoiceId }).catch(() => null);
  if (check && !check.unreachable) return check.paid ? "paid" : "unpaid";
  if (check?.noKeys || now.getTime() - o.createdAt.getTime() > TELL_AFTER_MS) {
    const gateway = o.paymentMethodType === "SKIPCASH" ? "SkipCash" : "MyFatoorah";
    await createNotificationOnce({
      tenantId: o.tenantId,
      type: "BOOKING_CONFIRMED",
      title: "Some online payments can't be checked",
      body: `We couldn't ask ${gateway} whether some customers paid (your payment keys were removed or changed, or ${gateway} isn't answering). We kept their bookings and orders. Please reconnect ${gateway} in your payment settings, or check your ${gateway} account and then update each booking or order yourself.`,
      link: "/dashboard",
    });
  }
  return "unknown";
}
