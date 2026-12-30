import { mayAskGateway } from "../../utils/gateway-check-limit";
import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { AppError } from "../../core/errors";
import { isModuleLive } from "../../utils/platform-config";
import { readCatering } from "../catalog/catering";
import { createOrder, confirmOrderPaymentIfPaid, getOrCreateCatalogSettings } from "../catalog/catalog.service";
import { readOptionGroups, pickedOptionsSchema } from "../catalog/menu-options";
import { publicMenuItem } from "../catalog/menu-pricing";
import { getPublicPaymentMethods } from "../checkout/myfatoorah";
import { getRates, moneyOf, rateFor } from "../../utils/money";
import { zodMessage } from "../../utils/validation";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { clientIp } from "../../utils/visitor-country";
import { payerView } from "../../utils/payer-view";
import { assertWaLogin, needsWaLogin } from "../wa-login/wa-login-pages";

// صفحة الكاترينج العامة المستقلة /catering/:slug - محتاجة خدمة الكاترينج بس (مش المنيو)
export const publicCateringRouter = Router();
const cateringOrderLimiter = new SlidingWindowLimiter(envNumber("CATERING_ORDERS_PER_10MIN", 10), 10 * 60_000);

// شغال = اشتراك/تجربة/صاحب المنصة + التاجر مظهر الكاترينج
async function openTenant(slug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug }, include: { branches: true } });
  if (!tenant || !(await isModuleLive(tenant, "catering"))) return null;
  const settings = await getOrCreateCatalogSettings(tenant.id);
  if (!settings.cateringVisible) return null;
  return { tenant, settings };
}

publicCateringRouter.get("/:slug", async (req, res) => {
  const open = await openTenant(req.params.slug);
  if (!open) return res.status(404).json({ error: "Catering page not found" });
  const { tenant, settings } = open;
  const now = new Date();
  const items = await prisma.menuItem.findMany({ where: { tenantId: tenant.id, catering: { not: Prisma.DbNull } }, orderBy: { sortOrder: "asc" } });
  const { currency, rates } = moneyOf(tenant, await getRates());
  const brandName = settings.brandName && settings.brandName !== "My Restaurant" ? settings.brandName : tenant.name;
  res.json({
    tenantId: tenant.id, brandName, logoDataUrl: settings.brandLogoDataUrl, themeColor: settings.themeColor,
    currency, rate: rateFor(currency, rates),
    paymentRequired: settings.paymentRequired, paymentMethods: await getPublicPaymentMethods(tenant.id),
    whatsappLogin: { required: await needsWaLogin(tenant, "catering") },
    packages: items.map(({ soldOutUntil: _su, ...i }) => ({ ...publicMenuItem(i, now), options: readOptionGroups(i.options), catering: readCatering(i.catering) })),
  });
});

const orderSchema = z.object({
  customerName: z.string().trim().min(1).max(120),
  customerPhone: z.string().trim().min(1).max(40),
  items: z.array(z.object({ menuItemId: z.string().uuid(), quantity: z.number().int().positive().max(99).default(1), options: pickedOptionsSchema.optional(), people: z.number().int().positive().max(10000).optional(), tierId: z.string().max(40).optional(), addonIds: z.array(z.string().max(40)).max(12).optional() })).min(1).max(10),
  eventDate: z.string().max(10),
  eventTime: z.string().max(5),
  paymentMethodId: z.string().max(64).optional(),
  note: z.string().trim().max(200).optional(),
  waLoginToken: z.string().max(2000).optional(),
});

publicCateringRouter.post("/:slug/orders", async (req, res) => {
  if (cateringOrderLimiter.hit(clientIp(req))) return res.status(429).json({ error: "Too many orders from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  const open = await openTenant(req.params.slug);
  if (!open) return res.status(404).json({ error: "Catering page not found" });
  const { tenant } = open;
  const branch = tenant.branches[0];
  if (!branch) return res.status(400).json({ error: "This business has no branch set up yet" });
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  await assertWaLogin(tenant, "catering", parsed.data.waLoginToken, parsed.data.customerPhone);
  const { waLoginToken: _wa, ...input } = parsed.data;
  try {
    const frontendBase = process.env.FRONTEND_BASE_URL || "http://localhost:5173";
    const order = await createOrder({
      tenantId: tenant.id, branchId: branch.id, mode: "PICKUP", ...input,
      cateringAllowed: true, cateringOnly: true,
      redirectionUrlBase: `${frontendBase}/catering/${req.params.slug}`,
    });
    res.status(201).json(order);
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    res.status(400).json({ error: err.message });
  }
});

publicCateringRouter.get("/:slug/orders/:id/payment-status", async (req, res) => {
  const tenant = await prisma.tenant.findUnique({ where: { slug: req.params.slug } });
  if (!tenant) return res.status(404).json({ error: "Order not found" });
  const order = await prisma.catalogOrder.findFirst({ where: { id: req.params.id, tenantId: tenant.id, isCatering: true } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  const paymentId = req.query.paymentId as string | undefined;
  if (order.paymentStatus === "AWAITING_PAYMENT" && (paymentId || order.paymentMethodType === "SKIPCASH") && mayAskGateway(req, order.id)) {
    try { return res.json(payerView((await confirmOrderPaymentIfPaid(order.id, paymentId)) as Record<string, unknown>)); }
    catch (err: any) { return res.status(400).json({ error: err.message }); }
  }
  res.json(payerView(order));
});
