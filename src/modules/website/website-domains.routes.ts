import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";
import { AppError } from "../../core/errors";
import { WebsiteDomainService } from "./website-domains.service";

// دومينات الموقع التعريفي: /api/website/domain (التاجر) + /api/public/website/by-host (عام)
export const websiteDomainRouter = Router();
export const publicWebsiteHostRouter = Router();

const service = new WebsiteDomainService();
const owners = requireRole("OWNER", "ADMIN");

function body<T extends z.ZodTypeAny>(schema: T, data: unknown): z.output<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError(400, "VALIDATION_ERROR", r.error.issues[0]?.message || "Please check the form and try again.");
  return r.data;
}

websiteDomainRouter.use(requireAuth, requireModule("website"));

websiteDomainRouter.get("/", async (req, res) => {
  res.json(await service.get(req.auth!.tenantId));
});
websiteDomainRouter.get("/subdomain/check", async (req, res) => {
  res.json(await service.subdomainAvailable(req.auth!.tenantId, String(req.query.name ?? "")));
});
websiteDomainRouter.put("/subdomain", owners, async (req, res) => {
  const { subdomain } = body(z.object({ subdomain: z.string().max(60).nullable() }).strict(), req.body);
  res.json(await service.setSubdomain(req.auth!.tenantId, subdomain));
});
websiteDomainRouter.put("/custom", owners, async (req, res) => {
  const { domain } = body(z.object({ domain: z.string().max(260).nullable() }).strict(), req.body);
  res.json(await service.setCustom(req.auth!.tenantId, domain));
});
websiteDomainRouter.post("/custom/check", owners, async (req, res) => {
  res.json(await service.checkCustom(req.auth!.tenantId));
});

// بيرجّع الـ slug بس (مفيش أي بيانات تانية)
publicWebsiteHostRouter.get("/", async (req, res) => {
  const slug = await service.slugForHost(String(req.query.host ?? ""));
  if (!slug) return res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json({ slug });
});
