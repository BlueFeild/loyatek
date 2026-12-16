import { isShuttingDown, trackWork } from "../utils/shutdown";

// كل 6 ساعات (افتراضي): أرقام البوستات اللي نزلت في آخر 30 يوم (Meta + تيك توك).
// DISABLE_SOCIAL_INSIGHTS=1 يوقفه، SOCIAL_INSIGHTS_INTERVAL_MS يغيّر المدة
let timer: NodeJS.Timeout | null = null;

export function startSocialInsightsJob(intervalMs = 6 * 60 * 60 * 1000) {
  if (timer || process.env.DISABLE_SOCIAL_INSIGHTS === "1") return;
  let busy = false;
  const tick = () => {
    if (isShuttingDown() || busy) return;
    busy = true;
    import("../modules/social/social-growth.wiring")
      .then(({ socialInsightsService }) => trackWork(socialInsightsService.runDue()))
      .then((r) => {
        if (r.checked) console.log(`[social-insights] checked ${r.checked}: saved ${r.saved}, not available ${r.unavailable}, failed ${r.failed}`);
      })
      .catch((err) => console.warn(`[social-insights] run failed: ${(err as Error)?.message}`))
      .finally(() => {
        busy = false;
      });
  };
  setTimeout(tick, Math.min(2 * 60 * 1000, intervalMs)).unref();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}
