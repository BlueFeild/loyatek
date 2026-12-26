import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { getOrCreateCatalogSettings, updateCatalogSettings, createOrder, confirmOrderPaymentIfPaid, markOrderPaidManually } from "./catalog.service";
import { changeTenantCurrency, getRates, MENU_CURRENCY_CODES } from "../../utils/money";
import { addDemoMenu, removeDemoMenu } from "./demo-menu";
import { container } from "../../core/container";
import { DISCOUNT_MAX_PCT, DISCOUNT_MIN_PCT } from "../../utils/discount";
import { BOOKING_FONTS, BOOKING_TEMPLATES, COVER_MAX_CHARS, imageDataUrl, pageStyleSchema } from "../booking/page-design";
import { imageDataUrlSchema } from "../../utils/image-data-url";
import { kitchenOrders, setKitchenStage } from "./kitchen";
import { optionGroupsSchema, pickedOptionsSchema } from "./menu-options";
import { endOfBusinessDay, openingHoursSchema } from "./menu-hours";
import { catalogOpenState, catalogTimezone } from "./catalog.service";
import { isValidTimeZone } from "../../utils/timezone";
import { AppError } from "../../core/errors";
import { Prisma } from "@prisma/client";
import { cateringSchema, formatEventLocal } from "./catering";

// توقيت المحل (المنيو ← الحجز ← قطر) + ميعاد المناسبة مكتوب بيه للوحة الطلبات وشاشة المطبخ
async function withEventLocal<T extends { eventAt?: Date | null }>(tenantId: string, rows: T[]) {
  const cs = await getOrCreateCatalogSettings(tenantId);
  const tz = await catalogTimezone(tenantId, cs.timezone);
  return rows.map((o) => ({ ...o, timezone: tz, eventLocal: formatEventLocal(o.eventAt, tz) }));
}
import { isModuleLive } from "../../utils/platform-config";

// الكاترينج شغال للعملاء؟ (اشتراك/تجربة/صاحب المنصة) - التاجر يشوف الشاشات ويجهّز حتى لو مقفول
async function cateringLiveFor(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  return !!tenant && (await isModuleLive(tenant, "catering"));
}

export const catalogRouter = Router();

// خصم الصنف: نسبة 1-90 (null = من غير خصم) + تاريخ انتهاء اختياري (null = مفتوح)
const discountPctField = z.number().int().min(DISCOUNT_MIN_PCT).max(DISCOUNT_MAX_PCT).nullable().optional();
const discountEndsAtField = z.string().datetime({ offset: true }).nullable().optional();
function discountData(d: { discountPct?: number | null; discountEndsAt?: string | null }) {
  const out: { discountPct?: number | null; discountEndsAt?: Date | null } = {};
  if (d.discountPct !== undefined) out.discountPct = d.discountPct;
  if (d.discountEndsAt !== undefined) out.discountEndsAt = d.discountEndsAt ? new Date(d.discountEndsAt) : null;
  // شيل الخصم = شيل تاريخه كمان
  if (d.discountPct === null) out.discountEndsAt = null;
  return out;
}

catalogRouter.use(requireAuth);

// --- Settings ---

catalogRouter.get("/settings", async (req, res) => {
  const settings = await getOrCreateCatalogSettings(req.auth!.tenantId);
  // openState = بياخد طلبات دلوقتي؟ (للهيرو وزرار الإيقاف)
  res.json({ ...settings, openState: await catalogOpenState(settings), effectiveTimezone: await catalogTimezone(settings.tenantId, settings.timezone), cateringLive: await cateringLiveFor(settings.tenantId) });
});

// إيقاف الطلبات مؤقتًا (زحمة) - أي حد في الفريق. minutes = null يرجّع الطلبات
const pauseSchema = z.object({ minutes: z.union([z.number().int().min(5).max(24 * 60), z.literal("today"), z.null()]) });
catalogRouter.post("/pause", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = pauseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose how long to pause orders" });
  const settings = await getOrCreateCatalogSettings(req.auth!.tenantId);
  const m = parsed.data.minutes;
  const until = m === null ? null : m === "today" ? endOfBusinessDay(await catalogTimezone(settings.tenantId, settings.timezone)) : new Date(Date.now() + m * 60_000);
  const updated = await prisma.catalogSettings.update({ where: { tenantId: req.auth!.tenantId }, data: { ordersPausedUntil: until } });
  res.json({ ...updated, openState: await catalogOpenState(updated) });
});

const updateSettingsSchema = z.object({
  brandName: z.string().optional(),
  brandLogoDataUrl: imageDataUrlSchema().nullable().optional(),
  menuLayout: z.enum(["list", "grid", "gallery", "story"]).optional(),
  dineInEnabled: z.boolean().optional(),
  pickupEnabled: z.boolean().optional(),
  tableNames: z.array(z.string().min(1).max(40)).max(500).optional(),
  merchantEmail: z.string().optional(),
  kitchenWhatsapp: z.string().optional(),
  prepTime: z.number().int().min(5).optional(),
  themeColor: z.string().optional(),
  paymentRequired: z.boolean().optional(),
  posLink: z.string().optional(),
  waMerchantTemplate: z.string().max(1000).optional(),
  waCustomerTemplate: z.string().max(1000).optional(),
  waTemplateLang: z.enum(["en", "ar"]).optional(),
  // عملة المنيو (QAR / EGP / AED / USD / EUR ...)
  currency: z.enum(MENU_CURRENCY_CODES).optional(),
  // شكل المنيو العام (نفس قوالب وخطوط صفحة الحجز)
  pageTemplate: z.enum(BOOKING_TEMPLATES).optional(),
  pageFont: z.enum(BOOKING_FONTS).optional(),
  coverDataUrl: imageDataUrl(COVER_MAX_CHARS, "The cover photo").nullable().optional(),
  pageStyle: pageStyleSchema.nullable().optional(),
  // مواعيد استقبال الطلبات (null = مفتوح دايمًا) + توقيت المحل
  openingHours: openingHoursSchema.nullable().optional(),
  timezone: z.string().max(64).refine(isValidTimeZone, "Unknown time zone").nullable().optional(),
  // إظهار قسم الكاترينج للعملاء (بيشتغل بس لما الخدمة مدفوعة)
  cateringVisible: z.boolean().optional(),
});

catalogRouter.patch("/settings", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  // العملة بقت للشركة كلها (Tenant.displayCurrency) - الأسعار متخزنة بالدولار،
  // فعملة المنيو القديمة بتفضل USD ونسخة قديمة من الفرونت بتغيّر عملة الشركة
  const { currency, ...rest } = parsed.data;
  if (currency) {
    const live = await getRates();
    await prisma.$transaction((tx) => changeTenantCurrency(tx, req.auth!.tenantId, currency, live));
  }
  const settings = await updateCatalogSettings(req.auth!.tenantId, rest);
  res.json({ ...settings, openState: await catalogOpenState(settings), effectiveTimezone: await catalogTimezone(settings.tenantId, settings.timezone), cateringLive: await cateringLiveFor(settings.tenantId) });
});

// --- Categories ---

catalogRouter.get("/categories", async (req, res) => {
  // الكاترينج خدمة مستقلة (/api/catering) - المنيو مايشوفش أقسامه ولا باكدجاته
  const categories = await prisma.menuCategory.findMany({
    where: { tenantId: req.auth!.tenantId, isCatering: false },
    include: { items: { where: { catering: { equals: Prisma.DbNull } }, orderBy: { sortOrder: "asc" } } },
    orderBy: { sortOrder: "asc" },
  });
  res.json(categories);
});

// منيو تجريبي بزرار واحد - عشان التاجر يشوف التصميمات الأربعة شغالة ويجرّب
catalogRouter.post("/demo-menu", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  res.status(201).json(await addDemoMenu(req.auth!.tenantId));
});

catalogRouter.delete("/demo-menu", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  res.json(await removeDemoMenu(req.auth!.tenantId));
});

const createCategorySchema = z.object({ name: z.string().min(1), isCatering: z.boolean().optional() });

catalogRouter.post("/categories", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createCategorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const count = await prisma.menuCategory.count({ where: { tenantId: req.auth!.tenantId } });
  const category = await prisma.menuCategory.create({
    data: { tenantId: req.auth!.tenantId, name: parsed.data.name, isCatering: parsed.data.isCatering ?? false, sortOrder: count },
  });
  res.status(201).json(category);
});

const updateCategorySchema = z.object({ name: z.string().optional(), coverImageDataUrl: imageDataUrlSchema().nullable().optional(), isCatering: z.boolean().optional(), hidden: z.boolean().optional() });

catalogRouter.patch("/categories/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = updateCategorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const category = await prisma.menuCategory.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!category) return res.status(404).json({ error: "Category not found" });

  const updated = await prisma.menuCategory.update({ where: { id: category.id }, data: parsed.data });
  res.json(updated);
});

catalogRouter.delete("/categories/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const category = await prisma.menuCategory.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!category) return res.status(404).json({ error: "Category not found" });

  await prisma.menuCategory.delete({ where: { id: category.id } });
  res.json({ ok: true });
});

// --- Menu Items ---

const createItemSchema = z.object({
  categoryId: z.string().uuid(),
  name: z.string().min(1),
  description: z.string().optional(),
  price: z.number().min(0),
  // صورة الصنف ممكن تتبعت مع الإضافة نفسها (التاجر بيختارها قبل ما يدوس Add)
  photoDataUrl: z.string().regex(/^data:image\/(png|jpeg|webp|gif);base64,/, "Use a PNG, JPG, WebP or GIF photo").max(6_000_000).optional(),
  discountPct: discountPctField,
  discountEndsAt: discountEndsAtField,
  options: optionGroupsSchema.optional(),
  // باكدج كاترينج (null/فاضي = صنف عادي)
  catering: cateringSchema.nullable().optional(),
});

catalogRouter.post("/items", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createItemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const category = await prisma.menuCategory.findFirst({
    where: { id: parsed.data.categoryId, tenantId: req.auth!.tenantId },
  });
  if (!category) return res.status(404).json({ error: "Category not found" });

  const count = await prisma.menuItem.count({ where: { categoryId: category.id } });
  const { discountPct, discountEndsAt, options, catering, ...fields } = parsed.data;
  const item = await prisma.menuItem.create({
    data: { tenantId: req.auth!.tenantId, ...fields, ...(options?.length ? { options } : {}), ...(catering ? { catering } : {}), ...discountData({ discountPct, discountEndsAt }), sortOrder: count },
  });
  res.status(201).json(item);
});

const updateItemSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  price: z.number().min(0).optional(),
  photoDataUrl: imageDataUrlSchema().nullable().optional(),
  discountPct: discountPctField,
  discountEndsAt: discountEndsAtField,
  // اختيارات الصنف ([] أو null = من غير اختيارات)
  options: optionGroupsSchema.nullable().optional(),
  // "خلص": off = متاح، today = لحد بكرة الصبح، on = لحد ما أرجّعه
  soldOut: z.enum(["off", "today", "on"]).optional(),
  // مخفي عن الزباين (الصنف بيفضل في اللوحة)
  hidden: z.boolean().optional(),
  // تحويل بين صنف عادي وباكدج كاترينج (null = صنف عادي)
  catering: cateringSchema.nullable().optional(),
});

catalogRouter.patch("/items/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = updateItemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const item = await prisma.menuItem.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!item) return res.status(404).json({ error: "Item not found" });

  const { discountPct, discountEndsAt, options, soldOut, catering, ...fields } = parsed.data;
  const extra: Prisma.MenuItemUpdateInput = {};
  if (catering !== undefined) extra.catering = catering ? catering : Prisma.DbNull;
  if (options !== undefined) extra.options = options && options.length ? options : Prisma.DbNull;
  if (soldOut === "off") Object.assign(extra, { soldOut: false, soldOutUntil: null });
  if (soldOut === "on") Object.assign(extra, { soldOut: true, soldOutUntil: null });
  if (soldOut === "today") {
    const cs = await getOrCreateCatalogSettings(req.auth!.tenantId);
    Object.assign(extra, { soldOut: true, soldOutUntil: endOfBusinessDay(await catalogTimezone(cs.tenantId, cs.timezone)) });
  }
  const updated = await prisma.menuItem.update({ where: { id: item.id }, data: { ...fields, ...extra, ...discountData({ discountPct, discountEndsAt }) } });
  res.json(updated);
});

// خصم على كل الأصناف مرة واحدة (pct = null يشيل الخصم من الكل) - أصناف الشركة دي بس
const bulkDiscountSchema = z.object({
  discountPct: z.number().int().min(DISCOUNT_MIN_PCT).max(DISCOUNT_MAX_PCT).nullable(),
  discountEndsAt: discountEndsAtField,
  categoryId: z.string().uuid().optional(),
});

catalogRouter.post("/items/discount", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = bulkDiscountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const tenantId = req.auth!.tenantId;
  if (parsed.data.categoryId) {
    const category = await prisma.menuCategory.findFirst({ where: { id: parsed.data.categoryId, tenantId } });
    if (!category) return res.status(404).json({ error: "Category not found" });
  }
  const result = await prisma.menuItem.updateMany({
    where: { tenantId, ...(parsed.data.categoryId ? { categoryId: parsed.data.categoryId } : {}) },
    data: {
      discountPct: parsed.data.discountPct,
      discountEndsAt: parsed.data.discountPct && parsed.data.discountEndsAt ? new Date(parsed.data.discountEndsAt) : null,
    },
  });
  res.json({ updated: result.count });
});

catalogRouter.delete("/items/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const item = await prisma.menuItem.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!item) return res.status(404).json({ error: "Item not found" });

  await prisma.menuItem.delete({ where: { id: item.id } });
  res.json({ ok: true });
});

// --- Orders ---

catalogRouter.get("/orders", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 0, 200);
  const orders = await prisma.catalogOrder.findMany({
    where: { tenantId: req.auth!.tenantId, isCatering: false },
    include: { items: true },
    orderBy: { createdAt: "desc" },
    ...(limit > 0 ? { take: limit } : {}),
  });
  res.json(await withEventLocal(req.auth!.tenantId, orders));
});

const createOrderSchema = z.object({
  branchId: z.string().uuid(),
  mode: z.enum(["DINE_IN", "PICKUP"]),
  tableLabel: z.string().min(1).optional(),
  readyTime: z.number().int().optional(),
  customerName: z.string().trim().min(1).max(100),
  customerPhone: z.string().trim().min(1).max(30),
  items: z.array(z.object({ menuItemId: z.string().uuid(), quantity: z.number().int().positive().max(99), options: pickedOptionsSchema.optional(), people: z.number().int().positive().max(10000).optional() })).min(1).max(60),
  paymentMethodId: z.string().max(64).optional(),
  note: z.string().trim().max(200).optional(),
  eventDate: z.string().max(10).optional(),
  eventTime: z.string().max(5).optional(),
});

catalogRouter.post("/orders",async (req, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const frontendBase = process.env.FRONTEND_BASE_URL || "http://localhost:5173";
    const order = await createOrder({
      tenantId: req.auth!.tenantId,
      ...parsed.data,
      cateringAllowed: false,
      redirectionUrlBase: `${frontendBase}/catalog`,
    });
    res.status(201).json(order);
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    res.status(400).json({ error: err.message });
  }
});

catalogRouter.post("/orders/:id/mark-paid", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  try {
    res.json(await markOrderPaidManually(req.auth!.tenantId, req.params.id));
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    res.status(400).json({ error: err.message });
  }
});

// الطلب جاهز + رسالة واتساب للعميل
catalogRouter.post("/orders/:id/ready", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  res.json(await container.orderReady.markReady(req.auth!.tenantId, req.params.id));
});

// --- شاشة المطبخ ---
// الطلبات اللي وصلت المطبخ (جديد / بيتحضّر / جاهز) - أي حد في الفريق يشوفها
catalogRouter.get("/kitchen", async (req, res) => {
  res.json({ orders: await withEventLocal(req.auth!.tenantId, await kitchenOrders(req.auth!.tenantId)), serverTime: new Date().toISOString() });
});

// بيتحضّر / رجوع لجديد / اتسلّم - "جاهز" هي POST /orders/:id/ready (عشان رسالة الواتساب)
catalogRouter.post("/orders/:id/stage", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = z.object({ action: z.enum(["preparing", "new", "complete"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose preparing, new or complete" });
  res.json(await setKitchenStage(req.auth!.tenantId, req.params.id, parsed.data.action));
});

catalogRouter.get("/orders/:id/payment-status", async (req, res) => {
  const order = await prisma.catalogOrder.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!order) return res.status(404).json({ error: "Order not found" });

  const paymentId = req.query.paymentId as string | undefined;
  // SkipCash: بنسأل برقم الدفعة المتخزن عندنا (مش محتاجين paymentId في الرابط)
  if (order.paymentStatus === "AWAITING_PAYMENT" && (paymentId || order.paymentMethodType === "SKIPCASH")) {
    try {
      const updated = await confirmOrderPaymentIfPaid(order.id, paymentId);
      return res.json(updated);
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
  }

  res.json(order);
});
