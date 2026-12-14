import express, { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { clientIp } from "../../utils/visitor-country";
import { PROOF_KINDS } from "./payment-proof.repository";
import { MAX_PROOF_BYTES } from "./payment-proof.service";
import { paymentProofs } from "./payment-proof.wiring";

const kindSchema = z.enum(PROOF_KINDS);
const refSchema = z.object({ kind: kindSchema, id: z.string().uuid() });

// صفحة العميل: بيانات التحويل + رفع الصورة
export const publicPaymentProofRouter = Router();
const uploadsPerIp = new SlidingWindowLimiter(envNumber("PAYMENT_PROOFS_PER_10MIN", 15), 10 * 60_000);
const uploadsPerRef = new SlidingWindowLimiter(5, 60 * 60_000);

publicPaymentProofRouter.get("/:kind/:id", async (req, res) => {
  const p = refSchema.safeParse(req.params);
  if (!p.success) return res.status(404).json({ error: "Payment not found" });
  res.json(await paymentProofs.view(p.data.kind, p.data.id));
});

publicPaymentProofRouter.post(
  "/:kind/:id",
  (req, res, next) => {
    if (uploadsPerIp.hit(clientIp(req))) return res.status(429).json({ error: "Too many uploads — please wait a few minutes and try again." });
    next();
  },
  express.raw({ type: ["image/*", "application/octet-stream"], limit: MAX_PROOF_BYTES + 1024 }),
  async (req, res) => {
    const p = refSchema.safeParse(req.params);
    if (!p.success) return res.status(404).json({ error: "Payment not found" });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: "Please upload a photo (JPG, PNG or WebP).", code: "BAD_IMAGE" });
    if (uploadsPerRef.hit(`${p.data.kind}:${p.data.id}`)) return res.status(429).json({ error: "Too many uploads — please wait a few minutes and try again." });
    res.json(await paymentProofs.upload(p.data.kind, p.data.id, req.body));
  }
);

// التاجر: أنهي طلبات ليها صورة، والصورة نفسها (شركته هو بس)
export const paymentProofRouter = Router();
paymentProofRouter.use(requireAuth);

paymentProofRouter.get("/:kind", async (req, res) => {
  const kind = kindSchema.safeParse(req.params.kind);
  if (!kind.success) return res.status(404).json({ error: "Not found" });
  res.json(await paymentProofs.list(req.auth!.tenantId, kind.data));
});

paymentProofRouter.get("/:kind/:id", async (req, res) => {
  const p = refSchema.safeParse(req.params);
  if (!p.success) return res.status(404).json({ error: "Not found" });
  const f = await paymentProofs.file(req.auth!.tenantId, p.data.kind, p.data.id);
  res.set({ "Content-Type": f.mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).send(Buffer.from(f.data));
});
