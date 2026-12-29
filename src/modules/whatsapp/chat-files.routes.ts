import { Router } from "express";
import { requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { NotFoundError } from "../../core/errors";
import { assetEtag, planAssetResponse } from "../ai/asset-http";
import { servedType } from "./chat-files.logic";

// /api/whatsapp/chat-files - ملفات المحادثات، لنفس الشركة بس
export const whatsappChatFilesRouter = Router();

whatsappChatFilesRouter.get("/:id", async (req, res) => {
  const tenantId = req.auth!.tenantId;
  const f = await container.whatsappChatFiles.open(tenantId, req.params.id);
  const etag = assetEtag(f);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "private, no-cache");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const plan = planAssetResponse({ size: f.size, etag, ifNoneMatch: req.header("if-none-match"), range: req.header("range") });
  if (plan.status === 304) return res.status(304).end();
  if (plan.status === 416) return res.status(416).setHeader("Content-Range", `bytes */${f.size}`).end();
  const [start, end] = plan.status === 206 ? [plan.start, plan.end] : [0, f.size - 1];
  const data = await container.whatsappChatFiles.read(tenantId, f.id, start, end);
  if (!data) throw new NotFoundError("File not found");
  const out = servedType(f.mimeType);
  res.setHeader("Content-Type", out.type);
  res.setHeader("Content-Disposition", out.inline ? "inline" : "attachment");
  if (plan.status === 206) res.setHeader("Content-Range", `bytes ${start}-${end}/${f.size}`);
  res.status(plan.status).end(data);
});

whatsappChatFilesRouter.delete("/:id", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  res.json(await container.whatsappChatFiles.remove(req.auth!.tenantId, req.params.id));
});
