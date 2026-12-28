import { Router } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { isManageSession } from "../../utils/jwt";
import { AppError } from "../../core/errors";
import { platformPaymentProvider } from "./skipcash.service";

// بطاقات الشركة المحفوظة (صفحة الباقة والفواتير) - المالك والأدمن بس، والرمز نفسه مابيرجعش أبدًا
export const savedCardsRouter = Router();
savedCardsRouter.use(requireAuth, requireRole("OWNER", "ADMIN"));

savedCardsRouter.get("/", async (req, res) => {
  const supported = platformPaymentProvider() === "SKIPCASH" && container.skipcash.platformReady();
  res.json({ supported, cards: supported ? await container.savedCards.list(req.auth!.tenantId) : [] });
});

// فريق الدعم وهو داخل حساب عميل مايغيّرش بطاقاته
savedCardsRouter.use((req, _res, next) => next(isManageSession(req.auth!) ? new AppError(403, "NOT_ALLOWED", "Only the company itself can change its saved cards.") : undefined));

savedCardsRouter.post("/:id/default", async (req, res) => {
  await container.savedCards.makeDefault(req.auth!.tenantId, req.params.id);
  res.json({ ok: true });
});

savedCardsRouter.delete("/:id", async (req, res) => {
  await container.savedCards.remove(req.auth!.tenantId, req.params.id);
  res.json({ ok: true });
});
