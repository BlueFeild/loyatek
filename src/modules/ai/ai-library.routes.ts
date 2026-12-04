import { Router } from "express";
import { requireRole } from "../../middleware/auth";
import { zodMessage } from "../../utils/validation";
import { favoriteSchema, libraryQuerySchema, usePhotoSchema } from "./ai-library.logic";
import { aiLibraryService } from "./ai-library.wiring";

// مكتبة استوديو الذكاء الاصطناعي - متركّبة جوه aiRouter (/api/ai/library): نفس تسجيل الدخول واشتراك "ai"
export const aiLibraryRouter = Router();
const canEdit = requireRole("OWNER", "ADMIN", "MANAGER");

aiLibraryRouter.get("/", async (req, res) => {
  const parsed = libraryQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await aiLibraryService.list(req.auth!.tenantId, parsed.data));
});

// الأطباق والمنتجات اللي ممكن نحط لها الصورة
aiLibraryRouter.get("/photo-targets", async (req, res) => {
  res.json(await aiLibraryService.photoTargets(req.auth!.tenantId));
});

aiLibraryRouter.patch("/:id", canEdit, async (req, res) => {
  const parsed = favoriteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await aiLibraryService.setFavorite(req.auth!.tenantId, req.params.id, parsed.data.favorite));
});

aiLibraryRouter.delete("/:id", canEdit, async (req, res) => {
  res.json(await aiLibraryService.remove(req.auth!.tenantId, req.params.id));
});

aiLibraryRouter.post("/assets/:assetId/use-as-photo", canEdit, async (req, res) => {
  const parsed = usePhotoSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await aiLibraryService.useAsPhoto(req.auth!.tenantId, req.params.assetId, parsed.data.target, parsed.data.itemId));
});
