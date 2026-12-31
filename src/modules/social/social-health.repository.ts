import { PrismaClient } from "@prisma/client";
import type { HealthStore, ProbeAccount } from "./social-health.service";
import type { SocialTokenService } from "./social-token.service";
import type { SocialPlatform } from "./social-types";

const PLATFORM_LABEL: Record<string, string> = { FACEBOOK: "Facebook", INSTAGRAM: "Instagram", TIKTOK: "TikTok", SNAPCHAT: "Snapchat", BLUESKY: "Bluesky" };

// الحساب اتقطع: بنغيّر الحالة لـ NEEDS_RECONNECT مرة واحدة بس (updateMany بشرط الحالة القديمة)،
// واللي غيّرها هو بس اللي يطلّع الإشعار → إشعار واحد لكل قطعة مهما كان عدد البوستات اللي فشلت
export async function markNeedsReconnectOnce(db: PrismaClient, accountId: string, reason: string | null): Promise<boolean> {
  const changed = await db.socialAccount.updateMany({ where: { id: accountId, status: "ACTIVE" }, data: { status: "NEEDS_RECONNECT", lastError: reason } });
  if (!changed.count) {
    await db.socialAccount.updateMany({ where: { id: accountId, status: "NEEDS_RECONNECT" }, data: { lastError: reason } });
    return false;
  }
  const a = await db.socialAccount.findUnique({ where: { id: accountId }, select: { tenantId: true, platform: true, name: true } });
  if (!a) return true;
  const label = PLATFORM_LABEL[a.platform] ?? a.platform;
  await db.notification
    .create({
      data: {
        tenantId: a.tenantId,
        type: "SOCIAL_ACCOUNT",
        title: `${label} needs to be connected again`,
        body: `${a.name}: posts to ${label} will not go out until you connect it again.`,
        link: "/social?tool=publish&connect=1",
      },
    })
    .catch((err) => console.warn(`[social-health] notification failed: ${(err as Error).message}`));
  return true;
}

export class PrismaHealthRepository implements HealthStore {
  constructor(
    private readonly db: PrismaClient,
    private readonly tokens: Pick<SocialTokenService, "accessToken">
  ) {}

  async accounts(tenantId: string): Promise<ProbeAccount[]> {
    const rows = await this.db.socialAccount.findMany({
      where: { tenantId, status: { not: "DISCONNECTED" } },
      select: { id: true, platform: true, externalId: true, name: true, username: true, parentId: true, status: true, lastError: true, tokenExpiresAt: true, accessToken: true, refreshToken: true, updatedAt: true },
      orderBy: [{ platform: "asc" }, { name: "asc" }],
    });
    return rows.map((r) => ({
      id: r.id,
      platform: r.platform,
      externalId: r.externalId,
      name: r.name,
      username: r.username,
      parentId: r.parentId,
      status: r.status,
      lastError: r.lastError,
      tokenExpiresAt: r.tokenExpiresAt,
      updatedAt: r.updatedAt,
      readToken: () => this.tokens.accessToken({ id: r.id, platform: r.platform as SocialPlatform, accessToken: r.accessToken, tokenExpiresAt: r.tokenExpiresAt, refreshToken: r.refreshToken }),
    }));
  }

  async adsTokenExpiry(tenantId: string) {
    const r = await this.db.socialAdsAuth.findUnique({ where: { tenantId }, select: { tokenExpiresAt: true } });
    return r?.tokenExpiresAt ?? null;
  }

  async markNeedsReconnect(accountId: string, reason: string) {
    await markNeedsReconnectOnce(this.db, accountId, reason);
  }

  async publishedWithComments(tenantId: string, since: Date) {
    const rows = await this.db.$queryRaw<{ publishedAt: Date; comments: number }[]>`
      SELECT t."publishedAt" AS "publishedAt",
        (SELECT COUNT(*)::int FROM social_messages m
          WHERE m."tenantId" = ${tenantId} AND m."accountId" = t."accountId" AND m.kind = 'COMMENT' AND m.direction = 'IN'
            AND m."postExternalId" = t."externalPostId") AS comments
      FROM social_post_targets t
      JOIN social_posts p ON p.id = t."postId"
      WHERE p."tenantId" = ${tenantId} AND t.status = 'PUBLISHED' AND t."publishedAt" >= ${since}
      ORDER BY t."publishedAt" DESC
      LIMIT 500`;
    return rows.map((r) => ({ publishedAt: new Date(r.publishedAt), comments: Number(r.comments) }));
  }

  async inboundTimes(tenantId: string, since: Date) {
    const rows = await this.db.socialMessage.findMany({ where: { tenantId, direction: "IN", createdAt: { gte: since } }, select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 2000 });
    return rows.map((r) => r.createdAt);
  }

  async timezone(tenantId: string) {
    const b = await this.db.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }).catch(() => null);
    return b?.timezone ?? null;
  }
}
