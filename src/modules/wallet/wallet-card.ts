// صفحة "كارتي" للعميل (2026-12-01): لينك ثابت /card/:slug/:token بيوري الأختام + الهدية + الـ QR في أي وقت.
// التوكن = HMAC لرقم العميل (مافيش عمود في الداتابيز). اللي معاه اللينك = صاحب الكارت (زي لينك تغيير الحجز).
import crypto from "node:crypto";
import { prisma } from "../../config/db";
import { frontendBaseUrl } from "../booking/booking-manage-link";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret() {
  const base = process.env.WALLET_CARD_SECRET || process.env.JWT_ACCESS_SECRET || "dev-wallet-card";
  return `${base}:wallet-card`;
}

function sign(id: string) {
  return crypto.createHmac("sha256", secret()).update(id).digest("hex").slice(0, 32);
}

export function walletCardToken(customerId: string) {
  return `${customerId}.${sign(customerId)}`;
}

export function readWalletCardToken(token: string): string | null {
  const [id, sig] = String(token || "").split(".");
  if (!id || !sig || !UUID.test(id) || sig.length !== 32) return null;
  const good = sign(id);
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good)) ? id : null;
  } catch {
    return null;
  }
}

export function walletCardUrl(slug: string, customerId: string) {
  return `${frontendBaseUrl()}/card/${slug}/${walletCardToken(customerId)}`;
}

// شكل الكارت للعميل (من غير أي بيانات تانية عن الشركة)
export async function walletCardView(tenantId: string, customerId: string) {
  const customer = await prisma.walletCustomer.findFirst({ where: { id: customerId, tenantId } });
  if (!customer) return null;
  const rewards = await prisma.walletReward.count({ where: { tenantId, customerId, status: "AVAILABLE" } });
  return {
    name: customer.name,
    balance: customer.balance,
    tier: customer.tier,
    memberCode: customer.memberCode,
    rewardsAvailable: rewards,
    joinedAt: customer.createdAt,
    lastVisitAt: customer.lastVisitAt,
  };
}

// "5 of 9 stamps — 4 more for Free karak" (للرسايل)
export function progressText(engine: string, balance: number, stampCount: number, reward: string, lang: "en" | "ar") {
  if (engine !== "stamp") return lang === "ar" ? `رصيدك ${balance} نقطة` : `Your balance: ${balance} points`;
  const left = Math.max(0, stampCount - balance);
  return lang === "ar"
    ? `${balance} من ${stampCount} أختام — فاضل ${left} على ${reward}`
    : `${balance} of ${stampCount} stamps — ${left} more for ${reward}`;
}
