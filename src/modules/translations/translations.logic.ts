import { createHash } from "crypto";
import { z } from "zod";

// المحتوى بلغتين - آلية واحدة لكل الخدمات:
// الترجمة متسجلة على النص الأصلي نفسه (مش على كل خانة)، فأي خدمة جديدة = دالة تجميع واحدة في translations.sources.ts،
// ولغة جديدة = سطر في CONTENT_LANGS. لو مفيش ترجمة بيظهر النص الأصلي.
export const CONTENT_LANGS = ["en", "ar"] as const;
export type ContentLang = (typeof CONTENT_LANGS)[number];

// خدمة الترجمة ← موديول الاشتراك
export const TRANSLATION_MODULE = { menu: "catalog", catering: "catering", booking: "booking", properties: "properties", website: "website" } as const;
export type TranslationService = keyof typeof TRANSLATION_MODULE;
export const serviceSchema = z.enum(Object.keys(TRANSLATION_MODULE) as [TranslationService, ...TranslationService[]]);

export interface TextEntry { group: string; label: string; text: string }
export interface TranslatableText extends TextEntry { lang: ContentLang; values: Partial<Record<ContentLang, string>> }

const AR = /[ء-ي]/g;
const LATIN = /[A-Za-z]/g;
// لغة النص من حروفه؛ من غير حروف (سعر، "10+"، إيموجي) = مفيش حاجة تتترجم
export function textLang(text: string): ContentLang | null {
  const ar = text.match(AR)?.length ?? 0;
  const en = text.match(LATIN)?.length ?? 0;
  if (!ar && !en) return null;
  return ar >= en ? "ar" : "en";
}

export const sourceHash = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

// نص متكرر (نفس الاسم في صنفين) بيتترجم مرة واحدة
export function uniqueEntries(entries: TextEntry[]): (TextEntry & { lang: ContentLang })[] {
  const seen = new Set<string>();
  const out: (TextEntry & { lang: ContentLang })[] = [];
  for (const e of entries) {
    const text = (e.text ?? "").trim();
    const lang = textLang(text);
    if (!lang || seen.has(text)) continue;
    seen.add(text);
    out.push({ ...e, text, lang });
  }
  return out;
}

export const saveSchema = z
  .object({
    items: z
      .array(z.object({ text: z.string().min(1).max(5000), lang: z.enum(CONTENT_LANGS), value: z.string().trim().max(5000, "This translation is too long") }).strict())
      .min(1)
      .max(500),
  })
  .strict();
export type SaveItem = z.infer<typeof saveSchema>["items"][number];
