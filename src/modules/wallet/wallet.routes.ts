import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { getOrCreateWalletSettings, updateWalletSettings, adjustCustomerBalance } from "./wallet.service";
import { getOrCreateWhatsappSettings, sendWhatsappTestMessage } from "../whatsapp/whatsapp.service";
import {
  WalletFlowError,
  addStampByCode,
  changePointsByCode,
  listRecentActivity,
  redeemRewardByCode,
  resolveActor,
  scanByCode,
} from "./wallet-scan.service";
import { googlePreview, queueGoogleDesignSync, queuePassSync } from "./wallet-pass.service";
import { appleWallet, queueAppleDesignUpdate, queueApplePassUpdate } from "./apple-wallet/apple-wallet.wiring";
import { notifyAfterStamp, sendCardLink } from "./wallet-notify";
import { walletCardUrl } from "./wallet-card";
import { loadGoogleWalletConfig } from "./google-wallet.service";
import { imageDataUrlSchema } from "../../utils/image-data-url";
import { DEFAULT_WA, studioOf, studioSchema } from "./wallet-studio";
import { createMember, memberLevel } from "./wallet-members";
import { zodMessage } from "../../utils/validation";

export const walletRouter = Router();

// memberCode (الكود اللي في الـ QR) سرّي عن الموظفين نفسهم: لو ظهر في
// قايمة العملاء، أي موظف كان هيقدر يختم أو يسلّم هدية من غير ما العميل
// يكون موجود - وده بالظبط اللي الـ scan بيمنعه
function withoutCode<T extends { memberCode?: unknown }>(customer: T) {
  const { memberCode: _hidden, ...rest } = customer;
  return rest;
}

walletRouter.use(requireAuth);

// --- Settings ---

// الاستوديو بيرجع دايمًا كامل (المحفوظ أو الافتراضي). ?lang = لغة القيم الافتراضية بس
function settingsView(settings: any, lang?: unknown) {
  const l = lang === "ar" || lang === "en" ? lang : undefined;
  return { ...settings, studio: studioOf(settings, l), studioSaved: settings.studio !== null, messageDefaults: DEFAULT_WA[l ?? (settings.waTemplateLang === "ar" ? "ar" : "en")], appleWallet: appleWallet().enabled(), googleWallet: !!loadGoogleWalletConfig() };
}

walletRouter.get("/settings", async (req, res) => {
  const settings = await getOrCreateWalletSettings(req.auth!.tenantId);
  // appleWallet = متظبط على السيرفر ولا لأ (سطر الحالة في صفحة التصميم)
  res.json(settingsView(settings, req.query.lang));
});

const updateSettingsSchema = z.object({
  engine: z.enum(["stamp", "points", "tier", "cashback"]).optional(),
  stampCount: z.number().int().min(1).optional(),
  pointsRate: z.number().int().min(1).optional(),
  cashbackPct: z.number().int().min(1).optional(),
  expirationDays: z.number().int().min(1).optional(),
  rewardText: z.string().min(1).max(80).optional(),
  allowOverrides: z.boolean().optional(),
  cardLayout: z.enum(["classic", "minimal", "badge", "split"]).optional(),
  themeColor: z.string().optional(),
  logoDataUrl: imageDataUrlSchema().nullable().optional(),
  centerLabel: z.string().optional(),
  centerIconDataUrl: imageDataUrlSchema().nullable().optional(),
  // أيقونة أو أكتر مفصولة بمسافة ("☕ ❤") - بتتبادل على الكارت
  stampGlyph: z.string().max(200).optional(),
  stampIconDataUrl: imageDataUrlSchema().nullable().optional(),
  // صور الأختام المرفوعة (PNG/JPEG صغيرة بيعملها الفرونت) - حد أقصى 6
  stampIconImages: z
    .array(z.object({ id: z.string().regex(/^[a-z0-9]{1,16}$/i), dataUrl: z.string().regex(/^data:image\/(png|jpeg);base64,/).max(400_000) }))
    .max(6)
    .optional(),
  centerBorderThickness: z.number().int().min(0).max(4).optional(),
  centerRingColor: z.string().optional(),
  centerInnerGlow: z.boolean().optional(),
  showDecorCircles: z.boolean().optional(),
  decorCircles: z.array(z.object({ label: z.string().max(40), image: imageDataUrlSchema(600_000).nullable() })).max(12).optional(),
  termsText: z.string().max(4000).optional(),
  studio: studioSchema.optional(),
  // رسايل الواتساب التلقائية + لغتها
  waNotify: z.boolean().optional(),
  waTemplateLang: z.enum(["en", "ar"]).optional(),
});

// المعاينة الحية: التعديلات اللي لسه ما اتحفظتش + عميل تجريبي → نفس البطاقة اللي هتوصل للموبايل (مابتحفظش حاجة)
const previewSchema = z.object({
  platform: z.enum(["apple", "google"]),
  settings: updateSettingsSchema,
  sample: z.object({ name: z.string().max(60), balance: z.number().int().min(0).max(100_000_000), points: z.number().int().min(0).max(100_000_000), code: z.string().max(40) }),
});
walletRouter.post("/card-preview", async (req, res) => {
  const parsed = previewSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const { platform, settings: draft, sample } = parsed.data;
  const [saved, tenant] = await Promise.all([
    getOrCreateWalletSettings(req.auth!.tenantId),
    prisma.tenant.findUniqueOrThrow({ where: { id: req.auth!.tenantId }, select: { name: true, slug: true } }),
  ]);
  const settings = { ...saved, ...draft } as any;
  res.json(platform === "google" ? googlePreview(tenant.name, settings, sample) : appleWallet().preview({ tenant: { name: tenant.name, slug: tenant.slug ?? "" }, settings, rewardsAvailable: 0 }, sample));
});

walletRouter.patch("/settings", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });

  const settings = await updateWalletSettings(req.auth!.tenantId, parsed.data);
  // كروت Apple Wallet اللي على الموبايلات تاخد الشكل الجديد
  queueAppleDesignUpdate(req.auth!.tenantId);
  queueGoogleDesignSync(req.auth!.tenantId);
  res.json(settingsView(settings, req.query.lang));
});

// --- Customers ---

walletRouter.get("/customers", async (req, res) => {
  const [customers, settings] = await Promise.all([
    prisma.walletCustomer.findMany({ where: { tenantId: req.auth!.tenantId }, orderBy: { createdAt: "desc" } }),
    getOrCreateWalletSettings(req.auth!.tenantId),
  ]);
  const studio = studioOf(settings);
  res.json(customers.map((c) => withLevel(studio, c)));
});

function withLevel(studio: ReturnType<typeof studioOf>, c: any) {
  const { tier, next } = memberLevel(studio, c);
  return { ...withoutCode(c), tierId: tier.id, tierName: tier.name, nextTier: next ? { name: next.name, remaining: next.remaining } : null };
}

const createCustomerSchema = z.object({
  name: z.string().trim().min(2),
  phone: z.string().trim().min(4),
  tierId: z.string().max(24).nullable().optional(),
});

walletRouter.post("/customers", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = createCustomerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });

  try {
    const customer = await createMember(req.auth!.tenantId, parsed.data);
    res.status(201).json(withLevel(studioOf(await getOrCreateWalletSettings(req.auth!.tenantId)), customer));
    // العميل اللي الموظف ضافه بيوصله لينك كارته على الواتساب (لو مفعّل)
    void sendCardLink(req.auth!.tenantId, customer.id).catch(() => {});
  } catch (err: any) {
    if (err.code === "P2002") {
      return res.status(400).json({ error: "A customer with this phone number is already registered" });
    }
    throw err;
  }
});

const adjustSchema = z.object({ delta: z.number().int().min(-1000).max(1000).refine((n) => n !== 0, "delta can't be 0") });

walletRouter.post("/customers/:id/adjust", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = adjustSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  // التعديل اليدوي ممنوع لو صاحب الشغل قافله من الإعدادات (قبل كده كان مقفول في الواجهة بس) - تدقيق COM-06
  const walletSettings = await getOrCreateWalletSettings(req.auth!.tenantId);
  if (!walletSettings.allowOverrides) {
    return res.status(403).json({ error: "Manual changes are turned off for this loyalty card — turn them on in the card settings first." });
  }
  try {
    const actor = await resolveActor(req.auth!.userId, req.auth!.role);
    const customer = await adjustCustomerBalance(req.auth!.tenantId, req.params.id, parsed.data.delta, actor);
    queuePassSync(customer.id);
    queueApplePassUpdate(req.auth!.tenantId, customer.id);
    res.json(withLevel(studioOf(walletSettings), customer));
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// تحديد مستوى العميل باليد (null = يتحسب من نقاطه)
walletRouter.patch("/customers/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = z.object({ tierId: z.string().max(24).nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const tenantId = req.auth!.tenantId;
  const studio = studioOf(await getOrCreateWalletSettings(tenantId));
  if (parsed.data.tierId && !studio.tiers.some((t) => t.id === parsed.data.tierId)) return res.status(400).json({ error: "This level no longer exists" });
  const done = await prisma.walletCustomer.updateMany({ where: { id: req.params.id, tenantId }, data: { manualTierId: parsed.data.tierId } });
  if (!done.count) return res.status(404).json({ error: "Customer not found" });
  const customer = await prisma.walletCustomer.findFirst({ where: { id: req.params.id, tenantId } });
  queuePassSync(req.params.id);
  queueApplePassUpdate(tenantId, req.params.id);
  res.json(withLevel(studio, customer));
});

// --- Scan → Stamp → Redeem ---
// الموظف بيعمل scan لـ QR اللي ظاهر عند العميل (أو بيكتب الكود يدوي)،
// والختم والهدية بيتحسبوا بس من خلال الكود ده - مش بالتليفون ولا بالـ id.
// كل حركة بتتسجّل باسم الموظف في سجل المراجعة

// كود الـ QR السري، أو رمز العضوية القصير (VIP-10001) لو العميل ماعرفش يفتح البطاقة
const codeSchema = z.object({ code: z.string().trim().min(4).max(128) });
const pointsSchema = codeSchema.extend({
  amount: z.number().positive().max(1_000_000).optional(),
  points: z.number().int().min(-10_000_000).max(1_000_000).refine((n) => n !== 0).optional(),
}).refine((d) => (d.amount === undefined) !== (d.points === undefined), "Enter the bill amount or the number of points");
const SCAN_ROLES = ["OWNER", "ADMIN", "MANAGER", "STAFF"] as const;

function sendFlowError(res: any, err: unknown) {
  if (err instanceof WalletFlowError) return res.status(err.status).json({ error: err.message });
  throw err;
}

walletRouter.post("/scan", requireRole(...SCAN_ROLES), async (req, res) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Please scan or enter a valid member code" });
  try {
    res.json(await scanByCode(req.auth!.tenantId, parsed.data.code, { userId: req.auth!.userId, name: "", role: req.auth!.role }));
  } catch (err) {
    sendFlowError(res, err);
  }
});

// برنامج النقاط / الكاش باك: إضافة أو استبدال
walletRouter.post("/points", requireRole(...SCAN_ROLES), async (req, res) => {
  const parsed = pointsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  try {
    const { code, ...input } = parsed.data;
    const actor = await resolveActor(req.auth!.userId, req.auth!.role);
    const result = await changePointsByCode(req.auth!.tenantId, code, input, actor);
    queuePassSync(result.customer.id);
    queueApplePassUpdate(req.auth!.tenantId, result.customer.id);
    if (result.delta > 0) void notifyAfterStamp(req.auth!.tenantId, result.customer.id, 0).catch((e) => console.warn("[wallet-notify]", e?.message ?? e));
    res.json(result);
  } catch (err) {
    sendFlowError(res, err);
  }
});

walletRouter.post("/stamp", requireRole(...SCAN_ROLES), async (req, res) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Please scan or enter a valid member code" });
  try {
    const actor = await resolveActor(req.auth!.userId, req.auth!.role);
    const result = await addStampByCode(req.auth!.tenantId, parsed.data.code, actor);
    queuePassSync(
      result.customer.id,
      result.rewardsEarned > 0 ? { kind: "earned", label: result.rewardText } : undefined
    );
    queueApplePassUpdate(req.auth!.tenantId, result.customer.id);
    // رسالة للعميل ("ختم جديد 5 من 9" / "هديتك جاهزة") - مانستناهاش
    void notifyAfterStamp(req.auth!.tenantId, result.customer.id, result.rewardsEarned).catch((e) => console.warn("[wallet-notify]", e?.message ?? e));
    res.json(result);
  } catch (err) {
    sendFlowError(res, err);
  }
});

walletRouter.post("/redeem", requireRole(...SCAN_ROLES), async (req, res) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Please scan or enter a valid member code" });
  try {
    const actor = await resolveActor(req.auth!.userId, req.auth!.role);
    const result = await redeemRewardByCode(req.auth!.tenantId, parsed.data.code, actor);
    queuePassSync(result.customer.id, { kind: "redeemed" });
    queueApplePassUpdate(req.auth!.tenantId, result.customer.id);
    res.json(result);
  } catch (err) {
    sendFlowError(res, err);
  }
});

// سجل مين عمل إيه على كروت العملاء - للمدير/المالك بس
walletRouter.get("/activity", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const limit = Number(req.query.limit) || 50;
  res.json(await listRecentActivity(req.auth!.tenantId, limit));
});

// إرسال واتساب حقيقي فعلي عن طريق نفس حساب Meta المتصل بموديول
// WhatsApp Automation - مفيش حساب منفصل مطلوب لبطاقة الولاء، بيستخدم
// نفس الاتصال. لو الحساب مش متصل، بيرفض بصراحة بدل ما يتظاهر إنه بعت
// لينك "كارتي" للعميل (نسخ / واتساب من موبايل الموظف)
walletRouter.get("/customers/:id/card-link", async (req, res) => {
  const customer = await prisma.walletCustomer.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId }, select: { id: true } });
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  const tenant = await prisma.tenant.findUnique({ where: { id: req.auth!.tenantId }, select: { slug: true } });
  res.json({ url: walletCardUrl(tenant?.slug ?? "", customer.id) });
});

// ابعت للعميل لينك كارته على الواتساب (من رقم الشركة)
walletRouter.post("/customers/:id/notify", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const customer = await prisma.walletCustomer.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId }, select: { id: true, phone: true } });
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  const result = await sendCardLink(req.auth!.tenantId, customer.id, { force: true });
  if (result === "not_connected") return res.status(400).json({ error: "Connect your WhatsApp number first (WhatsApp CRM page).", code: "WHATSAPP_NOT_CONNECTED" });
  if (result === "failed") return res.status(400).json({ error: "WhatsApp didn't deliver it. If the customer hasn't written to you in the last 24 hours, the loyalty messages must be approved by Meta first.", code: "SEND_FAILED" });
  res.json({ ok: true, via: result, message: `Card link sent to ${customer.phone}` });
});
