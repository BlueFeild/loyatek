import { z } from "zod";
import type { BusinessContext } from "./copy-generator";
import { parseStructured } from "./structured-output";
import { VIDEO_QUALITIES, VIDEO_SECONDS, type VideoQuality } from "./ai-pricing";

// "عقود" أدوات الصور والفيديو والتحليل: أي مزوّد بيطبّقها، والخدمات مابتعرفش مين

// ~1.8MB صورة (الشاشة بتصغّرها لحوالي 300KB قبل الرفع) - أكبر من كده بيتقل الطلب والذاكرة
const MAX_IMAGE_BASE64 = 2_500_000;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export const inputImageSchema = z.object({
  base64: z
    .string()
    .min(20)
    .max(MAX_IMAGE_BASE64, "The photo is too large — please use a smaller one")
    .refine((s) => s.length % 4 === 0 && BASE64_RE.test(s), "The photo couldn't be read — please choose it again"),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
});
export type InputImage = z.infer<typeof inputImageSchema>;

// ---------- الصور ----------
export const IMAGE_SCENES = ["none", "studio", "lusail", "souq_waqif", "majlis", "corniche", "desert", "pearl", "flat_lay"] as const;
export const IMAGE_STYLES = ["photo", "social", "three_d", "luxury", "food", "minimal", "vibrant", "illustration"] as const;
export const IMAGE_RATIOS = ["1:1", "4:5", "9:16", "16:9", "3:4", "4:3", "2:3", "3:2", "5:4", "21:9"] as const;

// دور كل صورة مرفوعة في التصميم (جوجل بيحافظ على تفاصيل لحد 10 صور في الطلب)
export const IMAGE_ROLES = ["product", "logo", "theme", "background", "other"] as const;
export type ImageRole = (typeof IMAGE_ROLES)[number];
export const MAX_IMAGE_ATTACHMENTS = 10;
export const attachmentSchema = inputImageSchema.extend({ role: z.enum(IMAGE_ROLES).default("other") });
export type ImageAttachment = z.infer<typeof attachmentSchema>;

// الموديلات اللي التاجر يختار منها (auto = الأنسب المتاح، وبيحوّل لوحده لو واحد مزحوم)
export const IMAGE_MODEL_IDS = ["auto", "nano-banana-2.1", "nano-banana-3", "gpt-image"] as const;
export type ImageModelId = (typeof IMAGE_MODEL_IDS)[number];
// مقاسات gpt-image الحقيقية بس (غيرها كان هيطلع بمقاس قريب من اللي اختاره)
export const GPT_IMAGE_RATIOS: readonly string[] = ["1:1", "2:3", "3:2"];

// الوصف مفتوح للتاجر من غير عدّاد. الرقم ده حماية بس (حوالي 3000 كلمة، تحت حد OpenAI للصور: 32000 حرف)
export const PROMPT_MAX = 20_000;
const promptText = (missing: string) => z.string().trim().min(3, missing).max(PROMPT_MAX, "This description is too long — please shorten it a little.");

export const imageBriefSchema = z.object({
  prompt: promptText("Describe the image you want"),
  scene: z.enum(IMAGE_SCENES).default("none"),
  style: z.enum(IMAGE_STYLES).default("photo"),
  aspectRatio: z.enum(IMAGE_RATIOS).default("1:1"),
  // صورة المنتج (اختياري): بنشيل خلفيتها ونحطها في المشهد
  productImage: inputImageSchema.optional(),
  // "تنويعة": صورة عملها الاستوديو قبل كده لنفس الشركة
  variationOf: z.string().uuid().optional(),
  // كذا صورة مع بعض: المنتج واللوجو والثيم والخلفية...
  attachments: z.array(attachmentSchema).max(MAX_IMAGE_ATTACHMENTS, "You can add up to 10 photos").optional(),
  // تعديل على تصميم موجود لنفس الشركة، والوصف = التغيير المطلوب
  editOf: z.string().uuid().optional(),
  // الجزء المحدد بس: PNG بنفس مقاس الصورة، الأبيض = يتغيّر والأسود = يفضل زي ما هو
  mask: inputImageSchema.refine((m) => m.mimeType === "image/png", "The selected part couldn't be read — please select it again").optional(),
  model: z.enum(IMAGE_MODEL_IDS).default("auto"),
  // لما بيطلب كذا تصميم مرة واحدة: كل واحد يطلع مختلف
  option: z.object({ n: z.number().int().min(1).max(4), of: z.number().int().min(2).max(4) }).optional(),
})
  .refine((v) => !(v.editOf && v.variationOf), "Choose an edit or a variation, not both")
  .refine((v) => !v.mask || v.editOf, "Choose the design you want to edit first")
  .refine((v) => v.editOf || v.model !== "gpt-image" || GPT_IMAGE_RATIOS.includes(v.aspectRatio), "This model doesn't have this size — please choose another size");
// referenceImage = الصورة الأصلية للتنويعة أو التعديل (السيرفر بيحمّلها من variationOf / editOf)
// الحقول الجديدة اختيارية هنا عشان أي كود قديم بيبني الطلب بإيده يفضل شغال
type ParsedImageBrief = z.infer<typeof imageBriefSchema>;
export type ImageBrief = Omit<ParsedImageBrief, "model"> & { model?: ImageModelId; referenceImage?: InputImage };

// كل الصور المرفوعة بالترتيب (productImage = الواجهة القديمة)
export function briefAttachments(brief: Pick<ImageBrief, "productImage" | "attachments">): ImageAttachment[] {
  return [...(brief.productImage ? [{ ...brief.productImage, role: "product" as const }] : []), ...(brief.attachments ?? [])];
}

export interface GeneratedMedia {
  base64: string;
  mimeType: string;
  // الموديل اللي عملها فعلًا (ممكن يختلف لو اتحوّلنا للبديل)
  model?: string;
}

export interface ImageGenerator {
  readonly model: string;
  // الموديلات المتاحة للاختيار (من غير auto)
  readonly choices?: ImageModelId[];
  generate(brief: ImageBrief, business: BusinessContext): Promise<GeneratedMedia>;
}

// ---------- الفيديو ----------
export const VIDEO_RATIOS = ["9:16", "16:9"] as const;

export const VIDEO_MOTIONS = ["cinematic", "dynamic", "slow", "orbit"] as const;

// 6 ميجا كحد أقصى (قبل base64) - 10 ثواني 720p بتطلع حوالي 5
export const inputVideoSchema = z.object({
  base64: z.string().min(100).max(8_400_000, "The video is too big").regex(/^[A-Za-z0-9+/]+={0,2}$/, "Couldn't read this video"),
  mimeType: z.enum(["video/mp4", "video/webm"]),
  use: z.enum(["edit", "reference"]),
});
export type InputVideo = z.infer<typeof inputVideoSchema>;

export const MAX_VIDEO_INGREDIENTS = 6; // حد جوجل

export const videoBriefSchema = z.object({
  prompt: promptText("Describe the video you want"),
  aspectRatio: z.enum(VIDEO_RATIOS).default("9:16"),
  durationSec: z.number().int().min(VIDEO_SECONDS.min).max(VIDEO_SECONDS.max).default(10),
  motion: z.enum(VIDEO_MOTIONS).default("cinematic"),
  // التعديل على فيديو مرفوع بيفضل 720p (سعره ثابت)
  quality: z.enum(VIDEO_QUALITIES).default("720p"),
  // تحريك صورة: صورة من الجهاز أو صورة عملها استوديو الصور قبل كده
  sourceImage: inputImageSchema.optional(),
  sourceAssetId: z.string().uuid().optional(),
  // فيديو من الجهاز (المتصفح بيصغّره ويقصّه): edit = عدّل عليه، reference = اعمل جديد بنفس الأسلوب
  sourceVideo: inputVideoSchema.optional(),
  // آخر لقطة في الفيديو (sourceImage = أول لقطة)
  lastImage: inputImageSchema.optional(),
  // صور تظهر جوه المشهد (منتج، لوجو، شخص) من غير ما تبقى هي اللقطة نفسها
  ingredients: z.array(inputImageSchema).max(MAX_VIDEO_INGREDIENTS, "You can add up to 6 photos").optional(),
})
  .refine((v) => !(v.sourceVideo && (v.sourceImage || v.sourceAssetId || v.lastImage || v.ingredients?.length)), "Choose a photo or a video, not both")
  .refine((v) => !(v.ingredients?.length && (v.sourceImage || v.sourceAssetId || v.lastImage)), "Use your photos as the first and last picture, or inside the scene — not both")
  .refine((v) => !v.lastImage || v.sourceImage || v.sourceAssetId, "Choose the first picture too");
export type VideoBrief = z.infer<typeof videoBriefSchema>;

// اللي المزوّد بياخده (الصورة اتحمّلت خلاص)
export type VideoRequest = Pick<VideoBrief, "prompt" | "aspectRatio" | "durationSec" | "motion"> & { quality?: VideoQuality; image?: InputImage; lastImage?: InputImage; ingredients?: InputImage[]; video?: InputVideo };

export interface VideoGenerator {
  readonly model: string;
  generate(brief: VideoRequest, business: BusinessContext): Promise<GeneratedMedia>;
}

// ---------- تحليل الحسابات ----------
export const AUDIT_PLATFORMS = ["instagram", "tiktok", "snapchat", "x", "facebook"] as const;

const count = z.number().int().min(0).max(1_000_000_000).optional();

export const auditInputSchema = z.object({
  platform: z.enum(AUDIT_PLATFORMS),
  handle: z.string().trim().min(1, "Write the account name").max(80),
  niche: z.string().trim().max(120).optional(),
  goal: z.string().trim().max(300).optional(),
  // لغة التقرير كله (النص والعناوين) - واجهة قديمة مابتبعتهاش = إنجليزي زي الأول
  language: z.enum(["ar", "en"]).default("en"),
  followers: count,
  following: count,
  postsPerWeek: z.number().min(0).max(200).optional(),
  avgLikes: count,
  avgComments: count,
  avgViews: count,
  // سكرين شوت من البروفايل والإحصائيات (Insights) - لحد 4
  screenshots: z.array(inputImageSchema).max(4).default([]),
});
export type AuditInput = z.infer<typeof auditInputSchema>;

export const auditReportSchema = z.object({
  healthScore: z.number().min(0).max(100),
  summary: z.string(),
  engagementVerdict: z.string(),
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  opportunities: z.array(z.string()),
  threats: z.array(z.string()),
  quickWins: z.array(z.string()),
  contentPlan: z.array(z.object({ pillar: z.string(), idea: z.string() })),
  postingSchedule: z.string(),
  adPlan: z.object({
    objective: z.string(),
    audience: z.string(),
    dailyBudgetQar: z.number().min(0),
    durationDays: z.number().int().min(1).max(90),
    creativeIdea: z.string(),
  }),
});
export type AuditReport = z.infer<typeof auditReportSchema>;

// رد المزوّد (نص JSON) ← تقرير متأكدين من شكله
export function parseAuditReport(text: string | undefined): AuditReport {
  const report = parseStructured(auditReportSchema, text);
  return { ...report, healthScore: Math.round(report.healthScore) };
}

export interface AccountAuditor {
  readonly model: string;
  audit(input: AuditInput, metrics: AuditMetrics, business: BusinessContext): Promise<AuditReport>;
}

// أرقام بنحسبها احنا (مش الذكاء الاصطناعي) عشان تبقى دقيقة
export type AuditMetrics = {
  engagementRate: number | null; // ٪ = (لايكات + كومنتات) ÷ المتابعين
  viewRate: number | null; // ٪ = المشاهدات ÷ المتابعين
};

export function computeAuditMetrics(input: AuditInput): AuditMetrics {
  const f = input.followers ?? 0;
  const round = (n: number) => Math.round(n * 100) / 100;
  const interactions = (input.avgLikes ?? 0) + (input.avgComments ?? 0);
  return {
    engagementRate: f > 0 && (input.avgLikes !== undefined || input.avgComments !== undefined) ? round((interactions / f) * 100) : null,
    viewRate: f > 0 && input.avgViews !== undefined ? round((input.avgViews / f) * 100) : null,
  };
}

// JSON Schema لشكل التقرير (بيتبعت للمزوّد) - لازم يطابق auditReportSchema
const strings = { type: "array", items: { type: "string" } };
export const AUDIT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    healthScore: { type: "number" },
    summary: { type: "string" },
    engagementVerdict: { type: "string" },
    strengths: strings,
    weaknesses: strings,
    opportunities: strings,
    threats: strings,
    quickWins: strings,
    contentPlan: {
      type: "array",
      items: { type: "object", properties: { pillar: { type: "string" }, idea: { type: "string" } }, required: ["pillar", "idea"], additionalProperties: false },
    },
    postingSchedule: { type: "string" },
    adPlan: {
      type: "object",
      properties: {
        objective: { type: "string" },
        audience: { type: "string" },
        dailyBudgetQar: { type: "number" },
        durationDays: { type: "integer" },
        creativeIdea: { type: "string" },
      },
      required: ["objective", "audience", "dailyBudgetQar", "durationDays", "creativeIdea"],
      additionalProperties: false,
    },
  },
  required: [
    "healthScore",
    "summary",
    "engagementVerdict",
    "strengths",
    "weaknesses",
    "opportunities",
    "threats",
    "quickWins",
    "contentPlan",
    "postingSchedule",
    "adPlan",
  ],
  additionalProperties: false,
};
