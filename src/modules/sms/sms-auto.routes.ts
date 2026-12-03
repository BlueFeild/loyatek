import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../../middleware/auth";
import { ValidationError } from "../../core/errors";
import { zodMessage } from "../../utils/validation";
import { smsAutoService } from "./sms-auto";
import { AUTO_EVENTS, AUTO_TEXT_MAX } from "./sms-auto.logic";

// رسايل SMS التلقائية: GET /api/sms/auto (الكل يشوف)، PUT (المدير/الأدمن/المالك). متركّب جوه smsRouter (الاشتراك + الدخول)
export const smsAutoRouter = Router();

const ruleSchema = z
  .object({
    enabled: z.boolean(),
    mode: z.enum(["always", "if_whatsapp_fails"]),
    text: z.string().max(AUTO_TEXT_MAX, `The message is too long (max ${AUTO_TEXT_MAX} characters).`).nullable(),
  })
  .partial()
  .strict();
const patchSchema = z
  .object({
    lang: z.enum(["en", "ar"]).optional(),
    events: z.object(Object.fromEntries(AUTO_EVENTS.map((e) => [e, ruleSchema.optional()]))).strict().optional(),
  })
  .strict();

smsAutoRouter.get("/", async (req, res) => {
  res.json(await smsAutoService.view(req.auth!.tenantId));
});

smsAutoRouter.put("/", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const r = patchSchema.safeParse(req.body);
  if (!r.success) throw new ValidationError(zodMessage(r.error));
  res.json(await smsAutoService.update(req.auth!.tenantId, r.data as never));
});
