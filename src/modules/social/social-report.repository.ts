import crypto from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import type { ReportInput, ReportSettingsView } from "./social-report.service";

// تقرير السوشيال: Prisma بس (الحسابات نفسها في buildReport)

const newToken = () => crypto.randomBytes(24).toString("hex");

export interface ReportRows extends ReportInput {
  company: string | null;
  accounts: ReportAccount[];
}

export interface ReportAccount {
  id: string;
  platform: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
}

export interface ReportStore {
  settings(tenantId: string): Promise<ReportSettingsView>;
  updateSettings(tenantId: string, data: Prisma.SocialReportSettingsUpdateInput): Promise<void>;
  rotate(tenantId: string): Promise<void>;
  note(tenantId: string, month: string): Promise<string | null>;
  saveNote(tenantId: string, month: string, text: string): Promise<void>;
  // accountIds = حسابات معيّنة بس (null = كل الحسابات + واتساب)
  rows(tenantId: string, range: { from: Date; to: Date }, prev: { from: Date; to: Date }, accountIds?: string[] | null): Promise<ReportRows>;
  tenantByToken(token: string): Promise<string | null>;
  dueMonthly(period: string, limit: number): Promise<{ tenantId: string; shareToken: string; recipients: string[]; brand: string }[]>;
  claimMonthly(tenantId: string, period: string): Promise<boolean>;
  releaseMonthly(tenantId: string, period: string): Promise<void>;
}

export class PrismaReportRepository implements ReportStore {
  constructor(private readonly db: PrismaClient) {}

  async settings(tenantId: string): Promise<ReportSettingsView> {
    // أول زيارة: صفحة التقارير بتطلب الإعدادات والتقرير في نفس اللحظة، فطلبين بيحاولوا يعملوا الصف مع بعض.
    // اللي يخسر السباق (P2002) يقرا الصف اللي التاني عمله بدل ما يرجع خطأ
    const s = await this.db.socialReportSettings
      .upsert({ where: { tenantId }, create: { tenantId, shareToken: newToken() }, update: {} })
      .catch(async (err: unknown) => {
        if ((err as { code?: string })?.code !== "P2002") throw err;
        return this.db.socialReportSettings.findUniqueOrThrow({ where: { tenantId } });
      });
    return { brandName: s.brandName, logoDataUrl: s.logoDataUrl, accentColor: s.accentColor, hidePlatformName: s.hidePlatformName, recipients: s.recipients, monthlyEmail: s.monthlyEmail, shareToken: s.shareToken, lastSentPeriod: s.lastSentPeriod };
  }

  async updateSettings(tenantId: string, data: Prisma.SocialReportSettingsUpdateInput) {
    await this.settings(tenantId);
    await this.db.socialReportSettings.update({ where: { tenantId }, data });
  }

  async rotate(tenantId: string) {
    await this.updateSettings(tenantId, { shareToken: newToken() });
  }

  async note(tenantId: string, month: string) {
    const n = await this.db.socialReportNote.findUnique({ where: { tenantId_month: { tenantId, month } }, select: { text: true } });
    return n?.text ?? null;
  }

  async saveNote(tenantId: string, month: string, text: string) {
    if (!text) {
      await this.db.socialReportNote.deleteMany({ where: { tenantId, month } });
      return;
    }
    await this.db.socialReportNote.upsert({ where: { tenantId_month: { tenantId, month } }, create: { tenantId, month, text }, update: { text } });
  }

  async rows(tenantId: string, range: { from: Date; to: Date }, prev: { from: Date; to: Date }, accountIds: string[] | null = null): Promise<ReportRows> {
    const only = accountIds ? { accountId: { in: accountIds } } : {};
    const [tenant, messages, targets, ads, whatsapp, prevPublished, prevIn, accounts] = await Promise.all([
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      this.db.socialMessage.findMany({ where: { tenantId, ...only, createdAt: { gte: range.from, lt: range.to } }, select: { kind: true, direction: true, threadKey: true, accountId: true, sentById: true, createdAt: true }, take: 20000 }),
      this.db.socialPostTarget.findMany({
        where: { post: { tenantId }, ...only, OR: [{ publishedAt: { gte: range.from, lt: range.to } }, { status: "FAILED", post: { scheduledAt: { gte: range.from, lt: range.to } } }] },
        select: { status: true, permalink: true, publishedAt: true, account: { select: { platform: true, name: true } }, post: { select: { caption: true, media: { select: { kind: true } } } } },
        take: 2000,
      }),
      this.db.socialAdCampaign.findMany({
        where: { tenantId, ...only, metaAdId: { not: null }, startAt: { lt: range.to }, endAt: { gte: range.from } },
        select: { platform: true, objective: true, status: true, currency: true, spend: true, impressions: true, reach: true, clicks: true, conversations: true },
      }),
      // واتساب مش تابع لصفحة معيّنة: بيظهر في التقرير الكامل بس
      accountIds ? [] : this.db.whatsappMessage.groupBy({ by: ["direction"], where: { tenantId, createdAt: { gte: range.from, lt: range.to } }, _count: { _all: true } }),
      this.db.socialPostTarget.count({ where: { post: { tenantId }, ...only, status: "PUBLISHED", publishedAt: { gte: prev.from, lt: prev.to } } }),
      this.db.socialMessage.count({ where: { tenantId, ...only, direction: "IN", createdAt: { gte: prev.from, lt: prev.to } } }),
      this.db.socialAccount.findMany({ where: { tenantId, status: { not: "DISCONNECTED" } }, orderBy: [{ platform: "asc" }, { name: "asc" }], select: { id: true, platform: true, name: true, username: true, pictureUrl: true } }),
    ]);
    return {
      company: tenant?.name ?? null,
      accounts,
      messages,
      targets: targets.map((t) => ({ platform: t.account.platform, accountName: t.account.name, status: t.status, permalink: t.permalink, publishedAt: t.publishedAt, caption: t.post.caption, mediaKind: t.post.media?.kind ?? null })),
      ads: ads.map((a) => ({ ...a, spend: Number(a.spend) })),
      whatsapp: whatsapp.map((w) => ({ direction: w.direction, count: w._count._all })),
      previous: { published: prevPublished, messagesIn: prevIn },
    };
  }

  async tenantByToken(token: string) {
    const s = await this.db.socialReportSettings.findUnique({ where: { shareToken: token }, select: { tenantId: true, tenant: { select: { accountStatus: true } } } });
    return s && s.tenant.accountStatus === "ACTIVE" ? s.tenantId : null;
  }

  async dueMonthly(period: string, limit: number) {
    const rows = await this.db.socialReportSettings.findMany({
      where: { monthlyEmail: true, NOT: { recipients: { isEmpty: true } }, OR: [{ lastSentPeriod: null }, { lastSentPeriod: { not: period } }], tenant: { accountStatus: "ACTIVE" } },
      select: { tenantId: true, shareToken: true, recipients: true, brandName: true, tenant: { select: { name: true } } },
      take: limit,
    });
    return rows.map((r) => ({ tenantId: r.tenantId, shareToken: r.shareToken, recipients: r.recipients, brand: r.brandName || r.tenant.name }));
  }

  // قفل ذرّي: لو سيرفرين شغالين، واحد بس يبعت
  async claimMonthly(tenantId: string, period: string) {
    const r = await this.db.socialReportSettings.updateMany({ where: { tenantId, OR: [{ lastSentPeriod: null }, { lastSentPeriod: { not: period } }] }, data: { lastSentPeriod: period } });
    return r.count > 0;
  }

  // ولا إيميل اتبعت: نسيب الشهر مفتوح عشان التشغيلة الجاية تحاول تاني
  async releaseMonthly(tenantId: string, period: string) {
    await this.db.socialReportSettings.updateMany({ where: { tenantId, lastSentPeriod: period }, data: { lastSentPeriod: null } });
  }
}
