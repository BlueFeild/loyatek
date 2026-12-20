import { z } from "zod";
import { AppError } from "../../core/errors";

// تخصيص المنتج (2026-12-20): حقول بيملاها العميل قبل ما يضيف للسلة - نص (اسم شخصية مثلًا) أو صور (صور الطفل).
// الاقتراحات ممكن تتغير حسب الاختيار (ولد → أسد / طيار، بنت → أميرة). السعر مابيتغيرش.

export const MAX_PERSONAL_FIELDS = 6;
export const MAX_SUGGESTIONS = 20;
export const MAX_PHOTOS_PER_FIELD = 10;
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const UPLOAD_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
// صور اترفعت ومااتربطتش بطلب = بتتمسح بعد 48 ساعة
export const UPLOAD_TTL_MS = 48 * 3600_000;

const text = (max: number) => z.string().trim().min(1).max(max);
const suggestionList = z.array(text(60)).max(MAX_SUGGESTIONS);

const fieldSchema = z
  .object({
    id: z.string().trim().regex(/^[a-z0-9_-]{1,24}$/i, "Bad field id"),
    type: z.enum(["text", "photos"]),
    label: z.string().trim().min(1, "Give each personalization field a name").max(80),
    labelAr: z.string().trim().max(80).nullable().optional().transform((v) => v || null),
    required: z.boolean().default(false),
    maxLength: z.number().int().min(1).max(500).optional(),
    suggestions: suggestionList.optional(),
    // مفتاح = اسم القيمة (زي "Boy") أو id بتاعها
    suggestionsByChoice: z.record(z.string().trim().min(1).max(80), suggestionList).optional(),
    minPhotos: z.number().int().min(1).max(MAX_PHOTOS_PER_FIELD).optional(),
    maxPhotos: z.number().int().min(1).max(MAX_PHOTOS_PER_FIELD).optional(),
  })
  .strict()
  .transform((f) => {
    if (f.type === "text") {
      const byChoice = Object.fromEntries(Object.entries(f.suggestionsByChoice ?? {}).filter(([, v]) => v.length > 0));
      return { id: f.id, type: f.type, label: f.label, labelAr: f.labelAr, required: f.required, maxLength: f.maxLength ?? 100, suggestions: f.suggestions ?? [], suggestionsByChoice: byChoice };
    }
    const min = f.minPhotos ?? 1;
    const max = Math.max(min, f.maxPhotos ?? Math.max(min, 3));
    return { id: f.id, type: f.type, label: f.label, labelAr: f.labelAr, required: f.required, minPhotos: min, maxPhotos: max };
  });

export const personalizationSchema = z
  .array(fieldSchema)
  .max(MAX_PERSONAL_FIELDS, `Up to ${MAX_PERSONAL_FIELDS} personalization fields`)
  .superRefine((list, ctx) => {
    const ids = new Set<string>();
    for (const f of list) {
      if (ids.has(f.id)) ctx.addIssue({ code: "custom", message: "Two personalization fields have the same id" });
      ids.add(f.id);
    }
  });

export type PersonalField = z.infer<typeof fieldSchema>;

export function readPersonalization(raw: unknown): PersonalField[] {
  const r = personalizationSchema.safeParse(raw ?? []);
  return r.success ? r.data : [];
}

// إجابة العميل (جاية مع كل سطر في السلة)
export const answersSchema = z
  .array(
    z
      .object({
        fieldId: z.string().max(24),
        text: z.string().max(500).optional().nullable(),
        uploadIds: z.array(z.string().uuid()).max(MAX_PHOTOS_PER_FIELD).optional().nullable(),
      })
      .strict()
  )
  .max(MAX_PERSONAL_FIELDS);
export type PersonalAnswerInput = z.infer<typeof answersSchema>[number];

// اللي بيتحفظ على سطر الطلب
export type PersonalAnswer = { fieldId: string; label: string; value: string } | { fieldId: string; label: string; uploadIds: string[] };

// بيتأكد من الإجابات مقابل حقول المنتج (مطلوب، الطول، عدد الصور). ملكية الصور بتتشيك وقت الطلب (محتاجة الداتابيز)
export function resolveAnswers(productName: string, fields: PersonalField[], given: PersonalAnswerInput[] | null | undefined): PersonalAnswer[] {
  const out: PersonalAnswer[] = [];
  const list = given ?? [];
  for (const a of list) if (!fields.some((f) => f.id === a.fieldId)) throw new AppError(400, "BAD_PERSONALIZATION", `Please check the details of ${productName} again.`);
  for (const f of fields) {
    const a = list.find((x) => x.fieldId === f.id);
    if (f.type === "text") {
      const v = (a?.text ?? "").trim();
      if (!v) {
        if (f.required) throw new AppError(400, "PERSONALIZATION_REQUIRED", `Please fill in "${f.label}" for ${productName}.`);
        continue;
      }
      if (v.length > f.maxLength) throw new AppError(400, "PERSONALIZATION_TOO_LONG", `"${f.label}" is too long (up to ${f.maxLength} letters).`);
      out.push({ fieldId: f.id, label: f.label, value: v });
    } else {
      const ids = [...new Set(a?.uploadIds ?? [])];
      if (ids.length === 0) {
        if (f.required) throw new AppError(400, "PERSONALIZATION_REQUIRED", `Please add photos for "${f.label}" (${productName}).`);
        continue;
      }
      if (ids.length < f.minPhotos) throw new AppError(400, "PERSONALIZATION_PHOTOS", `Please add at least ${f.minPhotos} photos for "${f.label}".`);
      if (ids.length > f.maxPhotos) throw new AppError(400, "PERSONALIZATION_PHOTOS", `Up to ${f.maxPhotos} photos for "${f.label}".`);
      out.push({ fieldId: f.id, label: f.label, uploadIds: ids });
    }
  }
  return out;
}

// سطرين بنفس المنتج بتخصيص مختلف = سطرين مختلفين
export function answersKey(a: PersonalAnswer[]): string {
  return JSON.stringify(a.map((x) => ("value" in x ? [x.fieldId, x.value] : [x.fieldId, [...x.uploadIds].sort()])));
}

export function uploadIdsOf(lines: { personalization?: PersonalAnswer[] }[]): string[] {
  const ids: string[] = [];
  for (const l of lines) for (const a of l.personalization ?? []) if ("uploadIds" in a) ids.push(...a.uploadIds);
  return ids;
}

// للرسايل (الإيميل / الإشعار): النصوص + عدد الصور
export function answersText(a: PersonalAnswer[] | undefined): string {
  return (a ?? []).map((x) => ("value" in x ? `${x.label}: ${x.value}` : `${x.label}: ${x.uploadIds.length} photo(s)`)).join(" · ");
}

// نوع الصورة من أول bytes (مانثقش في Content-Type)
export function sniffImage(b: Buffer): (typeof UPLOAD_MIMES)[number] | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}
