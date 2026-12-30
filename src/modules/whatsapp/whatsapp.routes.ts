import { Router, type Request } from "express";
import { markConversationRead, unreadByPhone, unreadSummary } from "./inbox-alerts";
import { customerCard } from "./customer-card";
import crypto from "crypto";
import { z } from "zod";
import { readSheet, SHEET_LIMITS } from "./safe-sheet";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { assertTenantOwns } from "../../utils/tenant-owned";
import {
  getOrCreateWhatsappSettings,
  getUnifiedContacts,
  sendWhatsappTestMessage,
  sendWhatsappTextMessage,
  uploadWhatsappAudio,
  sendWhatsappAudioMessage,
  createWhatsappTemplate,
  getWhatsappTemplateStatus,
  uploadTemplateHeaderImage,
  verifyWhatsappConnection,
  recordWhatsappMessage,
  isMetaTestNumber,
  sendWhatsappTemplate,
} from "./whatsapp.service";
import { HELLO_WORLD_ID, HELLO_WORLD_TEXT, listInboxTemplates, renderTemplateText, templateParamCount } from "./inbox-templates";
import { categoryForTemplate } from "./meta-rates";
import { container } from "../../core/container";
import {
  FOOTER_MAX,
  HEADER_MAX_BYTES,
  MAX_CARDS,
  MAX_STANDARD_BUTTONS,
  buildCarouselCreateComponents,
  buildSendComponents,
  buildStandardCreateComponents,
  carouselCardSchema,
  carouselCardsProblem,
  headerTypeForMime,
  needsRichSend,
  normalizeStandardButtons,
  renderTemplatePreview,
  standardButtonSchema,
  type StandardButton,
  sendTemplateComponents,
  templateVarCount,
  uploadTemplateImages,
  type StoredCard,
} from "./rich-templates";
import { embeddedSignupConfig, exchangeSignupCode, findWabaPhoneNumber, registerPhoneNumber, subscribeAppToWaba } from "./embedded-signup";
import { contactBookRouter } from "./contact-book.routes";
import { aiAgentRouter } from "./ai-agent.routes";
import { flowRouter } from "./flow.routes";
import { sequenceRouter } from "./sequence.routes";
import { inboxToolsRouter } from "./inbox-tools.routes";
import { whatsappNumbersRouter } from "./whatsapp-numbers.routes";
import { offersRouter } from "./offers";
import { accountHealthRouter } from "./account-health.routes";
import { whatsappMediaRouter } from "./media.routes";
import { whatsappChatFilesRouter } from "./chat-files.routes";
import { reachRouter } from "./reach.routes";
import { audienceRouter } from "./audience.routes";
import { campaignDraftsRouter } from "./campaign-drafts.routes";
import { PrismaContactBookRepository } from "./contact-book.repository";
import { normalizePhone, normalizeTags } from "./contact-book.service";
import { RETARGET_GROUPS, RETARGET_LABEL, pickRetarget, summarizeCampaign } from "./campaign-report";
import { summarizeWhatsapp } from "./analytics";
import { BOOKING_TEMPLATE_PURPOSES, LOYALTY_TEMPLATE_PURPOSES,
  STORE_TEMPLATE_PURPOSES,
  ensureStoreTemplates,
  PROPERTY_TEMPLATE_PURPOSES, TICKET_TEMPLATE_PURPOSES, ensureTicketTemplates,
  CHAT_TEMPLATE_PURPOSES,
  ensureChatTemplates,
  ensurePropertyTemplates, ORDER_TEMPLATE_PURPOSES, ensureBookingTemplates, ensureLoyaltyTemplates, ensureOrderTemplates, getApprovedBookingTemplate, type ManagedTemplatePurpose, type TemplateLang } from "./booking-templates";
import { publicApiBaseUrl } from "../../utils/public-url";
import { NUMBER_TAKEN_MESSAGE, phoneNumberTakenElsewhere } from "./number-ownership";

export const whatsappRouter = Router();

whatsappRouter.use(requireAuth);

// واتساب CRM خدمة مدفوعة: قبل كده /api/whatsapp كله كان مفتوح لأي شركة (تدقيق أمني MSG-04).
// المفتوح من غير اشتراك = ربط الرقم بس + رسايل الحجز/الطلبات (خدمات تانية بتستخدم نفس الربط)
const WHATSAPP_CONNECTION_PATHS = ["/settings", "/verify", "/test-message", "/register-number", "/embedded-signup", "/disconnect", "/health", "/booking-templates", "/order-templates", "/loyalty-templates", "/store-templates", "/property-templates", "/ticket-templates"];
const whatsappCrmGate = requireModule("whatsapp");
whatsappRouter.use((req, res, next) => {
  if (WHATSAPP_CONNECTION_PATHS.some((p) => req.path === p || req.path.startsWith(p + "/"))) return next();
  return whatsappCrmGate(req, res, next);
});

// دفتر جهات الاتصال (تاجز + إلغاء اشتراك) - /api/whatsapp/contact-book
whatsappRouter.use("/contact-book", contactBookRouter);
// موظف الذكاء الاصطناعي - /api/whatsapp/ai-agent
whatsappRouter.use("/ai-agent", aiAgentRouter);
whatsappRouter.use("/flows", flowRouter);
whatsappRouter.use("/sequences", sequenceRouter);
whatsappRouter.use("/inbox-tools", inboxToolsRouter);
whatsappRouter.use("/numbers", whatsappNumbersRouter);
whatsappRouter.use("/offers", offersRouter);
// صحة الحساب (اسم العرض / الجودة / حد المحادثات / توثيق البيزنس) - /api/whatsapp/health
whatsappRouter.use("/health", accountHealthRouter);
// مكتبة الوسائط + تتبع الوصول + جمهور الحملة (معاينة وتثبيت)
whatsappRouter.use("/media", whatsappMediaRouter);
whatsappRouter.use("/chat-files", whatsappChatFilesRouter);
whatsappRouter.use("/reach", reachRouter);
whatsappRouter.use("/audience", audienceRouter);
whatsappRouter.use("/campaign-drafts", campaignDraftsRouter);

// --- Settings (ربط حساب Meta الحقيقي) ---

// لينك الـ webhook العام اللي التاجر بيحطه في تطبيقه على Meta
// (تدقيق COM-13: مابقاش بيثق في الـ Host اللي جاي من الطلب على الإنتاج - utils/public-url.ts)
function apiBase(req: Request) {
  return publicApiBaseUrl(req);
}

// كل تاجر ليه لينك webhook سري + Verify Token (بيتعملوا أول مرة بس)
async function ensureWebhookKeys(tenantId: string) {
  const s = await getOrCreateWhatsappSettings(tenantId);
  if (s.webhookKey && s.webhookVerifyToken) return s;
  return prisma.whatsappSettings.update({
    where: { tenantId },
    data: { webhookKey: s.webhookKey ?? crypto.randomBytes(24).toString("hex"), webhookVerifyToken: s.webhookVerifyToken ?? crypto.randomBytes(16).toString("hex") },
  });
}

// مفيش أي سر بيرجع للفرونت إند (لا الـ token ولا الـ App Secret) - بس حالة الربط
const canManageConnection = (req: Request) => ["OWNER", "ADMIN"].includes(req.auth?.role ?? "");

function settingsView(s: Awaited<ReturnType<typeof getOrCreateWhatsappSettings>>, req: Request) {
  return {
    isConnected: s.isConnected,
    hasAccessToken: !!s.metaAccessToken,
    hasPhoneNumberId: !!s.metaPhoneNumberId,
    hasWabaId: !!s.metaWabaId,
    hasAppId: !!s.metaAppId,
    hasAppSecret: !!s.metaAppSecret,
    phoneNumberId: s.metaPhoneNumberId,
    wabaId: s.metaWabaId,
    appId: s.metaAppId,
    displayPhoneNumber: s.displayPhoneNumber,
    verifiedName: s.verifiedName,
    lastVerifiedAt: s.lastVerifiedAt,
    lastVerifyError: s.lastVerifyError,
    // رابط الـ webhook وكلمة التحقق بتوعه للمالك/الأدمن بس (تدقيق MSG-09)
    webhookUrl: s.webhookKey && canManageConnection(req) ? `${apiBase(req)}/api/public/whatsapp/webhook/${s.webhookKey}` : null,
    webhookVerifyToken: canManageConnection(req) ? s.webhookVerifyToken : null,
    lastWebhookAt: s.lastWebhookAt,
    botEnabled: s.botEnabled,
    botFallbackReply: s.botFallbackReply,
  };
}

// تأكيد حقيقي من Meta وتحديث حالة الربط
async function runVerify(tenantId: string) {
  const s = await getOrCreateWhatsappSettings(tenantId);
  if (!s.metaAccessToken || !s.metaPhoneNumberId) {
    return prisma.whatsappSettings.update({ where: { tenantId }, data: { isConnected: false, lastVerifyError: "Add the access token and phone number ID first." } });
  }
  if (await phoneNumberTakenElsewhere(tenantId, s.metaPhoneNumberId)) {
    return prisma.whatsappSettings.update({ where: { tenantId }, data: { isConnected: false, lastVerifyError: NUMBER_TAKEN_MESSAGE } });
  }
  const v = await verifyWhatsappConnection(s.metaAccessToken, s.metaPhoneNumberId, s.metaWabaId);
  return prisma.whatsappSettings.update({
    where: { tenantId },
    data: v.ok
      ? { isConnected: true, displayPhoneNumber: v.displayPhoneNumber ?? null, verifiedName: v.verifiedName ?? null, lastVerifiedAt: new Date(), lastVerifyError: null }
      : { isConnected: false, lastVerifyError: v.error ?? "Meta rejected the connection" },
  });
}

whatsappRouter.get("/settings", async (req, res) => {
  const settings = await ensureWebhookKeys(req.auth!.tenantId);
  res.json(settingsView(settings, req));
});

const updateSettingsSchema = z.object({
  metaAccessToken: z.string().trim().min(1).optional(),
  metaPhoneNumberId: z.string().trim().regex(/^\d{5,30}$/, "Phone number ID is a long number from Meta (not the phone itself)").optional(),
  metaWabaId: z.string().trim().regex(/^\d{5,30}$/, "WABA ID is a long number from Meta").optional(),
  metaAppId: z.string().trim().regex(/^\d{5,30}$/, "App ID is a long number from Meta").optional(),
  metaAppSecret: z.string().trim().regex(/^[a-f0-9]{16,64}$/i, "App Secret looks wrong — copy it from Meta App → Settings → Basic").optional(),
  botEnabled: z.boolean().optional(),
  botFallbackReply: z.string().max(1000).optional(),
});

// الحفظ بيدمج مع القديم (حقل مش مبعوت = بيفضل زي ما هو)، وبعد تغيير بيانات
// الربط بنسأل Meta فورًا هل هي صح
whatsappRouter.patch("/settings", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid settings" });

  await ensureWebhookKeys(req.auth!.tenantId);
  await prisma.whatsappSettings.update({ where: { tenantId: req.auth!.tenantId }, data: parsed.data });
  const touchedCredentials = ["metaAccessToken", "metaPhoneNumberId", "metaWabaId"].some((k) => k in parsed.data);
  const updated = touchedCredentials ? await runVerify(req.auth!.tenantId) : await getOrCreateWhatsappSettings(req.auth!.tenantId);
  // الربط اليدوي (Edit credentials): نشترك في رسايل حساب الواتساب زي زرار فيسبوك بالظبط،
  // غير كده Meta ممكن ماتبعتش رسايل العملاء الداخلة للمنصة
  if (touchedCredentials && updated.isConnected && updated.metaAccessToken && updated.metaWabaId) {
    const sub = await subscribeAppToWaba(updated.metaAccessToken, updated.metaWabaId);
    if (!sub.ok) console.warn(`[whatsapp] subscribe app to WABA failed for tenant ${req.auth!.tenantId}: ${sub.error}`);
  }
  res.json(settingsView(updated, req));
});

// فك ربط رقم الواتساب: بيشيل المفتاح والرقم من الشركة (المنصة تبطّل تبعت أو تستقبل عليه).
// المحادثات والقوالب والبوت بيفضلوا محفوظين، ويتربط رقم تاني وقت ما تحبي
whatsappRouter.post("/disconnect", requireRole("OWNER", "ADMIN"), async (req, res) => {
  await getOrCreateWhatsappSettings(req.auth!.tenantId);
  await prisma.whatsappSettings.update({
    where: { tenantId: req.auth!.tenantId },
    data: {
      metaAccessToken: null,
      metaPhoneNumberId: null,
      metaWabaId: null,
      isConnected: false,
      displayPhoneNumber: null,
      verifiedName: null,
      lastVerifiedAt: null,
      lastVerifyError: null,
    },
  });
  res.json(settingsView(await getOrCreateWhatsappSettings(req.auth!.tenantId), req));
});

// --- Embedded Signup (ربط الواتساب من نافذة Meta من غير نسخ IDs وتوكن) ---

// القيم العامة اللي الصفحة محتاجاها عشان تفتح نافذة Meta (من غير أي سر)
whatsappRouter.get("/embedded-signup/config", (_req, res) => {
  res.json(embeddedSignupConfig());
});

const embeddedCompleteSchema = z.object({
  code: z.string().trim().min(10).max(2000),
  wabaId: z.string().trim().regex(/^\d{5,30}$/, "Meta didn't send a valid WhatsApp Business Account ID"),
  // في ربط تطبيق الموبايل ممكن يجي فاضي - بنجيبه من Meta
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, "Meta didn't send a valid phone number ID").optional(),
  // الرقم شغال على تطبيق واتساب Business وهيفضل شغال عليه (Coexistence)
  coexistence: z.boolean().optional(),
});

// بعد ما التاجر يخلص في نافذة Meta: نبدّل الكود بتوكن، نشترك في رسايل الحساب،
// نفعّل الرقم، ونحفظ ونتأكد من الربط - كل ده من غير ما التاجر ينسخ حاجة
whatsappRouter.post("/embedded-signup/complete", requireRole("OWNER", "ADMIN"), async (req, res) => {
  if (!embeddedSignupConfig().enabled) return res.status(400).json({ error: "Connecting with Facebook isn't set up yet — use the manual setup below." });
  const parsed = embeddedCompleteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid data from Meta" });
  const { code, wabaId, coexistence } = parsed.data;
  let phoneNumberId = parsed.data.phoneNumberId;
  const tenantId = req.auth!.tenantId;

  const exchanged = await exchangeSignupCode(code);
  if (!exchanged.ok || !exchanged.token) return res.status(400).json({ error: `Meta didn't accept the sign-in: ${exchanged.error}` });
  const token = exchanged.token;
  if (!phoneNumberId) {
    const found = await findWabaPhoneNumber(token, wabaId);
    if (!found.ok || !found.phoneNumberId) return res.status(400).json({ error: found.error ?? "Meta didn't send the phone number" });
    phoneNumberId = found.phoneNumberId;
  }

  const warnings: string[] = [];
  const sub = await subscribeAppToWaba(token, wabaId);
  if (!sub.ok) warnings.push(`Incoming messages: ${sub.error}`);
  // في Coexistence الرقم متسجّل على التطبيق - التفعيل (register) كان هيفصله من الموبايل
  if (!coexistence) {
    const reg = await registerPhoneNumber(token, phoneNumberId);
    if (!reg.ok && !/already|registered/i.test(reg.error ?? "")) warnings.push(`Number activation: ${reg.error}`);
  }

  await ensureWebhookKeys(tenantId);
  await prisma.whatsappSettings.update({
    where: { tenantId },
    data: { metaAccessToken: token, metaPhoneNumberId: phoneNumberId, metaWabaId: wabaId, metaAppId: process.env.META_APP_ID?.trim() || null },
  });
  const updated = await runVerify(tenantId);
  if (!updated.isConnected) return res.status(400).json({ error: updated.lastVerifyError ?? "Meta rejected the connection", warnings });
  res.json({ ...settingsView(updated, req), warnings });
});

// تفعيل الرقم على Cloud API (register) - مطلوب مرة واحدة للرقم الحقيقي اللي
// اتضاف من لوحة Meta. الـ PIN = التحقق بخطوتين للرقم (6 أرقام)
const registerSchema = z.object({ pin: z.string().regex(/^\d{6}$/, "The PIN must be exactly 6 digits") });
whatsappRouter.post("/register-number", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN" });
  const s = await getOrCreateWhatsappSettings(req.auth!.tenantId);
  if (!s.metaAccessToken || !s.metaPhoneNumberId) return res.status(400).json({ error: "Save the access token and phone number ID first." });
  const r = await registerPhoneNumber(s.metaAccessToken, s.metaPhoneNumberId, parsed.data.pin);
  if (!r.ok) return res.status(400).json({ error: `Meta says: ${r.error}` });
  const updated = await runVerify(req.auth!.tenantId);
  res.json(settingsView(updated, req));
});

whatsappRouter.post("/verify", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  await ensureWebhookKeys(req.auth!.tenantId);
  const updated = await runVerify(req.auth!.tenantId);
  // Verify connection كمان بيتأكد إن المنصة مشتركة في رسايل الحساب (بيصلّح الربط اليدوي القديم)
  if (updated.isConnected && updated.metaAccessToken && updated.metaWabaId) {
    const sub = await subscribeAppToWaba(updated.metaAccessToken, updated.metaWabaId);
    if (!sub.ok) console.warn(`[whatsapp] subscribe app to WABA failed for tenant ${req.auth!.tenantId}: ${sub.error}`);
  }
  res.json(settingsView(updated, req));
});

// رسالة تجربة لأي رقم: من غير نص = قالب hello_world المعتمد من Meta (بيوصل
// دايمًا)، بنص = رسالة حرة (بتوصل بس لو الرقم ده كلّم البيزنس آخر 24 ساعة)
const testMessageSchema = z.object({
  to: z.string().trim().regex(/^\+?[\d\s-]{7,20}$/, "Enter the number with country code, e.g. 97455551234"),
  text: z.string().trim().max(1000).optional(),
});

whatsappRouter.post("/test-message", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = testMessageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid number" });
  const s = await getOrCreateWhatsappSettings(req.auth!.tenantId);
  if (!s.metaAccessToken || !s.metaPhoneNumberId) return res.status(400).json({ error: "Connect WhatsApp first." });
  const to = parsed.data.to.replace(/[^\d]/g, "");
  if (!parsed.data.text && !isMetaTestNumber(s.displayPhoneNumber)) return res.status(400).json({ error: "Write a short text. It arrives if this phone messaged your business number in the last 24 hours." });
  const result = parsed.data.text
    ? await sendWhatsappTextMessage(s.metaAccessToken, s.metaPhoneNumberId, to, parsed.data.text)
    : await sendWhatsappTestMessage(s.metaAccessToken, s.metaPhoneNumberId, to);
  await recordWhatsappMessage({
    tenantId: req.auth!.tenantId,
    direction: "OUT",
    contactPhone: to,
    body: parsed.data.text || "hello_world (Meta test template)",
    kind: parsed.data.text ? "text" : "template",
    waMessageId: result.messageId,
    status: result.ok ? "sent" : "failed",
    error: result.ok ? null : result.error,
  });
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ ok: true, messageId: result.messageId });
});

// --- القوالب المعتمدة: الحجز (تأكيد / إشعار التاجر / تذكير) والأوردرات (استلام / جاهز) ---

async function listManagedTemplates(tenantId: string, purposes: readonly ManagedTemplatePurpose[]) {
  const rows = await prisma.whatsappTemplate.findMany({ where: { tenantId, purpose: { in: [...purposes] } }, orderBy: { name: "asc" } });
  return rows.map((t) => ({ id: t.id, name: t.name, language: t.language, purpose: t.purpose, status: t.status, rejectionReason: t.rejectionReason, bodyText: t.bodyText }));
}

function managedTemplateRoutes(
  path: string,
  purposes: readonly ManagedTemplatePurpose[],
  ensure: (tenantId: string, lang: TemplateLang) => Promise<unknown>
) {
  whatsappRouter.get(path, async (req, res) => {
    res.json(await listManagedTemplates(req.auth!.tenantId, purposes));
  });

  whatsappRouter.post(path, requireRole("OWNER", "ADMIN"), async (req, res) => {
    const lang = req.body?.language === "ar" ? "ar" : "en";
    try {
      res.json({ results: await ensure(req.auth!.tenantId, lang) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // تحديث حالة القوالب من Meta مرة واحدة
  whatsappRouter.post(`${path}/refresh`, async (req, res) => {
    const tenantId = req.auth!.tenantId;
    const rows = await prisma.whatsappTemplate.findMany({ where: { tenantId, purpose: { in: [...purposes] }, status: "PENDING" } });
    for (const t of rows) {
      await getApprovedBookingTemplate(tenantId, t.purpose as ManagedTemplatePurpose, t.language === "ar" ? "ar" : "en");
    }
    res.json(await listManagedTemplates(tenantId, purposes));
  });
}

managedTemplateRoutes("/booking-templates", BOOKING_TEMPLATE_PURPOSES, ensureBookingTemplates);
managedTemplateRoutes("/order-templates", ORDER_TEMPLATE_PURPOSES, ensureOrderTemplates);
managedTemplateRoutes("/loyalty-templates", LOYALTY_TEMPLATE_PURPOSES, ensureLoyaltyTemplates);
managedTemplateRoutes("/store-templates", STORE_TEMPLATE_PURPOSES, ensureStoreTemplates);
managedTemplateRoutes("/property-templates", PROPERTY_TEMPLATE_PURPOSES, ensurePropertyTemplates);
managedTemplateRoutes("/ticket-templates", TICKET_TEMPLATE_PURPOSES, ensureTicketTemplates);
// رسالة بداية محادثة جديدة (جزء من واتساب CRM المدفوع)
managedTemplateRoutes("/chat-templates", CHAT_TEMPLATE_PURPOSES, ensureChatTemplates);

// --- البوت: ردود تلقائية بالكلمات المفتاحية ---

whatsappRouter.get("/auto-replies", async (req, res) => {
  res.json(await prisma.whatsappAutoReply.findMany({ where: { tenantId: req.auth!.tenantId }, orderBy: { sortOrder: "asc" } }));
});

const autoReplySchema = z.object({
  keywords: z.array(z.string().trim().min(1).max(60)).min(1).max(20),
  reply: z.string().trim().min(1).max(1000),
  enabled: z.boolean().optional(),
});

whatsappRouter.post("/auto-replies", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = autoReplySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid auto-reply" });
  const count = await prisma.whatsappAutoReply.count({ where: { tenantId: req.auth!.tenantId } });
  const row = await prisma.whatsappAutoReply.create({ data: { tenantId: req.auth!.tenantId, ...parsed.data, sortOrder: count } });
  res.status(201).json(row);
});

whatsappRouter.patch("/auto-replies/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = autoReplySchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid auto-reply" });
  const row = await prisma.whatsappAutoReply.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!row) return res.status(404).json({ error: "Auto-reply not found" });
  res.json(await prisma.whatsappAutoReply.update({ where: { id: row.id }, data: parsed.data }));
});

whatsappRouter.delete("/auto-replies/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const row = await prisma.whatsappAutoReply.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!row) return res.status(404).json({ error: "Auto-reply not found" });
  await prisma.whatsappAutoReply.delete({ where: { id: row.id } });
  res.json({ ok: true });
});

// --- المحادثات الحقيقية (من الـ webhook) ---

// للشريط الجانبي: كام محادثة فيها رسايل ماتقريتش + كام محتاجة موظف
whatsappRouter.get("/unread", async (req, res) => {
  res.json(await unreadSummary(req.auth!.tenantId));
});

// كارت العميل جنب المحادثة (حجوزات / طلبات / كارت الولاء + لينكات الصفحات)
whatsappRouter.get("/conversations/:phone/customer", async (req, res) => {
  const card = await customerCard(req.auth!.tenantId, req.params.phone);
  if (!card) return res.status(400).json({ error: "This number isn't valid" });
  res.json(card);
});

whatsappRouter.get("/conversations", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const recent = await prisma.whatsappMessage.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 500 });
  const byPhone = new Map<string, { phone: string; name: string | null; lastMessage: string; lastAt: Date; lastDirection: string; lastInAt: Date | null; viaPhoneNumberId: string | null }>();
  for (const m of recent) {
    const c = byPhone.get(m.contactPhone);
    if (!c) {
      byPhone.set(m.contactPhone, { phone: m.contactPhone, name: m.contactName, lastMessage: m.body, lastAt: m.createdAt, lastDirection: m.direction, lastInAt: m.direction === "IN" ? m.createdAt : null, viaPhoneNumberId: m.direction === "IN" ? m.phoneNumberId : null });
    } else {
      if (!c.name && m.contactName) c.name = m.contactName;
      if (!c.lastInAt && m.direction === "IN") c.lastInAt = m.createdAt;
      if (!c.viaPhoneNumberId && m.direction === "IN" && m.phoneNumberId) c.viaPhoneNumberId = m.phoneNumberId;
    }
  }
  // أنهي رقم من أرقام الشركة المحادثة شغالة عليه (لو عندها أكتر من رقم)
  const numberLabels = await container.whatsappNumbers.labelsByPhoneNumberId(tenantId);
  // حالة كل محادثة (مفتوحة / محتاجة موظف / اتقفلت) + المسؤول + هل الموظف الذكي ساكت عليها
  const states = await container.aiAgentService.conversationStates(tenantId, [...byPhone.keys()]);
  const now = Date.now();
  // كام رسالة ماتقريتش في كل محادثة
  const unread = await unreadByPhone(tenantId);
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const list = Array.from(byPhone.values()).map((c) => {
    const s = states.get(c.phone);
    return {
      ...c,
      unread: unread.get(c.phone) ?? 0,
      status: s?.status ?? "open",
      assignedToUserId: s?.assignedToUserId ?? null,
      handoffReason: s?.handoffReason ?? null,
      aiPaused: Boolean(s?.aiPausedUntil && s.aiPausedUntil.getTime() > now),
      fromAd: s?.sourceAdHeadline || s?.sourceAt ? { headline: s.sourceAdHeadline ?? "", at: s.sourceAt ?? null } : null,
      numberLabel: numberLabels.size > 1 && c.viaPhoneNumberId ? numberLabels.get(c.viaPhoneNumberId) ?? null : null,
    };
  });
  const mine = req.query.mine === "1" ? req.auth!.userId : null;
  res.json(list.filter((c) => (!status || c.status === status) && (!mine || c.assignedToUserId === mine)));
});

whatsappRouter.get("/conversations/:phone/messages", async (req, res) => {
  const phone = req.params.phone.replace(/[^\d]/g, "");
  const rows = await prisma.whatsappMessage.findMany({ where: { tenantId: req.auth!.tenantId, contactPhone: phone }, orderBy: { createdAt: "desc" }, take: 300, include: { file: { select: { id: true, kind: true, mimeType: true, name: true, size: true, status: true } } } });
  rows.reverse(); // آخر 300 رسالة، الأقدم فوق
  // فتح المحادثة = اتقرت
  await markConversationRead(req.auth!.tenantId, phone);
  res.json(rows);
});

// رد من Team Inbox - نص حر (مسموح لأن العميل كلّمنا آخر 24 ساعة)
whatsappRouter.post("/conversations/:phone/reply", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text || text.length > 4000) return res.status(400).json({ error: "Write a message (up to 4000 characters)." });
  const phone = req.params.phone.replace(/[^\d]/g, "");
  // من نفس الرقم اللي العميل كتب عليه (أو رقم اختاره الموظف)
  const sender = await container.whatsappNumbers.senderFor(req.auth!.tenantId, { customerPhone: phone, numberId: typeof req.body?.numberId === "string" ? req.body.numberId : null });
  if (!sender) return res.status(400).json({ error: "Connect WhatsApp first." });
  const result = await sendWhatsappTextMessage(sender.token, sender.phoneNumberId, phone, text);
  const row = await recordWhatsappMessage({
    phoneNumberId: sender.phoneNumberId,
    tenantId: req.auth!.tenantId,
    direction: "OUT",
    contactPhone: phone,
    body: text,
    kind: "text",
    waMessageId: result.messageId,
    status: result.ok ? "sent" : "failed",
    error: result.ok ? null : result.error,
  });
  if (!result.ok) return res.status(400).json({ error: result.error, message: row });
  // موظف رد بنفسه ← الموظف الذكي يسكت على المحادثة دي شوية
  await container.aiAgentService.humanReplied(req.auth!.tenantId, phone).catch(() => {});
  res.json(row);
});

// "اقتراح رد" بالذكاء الاصطناعي: 3 ردود (1 رصيد) - الموظف يختار ويعدّل ويبعت بنفسه
whatsappRouter.post("/conversations/:phone/suggest", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  res.json(await container.whatsappSuggest.suggest(req.auth!.tenantId, req.auth!.userId ?? null, req.params.phone));
});

// صورة / فيديو من المكتبة في المحادثة (جوه نافذة الـ24 ساعة)
const chatMediaSchema = z.object({ mediaId: z.string().uuid(), caption: z.string().trim().max(1024).default("") });
whatsappRouter.post("/conversations/:phone/media", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = chatMediaSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a photo or a video from the library." });
  const row = await container.whatsappMedia.sendToChat(req.auth!.tenantId, req.params.phone, parsed.data.mediaId, parsed.data.caption);
  await container.aiAgentService.humanReplied(req.auth!.tenantId, req.params.phone.replace(/[^\d]/g, "")).catch(() => {});
  res.json(row);
});

// --- قوالب من شاشة المحادثات: بعد الـ24 ساعة أو محادثة جديدة مع أي رقم ---

whatsappRouter.get("/inbox-templates", async (req, res) => {
  res.json(await listInboxTemplates(req.auth!.tenantId));
});

const inboxTemplateSchema = z.object({
  templateId: z.string().min(1),
  params: z.array(z.string().trim().max(500)).max(20).default([]),
  // اسم العميل (اختياري) - بيظهر في قايمة المحادثات بداله الرقم
  contactName: z.string().trim().max(120).optional(),
});

whatsappRouter.post("/conversations/:phone/template", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = inboxTemplateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid template" });
  const phone = req.params.phone.replace(/[^\d]/g, "");
  if (phone.length < 7 || phone.length > 15) return res.status(400).json({ error: "Enter the number with country code, e.g. 97455551234" });
  const tenantId = req.auth!.tenantId;
  // العميل اللي كتب STOP مايتبعتلوش رسالة معتمدة من هنا كمان (تدقيق MSG-10) - زي الحملات
  const optedOut = await prisma.whatsappContact.findFirst({ where: { tenantId, phone, optedOut: true }, select: { id: true } });
  if (optedOut) return res.status(409).json({ error: "This customer asked not to get messages (they sent STOP). They can write START to subscribe again.", code: "OPTED_OUT" });
  const sender = await container.whatsappNumbers.senderFor(tenantId, { customerPhone: phone, numberId: typeof req.body?.numberId === "string" ? req.body.numberId : null });
  if (!sender) return res.status(400).json({ error: "Connect WhatsApp first." });

  const d = parsed.data;
  let name = "hello_world", language = "en_US", body = HELLO_WORLD_TEXT, params: string[] = [];
  // قالب بصورة/كروت: الصور بتترفع لـ Meta وتتبعت مع الرسالة
  let richTpl: Parameters<typeof buildSendComponents>[0] | null = null;
  if (d.templateId !== HELLO_WORLD_ID) {
    // القالب لازم يكون تبع نفس الشركة ومعتمد من Meta
    const tpl = await prisma.whatsappTemplate.findFirst({ where: { id: d.templateId, tenantId } });
    if (!tpl) return res.status(404).json({ error: "Template not found" });
    if (tpl.status !== "APPROVED") return res.status(400).json({ error: `This template isn't approved by Meta yet (status: ${tpl.status}).` });
    if (needsRichSend(tpl)) richTpl = tpl;
    const count = templateParamCount(tpl.bodyText);
    params = Array.from({ length: count }, (_, i) => d.params[i] ?? "");
    if (params.some((v) => !v.trim())) return res.status(400).json({ error: `Fill in all ${count} blanks of the template.` });
    name = tpl.name;
    language = tpl.language;
    body = richTpl ? renderTemplatePreview(tpl, params) : renderTemplateText(tpl.bodyText, params);
  }
  let result: { ok: boolean; messageId?: string; error?: string };
  if (richTpl) {
    const up = await uploadTemplateImages(sender.token, sender.phoneNumberId, richTpl);
    if (!up.ok) return res.status(400).json({ error: `Couldn't prepare the template images: ${up.error}` });
    result = await sendTemplateComponents(sender.token, sender.phoneNumberId, phone, name, language, buildSendComponents(richTpl, up.mediaIds, params));
  } else {
    result = await sendWhatsappTemplate(sender.token, sender.phoneNumberId, phone, name, language, params);
  }
  const row = await recordWhatsappMessage({
    phoneNumberId: sender.phoneNumberId,
    tenantId,
    direction: "OUT",
    contactPhone: phone,
    contactName: d.contactName || null,
    body,
    kind: "template",
    waMessageId: result.messageId,
    status: result.ok ? "sent" : "failed",
    error: result.ok ? null : result.error,
  });
  if (!result.ok) return res.status(400).json({ error: result.error, message: row });
  await container.aiAgentService.humanReplied(tenantId, phone).catch(() => {});
  res.json(row);
});

// إحصائيات حقيقية من الرسايل المتسجلة (آخر 7 / 30 / 90 يوم) بتوقيت الشركة
whatsappRouter.get("/analytics", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const now = new Date();
  const since = new Date(now.getTime() - days * 86400_000);
  const [messages, newContacts, optedOut, needsPerson, booking, fromAds] = await Promise.all([
    prisma.whatsappMessage.findMany({
      where: { tenantId, createdAt: { gte: since } },
      select: { contactPhone: true, direction: true, kind: true, status: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: 50_000,
    }),
    prisma.whatsappContact.count({ where: { tenantId, createdAt: { gte: since } } }),
    prisma.whatsappContact.count({ where: { tenantId, optedOut: true } }),
    prisma.whatsappConversation.count({ where: { tenantId, status: "handoff" } }),
    prisma.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }),
    // محادثات بدأت من إعلان Click-to-WhatsApp في الفترة دي
    prisma.whatsappConversation.count({ where: { tenantId, sourceAt: { gte: since } } }),
  ]);
  res.json({ ...summarizeWhatsapp(messages, { days, now, timeZone: booking?.timezone || "Asia/Qatar", newContacts, optedOut, needsPerson }), fromAds });
});

// حالة المحادثة: open / handoff (محتاجة موظف) / closed + مسؤول + رجوع الموظف الذكي
const conversationPatchSchema = z.object({
  status: z.enum(["open", "handoff", "closed"]).optional(),
  assignedToUserId: z.string().uuid().nullable().optional(),
  resumeAi: z.boolean().optional(),
});

whatsappRouter.patch("/conversations/:phone", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = conversationPatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid conversation update" });
  const phone = req.params.phone.replace(/[^\d]/g, "");
  if (phone.length < 7 || phone.length > 15) return res.status(400).json({ error: "Invalid number" });
  const tenantId = req.auth!.tenantId;
  // المسؤول لازم يكون من فريق نفس الشركة
  if (parsed.data.assignedToUserId) {
    try {
      await assertTenantOwns(tenantId, { userIds: [parsed.data.assignedToUserId] });
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
  }
  res.json(await container.aiAgentService.updateConversation(tenantId, phone, parsed.data));
});

// --- Bot Flow Builder ---

whatsappRouter.get("/flow-nodes", async (req, res) => {
  const nodes = await prisma.botFlowNode.findMany({
    where: { tenantId: req.auth!.tenantId },
    orderBy: { sortOrder: "asc" },
  });
  res.json(nodes);
});

const createNodeSchema = z.object({
  type: z.enum(["trigger", "message", "delay", "webhook", "menu", "condition"]),
  badge: z.string().min(1),
  title: z.string().min(1),
  desc: z.string().min(1),
});

whatsappRouter.post("/flow-nodes", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createNodeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const count = await prisma.botFlowNode.count({ where: { tenantId: req.auth!.tenantId } });
  const node = await prisma.botFlowNode.create({
    data: { tenantId: req.auth!.tenantId, ...parsed.data, sortOrder: count },
  });
  res.status(201).json(node);
});

whatsappRouter.delete("/flow-nodes/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const node = await prisma.botFlowNode.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!node) return res.status(404).json({ error: "Node not found" });

  await prisma.botFlowNode.delete({ where: { id: node.id } });
  res.json({ ok: true });
});

// --- Unified Contacts (مبنية من عملاء حقيقيين موجودين بالفعل) ---

whatsappRouter.get("/contacts", async (req, res) => {
  const contacts = await getUnifiedContacts(req.auth!.tenantId);
  res.json(contacts);
});

whatsappRouter.get("/contacts/:phone/notes", async (req, res) => {
  const notes = await prisma.whatsappContactNote.findMany({
    where: { tenantId: req.auth!.tenantId, phone: req.params.phone },
    orderBy: { createdAt: "desc" },
  });
  res.json(notes);
});

const addNoteSchema = z.object({ authorName: z.string().min(1), text: z.string().min(1) });

whatsappRouter.post("/contacts/:phone/notes", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = addNoteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const note = await prisma.whatsappContactNote.create({
    data: { tenantId: req.auth!.tenantId, phone: req.params.phone, ...parsed.data },
  });
  res.status(201).json(note);
});

// --- Campaigns (مسودات حقيقية - الإرسال الفعلي محتاج تكامل Meta) ---

// شكل الحملة للشاشة: من غير التسجيل الصوتي ولا قايمة المستلمين (تقال) - عددهم بس
function campaignView<T extends { recipients: unknown; audioBase64: string | null }>(c: T) {
  const { recipients, audioBase64, ...rest } = c;
  return { ...rest, recipientCount: Array.isArray(recipients) ? recipients.length : 0, hasAudio: Boolean(audioBase64) };
}

whatsappRouter.get("/campaigns", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  await container.campaignSender.expireStale(tenantId);
  const [campaigns, counts] = await Promise.all([
    prisma.whatsappCampaign.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, tenantId: true, name: true, segmentDesc: true, templateText: true, status: true, kind: true, templateId: true, sentCount: true, failedCount: true,
        scheduledAt: true, audienceTags: true, audienceMatch: true, skippedCount: true, lastError: true, createdAt: true,
      },
    }),
    prisma.$queryRaw<{ id: string; recipientCount: number; hasAudio: boolean; hasDraft: boolean; draftPeople: number | null }[]>`
      SELECT "id", COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof("recipients") = 'array' THEN "recipients" ELSE '[]'::jsonb END), 0)::int AS "recipientCount",
             ("audioBase64" IS NOT NULL AND "audioBase64" <> '') AS "hasAudio",
             ("draft" IS NOT NULL AND jsonb_typeof("draft") = 'object') AS "hasDraft", ("draft"->>'people')::int AS "draftPeople"
      FROM "whatsapp_campaigns" WHERE "tenantId" = ${tenantId}`,
  ]);
  const byId = new Map(counts.map((c) => [c.id, c]));
  // جمهور بالتاجز: العدد = المشتركين اللي عليهم التاجز دلوقتي
  const tagCounts = new Map<string, number>();
  // نفس التاجز في كذا حملة = عدّة واحدة (OPS-R-15)
  const byAudience = new Map<string, number>();
  for (const c of campaigns) {
    if (c.audienceTags.length === 0) continue;
    const match = c.audienceMatch === "all" ? "all" : "any";
    const key = JSON.stringify([match, [...c.audienceTags].sort()]);
    if (!byAudience.has(key)) byAudience.set(key, (await container.contactBookService.audienceCount(tenantId, c.audienceTags, match)).count);
    tagCounts.set(c.id, byAudience.get(key)!);
  }
  res.json(
    campaigns.map((c) => ({
      ...c,
      audienceSource: c.audienceTags.length > 0 ? "tags" : "excel",
      // محفوظة ولسه ماتطلقتش: العدد اللي كان ظاهر وقت الحفظ
      recipientCount: tagCounts.get(c.id) ?? (byId.get(c.id)?.recipientCount || (c.status === "DRAFT" ? byId.get(c.id)?.draftPeople : 0) || 0),
      hasDraft: byId.get(c.id)?.hasDraft ?? false,
      hasAudio: byId.get(c.id)?.hasAudio ?? false,
    }))
  );
});

const createCampaignSchema = z.object({
  name: z.string().min(1),
  segmentDesc: z.string().min(1),
  templateText: z.string().min(1),
  templateId: z.string().uuid().nullable().optional(),
});

whatsappRouter.post("/campaigns", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createCampaignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  // القالب لازم يكون من قوالب نفس الشركة
  try {
    await assertTenantOwns(req.auth!.tenantId, { whatsappTemplateIds: [parsed.data.templateId] });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }

  const campaign = await prisma.whatsappCampaign.create({
    data: { tenantId: req.auth!.tenantId, ...parsed.data },
  });
  res.status(201).json(campaignView(campaign));
});

whatsappRouter.delete("/campaigns/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const campaign = await prisma.whatsappCampaign.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });

  await prisma.whatsappCampaign.delete({ where: { id: campaign.id } });
  res.json({ ok: true });
});

// حفظ حملة صوتية حقيقية - التسجيل جاي فعليًا من ميكروفون التاجر
// (مش محتوى جاهز من عندنا)، بيتحفظ base64 مؤقتًا لحد وقت الإرسال
const createVoiceCampaignSchema = z.object({
  name: z.string().min(1),
  audioBase64: z.string().min(1),
});

whatsappRouter.post("/campaigns/voice", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createVoiceCampaignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const campaign = await prisma.whatsappCampaign.create({
    data: {
      tenantId: req.auth!.tenantId,
      name: parsed.data.name,
      kind: "VOICE",
      audioBase64: parsed.data.audioBase64,
      segmentDesc: "Voice broadcast",
      templateText: "",
    },
  });
  res.status(201).json(campaignView(campaign));
});

// رفع ملف إكسل حقيقي وتحليله - بيدوّر على عمود اسمه Phone/رقم وعمود
// اسمه Name/اسم (بأي حروف كبيرة/صغيرة)، ولو ملقاش أعمدة بالاسم ده
// بياخد أول عمودين في الشيت. الأرقام دي هي اللي هتتبعتلها الحملة فعليًا
const uploadRecipientsSchema = z.object({
  fileBase64: z.string().min(1).max(SHEET_LIMITS.maxBase64, "The file is too big — up to 5 MB."),
});

whatsappRouter.post("/campaigns/:id/recipients/upload", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = uploadRecipientsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const campaign = await prisma.whatsappCampaign.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId }, select: { id: true, status: true } });
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });
  if (campaign.status === "SENDING") return res.status(409).json({ error: "This campaign is being sent right now — wait until it finishes." });

  const file = await readSheet(parsed.data.fileBase64);
  if (!file) return res.status(400).json({ error: "Couldn't read this file — please upload a valid Excel (.xlsx) file" });
  const rows: any[] = file.rows;

  if (rows.length === 0) return res.status(400).json({ error: "The file has no rows" });

  const keys = Object.keys(rows[0]);
  const phoneKey = keys.find((k) => /phone|رقم|number/i.test(k)) ?? keys[0];
  const nameKey = keys.find((k) => /name|اسم/i.test(k)) ?? keys[1];

  const recipients = rows
    .map((r: any) => ({ phone: String(r[phoneKey] ?? "").replace(/[^\d]/g, ""), name: String(r[nameKey] ?? "").trim() || "Customer" }))
    .filter((r: any) => r.phone.length >= 6);

  if (recipients.length === 0) {
    return res.status(400).json({ error: "No valid phone numbers found in the file" });
  }

  // مش وقت الإرسال (القفل بيمنع إن قايمة جديدة تتحط وحملة بتتبعت)
  const updated = await prisma.whatsappCampaign.updateMany({
    where: { id: campaign.id, status: { not: "SENDING" } },
    data: { recipients, sentCount: 0, failedCount: 0, skippedCount: 0, status: "DRAFT", audienceTags: [], scheduledAt: null, lastError: null },
  });
  if (updated.count === 0) return res.status(409).json({ error: "This campaign is being sent right now — wait until it finishes." });
  // الأرقام دي بتتحفظ في دفتر جهات الاتصال كمان (عشان تتقسم بالتاجز بعد كده)
  const book: { phone: string; name: string | null }[] = [];
  for (const r of recipients as { phone: string; name: string }[]) {
    const phone = normalizePhone(r.phone);
    if (phone) book.push({ phone, name: r.name && r.name !== "Customer" ? r.name : null });
  }
  await new PrismaContactBookRepository(prisma).upsertMany(req.auth!.tenantId, book, "campaign").catch(() => {});
  res.json({ ok: true, recipientCount: recipients.length });
});

// تكلفة Meta التقريبية للحملة قبل الإرسال (حسب دولة كل رقم ونوع القالب) - بتتدفع لـ Meta مش لينا
whatsappRouter.get("/campaigns/:id/estimate", async (req, res) => {
  const campaign = await prisma.whatsappCampaign.findFirst({
    where: { id: req.params.id, tenantId: req.auth!.tenantId },
    select: { recipients: true, audienceTags: true, audienceMatch: true, template: { select: { status: true, category: true } } },
  });
  if (!campaign) return res.status(404).json({ error: "Campaign not found" });
  const recipients =
    campaign.audienceTags.length > 0
      ? await prisma.whatsappContact.findMany({
          where: { tenantId: req.auth!.tenantId, optedOut: false, tags: campaign.audienceMatch === "all" ? { hasEvery: campaign.audienceTags } : { hasSome: campaign.audienceTags } },
          select: { phone: true },
        })
      : Array.isArray(campaign.recipients)
        ? (campaign.recipients as { phone: string }[])
        : [];
  // من غير قالب معتمد بنبعت hello_world وده UTILITY
  const category = categoryForTemplate(campaign.template?.status === "APPROVED" ? campaign.template.category : "UTILITY");
  const estimator = await container.metaRatesService.estimator();
  res.json(estimator.estimate(recipients.map((r) => r.phone), category));
});

// الإرسال نفسه في CampaignSender: فحص ← قفل (طلب تاني = 409) ← 202 على طول ← الإرسال في الخلفية.
// الشاشة بتحدّث القايمة كل شوية لحد ما الحالة تبقى SENT / FAILED
whatsappRouter.post("/campaigns/:id/send", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  res.status(202).json(await container.campaignSender.start(req.auth!.tenantId, req.params.id));
});

// الجمهور: ملف الإكسل، أو المشتركين في دفتر جهات الاتصال اللي عليهم تاجز معينة
const audienceSchema = z.object({ source: z.enum(["excel", "tags"]), tags: z.array(z.string().max(60)).max(20).optional(), match: z.enum(["any", "all"]).optional() });

whatsappRouter.patch("/campaigns/:id/audience", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = audienceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose the Excel list or at least one tag." });
  const tags = parsed.data.source === "tags" ? normalizeTags(parsed.data.tags ?? []) : [];
  if (parsed.data.source === "tags" && tags.length === 0) return res.status(400).json({ error: "Pick at least one tag." });
  const match = parsed.data.match ?? "any";
  // حملة اتبعتت ترجع مسودة بالجمهور الجديد (عشان تتبعت تاني لناس تانيين)
  const r = await prisma.whatsappCampaign.updateMany({
    where: { id: req.params.id, tenantId: req.auth!.tenantId, status: { not: "SENDING" } },
    data: { audienceTags: tags, audienceMatch: match, status: "DRAFT", scheduledAt: null, sentCount: 0, failedCount: 0, skippedCount: 0, lastError: null },
  });
  if (r.count === 0) return res.status(409).json({ error: "Campaign not found or being sent right now." });
  const count = tags.length ? (await container.contactBookService.audienceCount(req.auth!.tenantId, tags, match)).count : null;
  res.json({ ok: true, audienceTags: tags, audienceMatch: match, recipientCount: count });
});

// whenApproved = "ابعتها لوحدها أول ما ميتا توافق" (من غير ميعاد = أول ما توافق)
const scheduleSchema = z.object({ scheduledAt: z.string().datetime({ offset: true }).optional(), whenApproved: z.boolean().optional() });

whatsappRouter.post("/campaigns/:id/schedule", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = scheduleSchema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.scheduledAt && !parsed.data.whenApproved)) return res.status(400).json({ error: "Pick a date and time." });
  const at = parsed.data.scheduledAt ? new Date(parsed.data.scheduledAt) : new Date();
  res.json(await container.campaignSender.schedule(req.auth!.tenantId, req.params.id, at, new Date(), { whenApproved: parsed.data.whenApproved }));
});

whatsappRouter.post("/campaigns/:id/unschedule", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  res.json(await container.campaignSender.unschedule(req.auth!.tenantId, req.params.id));
});

// تقرير الحملة من رسايلها (statuses من Meta على الـ webhook) - listLimit = أقصى عدد في قايمة المستلمين
async function campaignReport(tenantId: string, campaignId: string, listLimit = 300) {
  const campaign = await prisma.whatsappCampaign.findFirst({ where: { id: campaignId, tenantId }, select: { id: true, skippedCount: true } });
  if (!campaign) return null;
  const messages = await prisma.whatsappMessage.findMany({
    where: { tenantId, campaignId: campaign.id, direction: "OUT" },
    orderBy: { createdAt: "asc" },
    select: { contactPhone: true, contactName: true, status: true, error: true, createdAt: true },
  });
  const firstReplyAt = new Map<string, Date>();
  if (messages.length > 0) {
    const replies = await prisma.whatsappMessage.findMany({
      where: { tenantId, direction: "IN", contactPhone: { in: [...new Set(messages.map((m) => m.contactPhone))] }, createdAt: { gte: messages[0].createdAt } },
      orderBy: { createdAt: "asc" },
      select: { contactPhone: true, createdAt: true },
    });
    for (const r of replies) if (!firstReplyAt.has(r.contactPhone)) firstReplyAt.set(r.contactPhone, r.createdAt);
  }
  return summarizeCampaign(messages, firstReplyAt, campaign.skippedCount, listLimit);
}

// تقرير الحملة: اتبعت / اتسلّم / اتقرا / فشل / رد (من حالات Meta على الـ webhook)
whatsappRouter.get("/campaigns/:id/report", async (req, res) => {
  const report = await campaignReport(req.auth!.tenantId, req.params.id);
  if (!report) return res.status(404).json({ error: "Campaign not found" });
  res.json(report);
});

// حملة متابعة: نفس الحملة (أو قالب تاني) لجزء من الناس - ماقروهاش / ماردوش / ردوا / ماوصلتهمش.
// بتتعمل مسودة (DRAFT) والتاجر يبعتها أو يجدولها زي أي حملة
const retargetSchema = z.object({
  group: z.enum(RETARGET_GROUPS),
  templateId: z.string().uuid().nullable().optional(),
});
whatsappRouter.post("/campaigns/:id/retarget", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = retargetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose who to send it to" });
  const tenantId = req.auth!.tenantId;
  const source = await prisma.whatsappCampaign.findFirst({ where: { id: req.params.id, tenantId } });
  if (!source) return res.status(404).json({ error: "Campaign not found" });
  if (source.status !== "SENT" && source.status !== "FAILED") return res.status(409).json({ error: "Wait until the campaign has finished sending." });
  const report = await campaignReport(tenantId, source.id, Number.MAX_SAFE_INTEGER);
  const recipients = pickRetarget(report!.recipients, parsed.data.group);
  if (recipients.length === 0) return res.status(400).json({ error: `Nobody ${RETARGET_LABEL[parsed.data.group]} — there's no one to send to.` });

  const templateId = parsed.data.templateId === undefined ? source.templateId : parsed.data.templateId;
  let templateText = source.templateText;
  if (templateId && templateId !== source.templateId) {
    const tpl = await prisma.whatsappTemplate.findFirst({ where: { id: templateId, tenantId }, select: { bodyText: true } });
    if (!tpl) return res.status(400).json({ error: "Template not found" });
    templateText = tpl.bodyText;
  }
  const campaign = await prisma.whatsappCampaign.create({
    data: {
      tenantId,
      name: `${source.name} · follow-up`.slice(0, 120),
      segmentDesc: `People who ${RETARGET_LABEL[parsed.data.group]} "${source.name}"`.slice(0, 200),
      templateText,
      templateId: templateId ?? null,
      kind: source.kind,
      audioBase64: source.kind === "VOICE" ? source.audioBase64 : null,
      recipients: recipients as unknown as object,
    },
  });
  res.status(201).json({ ...campaignView(campaign), recipientCount: recipients.length });
});

// --- Message Templates (قوالب رسائل حقيقية بترفع لـ Meta للموافقة) ---

// أعمدة القالب اللي بترجع للشاشة (من غير ملف الفيديو/PDF التقيل - headerType بيقول فيه رأس ولا لأ)
const TEMPLATE_VIEW = {
  id: true, tenantId: true, settingsId: true, name: true, language: true, category: true, bodyText: true,
  headerImageDataUrl: true, buttonText: true, buttonUrl: true, headerType: true, headerFileName: true, footerText: true, buttons: true,
  format: true, cards: true, status: true, metaTemplateId: true, rejectionReason: true, purpose: true, createdAt: true,
} as const;

whatsappRouter.get("/templates", async (req, res) => {
  const templates = await prisma.whatsappTemplate.findMany({
    where: { tenantId: req.auth!.tenantId },
    orderBy: { createdAt: "desc" },
    select: TEMPLATE_VIEW,
  });
  res.json(templates);
});

const createTemplateSchema = z.object({
  name: z.string().regex(/^[a-z0-9_]+$/, "Template name must be lowercase letters, numbers, and underscores only"),
  language: z.string().default("ar"),
  category: z.enum(["MARKETING", "UTILITY"]).default("MARKETING"),
  bodyText: z.string().min(1).max(1024),
  // STANDARD = نص (+ صورة فوق + زرار) | CAROUSEL = كروت تتقلّب
  format: z.enum(["STANDARD", "CAROUSEL"]).default("STANDARD"),
  cards: z.array(carouselCardSchema).max(MAX_CARDS).optional(),
  bodyExamples: z.array(z.string().trim().max(60)).max(10).optional(),
  buttonText: z.string().optional(),
  buttonUrl: z.string().url().optional(),
  // ملف الرأس: صورة JPG/PNG أو فيديو MP4 أو PDF (الاسم القديم headerImage* فضل عشان التوافق)
  headerImageBase64: z.string().optional(),
  headerImageMimeType: z.string().optional(),
  headerFileName: z.string().trim().max(80).optional(),
  footerText: z.string().trim().max(FOOTER_MAX, `The bottom line can be up to ${FOOTER_MAX} characters`).optional(),
  buttons: z.array(standardButtonSchema).max(MAX_STANDARD_BUTTONS, `A message can have up to ${MAX_STANDARD_BUTTONS} buttons`).optional(),
});

// إنشاء ورفع قالب حقيقي لـ Meta فورًا - مش بيتخزن بس، بيتبعت فعليًا
// لمراجعة Meta زي أي قالب تسويقي حقيقي (زي مثال دومينوز). لو فيه
// صورة، بترفع الأول في نداء منفصل (نظام Meta مختلف تمامًا) قبل ما
// نستخدم الـ handle الناتج في إنشاء القالب نفسه
whatsappRouter.post("/templates", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createTemplateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid template" });
  const isCarousel = parsed.data.format === "CAROUSEL";
  if (isCarousel) {
    const problem = carouselCardsProblem(parsed.data.cards ?? []);
    if (problem) return res.status(400).json({ error: problem });
  }

  // القالب العادي: نوع ملف الرأس من نوعه (صورة/فيديو/PDF) + حجمه + الأزرار (لحد 3)
  const headerMime = parsed.data.headerImageMimeType || "image/jpeg";
  const headerType = !isCarousel && parsed.data.headerImageBase64 ? headerTypeForMime(headerMime) : null;
  if (!isCarousel && parsed.data.headerImageBase64) {
    if (!headerType) return res.status(400).json({ error: "The top file must be a JPG/PNG photo, an MP4 video or a PDF" });
    const bytes = Math.floor((parsed.data.headerImageBase64.length * 3) / 4);
    const max = HEADER_MAX_BYTES[headerType];
    if (bytes > max) return res.status(400).json({ error: `The ${headerType === "IMAGE" ? "photo" : headerType === "VIDEO" ? "video" : "file"} is too big — up to ${Math.round(max / 1024 / 1024)} MB` });
  }
  let buttons: StandardButton[] = [];
  if (!isCarousel) {
    const given: StandardButton[] = parsed.data.buttons ?? (parsed.data.buttonText && parsed.data.buttonUrl ? [{ type: "URL", text: parsed.data.buttonText, url: parsed.data.buttonUrl }] : []);
    const norm = normalizeStandardButtons(given);
    if (norm.problem) return res.status(400).json({ error: norm.problem });
    buttons = norm.buttons;
  }
  const headerFileName = headerType === "DOCUMENT" ? (parsed.data.headerFileName || "file.pdf").replace(/[\\/:*?"<>|]/g, "_") : null;

  const settings = await getOrCreateWhatsappSettings(req.auth!.tenantId);
  if (!settings.isConnected || !settings.metaAccessToken || !settings.metaWabaId) {
    return res.status(400).json({
      error: "Connect a real Meta WhatsApp Business account with a WhatsApp Business Account ID (WABA ID) first.",
    });
  }

  // رفع الصور لـ Meta محتاج App ID - بتاع الشركة، أو تطبيق المنصة (ربط فيسبوك)
  const appId = settings.metaAppId || process.env.META_APP_ID?.trim() || "";
  let headerImageHandle: string | undefined;
  if (!isCarousel && parsed.data.headerImageBase64) {
    if (!appId) {
      return res.status(400).json({ error: "Add your Meta App ID in settings first — it's required to upload a header image." });
    }
    const upload = await uploadTemplateHeaderImage(settings.metaAccessToken, appId, parsed.data.headerImageBase64, headerMime);
    if (!upload.ok || !upload.handle) {
      return res.status(400).json({ error: upload.error || "Failed to upload the top file to Meta" });
    }
    headerImageHandle = upload.handle;
  }

  // الكاروسيل: كل صورة كارت بتترفع لـ Meta (handle) وبعدين القالب بيتبعت بشكل الكروت
  let storedCards: StoredCard[] | undefined;
  let rawComponents: Record<string, unknown>[] | undefined;
  if (isCarousel) {
    if (!appId) return res.status(400).json({ error: "Add your Meta App ID in settings first — it's required to upload the card images." });
    const cards = parsed.data.cards ?? [];
    const handles: string[] = [];
    for (const [i, c] of cards.entries()) {
      const up = await uploadTemplateHeaderImage(settings.metaAccessToken, appId, c.imageBase64, c.imageMimeType);
      if (!up.ok || !up.handle) return res.status(400).json({ error: `Card ${i + 1} image: ${up.error || "upload failed"}` });
      handles.push(up.handle);
    }
    storedCards = cards.map((c) => ({ imageDataUrl: `data:${c.imageMimeType};base64,${c.imageBase64}`, bodyText: c.bodyText, buttons: c.buttons }));
    rawComponents = buildCarouselCreateComponents(parsed.data.bodyText, parsed.data.bodyExamples, storedCards, handles);
  } else {
    rawComponents = buildStandardCreateComponents({
      headerType,
      headerHandle: headerImageHandle,
      bodyText: parsed.data.bodyText,
      bodyExamples: parsed.data.bodyExamples,
      footerText: parsed.data.footerText,
      buttons,
    });
  }

  const result = await createWhatsappTemplate(settings.metaAccessToken, settings.metaWabaId, {
    rawComponents,
    bodyExamples: parsed.data.bodyExamples,
    name: parsed.data.name,
    language: parsed.data.language,
    category: parsed.data.category,
    bodyText: parsed.data.bodyText,
    buttonText: parsed.data.buttonText,
    buttonUrl: parsed.data.buttonUrl,
    headerImageHandle,
  });
  if (!result.ok) {
    return res.status(400).json({ error: result.error });
  }

  const template = await prisma.whatsappTemplate.create({
    data: {
      tenantId: req.auth!.tenantId,
      settingsId: settings.id,
      name: parsed.data.name,
      language: parsed.data.language,
      category: parsed.data.category,
      bodyText: parsed.data.bodyText,
      // الزرار القديم الواحد بيتملى برضه لو أول زرار لينك (الشاشات القديمة بتقراه)
      buttonText: buttons[0]?.type === "URL" ? buttons[0].text : null,
      buttonUrl: buttons[0]?.type === "URL" ? buttons[0].url : null,
      headerImageDataUrl: headerType === "IMAGE" ? `data:${headerMime};base64,${parsed.data.headerImageBase64}` : undefined,
      headerType,
      headerMediaDataUrl: headerType === "VIDEO" || headerType === "DOCUMENT" ? `data:${headerMime};base64,${parsed.data.headerImageBase64}` : undefined,
      headerFileName,
      footerText: !isCarousel && parsed.data.footerText ? parsed.data.footerText : null,
      buttons: !isCarousel && buttons.length ? (buttons as unknown as object) : undefined,
      format: parsed.data.format,
      cards: storedCards ? (storedCards as unknown as object) : undefined,
      metaTemplateId: result.metaTemplateId,
      status: "PENDING",
    },
  });
  const { headerMediaDataUrl: _heavy, ...light } = template;
  res.status(201).json({ ...light, hasHeaderMedia: Boolean(_heavy) });
});

// الاستعلام الحقيقي عن حالة القالب من عند Meta نفسها - Pending لحد
// ما فريق المراجعة بتاعهم يقرر، مش رقم بنقرره إحنا
whatsappRouter.post("/templates/:id/check-status", async (req, res) => {
  const template = await prisma.whatsappTemplate.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!template || !template.metaTemplateId) return res.status(404).json({ error: "Template not found" });

  const settings = await getOrCreateWhatsappSettings(req.auth!.tenantId);
  if (!settings.metaAccessToken) return res.status(400).json({ error: "WhatsApp account not connected" });

  const result = await getWhatsappTemplateStatus(settings.metaAccessToken, template.metaTemplateId);
  if (!result.ok) return res.status(400).json({ error: result.error });

  const status = result.status === "APPROVED" ? "APPROVED" : result.status === "REJECTED" ? "REJECTED" : "PENDING";
  const updated = await prisma.whatsappTemplate.update({
    where: { id: template.id },
    data: { status, rejectionReason: result.rejectionReason },
    select: TEMPLATE_VIEW,
  });
  res.json(updated);
});

whatsappRouter.delete("/templates/:id", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const template = await prisma.whatsappTemplate.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!template) return res.status(404).json({ error: "Template not found" });

  await prisma.whatsappTemplate.delete({ where: { id: template.id } });
  res.json({ ok: true });
});
