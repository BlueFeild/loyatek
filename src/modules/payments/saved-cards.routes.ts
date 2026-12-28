import { Router } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { container } from "../../core/container";
import { isManageSession } from "../../utils/jwt";
import { z } from "zod";
import { prisma } from "../../config/db";
import { skipcashPhone } from "./skipcash.signature";
import { CARD_CHECK_QAR } from "./card-check.service";
import { AppError } from "../../core/errors";
import { platformPaymentProvider } from "./skipcash.service";

// بطاقات الشركة المحفوظة (صفحة الباقة والفواتير) - المالك والأدمن بس، والرمز نفسه مابيرجعش أبدًا
export const savedCardsRouter = Router();
savedCardsRouter.use(requireAuth, requireRole("OWNER", "ADMIN"));

savedCardsRouter.get("/", async (req, res) => {
  const supported = platformPaymentProvider() === "SKIPCASH" && container.skipcash.platformReady();
  res.json({ supported, checkAmount: CARD_CHECK_QAR, cards: supported ? await container.savedCards.list(req.auth!.tenantId) : [] });
});

// فريق الدعم وهو داخل حساب عميل مايغيّرش بطاقاته
savedCardsRouter.use((req, _res, next) => next(isManageSession(req.auth!) ? new AppError(403, "NOT_ALLOWED", "Only the company itself can change its saved cards.") : undefined));

// "أضف بطاقة": مبلغ تأكيد بيرجع تلقائي (card-check.service.ts)
savedCardsRouter.post("/add", async (req, res) => {
  const parsed = z.object({ phone: z.string().trim().max(30) }).safeParse(req.body);
  if (!parsed.success || !skipcashPhone(parsed.data.phone)) throw new AppError(400, "PHONE_REQUIRED", "Please add your mobile number — the payment page needs it.");
  if (platformPaymentProvider() !== "SKIPCASH") throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Online payment isn't switched on yet.");
  const user = await prisma.user.findUnique({ where: { id: req.auth!.userId }, select: { name: true, email: true } });
  res.status(201).json(await container.cardChecks.start({ tenantId: req.auth!.tenantId, ...user, phone: parsed.data.phone, returnBase: process.env.FRONTEND_BASE_URL || "http://localhost:5173" }));
});

savedCardsRouter.get("/add/:id", async (req, res) => {
  res.json(await container.cardChecks.status(req.auth!.tenantId, req.params.id));
});

savedCardsRouter.post("/:id/default", async (req, res) => {
  await container.savedCards.makeDefault(req.auth!.tenantId, req.params.id);
  res.json({ ok: true });
});

savedCardsRouter.delete("/:id", async (req, res) => {
  await container.savedCards.remove(req.auth!.tenantId, req.params.id);
  res.json({ ok: true });
});
