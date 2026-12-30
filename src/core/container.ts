import { linkSecret } from "../utils/link-secret";
import { prisma } from "../config/db";
import { SeatRepository } from "../modules/seats/seat.repository";
import { SeatBookingService } from "../modules/seats/seat-booking.service";
import { SeatSettingsStore, SeatTicketNotifier, TenantSeatPayments } from "../modules/seats/seat-adapters";
import { TicketsAdminService } from "../modules/seats/tickets-admin.service";
import { TicketManageService } from "../modules/seats/ticket-manage";
import { CreditRepository } from "../modules/credits/credit.repository";
import { CreditService } from "../modules/credits/credit.service";
import { CreditUsageService, PrismaUsageStore } from "../modules/credits/credit-usage";
import { TrialCreditsService } from "../modules/credits/trial-credits";
import { AiGenerationRepository } from "../modules/ai/ai-generation.repository";
import { AiAssetRepository } from "../modules/ai/ai-asset.repository";
import { PrismaBusinessProfileReader } from "../modules/ai/business-profile.repository";
import { BrandProfileService } from "../modules/ai/brand-profile.service";
import { PrismaBrandProfileStore } from "../modules/ai/brand-profile.repository";
import { IdeasService } from "../modules/ai/ideas.service";
import { makeAiProviders } from "../modules/ai/ai-providers.factory";
import { CopywriterService } from "../modules/ai/copywriter.service";
import { VoiceStudioService } from "../modules/ai/voice-studio.service";
import { SubtitleService } from "../modules/ai/subtitle.service";
import { PromptEnhancerService } from "../modules/ai/prompt-enhancer.service";
import { ImageStudioService } from "../modules/ai/image-studio.service";
import { VideoStudioService } from "../modules/ai/video-studio.service";
import { AccountAuditService, PrismaAuditPlan } from "../modules/ai/account-audit.service";
import { MetaRatesService, PrismaMetaRatesStore } from "../modules/whatsapp/meta-rates.service";
import { PrismaCampaignRepository } from "../modules/whatsapp/campaign.repository";
import { MetaCampaignGateway } from "../modules/whatsapp/campaign-gateway";
import { CampaignDraftService } from "../modules/whatsapp/campaign-drafts.service";
import { PrismaCampaignDraftRepository } from "../modules/whatsapp/campaign-drafts.repository";
import { CampaignSender } from "../modules/whatsapp/campaign-sender.service";
import { SequenceService } from "../modules/whatsapp/sequence.service";
import { PrismaSequenceRepository } from "../modules/whatsapp/sequence.repository";
import { MetaSequenceSender } from "../modules/whatsapp/sequence.gateway";
import { TeamService } from "../modules/users/team.service";
import { EmailTeamMailer, PrismaTeamRepository } from "../modules/users/team.repository";
import { InboxToolsService } from "../modules/whatsapp/inbox-tools.service";
import { MetaInboxMessenger, PrismaInboxToolsRepository } from "../modules/whatsapp/inbox-tools.repository";
import { OrderReadyService } from "../modules/catalog/order-ready.service";
import { PrismaOrderReadyStore } from "../modules/catalog/order-ready.repository";
import { WhatsappOrderReadyNotifier } from "../modules/catalog/order-whatsapp";
import { ContactBookService } from "../modules/whatsapp/contact-book.service";
import { CommentAutomationService } from "../modules/social/comment-automation.service";
import { PrismaCommentRuleRepository } from "../modules/social/comment-rules.repository";
import { StoreAgentService } from "../modules/store/store-agent.service";
import { StoreRepository } from "../modules/store/store.repository";
import { StoreCatalogRepository } from "../modules/store/store-catalog.repository";
import { AiAgentService } from "../modules/whatsapp/ai-agent.service";
import { MetaAgentMessenger, PrismaAiAgentRepository } from "../modules/whatsapp/ai-agent.repository";
import { PrismaAgentBooker } from "../modules/whatsapp/agent-booking";
import { FlowService } from "../modules/whatsapp/flow.service";
import { WhatsappNumbersService } from "../modules/whatsapp/whatsapp-numbers.service";
import { AccountHealthService, MetaAccountHealthGateway } from "../modules/whatsapp/account-health";
import { WhatsappChatFileService } from "../modules/whatsapp/chat-files.service";
import { PrismaChatFileRepository } from "../modules/whatsapp/chat-files.repository";
import { MetaChatFileFetcher } from "../modules/whatsapp/chat-files.gateway";
import { WhatsappMediaService } from "../modules/whatsapp/media.service";
import { PrismaMediaRepository } from "../modules/whatsapp/media.repository";
import { MetaChatMediaGateway } from "../modules/whatsapp/media.gateway";
import { ReachService } from "../modules/whatsapp/reach.service";
import { PrismaReachRepository } from "../modules/whatsapp/reach.repository";
import { CampaignAudienceService } from "../modules/whatsapp/audience.service";
import { PrismaAudienceRepository } from "../modules/whatsapp/audience.repository";
import { ReplySuggestService } from "../modules/whatsapp/reply-suggest.service";
import { MetaFlowMessenger, PrismaFlowRepository } from "../modules/whatsapp/flow.repository";
import { PrismaContactBookRepository } from "../modules/whatsapp/contact-book.repository";
import { getConversationContacts, getUnifiedContacts } from "../modules/whatsapp/whatsapp.service";
import { getPlatformConfig } from "../utils/platform-config";
import { PrismaSocialRepository } from "../modules/social/social.repository";
import { MetaSocialGateway } from "../modules/social/meta-social.gateway";
import { SocialAccountService } from "../modules/social/social-account.service";
import { SocialPostService } from "../modules/social/social-post.service";
import { PrismaInboxRepository } from "../modules/social/social-inbox.repository";
import { SocialInboxService } from "../modules/social/social-inbox.service";
import { socialInboxTeam } from "../modules/social/social-inbox-team.wiring";
import { TikTokGateway } from "../modules/social/tiktok.gateway";
import { SnapchatGateway } from "../modules/social/snapchat.gateway";
import { RoutingPublisher, SocialTokenService } from "../modules/social/social-token.service";
import { PrismaAdsRepository } from "../modules/social/ads.repository";
import { MetaAdsGateway } from "../modules/social/meta-ads.gateway";
import { SocialAdsService } from "../modules/social/ads.service";
import { getRates } from "../utils/money";
import { sendEmail } from "../utils/email";
import { PrismaPlannerRepository } from "../modules/social/social-planner.repository";
import { isValidTimeZone } from "../utils/timezone";
import { SocialPlannerService } from "../modules/social/social-planner.service";
import { BlueskyGateway } from "../modules/social/bluesky.gateway";
import { PrismaSocialFlowStore, SocialFlowService } from "../modules/social/social-flow.service";
import { PrismaReportRepository } from "../modules/social/social-report.repository";
import { SocialReportService } from "../modules/social/social-report.service";
import { PrismaIntegrationsRepository } from "../modules/integrations/integrations.repository";
import { IntegrationsService } from "../modules/integrations/integrations.service";
import { setEventSink } from "../modules/integrations/events";
import { WaLoginService } from "../modules/wa-login/wa-login.service";
import { PrismaWaLoginStore } from "../modules/wa-login/wa-login.repository";
import { MetaOtpSender } from "../modules/wa-login/wa-login.gateway";
import { HttpSkipCashApi } from "../modules/payments/skipcash.gateway";
import { PrismaSkipCashCredentialStore, SkipCashService, platformSkipCashCredentials } from "../modules/payments/skipcash.service";
import { notifySuperAdmins } from "../modules/notifications/notifications.service";
import { CardCheckService, PrismaCardCheckStore } from "../modules/payments/card-check.service";
import { PrismaSavedCardStore, SavedCardService } from "../modules/payments/saved-cards.service";

// المكان الوحيد اللي بيقرر "مين بيكلم مين" (Composition Root).
// الخدمات بتاخد اللي محتاجاه من برّه، فسهل نغيّر مزوّد أو نختبر بنسخة وهمية
const creditRepository = new CreditRepository(prisma);
const creditService = new CreditService(creditRepository);
const generations = new AiGenerationRepository(prisma);
const assets = new AiAssetRepository(prisma);
// "نشاطك التجاري" (2026-12-04): بيدخل كسياق في الكتابة/الصور/الفيديو/الأفكار
const brandProfileService = new BrandProfileService(new PrismaBrandProfileStore(prisma));
const profiles = new PrismaBusinessProfileReader(prisma, brandProfileService);
const providers = makeAiProviders();
const socialStore = new PrismaSocialRepository(prisma);
const metaSocial = new MetaSocialGateway();
const tiktok = new TikTokGateway();
const snapchat = new SnapchatGateway();
const socialTokens = new SocialTokenService(socialStore, { TIKTOK: tiktok, SNAPCHAT: snapchat });
const bluesky = new BlueskyGateway();
const socialPublisher = new RoutingPublisher({ FACEBOOK: metaSocial, INSTAGRAM: metaSocial, TIKTOK: tiktok, SNAPCHAT: snapchat, BLUESKY: bluesky });
const socialAdsService = new SocialAdsService(new PrismaAdsRepository(prisma), new MetaAdsGateway(), {
  limits: async () => {
    const c = await getPlatformConfig();
    return { maxDailyBudgetUsd: c.adsMaxDailyBudgetUsd, maxDays: c.adsMaxDays };
  },
  rates: getRates,
  publicMediaUrl: (key) => `${publicApiBaseUrl()}/api/public/social/media/${key}`,
  whatsappReady: async (tenantId) => Boolean((await prisma.whatsappSettings.findUnique({ where: { tenantId }, select: { isConnected: true } }))?.isConnected),
});
const frontendBaseUrl = () => (process.env.FRONTEND_BASE_URL || "https://digital.blue-field.co").replace(/\/+$/, "");

// عنوان الباك إند العام: فيسبوك/انستجرام بيجيبوا صورة البوست منه (Railway بيدّي RAILWAY_PUBLIC_DOMAIN لوحده)
function publicApiBaseUrl(): string {
  const configured = process.env.PUBLIC_API_BASE_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  if (railway) return `https://${railway}`;
  return `http://localhost:${process.env.PORT || 4000}`;
}

const whatsappNumbers = new WhatsappNumbersService(prisma);

// Webhooks خارجية + مفاتيح API: أي جزء في السيستم بيبعت حدث عن طريق emitEvent()
const integrationsService = new IntegrationsService(new PrismaIntegrationsRepository(prisma));
setEventSink((tenantId, type, data) => integrationsService.emit(tenantId, type, data));

// الكالندر / التكرار / موافقة العميل
const socialPlanner = new SocialPlannerService(new PrismaPlannerRepository(prisma), {
  frontendBaseUrl,
  publicMediaUrl: (key) => `${publicApiBaseUrl()}/api/public/social/media/${key}`,
  sendEmail,
  timezone: async (tenantId) => {
    const b = await prisma.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } });
    return b?.timezone && isValidTimeZone(b.timezone) ? b.timezone : "Asia/Qatar";
  },
});
const socialPostService = new SocialPostService(socialStore, socialPublisher, publicApiBaseUrl, undefined, socialTokens, {
  afterPublish: async (p) => {
    await socialPlanner.afterPublish(p);
    const view = await socialStore.getPost(p.tenantId, p.id);
    if (view) {
      integrationsService.emit(p.tenantId, p.status === "FAILED" ? "post.failed" : "post.published", {
        id: view.id,
        status: view.status,
        caption: view.caption,
        publishedAt: view.publishedAt,
        targets: view.targets.map((t) => ({ platform: t.platform, account: t.accountName, status: t.status, permalink: t.permalink, error: t.error })),
      });
    }
  },
});
const inboxRepository = new PrismaInboxRepository(prisma);
const flowRepository = new PrismaFlowRepository(prisma);
const socialFlowService = new SocialFlowService(new PrismaSocialFlowStore(prisma, flowRepository), metaSocial, inboxRepository);
const commentAutomation = new CommentAutomationService(new PrismaCommentRuleRepository(prisma), metaSocial);

const seatRepository = new SeatRepository(prisma);
const seatSettings = new SeatSettingsStore();
const seats = new SeatBookingService(seatRepository, new TenantSeatPayments(), new SeatTicketNotifier(seatSettings), seatSettings);

const storeAgent = new StoreAgentService(new StoreRepository(prisma), new StoreCatalogRepository(prisma));

const skipcash = new SkipCashService(new HttpSkipCashApi(), new PrismaSkipCashCredentialStore(prisma), publicApiBaseUrl);
const savedCards = new SavedCardService(new PrismaSavedCardStore(prisma), new HttpSkipCashApi(), () => platformSkipCashCredentials());

export const container = {
  creditService,
  creditUsage: new CreditUsageService(new PrismaUsageStore(prisma)),
  // لإضافة نقاط جوه transaction تانية (تفعيل اشتراك)
  creditLedger: creditRepository,
  trialCreditsService: new TrialCreditsService(creditService, async () => (await getPlatformConfig()).defaultTrialCredits),
  aiAssets: assets,
  copywriterService: new CopywriterService(providers.copy, creditService, generations, profiles),
  ideasService: new IdeasService(providers.ideas, creditService, generations, profiles),
  brandProfileService,
  voiceStudioService: new VoiceStudioService(providers.voice, creditService, generations, assets),
  subtitleService: new SubtitleService(providers.subtitles, creditService, generations),
  promptEnhancerService: new PromptEnhancerService(providers.copy, generations, profiles),
  imageStudioService: new ImageStudioService(providers.image, creditService, generations, assets, profiles),
  videoStudioService: new VideoStudioService(providers.video, creditService, generations, assets, profiles),
  accountAuditService: new AccountAuditService(providers.auditor, new PrismaAuditPlan(prisma), generations, profiles),
  metaRatesService: new MetaRatesService(new PrismaMetaRatesStore(prisma)),
  campaignSender: new CampaignSender(new PrismaCampaignRepository(prisma), new MetaCampaignGateway()),
  orderReady: new OrderReadyService(new PrismaOrderReadyStore(prisma), new WhatsappOrderReadyNotifier()),
  contactBookService: new ContactBookService(new PrismaContactBookRepository(prisma), { customers: async (tenantId: string) => [...(await getUnifiedContacts(tenantId)), ...(await getConversationContacts(tenantId))] }),
  whatsappNumbers,
  // صحة حساب الواتساب (اسم/جودة/حد المحادثات/توثيق) من Meta - كاش 5 دقايق
  accountHealth: new AccountHealthService(
    {
      connection: async (tenantId) => {
        const s = await prisma.whatsappSettings.findUnique({ where: { tenantId }, select: { isConnected: true, metaAccessToken: true, metaPhoneNumberId: true, metaWabaId: true, displayPhoneNumber: true, verifiedName: true } });
        return s ? { isConnected: s.isConnected, token: s.metaAccessToken, phoneNumberId: s.metaPhoneNumberId, wabaId: s.metaWabaId, display: s.displayPhoneNumber, name: s.verifiedName } : null;
      },
    },
    new MetaAccountHealthGateway()
  ),
  sequenceService: new SequenceService(new PrismaSequenceRepository(prisma), new MetaSequenceSender(whatsappNumbers)),
  team: new TeamService(new PrismaTeamRepository(prisma), new EmailTeamMailer()),
  inboxTools: new InboxToolsService(new PrismaInboxToolsRepository(prisma), new MetaInboxMessenger(whatsappNumbers)),
  // تصميم واتساب الجديد: مكتبة الوسائط، تتبع الوصول، جمهور الحملة، اقتراح رد
  whatsappChatFiles: new WhatsappChatFileService(new PrismaChatFileRepository(prisma), new MetaChatFileFetcher(), (tenantId, id) => whatsappNumbers.senderByPhoneId(tenantId, id)),
  whatsappMedia: new WhatsappMediaService(new PrismaMediaRepository(prisma), new MetaChatMediaGateway(prisma, whatsappNumbers)),
  whatsappReach: new ReachService(new PrismaReachRepository(prisma)),
  campaignDrafts: new CampaignDraftService(new PrismaCampaignDraftRepository(prisma)),
  whatsappAudience: new CampaignAudienceService(new PrismaAudienceRepository(prisma), new MetaRatesService(new PrismaMetaRatesStore(prisma))),
  whatsappSuggest: new ReplySuggestService(new PrismaAiAgentRepository(prisma), providers.copy, creditService, generations, storeAgent),
  flowService: new FlowService(flowRepository, new MetaFlowMessenger(whatsappNumbers)),
  aiAgentService: new AiAgentService(new PrismaAiAgentRepository(prisma), new MetaAgentMessenger(whatsappNumbers), providers.agent, creditService, new PrismaAgentBooker(prisma), undefined, storeAgent),
  socialAccountService: new SocialAccountService(socialStore, metaSocial, { tiktok, snapchat, tokens: socialTokens, publicApiBaseUrl, frontendBaseUrl, adsAuth: socialAdsService, bluesky }),
  socialPostService,
  socialPlanner,
  socialReportService: new SocialReportService(new PrismaReportRepository(prisma), { frontendBaseUrl, sendEmail }),
  integrationsService,
  socialAdsService,
  socialInboxService: new SocialInboxService(inboxRepository, metaSocial, { generator: providers.copy, credits: creditService, generations, profiles }, undefined, commentAutomation, socialFlowService, socialInboxTeam),
  commentAutomation,
  // الدخول بالواتساب: التوكن بيتوقّع بمفتاح مشتق من مفتاح الدخول (مش نفس المفتاح)
  waLogin: new WaLoginService(new PrismaWaLoginStore(prisma), new MetaOtpSender(), () => linkSecret("dev-only") + ":wa-login"),
  waLoginStore: new PrismaWaLoginStore(prisma),
  // التذاكر والمقاعد (مسرح / VIP) - خدمة tickets
  seats,
  seatSettings,
  // صفحة "تذكرتي": العميل يلغي/يحوّل تذكرته
  ticketManage: new TicketManageService(seatRepository, seatSettings, (tenantId, eventId) => seats.notifyWaitlist(tenantId, eventId)),
  ticketsAdmin: new TicketsAdminService(seatRepository, seats, seatSettings, new TenantSeatPayments()),
  // بوابة الدفع SkipCash (اشتراكات المنصة + حسابات التجار) - المفاتيح من Railway / متشفّرة في الداتابيز
  skipcash,
  savedCards,
  cardChecks: new CardCheckService(new PrismaCardCheckStore(prisma), skipcash, new HttpSkipCashApi(), savedCards, (row, error) =>
    notifySuperAdmins({
      type: "SUBSCRIPTION_ACTIVATED",
      title: "A card check wasn't refunded",
      body: `${Number(row.amount)} QAR taken to verify a card couldn't be returned automatically (SkipCash payment ${row.skipcashPaymentId}): ${error}. Please refund it from the SkipCash portal.`,
      link: "/super-admin?tab=payments",
    })
  ),
};
