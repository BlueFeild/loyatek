import { prisma } from "../../config/db";
import { container } from "../../core/container";
import { hasModuleAccess } from "../../middleware/module-access";
import { PrismaSocialRepository } from "./social.repository";
import { SocialTokenService } from "./social-token.service";
import { TikTokGateway } from "./tiktok.gateway";
import { SnapchatGateway } from "./snapchat.gateway";
import { PrismaWeekPlanRepository } from "./social-week-plan.repository";
import { WeekPlanService } from "./social-week-plan.service";
import { PrismaInsightsRepository } from "./social-insights.repository";
import { insightsByPlatform, SocialInsightsService } from "./social-insights.service";
import { MetaInsightsSource, RoutingInsightsSource, TikTokInsightsSource } from "./social-insights.gateways";
import { setReportPostNumbers } from "./social-report.service";

// توصيل "خطط أسبوعي" + "أرقام البوستات" هنا (مش في container.ts عشان مانعملش تعارض مع شغل تاني على نفس الملف)
const socialRepo = new PrismaSocialRepository(prisma);

export const weekPlanService = new WeekPlanService(
  new PrismaWeekPlanRepository(prisma, socialRepo),
  container.ideasService,
  (tenantId) => hasModuleAccess(tenantId, "ai"),
  container.socialPostService,
  (tenantId, generationId, cost, userId) => container.creditService.refund({ tenantId, cost, reason: "AI_IDEAS", refId: generationId, userId })
);

const meta = new MetaInsightsSource();
export const socialInsightsService = new SocialInsightsService(
  new PrismaInsightsRepository(prisma),
  new RoutingInsightsSource({ FACEBOOK: meta, INSTAGRAM: meta, TIKTOK: new TikTokInsightsSource() }),
  new SocialTokenService(socialRepo, { TIKTOK: new TikTokGateway(), SNAPCHAT: new SnapchatGateway() })
);

// التقرير الشهري (اللي بيتبعت للعميل) فيه أرقام البوستات كمان
setReportPostNumbers(async (tenantId, month, accountIds) => {
  const r = await socialInsightsService.report(tenantId, month, accountIds);
  return { byPlatform: insightsByPlatform(r.rows), totals: r.totals, best: r.best ? { caption: r.best.caption, platform: r.best.platform, permalink: r.best.permalink, engagement: r.best.engagement, reach: r.best.numbers?.reach ?? null } : null };
});

// خطة الأسبوع بتاخد أحسن ساعة من حساب "أحسن وقت للنشر" (أول ميعاد مقترح)
import { setBestTimeProvider } from "./social-week-plan.service";
import { socialHealthService } from "./social-health.wiring";
setBestTimeProvider(async (tenantId) => {
  const r = await socialHealthService.bestTime(tenantId).catch(() => null);
  const s = r?.slots?.[0];
  return s ? { hour: s.hour, minute: 0, source: r!.source } : null;
});
