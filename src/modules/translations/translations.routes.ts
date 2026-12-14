import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth";
import { hasModuleAccess } from "../../middleware/module-access";
import { bypassesAccountChecks } from "../../utils/jwt";
import { zodMessage } from "../../utils/validation";
import { CONTENT_LANGS, TRANSLATION_MODULE, saveSchema, serviceSchema, type TranslationService } from "./translations.logic";
import { translations } from "./translations.service";

// لوحة التاجر: /api/translations/:service
export const translationsRouter = Router();
translationsRouter.use(requireAuth);

async function withService(req: Request, res: Response, next: NextFunction) {
  const service = serviceSchema.safeParse(req.params.service);
  if (!service.success) return res.status(404).json({ error: "Not found" });
  const mod = TRANSLATION_MODULE[service.data];
  if (!bypassesAccountChecks(req.auth!) && !(await hasModuleAccess(req.auth!.tenantId, mod))) {
    return res.status(403).json({ error: "This service isn't active on your account.", code: "MODULE_INACTIVE", module: mod });
  }
  res.locals.service = service.data;
  next();
}
const svc = (res: Response) => res.locals.service as TranslationService;

translationsRouter.get("/:service", withService, async (req, res) => {
  res.json(await translations.list(req.auth!.tenantId, svc(res)));
});
translationsRouter.put("/:service", requireRole("OWNER", "ADMIN", "MANAGER"), withService, async (req, res) => {
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error), code: "VALIDATION_ERROR" });
  res.json(await translations.save(req.auth!.tenantId, svc(res), parsed.data.items));
});

// عام: /api/public/translations/:slug/:service?lang=ar
export const publicTranslationsRouter = Router();
publicTranslationsRouter.get("/:slug/:service", async (req, res) => {
  const service = serviceSchema.safeParse(req.params.service);
  const lang = z.enum(CONTENT_LANGS).safeParse(req.query.lang);
  if (!service.success || !lang.success) return res.status(400).json({ error: "Unknown service or language" });
  res.json(await translations.dictionary(req.params.slug, service.data, lang.data));
});
