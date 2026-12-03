import { z } from "zod";

// باقات رسايل SMS إضافية (2026-12-03): التاجر بيشتري رصيد زيادة من غير ما يغيّر اشتراكه.
// السعر بالدولار ومن السيرفر بس (platform_settings.smsPacks، فاضية = الافتراضي ده)
export interface SmsPack {
  id: string;
  messages: number;
  priceUsd: number;
}

export const DEFAULT_SMS_PACKS: SmsPack[] = [
  { id: "p500", messages: 500, priceUsd: 15 },
  { id: "p2000", messages: 2000, priceUsd: 50 },
  { id: "p5000", messages: 5000, priceUsd: 110 },
];

export const smsPacksSchema = z
  .array(
    z.object({
      id: z.string().trim().regex(/^[a-z0-9-]{1,20}$/i, "Pack id: letters/numbers only"),
      messages: z.number().int().min(1).max(1_000_000),
      priceUsd: z.number().min(0.5).max(100_000),
    })
  )
  .max(8)
  .refine((l) => new Set(l.map((p) => p.id.toLowerCase())).size === l.length, "Each pack needs its own id");

// قراءة اللي متخزن (ممكن يكون بايظ أو فاضي) → لستة سليمة دايمًا
export function readSmsPacks(raw: unknown): SmsPack[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_SMS_PACKS;
  const r = smsPacksSchema.safeParse(raw);
  if (!r.success) return DEFAULT_SMS_PACKS;
  return r.data.map((p) => ({ id: p.id.toLowerCase(), messages: p.messages, priceUsd: Math.round(p.priceUsd * 100) / 100 }));
}

export function findPack(packs: SmsPack[], id: string): SmsPack | null {
  return packs.find((p) => p.id === String(id).toLowerCase()) ?? null;
}

// tx = Prisma transaction client - نفس فكرة grantIncludedSms (مرة واحدة لكل طلب، refId = رقم الطلب)
export interface SmsPackTx {
  smsCreditTransaction: {
    findFirst(args: { where: { tenantId: string; reason: string; refId: string } }): Promise<unknown>;
    create(args: { data: { tenantId: string; amount: number; reason: string; refId: string; note: string } }): Promise<unknown>;
  };
  smsSettings: {
    upsert(args: { where: { tenantId: string }; create: { tenantId: string; balance: number }; update: { balance: { increment: number } } }): Promise<unknown>;
  };
}

export async function grantSmsPack(tx: SmsPackTx, tenantId: string, messages: number, orderId: string): Promise<number> {
  if (!(messages > 0)) return 0;
  if (await tx.smsCreditTransaction.findFirst({ where: { tenantId, reason: "PACK", refId: orderId } })) return 0;
  await tx.smsSettings.upsert({ where: { tenantId }, create: { tenantId, balance: messages }, update: { balance: { increment: messages } } });
  await tx.smsCreditTransaction.create({ data: { tenantId, amount: messages, reason: "PACK", refId: orderId, note: `SMS pack: ${messages} messages (order ${orderId.slice(0, 8)})` } });
  return messages;
}
