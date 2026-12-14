import express, { Router } from "express";
import { z } from "zod";
import { requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { NotFoundError, ValidationError } from "../../core/errors";
import { assetEtag, planAssetResponse } from "../ai/asset-http";
import { MEDIA_LIMITS } from "./media.logic";

// مكتبة الوسائط (/api/whatsapp/media) - التحقق هنا، المنطق في WhatsappMediaService
export const whatsappMediaRouter = Router();

const listSchema = z.object({ kind: z.enum(["image", "video"]).optional(), q: z.string().max(120).optional(), page: z.coerce.number().int().min(1).max(1000).default(1) });

whatsappMediaRouter.get("/", async (req, res) => {
  const p = listSchema.safeParse(req.query);
  if (!p.success) throw new ValidationError("Invalid filter");
  res.json(await container.whatsappMedia.list(req.auth!.tenantId, { kind: p.data.kind, search: p.data.q, page: p.data.page }));
});

const raw = express.raw({ type: "application/octet-stream", limit: MEDIA_LIMITS.videoMaxBytes + 1024 * 1024 });
whatsappMediaRouter.post("/", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), raw, async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new ValidationError("Send the file as application/octet-stream.");
  res.status(201).json(await container.whatsappMedia.upload(req.auth!.tenantId, typeof req.query.name === "string" ? req.query.name : undefined, req.body));
});

// الملف نفسه: ETag + كاش + Range للفيديو، لنفس الشركة بس
whatsappMediaRouter.get("/:id/file", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const m = await container.whatsappMedia.meta(tenantId, req.params.id);
  const etag = assetEtag(m);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const plan = planAssetResponse({ size: m.size, etag, ifNoneMatch: req.header("if-none-match"), range: req.header("range") });
  if (plan.status === 304) return res.status(304).end();
  if (plan.status === 416) return res.status(416).setHeader("Content-Range", `bytes */${m.size}`).end();
  const [start, end] = plan.status === 206 ? [plan.start, plan.end] : [0, m.size - 1];
  const data = await container.whatsappMedia.read(tenantId, m.id, start, end);
  if (!data) throw new NotFoundError("File not found");
  res.setHeader("Content-Type", m.mimeType);
  res.setHeader("Content-Disposition", "inline");
  if (plan.status === 206) res.setHeader("Content-Range", `bytes ${start}-${end}/${m.size}`);
  res.status(plan.status).end(data);
});

whatsappMediaRouter.delete("/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  res.json(await container.whatsappMedia.remove(req.auth!.tenantId, req.params.id));
});
