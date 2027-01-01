import "express-async-errors"; // أي خطأ في route من نوع async بيتحوّل لـ error handler بدل ما يوقّع السيرفر
import express from "express";
import cors from "cors";
import { authRouter } from "./modules/auth/auth.routes";
import { tenantsRouter } from "./modules/tenants/tenants.routes";
import { companiesRouter } from "./modules/tenants/companies.routes";
import { usersRouter } from "./modules/users/users.routes";
import { accountRouter } from "./modules/account/account.routes";
import { inventoryRouter } from "./modules/inventory/inventory.routes";
import { suppliersRouter } from "./modules/procurement/suppliers.routes";
import { purchaseOrdersRouter } from "./modules/procurement/purchase-orders.routes";
import { rfqRouter } from "./modules/procurement/rfq.routes";
import { accountsRouter } from "./modules/accounting/accounts.routes";
import { vendorBillsRouter } from "./modules/accounting/vendor-bills.routes";
import { journalRouter } from "./modules/accounting/journal.routes";
import { invoicesRouter } from "./modules/accounting/invoices.routes";
import { biRouter } from "./modules/bi/bi.routes";
import { resourcesRouter } from "./modules/booking/resources.routes";
import { bookingsRouter } from "./modules/booking/bookings.routes";
import { walletRouter } from "./modules/wallet/wallet.routes";
import { superAdminRouter } from "./modules/super-admin/super-admin.routes";
import { agencyRouter } from "./modules/agency/agency.routes";
import { catalogRouter } from "./modules/catalog/catalog.routes";
import { cateringRouter } from "./modules/catering/catering.routes";
import { publicCateringRouter } from "./modules/catering/public-catering.routes";
import { publicCatalogRouter } from "./modules/catalog/public-catalog.routes";
import { publicOrderStatusRouter } from "./modules/catalog/public-order-status.routes";
import { publicBookingRouter } from "./modules/booking/public-booking.routes";
import { publicSeatsRouter, seatsRouter } from "./modules/seats/seat.routes";
import { promoRouter, publicPromoRouter } from "./modules/promo/promo.routes";
import { publicTranslationsRouter, translationsRouter } from "./modules/translations/translations.routes";
import { paymentProofRouter, publicPaymentProofRouter } from "./modules/payment-proof/payment-proof.routes";
import { propertiesRouter, publicPropertiesRouter } from "./modules/properties/properties.routes";
import { websiteRouter, publicWebsiteRouter } from "./modules/website/website.routes";
import { websiteDomainRouter, publicWebsiteHostRouter } from "./modules/website/website-domains.routes";
import { publicStoreRouter, storeRouter } from "./modules/store/store.routes";
import { adminSmsRouter, smsRouter } from "./modules/sms/sms.routes";
import { shortLinkRouter, smsOffersRouter } from "./modules/sms/sms-offers.routes";
import { publicSmsTwilioRouter } from "./modules/sms/sms-webhooks.routes";
import { publicWaLoginRouter, waLoginRouter } from "./modules/wa-login/wa-login.routes";
import { platformWhatsappWebhookRouter, publicWhatsappWebhookRouter } from "./modules/whatsapp/webhook";
import { adminExchangeRatesRouter, publicExchangeRatesRouter } from "./modules/exchange-rates/exchange-rates.routes";
import { publicWalletRouter } from "./modules/wallet/public-wallet.routes";
import { appleWalletRouter } from "./modules/wallet/apple-wallet/apple-wallet.routes";
import { publicContactRouter } from "./modules/contact/public-contact.routes";
import { publicSiteAssistantRouter } from "./modules/site-assistant/site-assistant.routes";
import { checkoutRouter } from "./modules/checkout/checkout.routes";
import { publicCheckoutRouter } from "./modules/checkout/public-checkout.routes";
import { publicSkipCashWebhookRouter } from "./modules/payments/skipcash-webhook.routes";
import { platformSettingsRouter } from "./modules/platform-settings/platform-settings.routes";
import { opsRouter } from "./modules/operations/ops.routes";
import { assetsRouter } from "./modules/assets/assets.routes";
import { budgetRouter } from "./modules/budget/budget.routes";
import { fleetRouter } from "./modules/fleet/fleet.routes";
import { manufacturingRouter } from "./modules/manufacturing/manufacturing.routes";
import { supportRouter } from "./modules/support/support.routes";
import { adminHelpRouter, helpRouter } from "./modules/help-desk/help-desk.routes";
import { automationRouter } from "./modules/automation/automation.routes";
import { linktreeRouter } from "./modules/linktree/linktree.routes";
import { publicLinktreeRouter } from "./modules/linktree/public-linktree.routes";
import { whatsappRouter } from "./modules/whatsapp/whatsapp.routes";
import { employeesRouter } from "./modules/hr/employees.routes";
import { salesRouter } from "./modules/hr/sales.routes";
import { customersRouter } from "./modules/crm/customers.routes";
import { customerCardRouter } from "./modules/crm/customer-card.routes";
import { dealsRouter } from "./modules/crm/deals.routes";
import { notificationsRouter } from "./modules/notifications/notifications.routes";
import { analyticsRouter } from "./modules/analytics/analytics.routes";
import { paymentSettingsRouter } from "./modules/payment-settings/payment-settings.routes";
import { erpDemoRouter } from "./modules/erp-demo/erp-demo.routes";
import { adminCreditsRouter, creditsRouter } from "./modules/credits/credit.routes";
import { aiRouter, auditRouter } from "./modules/ai/ai.routes";
import { publicSocialApprovalRouter, publicSocialMediaRouter, publicSocialReportRouter, publicSocialWebhookRouter, publicSnapchatCallbackRouter, publicTikTokCallbackRouter, socialRouter } from "./modules/social/social.routes";
import { integrationsRouter } from "./modules/integrations/integrations.routes";
import { publicApiRouter } from "./modules/integrations/public-api.routes";
import { adminMetaRatesRouter, publicMetaRatesRouter } from "./modules/whatsapp/meta-rates.routes";
import { AppError } from "./core/errors";
import { prismaErrorResponse } from "./utils/prisma-errors";
import { getAiCreditPackPricing, getPlatformConfig, getRegionalPricing, getSmsPackPricing } from "./utils/platform-config";
import { AI_COSTS } from "./modules/ai/ai-pricing";
import { adminSmsPricingRouter, publicSmsRatesRouter } from "./modules/sms/sms-pricing.routes";
import { visitorCountry } from "./utils/visitor-country";
import { hideInternalErrors, securityHeaders } from "./middleware/security-headers";
import { jsonBody } from "./middleware/json-body";
import "./utils/zod-guard";
import { devOrigins } from "./utils/dev-origins";
import { databaseReady } from "./utils/readiness";
import { randomUUID } from "crypto";

export const app = express();

app.disable("x-powered-by");
app.use(securityHeaders);
app.use(hideInternalErrors);

// CORS مقيّد لدومينات معروفة بس - مش أي موقع في العالم. لو محتاجة
// تضيفي دومين جديد (زي دومين مخصّص لعميل)، ضيفيه في متغير البيئة
// ALLOWED_ORIGINS (مفصول بفاصلة) بدل ما تفتحيه للجميع
const defaultOrigins = devOrigins();
const envOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
const allowedOrigins = [...defaultOrigins, ...envOrigins];

// الدخول بالواتساب بيتنادى من مواقع التجّار نفسهم - ليه CORS خاص (مواقع التاجر اللي كتبها بس)،
// فلازم يتركّب قبل الـ CORS العام
app.use("/api/public/wa-login", express.json({ limit: "16kb" }), publicWaLoginRouter);

// صفحات الموقع التعريفي العامة بتتفتح من دومينات العملاء (name.blue-field.co / دومينهم الخاص) - قراءة عامة
// من غير كوكيز، فـ CORS مفتوح ليها بس (2026-12-02)
const openCors = cors({ origin: true, credentials: false });
const strictCors = cors({
  origin(origin, callback) {
    // مفيش origin (زي نداءات Server-to-Server أو Postman) بنسمحلها -
    // القيد هنا خاص بطلبات المتصفح بس
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error(`Origin ${origin} is not allowed by CORS`));
  },
  credentials: true,
});
app.use((req, res, next) => (req.path.startsWith("/api/public/website/") || /^\/api\/public\/translations\/[^/]+\/website$/.test(req.path) ? openCors(req, res, next) : strictCors(req, res, next)));
// حد الحجم حسب المسار: الصفحات العامة والدخول 100KB، الداشبورد 10MB (صور base64) - التفاصيل في json-body.ts
app.use(jsonBody);

// السيرفر نفسه شغال؟ خفيف ومابيسألش قاعدة البيانات عن قصد: لو القاعدة وقعت ثواني Railway مايعيدش تشغيل السيرفر
app.get("/health", (_req, res) => res.json({ status: "ok" }));
// جاهز يخدم فعلًا (قاعدة البيانات بترد خلال ثانيتين)؟ للمراقبة - مش لإعادة التشغيل (OPS-R-11)
app.get("/health/ready", async (_req, res) => {
  const database = await databaseReady();
  res.set("Cache-Control", "no-store");
  res.status(database ? 200 : 503).json({ status: database ? "ok" : "unavailable", database, version: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null });
});

// كل موديول جديد (Accounting, HR, CRM, Procurement...) هيتضاف هنا
// بنفس النمط: router منفصل + requireAuth + requireRole حسب الحاجة
app.use("/api/auth", authRouter);
app.use("/api/tenants", tenantsRouter);
app.use("/api/tenants/companies", companiesRouter);
app.use("/api/users", usersRouter);
// حسابي: تغيير الإيميل/الباسورد ونقل الملكية
app.use("/api/account", accountRouter);
app.use("/api/inventory", inventoryRouter);
app.use("/api/suppliers", suppliersRouter);
app.use("/api/purchase-orders", purchaseOrdersRouter);
app.use("/api/rfqs", rfqRouter);
app.use("/api/accounts", accountsRouter);
app.use("/api/vendor-bills", vendorBillsRouter);
app.use("/api/journal-entries", journalRouter);
app.use("/api/invoices", invoicesRouter);
app.use("/api/bi", biRouter);
app.use("/api/resources", resourcesRouter);
app.use("/api/bookings", bookingsRouter);
app.use("/api/seats", seatsRouter);
app.use("/api/wallet", walletRouter);
app.use("/api/super-admin", superAdminRouter);
app.use("/api/agency", agencyRouter);
app.use("/api/catalog", catalogRouter);
app.use("/api/catering", cateringRouter);
app.use("/api/public/catering", publicCateringRouter);
app.use("/api/public/menu", publicOrderStatusRouter);
app.use("/api/public/menu", publicCatalogRouter);
app.use("/api/public/booking", publicBookingRouter);
app.use("/api/public/seats", publicSeatsRouter);
app.use("/api/promo-codes", promoRouter);
app.use("/api/public/promo", publicPromoRouter);
app.use("/api/public/payment-proof", publicPaymentProofRouter);
app.use("/api/payment-proofs", paymentProofRouter);
app.use("/api/public/translations", publicTranslationsRouter);
app.use("/api/translations", translationsRouter);
app.use("/api/properties", propertiesRouter);
app.use("/api/public/properties", publicPropertiesRouter);
app.use("/api/website/domain", websiteDomainRouter);
app.use("/api/website", websiteRouter);
app.use("/api/public/website/by-host", publicWebsiteHostRouter);
app.use("/api/public/website", publicWebsiteRouter);
app.use("/api/store", storeRouter);
app.use("/api/public/store", publicStoreRouter);
// "ابعت عرض" + الروابط المختصرة (قبل /api/sms عشان راوتر الـ SMS العام ميمسكهاش الأول)
app.use("/api/sms/offers", smsOffersRouter);
app.use("/api/sms", smsRouter);
// لينكات الـ SMS المختصرة: /s/<code>/<rk> ← اللينك الأصلي (https بس)
app.use("/s", shortLinkRouter);
app.use("/api/super-admin/sms", adminSmsRouter);
// تسعير الـ SMS: تكلفة/هامش/سعر لكل دولة (السوبر أدمن)، وسعر البيع بس للحاسبة العامة
app.use("/api/super-admin/sms-pricing", adminSmsPricingRouter);
app.use("/api/public/sms-rates", publicSmsRatesRouter);
// Twilio: تقارير توصيل الـ SMS + STOP/START (موقّعة بـ TWILIO_AUTH_TOKEN)
app.use("/api/public/sms/twilio", publicSmsTwilioRouter);
app.use("/api/wa-login", waLoginRouter);
// Meta بتبعت رسايل الواتساب الجاية هنا (موقّعة بالـ App Secret بتاع التاجر)
app.use("/api/public/whatsapp/webhook", publicWhatsappWebhookRouter);
// webhook واحد للمنصة (التجار اللي ربطوا بـ Embedded Signup) - موقّع بـ META_APP_SECRET
app.use("/api/public/whatsapp/platform-webhook", platformWhatsappWebhookRouter);
// أسعار الصرف (الدولار عملة أساسية) - عامة للقراءة، وإدارتها للسوبر أدمن
app.use("/api/public/exchange-rates", publicExchangeRatesRouter);
// أسعار الخدمات الحالية (اللي السوبر أدمن حاطها) - لصفحة الأسعار العامة
// ?country=EG -> الأسعار بالجنيه (أو السعر الخاص بمصر) وبعد الخصم + السعر قبل الخصم
// الدولة بيحددها السيرفر من الـ IP (visitorCountry) - ?country= بيتجاهل لو التحديد بالـ IP شغال
app.get("/api/public/pricing", async (req, res) => {
  const visitor = visitorCountry(req, req.query.country);
  const pricing = await getRegionalPricing(visitor.country);
  const config = await getPlatformConfig();
  const [aiPacks, smsPacks] = await Promise.all([getAiCreditPackPricing(visitor.country), getSmsPackPricing(visitor.country)]);
  res.json({
    ...pricing,
    countryLocked: visitor.locked,
    regions: config.regions.map((r) => ({ country: r.country, name: r.name, currency: r.currency })),
    // نقاط استوديو الذكاء الاصطناعي (الصفحات بتعرضها من هنا بدل رقم ثابت)
    aiCredits: { monthly: config.aiMonthlyCredits, yearly: config.aiYearlyCredits, trial: config.defaultTrialCredits },
    // كل أداة بتستهلك كام نقطة (نفس الأرقام اللي بتتخصم فعلًا)
    aiCosts: { copy: AI_COSTS.copy, image: AI_COSTS.image, video: AI_COSTS.video, videoShort: AI_COSTS.videoShort, voice: AI_COSTS.voice, subtitles: AI_COSTS.subtitles },
    // باقات الشحن الإضافي (بعملة الزائر): نقاط الذكاء الاصطناعي ورسايل SMS
    topUps: {
      currency: aiPacks.currency,
      ai: aiPacks.packs.map((p) => ({ credits: p.credits, price: p.price })),
      sms: smsPacks.packs.map((p) => ({ id: p.id, messages: p.messages, price: p.price })),
    },
    smsIncluded: { monthly: config.smsMonthlyIncluded, yearly: config.smsMonthlyIncluded * 12 },
    // أيام التجربة المجانية للشركات الجديدة (السوبر أدمن بيغيّرها) - الموقع بيكتبها تحت "ابدأ الآن"
    trialDays: config.defaultTrialDays,
  });
});
app.use("/api/super-admin/exchange-rates", adminExchangeRatesRouter);
app.use("/api/public/wallet", publicWalletRouter);
// خدمة الويب اللي الآيفون بيكلمها لتحديث كارت Apple Wallet (مواصفات Apple)
app.use("/api/public/apple-wallet", appleWalletRouter);
app.use("/api/public/contact", publicContactRouter);
// "اسأل BlueField" - المساعد الذكي على الموقع العام (من غير نقاط، حد لكل IP)
app.use("/api/public/site-assistant", publicSiteAssistantRouter);
app.use("/api/checkout", checkoutRouter);
app.use("/api/public/checkout", publicCheckoutRouter);
// SkipCash بتبلّغنا بحالة الدفع هنا (موقّع بالـ Webhook Key): المنصة على "/"، وكل تاجر على "/<token>" بتاعه
app.use("/api/public/payments/skipcash/webhook", publicSkipCashWebhookRouter);
app.use("/api/platform-settings", platformSettingsRouter);
app.use("/api/ops", opsRouter);
app.use("/api/assets", assetsRouter);
app.use("/api/budget", budgetRouter);
app.use("/api/fleet", fleetRouter);
app.use("/api/manufacturing", manufacturingRouter);
app.use("/api/support", supportRouter);
// "محتاج مساعدة؟" - رسايل التجار لفريق المنصة (مختلفة عن /api/support بتاع تذاكر عملاء الـ ERP)
app.use("/api/help", helpRouter);
app.use("/api/super-admin/support", adminHelpRouter);
app.use("/api/automation", automationRouter);
app.use("/api/linktree", linktreeRouter);
app.use("/api/public/linktree", publicLinktreeRouter);
app.use("/api/whatsapp", whatsappRouter);
app.use("/api/employees", employeesRouter);
app.use("/api/sales", salesRouter);
app.use("/api/customers", customersRouter);
app.use("/api/customer-card", customerCardRouter);
app.use("/api/deals", dealsRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/payment-settings", paymentSettingsRouter);
app.use("/api/erp/demo-data", erpDemoRouter);
app.use("/api/credits", creditsRouter);
app.use("/api/super-admin/credits", adminCreditsRouter);
app.use("/api/ai/audits", auditRouter);
app.use("/api/ai", aiRouter);
app.use("/api/social", socialRouter);
app.use("/api/public/social/media", publicSocialMediaRouter);
app.use("/api/public/social/webhook", publicSocialWebhookRouter);
app.use("/api/public/social/tiktok/callback", publicTikTokCallbackRouter);
app.use("/api/public/social/snapchat/callback", publicSnapchatCallbackRouter);
app.use("/api/public/social/approval", publicSocialApprovalRouter);
app.use("/api/public/social/reports", publicSocialReportRouter);
// مفاتيح API + Webhooks (لوحة التاجر) + الـ API العام للبرامج الخارجية (Make / Zapier)
app.use("/api/integrations", integrationsRouter);
app.use("/api/v1", publicApiRouter);
app.use("/api/public/whatsapp-rates", publicMetaRatesRouter);
app.use("/api/super-admin/whatsapp-rates", adminMetaRatesRouter);

app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// معالج الأخطاء العام - آخر حاجة في الـ chain. من غيره، أي خطأ غير متوقع
// (قاعدة بيانات مثلًا) في route من نوع async كان بيعمل unhandled rejection
// بيوقّع عملية Node كلها على Railway. هنا بنرجّع 500 نضيف من غير ما نسرّب
// تفاصيل داخلية للعميل، والتفاصيل الحقيقية بتتسجّل في اللوج بس
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (res.headersSent) return;
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON body" });
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request body too large" });
  if (typeof err?.message === "string" && err.message.includes("is not allowed by CORS")) {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  // أخطاء متوقعة من منطق الشغل (core/errors.ts) - رسالتها معمولة للمستخدم
  if (err instanceof AppError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.details ?? {}) });
  // أخطاء Prisma المعروفة = غلطة في البيانات اللي اتبعتت، مش عطل في السيرفر (تدقيق ERP-14)
  const known = prismaErrorResponse(err);
  if (known) return res.status(known.status).json(known.body);
  // رقم قصير بيظهر للمستخدم وفي اللوج (عشان نلاقي العطل بسرعة). من غير الـ query: ممكن يكون فيه توكنات
  const errorId = randomUUID().slice(0, 8);
  console.error(`[error] ${errorId} ${req.method} ${req.originalUrl.split("?")[0]}:`, err?.stack ?? err);
  res.status(500).json({ error: "Internal server error", errorId });
});
