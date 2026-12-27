import { z } from "zod";
import { POST_KINDS, SOCIAL_LIMITS } from "./social-types";
import { AD_GENDERS, AD_LIMITS, AD_OBJECTIVES } from "./ads-types";
import { imageDataUrlSchema } from "../../utils/image-data-url";

// شكل البيانات اللي جاية من الشاشة (الـ controller بيتأكد منها قبل الخدمة)

// Bluesky: الـ handle + App Password (من Settings → Privacy and security → App passwords)
export const connectBlueskySchema = z.object({
  handle: z.string().trim().min(3, "Enter your Bluesky handle").max(253),
  appPassword: z.string().trim().min(8, "Enter the App Password").max(100),
});

export const connectMetaSchema = z.union([z.object({ code: z.string().min(4).max(2000) }), z.object({ accessToken: z.string().min(10).max(2000) })]);

// إعدادات تيك توك (لازم التاجر يختار مين يشوف البوست بنفسه)
export const tiktokOptionsSchema = z.object({
  privacyLevel: z.enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]),
  allowComment: z.boolean().default(false),
  allowDuet: z.boolean().default(false),
  allowStitch: z.boolean().default(false),
  brandOrganic: z.boolean().default(false),
  brandedContent: z.boolean().default(false),
});

export const postInputSchema = z
  .object({
    caption: z.string().max(SOCIAL_LIMITS.captionMax).default(""),
    mediaId: z.string().uuid().nullable().default(null),
    accountIds: z.array(z.string().uuid()).min(1, "Choose at least one account").max(20),
    // now = انشر دلوقتي، schedule = في ميعاد، draft = احفظ بس
    when: z.enum(["now", "schedule", "draft"]),
    scheduledAt: z.coerce.date().optional(),
    options: z
      .object({
        tiktok: tiktokOptionsSchema.optional(),
        instagramMediaId: z.string().uuid().nullable().optional(),
        kind: z.enum(POST_KINDS).optional(),
        mediaIds: z.array(z.string().uuid()).max(SOCIAL_LIMITS.albumMax, `An album can have up to ${SOCIAL_LIMITS.albumMax} photos.`).optional(),
        instagramMediaIds: z.array(z.string().uuid().nullable()).max(SOCIAL_LIMITS.albumMax).optional(),
        firstComment: z.string().trim().max(SOCIAL_LIMITS.firstCommentMax, `The first comment can be up to ${SOCIAL_LIMITS.firstCommentMax} characters.`).optional(),
      })
      .optional(),
    // بوست متكرر (بيتعمل اللي بعده لوحده بعد ما ينزل)
    repeatEvery: z.enum(["DAILY", "WEEKLY", "MONTHLY"]).nullable().optional(),
    repeatUntil: z.coerce.date().nullable().optional(),
  })
  .refine((v) => v.when !== "schedule" || v.scheduledAt, { message: "Pick the date and time to publish", path: ["scheduledAt"] });

export type PostInput = z.infer<typeof postInputSchema>;

// الكالندر: نقل البوست ليوم/ميعاد تاني
export const rescheduleSchema = z.object({ scheduledAt: z.coerce.date() });

// إعدادات التقرير الشهري
export const reportSettingsSchema = z.object({
  brandName: z.string().trim().max(80).nullable().optional(),
  logoDataUrl: imageDataUrlSchema(400_000).nullable().optional(),
  accentColor: z.string().trim().max(7).nullable().optional(),
  hidePlatformName: z.boolean().optional(),
  recipients: z.array(z.string().trim().max(200)).max(10).optional(),
  monthlyEmail: z.boolean().optional(),
});

export const reportNotesSchema = z.object({ month: z.string().max(7), notes: z.string().max(3000) });

// موافقة العميل
export const approvalRequestSchema = z.object({ email: z.string().trim().email("Enter a valid email").max(200).optional() });
export const approvalDecisionSchema = z.object({
  decision: z.enum(["approve", "changes"]),
  name: z.string().trim().max(80).optional(),
  note: z.string().trim().max(1000).optional(),
});

export const listPostsSchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const uploadMediaSchema = z.object({ mimeType: z.string().min(3).max(100) });

// ---------- صندوق التعليقات والرسايل ----------
export const threadRefSchema = z.object({
  accountId: z.string().uuid(),
  kind: z.enum(["COMMENT", "DM"]),
  threadKey: z.string().min(1).max(200),
});

export const threadListSchema = z.object({
  kind: z.enum(["COMMENT", "DM"]).optional(),
  accountId: z.string().uuid().optional(),
});

export const replySchema = threadRefSchema.extend({ text: z.string().trim().min(1, "Write the reply first").max(2000) });

export const suggestSchema = threadRefSchema.extend({ dialect: z.enum(["qatari", "gulf", "msa", "egyptian", "english"]).optional() });

// ---------- الإعلانات المدفوعة (تمويل بوست) ----------
export const adTargetingSchema = z
  .object({
    countries: z.array(z.string().regex(/^[A-Za-z]{2}$/)).max(AD_LIMITS.maxCountries).default([]),
    cities: z.array(z.object({ key: z.string().min(1).max(40), name: z.string().min(1).max(120) })).max(AD_LIMITS.maxCities).default([]),
    ageMin: z.number().int().min(AD_LIMITS.ageMin).max(AD_LIMITS.ageMax).default(18),
    ageMax: z.number().int().min(AD_LIMITS.ageMin).max(AD_LIMITS.ageMax).default(65),
    gender: z.enum(AD_GENDERS).default("all"),
    similar: z.boolean().optional(),
  })
  .transform((t) => ({ ...t, countries: t.countries.map((c) => c.toUpperCase()) }))
  .refine((t) => t.countries.length > 0 || t.cities.length > 0, { message: "Choose at least one country or city", path: ["countries"] })
  .refine((t) => t.ageMin <= t.ageMax, { message: "The minimum age must be less than the maximum", path: ["ageMin"] });

export const boostSchema = z.object({
  // يا منشور اتنشر، يا صورة جديدة + نص على أكونت محدد (الإعلان مابينزلش على الصفحة)
  targetId: z.string().uuid().optional(),
  upload: z.object({ accountId: z.string().uuid(), mediaId: z.string().uuid(), caption: z.string().trim().max(2200, "The ad text can be up to 2200 characters").default("") }).optional(),
  adAccountId: z.string().regex(/^act_\d{1,30}$/, "Choose an ad account"),
  objective: z.enum(AD_OBJECTIVES),
  dailyBudget: z.number().positive("Enter the daily budget").max(1_000_000).optional(),
  budgetPreset: z.enum(["small", "medium", "large"]).optional(),
  days: z.number().int().min(1).max(365),
  startAt: z.coerce.date().optional(),
  targeting: adTargetingSchema,
  confirmedTotal: z.number().positive(),
}).refine((b) => Boolean(b.targetId) !== Boolean(b.upload), { message: "Choose a published post or upload a photo for the ad" });

export const adBudgetSchema = z.object({ dailyBudget: z.number().positive("Enter the daily budget").max(1_000_000) });

export const citySearchSchema = z.object({ q: z.string().trim().min(2, "Type at least 2 letters").max(60) });

// ---------- أتمتة التعليقات (كومنت فيه كلمة ← رسالة خاصة) ----------
export const commentRuleSchema = z.object({
  accountId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, "Give the rule a name").max(80),
  keywords: z.array(z.string().trim().max(60)).max(20).default([]),
  dmText: z.string().trim().min(1, "Write the private message").max(1000),
  publicReply: z.string().trim().max(500).nullable().optional(),
  enabled: z.boolean().default(true),
});
export const commentRulePatchSchema = commentRuleSchema.partial();
