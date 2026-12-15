import { formatUsdAs, getRates, isCurrencyCode } from "../../utils/money";
import { isModuleLive } from "../../utils/platform-config";
import type { AgentShop, AgentStoreInfo } from "../ai/agent-types";
import { listedInShop, normalizeSearch, priceSummary, readAttrs, resolveAttrs, sellsAsVariable } from "./store-catalog.logic";
import { AGENT_STORE_LIMITS, deliveryFacts, optionFacts, priceText, rankProducts } from "./store-agent.logic";
import { readShippingMethods } from "./shipping/shipping.logic";
import { cardInput, deliveryConfig } from "./store.service";
import type { StoreRepository } from "./store.repository";
import type { StoreCatalogRepository } from "./store-catalog.repository";
import { StoreCatalogService } from "./store-catalog.service";

const clip = (s: string | null | undefined, n: number) => (s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

// منتجات المتجر لمساعد الواتساب: المنشور بس، ولو المتجر مفتوح فعلًا للعملاء (نفس شرط الصفحة العامة)
export class StoreAgentService implements AgentShop {
  private readonly catalog: StoreCatalogService;
  constructor(
    private readonly repo: StoreRepository,
    private readonly catalogRepo: StoreCatalogRepository
  ) {
    this.catalog = new StoreCatalogService(catalogRepo);
  }

  async info(tenantId: string, message: string, earlier: string, now: Date): Promise<AgentStoreInfo | null> {
    const tenant = await this.repo.tenantForShop(tenantId);
    if (!tenant?.slug || !(await isModuleLive(tenant, "store"))) return null;
    const products = (await this.repo.products(tenantId, ["PUBLISHED"])).filter(listedInShop);
    if (!products.length) return null;
    const [globals, categories, tags, settings, rates] = await Promise.all([
      this.catalog.globals(tenantId),
      this.catalogRepo.categories(tenantId),
      this.catalogRepo.tags(tenantId),
      this.repo.settings(tenantId),
      getRates(),
    ]);
    const currency = isCurrencyCode(tenant.displayCurrency) ? tenant.displayCurrency : "USD";
    const money = (usd: number) => formatUsdAs(usd, currency, rates);
    const base = (process.env.FRONTEND_BASE_URL || "https://digital.blue-field.co").replace(/\/+$/, "");
    const shopUrl = `${base}/shop/${tenant.slug}`;
    const catName = new Map(categories.map((c) => [c.id, c.name]));
    const tagName = new Map(tags.map((t) => [t.id, t.name]));

    const items = products.map((p) => {
      const resolved = resolveAttrs(readAttrs(p.attributes), globals);
      const summary = priceSummary(cardInput(p), now);
      const words = [
        p.name,
        p.sku ?? "",
        ...p.categoryIds.map((c) => catName.get(c) ?? ""),
        ...p.tagIds.map((t) => tagName.get(t) ?? ""),
        ...resolved.flatMap((a) => a.options.flatMap((o) => [o.label, o.labelAr ?? ""])),
        clip(p.shortDescription, 300),
      ];
      return { id: p.id, name: p.name, searchText: normalizeSearch(words.join(" ")), featured: p.featured, soldCount: p.soldCount, soldOut: summary.soldOut, p, resolved, summary };
    });
    const ranked = rankProducts(items, message, earlier);
    const top = ranked.slice(0, AGENT_STORE_LIMITS.detailed).map(({ p, resolved, summary }) => {
      const card = cardInput(p);
      const opts = sellsAsVariable(p) ? optionFacts(resolved, card, card.variations, now, money) : { available: [], soldOut: [] };
      // خصائص للعرض بس (الخامة مثلًا)
      const info = resolved.filter((a) => a.visible && !a.forVariations).map((a) => `${a.name}: ${a.options.map((o) => o.label).join(", ")}`);
      return {
        name: p.name,
        price: priceText(summary, money),
        category: p.categoryIds.map((c) => catName.get(c)).find(Boolean) ?? "",
        soldOut: summary.soldOut,
        available: opts.available.slice(0, AGENT_STORE_LIMITS.optionLines),
        unavailable: summary.soldOut ? [] : opts.soldOut.slice(0, AGENT_STORE_LIMITS.soldOutOptions),
        description: [clip(p.shortDescription || p.description, 160), ...info].filter(Boolean).join(". ").slice(0, 260),
        link: `${shopUrl}/p/${encodeURIComponent(p.slug || p.id)}`,
      };
    });
    const rest = ranked.slice(AGENT_STORE_LIMITS.detailed, AGENT_STORE_LIMITS.detailed + AGENT_STORE_LIMITS.names);
    const { methods } = readShippingMethods(settings.shippingMethods, deliveryConfig(settings), settings.pickupAddress);
    return {
      url: shopUrl,
      total: products.length,
      products: top,
      others: rest.map((r) => `${r.name} (${priceText(r.summary, money)}${r.summary.soldOut ? ", sold out" : ""})`),
      categories: categories.map((c) => c.name).slice(0, AGENT_STORE_LIMITS.categories),
      delivery: deliveryFacts(methods, money),
    };
  }
}
