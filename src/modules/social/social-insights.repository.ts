import type { PrismaClient } from "@prisma/client";
import type { AccountForPublish } from "./social.repository";
import type { InsightNumbers } from "./social-insights.gateways";

// أرقام البوستات: Prisma بس (كل استعلام بالـ tenantId ما عدا الـ job اللي بيلف على كل الشركات)

export interface DueTarget {
  targetId: string;
  postId: string;
  tenantId: string;
  platform: string;
  externalPostId: string;
  mediaKind: "image" | "video" | null;
  account: Pick<AccountForPublish, "id" | "platform" | "accessToken" | "tokenExpiresAt" | "refreshToken">;
}

export interface InsightRow {
  targetId: string;
  postId: string;
  platform: string;
  accountName: string;
  caption: string;
  mediaId: string | null;
  mediaKind: string | null;
  permalink: string | null;
  publishedAt: Date | null;
  numbers: (InsightNumbers & { available: boolean; reason: string | null; fetchedAt: Date }) | null;
}

export interface InsightsStore {
  dueTargets(q: { tenantId?: string; publishedAfter: Date; fetchedBefore: Date; limit: number }): Promise<DueTarget[]>;
  save(t: { targetId: string; postId: string; tenantId: string; accountId: string; platform: string }, r: { numbers: InsightNumbers | null; available: boolean; reason: string | null; at: Date }): Promise<void>;
  rows(tenantId: string, range: { from: Date; to: Date }, accountIds?: string[] | null): Promise<InsightRow[]>;
}

const PLATFORMS = ["FACEBOOK", "INSTAGRAM", "TIKTOK"];

export class PrismaInsightsRepository implements InsightsStore {
  constructor(private readonly db: PrismaClient) {}

  async dueTargets(q: { tenantId?: string; publishedAfter: Date; fetchedBefore: Date; limit: number }): Promise<DueTarget[]> {
    const targets = await this.db.socialPostTarget.findMany({
      where: {
        status: "PUBLISHED",
        externalPostId: { not: null },
        publishedAt: { gte: q.publishedAfter },
        account: { status: "ACTIVE", platform: { in: PLATFORMS }, ...(q.tenantId ? { tenantId: q.tenantId } : {}) },
        ...(q.tenantId ? { post: { tenantId: q.tenantId } } : {}),
      },
      select: {
        id: true,
        postId: true,
        externalPostId: true,
        post: { select: { tenantId: true, media: { select: { kind: true } } } },
        account: { select: { id: true, tenantId: true, platform: true, accessToken: true, tokenExpiresAt: true, refreshToken: true } },
      },
      orderBy: { publishedAt: "desc" },
      take: q.limit * 4,
    });
    if (!targets.length) return [];
    const fresh = await this.db.socialPostInsight.findMany({ where: { targetId: { in: targets.map((t) => t.id) }, fetchedAt: { gte: q.fetchedBefore } }, select: { targetId: true } });
    const skip = new Set(fresh.map((f) => f.targetId));
    return targets
      .filter((t) => !skip.has(t.id) && t.account.tenantId === t.post.tenantId)
      .slice(0, q.limit)
      .map((t) => ({
        targetId: t.id,
        postId: t.postId,
        tenantId: t.post.tenantId,
        platform: t.account.platform,
        externalPostId: t.externalPostId!,
        mediaKind: (t.post.media?.kind as "image" | "video" | undefined) ?? null,
        account: { id: t.account.id, platform: t.account.platform as AccountForPublish["platform"], accessToken: t.account.accessToken, tokenExpiresAt: t.account.tokenExpiresAt, refreshToken: t.account.refreshToken },
      }));
  }

  async save(t: { targetId: string; postId: string; tenantId: string; accountId: string; platform: string }, r: { numbers: InsightNumbers | null; available: boolean; reason: string | null; at: Date }) {
    const n = r.numbers ?? { reach: null, impressions: null, likes: null, comments: null, shares: null, saves: null, videoViews: null };
    const data = { ...n, available: r.available, reason: r.reason, fetchedAt: r.at };
    await this.db.socialPostInsight.upsert({
      where: { targetId: t.targetId },
      create: { targetId: t.targetId, postId: t.postId, tenantId: t.tenantId, accountId: t.accountId, platform: t.platform, ...data },
      update: data,
    });
  }

  async rows(tenantId: string, range: { from: Date; to: Date }, accountIds: string[] | null = null): Promise<InsightRow[]> {
    const targets = await this.db.socialPostTarget.findMany({
      where: { status: "PUBLISHED", publishedAt: { gte: range.from, lt: range.to }, post: { tenantId }, ...(accountIds ? { accountId: { in: accountIds } } : {}) },
      select: {
        id: true,
        postId: true,
        permalink: true,
        publishedAt: true,
        account: { select: { platform: true, name: true } },
        post: { select: { caption: true, mediaId: true, media: { select: { kind: true } } } },
      },
      orderBy: { publishedAt: "desc" },
      take: 300,
    });
    const ins = targets.length ? await this.db.socialPostInsight.findMany({ where: { tenantId, targetId: { in: targets.map((t) => t.id) } } }) : [];
    const byTarget = new Map(ins.map((i) => [i.targetId, i]));
    return targets.map((t) => {
      const i = byTarget.get(t.id);
      return {
        targetId: t.id,
        postId: t.postId,
        platform: t.account.platform,
        accountName: t.account.name,
        caption: t.post.caption,
        mediaId: t.post.mediaId,
        mediaKind: t.post.media?.kind ?? null,
        permalink: t.permalink,
        publishedAt: t.publishedAt,
        numbers: i ? { reach: i.reach, impressions: i.impressions, likes: i.likes, comments: i.comments, shares: i.shares, saves: i.saves, videoViews: i.videoViews, available: i.available, reason: i.reason, fetchedAt: i.fetchedAt } : null,
      };
    });
  }
}
