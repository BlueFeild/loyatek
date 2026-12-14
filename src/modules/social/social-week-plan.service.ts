import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { planDays, todayKey } from "../ai/ideas-calendar";
import type { PostView } from "./social.repository";
import { draftCaption, planSlots, planWeekKey, templatePlan, type PlanIdea } from "./social-week-plan";

// "خطط أسبوعي": 7 بوستات مسودّة على الكالندر من أفكار استوديو الذكاء الاصطناعي (نقطة واحدة) أو خطة مجانية من تقويم المناسبات.
// المسودّات عمرها ما بتنزل لوحدها - التاجر بيراجع ويضغط "وافق على الكل" ← SCHEDULED

export interface PlanDraft {
  caption: string;
  scheduledAt: Date;
  accountIds: string[];
}

export interface WeekPlanStore {
  planPosts(tenantId: string, week: string): Promise<PostView[]>;
  // بيعمل المسودّات جوه transaction بقفل على (الشركة + الأسبوع). null = الخطة موجودة قبل كده
  createPlan(tenantId: string, userId: string | null, week: string, drafts: PlanDraft[]): Promise<string[] | null>;
  activeAccounts(tenantId: string): Promise<{ id: string; platform: string }[]>;
  accountsByIds(tenantId: string, ids: string[]): Promise<{ id: string; platform: string; status: string }[]>;
  mediaExists(tenantId: string, id: string): Promise<boolean>;
  // تعديل مسودّة من الخطة بس (DRAFT + planWeek)
  updateDraft(tenantId: string, id: string, patch: { caption?: string; mediaId?: string | null; scheduledAt?: Date; accountIds?: string[] }): Promise<boolean>;
  timezone(tenantId: string): Promise<string>;
}

export interface WeekIdeasSource {
  readonly isAvailable: boolean;
  weekly(tenantId: string, userId: string | null, req: { focus?: string; lang: "en" | "ar" }): Promise<{ id: string; ideas: PlanIdea[]; creditsUsed: number; balance: number }>;
}

export interface PostScheduler {
  get(tenantId: string, id: string): Promise<PostView>;
  update(tenantId: string, id: string, input: { caption: string; mediaId: string | null; accountIds: string[]; when: "schedule"; scheduledAt: Date; options?: { tiktok?: any } }): Promise<PostView>;
}

// أحسن ميعاد للنشر (خدمة Helper A لو موجودة). null = نستخدم 7 بالليل
export type BestTimeProvider = (tenantId: string) => Promise<{ hour: number; minute: number; source?: string } | null>;
let bestTimeProvider: BestTimeProvider | null = null;
export function setBestTimeProvider(p: BestTimeProvider | null) {
  bestTimeProvider = p;
}
export const DEFAULT_PLAN_TIME = { hour: 19, minute: 0 };

// المنصات اللي ممكن نجدول عليها من غير اختيارات زيادة (تيك توك محتاج "مين يشوف" فبيتشال من الخطة الافتراضية)
const DEFAULT_PLATFORMS = new Set(["FACEBOOK", "INSTAGRAM", "BLUESKY"]);

export class WeekPlanService {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: WeekPlanStore,
    private readonly ideas: WeekIdeasSource,
    private readonly hasAi: (tenantId: string) => Promise<boolean>,
    private readonly posts: PostScheduler,
    private readonly refund: (tenantId: string, generationId: string, cost: number, userId: string | null) => Promise<void>,
    private readonly now: () => Date = () => new Date()
  ) {}

  private async week(tenantId: string) {
    const tz = await this.store.timezone(tenantId);
    const days = planDays(todayKey(this.now(), tz), 7);
    return { tz, days, week: planWeekKey(days) };
  }

  async options(tenantId: string) {
    const { week } = await this.week(tenantId);
    const [ai, existing, best] = await Promise.all([this.hasAi(tenantId), this.store.planPosts(tenantId, week), this.bestTime(tenantId)]);
    return { week, aiAvailable: ai && this.ideas.isAvailable, aiCost: 1, bestTime: best, posts: existing };
  }

  private async bestTime(tenantId: string) {
    const b = bestTimeProvider ? await bestTimeProvider(tenantId).catch(() => null) : null;
    if (b && Number.isInteger(b.hour) && b.hour >= 0 && b.hour <= 23) return { hour: b.hour, minute: Math.max(0, Math.min(59, b.minute | 0)), source: b.source ?? "best_time" };
    return { ...DEFAULT_PLAN_TIME, source: "default" };
  }

  // يعمل الخطة مرة واحدة للأسبوع. useAi = أفكار الذكاء الاصطناعي (نقطة)، غير كده خطة مجانية
  async plan(tenantId: string, userId: string | null, req: { useAi: boolean; focus?: string; lang: "en" | "ar"; accountIds?: string[] }) {
    const key = `${tenantId}`;
    // طلبين في نفس اللحظة لنفس الشركة: التاني يستنى الأول (مايتخصمش مرتين)
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.planLocked(tenantId, userId, req));
    this.locks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key);
    }
  }

  private async planLocked(tenantId: string, userId: string | null, req: { useAi: boolean; focus?: string; lang: "en" | "ar"; accountIds?: string[] }) {
    const { tz, days, week } = await this.week(tenantId);
    const existing = await this.store.planPosts(tenantId, week);
    if (existing.length) throw new AppError(409, "PLAN_EXISTS", "This week already has a plan — review it below.");

    let accountIds: string[];
    if (req.accountIds?.length) {
      const ids = [...new Set(req.accountIds)];
      const found = await this.store.accountsByIds(tenantId, ids);
      if (found.length !== ids.length) throw new ValidationError("One of the chosen accounts isn't connected to this company.");
      accountIds = ids;
    } else {
      accountIds = (await this.store.activeAccounts(tenantId)).filter((a) => DEFAULT_PLATFORMS.has(a.platform)).map((a) => a.id);
    }
    if (!accountIds.length) throw new AppError(409, "NO_ACCOUNTS", "Connect Facebook, Instagram or Bluesky first.");

    let ideas: PlanIdea[];
    let generation: { id: string; creditsUsed: number; balance: number } | null = null;
    if (req.useAi) {
      if (!(await this.hasAi(tenantId))) throw new AppError(403, "AI_NOT_SUBSCRIBED", "Planning with AI needs AI Studio — use the free plan instead.");
      const r = await this.ideas.weekly(tenantId, userId, { focus: req.focus, lang: req.lang });
      ideas = r.ideas;
      generation = { id: r.id, creditsUsed: r.creditsUsed, balance: r.balance };
    } else {
      ideas = templatePlan(days, req.lang);
    }

    const time = await this.bestTime(tenantId);
    const slots = planSlots(days.map((d) => d.date), time, tz, this.now());
    const drafts: PlanDraft[] = days.map((d, i) => {
      const idea = ideas.find((x) => x.date === d.date) ?? ideas[i] ?? templatePlan([d], req.lang)[0];
      return { caption: draftCaption(idea), scheduledAt: slots[i], accountIds };
    });
    const ids = await this.store.createPlan(tenantId, userId, week, drafts);
    if (!ids) {
      // خسرنا السباق مع طلب تاني (سيرفر تاني): النقطة ترجع
      if (generation && generation.creditsUsed > 0) await this.refund(tenantId, generation.id, generation.creditsUsed, userId).catch(() => undefined);
      throw new AppError(409, "PLAN_EXISTS", "This week already has a plan — review it below.");
    }
    return { week, source: req.useAi ? "ai" : "template", bestTime: time, creditsUsed: generation?.creditsUsed ?? 0, balance: generation?.balance ?? null, posts: await this.store.planPosts(tenantId, week) };
  }

  async editDraft(tenantId: string, id: string, patch: { caption?: string; mediaId?: string | null; scheduledAt?: Date; accountIds?: string[] }) {
    if (patch.mediaId && !(await this.store.mediaExists(tenantId, patch.mediaId))) throw new ValidationError("The photo/video wasn't found — upload it again.");
    if (patch.accountIds) {
      const ids = [...new Set(patch.accountIds)];
      const found = await this.store.accountsByIds(tenantId, ids);
      if (found.length !== ids.length) throw new ValidationError("One of the chosen accounts isn't connected to this company.");
      patch.accountIds = ids;
    }
    if (patch.scheduledAt && patch.scheduledAt.getTime() < this.now().getTime() - 60_000) throw new ValidationError("The publish time is in the past.");
    if (!(await this.store.updateDraft(tenantId, id, patch))) throw new NotFoundError("This draft isn't in your weekly plan anymore.");
    return this.posts.get(tenantId, id);
  }

  // "وافق على الكل": كل مسودّة من الخطة ← SCHEDULED (بنفس فحوصات النشر العادية). اللي فيه مشكلة بيرجع بالسبب ويفضل مسودّة
  async approveAll(tenantId: string, ids?: string[]) {
    const { week } = await this.week(tenantId);
    const all = await this.store.planPosts(tenantId, week);
    const drafts = all.filter((p) => p.status === "DRAFT" && (!ids || ids.includes(p.id)));
    const results: { id: string; ok: boolean; error?: string }[] = [];
    for (const p of drafts) {
      try {
        let at = p.scheduledAt ?? new Date(this.now().getTime() + 60 * 60_000);
        if (at.getTime() < this.now().getTime() + 60_000) at = new Date(this.now().getTime() + 10 * 60_000);
        await this.posts.update(tenantId, p.id, {
          caption: p.caption,
          mediaId: p.media?.id ?? null,
          accountIds: p.targets.map((t) => t.accountId),
          when: "schedule",
          scheduledAt: at,
          ...(p.options ? { options: p.options.mediaIds && p.options.mediaIds[0] !== p.media?.id ? { ...p.options, kind: undefined, mediaIds: undefined, instagramMediaIds: undefined } : p.options } : {}),
        });
        results.push({ id: p.id, ok: true });
      } catch (err) {
        results.push({ id: p.id, ok: false, error: (err as Error).message });
      }
    }
    return { scheduled: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results, posts: await this.store.planPosts(tenantId, week) };
  }
}
