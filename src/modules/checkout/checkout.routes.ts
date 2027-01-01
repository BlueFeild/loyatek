import { Router, type Request, type RequestHandler } from "express";
import { savedCardsRouter } from "../payments/saved-cards.routes";
import { container } from "../../core/container";
import { AppError } from "../../core/errors";
import { isManageSession } from "../../utils/jwt";
import { envNumber, SlidingWindowLimiter } from "../../utils/rate-limit";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { checkoutProvider, moneyForProvider, startSubscriptionPayment, validCheckoutPhone } from "./order-payment";
import { modulesOrderAmount, extraCompanyAmount, extraCompanyQuote } from "./pricing";
import { companyFeeDue } from "./company-fee";
import { fixSmsHome, smsHome } from "../sms/sms-pricing.service";
import { getAiCreditPackPricing, getRegionalPricing, getSmsPackPricing, isModuleLive, pricingForCycle } from "../../utils/platform-config";
import { findPack, SMS_CUSTOM_PACK } from "../sms/sms-packs";
import { visitorCountry } from "../../utils/visitor-country";
import { ALL_MODULES, MODULE_NAMES, addonProblem, normalizeModules, unlimitedModules } from "../../utils/modules";

// المبلغ بخانات العملة (KWD/BHD/OMR/JOD = 3) + نفس المبلغ بالدولار للتقارير
function orderMoney(amount: number, pricing: { currency: string; usdRate: number }) {
  const digits = ["KWD", "BHD", "OMR", "JOD"].includes(pricing.currency) ? 3 : 2;
  const f = 10 ** digits;
  const rounded = Math.round(amount * f) / f;
  return { amount: rounded, currency: pricing.currency, amountUsd: Math.round((rounded / (pricing.usdRate || 1)) * 1e6) / 1e6 };
}

const MODULE_IDS = ALL_MODULES;

export const checkoutRouter = Router();
checkoutRouter.use("/cards", savedCardsRouter);

checkoutRouter.use(requireAuth);

// طلب جديد = فاتورة عند البوابة + سؤال عنها كل دقيقتين لـ 3 أيام - حد لكل شركة (تدقيق PAY-R-07)
const orderLimiter = new SlidingWindowLimiter(envNumber("CHECKOUT_ORDERS_PER_10MIN", 20), 10 * 60_000);
const limitOrders: RequestHandler = (req, res, next) => {
  if (orderLimiter.hit(req.auth!.tenantId)) {
    return res.status(429).json({ error: "Too many payment tries. Please wait a few minutes, or open your last order from Plan & billing.", code: "RATE_LIMITED" });
  }
  next();
};

// بطاقة محفوظة للشركة نفسها بس (بيتأكد قبل ما الطلب يتعمل)
async function savedCardToken(req: Request, provider: string, cardId?: string) {
  if (!cardId || provider !== "SKIPCASH") return undefined;
  if (isManageSession(req.auth!)) throw new AppError(403, "NOT_ALLOWED", "Only the company itself can pay with its saved cards.");
  return container.savedCards.tokenFor(req.auth!.tenantId, cardId);
}

const createOrderSchema = z.object({
  // أسماء قديمة (ads / audit) بتتحوّل لـ social
  selectedModules: z.array(z.string()).transform(normalizeModules).pipe(z.array(z.enum(ALL_MODULES)).min(1)),
  billingCycle: z.enum(["monthly", "yearly"]).default("monthly"),
  // الدولة اللي العميل شايف أسعارها (العملة والسعر بيتحسبوا هنا مش من الفرونت)
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  // تليفون اللي بيدفع - SkipCash بيطلبه (مش بيتخزن عندنا)
  phone: z.string().trim().max(30).optional(),
  savedCardId: z.string().uuid().optional(),
  // باقة رسايل SMS مع الاشتراك في نفس الدفعة (2027-01-01) - لازم خدمة الـ SMS تكون في نفس الطلب
  smsPackId: z.string().trim().min(1).max(20).optional(),
});

// باقة الرسايل اللي مع الاشتراك: السعر من السيرفر بس. saveHome = طلب حقيقي (بيثبّت دولة الشركة زي شراء الباقة لوحدها)
async function packWithOrder(tenantId: string, modules: string[], packId: string | undefined, visitor: string | null, saveHome: boolean) {
  if (!packId) return null;
  if (!modules.includes("sms")) throw new AppError(400, "SMS_PACK_NEEDS_SMS", "Add the SMS service to your order to buy an SMS pack with it.");
  const gone = new AppError(400, "UNKNOWN_PACK", "This SMS pack isn't available anymore. Please choose another one.");
  if (!findPack((await getSmsPackPricing(visitor)).packs, packId)) throw gone;
  const home = saveHome ? await fixSmsHome(tenantId, visitor) : await smsHome(tenantId);
  const pack = findPack((await getSmsPackPricing(visitor, home)).packs, packId);
  if (!pack) throw gone;
  return pack;
}

// البوابة المستخدمة دلوقتي (الصفحة بتعرض الاسم الصح وبتطلب التليفون لو SkipCash)
checkoutRouter.get("/payment-provider", (_req, res) => {
  res.json(checkoutProvider());
});

// مبلغ اشتراك/تجديد: الشركة العادية = مجموع الخدمات. الشركة الإضافية = نفسه بخصم النطاق + رسوم الشركة لو مدتها خلصت
function quoteFor(tenant: Parameters<typeof companyFeeDue>[0], modules: string[], cycle: "monthly" | "yearly", pricing: Awaited<ReturnType<typeof getRegionalPricing>>) {
  const p = pricingForCycle(pricing, cycle);
  if (tenant.isExtraCompany && !tenant.isPlatformOwner) return extraCompanyQuote(modules, cycle, p, companyFeeDue(tenant, modules, cycle));
  const total = modulesOrderAmount(modules, cycle, p);
  return { fee: 0, services: total, discountPct: 0, discount: 0, total };
}

// خدمة معاه من غير تاريخ انتهاء: التفعيل مش هيغيّر فيها حاجة، فمانقبضش تمنها (مراجعة R2)
function alreadyUnlimited(tenant: Parameters<typeof unlimitedModules>[0], modules: string[]) {
  const ids = unlimitedModules(tenant, modules);
  if (!ids.length) return null;
  const names = ids.map((m) => MODULE_NAMES[m as keyof typeof MODULE_NAMES] ?? m).join(", ");
  return { error: `Your account already includes ${names} with no end date, so there is nothing to pay for. Please remove ${ids.length > 1 ? "them" : "it"} from your order.`, code: "ALREADY_UNLIMITED", modules: ids };
}

// تفاصيل المبلغ قبل الدفع (صفحة الدفع بتعرض منه رسوم الشركة والخصم) - نفس حساب الطلب بالظبط
checkoutRouter.post("/quote", async (req, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const tenant = await prisma.tenant.findUnique({ where: { id: req.auth!.tenantId } });
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  const addon = addonProblem(tenant, parsed.data.selectedModules);
  if (addon) return res.status(400).json(addon);
  const unlimited = alreadyUnlimited(tenant, parsed.data.selectedModules);
  if (unlimited) return res.status(409).json(unlimited);
  const pricing = await getRegionalPricing(visitorCountry(req, parsed.data.country).country);
  const q = quoteFor(tenant, parsed.data.selectedModules, parsed.data.billingCycle, pricing);
  const pack = await packWithOrder(tenant.id, parsed.data.selectedModules, parsed.data.smsPackId, pricing.country, false);
  // subscription = اللي هيتدفع كل مدة، total = اللي هيتدفع دلوقتي (الباقة مرة واحدة)
  res.json({
    ...q,
    subscription: orderMoney(q.total, pricing).amount,
    smsPack: pack ? { id: pack.id, messages: pack.messages, price: pack.price } : null,
    total: orderMoney(q.total + (pack?.price ?? 0), pricing).amount,
    currency: pricing.currency,
  });
});

const PHONE_REQUIRED = { error: "Please add your mobile number — the payment page needs it.", code: "PHONE_REQUIRED" };

// إنشاء طلب اشتراك حقيقي + دفعة حقيقية على بوابة المنصة (SkipCash، أو MyFatoorah لو PAYMENT_PROVIDER=myfatoorah).
// الطلب بيتفعّل تلقائيًا أول ما الدفع يتأكد من البوابة نفسها (رجوع العميل / webhook / sync كل دقيقتين)
checkoutRouter.post("/orders", requireRole("OWNER", "ADMIN"), limitOrders, async (req, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { selectedModules, billingCycle, country, phone } = parsed.data;
  const { provider } = checkoutProvider();
  if (provider === "SKIPCASH" && !validCheckoutPhone(phone)) return res.status(400).json(PHONE_REQUIRED);
  // الدولة من السيرفر (الـ IP)، مش اللي الصفحة بعتتها
  const pricing = await getRegionalPricing(visitorCountry(req, country).country);
  const tenant = await prisma.tenant.findUnique({ where: { id: req.auth!.tenantId } });
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  const addon = addonProblem(tenant, selectedModules);
  if (addon) return res.status(400).json(addon);
  const unlimited = alreadyUnlimited(tenant, selectedModules);
  if (unlimited) return res.status(409).json(unlimited);
  const quote = quoteFor(tenant, selectedModules, billingCycle, pricing);
  const pack = await packWithOrder(tenant.id, selectedModules, parsed.data.smsPackId, pricing.country, true);
  const raw = orderMoney(quote.total + (pack?.price ?? 0), pricing);
  // SkipCash = ريال قطري بس (بنحوّل لو أسعار الدولة بعملة تانية)
  const money = await moneyForProvider(raw, provider);
  // رسوم الشركة جوه المبلغ، متسجلة بعملة الطلب الفعلية
  const feeShare = quote.fee > 0 && raw.amount > 0 ? Math.round(quote.fee * (Number(money.amount) / raw.amount) * 1000) / 1000 : null;
  if (selectedModules.includes("sms")) await fixSmsHome(tenant.id, pricing.country);

  const cardToken = await savedCardToken(req, provider, parsed.data.savedCardId);
  const order = await prisma.subscriptionOrder.create({
    data: { tenantId: tenant.id, selectedModules, billingCycle, ...money, ...(feeShare !== null ? { companyFeeAmount: feeShare } : {}), ...(pack ? { smsPackId: pack.id, smsPackMessages: pack.messages } : {}), country: pricing.country, paymentProvider: provider },
  });
  const started = await startSubscriptionPayment(order, { userId: req.auth!.userId, phone, cardToken });
  res.status(started.paymentUrl ? 201 : 200).json(started);
});

const createExtraCompanyOrderSchema = z.object({
  name: z.string().min(2),
  industry: z.enum(["RETAIL", "SERVICES", "HOSPITALITY", "REAL_ESTATE", "SALONS"]),
  // الخدمات اللي العميل اختارها للشركة الجديدة (من الـ checklist) - ممكن
  // تبقى فاضية = بروفايل بس من غير خدمات
  selectedModules: z.array(z.enum(MODULE_IDS)).default([]),
  billingCycle: z.enum(["monthly", "yearly"]).default("monthly"),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  phone: z.string().trim().max(30).optional(),
  savedCardId: z.string().uuid().optional(),
});

// طلب شراء شركة إضافية لنفس المالك - بيعدّي بنفس خط الدفع الحقيقي
// (MyFatoorah) زي اشتراك الموديولات بالظبط، وبيفضل PENDING/PAID لحد
// ما السوبر أدمن يراجعه ويفعّله يدويًا؛ وقت التفعيل (مش قبل كده) هو
// اللي فعليًا بينشئ الشركة الجديدة - يعني مفيش شركة بتتعمل من غير دفع
checkoutRouter.post("/extra-company-orders", requireRole("OWNER"), limitOrders, async (req, res) => {
  const parsed = createExtraCompanyOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { name, industry, billingCycle, country, phone } = parsed.data;
  const { provider } = checkoutProvider();
  if (provider === "SKIPCASH" && !validCheckoutPhone(phone)) return res.status(400).json(PHONE_REQUIRED);
  const selectedModules = Array.from(new Set(parsed.data.selectedModules));
  // شركة جديدة مفيهاش خدمات: الإضافة (الكاترينج) لازم معاها خدمتها الأساسية في نفس الطلب
  const addon = addonProblem({ subscribedModules: [], moduleExpirations: {} } as never, selectedModules);
  if (addon) return res.status(400).json(addon);
  // الدولة من السيرفر (الـ IP)، مش اللي الصفحة بعتتها
  const pricing = await getRegionalPricing(visitorCountry(req, country).country);
  const money = await moneyForProvider(orderMoney(extraCompanyAmount(selectedModules, billingCycle, pricingForCycle(pricing, billingCycle)), pricing), provider);

  const tenant = await prisma.tenant.findUnique({ where: { id: req.auth!.tenantId } });
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });

  const cardToken = await savedCardToken(req, provider, parsed.data.savedCardId);
  const order = await prisma.subscriptionOrder.create({
    data: {
      tenantId: tenant.id,
      selectedModules,
      billingCycle,
      ...money,
      country: pricing.country,
      orderType: "EXTRA_COMPANY",
      extraCompanyName: name,
      extraCompanyIndustry: industry,
      paymentProvider: provider,
    },
  });
  const started = await startSubscriptionPayment(order, { userId: req.auth!.userId, phone, cardToken });
  res.status(started.paymentUrl ? 201 : 200).json(started);
});

// شراء باقة رسايل SMS إضافية (2026-12-03): السعر من السيرفر بس (platform_settings.smsPacks)،
// الرصيد بيتضاف مرة واحدة لما الدفع يتأكد (activateSubscriptionOrder)
// packId = باقة جاهزة، أو messages = كمية يكتبها التاجر (السعر برضه من السيرفر)
const smsPackOrderSchema = z.object({
  packId: z.string().trim().min(1).max(20).optional(),
  messages: z.number().int().min(SMS_CUSTOM_PACK.min).max(SMS_CUSTOM_PACK.max).optional(),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  phone: z.string().trim().max(30).optional(),
  savedCardId: z.string().uuid().optional(),
});
checkoutRouter.post("/sms-pack-orders", requireRole("OWNER", "ADMIN"), limitOrders, async (req, res) => {
  const parsed = smsPackOrderSchema.safeParse(req.body);
  if (!parsed.success || (parsed.data.packId === undefined) === (parsed.data.messages === undefined)) return res.status(400).json({ error: "Please choose a pack." });
  const { packId, messages, country, phone } = parsed.data;
  const tenant = await prisma.tenant.findUnique({ where: { id: req.auth!.tenantId } });
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  // من غير خدمة الـ SMS الرصيد مالوش لازمة
  if (!(await isModuleLive(tenant, "sms"))) return res.status(409).json({ error: "Subscribe to the SMS service first, then you can buy more messages.", code: "SMS_NOT_SUBSCRIBED" });
  const { provider } = checkoutProvider();
  if (provider === "SKIPCASH" && !validCheckoutPhone(phone)) return res.status(400).json(PHONE_REQUIRED);
  const visitor = visitorCountry(req, country).country;
  const gone = { error: "This pack isn't available anymore — please refresh the page.", code: "UNKNOWN_PACK" };
  if (packId && !findPack((await getSmsPackPricing(visitor)).packs, packId)) return res.status(400).json(gone);
  // أول شراء بيثبّت دولة الشركة، والسعر بيتحسب على اللي اتثبّت فعلًا
  const pricing = await getSmsPackPricing(visitor, await fixSmsHome(tenant.id, visitor), messages);
  const pack = packId ? findPack(pricing.packs, packId) : pricing.custom;
  if (!pack) return res.status(400).json(gone);
  const money = await moneyForProvider({ ...orderMoney(pack.price, pricing), amountUsd: pack.priceUsd }, provider);
  const cardToken = await savedCardToken(req, provider, parsed.data.savedCardId);
  const order = await prisma.subscriptionOrder.create({
    data: {
      tenantId: tenant.id,
      selectedModules: [],
      billingCycle: "monthly",
      ...money,
      country: pricing.country,
      orderType: "SMS_PACK",
      smsPackId: pack.id,
      smsPackMessages: pack.messages,
      paymentProvider: provider,
    },
  });
  const started = await startSubscriptionPayment(order, { userId: req.auth!.userId, phone, cardToken });
  res.status(started.paymentUrl ? 201 : 200).json(started);
});

// شراء باقة نقاط ذكاء اصطناعي إضافية (2026-12-04): نفس فكرة باقات الـ SMS بالظبط -
// السعر من السيرفر بس (platform_settings.aiCreditPacks)، والنقاط بتتضاف مرة واحدة لما الدفع يتأكد
const aiCreditOrderSchema = z.object({
  packId: z.string().trim().min(1).max(20),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  phone: z.string().trim().max(30).optional(),
  savedCardId: z.string().uuid().optional(),
});
checkoutRouter.post("/ai-credit-orders", requireRole("OWNER", "ADMIN"), limitOrders, async (req, res) => {
  const parsed = aiCreditOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Please choose a pack." });
  const { packId, country, phone } = parsed.data;
  const tenant = await prisma.tenant.findUnique({ where: { id: req.auth!.tenantId } });
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  if (tenant.isPlatformOwner) return res.status(409).json({ error: "Your account already has unlimited credits.", code: "UNLIMITED_CREDITS" });
  if (!(await isModuleLive(tenant, "ai"))) return res.status(409).json({ error: "Subscribe to AI Studio first, then you can buy more credits.", code: "AI_NOT_SUBSCRIBED" });
  const { provider } = checkoutProvider();
  if (provider === "SKIPCASH" && !validCheckoutPhone(phone)) return res.status(400).json(PHONE_REQUIRED);
  const pricing = await getAiCreditPackPricing(visitorCountry(req, country).country);
  const pack = pricing.packs.find((x) => x.id === String(packId).toLowerCase());
  if (!pack) return res.status(400).json({ error: "This pack isn't available anymore — please refresh the page.", code: "UNKNOWN_PACK" });
  const money = await moneyForProvider({ ...orderMoney(pack.price, pricing), amountUsd: pack.priceUsd }, provider);
  const cardToken = await savedCardToken(req, provider, parsed.data.savedCardId);
  const order = await prisma.subscriptionOrder.create({
    data: {
      tenantId: tenant.id,
      selectedModules: [],
      billingCycle: "monthly",
      ...money,
      country: pricing.country,
      orderType: "AI_CREDITS",
      aiCreditPackId: pack.id,
      aiCreditPackCredits: pack.credits,
      paymentProvider: provider,
    },
  });
  const started = await startSubscriptionPayment(order, { userId: req.auth!.userId, phone, cardToken });
  res.status(started.paymentUrl ? 201 : 200).json(started);
});

// الأسعار الفعلية اللي الباك إند بيحاسب بيها - الفرونت بيعرض منها بس
checkoutRouter.get("/pricing", async (req, res) => {
  // نفس الأسعار اللي السوبر أدمن حاطها (أو الافتراضي) - بعملة الدولة وبعد الخصم
  res.json(await getRegionalPricing(visitorCountry(req, req.query.country).country));
});

checkoutRouter.get("/orders", async (req, res) => {
  const orders = await prisma.subscriptionOrder.findMany({
    where: { tenantId: req.auth!.tenantId },
    orderBy: { createdAt: "desc" },
  });
  res.json(orders);
});
