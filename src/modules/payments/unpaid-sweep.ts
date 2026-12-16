import { randomUUID } from "crypto";
import { verifyTenantGatewayPayment } from "../checkout/myfatoorah";
import { createNotificationOnce } from "../notifications/notifications.service";
import { isShuttingDown } from "../../utils/shutdown";

// أدوات مشتركة للـ jobs اللي بتراجع الحجوزات/الطلبات المستنية دفع أونلاين (حجوزات، متجر، منيو، تذاكر)

export const AUTO_GATEWAYS = ["MYFATOORAH", "SKIPCASH"];

// كل الصفوف صفحة صفحة بترتيب الـ id (تدقيق PAY-R-03): قبل كده كنا بناخد أقدم 50 بس، ولو الـ 50 دول بوابتهم
// مابتردش كانوا بيسدوا الدور على كل الشركات للأبد. صف فشل مايوقفش اللي بعده.
// كل دورة بتبدأ من مكان عشوائي وتلف للأول: لو بوابة شركة بتعلّق على كام صف، مايبقوش هم الأول كل مرة
// ويمنعوا السؤال عن طلب مدفوع بعدهم (مراجعة R1)
export async function forEachPage<T extends { id: string }>(fetch: (afterId: string) => Promise<T[]>, handle: (row: T) => Promise<void>, label = "payments", start: string = randomUUID()): Promise<void> {
  let after = start;
  let wrapped = false;
  for (;;) {
    const rows = await fetch(after);
    if (!rows.length) {
      if (wrapped || !start) return;
      wrapped = true;
      after = "";
      continue;
    }
    for (const r of rows) {
      if (wrapped && r.id > start) return;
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
//  silent = عدّاد الدورة دي: بوابة شركة مارديتش خالص (مهلة / شبكة) 3 مرات ورا بعض = واقعة، بنعدّي باقي
//  طلبات الشركة للدورة الجاية بدل ما الشركات التانية تستنى (تدقيق N9). أي رد HTTP مهما كان بطيء = ردّت (R1)
//  tell = false: طلب ملغي أصلًا - مش محتاجين نزعج التاجر إننا ماعرفناش نسأل
const MAX_SILENT = 3;
export async function askGateway(o: WaitingPayment, now = new Date(), silent: Map<string, number> = new Map(), tell = true): Promise<"paid" | "unpaid" | "unknown"> {
  // صفحة الدفع مااتفتحتش أصلًا = مفيش دفعة ممكن تكون اتدفعت
  if (!o.myFatoorahInvoiceId) return "unpaid";
  const key = `${o.tenantId}:${o.paymentMethodType}`;
  if ((silent.get(key) ?? 0) >= MAX_SILENT) return "unknown";
  const check = await verifyTenantGatewayPayment(o.tenantId, { paymentMethodType: o.paymentMethodType, invoiceId: o.myFatoorahInvoiceId }).catch(() => null);
  if (check && !check.unreachable) {
    silent.delete(key);
    return check.paid ? "paid" : "unpaid";
  }
  if (check?.noAnswer) silent.set(key, (silent.get(key) ?? 0) + 1);
  else silent.delete(key);
  if (!tell) return "unknown";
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

// طلب اتلغى (المهلة خلصت أو التاجر لغاه) والعميل ممكن يكون دفع بعدها من صفحة الدفع اللي كانت مفتوحة (تدقيق N4):
// MyFatoorah مالهاش webhook عندنا، فبنسأل عن الملغي لمدة 3 أيام من الطلب. أول 6 ساعات كل دورة، وبعدها مرة في الساعة
// (عشان مانسألش البوابة مئات المرات عن كل طلب). مدفوع → confirm بتسجّل الفلوس وتبلّغ التاجر مرة واحدة
const RECHECK_HOURS = 3 * 24;
const EVERY_RUN_HOURS = 6;
const lastFullRecheck = new Map<string, number>();
export async function recheckCancelled<T extends WaitingPayment & { id: string }>(
  label: string,
  now: Date,
  fetch: (since: Date, afterId: string) => Promise<T[]>,
  confirm: (row: T) => Promise<unknown>
): Promise<void> {
  // عدّاد لوحده: طلبات مستنية بتعلّق ماتمنعش السؤال عن الملغية (R1)
  const silent = new Map<string, number>();
  const full = Math.abs(now.getTime() - (lastFullRecheck.get(label) ?? 0)) >= 3600_000;
  if (full) lastFullRecheck.set(label, now.getTime());
  const since = new Date(now.getTime() - (full ? RECHECK_HOURS : EVERY_RUN_HOURS) * 3600_000);
  await forEachPage(
    (afterId) => fetch(since, afterId),
    async (o) => {
      if ((await askGateway(o, now, silent, false)) === "paid") await confirm(o);
    },
    label
  );
}
