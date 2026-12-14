import type { PrismaClient } from "@prisma/client";

export interface OtpRow {
  id: string;
  phone: string;
  purpose: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  usedAt: Date | null;
}
export type ReserveResult = { ok: true; id: string } | { ok: false; reason: "WAIT" | "PHONE_LIMIT" | "TENANT_LIMIT"; retryAfterSec: number };
export interface ReserveInput {
  tenantId: string;
  phone: string;
  purpose: string;
  codeHash: string;
  now: Date;
  expiresAt: Date;
  resendAfterMs: number;
  perPhoneHour: number;
  perTenantHour: number;
}

export interface OtpStore {
  // الحدود + إلغاء الأكواد القديمة + تسجيل الكود الجديد: كله تحت قفل واحد للشركة
  reserve(i: ReserveInput): Promise<ReserveResult>;
  cancel(id: string): Promise<void>;
  latest(tenantId: string, phone: string): Promise<OtpRow | null>;
  // محاولة واحدة (ذرّي): false = الكود اتستخدم أو انتهى أو المحاولات خلصت
  takeAttempt(tenantId: string, id: string, max: number, now: Date): Promise<boolean>;
  // استخدام مرة واحدة بس
  use(tenantId: string, id: string, now: Date): Promise<boolean>;
}

const HOUR = 3600_000;

export class PrismaOtpStore implements OtpStore {
  constructor(private readonly db: PrismaClient) {}

  reserve(i: ReserveInput): Promise<ReserveResult> {
    return this.db.$transaction(async (tx): Promise<ReserveResult> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sms-otp:${i.tenantId}`}, 0))`;
      const since = new Date(i.now.getTime() - HOUR);
      const mine = await tx.smsOtpCode.findMany({
        where: { tenantId: i.tenantId, phone: i.phone, createdAt: { gt: since } },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      });
      const wait = (until: number) => Math.max(1, Math.ceil((until - i.now.getTime()) / 1000));
      const last = mine[mine.length - 1];
      if (last && i.now.getTime() - last.createdAt.getTime() < i.resendAfterMs) return { ok: false, reason: "WAIT", retryAfterSec: wait(last.createdAt.getTime() + i.resendAfterMs) };
      if (mine.length >= i.perPhoneHour) return { ok: false, reason: "PHONE_LIMIT", retryAfterSec: wait(mine[mine.length - i.perPhoneHour].createdAt.getTime() + HOUR) };
      if ((await tx.smsOtpCode.count({ where: { tenantId: i.tenantId, createdAt: { gt: since } } })) >= i.perTenantHour) {
        return { ok: false, reason: "TENANT_LIMIT", retryAfterSec: 600 };
      }
      // كود واحد شغّال لكل رقم: الجديد بيلغي القديم
      await tx.smsOtpCode.updateMany({ where: { tenantId: i.tenantId, phone: i.phone, usedAt: null }, data: { usedAt: i.now } });
      const row = await tx.smsOtpCode.create({
        data: { tenantId: i.tenantId, phone: i.phone, purpose: i.purpose, codeHash: i.codeHash, expiresAt: i.expiresAt, createdAt: i.now },
        select: { id: true },
      });
      return { ok: true, id: row.id };
    });
  }

  async cancel(id: string) {
    await this.db.smsOtpCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
  }

  latest(tenantId: string, phone: string) {
    return this.db.smsOtpCode.findFirst({ where: { tenantId, phone, usedAt: null }, orderBy: { createdAt: "desc" } });
  }

  async takeAttempt(tenantId: string, id: string, max: number, now: Date) {
    const r = await this.db.smsOtpCode.updateMany({ where: { id, tenantId, usedAt: null, expiresAt: { gt: now }, attempts: { lt: max } }, data: { attempts: { increment: 1 } } });
    return r.count === 1;
  }

  async use(tenantId: string, id: string, now: Date) {
    const r = await this.db.smsOtpCode.updateMany({ where: { id, tenantId, usedAt: null }, data: { usedAt: now } });
    return r.count === 1;
  }
}
