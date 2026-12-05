import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../../middleware/auth";
import { socialInsightsService, weekPlanService } from "./social-growth.wiring";

// "خطط أسبوعي" + "أرقام البوستات" (متركّب جوه /api/social بعد requireSocial)
export const socialGrowthRouter = Router();
const canPost = requireRole("OWNER", "ADMIN", "MANAGER");

const planSchema = z.object({
  useAi: z.boolean().default(false),
  focus: z.string().trim().max(200).optional(),
  lang: z.enum(["en", "ar"]).default("en"),
  accountIds: z.array(z.string().uuid()).max(20).optional(),
});
const draftSchema = z.object({
  caption: z.string().max(2200).optional(),
  mediaId: z.string().uuid().nullable().optional(),
  scheduledAt: z.coerce.date().optional(),
  accountIds: z.array(z.string().uuid()).min(1, "Choose at least one account").max(20).optional(),
});
const approveSchema = z.object({ ids: z.array(z.string().uuid()).max(20).optional() });

const bad = (res: any, e: z.ZodError) => res.status(400).json({ error: e.issues[0]?.message ?? "Invalid input" });

socialGrowthRouter.get("/plan", async (req, res) => {
  res.json(await weekPlanService.options(req.auth!.tenantId));
});

socialGrowthRouter.post("/plan", canPost, async (req, res) => {
  const p = planSchema.safeParse(req.body ?? {});
  if (!p.success) return bad(res, p.error);
  res.status(201).json(await weekPlanService.plan(req.auth!.tenantId, req.auth!.userId, p.data));
});

socialGrowthRouter.patch("/plan/posts/:id", canPost, async (req, res) => {
  const p = draftSchema.safeParse(req.body ?? {});
  if (!p.success) return bad(res, p.error);
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "Not found" });
  res.json(await weekPlanService.editDraft(req.auth!.tenantId, req.params.id, p.data));
});

socialGrowthRouter.post("/plan/approve", canPost, async (req, res) => {
  const p = approveSchema.safeParse(req.body ?? {});
  if (!p.success) return bad(res, p.error);
  res.json(await weekPlanService.approveAll(req.auth!.tenantId, p.data.ids));
});

socialGrowthRouter.get("/insights", async (req, res) => {
  const now = new Date();
  const month = typeof req.query.month === "string" ? req.query.month : `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  res.json(await socialInsightsService.report(req.auth!.tenantId, month));
});

socialGrowthRouter.post("/insights/refresh", canPost, async (req, res) => {
  res.json(await socialInsightsService.refreshTenant(req.auth!.tenantId));
});
