import { z } from "zod";
import type { CreditLedger } from "./ai-subscription";

// باقات نقاط الذكاء الاصطناعي الإضافية (2026-12-04): التاجر بيشتري نقاط زيادة من غير ما يغيّر اشتراكه.
// 2026-12-19: الافتراضي 150/$15، 400/$35، 1000/$79 (العميل يأكد، والسوبر أدمن يقدر يغيّرها). السعر بالدولار ومن السيرفر بس (platform_settings.aiCreditPacks، فاضية = الافتراضي ده)
export interface AiCreditPack {
  id: string;
  credits: number;
  priceUsd: number;
}

export const DEFAULT_AI_CREDIT_PACKS: AiCreditPack[] = [
  { id: "c150", credits: 150, priceUsd: 15 },
  { id: "c400", credits: 400, priceUsd: 35 },
  { id: "c1000", credits: 1000, priceUsd: 79 },
];

export const aiCreditPacksSchema = z
  .array(
    z.object({
      id: z.string().trim().regex(/^[a-z0-9-]{1,20}$/i, "Pack id: letters/numbers only"),
      credits: z.number().int().min(1).max(1_000_000),
      priceUsd: z.number().min(0.5).max(100_000),
    })
  )
  .max(8)
  .refine((l) => new Set(l.map((p) => p.id.toLowerCase())).size === l.length, "Each pack needs its own id");

// قراءة اللي متخزن (ممكن يكون بايظ أو فاضي) → لستة سليمة دايمًا
export function readAiCreditPacks(raw: unknown): AiCreditPack[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_AI_CREDIT_PACKS;
  const r = aiCreditPacksSchema.safeParse(raw);
  if (!r.success) return DEFAULT_AI_CREDIT_PACKS;
  return r.data.map((p) => ({ id: p.id.toLowerCase(), credits: p.credits, priceUsd: Math.round(p.priceUsd * 100) / 100 }));
}

export function findAiCreditPack(packs: AiCreditPack[], id: string): AiCreditPack | null {
  return packs.find((p) => p.id === String(id).toLowerCase()) ?? null;
}

// بيتنادى جوه transaction تفعيل الطلب (بعد قفل الطلب) → مرة واحدة بس لكل طلب. reason PACK، refId = رقم الطلب
export async function grantAiCreditPack<Tx>(ledger: CreditLedger<Tx>, tx: Tx, tenantId: string, credits: number, orderId: string): Promise<number> {
  if (!Number.isInteger(credits) || credits <= 0) return 0;
  const after = await ledger.apply(
    { tenantId, amount: credits, reason: "PACK", note: `AI credit pack: ${credits} credits (order ${orderId.slice(0, 8)})`, refId: orderId, createdById: null },
    tx
  );
  if (after === null) throw new Error(`Couldn't add the AI credits for order ${orderId}`);
  return credits;
}
