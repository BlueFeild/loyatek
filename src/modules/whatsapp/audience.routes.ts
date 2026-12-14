import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { ValidationError } from "../../core/errors";
import { AUDIENCE_LIMITS } from "./audience-input";

// جمهور الحملة (/api/whatsapp/audience): أرقام مكتوبة / ملف / مجموعة / تاجز - نفس الجسم للمعاينة والتثبيت
export const audienceRouter = Router();

const schema = z.object({
  mode: z.enum(["numbers", "file", "group", "tags"]),
  text: z.string().max(AUDIENCE_LIMITS.maxTextChars, "That's a lot of numbers — upload them as a file.").optional(),
  fileBase64: z.string().max(AUDIENCE_LIMITS.maxFileBase64, "The file is too big — up to 5 MB.").optional(),
  group: z.enum(["all", "inactive"]).optional(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  match: z.enum(["any", "all"]).optional(),
  max: z.number().int().min(1).max(AUDIENCE_LIMITS.maxRecipients).nullable().optional(),
});
const parse = (body: unknown) => {
  const p = schema.safeParse(body);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Choose who gets it.");
  return p.data;
};
const canSend = requireRole("OWNER", "ADMIN", "MANAGER");

audienceRouter.post("/preview", canSend, async (req, res) => {
  res.json(await container.whatsappAudience.preview(req.auth!.tenantId, parse(req.body)));
});

audienceRouter.post("/campaigns/:id", canSend, async (req, res) => {
  res.json(await container.whatsappAudience.apply(req.auth!.tenantId, req.params.id, parse(req.body)));
});
