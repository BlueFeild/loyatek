import { z } from "zod";
import express, { Router } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { socialGrowthRouter } from "./social-growth.routes";
import { requireModule } from "../../middleware/module-access";
import { container } from "../../core/container";
import { NotFoundError } from "../../core/errors";
import { zodMessage } from "../../utils/validation";
import { assetEtag, planAssetResponse } from "../ai/asset-http";
import { parseReportAccounts } from "./social-report.service";
import { approvalDecisionSchema, approvalRequestSchema, connectBlueskySchema, rescheduleSchema, reportNotesSchema, reportSettingsSchema, commentRulePatchSchema, commentRuleSchema, connectMetaSchema, listPostsSchema, postInputSchema, replySchema, suggestSchema, threadListSchema, threadRefSchema, uploadMediaSchema } from "./social.schemas";
import { verifyMetaSignature } from "../whatsapp/webhook";
import { SOCIAL_LIMITS } from "./social-types";
import { adsRouter } from "./ads.routes";
import { socialHealthRouter } from "./social-health.routes";
import { inboxTeamRouter } from "./social-inbox-team.routes";
import { socialInboxTeam } from "./social-inbox-team.wiring";

const { socialAccountService, socialPostService, socialInboxService, socialPlanner, socialReportService } = container;

// خدمة Social (النشر + الجدولة + صندوق الرسايل + التقارير) - الـ controller بيتأكد من البيانات بس
export const socialRouter = Router();
socialRouter.use(requireAuth);

const requireSocial = requireModule("social");
// الإعلانات وتحليل الحسابات بقوا جزء من نفس الخدمة
const socialOrAds = requireSocial;

const canPost = requireRole("OWNER", "ADMIN", "MANAGER");
const canConnect = requireRole("OWNER", "ADMIN");

// ---------- الإعلانات المدفوعة (تمويل بوست) ----------
socialRouter.use("/ads", requireSocial, adsRouter);

// ---------- الحسابات ----------
socialRouter.get("/config", socialOrAds, (_req, res) => {
  res.json(socialAccountService.config());
});

socialRouter.get("/accounts", socialOrAds, async (req, res) => {
  res.json(await socialAccountService.list(req.auth!.tenantId));
});

socialRouter.post("/accounts/meta/connect", socialOrAds, canConnect, async (req, res) => {
  const parsed = connectMetaSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialAccountService.connectMeta(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

socialRouter.post("/accounts/bluesky/connect", requireSocial, canConnect, async (req, res) => {
  const parsed = connectBlueskySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialAccountService.connectBluesky(req.auth!.tenantId, req.auth!.userId, parsed.data.handle, parsed.data.appPassword));
});

socialRouter.delete("/accounts/:id", socialOrAds, canConnect, async (req, res) => {
  res.json(await socialAccountService.disconnect(req.auth!.tenantId, req.params.id));
});

// ---------- الصور والفيديو (رفع خام) ----------
const rawMedia = express.raw({ type: "application/octet-stream", limit: `${Math.ceil(SOCIAL_LIMITS.videoMaxBytes / 1024 / 1024) + 1}mb` });
socialRouter.post("/media", socialOrAds, canPost, rawMedia, async (req, res) => {
  const parsed = uploadMediaSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Missing the file type" });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Send the file as application/octet-stream" });
  res.json(await socialPostService.uploadMedia(req.auth!.tenantId, parsed.data.mimeType, req.body));
});

// ---------- البوستات ----------
socialRouter.get("/posts", socialOrAds, async (req, res) => {
  const parsed = listPostsSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialPostService.list(req.auth!.tenantId, parsed.data));
});

// مشترك الإعلانات لوحدها ينشر فورًا بس (بوست يموّله) - الجدولة والتكرار والمسودات لخدمة Social
socialRouter.post("/posts", (req, res, next) => (req.body?.when === "now" && !req.body?.repeatEvery ? socialOrAds : requireSocial)(req, res, next), canPost, async (req, res) => {
  const parsed = postInputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.status(201).json(await socialPostService.create(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// كل اللي بعد كده لمشتركي خدمة Social بس
socialRouter.use(requireSocial);
// "خطط أسبوعي" + "أرقام البوستات"
socialRouter.use(socialGrowthRouter);

// شاشة الربط (حالة كل منصة) + أحسن وقت للنشر
socialRouter.use(socialHealthRouter);

socialRouter.get("/posts/:id", async (req, res) => {
  res.json(await socialPostService.get(req.auth!.tenantId, req.params.id));
});

socialRouter.put("/posts/:id", canPost, async (req, res) => {
  const parsed = postInputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialPostService.update(req.auth!.tenantId, req.params.id, parsed.data));
});

socialRouter.post("/posts/:id/retry", canPost, async (req, res) => {
  res.json(await socialPostService.retry(req.auth!.tenantId, req.params.id));
});

// ---------- الكالندر + النسخ + موافقة العميل ----------
socialRouter.patch("/posts/:id/schedule", canPost, async (req, res) => {
  const parsed = rescheduleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  await socialPlanner.reschedule(req.auth!.tenantId, req.params.id, parsed.data.scheduledAt);
  res.json(await socialPostService.get(req.auth!.tenantId, req.params.id));
});

socialRouter.post("/posts/:id/duplicate", canPost, async (req, res) => {
  const { id } = await socialPlanner.duplicate(req.auth!.tenantId, req.params.id, req.auth!.userId);
  res.status(201).json(await socialPostService.get(req.auth!.tenantId, id));
});

socialRouter.post("/posts/:id/approval", canPost, async (req, res) => {
  const parsed = approvalRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const link = await socialPlanner.requestApproval(req.auth!.tenantId, req.params.id, parsed.data.email);
  res.json({ ...link, post: await socialPostService.get(req.auth!.tenantId, req.params.id) });
});

socialRouter.delete("/posts/:id/approval", canPost, async (req, res) => {
  await socialPlanner.cancelApproval(req.auth!.tenantId, req.params.id);
  res.json(await socialPostService.get(req.auth!.tenantId, req.params.id));
});

// ---------- التقرير الشهري (White label) ----------
socialRouter.get("/report", async (req, res) => {
  const month = typeof req.query.month === "string" ? req.query.month : "";
  res.json(await socialReportService.report(req.auth!.tenantId, month, parseReportAccounts(req.query.accounts)));
});

socialRouter.get("/report/settings", async (req, res) => {
  const settings = await socialReportService.settings(req.auth!.tenantId);
  // لينك المشاركة العام (أي حد معاه يشوف التقرير) للإدارة بس (تدقيق MSG-09)
  if (!["OWNER", "ADMIN", "MANAGER"].includes(req.auth!.role)) return res.json({ ...settings, shareToken: null, recipients: [] });
  res.json(settings);
});

socialRouter.patch("/report/settings", canConnect, async (req, res) => {
  const parsed = reportSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialReportService.updateSettings(req.auth!.tenantId, parsed.data));
});

socialRouter.put("/report/notes", canPost, async (req, res) => {
  const parsed = reportNotesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialReportService.saveNotes(req.auth!.tenantId, parsed.data.month, parsed.data.notes));
});

socialRouter.post("/report/share-link", canConnect, async (req, res) => {
  res.json(await socialReportService.rotateShareLink(req.auth!.tenantId));
});

socialRouter.delete("/posts/:id", canPost, async (req, res) => {
  res.json(await socialPostService.remove(req.auth!.tenantId, req.params.id));
});

// ---------- لينك عام للملف (فيسبوك/انستجرام بيجيبوه من هنا وقت النشر) ----------
// المفتاح 48 حرف عشوائي - مفيش طريقة تخمّنه أو توصل لملفات شركة تانية
export const publicSocialMediaRouter = Router();
publicSocialMediaRouter.get("/:key", async (req, res) => {
  // توثيق اللينك عند تيك توك (URL prefix): ملف tiktokXXXX.txt اسمه ومحتواه من Railway Variables
  const verifyName = process.env.TIKTOK_VERIFICATION_FILE_NAME?.trim();
  if (verifyName && req.params.key === verifyName) {
    return res.type("text/plain").send(process.env.TIKTOK_VERIFICATION_FILE_CONTENT?.trim() ?? "");
  }
  const m = await socialPostService.mediaByKey(req.params.key);
  if (!m) throw new NotFoundError("File not found");
  const etag = assetEtag(m);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "public, max-age=86400, immutable");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const plan = planAssetResponse({ size: m.size, etag, ifNoneMatch: req.header("if-none-match"), range: req.header("range") });
  if (plan.status === 304) return res.status(304).end();
  if (plan.status === 416) {
    res.setHeader("Content-Range", `bytes */${m.size}`);
    return res.status(416).end();
  }
  res.setHeader("Content-Type", m.mimeType);
  if (plan.status === 206) {
    const chunk = m.data.subarray(plan.start, plan.end + 1);
    res.setHeader("Content-Range", `bytes ${plan.start}-${plan.end}/${m.size}`);
    res.setHeader("Content-Length", String(chunk.length));
    return res.status(206).end(chunk);
  }
  res.setHeader("Content-Length", String(m.data.length));
  res.end(m.data);
});

// ---------- صندوق التعليقات والرسايل ----------
// الفريق: الردود الجاهزة + إسناد المحادثة + حالتها (2027-01-02)
socialRouter.use("/inbox", inboxTeamRouter);
const inboxFilterSchema = z.object({ mine: z.enum(["1", "true"]).optional(), status: z.enum(["open", "done"]).optional() });

socialRouter.get("/inbox/threads", async (req, res) => {
  const parsed = threadListSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const f = inboxFilterSchema.safeParse(req.query);
  if (!f.success) return res.status(400).json({ error: zodMessage(f.error) });
  const list = await socialInboxService.threads(req.auth!.tenantId, parsed.data);
  const threads = await socialInboxTeam.decorate(req.auth!.tenantId, list, { userId: req.auth!.userId, mine: Boolean(f.data.mine), status: f.data.status });
  res.json({ threads, canSuggest: socialInboxService.canSuggest });
});

socialRouter.get("/inbox/unread", async (req, res) => {
  res.json(await socialInboxTeam.unread(req.auth!.tenantId, await socialInboxService.unreadCount(req.auth!.tenantId)));
});

socialRouter.get("/inbox/thread", async (req, res) => {
  const parsed = threadRefSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialInboxService.thread(req.auth!.tenantId, parsed.data));
});

socialRouter.post("/inbox/sync", canPost, async (req, res) => {
  res.json(await socialInboxService.sync(req.auth!.tenantId));
});

socialRouter.post("/inbox/reply", canPost, async (req, res) => {
  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const { text, ...ref } = parsed.data;
  res.json(await socialInboxService.reply(req.auth!.tenantId, req.auth!.userId, ref, text));
});

socialRouter.post("/inbox/suggest", canPost, async (req, res) => {
  const parsed = suggestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const { dialect, ...ref } = parsed.data;
  res.json(await socialInboxService.suggest(req.auth!.tenantId, req.auth!.userId, ref, dialect));
});

// ---------- Webhook المنصة لفيسبوك/انستجرام (object = page / instagram) ----------
// نفس تطبيق Meta: Verify Token = META_WEBHOOK_VERIFY_TOKEN، والتوقيع بـ META_APP_SECRET
export const publicSocialWebhookRouter = Router();

publicSocialWebhookRouter.get("/", (req, res) => {
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim();
  if (!expected || req.query["hub.mode"] !== "subscribe" || req.query["hub.verify_token"] !== expected) return res.status(403).send("Forbidden");
  res.status(200).type("text/plain").send(String(req.query["hub.challenge"] ?? ""));
});

publicSocialWebhookRouter.post("/", async (req: express.Request & { rawBody?: Buffer }, res) => {
  const secret = process.env.META_APP_SECRET?.trim();
  if (!secret || !verifyMetaSignature(req.rawBody, req.header("x-hub-signature-256"), secret)) {
    console.warn(`[social-webhook] rejected: ${!secret ? "META_APP_SECRET is not set" : "signature mismatch (check META_APP_SECRET)"}`);
    return res.sendStatus(401);
  }
  // نرد على Meta على طول (لازم في ثواني) وبعدين نسجّل
  res.sendStatus(200);
  try {
    await socialInboxService.handleWebhook(req.body);
  } catch (err) {
    console.warn(`[social-webhook] processing failed: ${(err as Error)?.message}`);
  }
});

// ---------- تيك توك ----------
// لينك دخول تيك توك (التاجر بيتنقل له، وتيك توك بيرجعه على الـ callback العام)
socialRouter.get("/tiktok/connect-url", canConnect, (req, res) => {
  res.json(socialAccountService.tiktokConnectUrl(req.auth!.tenantId, req.auth!.userId));
});

const tiktokCompleteSchema = z.object({ code: z.string().min(1).max(2000), state: z.string().min(10).max(4000) });
socialRouter.post("/tiktok/complete", canConnect, async (req, res) => {
  const parsed = tiktokCompleteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Missing the TikTok code — press Connect TikTok again." });
  res.json(await socialAccountService.tiktokComplete(req.auth!.tenantId, req.auth!.userId, parsed.data.code, parsed.data.state));
});

socialRouter.get("/tiktok/creator-info", async (req, res) => {
  const accountId = String(req.query.accountId ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return res.status(400).json({ error: "Missing the TikTok account" });
  res.json(await socialAccountService.tiktokCreatorInfo(req.auth!.tenantId, accountId));
});

// ---------- سناب شات ----------
socialRouter.get("/snapchat/connect-url", canConnect, (req, res) => {
  res.json(socialAccountService.snapchatConnectUrl(req.auth!.tenantId, req.auth!.userId));
});
socialRouter.post("/snapchat/complete", canConnect, async (req, res) => {
  const parsed = tiktokCompleteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Missing the Snapchat code — press Connect Snapchat again." });
  res.json(await socialAccountService.snapchatComplete(req.auth!.tenantId, req.auth!.userId, parsed.data.code, parsed.data.state));
});
export const publicSnapchatCallbackRouter = Router();
publicSnapchatCallbackRouter.get("/", (req, res) => {
  const one = (v: unknown) => (typeof v === "string" ? v : undefined);
  res.redirect(302, socialAccountService.snapchatCallback({ code: one(req.query.code), state: one(req.query.state), error: one(req.query.error), error_description: one(req.query.error_description) }));
});

export const publicTikTokCallbackRouter = Router();
publicTikTokCallbackRouter.get("/", async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  res.redirect(302, await socialAccountService.tiktokCallback({ code: q.code, state: q.state, error: q.error, error_description: q.error_description }));
});

// ---------- أتمتة التعليقات: كومنت فيه كلمة ← رسالة خاصة تلقائي ----------
socialRouter.get("/comment-rules", async (req, res) => {
  res.json(await container.commentAutomation.list(req.auth!.tenantId));
});

socialRouter.post("/comment-rules", canPost, async (req, res) => {
  const parsed = commentRuleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const d = parsed.data;
  res.status(201).json(await container.commentAutomation.create(req.auth!.tenantId, { ...d, accountId: d.accountId ?? null, publicReply: d.publicReply ?? null }));
});

socialRouter.patch("/comment-rules/:id", canPost, async (req, res) => {
  const parsed = commentRulePatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await container.commentAutomation.update(req.auth!.tenantId, req.params.id, parsed.data));
});

socialRouter.delete("/comment-rules/:id", canPost, async (req, res) => {
  res.json(await container.commentAutomation.remove(req.auth!.tenantId, req.params.id));
});

// ---------- صفحة موافقة العميل (من غير دخول - اللينك نفسه هو الإذن) ----------
export const publicSocialApprovalRouter = Router();
publicSocialApprovalRouter.get("/:token", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await socialPlanner.approvalPage(req.params.token));
});
publicSocialApprovalRouter.post("/:token", async (req, res) => {
  const parsed = approvalDecisionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialPlanner.decide(req.params.token, parsed.data));
});

// ---------- لينك التقرير العام (للعميل) ----------
export const publicSocialReportRouter = Router();
publicSocialReportRouter.get("/:token", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  const month = typeof req.query.month === "string" ? req.query.month : "";
  res.json(await socialReportService.publicReport(req.params.token, month, parseReportAccounts(req.query.accounts)));
});
