import { Prisma, type PrismaClient } from "@prisma/client";
import type { PostView, SocialStore } from "./social.repository";
import type { PlanDraft, WeekPlanStore } from "./social-week-plan.service";

// "خطط أسبوعي": Prisma بس (كل استعلام بالـ tenantId)
export class PrismaWeekPlanRepository implements WeekPlanStore {
  constructor(
    private readonly db: PrismaClient,
    private readonly posts: Pick<SocialStore, "getPost" | "accountsByIds">
  ) {}

  async planPosts(tenantId: string, week: string): Promise<PostView[]> {
    const rows = await this.db.socialPost.findMany({ where: { tenantId, planWeek: week }, select: { id: true }, orderBy: { scheduledAt: "asc" } });
    const views = await Promise.all(rows.map((r) => this.posts.getPost(tenantId, r.id)));
    return views.filter((v): v is PostView => Boolean(v));
  }

  async createPlan(tenantId: string, userId: string | null, week: string, drafts: PlanDraft[]) {
    return this.db.$transaction(async (tx) => {
      // قفل على (الشركة + الأسبوع) لحد آخر الـ transaction: طلبين في نفس اللحظة = خطة واحدة
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`social-plan:${tenantId}:${week}`}))`;
      if (await tx.socialPost.count({ where: { tenantId, planWeek: week } })) return null;
      const ids: string[] = [];
      for (const d of drafts) {
        const row = await tx.socialPost.create({
          data: { tenantId, createdById: userId, caption: d.caption, status: "DRAFT", scheduledAt: d.scheduledAt, planWeek: week, targets: { create: d.accountIds.map((accountId) => ({ accountId })) } },
          select: { id: true },
        });
        ids.push(row.id);
      }
      return ids;
    });
  }

  async activeAccounts(tenantId: string) {
    return this.db.socialAccount.findMany({ where: { tenantId, status: "ACTIVE" }, select: { id: true, platform: true }, orderBy: { createdAt: "asc" } });
  }

  accountsByIds(tenantId: string, ids: string[]) {
    return this.posts.accountsByIds(tenantId, ids);
  }

  async mediaExists(tenantId: string, id: string) {
    return (await this.db.socialMedia.count({ where: { id, tenantId } })) > 0;
  }

  async updateDraft(tenantId: string, id: string, patch: { caption?: string; mediaId?: string | null; scheduledAt?: Date; accountIds?: string[] }) {
    const { accountIds, ...fields } = patch;
    return this.db.$transaction(async (tx) => {
      const r = await tx.socialPost.updateMany({ where: { id, tenantId, status: "DRAFT", planWeek: { not: null } }, data: fields as Prisma.SocialPostUpdateManyMutationInput });
      if (r.count === 0) return false;
      if (accountIds) {
        await tx.socialPostTarget.deleteMany({ where: { postId: id } });
        await tx.socialPostTarget.createMany({ data: accountIds.map((accountId) => ({ postId: id, accountId })) });
      }
      return true;
    });
  }

  async timezone(tenantId: string) {
    const s = await this.db.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }).catch(() => null);
    return s?.timezone || "Asia/Qatar";
  }
}
