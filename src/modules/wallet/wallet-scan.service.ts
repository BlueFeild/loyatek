import { prisma } from "../../config/db";
import { getOrCreateWalletSettings } from "./wallet.service";
import { computeStamp } from "./stamp-logic";
import { findMember, memberLevel } from "./wallet-members";
import { earnFromAmount, studioOf, unitLabel } from "./wallet-studio";

export class WalletFlowError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface Actor {
  userId: string;
  name: string;
  role?: string;
}

// اسم الموظف بيتسجّل وقت الحركة في سجل المراجعة
export async function resolveActor(userId: string, role?: string): Promise<Actor> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  return { userId, name: user?.name ?? "Unknown staff", role };
}

// نسخة العميل اللي بترجع للموظف - من غير memberCode، لأنه الكود نفسه
// اللي الموظف لسه ماسحه، ومالوش لازمة يرجع تاني
function customerView(c: any) {
  return { id: c.id as string, name: c.name as string, phone: c.phone as string, balance: c.balance as number, tier: c.tier as string, lastVisitAt: c.lastVisitAt as Date | null, displayCode: (c.displayCode ?? null) as string | null };
}

// نفس الرد لكل حركات الكاشير: العميل + مستواه + هداياه + قواعد البرنامج
async function resultView(settings: any, customer: any, db?: any) {
  const studio = studioOf(settings);
  return {
    customer: customerView(customer),
    engine: settings.engine as string,
    stampCount: settings.stampCount as number,
    rewardText: settings.rewardText as string,
    pointsRate: settings.pointsRate as number,
    cashbackPct: settings.cashbackPct as number,
    earnEvery: studio.earnEvery,
    unitName: studio.unitName,
    level: studio.tiersOn ? memberLevel(studio, customer) : null,
    availableRewards: await rewardsView(customer.id, db),
  };
}

const UNKNOWN_CODE = "This code doesn't belong to any member of your loyalty program";
// الموظف يقدر يكتب رمز العضوية القصير بس لو صاحب العمل سامح بالتعديل اليدوي (غير كده لازم مسح الـ QR)
async function memberByCode(db: any, tenantId: string, code: string, settings: any, actor?: Actor) {
  const found = await findMember(db, tenantId, code);
  if (!found) throw new WalletFlowError(UNKNOWN_CODE, 404);
  if (found.byHand && settings.allowOverrides === false && actor?.role === "STAFF") {
    throw new WalletFlowError("Typing the code is turned off for staff — please scan the customer's card.", 403);
  }
  return found;
}

async function rewardsView(customerId: string, db: any = prisma) {
  const rows = await db.walletReward.findMany({
    where: { customerId, status: "AVAILABLE" },
    orderBy: { createdAt: "asc" },
    select: { id: true, label: true, createdAt: true },
  });
  return rows as { id: string; label: string; createdAt: Date }[];
}

// "Scan" - بحث بالكود بس، من غير أي تغيير. الموظف بيشوف العميل ورصيده
// وهداياه قبل ما يضغط ختم أو تسليم
export async function scanByCode(tenantId: string, code: string, actor?: Actor) {
  const settings = await getOrCreateWalletSettings(tenantId);
  const { customer } = await memberByCode(prisma, tenantId, code, settings, actor);
  return resultView(settings, customer);
}

// نقاط / كاش باك: إضافة بقيمة الفاتورة أو بعدد مباشر، أو استبدال (points بالسالب). القفل زي الختم بالظبط
export async function changePointsByCode(tenantId: string, code: string, input: { amount?: number; points?: number }, actor: Actor) {
  const settings = await getOrCreateWalletSettings(tenantId);
  if (settings.engine === "stamp") throw new WalletFlowError("This program collects stamps — use “Add stamp” instead.", 400);
  const studio = studioOf(settings);
  const delta = input.amount !== undefined ? earnFromAmount(settings.engine, input.amount, settings, studio.earnEvery) : Math.trunc(input.points ?? 0);
  if (delta === 0) throw new WalletFlowError("This amount is too small to earn points.", 400);

  return prisma.$transaction(async (tx: any) => {
    const { customer: found, byHand } = await memberByCode(tx, tenantId, code, settings, actor);
    await tx.$queryRaw`SELECT id FROM wallet_customers WHERE id = ${found.id} FOR UPDATE`;
    const before = await tx.walletCustomer.findUnique({ where: { id: found.id } });
    if (before.balance + delta < 0) throw new WalletFlowError("The customer's balance isn't enough.", 400);
    const updated = await tx.walletCustomer.update({
      where: { id: found.id },
      // الاستبدال بيقلل الرصيد بس؛ الإجمالي (المستوى) مابيتأثرش
      data: { balance: before.balance + delta, lifetimePoints: (before.lifetimePoints ?? before.balance) + Math.max(0, delta), lastVisitAt: new Date() },
    });
    await tx.walletEvent.create({
      data: { tenantId, customerId: found.id, type: delta > 0 ? "POINTS" : "POINTS_USED", delta, note: input.amount !== undefined ? `Purchase ${input.amount}` : byHand ? "Member code typed" : null, actorUserId: actor.userId, actorName: actor.name },
    });
    const oldTier = memberLevel(studio, before).tier;
    const newTier = memberLevel(studio, updated).tier;
    return { ...(await resultView(settings, updated, tx)), delta, upgradedTo: studio.tiersOn && newTier.min > oldTier.min ? newTier.name : null };
  });
}

// إضافة ختم - لازم الكود نفسه (اللي بيظهر عند العميل)، مش الـ id ولا
// رقم التليفون؛ يعني من غير ما العميل يكون موجود وكوده معاه الموظف مش
// هيقدر يختم. القفل (FOR UPDATE) بيمنع ضغطتين في نفس اللحظة من إنهم
// يتخطّوا بعض ويضيّعوا ختم أو هدية
export async function addStampByCode(tenantId: string, code: string, actor: Actor) {
  const settings = await getOrCreateWalletSettings(tenantId);
  if (settings.engine !== "stamp") {
    throw new WalletFlowError(
    "This program collects points, not stamps — add points instead.",
      400
    );
  }

  return prisma.$transaction(async (tx: any) => {
    const { customer: found } = await memberByCode(tx, tenantId, code, settings, actor);

    await tx.$queryRaw`SELECT id FROM wallet_customers WHERE id = ${found.id} FOR UPDATE`;
    const customer = await tx.walletCustomer.findUnique({ where: { id: found.id } });

    const { balance, rewardsEarned } = computeStamp(customer.balance, settings.stampCount);
    const updated = await tx.walletCustomer.update({
      where: { id: customer.id },
      data: { balance, lifetimePoints: (customer.lifetimePoints ?? customer.balance) + 1, lastVisitAt: new Date() },
    });

    await tx.walletEvent.create({
      data: { tenantId, customerId: customer.id, type: "STAMP", delta: 1, actorUserId: actor.userId, actorName: actor.name },
    });

    for (let i = 0; i < rewardsEarned; i++) {
      await tx.walletReward.create({ data: { tenantId, customerId: customer.id, label: settings.rewardText } });
      await tx.walletEvent.create({
        data: {
          tenantId,
          customerId: customer.id,
          type: "REWARD_EARNED",
          note: settings.rewardText,
          actorUserId: actor.userId,
          actorName: actor.name,
        },
      });
    }

    return { ...(await resultView(settings, updated, tx)), rewardsEarned };
  });
}

// تسليم هدية - بردو بالكود نفسه، وبيسلّم أقدم هدية متاحة
export async function redeemRewardByCode(tenantId: string, code: string, actor: Actor) {
  const settings = await getOrCreateWalletSettings(tenantId);

  return prisma.$transaction(async (tx: any) => {
    const { customer: found } = await memberByCode(tx, tenantId, code, settings, actor);

    await tx.$queryRaw`SELECT id FROM wallet_customers WHERE id = ${found.id} FOR UPDATE`;

    const reward = await tx.walletReward.findFirst({
      where: { customerId: found.id, status: "AVAILABLE" },
      orderBy: { createdAt: "asc" },
    });
    if (!reward) throw new WalletFlowError("This member has no gift waiting to be redeemed", 400);

    const claimed = await tx.walletReward.updateMany({
      where: { id: reward.id, status: "AVAILABLE" },
      data: { status: "REDEEMED", redeemedAt: new Date(), redeemedByName: actor.name },
    });
    if (claimed.count !== 1) throw new WalletFlowError("This gift was just redeemed — please scan again", 409);

    await tx.walletEvent.create({
      data: {
        tenantId,
        customerId: found.id,
        type: "REWARD_REDEEMED",
        note: reward.label,
        actorUserId: actor.userId,
        actorName: actor.name,
      },
    });

    const customer = await tx.walletCustomer.findUnique({ where: { id: found.id } });
    return { ...(await resultView(settings, customer, tx)), redeemedLabel: reward.label as string };
  });
}

// آخر الحركات على كروت العملاء - للمدير/المالك عشان يراجع الموظفين
export async function listRecentActivity(tenantId: string, limit = 50) {
  const events = await prisma.walletEvent.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 200),
    include: { customer: { select: { name: true, phone: true } } },
  });
  return events;
}
