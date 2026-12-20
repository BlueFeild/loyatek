import { storeService } from "../modules/store/store.routes";
import { isShuttingDown, trackWork } from "../utils/shutdown";

// كل 5 دقايق: طلبات المتجر اللي اندفعت بالكارت وماخلصتش في المهلة (STORE_PAYMENT_HOLD_MINUTES، 60 دقيقة)
// بتتلغي والمخزون يرجع. DISABLE_STORE_PAYMENT_EXPIRY=1 يقفله، STORE_PAYMENT_EXPIRY_INTERVAL_MS يغيّر الفترة
let timer: NodeJS.Timeout | null = null;

export function startStorePaymentExpiryScheduler(intervalMs = 5 * 60 * 1000) {
  if (timer || process.env.DISABLE_STORE_PAYMENT_EXPIRY === "1") return;
  let busy = false;
  const tick = () => {
    if (isShuttingDown() || busy) return;
    busy = true;
    trackWork(storeService.expireUnpaidOrders())
      .then((r) => {
        if (r.expired || r.paid) console.log(`[store-payments] ${r.expired} unpaid orders cancelled, ${r.paid} found paid`);
      })
      .catch((err) => console.warn(`[store-payments] expiry run failed: ${(err as Error)?.message}`))
      .then(() => storeService.cleanupUploads())
      .then((r) => {
        if (r?.count) console.log(`[store-uploads] ${r.count} unused customer photos deleted`);
      })
      .catch((err) => console.warn(`[store-uploads] cleanup failed: ${(err as Error)?.message}`))
      .finally(() => {
        busy = false;
      });
  };
  setTimeout(tick, 50 * 1000).unref();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}
