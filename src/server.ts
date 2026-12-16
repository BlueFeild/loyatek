import "dotenv/config";
import { app } from "./app";
import { startBookingReminderScheduler } from "./jobs/booking-reminders";
import { startExchangeRateScheduler } from "./utils/money";
import { startPaymentSyncScheduler } from "./jobs/payment-sync";
import { startSocialPublisherScheduler } from "./jobs/social-publisher";
import { startSocialReportScheduler } from "./jobs/social-reports";
import { startSocialInsightsJob } from "./jobs/social-insights";
import { startCampaignScheduler } from "./jobs/campaign-scheduler";
import { startSeatReminderScheduler } from "./jobs/seat-reminders";
import { startWhatsappSequenceScheduler } from "./jobs/whatsapp-sequences";
import { startSmsScheduler } from "./jobs/sms-scheduler";
import { startBookingPaymentExpiryScheduler } from "./jobs/booking-payment-expiry";
import { startShippingTrackingScheduler } from "./jobs/shipping-tracking";
import { startStorePaymentExpiryScheduler } from "./jobs/store-payment-expiry";
import { startOrderPaymentExpiryScheduler } from "./jobs/order-payment-expiry";
import { prisma, sealLegacyWhatsappSecrets } from "./config/db";
import { isShuttingDown, markShuttingDown, pendingWork } from "./utils/shutdown";
import { logEnvWarnings } from "./config/env-check";

const PORT = process.env.PORT || 4000;

const server = app.listen(PORT, () => {
  console.log(`ERP Kernel backend running on http://localhost:${PORT}`);
  logEnvWarnings();
  // توكنات واتساب القديمة (نص عادي) تتشفّر مرة واحدة (تدقيق MSG-08). بعد دقيقتين - وقت النشر النسخة
  // القديمة بتفضل شغالة ثواني ومابتعرفش تفك التشفير، فنستنى لحد ما تقفل
  setTimeout(() => {
    sealLegacyWhatsappSecrets()
      .then((n) => n && console.log(`[db] encrypted ${n} stored WhatsApp secrets`))
      .catch((err) => console.warn(`[db] encrypting stored WhatsApp secrets failed: ${(err as Error).message}`));
  }, Number(process.env.SEAL_SECRETS_DELAY_MS) || 120_000).unref();
  // تذكير واتساب قبل مواعيد الحجز (كل 5 دقايق) - DISABLE_REMINDERS=1 يقفله
  startBookingReminderScheduler(Number(process.env.REMINDER_INTERVAL_MS) || undefined);
  // أسعار الصرف من الإنترنت كل 12 ساعة - DISABLE_RATE_REFRESH=1 يقفلها
  startExchangeRateScheduler();
  // طلبات الاشتراك اللي اتدفعت بتتفعّل لوحدها (بنسأل MyFatoorah برقم الفاتورة كل دقيقتين)
  startPaymentSyncScheduler(Number(process.env.PAYMENT_SYNC_INTERVAL_MS) || undefined);
  startSocialPublisherScheduler(Number(process.env.SOCIAL_PUBLISH_INTERVAL_MS) || undefined);
  startSocialReportScheduler(Number(process.env.SOCIAL_REPORT_INTERVAL_MS) || undefined);
  startSocialInsightsJob(Number(process.env.SOCIAL_INSIGHTS_INTERVAL_MS) || undefined);
  // حملات واتساب المجدولة (كل دقيقة)
  startCampaignScheduler(Number(process.env.CAMPAIGN_SCHEDULER_INTERVAL_MS) || undefined);
  // تذكير واتساب/إيميل قبل العروض (خدمة التذاكر)
  startSeatReminderScheduler(Number(process.env.SEAT_REMINDER_INTERVAL_MS) || undefined);
  // سلاسل رسايل واتساب (Drip) كل دقيقة - DISABLE_WHATSAPP_SEQUENCES=1 يقفلها
  startWhatsappSequenceScheduler(Number(process.env.SEQUENCE_INTERVAL_MS) || undefined);
  // حملات SMS المجدولة (كل دقيقة) - DISABLE_SMS_SCHEDULER=1 يقفلها
  startSmsScheduler(Number(process.env.SMS_SCHEDULER_INTERVAL_MS) || undefined);
  // حجوزات الدفع الأونلاين اللي ماتدفعتش في ساعة بتتلغي (الميعاد يرجع متاح)
  startBookingPaymentExpiryScheduler(Number(process.env.BOOKING_PAYMENT_EXPIRY_INTERVAL_MS) || undefined);
  startStorePaymentExpiryScheduler(Number(process.env.STORE_PAYMENT_EXPIRY_INTERVAL_MS) || undefined);
  // طلبات المنيو/الكاترينج والتذاكر المستنية دفع بالكارت: المدفوع يتأكد والباقي يتلغي بعد ساعة
  startOrderPaymentExpiryScheduler(Number(process.env.ORDER_PAYMENT_EXPIRY_INTERVAL_MS) || undefined);
  // تتبّع شحنات المتجر (Aramex / FedEx / DHL) كل ساعتين - DISABLE_SHIPPING_TRACKING=1 يقفله
  startShippingTrackingScheduler(Number(process.env.SHIPPING_TRACKING_INTERVAL_MS) || undefined);
});

// إيقاف هادي (تدقيق INFRA-003): Railway بيبعت SIGTERM قبل ما يقفل النسخة القديمة.
// نبطّل طلبات جديدة، نستنى اللي شغال (لحد SHUTDOWN_GRACE_MS، افتراضي 20 ثانية)،
// الـ jobs ماتبدأش دورة جديدة، وبعدين نقفل قاعدة البيانات ونخرج
function shutdown(signal: string, exitCode = 0) {
  if (isShuttingDown()) return;
  markShuttingDown();
  console.log(`[server] ${signal} received — finishing open requests before stopping`);
  const graceMs = Number(process.env.SHUTDOWN_GRACE_MS) || 20_000;
  let done = false;
  const finish = async (reason: string) => {
    if (done) return;
    done = true;
    console.log(`[server] stopping (${reason})`);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(exitCode);
  };
  // وكمان الـ jobs والحملات اللي شغالة (OPS-R-19): الحملة بتقف بين الرسايل وتتكمّل بعدين
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  void closed.then(pendingWork).then(() => finish("requests and background work finished"));
  // الاتصالات الفاضية (keep-alive) تتقفل فورًا عشان close مايستناهاش
  server.closeIdleConnections?.();
  setTimeout(() => void finish("grace period ended"), graceMs).unref();
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

// أخطاء محدش مسكها (OPS-R-10): Node كان بيقفل السيرفر كله من غير أي سجل مفهوم.
// promise منسية = سجل بس والباقي يكمّل. exception = الحالة مش مضمونة: سجل + إيقاف هادي (Railway بيشغّله تاني)
process.on("unhandledRejection", (reason) => {
  console.error("[server] unhandled rejection:", reason instanceof Error ? reason.stack : reason);
});
process.on("uncaughtException", (err) => {
  console.error("[server] uncaught exception:", err?.stack ?? err);
  shutdown("uncaughtException", 1);
});
