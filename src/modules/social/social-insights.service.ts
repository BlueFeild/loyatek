import { ValidationError } from "../../core/errors";
import type { AccountForPublish } from "./social.repository";
import { InsightsUnavailable, type InsightNumbers, type InsightsSource } from "./social-insights.gateways";
import type { InsightRow, InsightsStore } from "./social-insights.repository";

// أرقام البوستات بعد ما نزلت: job كل 6 ساعات للبوستات اللي عمرها ≤ 30 يوم + زرار "تحديث".
// صلاحية ناقصة = "مش متاحة" (مش خطأ). خطأ تاني (المنصة واقعة) = نسيب الأرقام القديمة ونحاول المرة الجاية
export const INSIGHT_LIMITS = { maxAgeDays: 30, everyHours: 6, manualMinMinutes: 10, jobBatch: 50, manualBatch: 60 } as const;

type Totals = { posts: number; withNumbers: number; reach: number; impressions: number; likes: number; comments: number; shares: number; saves: number; videoViews: number; engagement: number };

const sum = (a: number, b: number | null | undefined) => a + (b ?? 0);
export const engagementOf = (n: Pick<InsightNumbers, "likes" | "comments" | "shares" | "saves">) => (n.likes ?? 0) + (n.comments ?? 0) + (n.shares ?? 0) + (n.saves ?? 0);

// الإجمالي + أحسن بوست (أكتر تفاعل، وبعده أكبر وصول) - منطق بحت
export function summarizeInsights(rows: InsightRow[]) {
  const totals: Totals = { posts: rows.length, withNumbers: 0, reach: 0, impressions: 0, likes: 0, comments: 0, shares: 0, saves: 0, videoViews: 0, engagement: 0 };
  let best: (InsightRow & { engagement: number }) | null = null;
  for (const r of rows) {
    const n = r.numbers;
    if (!n || !n.available) continue;
    totals.withNumbers++;
    totals.reach = sum(totals.reach, n.reach);
    totals.impressions = sum(totals.impressions, n.impressions);
    totals.likes = sum(totals.likes, n.likes);
    totals.comments = sum(totals.comments, n.comments);
    totals.shares = sum(totals.shares, n.shares);
    totals.saves = sum(totals.saves, n.saves);
    totals.videoViews = sum(totals.videoViews, n.videoViews);
    const e = engagementOf(n);
    totals.engagement += e;
    if (!best || e > best.engagement || (e === best.engagement && (n.reach ?? 0) > (best.numbers?.reach ?? 0))) best = { ...r, engagement: e };
  }
  const notAvailable = rows.filter((r) => r.numbers && !r.numbers.available).map((r) => ({ platform: r.platform, reason: r.numbers!.reason }));
  const waiting = rows.filter((r) => !r.numbers).length;
  return { totals, best: best && best.engagement + (best.numbers?.reach ?? 0) > 0 ? best : null, notAvailable: dedupe(notAvailable), waiting };
}

function dedupe(list: { platform: string; reason: string | null }[]) {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.platform) ? false : (seen.add(x.platform), true)));
}

// الوصول والتفاعل لكل منصة (للجدول في التقرير) - البوستات اللي ليها أرقام بس
export function insightsByPlatform(rows: InsightRow[]) {
  const out: Record<string, { posts: number; reach: number; engagement: number }> = {};
  for (const r of rows) {
    if (!r.numbers?.available) continue;
    const p = (out[r.platform] ??= { posts: 0, reach: 0, engagement: 0 });
    p.posts++;
    p.reach += r.numbers.reach ?? 0;
    p.engagement += engagementOf(r.numbers);
  }
  return out;
}

export function monthBounds(month: string): { from: Date; to: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return { from: new Date(Date.UTC(y, mo - 1, 1)), to: new Date(Date.UTC(y, mo, 1)) };
}

export class SocialInsightsService {
  private running: Promise<unknown> | null = null;

  constructor(
    private readonly store: InsightsStore,
    private readonly source: InsightsSource,
    private readonly tokens: { accessToken(a: DueAccount): Promise<string> },
    private readonly now: () => Date = () => new Date()
  ) {}

  private async refreshTargets(q: { tenantId?: string; fetchedBefore: Date; limit: number }) {
    const now = this.now();
    const due = await this.store.dueTargets({ tenantId: q.tenantId, publishedAfter: new Date(now.getTime() - INSIGHT_LIMITS.maxAgeDays * 86_400_000), fetchedBefore: q.fetchedBefore, limit: q.limit });
    let saved = 0;
    let unavailable = 0;
    let failed = 0;
    for (const t of due) {
      const key = { targetId: t.targetId, postId: t.postId, tenantId: t.tenantId, accountId: t.account.id, platform: t.platform };
      try {
        const token = await this.tokens.accessToken(t.account);
        const numbers = await this.source.fetch({ platform: t.platform, externalPostId: t.externalPostId, mediaKind: t.mediaKind, token });
        await this.store.save(key, { numbers, available: true, reason: null, at: this.now() });
        saved++;
      } catch (err) {
        if (err instanceof InsightsUnavailable) {
          await this.store.save(key, { numbers: null, available: false, reason: err.message, at: this.now() });
          unavailable++;
        } else {
          failed++;
          console.warn(`[social-insights] target ${t.targetId}: ${(err as Error).message}`);
        }
      }
    }
    return { checked: due.length, saved, unavailable, failed };
  }

  // زرار "تحديث الأرقام": بوستات الشركة دي بس (اللي اتجابت من أقل من 10 دقايق بتتساب)
  refreshTenant(tenantId: string) {
    return this.refreshTargets({ tenantId, fetchedBefore: new Date(this.now().getTime() - INSIGHT_LIMITS.manualMinMinutes * 60_000), limit: INSIGHT_LIMITS.manualBatch });
  }

  // الـ job: أي بوست ≤ 30 يوم أرقامه أقدم من 6 ساعات (تشغيلة واحدة في نفس الوقت)
  async runDue(limit: number = INSIGHT_LIMITS.jobBatch) {
    if (this.running) return { checked: 0, saved: 0, unavailable: 0, failed: 0, skipped: true };
    const work = this.refreshTargets({ fetchedBefore: new Date(this.now().getTime() - INSIGHT_LIMITS.everyHours * 3_600_000), limit });
    this.running = work;
    try {
      return await work;
    } finally {
      this.running = null;
    }
  }

  async report(tenantId: string, month: string, accountIds: string[] | null = null) {
    const range = monthBounds(month);
    if (!range) throw new ValidationError("Choose a month like 2026-11.");
    const rows = await this.store.rows(tenantId, range, accountIds);
    return { month, ...summarizeInsights(rows), rows };
  }
}

type DueAccount = Pick<AccountForPublish, "id" | "platform" | "accessToken" | "tokenExpiresAt" | "refreshToken">;
