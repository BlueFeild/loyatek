import { AppError } from "../../core/errors";
import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { isModuleLive } from "../../utils/platform-config";
import { basePrice, cateringSchema, formatEventLocal, readCatering } from "../catalog/catering";
import { catalogTimezone, getOrCreateCatalogSettings, markOrderPaidManually } from "../catalog/catalog.service";
import { imageDataUrlSchema } from "../../utils/image-data-url";
import { container } from "../../core/container";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { photoFromUrl } from "./photo-from-url";

// خدمة الكاترينج المستقلة (2026-12-10): مش محتاجة اشتراك المنيو خالص.
// الباكدجات متخزنة كأصناف menu_items جوه قسم isCatering (أقل مخاطرة + نفس منطق التسعير والطلب)،
// لكن المنيو (لوحة وعام) مابيشوفهاش، والإدارة هنا بس.
export const cateringRouter = Router();
cateringRouter.use(requireAuth, requireModule("catering"));

const PACKAGE_WHERE = (tenantId: string) => ({ tenantId, catering: { not: Prisma.DbNull } });

async function cateringCategoryId(tenantId: string) {
  const c = await prisma.menuCategory.findFirst({ where: { tenantId, isCatering: true }, orderBy: { sortOrder: "asc" } });
  if (c) return c.id;
  const made = await prisma.menuCategory.create({ data: { tenantId, name: "Catering", isCatering: true, hidden: true, sortOrder: 9999 } });
  return made.id;
}

async function liveFor(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  return !!tenant && (await isModuleLive(tenant, "catering"));
}

cateringRouter.get("/overview", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const [settings, packages, tenant] = await Promise.all([
    getOrCreateCatalogSettings(tenantId),
    prisma.menuItem.findMany({ where: PACKAGE_WHERE(tenantId), orderBy: { sortOrder: "asc" } }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true, name: true } }),
  ]);
  res.json({
    visible: settings.cateringVisible, paymentRequired: settings.paymentRequired, live: await liveFor(tenantId), slug: tenant?.slug,
    brandName: settings.brandName, logoDataUrl: settings.brandLogoDataUrl, timezone: await catalogTimezone(tenantId, settings.timezone), packages,
  });
});

cateringRouter.patch("/settings", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  // paymentRequired مشترك مع المنيو (نفس طرق الدفع)
  const parsed = z.object({ visible: z.boolean().optional(), paymentRequired: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the settings" });
  await getOrCreateCatalogSettings(req.auth!.tenantId);
  const s = await prisma.catalogSettings.update({ where: { tenantId: req.auth!.tenantId }, data: {
    ...(parsed.data.visible !== undefined ? { cateringVisible: parsed.data.visible } : {}),
    ...(parsed.data.paymentRequired !== undefined ? { paymentRequired: parsed.data.paymentRequired } : {}),
  } });
  res.json({ visible: s.cateringVisible, paymentRequired: s.paymentRequired });
});

const discountPct = z.number().int().min(1).max(90).nullable().optional();
const packageSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  price: z.number().min(0).max(1_000_000).optional(),
  photoDataUrl: imageDataUrlSchema().nullable().optional(),
  discountPct,
  catering: cateringSchema,
});

cateringRouter.post("/packages", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = packageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Check the package" });
  const tenantId = req.auth!.tenantId;
  const categoryId = await cateringCategoryId(tenantId);
  const count = await prisma.menuItem.count({ where: { categoryId } });
  const { catering, ...d } = parsed.data;
  const item = await prisma.menuItem.create({
    data: { tenantId, categoryId, name: d.name, description: d.description ?? "", price: basePrice(catering, d.price) ?? 0, photoDataUrl: d.photoDataUrl ?? null, discountPct: d.discountPct ?? null, catering, sortOrder: count },
  });
  res.status(201).json(item);
});

cateringRouter.patch("/packages/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = packageSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Check the package" });
  const own = await prisma.menuItem.findFirst({ where: { id: req.params.id, ...PACKAGE_WHERE(req.auth!.tenantId) } });
  if (!own) return res.status(404).json({ error: "Package not found" });
  const { discountPct: pct, ...rest } = parsed.data;
  const item = await prisma.menuItem.update({
    where: { id: own.id },
    data: { ...rest, ...(rest.catering ? { price: basePrice(rest.catering, rest.price) } : readCatering(own.catering)?.pricing === "tiers" ? { price: undefined } : {}), ...(pct !== undefined ? { discountPct: pct, ...(pct === null ? { discountEndsAt: null } : {}) } : {}) },
  });
  res.json(item);
});

// صورة من رابط: السيرفر بينزّلها (رابط https عام بس، من غير تحويلات) ويرجّعها للمتصفح يقصّها ويحفظها مع الباقة
const photoUrlLimiter = new SlidingWindowLimiter(envNumber("CATERING_PHOTO_URL_PER_10MIN", 30), 10 * 60_000);
cateringRouter.post("/photo-from-url", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = z.object({ url: z.string().trim().url().max(2000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Paste the full link of the photo (it starts with https://)." });
  if (photoUrlLimiter.hit(req.auth!.tenantId)) return res.status(429).json({ error: "Too many photos from links. Please wait a few minutes." });
  try { res.json({ dataUrl: await photoFromUrl(parsed.data.url) }); }
  catch (e) { throw e instanceof AppError ? e : new AppError(422, "PHOTO_URL_FAILED", "Couldn't get a photo from this link. Save the photo on your device and upload it."); }
});

cateringRouter.delete("/packages/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const own = await prisma.menuItem.findFirst({ where: { id: req.params.id, ...PACKAGE_WHERE(req.auth!.tenantId) } });
  if (!own) return res.status(404).json({ error: "Package not found" });
  // باكدج عليه طلبات: بنخفيه بدل ما نمسحه (الطلبات القديمة تفضل سليمة)
  const used = await prisma.orderItem.count({ where: { menuItemId: own.id } });
  if (used > 0) await prisma.menuItem.update({ where: { id: own.id }, data: { catering: Prisma.DbNull, categoryId: await cateringCategoryId(own.tenantId) } });
  else await prisma.menuItem.delete({ where: { id: own.id } });
  res.json({ ok: true });
});

// طلبات الكاترينج بس (المنيو والمطبخ مابيشوفوهاش)
cateringRouter.get("/orders", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const cs = await getOrCreateCatalogSettings(tenantId);
  const tz = await catalogTimezone(tenantId, cs.timezone);
  const orders = await prisma.catalogOrder.findMany({ where: { tenantId, isCatering: true }, include: { items: true }, orderBy: { createdAt: "desc" }, take: 200 });
  res.json(orders.map((o) => ({ ...o, timezone: tz, eventLocal: formatEventLocal(o.eventAt, tz) })));
});

async function ownOrder(tenantId: string, id: string) {
  return prisma.catalogOrder.findFirst({ where: { id, tenantId, isCatering: true } });
}

cateringRouter.post("/orders/:id/mark-paid", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  if (!(await ownOrder(req.auth!.tenantId, req.params.id))) return res.status(404).json({ error: "Order not found" });
  try { res.json(await markOrderPaidManually(req.auth!.tenantId, req.params.id)); } catch (err: any) { if (err instanceof AppError) throw err; res.status(400).json({ error: err.message }); }
});

// جاهز (رسالة واتساب لو متوصل - وإلا بيسكت) / اتسلّم
cateringRouter.post("/orders/:id/stage", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = z.object({ action: z.enum(["ready", "done"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose ready or done" });
  const tenantId = req.auth!.tenantId;
  const order = await ownOrder(tenantId, req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status === "CANCELLED") return res.status(409).json({ error: "This order was cancelled." });
  if (parsed.data.action === "ready") {
    try { await container.orderReady.markReady(tenantId, order.id); }
    catch { await prisma.catalogOrder.updateMany({ where: { id: order.id, tenantId, readyAt: null }, data: { readyAt: new Date() } }); }
  } else {
    await prisma.catalogOrder.updateMany({ where: { id: order.id, tenantId, completedAt: null }, data: { completedAt: new Date(), readyAt: order.readyAt ?? new Date() } });
  }
  res.json(await prisma.catalogOrder.findFirst({ where: { id: order.id, tenantId }, include: { items: true } }));
});
