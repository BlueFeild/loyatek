import { devOrigins } from "../../utils/dev-origins";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { isModuleLive } from "../../utils/platform-config";
import { container } from "../../core/container";
import { getOrCreateWhatsappSettings } from "../whatsapp/whatsapp.service";
import { clientIp as visitorIp } from "../../utils/visitor-country";
import { PAGE_MODULE, WA_LOGIN_PAGES, needsWaLogin, requiredPages, saveRequiredPages, syncBookingFlag } from "./wa-login-pages";
import { AppError } from "../../core/errors";
import { loginTemplateStatus, submitLoginTemplate } from "./wa-login.gateway";
import { emitEvent } from "../integrations/events";
import { buildWaLoginReport, WaLoginService } from "./wa-login.service";
import { ledgerSmsOtpSender } from "./wa-login.sms";
import { countryForPhone } from "../whatsapp/meta-rates";
import { WA_LOGIN_FLOWS, WA_LOGIN_PURPOSES } from "./wa-login-flows";
import { buildCostRows } from "./wa-login-costs";
import { smsProvider, smsStore } from "./wa-login.sms";

// C: بديل الـ SMS لكود الدخول
container.waLogin.smsSender = ledgerSmsOtpSender();

// ---------- التاجر (جوه السيستم) ----------
export const waLoginRouter = Router();
waLoginRouter.use(requireAuth, requireModule("walogin"));

const ORIGIN = z.string().trim().toLowerCase().regex(/^https:\/\/[a-z0-9.-]+(:\d+)?$/, "Write the website like https://www.example.com (no path)");
const settingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    requireOnBooking: z.boolean().optional(),
    siteOrigins: z.array(ORIGIN).max(10).optional(),
    templateLang: z.enum(["en", "ar"]).optional(),
    smsFallback: z.boolean().optional(),
    flows: z.array(z.enum(WA_LOGIN_FLOWS)).max(WA_LOGIN_FLOWS.length).optional(),
  })
  .strict();

waLoginRouter.get("/", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const [settings, wa, tenant] = await Promise.all([
    container.waLoginStore.settings(tenantId),
    getOrCreateWhatsappSettings(tenantId),
    prisma.tenant.findUnique({ where: { id: tenantId }, }),
  ]);
  const [extra, smsLive, sms] = await Promise.all([
    container.waLoginStore.extraNumbers(tenantId),
    tenant ? isModuleLive(tenant, "sms") : false,
    smsStore.account(tenantId),
  ]);
  const template = await loginTemplateStatus(tenantId, settings.templateLang);
  const usage = await container.waLoginStore.usage(tenantId, new Date(Date.now() - 30 * 24 * 3600 * 1000));
  // خطوة "جرّب على موبايلك" في قايمة التجهيز: فيه كود تجريبي وصل فعلًا؟ (الكود اللي ماوصلش بيتمسح)
  const lastTest = await prisma.waLoginCode.findFirst({ where: { tenantId, source: "test" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  res.json({
    settings,
    whatsappConnected: Boolean(wa.isConnected),
    whatsappNumber: wa.displayPhoneNumber ?? null,
    template,
    usage,
    test: { sent: Boolean(lastTest), at: lastTest?.createdAt ?? null },
    slug: tenant?.slug ?? "",
    businessName: tenant?.name ?? "",
    phoneNumberId: wa.metaPhoneNumberId ?? null,
    wabaId: wa.metaWabaId ?? null,
    // الأكواد بتطلع من الرقم الأساسي دايمًا (القالب معتمد عليه)
    numbers: [
      ...(wa.isConnected || wa.displayPhoneNumber ? [{ id: "main", label: wa.verifiedName ?? tenant?.name ?? "", display: wa.displayPhoneNumber ?? null, connected: Boolean(wa.isConnected), main: true }] : []),
      ...extra.map((n) => ({ id: n.id, label: n.label, display: n.displayPhoneNumber, connected: n.isConnected, main: false })),
    ],
    sms: { subscribed: smsLive, ready: Boolean(smsProvider()), balance: sms.balance, unlimited: Boolean(sms.unlimited) },
  });
});

waLoginRouter.patch("/", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid settings" });
  const data = { ...parsed.data, ...(parsed.data.siteOrigins ? { siteOrigins: Array.from(new Set(parsed.data.siteOrigins)) } : {}) };
  const saved = await container.waLoginStore.saveSettings(req.auth!.tenantId, data);
  // B: الفرونت القديم بيبعت requireOnBooking بس → نزامن قايمة الصفحات
  if (parsed.data.requireOnBooking !== undefined) await syncBookingFlag(req.auth!.tenantId, parsed.data.requireOnBooking);
  res.json(saved);
});

// B: الصفحات اللي بتطلب كود (سويتش لكل صفحة؛ الصفحة اللي الشركة مش مشتركة فيها مقفولة)
waLoginRouter.get("/pages", async (req, res) => {
  res.json(await pagesView(req.auth!.tenantId));
});

waLoginRouter.put("/pages", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = z.object({ pages: z.array(z.enum(WA_LOGIN_PAGES)).max(WA_LOGIN_PAGES.length) }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Pick pages from the list." });
  await saveRequiredPages(req.auth!.tenantId, parsed.data.pages);
  res.json(await pagesView(req.auth!.tenantId));
});

async function pagesView(tenantId: string) {
  const [tenant, pages] = await Promise.all([prisma.tenant.findUnique({ where: { id: tenantId } }), requiredPages(tenantId)]);
  const list = await Promise.all(
    WA_LOGIN_PAGES.map(async (id) => ({ id, required: pages.includes(id), subscribed: tenant ? await isModuleLive(tenant, PAGE_MODULE[id]) : false }))
  );
  return { pages: list };
}

waLoginRouter.post("/template", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const settings = await container.waLoginStore.settings(req.auth!.tenantId);
  try {
    res.json(await submitLoginTemplate(req.auth!.tenantId, settings.templateLang));
  } catch (err) {
    if (err instanceof AppError) throw err;
    res.status(400).json({ error: err instanceof Error ? err.message : "Couldn't send the template to Meta" });
  }
});

// كود تجريبي على رقم التاجر نفسه (بيشتغل حتى لو الخدمة لسه مقفولة)
// ---------- C: التقرير + الأرقام الممنوعة ----------
waLoginRouter.get("/report", async (req, res) => {
  const days = String(req.query.days) === "30" ? 30 : 7;
  const tenantId = req.auth!.tenantId;
  const now = new Date();
  const since = new Date(now.getTime() - days * 86400000);
  since.setUTCHours(0, 0, 0, 0);
  const [rows, rates] = await Promise.all([container.waLoginStore.attemptsSince(tenantId, since), container.metaRatesService.estimator()]);
  res.json(
    buildWaLoginReport(rows, {
      days,
      now,
      rateFor: (phone) => {
        const country = countryForPhone(phone);
        return { country, rate: rates.rateFor(country, "authentication") };
      },
    })
  );
});

// الاستهلاك الفعلي + رسوم Meta التقديرية: آخر 30 يوم باليوم، أو آخر 12 شهر بالشهر
waLoginRouter.get("/costs", async (req, res) => {
  const group = req.query.group === "month" ? "month" : "day";
  const now = new Date();
  const since = group === "month" ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29));
  const [groups, rates] = await Promise.all([container.waLoginStore.usageGroups(req.auth!.tenantId, since, group), container.metaRatesService.estimator()]);
  res.json({ group, currency: "USD", ...buildCostRows(groups, (prefix) => rates.rateFor(countryForPhone(prefix), "authentication")) });
});

const blockManagers = requireRole("OWNER", "ADMIN", "MANAGER");
waLoginRouter.get("/blocks", blockManagers, async (req, res) => {
  res.json({ items: await container.waLoginStore.listBlocks(req.auth!.tenantId) });
});
const blockSchema = z.object({ phone: z.string().min(6).max(32).optional(), attemptId: z.string().uuid().optional(), reason: z.string().trim().max(200).optional() });
waLoginRouter.post("/blocks", blockManagers, async (req, res) => {
  const parsed = blockSchema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.phone && !parsed.data.attemptId)) return res.status(400).json({ error: "Enter the number to block." });
  const tenantId = req.auth!.tenantId;
  let phone: string | null;
  if (parsed.data.attemptId) {
    // من التقرير: الرقم بتاع المحاولة دي (في نفس الشركة بس)
    phone = await container.waLoginStore.phoneOfAttempt(tenantId, parsed.data.attemptId);
    if (!phone) return res.status(404).json({ error: "Not found" });
  } else {
    phone = WaLoginService.normalizePhone(parsed.data.phone!);
  }
  res.status(201).json(await container.waLoginStore.addBlock(tenantId, phone, parsed.data.reason || null));
});
waLoginRouter.delete("/blocks/:id", blockManagers, async (req, res) => {
  const ok = await container.waLoginStore.removeBlock(req.auth!.tenantId, req.params.id);
  if (!ok) return res.status(404).json({ error: "Not found" });
  res.json({ ok: true });
});

waLoginRouter.post("/test", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const phone = String(req.body?.phone ?? "");
  const purpose = z.enum(WA_LOGIN_PURPOSES).optional().safeParse(req.body?.purpose);
  if (!purpose.success) return res.status(400).json({ error: "Pick one of the scenarios.", code: "BAD_PURPOSE" });
  res.json(await container.waLogin.start({ tenantId: req.auth!.tenantId, phone, ip: clientIp(req), source: "test", purpose: purpose.data }));
});

// التاجر يجرّب كتابة الكود اللي وصله (من غير ما نرجّع توكن)
waLoginRouter.post("/test/verify", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter the code from WhatsApp." });
  const r = await container.waLogin.verify({ tenantId: req.auth!.tenantId, phone: parsed.data.phone, code: parsed.data.code, purpose: parsed.data.purpose });
  res.json({ verified: true, purpose: r.purpose });
});

// ---------- العامة (صفحة الحجز + موقع التاجر) ----------
export const publicWaLoginRouter = Router({ mergeParams: true });

function clientIp(req: Request): string | null {
  // clientIp = X-Real-IP / آخر X-Forwarded-For (اللي بروكسي Railway ضافه). أول X-Forwarded-For كان
  // بيكتبه الزائر نفسه، فكان بيغيّره كل طلب ويعدّي الحد (رسائل كود مدفوعة بلا حد)
  return visitorIp(req).slice(0, 64) || null;
}

const ownOrigins = () =>
  [
    ...devOrigins(),
    ...(process.env.ALLOWED_ORIGINS ?? "").split(","),
    process.env.FRONTEND_BASE_URL ?? "",
  ]
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

async function liveTenant(slug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (!tenant || !(await isModuleLive(tenant, "walogin"))) return null;
  return tenant;
}

// CORS خاص: مواقعنا + المواقع اللي التاجر كتبها بنفسه بس (عشان محدش يبعت أكواد على حسابه من أي موقع)
publicWaLoginRouter.use("/:slug", async (req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin) {
    let allowed = ownOrigins().includes(origin);
    if (!allowed) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: req.params.slug }, select: { id: true } });
      if (tenant) allowed = (await container.waLoginStore.settings(tenant.id)).siteOrigins.includes(origin.toLowerCase());
    }
    if (!allowed) return res.status(403).json({ error: "This website isn't allowed to use WhatsApp login for this business." });
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Max-Age", "600");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

const purposeSchema = z.enum(WA_LOGIN_PURPOSES).optional();
const startSchema = z.object({ phone: z.string().min(6).max(32), source: z.enum(["booking", "site", "menu", "store", "tickets", "wallet", "properties", "catering"]).optional(), purpose: purposeSchema });
const verifySchema = z.object({ phone: z.string().min(6).max(32), code: z.string().min(4).max(12), source: z.string().trim().max(32).optional(), purpose: purposeSchema });
const badPurpose = (err: z.ZodError) => err.issues.some((i) => i.path[0] === "purpose");
const BAD_PURPOSE = { error: "Unknown purpose. Use login, reset_password or booking.", code: "BAD_PURPOSE" };

publicWaLoginRouter.post("/:slug/start", async (req, res) => {
  const tenant = await liveTenant(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "WhatsApp login isn't available for this business." });
  const parsed = startSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badPurpose(parsed.error) ? BAD_PURPOSE : { error: "Enter your WhatsApp number." });
  res.json(await container.waLogin.start({ tenantId: tenant.id, phone: parsed.data.phone, ip: clientIp(req), source: parsed.data.source ?? "site", purpose: parsed.data.purpose }));
});

publicWaLoginRouter.post("/:slug/verify", async (req, res) => {
  const tenant = await liveTenant(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "WhatsApp login isn't available for this business." });
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badPurpose(parsed.error) ? BAD_PURPOSE : { error: "Enter the code from WhatsApp." });
  const result = await container.waLogin.verify({ tenantId: tenant.id, phone: parsed.data.phone, code: parsed.data.code, purpose: parsed.data.purpose });
  // حدث للـ webhook بتاع التاجر (Zapier / السيستم بتاعه): عميل أكّد رقمه
  const source = /^[a-z_-]{1,32}$/.test(parsed.data.source ?? "") ? parsed.data.source! : "site";
  emitEvent(tenant.id, "customer.verified", { phone: "+" + result.phone, at: new Date().toISOString(), source, purpose: result.purpose });
  res.json(result);
});

// موقع التاجر يتأكد من التوكن على السيرفر بتاعه.
// من غير ?purpose = توكن دخول (أو تأكيد حجز) بس. لإعادة كلمة السر لازم ?purpose=reset_password،
// وساعتها توكن الدخول العادي مرفوض
publicWaLoginRouter.get("/:slug/me", async (req, res) => {
  const tenant = await liveTenant(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "WhatsApp login isn't available for this business." });
  const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  const want = purposeSchema.safeParse(req.query.purpose);
  if (!want.success) return res.status(400).json(BAD_PURPOSE);
  const claims = container.waLogin.readClaims(tenant.id, token, want.data);
  if (!claims) {
    // توكن سليم بس لسبب تاني؟ كود واضح للمبرمج
    const other = WA_LOGIN_PURPOSES.some((p) => container.waLogin.readClaims(tenant.id, token, p));
    return res.status(401).json(other ? { error: "This token was issued for a different purpose.", code: "WRONG_PURPOSE" } : { error: "Not signed in, or the sign-in expired.", code: "TOKEN_INVALID" });
  }
  res.json({ phone: "+" + claims.phone, verified: true, purpose: claims.purpose, tokenId: claims.id, expiresAt: claims.expiresAt });
});

// صفحة الحجز: هل التاجر طالب تأكيد الرقم؟
// (القديم - بقى بيقرا قايمة الصفحات)
export async function bookingNeedsWaLogin(tenant: Parameters<typeof isModuleLive>[0] & { id: string }) {
  return needsWaLogin(tenant, "booking");
}
export { needsWaLogin };
