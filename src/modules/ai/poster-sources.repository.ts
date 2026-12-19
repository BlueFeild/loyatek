import { PrismaClient } from "@prisma/client";
import type { PosterItem, PosterSourceReader, PosterSources } from "./own-media";

const MAX_ITEMS = 300;

// الوصول لقاعدة البيانات بس: اللوجو + أصناف المنيو ومنتجات المتجر بأسعارها الحقيقية (للشركة دي بس)
export class PrismaPosterSourceReader implements PosterSourceReader {
  constructor(private readonly db: PrismaClient) {}

  async sources(tenantId: string): Promise<PosterSources> {
    const now = new Date();
    const [tenant, catalog, store, booking, website, wallet, menu, products] = await Promise.all([
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      this.db.catalogSettings.findUnique({ where: { tenantId }, select: { brandLogoDataUrl: true } }),
      this.db.storeSettings.findUnique({ where: { tenantId }, select: { logoDataUrl: true } }),
      this.db.bookingSettings.findUnique({ where: { tenantId }, select: { logoDataUrl: true } }),
      this.db.websiteSettings.findUnique({ where: { tenantId }, select: { logoDataUrl: true } }),
      this.db.walletSettings.findUnique({ where: { tenantId }, select: { logoDataUrl: true } }),
      this.db.menuItem.findMany({
        where: { tenantId, hidden: false, category: { isDemo: false } },
        select: { id: true, name: true, price: true, discountPct: true, discountEndsAt: true },
        orderBy: { name: "asc" },
        take: MAX_ITEMS,
      }),
      this.db.storeProduct.findMany({
        where: { tenantId },
        select: { id: true, name: true, price: true, salePrice: true, saleStart: true, saleEnd: true },
        orderBy: { name: "asc" },
        take: MAX_ITEMS,
      }),
    ]);

    const items: PosterItem[] = [];
    for (const m of menu) {
      const base = Number(m.price);
      const live = m.discountPct && (!m.discountEndsAt || m.discountEndsAt > now);
      items.push({ id: m.id, source: "menu", name: m.name, priceUsd: live ? round(base * (1 - m.discountPct! / 100)) : base, originalUsd: live ? base : null });
    }
    for (const p of products) {
      const base = Number(p.price);
      const onSale = p.salePrice != null && (!p.saleStart || p.saleStart <= now) && (!p.saleEnd || p.saleEnd > now) && Number(p.salePrice) < base;
      items.push({ id: p.id, source: "store", name: p.name, priceUsd: onSale ? Number(p.salePrice) : base, originalUsd: onSale ? base : null });
    }
    const logo = [catalog?.brandLogoDataUrl, store?.logoDataUrl, booking?.logoDataUrl, website?.logoDataUrl, wallet?.logoDataUrl].find((l) => typeof l === "string" && l.startsWith("data:image/")) ?? null;
    return { logoDataUrl: logo, brandName: tenant?.name ?? "", items };
  }
}

function round(n: number) {
  return Math.round(n * 1e6) / 1e6;
}
