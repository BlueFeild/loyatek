import express, { Router, type Request, type Response } from "express";
import { z, type ZodTypeAny } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { AppError } from "../../core/errors";
import { WebsiteService, type ImageBytes } from "./website.service";
import { clientIp } from "../../utils/visitor-country";
import { container } from "../../core/container";
import { WebsiteGenerateService } from "./website-generate.service";
import { generateSchema } from "./website-starter";
import { HeroVideoService } from "./website-video";
import { assetEtag, planAssetResponse } from "../ai/asset-http";
import { HERO_VIDEO_MAX_BYTES, contentSchema, inquiryStatusSchema, photoSchema, publicInquirySchema, settingsSchema } from "./website.schemas";

// الموقع التعريفي (module "website") - الراوترات بس: تحقق من المدخلات وبعدين الخدمة
export const websiteRouter = Router();
export const publicWebsiteRouter = Router();

const service = new WebsiteService();
const writers = requireRole("OWNER", "ADMIN", "MANAGER");
const uuid = z.string().uuid();

// أول غلطة بجملة مفهومة
function parse<S extends ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const msg = issue?.code === "unrecognized_keys" ? "Some fields aren't allowed here." : issue?.message || "Please check the form and try again.";
  throw new AppError(400, "VALIDATION_ERROR", msg);
}
function id(req: Request, key = "id") {
  const v = req.params[key];
  if (!uuid.safeParse(v).success) throw new AppError(404, "NOT_FOUND", "Not found");
  return v;
}

function sendImage(req: Request, res: Response, img: ImageBytes | null, cache = "public, max-age=86400") {
  if (!img) return res.status(404).json({ error: "Image not found" });
  res.setHeader("ETag", img.etag);
  res.setHeader("Cache-Control", cache);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  if (req.headers["if-none-match"] === img.etag) return res.status(304).end();
  res.setHeader("Content-Type", img.mime);
  res.send(img.bytes);
}

// حد بسيط لكل IP (يمنع سبام بسكربت)
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.clear();
    return list.length > max;
  };
}
const tooManyMessages = limiter(Number(process.env.WEBSITE_INQUIRY_LIMIT) || 10, 10 * 60_000);
const tooManyVisits = limiter(60, 10 * 60_000);

// ================= لوحة التاجر =================
websiteRouter.use(requireAuth, requireModule("website"));

websiteRouter.get("/", async (req, res) => {
  res.json(await service.overview(req.auth!.tenantId));
});
websiteRouter.patch("/settings", writers, async (req, res) => {
  res.json(await service.updateSettings(req.auth!.tenantId, parse(settingsSchema, req.body)));
});
websiteRouter.put("/content", writers, async (req, res) => {
  const body = parse(z.object({ content: z.unknown() }).strict(), req.body);
  res.json(await service.saveContent(req.auth!.tenantId, parse(contentSchema, body.content)));
});

// "ابني موقعي": الويزارد بيبني موقع كامل من 4 أسئلة (+ نص بالـ AI اختياري = نقطة واحدة)
const generator = new WebsiteGenerateService(service, () => (container.copywriterService.isAvailable ? container.copywriterService : null));
websiteRouter.post("/generate", writers, async (req, res) => {
  res.json(await generator.generate(req.auth!.tenantId, req.auth!.userId ?? null, parse(generateSchema, req.body)));
});

websiteRouter.post("/photos", writers, async (req, res) => {
  const { kind, dataUrl } = parse(photoSchema, req.body);
  res.status(201).json(await service.addPhoto(req.auth!.tenantId, kind, dataUrl));
});
websiteRouter.delete("/photos/:id", writers, async (req, res) => {
  await service.deletePhoto(req.auth!.tenantId, id(req));
  res.json({ ok: true });
});
// معاينة الصورة للتاجر (حتى لو الموقع مش منشور) - الواجهة بتجيبها كـ blob بالتوكن
websiteRouter.get("/photos/:id", async (req, res) => {
  sendImage(req, res, await service.photoBytes(req.auth!.tenantId, id(req)), "private, max-age=3600");
});

// ---------- فيديو الغلاف (MP4/WebM لحد 20MB، فيديو واحد لكل شركة) ----------
const heroVideo = new HeroVideoService();
// الحد أكبر شوية من 20MB عشان نرجّع رسالة 413 واضحة بتاعتنا
const rawVideo = express.raw({ type: () => true, limit: HERO_VIDEO_MAX_BYTES + 1024 * 1024 });
websiteRouter.get("/hero-video", async (req, res) => {
  res.json({ video: await heroVideo.info(req.auth!.tenantId) });
});
websiteRouter.post("/hero-video", writers, (req, res, next) => {
  rawVideo(req, res, (err?: unknown) => {
    const e = err as { type?: string; status?: number } | undefined;
    if (e && (e.type === "entity.too.large" || e.status === 413)) {
      return res.status(413).json({ error: "The video is bigger than 20 MB. Please use a short clip (10–20 seconds).", code: "VIDEO_TOO_BIG" });
    }
    if (err) return next(err);
    next();
  });
}, async (req, res) => {
  const mime = typeof req.query.mimeType === "string" ? req.query.mimeType : req.header("content-type")?.split(";")[0];
  res.status(201).json({ video: await heroVideo.upload(req.auth!.tenantId, mime, Buffer.isBuffer(req.body) ? req.body : undefined) });
});
// معاينة الفيديو للتاجر حتى لو الموقع مش منشور (الواجهة بتجيبه blob بالتوكن)
websiteRouter.get("/hero-video/file", async (req, res) => {
  const v = await heroVideo.info(req.auth!.tenantId);
  const data = v ? await heroVideo.bytes(req.auth!.tenantId, v.id) : null;
  if (!v || !data) return res.status(404).json({ error: "Video not found" });
  res.setHeader("Content-Type", v.mime);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(data);
});
websiteRouter.delete("/hero-video", writers, async (req, res) => {
  await heroVideo.remove(req.auth!.tenantId);
  res.json({ ok: true });
});

websiteRouter.get("/inquiries", async (req, res) => {
  res.json(await service.listInquiries(req.auth!.tenantId));
});
websiteRouter.patch("/inquiries/:id", writers, async (req, res) => {
  const { status } = parse(inquiryStatusSchema, req.body);
  await service.setInquiryStatus(req.auth!.tenantId, id(req), status);
  res.json({ ok: true, status });
});
websiteRouter.delete("/inquiries/:id", writers, async (req, res) => {
  await service.deleteInquiry(req.auth!.tenantId, id(req));
  res.json({ ok: true });
});

// ================= الصفحة العامة =================
// فيديو الغلاف: Range/206 للتقديم + ETag (قبل /:slug عشان مايتلخبطش)
publicWebsiteRouter.get("/video/:id", async (req, res) => {
  const meta = await heroVideo.publicVideo(id(req));
  if (!meta) return res.status(404).json({ error: "Video not found" });
  const etag = assetEtag(meta);
  res.setHeader("ETag", etag);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  const plan = planAssetResponse({ size: meta.size, etag, ifNoneMatch: req.header("if-none-match"), range: req.header("range") });
  if (plan.status === 304) return res.status(304).end();
  if (plan.status === 416) {
    res.setHeader("Content-Range", `bytes */${meta.size}`);
    return res.status(416).end();
  }
  res.setHeader("Content-Type", meta.mime);
  if (plan.status === 206) {
    const chunk = await heroVideo.slice(meta.tenantId, meta.id, plan.start, plan.end - plan.start + 1);
    if (!chunk) return res.status(404).json({ error: "Video not found" });
    res.setHeader("Content-Range", `bytes ${plan.start}-${plan.start + chunk.length - 1}/${meta.size}`);
    res.setHeader("Content-Length", String(chunk.length));
    return res.status(206).end(chunk);
  }
  const all = await heroVideo.bytes(meta.tenantId, meta.id);
  if (!all) return res.status(404).json({ error: "Video not found" });
  res.setHeader("Content-Length", String(all.length));
  res.status(200).end(all);
});
publicWebsiteRouter.get("/:slug", async (req, res) => {
  res.json(await service.publicSite(req.params.slug));
});
publicWebsiteRouter.get("/:slug/photos/:id", async (req, res) => {
  sendImage(req, res, await service.publicPhoto(req.params.slug, id(req)));
});
publicWebsiteRouter.get("/:slug/logo", async (req, res) => {
  sendImage(req, res, await service.publicBrandImage(req.params.slug, "logo"));
});
publicWebsiteRouter.get("/:slug/cover", async (req, res) => {
  sendImage(req, res, await service.publicBrandImage(req.params.slug, "cover"));
});
publicWebsiteRouter.get("/:slug/og-image", async (req, res) => {
  sendImage(req, res, await service.publicBrandImage(req.params.slug, "og"));
});
publicWebsiteRouter.get("/:slug/favicon", async (req, res) => {
  sendImage(req, res, await service.publicBrandImage(req.params.slug, "favicon"));
});
publicWebsiteRouter.post("/:slug/inquiries", async (req, res) => {
  if (tooManyMessages(clientIp(req))) return res.status(429).json({ error: "Too many messages — please wait a few minutes.", code: "RATE_LIMITED" });
  const input = parse(publicInquirySchema, req.body);
  // فخ الروبوتات: الخانة دي مخفية عن الناس، لو اتملت نرد "تمام" ومانحفظش حاجة
  if (input.website && input.website.trim()) return res.status(201).json({ ok: true });
  await service.createInquiry(req.params.slug, input);
  res.status(201).json({ ok: true });
});
// زيارة: المتصفح بيعدّها مرة في اليوم بس؛ السيرفر بيزوّد العداد
publicWebsiteRouter.post("/:slug/visit", async (req, res) => {
  if (tooManyVisits(clientIp(req))) return res.status(204).end();
  await service.addVisit(req.params.slug);
  res.status(204).end();
});
