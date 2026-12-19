import { prisma } from "../../config/db";
import { WebsiteService } from "./website.service";
import { contentSchema } from "./website.schemas";
import { buildStarterContent, hoursFromBooking, hoursFromMenu, type GenerateInput, type RealData, type RealService } from "./website-starter";

// "ابني موقعي": بيجمع بيانات الشركة الحقيقية (خدمات/أسعار/مواعيد) ويبني موقع كامل.
// كل استعلام مربوط بـ tenantId. الـ AI اختياري (نقطة واحدة، بترجع لو فشل) ولو فشل بنكمّل بالنص الجاهز.

// الكاتب الذكي (container.copywriterService) - interface صغير عشان الاختبار
export interface AboutWriter {
  write(
    tenantId: string,
    userId: string | null,
    brief: { kind: "product"; dialect: "msa" | "english" | "egyptian" | "gulf" | "qatari"; tone: "professional"; platform: "any"; topic: string; details?: string; variants: number }
  ): Promise<{ variants: { text: string }[] }>;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadRealData(tenantId: string, lang: "en" | "ar"): Promise<RealData> {
  const [booking, menuItems, products, catalog] = await Promise.all([
    prisma.bookingSettings.findUnique({ where: { tenantId }, select: { servicePrices: true, serviceDetails: true, openHour: true, closeHour: true, weeklyHours: true } }),
    prisma.menuItem.findMany({
      where: { tenantId, hidden: false, category: { isDemo: false } },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      take: 12,
      select: { name: true, description: true, price: true },
    }),
    prisma.storeProduct.findMany({
      where: { tenantId, status: "PUBLISHED", active: true },
      orderBy: [{ sortOrder: "asc" }],
      take: 12,
      select: { name: true, shortDescription: true, price: true, salePrice: true },
    }),
    prisma.catalogSettings.findUnique({ where: { tenantId }, select: { openingHours: true } }),
  ]);

  let services: RealService[] = [];
  let servicesFrom: RealData["servicesFrom"] = null;
  const prices = (booking?.servicePrices ?? {}) as Record<string, unknown>;
  const details = (booking?.serviceDetails ?? {}) as Record<string, { description?: unknown } | undefined>;
  const bookingNames = Object.keys(prices);
  if (bookingNames.length) {
    servicesFrom = "booking";
    services = bookingNames.slice(0, 24).map((name) => {
      const p = num(prices[name]);
      const d = details[name]?.description;
      return { title: name, text: typeof d === "string" ? d : "", price: p !== null && Number.isFinite(p) && p > 0 ? p : null };
    });
  } else if (menuItems.length) {
    servicesFrom = "menu";
    services = menuItems.map((m) => ({ title: m.name, text: m.description, price: num(m.price) }));
  } else if (products.length) {
    servicesFrom = "store";
    services = products.map((p) => ({ title: p.name, text: p.shortDescription ?? "", price: num(p.salePrice) ?? num(p.price) }));
  }

  // المواعيد: من الحجز لو فيه خدمات حجز، وإلا من مواعيد المنيو
  let hours: string[] | null = null;
  if (booking && servicesFrom === "booking") hours = hoursFromBooking(booking.openHour, booking.closeHour, booking.weeklyHours);
  else if (catalog?.openingHours) hours = hoursFromMenu(catalog.openingHours, lang);
  else if (booking) hours = hoursFromBooking(booking.openHour, booking.closeHour, booking.weeklyHours);

  return { services, servicesFrom, hours };
}

export class WebsiteGenerateService {
  constructor(
    private readonly site = new WebsiteService(),
    private readonly writer: () => AboutWriter | null = () => null
  ) {}

  async generate(tenantId: string, userId: string | null, input: GenerateInput) {
    const real = await loadRealData(tenantId, input.language);

    // نص "مين احنا" بالذكاء الاصطناعي (اختياري) - لو فشل النقاط بترجع واحنا بنكمّل بالنص الجاهز
    let aboutText: string | null = null;
    let aiError: string | null = null;
    const writer = input.useAi ? this.writer() : null;
    if (input.useAi && !writer) aiError = "AI writing isn't switched on yet — we used ready text instead.";
    if (writer) {
      try {
        const out = await writer.write(tenantId, userId, {
          kind: "product",
          dialect: input.language === "ar" ? "msa" : "english",
          tone: "professional",
          platform: "any",
          topic: `"About us" paragraph for the website of ${input.brandName}`.slice(0, 200),
          details: [
            `Business type: ${input.businessType}.`,
            input.tagline ? `What they do: ${input.tagline}.` : "",
            input.city ? `City: ${input.city}.` : "",
            real.services.length ? `Services: ${real.services.slice(0, 8).map((s) => s.title).join(", ")}.` : "",
            "Write 3-4 warm sentences. No hashtags, no emojis, no prices, no numbers that were not given.",
          ].filter(Boolean).join(" "),
          variants: 1,
        });
        aboutText = out.variants[0]?.text?.replace(/#\S+/g, "").trim() || null;
      } catch (e) {
        aiError = e instanceof Error ? e.message : "AI writing failed — we used ready text instead.";
      }
    }

    const content = contentSchema.parse(buildStarterContent(input, real, aboutText));
    await this.site.updateSettings(tenantId, {
      brandName: input.brandName,
      language: input.language,
      ...(input.template ? { template: input.template } : {}),
    });
    const settings = await this.site.saveContent(tenantId, content);
    return { settings, servicesFrom: real.servicesFrom, aiUsed: !!aboutText, aiError };
  }
}
