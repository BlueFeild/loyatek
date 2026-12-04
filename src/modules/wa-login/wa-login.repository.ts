import type { PrismaClient } from "@prisma/client";
import type { StoredCode, WaLoginChannel, WaLoginSettingsView, WaLoginSource, WaLoginStore } from "./wa-login.types";

// Prisma بس - مفيش منطق هنا
export class PrismaWaLoginStore implements WaLoginStore {
  constructor(private readonly db: PrismaClient) {}

  private view(row: { enabled: boolean; requireOnBooking: boolean; siteOrigins: string[]; templateLang: string; smsFallback?: boolean } | null): WaLoginSettingsView {
    return {
      enabled: row?.enabled ?? false,
      requireOnBooking: row?.requireOnBooking ?? false,
      siteOrigins: row?.siteOrigins ?? [],
      templateLang: row?.templateLang === "ar" ? "ar" : "en",
      smsFallback: row?.smsFallback ?? false,
    };
  }

  async settings(tenantId: string) {
    return this.view(await this.db.waLoginSettings.findUnique({ where: { tenantId } }));
  }

  async saveSettings(tenantId: string, patch: Partial<WaLoginSettingsView>) {
    const row = await this.db.waLoginSettings.upsert({ where: { tenantId }, create: { tenantId, ...patch }, update: patch });
    return this.view(row);
  }

  countCodesSince(tenantId: string, by: { phone?: string; ip?: string }, since: Date) {
    return this.db.waLoginCode.count({ where: { tenantId, createdAt: { gte: since }, ...(by.phone ? { phone: by.phone } : {}), ...(by.ip ? { ip: by.ip } : {}) } });
  }

  async createCode(row: { tenantId: string; phone: string; codeHash: string; expiresAt: Date; ip: string | null; source: WaLoginSource; channel?: WaLoginChannel }) {
    return (await this.db.waLoginCode.create({ data: row, select: { id: true } })).id;
  }

  async deleteCode(id: string) {
    await this.db.waLoginCode.delete({ where: { id } }).catch(() => {});
  }

  latestOpenCode(tenantId: string, phone: string, now: Date): Promise<StoredCode | null> {
    return this.db.waLoginCode.findFirst({
      where: { tenantId, phone, usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      select: { id: true, codeHash: true, expiresAt: true, attempts: true, usedAt: true },
    });
  }

  async addAttempt(id: string, max: number) {
    const r = await this.db.waLoginCode.updateMany({ where: { id, attempts: { lt: max } }, data: { attempts: { increment: 1 } } });
    return r.count === 1;
  }

  async markUsed(id: string, now: Date) {
    const r = await this.db.waLoginCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: now } });
    return r.count === 1;
  }

  async usage(tenantId: string, since: Date) {
    const [sent, verified] = await Promise.all([
      this.db.waLoginCode.count({ where: { tenantId, createdAt: { gte: since }, source: { not: "test" } } }),
      this.db.waLoginCode.count({ where: { tenantId, createdAt: { gte: since }, usedAt: { not: null }, source: { not: "test" } } }),
    ]);
    return { sent, verified };
  }

  // ---------- SMS + التقرير + الأرقام الممنوعة ----------
  async setChannel(id: string, channel: WaLoginChannel) {
    await this.db.waLoginCode.updateMany({ where: { id }, data: { channel } });
  }

  async isBlocked(tenantId: string, phone: string) {
    return (await this.db.waLoginBlock.count({ where: { tenantId, phone } })) > 0;
  }

  attemptsSince(tenantId: string, since: Date) {
    return this.db.waLoginCode.findMany({
      where: { tenantId, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: 20000,
      select: { id: true, phone: true, source: true, channel: true, createdAt: true, usedAt: true },
    });
  }

  listBlocks(tenantId: string) {
    return this.db.waLoginBlock.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 500, select: { id: true, phone: true, reason: true, createdAt: true } });
  }

  addBlock(tenantId: string, phone: string, reason: string | null) {
    return this.db.waLoginBlock.upsert({
      where: { tenantId_phone: { tenantId, phone } },
      create: { tenantId, phone, reason },
      update: { reason },
      select: { id: true, phone: true, reason: true, createdAt: true },
    });
  }

  async removeBlock(tenantId: string, id: string) {
    return (await this.db.waLoginBlock.deleteMany({ where: { tenantId, id } })).count === 1;
  }

  async phoneOfAttempt(tenantId: string, codeId: string) {
    return (await this.db.waLoginCode.findFirst({ where: { tenantId, id: codeId }, select: { phone: true } }))?.phone ?? null;
  }
}
