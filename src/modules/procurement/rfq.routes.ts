import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { assertItemsInBranch, assertTenantOwns } from "../../utils/tenant-owned";
import { requireAuth, requireRole } from "../../middleware/auth";
import { requireModule } from "../../middleware/module-access";

export const rfqRouter = Router();

rfqRouter.use(requireAuth, requireModule("erp"));

rfqRouter.get("/", async (req, res) => {
  const rfqs = await prisma.rfqRequest.findMany({
    where: { tenantId: req.auth!.tenantId },
    include: { item: true, quotes: { include: { supplier: true } } },
    orderBy: { createdAt: "desc" },
  });
  res.json(rfqs);
});

const createRfqSchema = z.object({
  branchId: z.string().uuid(),
  itemId: z.string().uuid(),
  quotes: z
    .array(
      z.object({
        supplierId: z.string().uuid(),
        price: z.number().min(0),
        leadTimeDays: z.number().int().min(0),
        rating: z.number().min(0).max(5),
      })
    )
    .min(1)
    .max(500),
});

// إنشاء طلب عروض أسعار جديد مع عروض المورّدين المرتبطة بيه دفعة واحدة
rfqRouter.post("/", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = createRfqSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  try {
    await assertTenantOwns(req.auth!.tenantId, {
      branchIds: [parsed.data.branchId],
      itemIds: [parsed.data.itemId],
      supplierIds: parsed.data.quotes.map((q) => q.supplierId),
    });
    await assertItemsInBranch(req.auth!.tenantId, parsed.data.branchId, [parsed.data.itemId]);
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }

  const rfq = await prisma.rfqRequest.create({
    data: {
      tenantId: req.auth!.tenantId,
      branchId: parsed.data.branchId,
      itemId: parsed.data.itemId,
      quotes: { create: parsed.data.quotes },
    },
    include: { item: true, quotes: { include: { supplier: true } } },
  });
  res.status(201).json(rfq);
});

// اختيار عرض معيّن كـ "المورد الفايز" - بيلغي اختيار أي عرض تاني في نفس الطلب تلقائيًا
rfqRouter.post("/:id/quotes/:quoteId/select", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const rfq = await prisma.rfqRequest.findFirst({
    where: { id: req.params.id, tenantId: req.auth!.tenantId },
  });
  if (!rfq) return res.status(404).json({ error: "RFQ not found" });
  // العرض لازم يكون جوه نفس الطلب (مش أي عرض بأي ID)
  const quote = await prisma.rfqQuote.findFirst({ where: { id: req.params.quoteId, rfqRequestId: rfq.id } });
  if (!quote) return res.status(404).json({ error: "Quote not found" });

  await prisma.$transaction([
    prisma.rfqQuote.updateMany({ where: { rfqRequestId: rfq.id }, data: { selected: false } }),
    prisma.rfqQuote.update({ where: { id: req.params.quoteId }, data: { selected: true } }),
  ]);

  const updated = await prisma.rfqRequest.findFirst({
    where: { id: rfq.id },
    include: { item: true, quotes: { include: { supplier: true } } },
  });
  res.json(updated);
});
