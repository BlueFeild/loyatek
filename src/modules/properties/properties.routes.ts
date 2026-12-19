import { assertWaLoginBySlug, needsWaLoginBySlug } from "../wa-login/wa-login-pages";
import express, { Router, type Request, type Response } from "express";
import { assetEtag, planAssetResponse } from "../ai/asset-http";
import { PROPERTY_VIDEO_MAX_BYTES, PropertyVideoService, VIDEO_TOO_BIG_MESSAGE, playableMime } from "./property-video";
import { z, type ZodTypeAny } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { AppError } from "../../core/errors";
import { PropertiesService, type ImageBytes } from "./properties.service";
import { SlidingWindowLimiter } from "../../utils/rate-limit";
import { clientIp } from "../../utils/visitor-country";
import {
  createListingSchema,
  inquiryStatusSchema,
  photoOrderSchema,
  photoSchema,
  publicInquirySchema,
  settingsSchema,
  updateListingSchema,
} from "./properties.schemas";
import { agentViewingSchema, publicViewingSchema, viewingPatchSchema } from "./property-viewings";

// كتالوج العقارات (module "properties") - الراوترات بس: تحقق من المدخلات وبعدين الخدمة
export const propertiesRouter = Router();
export const publicPropertiesRouter = Router();

const service = new PropertiesService();
const writers = requireRole("OWNER", "ADMIN", "MANAGER");
const staff = requireRole("OWNER", "ADMIN", "MANAGER", "STAFF");
const uuid = z.string().uuid();

// أول غلطة بجملة مفهومة (اسم الخانة + الرسالة)
function parse<S extends ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue?.path.find((p) => typeof p === "string") as string | undefined;
  const label = field ? field.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()) : "";
  const msg = issue?.code === "unrecognized_keys" ? "Some fields aren't allowed here." : issue?.message || "Please check the form and try again.";
  throw new AppError(400, "VALIDATION_ERROR", label && !/^(Please|The|Up to|Each|Some)/.test(msg) ? `${label}: ${msg}` : msg);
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

async function sendVideo(req: Request, res: Response, meta: { id: string; tenantId: string; mime: string; size: number; createdAt: Date } | null, cache: string) {
  if (!meta) return res.status(404).json({ error: "Video not found" });
  const etag = assetEtag(meta);
  res.setHeader("ETag", etag);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", cache);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  const plan = planAssetResponse({ size: meta.size, etag, ifNoneMatch: req.header("if-none-match"), range: req.header("range") });
  if (plan.status === 304) return res.status(304).end();
  if (plan.status === 416) {
    res.setHeader("Content-Range", `bytes */${meta.size}`);
    return res.status(416).end();
  }
  res.setHeader("Content-Type", playableMime(meta.mime));
  if (plan.status === 206) {
    const chunk = await videos.slice(meta.tenantId, meta.id, plan.start, plan.end - plan.start + 1);
    if (!chunk) return res.status(404).json({ error: "Video not found" });
    res.setHeader("Content-Range", `bytes ${plan.start}-${plan.start + chunk.length - 1}/${meta.size}`);
    res.setHeader("Content-Length", String(chunk.length));
    return res.status(206).end(chunk);
  }
  const all = await videos.bytes(meta.tenantId, meta.id);
  if (!all) return res.status(404).json({ error: "Video not found" });
  res.setHeader("Content-Length", String(all.length));
  res.status(200).end(all);
}

// ================= لوحة التاجر =================
propertiesRouter.use(requireAuth, requireModule("properties"));

propertiesRouter.get("/settings", async (req, res) => {
  res.json(await service.getSettings(req.auth!.tenantId));
});
propertiesRouter.patch("/settings", writers, async (req, res) => {
  res.json(await service.updateSettings(req.auth!.tenantId, parse(settingsSchema, req.body)));
});

propertiesRouter.get("/listings", async (req, res) => {
  res.json(await service.listListings(req.auth!.tenantId));
});
propertiesRouter.post("/listings", writers, async (req, res) => {
  res.status(201).json(await service.createListing(req.auth!.tenantId, parse(createListingSchema, req.body)));
});
propertiesRouter.get("/listings/:id", async (req, res) => {
  res.json(await service.getListing(req.auth!.tenantId, id(req)));
});
propertiesRouter.patch("/listings/:id", writers, async (req, res) => {
  res.json(await service.updateListing(req.auth!.tenantId, id(req), parse(updateListingSchema, req.body)));
});
propertiesRouter.delete("/listings/:id", writers, async (req, res) => {
  await service.deleteListing(req.auth!.tenantId, id(req));
  res.json({ ok: true });
});
propertiesRouter.post("/listings/:id/duplicate", writers, async (req, res) => {
  res.status(201).json(await service.duplicateListing(req.auth!.tenantId, id(req)));
});

propertiesRouter.post("/listings/:id/photos", writers, async (req, res) => {
  const { dataUrl } = parse(photoSchema, req.body);
  res.status(201).json(await service.addPhoto(req.auth!.tenantId, id(req), dataUrl));
});
propertiesRouter.delete("/listings/:id/photos/:photoId", writers, async (req, res) => {
  res.json(await service.deletePhoto(req.auth!.tenantId, id(req), id(req, "photoId")));
});
propertiesRouter.put("/listings/:id/photos/order", writers, async (req, res) => {
  const { ids } = parse(photoOrderSchema, req.body);
  res.json(await service.reorderPhotos(req.auth!.tenantId, id(req), ids));
});
// معاينة الصورة للتاجر (حتى لو العقار مخفي) - الواجهة بتجيبها كـ blob بالتوكن
propertiesRouter.get("/photos/:photoId", async (req, res) => {
  const img = await service.photoBytes(req.auth!.tenantId, id(req, "photoId"), false);
  sendImage(req, res, img, "private, max-age=3600");
});

// فيديو العقار المرفوع (MP4/WebM/MOV حتى 50 ميجا) - الملف نفسه في جسم الطلب
const videos = new PropertyVideoService();
const rawVideo = express.raw({ type: () => true, limit: PROPERTY_VIDEO_MAX_BYTES + 1024 * 1024 });
propertiesRouter.post("/listings/:id/video", writers, (req, res, next) => {
  rawVideo(req, res, (err?: unknown) => {
    const e = err as { type?: string; status?: number } | undefined;
    if (e && (e.type === "entity.too.large" || e.status === 413)) return res.status(413).json({ error: VIDEO_TOO_BIG_MESSAGE, code: "VIDEO_TOO_BIG" });
    if (err) return next(err);
    next();
  });
}, async (req, res) => {
  const mime = typeof req.query.mimeType === "string" ? req.query.mimeType : req.header("content-type")?.split(";")[0];
  res.status(201).json({ video: await videos.upload(req.auth!.tenantId, id(req), mime, Buffer.isBuffer(req.body) ? req.body : undefined) });
});
propertiesRouter.delete("/listings/:id/video", writers, async (req, res) => {
  await videos.remove(req.auth!.tenantId, id(req));
  res.json({ ok: true });
});
// معاينة للتاجر حتى لو العقار مخفي (الواجهة بتجيبه blob بالتوكن)
propertiesRouter.get("/listings/:id/video/file", async (req, res) => {
  const meta = await videos.ownVideo(req.auth!.tenantId, id(req));
  await sendVideo(req, res, meta, "private, max-age=3600");
});

propertiesRouter.get("/inquiries", async (req, res) => {
  res.json(await service.listInquiries(req.auth!.tenantId));
});
propertiesRouter.patch("/inquiries/:id", staff, async (req, res) => {
  const input = parse(inquiryStatusSchema, req.body);
  const inquiry = await service.updateInquiry(req.auth!.tenantId, id(req), input);
  res.json({ ok: true, status: inquiry?.status, inquiry });
});

// المعاينات
const DAY = /^\d{4}-\d{2}-\d{2}$/;
propertiesRouter.get("/viewings", async (req, res) => {
  const from = typeof req.query.from === "string" && DAY.test(req.query.from) ? req.query.from : undefined;
  const to = typeof req.query.to === "string" && DAY.test(req.query.to) ? req.query.to : undefined;
  res.json(await service.listViewings(req.auth!.tenantId, from, to));
});
propertiesRouter.post("/viewings", staff, async (req, res) => {
  res.status(201).json(await service.agentViewing(req.auth!.tenantId, parse(agentViewingSchema, req.body)));
});
propertiesRouter.patch("/viewings/:id", staff, async (req, res) => {
  res.json(await service.updateViewing(req.auth!.tenantId, id(req), parse(viewingPatchSchema, req.body)));
});
propertiesRouter.post("/viewings/:id/whatsapp", staff, async (req, res) => {
  res.json(await service.resendViewingConfirmation(req.auth!.tenantId, id(req)));
});

// ================= الصفحة العامة =================
// استفسارات لكل IP في 10 دقايق (يمنع سبام بسكربت)
const INQUIRY_LIMIT = Number(process.env.PROPERTY_INQUIRY_LIMIT) || 10;
const inquiryLimiter = new SlidingWindowLimiter(INQUIRY_LIMIT, 10 * 60_000);
const tooManyInquiries = (ip: string) => inquiryLimiter.hit(ip);

publicPropertiesRouter.get("/:slug", async (req, res) => {
  const page = await service.publicPage(req.params.slug);
  res.json({ ...page, whatsappLogin: { required: await needsWaLoginBySlug(req.params.slug, "properties") } });
});
// زيارة الصفحة بتتحسب مرة واحدة لكل جهاز كل 30 دقيقة (الريفريش مايزوّدش الرقم)
const viewSeen = new Map<string, number>();
function countView(key: string) {
  const now = Date.now();
  const last = viewSeen.get(key);
  if (last && now - last < 30 * 60_000) return false;
  viewSeen.set(key, now);
  if (viewSeen.size > 20000) viewSeen.clear();
  return true;
}
publicPropertiesRouter.get("/:slug/listings/:id", async (req, res) => {
  const listingId = id(req);
  const listing = await service.publicListing(req.params.slug, listingId, { countView: countView(`${clientIp(req)}:${listingId}`) });
  res.json({ ...listing, whatsappLogin: { required: await needsWaLoginBySlug(req.params.slug, "properties") } });
});
publicPropertiesRouter.get("/:slug/listings/:id/viewing-slots", async (req, res) => {
  res.json(await service.publicViewingSlots(req.params.slug, id(req)));
});
publicPropertiesRouter.post("/:slug/listings/:id/viewings", async (req, res) => {
  if (tooManyInquiries(clientIp(req))) return res.status(429).json({ error: "Too many messages — please wait a few minutes.", code: "RATE_LIMITED" });
  const { waLoginToken, ...input } = parse(publicViewingSchema, req.body);
  if (input.website && input.website.trim()) return res.status(201).json({ ok: true });
  // نفس شرط الاستفسار: التاجر طالب تأكيد رقم الواتساب (تدقيق SEC-R-06)
  await assertWaLoginBySlug(req.params.slug, "properties", waLoginToken, input.phone);
  res.status(201).json(await service.requestViewing(req.params.slug, id(req), input));
});
// فيديو العقار: Range/206 للتقديم + ETag
publicPropertiesRouter.get("/:slug/videos/:videoId", async (req, res) => {
  await sendVideo(req, res, await videos.publicVideo(req.params.slug, id(req, "videoId")), "public, max-age=86400");
});
publicPropertiesRouter.get("/:slug/photos/:photoId", async (req, res) => {
  sendImage(req, res, await service.publicPhoto(req.params.slug, id(req, "photoId")));
});
publicPropertiesRouter.get("/:slug/logo", async (req, res) => {
  sendImage(req, res, await service.publicBrandImage(req.params.slug, "logo"));
});
publicPropertiesRouter.get("/:slug/cover", async (req, res) => {
  sendImage(req, res, await service.publicBrandImage(req.params.slug, "cover"));
});
publicPropertiesRouter.post("/:slug/inquiries", async (req, res) => {
  if (tooManyInquiries(clientIp(req))) return res.status(429).json({ error: "Too many messages — please wait a few minutes.", code: "RATE_LIMITED" });
  const input = parse(publicInquirySchema, req.body);
  // فخ الروبوتات: الخانة دي مخفية عن الناس، لو اتملت نرد "تمام" ومانحفظش حاجة
  if (input.website && input.website.trim()) return res.status(201).json({ ok: true });
  // التاجر طالب تأكيد رقم الواتساب قبل الاستفسار
  await assertWaLoginBySlug(req.params.slug, "properties", (req.body as { waLoginToken?: unknown })?.waLoginToken, input.phone);
  await service.createInquiry(req.params.slug, input);
  res.status(201).json({ ok: true });
});
