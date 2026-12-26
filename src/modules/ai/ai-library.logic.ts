import { z } from "zod";

// مكتبة استوديو الذكاء الاصطناعي (2026-12-04): كل اللي اتعمل في مكان واحد.
// هنا المنطق الصافي بس (من غير قاعدة بيانات) عشان يتختبر بسهولة
export const LIBRARY_TYPES = ["text", "image", "poster", "video", "audio"] as const;
export type LibraryType = (typeof LIBRARY_TYPES)[number];

// كل نوع = أدوات (عمود tool في ai_generations). الردود على التعليقات (reply) والتحليل (audit) مش هنا
export const TOOLS_BY_TYPE: Record<LibraryType, string[]> = {
  text: ["copywriter", "ideas"],
  image: ["image"],
  poster: ["poster"],
  video: ["video", "slideshow"],
  audio: ["voice"],
};
export const LIBRARY_TOOLS = Object.values(TOOLS_BY_TYPE).flat();

export function libraryTypeOf(tool: string): LibraryType | null {
  for (const t of LIBRARY_TYPES) if (TOOLS_BY_TYPE[t].includes(tool)) return t;
  return null;
}

export const libraryQuerySchema = z.object({
  type: z.enum(LIBRARY_TYPES).optional(),
  favorite: z.enum(["1", "true"]).optional(),
  q: z.string().trim().max(100).optional(),
  // صفحات: اللي اتعمل قبل التاريخ ده
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(24),
});
export type LibraryQuery = z.infer<typeof libraryQuerySchema>;

export const favoriteSchema = z.object({ favorite: z.boolean() });

export const usePhotoSchema = z.object({
  target: z.enum(["menu", "store"]),
  itemId: z.string().uuid("Choose a dish or a product"),
});

// صور الأطباق/المنتجات: نفس الأنواع المسموحة في المنيو والمتجر، وأقصى حجم (المنيو بيقبل data URL لحد 6 مليون حرف)
export const PHOTO_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_PHOTO_BYTES = 4_000_000;

// النصوص اللي جوه نتيجة أي أداة (نسخ / واتساب / SMS / بحث). أي شكل غريب = لستة فاضية مش crash
export function extractTexts(output: unknown): string[] {
  const out: string[] = [];
  const o = (output ?? {}) as Record<string, unknown>;
  if (Array.isArray(o.variants)) {
    for (const v of o.variants as Array<Record<string, unknown>>) {
      if (typeof v?.text !== "string" || !v.text.trim()) continue;
      const tags = Array.isArray(v.hashtags) ? (v.hashtags as unknown[]).filter((h): h is string => typeof h === "string") : [];
      out.push(tags.length ? `${v.text.trim()}\n\n${tags.join(" ")}` : v.text.trim());
    }
  }
  if (Array.isArray(o.ideas)) {
    for (const i of o.ideas as Array<Record<string, unknown>>) {
      const parts = ["title", "caption", "text", "description"].map((k) => i?.[k]).filter((x): x is string => typeof x === "string" && !!x.trim());
      if (parts.length) out.push(parts.join("\n"));
    }
  }
  return out.slice(0, 10);
}

// الصور اللي اترفعت مع التصميم (للعرض في الكارت وإعادة الاستخدام)
export function extractRefs(input: unknown): { id: string; role: string }[] {
  const refs = (input as { refs?: unknown } | null)?.refs;
  if (!Array.isArray(refs)) return [];
  return refs.filter((r): r is { id: string; role: string } => typeof r?.id === "string" && typeof r?.role === "string").map((r) => ({ id: r.id, role: r.role }));
}

// وصف قصير للطلب (العنوان اللي بيظهر في الكارت)
export function describeInput(input: unknown, max = 160): string {
  const i = (input ?? {}) as Record<string, unknown>;
  for (const k of ["topic", "prompt", "headline", "title", "text"]) {
    const v = i[k];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, max);
  }
  if (Array.isArray(i.lines)) {
    const first = (i.lines as unknown[]).find((x): x is string => typeof x === "string" && !!x.trim());
    if (first) return first.slice(0, max);
  }
  return "";
}
