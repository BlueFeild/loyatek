import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { getOrCreateCatalogSettings, createOrder, confirmOrderPaymentIfPaid, catalogOpenState } from "./catalog.service";
import { pickedOptionsSchema, readOptionGroups } from "./menu-options";
import { isSoldOut } from "./menu-hours";
import { AppError } from "../../core/errors";
import { Prisma } from "@prisma/client";
import { readCatering } from "./catering";
import { isModuleLive } from "../../utils/platform-config";
import { getTenantPaymentMethods } from "../checkout/myfatoorah";
import { publicPaymentMethods } from "../payment-settings/payment-methods";
import { getRates, isCurrencyCode, rateFor } from "../../utils/money";
import { zodMessage } from "../../utils/validation";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { clientIp } from "../../utils/visitor-country";

const menuOrderLimiter = new SlidingWindowLimiter(envNumber("MENU_ORDERS_PER_10MIN", 20), 10 * 60_000);
import { publicMenuItem } from "./menu-pricing";
import { payerView } from "../../utils/payer-view";
import { promoCodes } from "../promo/promo.wiring";
import { assertWaLogin, needsWaLogin } from "../wa-login/wa-login-pages";

// راوتر عام بالكامل - مفيهوش requireAuth خالص، لأن العميل اللي بيسكان
// الـ QR على الترابيزة معندوش حساب ولا هيسجّل دخول. العزل هنا بيتم عن
// طريق الـ slug الفريد لكل شركة بدل التوكن.
export const publicCatalogRouter = Router();

// الكاترينج ظاهر للعملاء = الخدمة مدفوعة (أو تجربة/صاحب المنصة) + التاجر مفعّل الإظهار
async function cateringOpen(tenant: Parameters<typeof isModuleLive>[0], visible: boolean) {
  return visible && (await isModuleLive(tenant, "catering"));
}

export async function findTenantBySlug(slug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug }, include: { branches: true } });
  // الرابط العام بيشتغل بس لو الكتالوج مشترك فيه فعليًا وماكانش انتهى
  // (مش وقت التجربة المجانية) - عشان محدش يستخدم حساب تجريبي أو اشتراك
  // منتهي كنظام طلبات حقيقي شغال
  // شغال = اشتراك (شامل أيام السماح) والحساب مش موقوف
  if (!tenant || !(await isModuleLive(tenant, "catalog"))) return null;
  return tenant;
}

publicCatalogRouter.get("/:slug/settings", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Menu not found" });

  const settings = await getOrCreateCatalogSettings(tenant.id);
  // طرق الدفع اللي العميل يختار منها (من غير اللينكات نفسها)
  const paymentMethods = publicPaymentMethods(await getTenantPaymentMethods(tenant.id));
  // إيميل التاجر ورقم واتساب المطبخ وقوالب الرسايل ماتطلعش للعامة
  const { merchantEmail: _e, kitchenWhatsapp: _k, waMerchantTemplate: _m, waCustomerTemplate: _c, posLink: _p, openingHours, ordersPausedUntil: _pu, timezone: _tz, ...publicSettings } = settings;
  // بياخد طلبات دلوقتي؟ (مقفول / إيقاف مؤقت + إمتى يفتح)
  const openState = await catalogOpenState(settings);
  // الأسعار متخزنة بالدولار - المنيو بيعرضها بعملة الشركة بالسعر ده
  const rates = await getRates();
  const currency = isCurrencyCode(tenant.displayCurrency) ? tenant.displayCurrency : "USD";
  // فيه أكواد خصم شغالة؟ → شاشة الطلب تعرض خانة "عندك كود خصم؟"
  const promoCodesOn = await promoCodes.hasLive(tenant.id, "menu");
  const cateringOn = await cateringOpen(tenant, settings.cateringVisible);
  res.json({ ...publicSettings, cateringVisible: cateringOn, openingHours, openState, brandNameFromTenant: tenant.name, paymentMethods, currency, rate: rateFor(currency, rates), promoCodes: promoCodesOn, whatsappLogin: { required: await needsWaLogin(tenant, "menu") } });
});

publicCatalogRouter.get("/:slug/categories", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Menu not found" });

  const cs = await getOrCreateCatalogSettings(tenant.id);
  const cateringOn = await cateringOpen(tenant, cs.cateringVisible);
  // المخفي ماييظهرش أبدًا، والكاترينج (قسم أو باكدج) بس لو مدفوع + التاجر مظهره
  const categories = (
    await prisma.menuCategory.findMany({
      where: { tenantId: tenant.id, hidden: false, ...(cateringOn ? {} : { isCatering: false }) },
      include: { items: { where: cateringOn ? {} : { catering: { equals: Prisma.DbNull } }, orderBy: { sortOrder: "asc" } } },
      orderBy: { sortOrder: "asc" },
    })
  ).filter((c) => c.items.length > 0 || !c.isCatering);
  // كل صنف: السعر الأصلي + الخصم الشغال + السعر النهائي
  const now = new Date();
  // soldOut = محسوب دلوقتي (لو "خلص النهارده" عدّى يرجع متاح)، والاختيارات السليمة بس
  res.json(categories.map((c) => ({ ...c, items: c.items.map(({ soldOutUntil: _su, ...i }) => ({ ...publicMenuItem(i, now), soldOut: isSoldOut({ soldOut: i.soldOut, soldOutUntil: _su }, now), options: readOptionGroups(i.options), catering: readCatering(i.catering) })) })));
});

const createOrderSchema = z.object({
  mode: z.enum(["DINE_IN", "PICKUP"]),
  // فاضي = مااختارش ترابيزة (بنرفض بس لو Dine-in ومافيش ترابيزة، برسالة واضحة)
  tableLabel: z.string().trim().max(40).optional().transform((v) => v || undefined),
  readyTime: z.number().int().optional(),
  customerName: z.string().min(1),
  customerPhone: z.string().min(1),
  // حد معقول للطلب الواحد (قبل كده الكمية كانت مفتوحة) - تدقيق COM-07
  items: z.array(z.object({ menuItemId: z.string().uuid(), quantity: z.number().int().positive().max(99), options: pickedOptionsSchema.optional(), people: z.number().int().positive().max(10000).optional() })).min(1).max(60),
  // ميعاد المناسبة (لو فيه باكدج كاترينج) بتوقيت المحل
  eventDate: z.string().max(10).optional(),
  eventTime: z.string().max(5).optional(),
  paymentMethodId: z.string().max(64).optional(),
  note: z.string().trim().max(200).optional(),
  // كود خصم (اختياري) - بيتحقق منه السيرفر
  promoCode: z.string().trim().max(40).optional(),
  // توكن تأكيد رقم الواتساب (لو التاجر طالبه على المنيو)
  waLoginToken: z.string().max(2000).optional(),
});

// العميل الحقيقي بيبعت الطلب من هنا - بدون أي توكن، السعر بيتاخد من
// قاعدة البيانات فعليًا نفس منطق النسخة اللي محتاجة تسجيل دخول
publicCatalogRouter.post("/:slug/orders", async (req, res) => {
  // كل طلب بيبعت رسايل واتساب مدفوعة - حد لكل جهاز (تدقيق COM-07)
  if (menuOrderLimiter.hit(clientIp(req))) {
    return res.status(429).json({ error: "Too many orders from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  }
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Menu not found" });

  const branch = tenant.branches[0];
  if (!branch) return res.status(400).json({ error: "This store has no branch set up yet" });

  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  // التاجر طالب تأكيد رقم الواتساب: لازم توكن سليم لنفس الرقم
  await assertWaLogin(tenant, "menu", parsed.data.waLoginToken, parsed.data.customerPhone);
  if (parsed.data.mode === "DINE_IN") {
    const cs = await getOrCreateCatalogSettings(tenant.id);
    // الترابيزة مطلوبة بس لو الأكل في المحل شغّال (الصفحة مش بتعرض اختيار الترابيزة غير ساعتها)
    if (cs.dineInEnabled && cs.tableNames.length > 0 && !parsed.data.tableLabel) return res.status(400).json({ error: "Please choose your table number first." });
    // الترابيزة لازم تكون من ترابيزات المحل (مش أي اسم مكتوب)
    if (parsed.data.tableLabel && cs.tableNames.length > 0 && !cs.tableNames.includes(parsed.data.tableLabel)) {
      return res.status(400).json({ error: "This table isn't on the list — please scan the QR on your table again." });
    }
  }

  try {
    const frontendBase = process.env.FRONTEND_BASE_URL || "http://localhost:5173";
    const { waLoginToken: _wa, ...orderInput } = parsed.data;
    const order = await createOrder({
      tenantId: tenant.id,
      branchId: branch.id,
      ...orderInput,
      enforceOpenHours: true,
      cateringAllowed: await cateringOpen(tenant, (await getOrCreateCatalogSettings(tenant.id)).cateringVisible),
      redirectionUrlBase: `${frontendBase}/menu/${req.params.slug}`,
    });
    res.status(201).json(order);
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    res.status(400).json({ error: err.message });
  }
});

// العميل بيرجع من MyFatoorah بعد الدفع - بنتأكد من الحالة الحقيقية
// بالسؤال المباشر لـ MyFatoorah (بمفتاح التاجر)
publicCatalogRouter.get("/:slug/orders/:id/payment-status", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Menu not found" });

  const order = await prisma.catalogOrder.findFirst({ where: { id: req.params.id, tenantId: tenant.id } });
  if (!order) return res.status(404).json({ error: "Order not found" });

  const paymentId = req.query.paymentId as string | undefined;
  // SkipCash: بنسأل برقم الدفعة المتخزن عندنا (مش محتاجين paymentId في الرابط)
  if (order.paymentStatus === "AWAITING_PAYMENT" && (paymentId || order.paymentMethodType === "SKIPCASH")) {
    try {
      const updated = await confirmOrderPaymentIfPaid(order.id, paymentId);
      return res.json(payerView(updated as Record<string, unknown>));
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
  }

  res.json(payerView(order));
});
