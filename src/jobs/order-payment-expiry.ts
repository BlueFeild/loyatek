import { container } from "../core/container";
import { settleUnpaidMenuOrders } from "../modules/catalog/catalog.service";
import { isShuttingDown, trackWork } from "../utils/shutdown";

// كل 5 دقايق: طلبات المنيو/الكاترينج والتذاكر المستنية دفع بالكارت (SkipCash / MyFatoorah). بنسأل البوابة:
// مدفوعة = تتأكد (حتى لو العميل قفل الصفحة)، ومش مدفوعة بعد المهلة (ORDER_PAYMENT_HOLD_MINUTES، 60 دقيقة - نفس قاعدة
// الحجز والمتجر) = تتلغي والكراسي وكود الخصم يرجعوا. البوابة مارديتش = مانلغيش. التحويل واللينك والكاش مابيتلمسوش.
// DISABLE_ORDER_PAYMENT_EXPIRY=1 يقفله، ORDER_PAYMENT_EXPIRY_INTERVAL_MS يغيّر الفترة
let timer: NodeJS.Timeout | null = null;

export async function runOrderPaymentExpiry(now = new Date(), holdMinutes = Number(process.env.ORDER_PAYMENT_HOLD_MINUTES) || 60) {
  // فشل واحدة مايوقفش التانية
  const fail = (what: string) => (err: unknown) => {
    console.warn(`[order-payments] ${what} run failed: ${(err as Error)?.message}`);
    return { expired: 0, paid: 0 };
  };
  const menu = await settleUnpaidMenuOrders(now, holdMinutes).catch(fail("menu"));
  const tickets = await container.seats.settleUnpaidOrders(now, holdMinutes).catch(fail("tickets"));
  return { menu, tickets };
}

export function startOrderPaymentExpiryScheduler(intervalMs = 5 * 60 * 1000) {
  if (timer || process.env.DISABLE_ORDER_PAYMENT_EXPIRY === "1") return;
  let busy = false;
  const tick = () => {
    if (isShuttingDown() || busy) return;
    busy = true;
    trackWork(runOrderPaymentExpiry())
      .then(({ menu, tickets }) => {
        if (menu.expired || menu.paid || tickets.expired || tickets.paid)
          console.log(`[order-payments] menu: ${menu.expired} unpaid cancelled, ${menu.paid} found paid; tickets: ${tickets.expired} unpaid cancelled, ${tickets.paid} found paid`);
      })
      .catch((err) => console.warn(`[order-payments] run failed: ${(err as Error)?.message}`))
      .finally(() => {
        busy = false;
      });
  };
  setTimeout(tick, 60 * 1000).unref();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}
