// إضافة عضو جديد برمز عضوية فريد + البحث عن العضو بالكود (2026-12-13)
import crypto from "node:crypto";
import { prisma } from "../../config/db";
import { getOrCreateWalletSettings } from "./wallet.service";
import { studioOf, tierStatus, type WalletStudio } from "./wallet-studio";

const isCodeClash = (e: any) => e?.code === "P2002" && JSON.stringify(e?.meta?.target ?? "").includes("displayCode");

async function nextCode(tenantId: string, studio: WalletStudio, attempt: number) {
  if (studio.codeMode === "random") {
    const digits = attempt < 5 ? 5 : 8; // زحمة أرقام؟ نطوّل الرمز
    return studio.codePrefix + String(crypto.randomInt(10 ** (digits - 1), 10 ** digits));
  }
  // زيادة ذرّية: طلبين في نفس اللحظة = رقمين مختلفين
  const rows = await prisma.$queryRaw<{ codeSeq: number }[]>`UPDATE wallet_settings SET "codeSeq" = "codeSeq" + 1 WHERE "tenantId" = ${tenantId} RETURNING "codeSeq"`;
  return studio.codePrefix + String(10000 + Number(rows[0]?.codeSeq ?? 1));
}

export async function createMember(tenantId: string, data: { name: string; phone: string; tierId?: string | null; consentAt?: Date | null; balance?: number }) {
  const settings = await getOrCreateWalletSettings(tenantId);
  const studio = studioOf(settings);
  const manualTierId = data.tierId && studio.tiers.some((t) => t.id === data.tierId && t.min > 0) ? data.tierId : null;
  for (let attempt = 0; ; attempt++) {
    const displayCode = await nextCode(tenantId, studio, attempt);
    try {
      return await prisma.walletCustomer.create({
        data: { tenantId, name: data.name.trim(), phone: data.phone.trim(), displayCode, manualTierId, consentAt: data.consentAt ?? null, balance: data.balance ?? 0, lifetimePoints: data.balance ?? 0 },
      });
    } catch (e) {
      if (!isCodeClash(e) || attempt >= 20) throw e;
    }
  }
}

// الكود السري (من الـ QR) أو رمز العضوية القصير المكتوب باليد
export async function findMember(db: any, tenantId: string, raw: string): Promise<{ customer: any; byHand: boolean } | null> {
  const code = raw.trim();
  const exact = await db.walletCustomer.findFirst({ where: { tenantId, memberCode: code } });
  if (exact) return { customer: exact, byHand: false };
  const typed = await db.walletCustomer.findFirst({ where: { tenantId, displayCode: code.toUpperCase() } });
  return typed ? { customer: typed, byHand: true } : null;
}

export function memberLevel(studio: WalletStudio, c: { lifetimePoints?: number | null; balance: number; manualTierId?: string | null }) {
  return tierStatus(studio, c.lifetimePoints ?? c.balance, c.manualTierId);
}
