import type { PrismaClient } from "@prisma/client";
import { formatUsdAs, getRates, moneyOf } from "../../utils/money";
import { cleanLinks, type BrandLinks, type BrandProfile, type BrandProfileInput, type RealPrice, BRAND_LIMITS } from "./brand-profile";

// اللي بنملا بيه "نشاطك التجاري" أول مرة (من إعدادات الخدمات التانية)
export interface BrandPrefill extends BrandProfile {}

export interface BrandProfileStore {
  saved(tenantId: string): Promise<BrandProfile | null>;
  prefill(tenantId: string): Promise<BrandPrefill | null>;
  save(tenantId: string, input: BrandProfileInput): Promise<BrandProfile>;
  // أسعار حقيقية بس (منيو / متجر / خدمات حجز) بعملة الشركة
  realPrices(tenantId: string): Promise<RealPrice[]>;
}

const frontendBase = () => (process.env.FRONTEND_BASE_URL || "https://digital.blue-field.co").replace(/\/+$/, "");

function toProfile(row: { name: string; about: string; audience: string; keywords: string; tone: string; dialect: string; logoDataUrl: string | null; colors: unknown; links: unknown }): BrandProfile {
  return {
    name: row.name,
    about: row.about,
    audience: row.audience,
    keywords: row.keywords,
    tone: row.tone,
    dialect: row.dialect,
    logoDataUrl: row.logoDataUrl,
    colors: Array.isArray(row.colors) ? row.colors.filter((c): c is string => typeof c === "string") : [],
    links: cleanLinks(row.links),
  };
}

const okColor = (c: string | null | undefined) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : null);

// الوصول لقاعدة البيانات بس (كل query متفلتر بـ tenantId)
export class PrismaBrandProfileStore implements BrandProfileStore {
  constructor(private readonly db: PrismaClient) {}

  async saved(tenantId: string) {
    const row = await this.db.aiBrandProfile.findUnique({ where: { tenantId } });
    return row ? toProfile(row) : null;
  }

  async save(tenantId: string, input: BrandProfileInput) {
    const data = { name: input.name, about: input.about, audience: input.audience, keywords: input.keywords, tone: input.tone, dialect: input.dialect, logoDataUrl: input.logoDataUrl, colors: input.colors, links: cleanLinks(input.links) };
    const row = await this.db.aiBrandProfile.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
    return toProfile(row);
  }

  async prefill(tenantId: string): Promise<BrandPrefill | null> {
    const [tenant, booking, catalog, store, linktree] = await Promise.all([
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } }),
      this.db.bookingSettings.findUnique({ where: { tenantId }, select: { brandName: true, logoDataUrl: true, themeColor: true } }),
      this.db.catalogSettings.findUnique({ where: { tenantId }, select: { brandName: true, brandLogoDataUrl: true, themeColor: true } }),
      this.db.storeSettings.findUnique({ where: { tenantId }, select: { brandName: true, about: true, tagline: true, logoDataUrl: true, accentColor: true } }),
      this.db.linktreeSettings.findUnique({ where: { tenantId }, select: { displayName: true, bio: true } }),
    ]);
    if (!tenant) return null;
    const logo = [store?.logoDataUrl, booking?.logoDataUrl, catalog?.brandLogoDataUrl].find((l) => l && /^data:image\/(png|jpeg|webp);base64,/.test(l) && l.length <= BRAND_LIMITS.logoChars) ?? null;
    const colors = [...new Set([okColor(booking?.themeColor), okColor(catalog?.themeColor), okColor(store?.accentColor)].filter((c): c is string => Boolean(c)))].slice(0, BRAND_LIMITS.colors);
    const about = (store?.about || store?.tagline || linktree?.bio || "").trim().slice(0, BRAND_LIMITS.about);
    const links: BrandLinks = {};
    if (tenant.slug) {
      if (booking) links.booking = `${frontendBase()}/book/${tenant.slug}`;
      if (catalog) links.menu = `${frontendBase()}/menu/${tenant.slug}`;
      if (store) links.store = `${frontendBase()}/shop/${tenant.slug}`;
    }
    return { name: tenant.name, about, audience: "", keywords: "", tone: "friendly", dialect: "qatari", logoDataUrl: logo, colors, links };
  }

  async realPrices(tenantId: string): Promise<RealPrice[]> {
    const [tenant, menu, products, booking, live] = await Promise.all([
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { displayCurrency: true, displayRate: true } }),
      this.db.menuItem.findMany({ where: { tenantId, hidden: false, category: { isDemo: false } }, select: { name: true, price: true }, orderBy: { sortOrder: "asc" }, take: BRAND_LIMITS.prices }),
      this.db.storeProduct.findMany({ where: { tenantId, active: true, status: "PUBLISHED" }, select: { name: true, price: true }, orderBy: { sortOrder: "asc" }, take: BRAND_LIMITS.prices }),
      this.db.bookingSettings.findUnique({ where: { tenantId }, select: { servicePrices: true } }),
      getRates(),
    ]);
    const { currency: cur, rates } = moneyOf(tenant ?? { displayCurrency: "USD" }, live);
    const out: RealPrice[] = [];
    const add = (name: string, usd: unknown, source: RealPrice["source"]) => {
      const n = Number(usd);
      if (name && Number.isFinite(n) && n > 0) out.push({ name: name.slice(0, 80), price: formatUsdAs(n, cur, rates), source });
    };
    const svc = booking?.servicePrices && typeof booking.servicePrices === "object" ? (booking.servicePrices as Record<string, unknown>) : {};
    for (const [name, usd] of Object.entries(svc)) add(name, usd, "booking");
    for (const m of menu) add(m.name, m.price, "menu");
    for (const p of products) add(p.name, p.price, "store");
    return out.slice(0, BRAND_LIMITS.prices);
  }
}
