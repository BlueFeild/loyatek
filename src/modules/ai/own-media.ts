import { z } from "zod";

// ملفات بيعملها المتصفح بنفسه (بوستر إعلان من صورة المنتج + فيديو من صور التاجر) - مجانًا، من غير نقاط
// الملف بيتحفظ هنا عشان يظهر في مكتبة الاستوديو وينفع يتنشر بعدين

export const OWN_MEDIA_TOOLS = ["poster", "slideshow"] as const;
export type OwnMediaTool = (typeof OWN_MEDIA_TOOLS)[number];

export const OWN_MEDIA_LIMITS = {
  imageMaxBytes: 8 * 1024 * 1024,
  videoMaxBytes: 40 * 1024 * 1024,
  // حماية من الإغراق: أقصى عدد ملفات للشركة في الساعة
  perHour: 60,
} as const;

// المقاسات: بوست 1080×1080، ستوري/حالة 1080×1920، عريض 1200×628، والفيديو عمودي
export const ownMediaQuerySchema = z.object({
  tool: z.enum(OWN_MEDIA_TOOLS),
  kind: z.enum(["post", "story", "wide", "slideshow"]),
  mimeType: z.enum(["image/png", "image/jpeg", "video/webm", "video/mp4"]),
  title: z.string().trim().max(120).optional().default(""),
});
export type OwnMediaInput = z.infer<typeof ownMediaQuerySchema>;

// البوستر = صورة بس، والفيديو = فيديو بس
export function ownMediaProblem(q: OwnMediaInput, size: number): string | null {
  const isVideo = q.mimeType.startsWith("video/");
  if (q.tool === "poster" && (isVideo || q.kind === "slideshow")) return "A poster must be a picture.";
  if (q.tool === "slideshow" && (!isVideo || q.kind !== "slideshow")) return "A slideshow must be a video.";
  if (size <= 0) return "The file is empty.";
  const max = isVideo ? OWN_MEDIA_LIMITS.videoMaxBytes : OWN_MEDIA_LIMITS.imageMaxBytes;
  if (size > max) return `The file is too big (max ${Math.round(max / 1024 / 1024)} MB).`;
  return null;
}

// نتأكد إن الملف فعلًا من النوع المكتوب (أول بايتات الملف) - مانثقش في الـ mimeType اللي جاي
export function sniffMatches(mimeType: string, data: Buffer): boolean {
  const b = data;
  if (mimeType === "image/png") return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (mimeType === "image/jpeg") return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (mimeType === "video/webm") return b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  if (mimeType === "video/mp4") return b.length > 12 && b.subarray(4, 8).toString("latin1") === "ftyp";
  return false;
}

// منتج/صنف حقيقي بسعره (USD) عشان البوستر مايخترعش أسعار
export interface PosterItem {
  id: string;
  source: "menu" | "store";
  name: string;
  priceUsd: number;
  // السعر قبل الخصم لو فيه خصم شغال دلوقتي
  originalUsd: number | null;
}

export interface PosterSources {
  logoDataUrl: string | null;
  brandName: string;
  items: PosterItem[];
}

export interface PosterSourceReader {
  sources(tenantId: string): Promise<PosterSources>;
}
