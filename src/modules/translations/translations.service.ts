import { prisma } from "../../config/db";
import { AppError } from "../../core/errors";
import { isModuleLive } from "../../utils/platform-config";
import { CONTENT_LANGS, TRANSLATION_MODULE, sourceHash, uniqueEntries, type ContentLang, type SaveItem, type TranslatableText, type TranslationService } from "./translations.logic";
import { SOURCES } from "./translations.sources";

async function saved(tenantId: string, texts: string[], lang?: ContentLang) {
  if (!texts.length) return [];
  return prisma.contentTranslation.findMany({ where: { tenantId, ...(lang ? { lang } : {}), sourceHash: { in: texts.map(sourceHash) } }, select: { lang: true, source: true, value: true } });
}

export class TranslationsService {
  async list(tenantId: string, service: TranslationService): Promise<{ languages: readonly string[]; texts: TranslatableText[] }> {
    const entries = uniqueEntries(await SOURCES[service](tenantId, false));
    const rows = await saved(tenantId, entries.map((x) => x.text));
    const map = new Map(rows.map((r) => [`${r.lang}\n${r.source}`, r.value]));
    return {
      languages: CONTENT_LANGS,
      texts: entries.map((x) => ({ ...x, values: Object.fromEntries(CONTENT_LANGS.filter((l) => l !== x.lang).map((l) => [l, map.get(`${l}\n${x.text}`) ?? ""])) })),
    };
  }

  // فاضي = نمسح الترجمة (يرجع النص الأصلي). بنقبل بس نصوص موجودة فعلًا في الخدمة دي عند الشركة دي
  async save(tenantId: string, service: TranslationService, items: SaveItem[]) {
    const known = new Map(uniqueEntries(await SOURCES[service](tenantId, false)).map((x) => [x.text, x.lang]));
    for (const i of items) {
      const lang = known.get(i.text.trim());
      if (!lang) throw new AppError(409, "TEXT_CHANGED", "Some texts changed in the meantime. Refresh the page and try again.");
      if (lang === i.lang) throw new AppError(400, "SAME_LANGUAGE", "This text is already in that language.");
    }
    await prisma.$transaction(
      items.map((i) => {
        const source = i.text.trim();
        const key = { tenantId, lang: i.lang, sourceHash: sourceHash(source) };
        return i.value
          ? prisma.contentTranslation.upsert({ where: { tenantId_lang_sourceHash: key }, create: { ...key, source, value: i.value }, update: { value: i.value } })
          : prisma.contentTranslation.deleteMany({ where: key });
      })
    );
    return this.list(tenantId, service);
  }

  // الصفحة العامة: {النص الأصلي: الترجمة} للغة الزائر. خدمة مقفولة أو موقع مش منشور = فاضي (مش خطأ، الصفحة نفسها بتقول)
  async dictionary(slug: string, service: TranslationService, lang: ContentLang): Promise<Record<string, string>> {
    const tenant = await prisma.tenant.findUnique({ where: { slug } });
    if (!tenant || !(await isModuleLive(tenant, TRANSLATION_MODULE[service]))) return {};
    if (service === "website" && !(await prisma.websiteSettings.findUnique({ where: { tenantId: tenant.id }, select: { published: true } }))?.published) return {};
    // شركة مترجمتش حاجة (الأغلب): سؤال واحد خفيف وخلاص
    if (!(await prisma.contentTranslation.findFirst({ where: { tenantId: tenant.id, lang }, select: { id: true } }))) return {};
    const texts = uniqueEntries(await SOURCES[service](tenant.id, true)).map((x) => x.text);
    return Object.fromEntries((await saved(tenant.id, texts, lang)).map((r) => [r.source, r.value]));
  }
}
export const translations = new TranslationsService();
