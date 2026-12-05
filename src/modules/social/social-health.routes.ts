import { Router } from "express";
import { socialHealthService } from "./social-health.wiring";

// شاشة الربط + أحسن وقت للنشر. بيتركّب جوه socialRouter (بعد requireAuth + requireModule("social"))
export const socialHealthRouter = Router();

// حالة كل منصة: متوصّلة / محتاجة ربط تاني / مش متوصّلة + المشكلة بالظبط وزرار الحل
socialHealthRouter.get("/health", async (req, res) => {
  res.json(await socialHealthService.health(req.auth!.tenantId, { refresh: req.query.refresh === "1" }));
});

// أحسن وقت للنشر: من تعليقات بوستاتك → من أوقات رسايل عملائك → افتراضي حسب البلد
socialHealthRouter.get("/best-time", async (req, res) => {
  res.json(await socialHealthService.bestTime(req.auth!.tenantId));
});
