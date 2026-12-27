import { Prisma, PrismaClient } from "@prisma/client";
import { AD_LIMITS, type AdTargeting } from "./ads-types";
import { AppError } from "../../core/errors";

// اللي خدمة الإعلانات محتاجاه من التخزين (Prisma هنا، ونسخة في الذاكرة للاختبارات)

export interface StoredAdsAuth {
  accessToken: string; // متشفّر
  tokenExpiresAt: Date | null;
}

// البوست اللي اتنشر وعايزين نموّله (هدف واحد = صفحة واحدة / حساب انستجرام واحد)
export interface BoostTarget {
  targetId: string;
  status: string;
  externalPostId: string | null;
  permalink: string | null;
  caption: string;
  accountId: string;
  accountName: string;
  platform: string;
  accountExternalId: string;
  // انستجرام: صفحة فيسبوك المربوطة بيه
  accountParentId: string | null;
  accountStatus: string;
  // ملف البوست عندنا (لإعلان واتساب بنعمل الإعلان من نفس الصورة)
  media: { kind: string; publicKey: string } | null;
  // ستوري (بتختفي بعد 24 ساعة) مابتتموّلش
  story?: boolean;
}

export type UploadSource = Pick<BoostTarget, "accountId" | "accountName" | "platform" | "accountExternalId" | "accountParentId" | "accountStatus"> & { media: { kind: string; publicKey: string } };

export interface AdCampaignRow {
  id: string;
  tenantId: string;
  accountId: string | null;
  accountName: string | null;
  platform: string;
  postExternalId: string;
  permalink: string | null;
  caption: string | null;
  adAccountId: string;
  adAccountName: string | null;
  currency: string;
  objective: string;
  dailyBudget: number;
  startAt: Date;
  endAt: Date;
  targeting: AdTargeting;
  status: string;
  metaStatus: string | null;
  reviewFeedback: string | null;
  error: string | null;
  metaCampaignId: string | null;
  metaAdSetId: string | null;
  metaAdId: string | null;
  impressions: number;
  reach: number;
  clicks: number;
  engagements: number;
  conversations: number;
  spend: number;
  syncedAt: Date | null;
  createdAt: Date;
}

export interface NewAdCampaign {
  tenantId: string;
  accountId: string;
  platform: string;
  postExternalId: string;
  permalink: string | null;
  caption: string | null;
  adAccountId: string;
  adAccountName: string | null;
  currency: string;
  objective: string;
  dailyBudget: number;
  startAt: Date;
  endAt: Date;
  targeting: AdTargeting;
  createdById: string | null;
}

export type AdCampaignPatch = Partial<
  Pick<
    AdCampaignRow,
    "status" | "metaStatus" | "reviewFeedback" | "error" | "metaCampaignId" | "metaAdSetId" | "metaAdId" | "dailyBudget" | "impressions" | "reach" | "clicks" | "engagements" | "conversations" | "spend" | "syncedAt"
  > & { metaCreativeId: string | null }
>;

export interface AdEventView {
  action: string;
  userId: string | null;
  details: Record<string, unknown> | null;
  createdAt: Date;
}

export interface AdsStore {
  saveAuth(tenantId: string, auth: StoredAdsAuth & { connectedById: string | null }): Promise<void>;
  getAuth(tenantId: string): Promise<StoredAdsAuth | null>;
  boostTarget(tenantId: string, targetId: string): Promise<BoostTarget | null>;
  // أكونت الشركة + ملف مرفوع عندها (إعلان من غير منشور)
  uploadSource(tenantId: string, accountId: string, mediaId: string): Promise<UploadSource | null>;
  // نفس البوست بيتعمل له إعلان دلوقتي (نفس الضغطة اتبعتت مرتين)
  creatingSince(tenantId: string, postExternalId: string, since: Date): Promise<boolean>;
  createCampaign(c: NewAdCampaign): Promise<string>;
  updateCampaign(id: string, patch: AdCampaignPatch): Promise<void>;
  getCampaign(tenantId: string, id: string): Promise<AdCampaignRow | null>;
  listCampaigns(tenantId: string): Promise<AdCampaignRow[]>;
  addEvent(e: { tenantId: string; campaignId: string; userId: string | null; action: string; details?: Record<string, unknown> }): Promise<void>;
  events(tenantId: string, campaignId: string): Promise<AdEventView[]>;
  // محادثات واتساب وصلت عندنا من الإعلانات دي (رقم الإعلان عند Meta ← العدد)
  adChats(tenantId: string, metaAdIds: string[]): Promise<Map<string, number>>;
}

const campaignInclude = { account: { select: { name: true } } } as const;

function toRow(c: any): AdCampaignRow {
  return {
    id: c.id,
    tenantId: c.tenantId,
    accountId: c.accountId,
    accountName: c.account?.name ?? null,
    platform: c.platform,
    postExternalId: c.postExternalId,
    permalink: c.permalink,
    caption: c.caption,
    adAccountId: c.adAccountId,
    adAccountName: c.adAccountName,
    currency: c.currency,
    objective: c.objective,
    dailyBudget: Number(c.dailyBudget),
    startAt: c.startAt,
    endAt: c.endAt,
    targeting: c.targeting as AdTargeting,
    status: c.status,
    metaStatus: c.metaStatus,
    reviewFeedback: c.reviewFeedback,
    error: c.error,
    metaCampaignId: c.metaCampaignId,
    metaAdSetId: c.metaAdSetId,
    metaAdId: c.metaAdId,
    impressions: c.impressions,
    reach: c.reach,
    clicks: c.clicks,
    engagements: c.engagements,
    conversations: c.conversations ?? 0,
    spend: Number(c.spend),
    syncedAt: c.syncedAt,
    createdAt: c.createdAt,
  };
}

// الوصول لقاعدة البيانات بس - كل حاجة بشركة صاحب الطلب
export class PrismaAdsRepository implements AdsStore {
  constructor(private readonly db: PrismaClient) {}

  async adChats(tenantId: string, metaAdIds: string[]) {
    if (!metaAdIds.length) return new Map<string, number>();
    const rows = await this.db.whatsappConversation.groupBy({ by: ["sourceAdId"], where: { tenantId, sourceAdId: { in: metaAdIds } }, _count: { _all: true } });
    return new Map(rows.map((r) => [String(r.sourceAdId), r._count._all]));
  }

  async saveAuth(tenantId: string, auth: StoredAdsAuth & { connectedById: string | null }) {
    await this.db.socialAdsAuth.upsert({ where: { tenantId }, create: { tenantId, ...auth }, update: auth });
  }

  getAuth(tenantId: string) {
    return this.db.socialAdsAuth.findUnique({ where: { tenantId }, select: { accessToken: true, tokenExpiresAt: true } });
  }

  async boostTarget(tenantId: string, targetId: string) {
    const t = await this.db.socialPostTarget.findFirst({
      where: { id: targetId, post: { tenantId } },
      select: {
        id: true,
        status: true,
        externalPostId: true,
        permalink: true,
        post: { select: { caption: true, options: true, media: { select: { kind: true, publicKey: true } } } },
        account: { select: { id: true, name: true, platform: true, externalId: true, parentId: true, status: true } },
      },
    });
    if (!t) return null;
    return {
      targetId: t.id,
      status: t.status,
      externalPostId: t.externalPostId,
      permalink: t.permalink,
      caption: t.post.caption,
      accountId: t.account.id,
      accountName: t.account.name,
      platform: t.account.platform,
      accountExternalId: t.account.externalId,
      accountParentId: t.account.parentId,
      accountStatus: t.account.status,
      media: t.post.media ?? null,
      story: (t.post.options as { kind?: string } | null)?.kind === "story",
    };
  }

  async uploadSource(tenantId: string, accountId: string, mediaId: string) {
    const [a, media] = await Promise.all([
      this.db.socialAccount.findFirst({ where: { id: accountId, tenantId }, select: { id: true, name: true, platform: true, externalId: true, parentId: true, status: true } }),
      this.db.socialMedia.findFirst({ where: { id: mediaId, tenantId }, select: { kind: true, publicKey: true } }),
    ]);
    if (!a || !media) return null;
    return { accountId: a.id, accountName: a.name, platform: a.platform, accountExternalId: a.externalId, accountParentId: a.parentId, accountStatus: a.status, media };
  }

  async creatingSince(tenantId: string, postExternalId: string, since: Date) {
    const n = await this.db.socialAdCampaign.count({ where: { tenantId, postExternalId, status: "CREATING", createdAt: { gte: since } } });
    return n > 0;
  }

  async createCampaign(c: NewAdCampaign) {
    // قفل على (الشركة + البوست) والفحص جوه نفس الـ transaction: ضغطتين "Boost" في نفس اللحظة
    // كانوا بيعدّوا الفحص الاتنين ويعملوا حملتين مدفوعتين (تدقيق MSG-03)
    const row = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"ad-boost:" + c.tenantId + ":" + c.postExternalId}))`;
      const since = new Date(Date.now() - AD_LIMITS.duplicateWindowMs);
      const busy = await tx.socialAdCampaign.count({ where: { tenantId: c.tenantId, postExternalId: c.postExternalId, status: "CREATING", createdAt: { gte: since } } });
      if (busy > 0) throw new AppError(409, "BOOST_IN_PROGRESS", "This post is already being boosted — wait a moment and refresh.");
      return tx.socialAdCampaign.create({
        data: { ...c, targeting: c.targeting as unknown as Prisma.InputJsonValue, dailyBudget: new Prisma.Decimal(c.dailyBudget) },
        select: { id: true },
      });
    });
    return row.id;
  }

  async updateCampaign(id: string, patch: AdCampaignPatch) {
    const { dailyBudget, spend, ...rest } = patch;
    await this.db.socialAdCampaign.update({
      where: { id },
      data: { ...rest, ...(dailyBudget !== undefined ? { dailyBudget: new Prisma.Decimal(dailyBudget) } : {}), ...(spend !== undefined ? { spend: new Prisma.Decimal(spend) } : {}) },
    });
  }

  async getCampaign(tenantId: string, id: string) {
    const c = await this.db.socialAdCampaign.findFirst({ where: { id, tenantId }, include: campaignInclude });
    return c ? toRow(c) : null;
  }

  async listCampaigns(tenantId: string) {
    const rows = await this.db.socialAdCampaign.findMany({ where: { tenantId }, include: campaignInclude, orderBy: { createdAt: "desc" }, take: 100 });
    return rows.map(toRow);
  }

  async addEvent(e: { tenantId: string; campaignId: string; userId: string | null; action: string; details?: Record<string, unknown> }) {
    await this.db.socialAdEvent.create({ data: { ...e, details: (e.details ?? undefined) as Prisma.InputJsonValue | undefined } });
  }

  async events(tenantId: string, campaignId: string) {
    const rows = await this.db.socialAdEvent.findMany({ where: { tenantId, campaignId }, orderBy: { createdAt: "desc" }, take: 50, select: { action: true, userId: true, details: true, createdAt: true } });
    return rows.map((r) => ({ ...r, details: (r.details as Record<string, unknown> | null) ?? null }));
  }
}
