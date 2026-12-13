import { prisma } from "../../config/db";

export async function getOrCreateWalletSettings(tenantId: string) {
  const existing = await prisma.walletSettings.findUnique({ where: { tenantId } });
  if (existing) return existing;
  // طلبين في نفس اللحظة أول مرة: اللي يتأخر يقرا الصف اللي اتعمل
  try {
    return await prisma.walletSettings.create({ data: { tenantId } });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
    return prisma.walletSettings.findUniqueOrThrow({ where: { tenantId } });
  }
}

interface UpdateWalletSettingsInput {
  engine?: string;
  stampCount?: number;
  pointsRate?: number;
  cashbackPct?: number;
  expirationDays?: number;
  rewardText?: string;
  allowOverrides?: boolean;
  cardLayout?: string;
  themeColor?: string;
  logoDataUrl?: string | null;
  centerLabel?: string;
  centerIconDataUrl?: string | null;
  stampGlyph?: string;
  stampIconDataUrl?: string | null;
  stampIconImages?: { id: string; dataUrl: string }[];
  centerBorderThickness?: number;
  centerRingColor?: string;
  centerInnerGlow?: boolean;
  showDecorCircles?: boolean;
  decorCircles?: unknown;
  termsText?: string;
  studio?: unknown;
}

export async function updateWalletSettings(tenantId: string, data: UpdateWalletSettingsInput) {
  await getOrCreateWalletSettings(tenantId);
  return prisma.walletSettings.update({ where: { tenantId }, data: data as any });
}

// تعديل رصيد نقاط عميل - بيمنع الرصيد يروح تحت الصفر، وبيتسجّل في سجل
// المراجعة باسم الموظف اللي عدّل (بالفرق الفعلي اللي حصل مش المطلوب)
export async function adjustCustomerBalance(
  tenantId: string,
  customerId: string,
  delta: number,
  actor?: { userId: string; name: string }
) {
  return prisma.$transaction(async (tx) => {
    // قفل الصف: ضغطتين في نفس اللحظة مايضيّعوش بعض
    await tx.$queryRaw`SELECT id FROM wallet_customers WHERE id = ${customerId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const customer = await tx.walletCustomer.findFirst({ where: { id: customerId, tenantId } });
    if (!customer) throw new Error("Customer not found");
    const nextBalance = Math.max(0, customer.balance + delta);
    const changed = nextBalance - customer.balance;
    const updated = await tx.walletCustomer.update({
      where: { id: customerId },
      // التعديل اليدوي تصحيح: بيغيّر الإجمالي (والمستوى) كمان
      data: { balance: nextBalance, lifetimePoints: Math.max(0, customer.lifetimePoints + changed), lastVisitAt: new Date() },
    });
    await tx.walletEvent.create({
      data: { tenantId, customerId, type: "ADJUST", delta: changed, note: "Manual balance adjustment", actorUserId: actor?.userId ?? null, actorName: actor?.name ?? null },
    });
    return updated;
  });
}
