import { Router } from "express";
import { requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { ValidationError } from "../../core/errors";
import { campaignDraftSchema } from "./campaign-drafts.service";

// حفظ الحملات والتعديل عليها (/api/whatsapp/campaign-drafts)
export const campaignDraftsRouter = Router();
campaignDraftsRouter.use(requireRole("OWNER", "ADMIN", "MANAGER"));

const parse = (body: unknown) => {
  const p = campaignDraftSchema.safeParse(body);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Couldn't save the campaign");
  return p.data;
};

campaignDraftsRouter.post("/", async (req, res) => {
  res.status(201).json(await container.campaignDrafts.create(req.auth!.tenantId, parse(req.body)));
});
campaignDraftsRouter.get("/:id", async (req, res) => {
  res.json(await container.campaignDrafts.open(req.auth!.tenantId, req.params.id));
});
campaignDraftsRouter.put("/:id", async (req, res) => {
  res.json(await container.campaignDrafts.update(req.auth!.tenantId, req.params.id, parse(req.body)));
});
campaignDraftsRouter.put("/:id/launched", async (req, res) => {
  res.json(await container.campaignDrafts.attach(req.auth!.tenantId, req.params.id, parse(req.body)));
});
