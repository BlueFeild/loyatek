import express, { Router } from "express";
import { requireRole } from "../../middleware/auth";
import { zodMessage } from "../../utils/validation";
import { OWN_MEDIA_LIMITS, OWN_MEDIA_TOOLS, ownMediaQuerySchema } from "./own-media";
import { ownMediaService } from "./own-media.wiring";

// /api/ai/own - بيتركّب جوه aiRouter (يعني requireAuth + موديول ai متطبقين قبله)
export const ownMediaRouter = Router();
const canSave = requireRole("OWNER", "ADMIN", "MANAGER");
const raw = express.raw({ type: "application/octet-stream", limit: `${Math.ceil(OWN_MEDIA_LIMITS.videoMaxBytes / 1024 / 1024) + 1}mb` });

// اللوجو + الأصناف بأسعارها الحقيقية (البوستر بياخد السعر من هنا)
ownMediaRouter.get("/sources", async (req, res) => {
  res.json(await ownMediaService.sources(req.auth!.tenantId));
});

ownMediaRouter.get("/", async (req, res) => {
  const tool = String(req.query.tool ?? "");
  if (!(OWN_MEDIA_TOOLS as readonly string[]).includes(tool)) return res.status(400).json({ error: "Unknown tool." });
  res.json(await ownMediaService.history(req.auth!.tenantId, tool as (typeof OWN_MEDIA_TOOLS)[number]));
});

ownMediaRouter.post("/", canSave, raw, async (req, res) => {
  const parsed = ownMediaQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Send the file as application/octet-stream." });
  res.status(201).json(await ownMediaService.save(req.auth!.tenantId, req.auth!.userId ?? null, parsed.data, req.body));
});
