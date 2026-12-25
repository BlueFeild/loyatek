// كارت العميل (CRM) لأي خدمة: الحجوزات، المنيو، المتجر... نفس بيانات كارت محادثات الواتساب،
// بس من غير ما الشركة تكون مشتركة في واتساب CRM. كل البيانات متفلترة بالـ tenantId (customer-card.ts)
import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requireAnyModule } from "../../middleware/module-access";
import { customerCard } from "../whatsapp/customer-card";

export const customerCardRouter = Router();
customerCardRouter.use(requireAuth, requireAnyModule("booking", "catalog", "store", "whatsapp", "tickets", "wallet", "properties"));

customerCardRouter.get("/:phone", async (req, res) => {
  const card = await customerCard(req.auth!.tenantId, req.params.phone);
  if (!card) return res.status(400).json({ error: "This number isn't valid" });
  res.json(card);
});
