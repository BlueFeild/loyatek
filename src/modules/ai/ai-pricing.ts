// سعر كل أداة بالنقاط - المكان الوحيد اللي بيتحدد فيه (الشاشة بتقراه من الـ API)
export const AI_COSTS = {
  copy: 1, // كتابة (لحد 3 نسخ)
  image: 3, // صورة واحدة
  video: 20, // فيديو 10 ثواني
  videoShort: 10, // فيديو 5 ثواني
  videoSecond: 2, // الفيديو بالثانية (3 ثواني = 6 ... 10 ثواني = 20)
  voice: 2, // تعليق صوتي
  subtitles: 5, // ترجمة على فيديو جاهز (لحد دقيقتين)
  agent: 1, // رد واحد من موظف واتساب الذكي
  ideas: 1, // 7 أفكار للأسبوع (المجموعة كلها)
} as const;

export type AiTool = keyof typeof AI_COSTS;

// تحليل الحسابات خدمة منفصلة باشتراك شهري (مش بالنقاط): عدد التقارير في الشهر
export const AUDIT_MONTHLY_LIMITS = { subscribed: 10, trial: 2 } as const;

// حدود الأدوات (الفيديو بيشتغل في الخلفية) - في مكان واحد جنب الأسعار
export const AI_LIMITS = {
  // أقصى وقت لمزوّد الفيديو - بعده العملية تفشل والنقاط ترجع (لازم أقل من videoStaleAfterMs)
  videoTimeoutMs: 10 * 60_000,
  // فيديو فضل PENDING أكتر من كده ومش شغال في السيرفر ده (اتعاد تشغيله) ← FAILED ونرجّع النقاط
  videoStaleAfterMs: 20 * 60_000,
  // أقصى عدد فيديوهات شغالة لنفس الشركة في نفس الوقت
  maxRunningVideosPerCompany: 4,
  // الشاشة بتسأل عن حالة الفيديو كل كام ثانية
  videoPollMs: 5_000,
  // "تحسين الوصف" مجاني - بس بحد في الساعة للشركة
  enhancePerHour: 40,
} as const;

// جوجل بتمنع رفع فيديو لصناعة فيديو من سيرفرات أوروبا (متجرّب 2026-12-23، سيرفرنا EU West).
// لو السيرفر اتنقل بره أوروبا: AI_VIDEO_INPUT=1 في Railway والشاشة تفتحها لوحدها
export const videoInputEnabled = (env: NodeJS.ProcessEnv = process.env) => env.AI_VIDEO_INPUT === "1";

// التعديل على فيديو مرفوع طوله من طول الفيديو نفسه (لحد 10 ثواني) = سعر العشر ثواني
// غير كده السعر على قد الثواني
export const VIDEO_SECONDS = { min: 3, max: 10 } as const;
export const VIDEO_QUALITIES = ["360p", "720p", "1080p"] as const;
export type VideoQuality = (typeof VIDEO_QUALITIES)[number];
// نقاط الثانية حسب الجودة (جوجل بتحاسب $0.023 / $0.07 / $0.104 للثانية - 2026-12-27)
export const VIDEO_SECOND_CREDITS: Record<VideoQuality, number> = { "360p": 1, "720p": AI_COSTS.videoSecond, "1080p": 3 };
export const videoCost = (seconds: number, editing = false, quality: VideoQuality = "720p") => (editing ? AI_COSTS.video : seconds * VIDEO_SECOND_CREDITS[quality]);

export type VideoLimits = { timeoutMs: number; staleAfterMs: number; maxRunning: number };

// الافتراضي لنقاط اشتراك "استوديو الذكاء الاصطناعي" في الشهر (السنوي = × 12) -
// السوبر أدمن بيغيّرهم (platform_settings.aiMonthlyCredits / aiYearlyCredits)
export const AI_MODULE_MONTHLY_CREDITS = 100;
