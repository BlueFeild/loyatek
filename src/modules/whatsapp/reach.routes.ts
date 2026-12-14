import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { ValidationError } from "../../core/errors";
import { REACH_FILTERS } from "./reach.logic";

// تتبع الوصول (/api/whatsapp/reach)
export const reachRouter = Router();

const querySchema = z.object({
  campaignId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  status: z.enum(REACH_FILTERS).default("all"),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
const parse = (query: unknown) => {
  const p = querySchema.safeParse(query);
  if (!p.success) throw new ValidationError("Invalid filter");
  return { q: { campaignId: p.data.campaignId, search: p.data.q || undefined, filter: p.data.status }, page: p.data.page };
};

reachRouter.get("/", async (req, res) => {
  const { q, page } = parse(req.query);
  res.json(await container.whatsappReach.report(req.auth!.tenantId, q, page));
});

reachRouter.get("/export.csv", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const { q } = parse(req.query);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="whatsapp-reach.csv"');
  res.send(await container.whatsappReach.csv(req.auth!.tenantId, q));
});
