import express, { Router } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { container } from "../../core/container";
import { NotFoundError } from "../../core/errors";
import { zodMessage } from "../../utils/validation";
import { copyBriefSchema } from "./copy-generator";
import { AI_COSTS, AI_LIMITS, VIDEO_SECOND_CREDITS, videoInputEnabled } from "./ai-pricing";
import { auditInputSchema, imageBriefSchema, videoBriefSchema } from "./media-types";
import { assetEtag, planAssetResponse } from "./asset-http";
import { brandProfileInputSchema } from "./brand-profile";
import { ideasRequestSchema } from "./ideas-types";
import { voiceBriefSchema } from "./voice-types";
import { SUBTITLE_LIMITS, subtitleEditSchema } from "./subtitle-types";
import { enhanceSchema } from "./prompt-enhancer.service";
import { aiLibraryRouter } from "./ai-library.routes";
import { ownMediaRouter } from "./own-media.routes";
import { photoLibraryRouter } from "./photo-library.routes";

const { copywriterService, imageStudioService, videoStudioService, accountAuditService, aiAssets, ideasService, brandProfileService, voiceStudioService, subtitleService, promptEnhancerService } = container;

// استوديو الذكاء الاصطناعي - الـ controller بيستقبل ويتأكد من البيانات بس، والمنطق في الخدمات
export const aiRouter = Router();
// خدمة بتتباع: مقفولة غير للمشترك في "ai" (أو التجربة / شركة المنصة)
aiRouter.use(requireAuth, requireModule("ai"));

// اللي بيصرف نقاط (يولّد) = المالك / الأدمن / المدير بس. الفرجة على النتايج للكل
const canSpend = requireRole("OWNER", "ADMIN", "MANAGER");

// الأدوات المتاحة وسعر كل واحدة (الشاشة بتقرا من هنا)
aiRouter.get("/tools", (_req, res) => {
  res.json({
    ideas: { available: ideasService.isAvailable, cost: AI_COSTS.ideas },
    copy: { available: copywriterService.isAvailable, cost: AI_COSTS.copy },
    image: { available: imageStudioService.isAvailable, cost: AI_COSTS.image, models: imageStudioService.models },
    video: { available: videoStudioService.isAvailable, cost: AI_COSTS.video, costShort: AI_COSTS.videoShort, costPerSecond: AI_COSTS.videoSecond, qualities: VIDEO_SECOND_CREDITS, model: videoStudioService.model, maxRunning: AI_LIMITS.maxRunningVideosPerCompany, videoInput: videoInputEnabled(), pollMs: AI_LIMITS.videoPollMs },
    voice: { available: voiceStudioService.isAvailable, cost: AI_COSTS.voice },
    subtitles: { available: subtitleService.isAvailable, cost: AI_COSTS.subtitles },
    enhance: { available: promptEnhancerService.isAvailable, cost: 0 },
  });
});

// ---------- بوستر من صورة المنتج + فيديو من صوري (بيتعملوا في المتصفح، مجانًا) ----------
aiRouter.use("/own", ownMediaRouter);

// ---------- "صوري المرفوعة": تفضل موجودة ويختار منها في أي تصميم ----------
aiRouter.use("/uploads", photoLibraryRouter);

// ---------- المكتبة (كل اللي اتعمل) ----------
aiRouter.use("/library", aiLibraryRouter);

// ---------- "نشاطك التجاري" (سياق الذكاء الاصطناعي) ----------
// الكل يشوف، والتعديل للمالك/الأدمن/المدير
aiRouter.get("/brand-profile", async (req, res) => {
  res.json(await brandProfileService.get(req.auth!.tenantId));
});

aiRouter.put("/brand-profile", canSpend, async (req, res) => {
  const parsed = brandProfileInputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json({ saved: true, profile: await brandProfileService.save(req.auth!.tenantId, parsed.data) });
});

// ---------- أفكار الأسبوع (7 أفكار بنقطة) ----------
aiRouter.get("/ideas", async (req, res) => {
  res.json({ available: ideasService.isAvailable, cost: AI_COSTS.ideas, history: await ideasService.history(req.auth!.tenantId) });
});

aiRouter.post("/ideas", canSpend, async (req, res) => {
  const parsed = ideasRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await ideasService.weekly(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// ---------- الكاتب الذكي ----------
aiRouter.get("/copywriter", async (req, res) => {
  res.json({ available: copywriterService.isAvailable, cost: AI_COSTS.copy, history: await copywriterService.history(req.auth!.tenantId) });
});

aiRouter.post("/copywriter", canSpend, async (req, res) => {
  const parsed = copyBriefSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await copywriterService.write(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// ---------- صانع الصور ----------
aiRouter.get("/images", async (req, res) => {
  res.json(await imageStudioService.history(req.auth!.tenantId));
});

aiRouter.get("/images/:id", async (req, res) => {
  res.json(await imageStudioService.get(req.auth!.tenantId, req.params.id));
});

aiRouter.post("/images", canSpend, async (req, res) => {
  const parsed = imageBriefSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await imageStudioService.create(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// الصورة بعد ما المتصفح حط لوجو الشركة عليها (بتحل محل الأصلية)
aiRouter.post("/images/:id/file", canSpend, express.raw({ type: "application/octet-stream", limit: "9mb" }), async (req, res) => {
  const mime = req.query.mimeType === "image/png" ? "image/png" : "image/jpeg";
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Send the file as application/octet-stream." });
  res.json(await imageStudioService.replace(req.auth!.tenantId, req.params.id, mime, req.body));
});

// ---------- "تحسين الوصف" (مجاني) ----------
aiRouter.post("/enhance", canSpend, async (req, res) => {
  const parsed = enhanceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await promptEnhancerService.enhance(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// ---------- التعليق الصوتي ----------
aiRouter.get("/voices", async (req, res) => {
  res.json(await voiceStudioService.history(req.auth!.tenantId));
});

aiRouter.post("/voices", canSpend, async (req, res) => {
  const parsed = voiceBriefSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await voiceStudioService.create(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// ---------- ترجمة على فيديو جاهز (بيوصلنا الصوت بس) ----------
aiRouter.post("/subtitles", canSpend, express.raw({ type: "application/octet-stream", limit: SUBTITLE_LIMITS.maxAudioBytes }), async (req, res) => {
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Send the file as application/octet-stream." });
  res.json(await subtitleService.create(req.auth!.tenantId, req.auth!.userId, req.body, typeof req.query.name === "string" ? req.query.name : ""));
});

aiRouter.get("/subtitles", async (req, res) => {
  res.json(await subtitleService.history(req.auth!.tenantId));
});

aiRouter.get("/subtitles/:id", async (req, res) => {
  res.json(await subtitleService.get(req.auth!.tenantId, req.params.id));
});

aiRouter.put("/subtitles/:id", canSpend, async (req, res) => {
  const parsed = subtitleEditSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await subtitleService.update(req.auth!.tenantId, req.params.id, parsed.data));
});

aiRouter.delete("/subtitles/:id", canSpend, async (req, res) => {
  res.json(await subtitleService.remove(req.auth!.tenantId, req.params.id));
});

// ---------- صانع الفيديو (بيشتغل في الخلفية) ----------
aiRouter.get("/videos", async (req, res) => {
  res.json(await videoStudioService.history(req.auth!.tenantId));
});

aiRouter.get("/videos/:id", async (req, res) => {
  res.json(await videoStudioService.get(req.auth!.tenantId, req.params.id));
});

aiRouter.post("/videos", canSpend, async (req, res) => {
  const parsed = videoBriefSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  if (parsed.data.sourceVideo && !videoInputEnabled()) return res.status(422).json({ error: "Google doesn't allow making a video from an uploaded video in our server's region." });
  res.status(202).json(await videoStudioService.start(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// ---------- تحليل الحسابات (جزء من خدمة السوشيال: موديول "social") ----------
// لازم يتركّب قبل aiRouter في app.ts عشان مايقفش عند اشتراك "ai"
export const auditRouter = Router();
auditRouter.use(requireAuth, requireModule("social"));

auditRouter.get("/", async (req, res) => {
  res.json(await accountAuditService.history(req.auth!.tenantId));
});

auditRouter.get("/usage", async (req, res) => {
  res.json(await accountAuditService.usage(req.auth!.tenantId));
});

auditRouter.get("/:id", async (req, res) => {
  res.json(await accountAuditService.get(req.auth!.tenantId, req.params.id));
});

auditRouter.post("/", canSpend, async (req, res) => {
  const parsed = auditInputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await accountAuditService.run(req.auth!.tenantId, req.auth!.userId, parsed.data));
});

// ---------- ملفات الصور والفيديو (لنفس الشركة بس) ----------
// الملفات مابتتغيرش: ETag + كاش سنة، 304 لو المتصفح عنده نفس النسخة،
// و Range (206) بيقرا الجزء المطلوب بس من قاعدة البيانات (تقديم الفيديو من غير تحميله كله)
aiRouter.get("/assets/:id", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const meta = await aiAssets.meta(tenantId, req.params.id);
  if (!meta) throw new NotFoundError("File not found");
  const etag = assetEtag(meta);
  const ext = meta.kind === "video" ? "mp4" : meta.mimeType === "audio/mpeg" ? "mp3" : meta.mimeType.split("/")[1] || "png";
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-Content-Type-Options", "nosniff");

  const plan = planAssetResponse({ size: meta.size, etag, ifNoneMatch: req.header("if-none-match"), range: req.header("range") });
  if (plan.status === 304) return res.status(304).end();
  if (plan.status === 416) {
    res.setHeader("Content-Range", `bytes */${meta.size}`);
    return res.status(416).end();
  }
  res.setHeader("Content-Type", meta.mimeType);
  res.setHeader("Content-Disposition", `inline; filename="bluefield-ai-${meta.id.slice(0, 8)}.${ext}"`);
  if (plan.status === 206) {
    const chunk = await aiAssets.slice(tenantId, meta.id, plan.start, plan.end - plan.start + 1);
    if (!chunk) throw new NotFoundError("File not found");
    res.setHeader("Content-Range", `bytes ${plan.start}-${plan.start + chunk.length - 1}/${meta.size}`);
    res.setHeader("Content-Length", String(chunk.length));
    return res.status(206).end(chunk);
  }
  const asset = await aiAssets.get(tenantId, meta.id);
  if (!asset) throw new NotFoundError("File not found");
  res.setHeader("Content-Length", String(asset.data.length));
  res.end(asset.data);
});
