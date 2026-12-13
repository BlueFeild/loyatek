// اشتراك الـ SMS بيشمل رصيد رسايل (العدد من السوبر أدمن، ×12 للسنوي)، بيتضاف مرة واحدة لكل طلب
// جوه نفس transaction تفعيل الطلب (القفل هناك بيضمن مرة واحدة). refId = رقم الطلب
export function includedSms(billingCycle: string, monthly: number): number {
  return billingCycle === "yearly" ? monthly * 12 : monthly;
}

// tx = Prisma transaction client (أو أي حاجة بنفس الشكل في الاختبارات)
export interface SmsCreditTx {
  smsCreditTransaction: {
    findFirst(args: { where: { tenantId: string; reason: string; refId: string } }): Promise<unknown>;
    create(args: { data: { tenantId: string; amount: number; reason: string; refId: string; note: string } }): Promise<unknown>;
  };
  smsSettings: {
    upsert(args: { where: { tenantId: string }; create: { tenantId: string; balance: number }; update: { balance: { increment: number } } }): Promise<unknown>;
  };
}

export async function grantIncludedSms(tx: SmsCreditTx, tenantId: string, billingCycle: string, orderId: string, monthly: number): Promise<number> {
  const amount = includedSms(billingCycle, monthly);
  if (!(amount > 0)) return 0;
  // احتياط زيادة: لو الطلب ده اتضاف رصيده قبل كده مانضيفش تاني
  if (await tx.smsCreditTransaction.findFirst({ where: { tenantId, reason: "SUBSCRIPTION", refId: orderId } })) return 0;
  await tx.smsSettings.upsert({ where: { tenantId }, create: { tenantId, balance: amount }, update: { balance: { increment: amount } } });
  await tx.smsCreditTransaction.create({ data: { tenantId, amount, reason: "SUBSCRIPTION", refId: orderId, note: `SMS subscription (order ${orderId.slice(0, 8)})` } });
  return amount;
}
