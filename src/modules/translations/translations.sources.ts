import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { readOptionGroups } from "../catalog/menu-options";
import { readCatering } from "../catalog/catering";
import { readQuestions } from "../booking/booking-questions";
import { getTenantPaymentMethods } from "../checkout/myfatoorah";
import { readContent } from "../website/website.schemas";
import type { TextEntry, TranslationService } from "./translations.logic";

// النصوص اللي العميل بيشوفها في كل خدمة. publicOnly = من غير المخفي (للصفحة العامة)
type Source = (tenantId: string, publicOnly: boolean) => Promise<TextEntry[]>;
const e = (group: string, label: string, text: string | null | undefined): TextEntry => ({ group, label, text: text ?? "" });

// الاسم الظاهر: اسم الصفحة وإلا اسم الشركة
async function brand(tenantId: string, name: string | null | undefined): Promise<TextEntry> {
  return e("Page", "Business name", name || (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }))?.name);
}

async function paymentLabels(tenantId: string): Promise<TextEntry[]> {
  return (await getTenantPaymentMethods(tenantId)).map((m) => e("Payment methods", "Name", m.label));
}

async function menuItems(tenantId: string, catering: boolean, publicOnly: boolean): Promise<TextEntry[]> {
  const cats = await prisma.menuCategory.findMany({
    where: { tenantId, isCatering: catering, ...(publicOnly ? { hidden: false } : {}) },
    orderBy: { sortOrder: "asc" },
    select: { name: true, items: { where: catering ? {} : { catering: { equals: Prisma.DbNull }, ...(publicOnly ? { hidden: false } : {}) }, orderBy: { sortOrder: "asc" }, select: { name: true, description: true, options: true, catering: true } } },
  });
  return cats.flatMap((c) => [
    ...(catering ? [] : [e(c.name, "Category", c.name)]),
    ...c.items.flatMap((i) => [
      e(catering ? i.name : c.name, "Name", i.name),
      e(catering ? i.name : c.name, "Description", i.description),
      ...readOptionGroups(i.options).flatMap((g) => [e(catering ? i.name : c.name, "Choice", g.name), ...g.choices.map((x) => e(catering ? i.name : c.name, "Choice", x.name))]),
      ...(readCatering(i.catering)?.customIncludes ?? []).map((x) => e(i.name, "Included", x)),
      ...(readCatering(i.catering)?.tiers ?? []).filter((x) => x.note).map((x) => e(i.name, "Tier note", x.note)),
      ...(readCatering(i.catering)?.addons ?? []).map((x) => e(i.name, "Add-on", x.name)),
    ]),
  ]);
}

export const SOURCES: Record<TranslationService, Source> = {
  async menu(tenantId, publicOnly) {
    const s = await prisma.catalogSettings.findUnique({ where: { tenantId }, select: { brandName: true } });
    return [await brand(tenantId, s?.brandName), ...(await menuItems(tenantId, false, publicOnly)), ...(await paymentLabels(tenantId))];
  },
  async catering(tenantId, publicOnly) {
    const s = await prisma.catalogSettings.findUnique({ where: { tenantId }, select: { brandName: true } });
    return [await brand(tenantId, s?.brandName), ...(await menuItems(tenantId, true, publicOnly)), ...(await paymentLabels(tenantId))];
  },
  async booking(tenantId) {
    const s = await prisma.bookingSettings.findUnique({ where: { tenantId }, select: { brandName: true, heroTitle: true, heroSubtitle: true, address: true, services: true, serviceDetails: true, questions: true } });
    const people = await prisma.resource.findMany({ where: { tenantId }, orderBy: { name: "asc" }, select: { name: true, title: true } });
    const details = (s?.serviceDetails ?? {}) as Record<string, { description?: string; group?: string }>;
    return [
      await brand(tenantId, s?.brandName), e("Page", "Title", s?.heroTitle), e("Page", "Short line", s?.heroSubtitle), e("Page", "Address", s?.address),
      ...(s?.services ?? []).flatMap((x) => [e("Services", "Name", x), e("Services", "Description", details[x]?.description), e("Services", "Group", details[x]?.group)]),
      ...people.flatMap((p) => [e("Team & places", "Name", p.name), e("Team & places", "Title", p.title)]),
      ...readQuestions(s?.questions).flatMap((q) => [e("Questions", "Question", q.label), ...q.options.map((o) => e("Questions", "Answer", o.label))]),
      ...(await paymentLabels(tenantId)),
    ];
  },
  async properties(tenantId, publicOnly) {
    const s = await prisma.propertySettings.findUnique({ where: { tenantId }, select: { brandName: true, about: true } });
    const list = await prisma.propertyListing.findMany({ where: { tenantId, ...(publicOnly ? { status: { not: "HIDDEN" } } : {}) }, orderBy: { createdAt: "desc" }, select: { title: true, location: true, description: true, features: true } });
    return [
      await brand(tenantId, s?.brandName), e("Page", "About", s?.about),
      ...list.flatMap((l) => [e(l.title, "Title", l.title), e(l.title, "Area", l.location), e(l.title, "Description", l.description), ...l.features.map((f) => e(l.title, "Feature", f))]),
    ];
  },
  async website(tenantId) {
    const s = await prisma.websiteSettings.findUnique({ where: { tenantId }, select: { brandName: true, seoTitle: true, seoDescription: true, content: true } });
    const c = readContent(s?.content);
    return [
      await brand(tenantId, s?.brandName), e("Page", "Google title", s?.seoTitle), e("Page", "Google description", s?.seoDescription),
      ...Object.values(c.labels).map((text) => e("Page", "Text", text)),
      ...WEBSITE_GROUPS.flatMap(([key, group]) => websiteTexts(c[key]).map((text) => e(group, "Text", text))),
    ];
  },
};

// الموقع: أقسام متداخلة - بناخد كل النصوص ما عدا الروابط والأرقام والاختيارات التقنية
const WEBSITE_GROUPS = [
  ["hero", "Top of the page"], ["about", "About us"], ["services", "Services"], ["gallery", "Photo gallery"], ["team", "Team"], ["stats", "Numbers"],
  ["testimonials", "Customer reviews"], ["pricing", "Packages & prices"], ["faq", "Questions & answers"], ["hours", "Opening hours"], ["cta", "Call to action"], ["contact", "Contact us"],
] as const;
const TEXT_KEYS = new Set(["heading", "title", "subtitle", "text", "intro", "name", "role", "label", "value", "period", "features", "buttonLabel", "q", "a", "days", "note", "address"]);
export function websiteTexts(node: unknown, key = ""): string[] {
  if (typeof node === "string") return TEXT_KEYS.has(key) ? [node] : [];
  if (Array.isArray(node)) return node.flatMap((x) => websiteTexts(x, key));
  if (node && typeof node === "object") return Object.entries(node).flatMap(([k, v]) => websiteTexts(v, k));
  return [];
}
