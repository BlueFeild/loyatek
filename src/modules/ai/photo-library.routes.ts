import express, { Router } from "express";
import { prisma } from "../../config/db";
import { requireRole } from "../../middleware/auth";
import { zodMessage } from "../../utils/validation";
import { PhotoLibraryRepository } from "./photo-library.repository";
import { PhotoLibraryService, photoListSchema, photoUploadSchema } from "./photo-library.service";

const service = new PhotoLibraryService(new PhotoLibraryRepository(prisma));

// /api/ai/uploads - متركّب جوه aiRouter (تسجيل دخول + اشتراك "ai"). عرض الصورة نفسها من /api/ai/assets/:id
export const photoLibraryRouter = Router();
const canEdit = requireRole("OWNER", "ADMIN", "MANAGER");

photoLibraryRouter.get("/", async (req, res) => {
  const parsed = photoListSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await service.list(req.auth!.tenantId, parsed.data));
});

photoLibraryRouter.post("/", canEdit, express.raw({ type: "application/octet-stream", limit: "9mb" }), async (req, res) => {
  const parsed = photoUploadSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "Send the file as application/octet-stream." });
  res.status(201).json(await service.add(req.auth!.tenantId, parsed.data, req.body));
});

photoLibraryRouter.delete("/:id", canEdit, async (req, res) => {
  res.json(await service.remove(req.auth!.tenantId, req.params.id));
});
