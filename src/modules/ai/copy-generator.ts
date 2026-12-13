import { z } from "zod";

// "عقد" مولّد النصوص: أي مزوّد (Claude أو غيره) بيطبّقه، والخدمة مابتعرفش مين
export const COPY_KINDS = ["caption", "ad", "product", "hashtags", "sms", "whatsapp", "reply", "script"] as const;
// أنواع داخلية ("تحسين الوصف") - مابتتقبلش من الـ API
export type InternalCopyKind = "image_prompt" | "video_prompt";
export const DIALECTS = ["qatari", "gulf", "msa", "egyptian", "english"] as const;
export const TONES = ["friendly", "luxury", "playful", "professional", "urgent"] as const;
export const PLATFORMS = ["instagram", "tiktok", "snapchat", "x", "facebook", "any"] as const;

export type CopyKind = (typeof COPY_KINDS)[number] | InternalCopyKind;
export type Dialect = (typeof DIALECTS)[number];

export const copyBriefSchema = z.object({
  kind: z.enum(COPY_KINDS),
  dialect: z.enum(DIALECTS).default("qatari"),
  tone: z.enum(TONES).default("friendly"),
  platform: z.enum(PLATFORMS).default("instagram"),
  topic: z.string().trim().min(2, "Write what the post is about").max(200),
  details: z.string().trim().max(1500).optional(),
  variants: z.number().int().min(1).max(3).default(3),
});
export type CopyBrief = Omit<z.infer<typeof copyBriefSchema>, "kind"> & { kind: CopyKind };

export interface BusinessContext {
  name: string;
  industry: string;
  // "نشاطك التجاري" + الأسعار الحقيقية (brand-profile.ts buildBrandContext) - اختياري
  brand?: string;
}

export const copyResultSchema = z.object({
  variants: z.array(z.object({ text: z.string().min(1), hashtags: z.array(z.string()) })).min(1),
});
export type CopyResult = z.infer<typeof copyResultSchema>;

export interface CopyGenerator {
  readonly model: string;
  generate(brief: CopyBrief, business: BusinessContext): Promise<CopyResult>;
}

// الموديل أحيانًا "بيسرّب" كلام جوه الحقول (اتشاف لايف 2026-11-02 من Gemini: هاشتاج فيه `','#...']}]}```Correcting...`)
// فبننضّف أي رد قبل ما يوصل للتاجر: النص يتقص عند أول ``` أو بقايا JSON، والهاشتاجات = كلمات بس (#كلمة).
const LEAK_MARKERS = ["```", "']}", '"]}', "']", "}]}"];
const HASHTAG_TOKEN = /^[\p{L}\p{N}_]{1,60}$/u;

function cleanCopyText(text: string): string {
  let out = text;
  for (const marker of LEAK_MARKERS) {
    const at = out.indexOf(marker);
    if (at >= 0) out = out.slice(0, at);
  }
  return out.trim();
}

function cleanHashtags(items: string[]): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    for (const piece of cleanCopyText(item).split(/[\s,'"`\[\]{}()]+/)) {
      const word = piece.replace(/^#+/, "");
      if (HASHTAG_TOKEN.test(word)) seen.add(`#${word}`);
    }
  }
  return [...seen].slice(0, 30);
}

// يرجّع null لو مفيش ولا نسخة سليمة (الخدمة ساعتها بترجّع النقطة وتقول "حاول تاني")
export function sanitizeCopyResult(result: CopyResult): CopyResult | null {
  const variants = result.variants
    .map((v) => ({ text: cleanCopyText(v.text), hashtags: cleanHashtags(v.hashtags) }))
    .filter((v) => v.text.length > 0);
  return variants.length ? { variants } : null;
}
