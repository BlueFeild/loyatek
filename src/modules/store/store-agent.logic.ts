import type { AgentStoreProduct } from "../ai/agent-types";
import { effectivePrice, isSoldOut, normalizeSearch, variationSale, type ResolvedAttr, type SaleFields, type StockProduct, type VariationRow } from "./store-catalog.logic";
import type { ShippingMethod } from "./shipping/shipping.logic";

// المتجر زي ما مساعد الواتساب بيشوفه (منطق نقي): أنهي منتجات تتبعت له، والمقاسات المتاحة، والتوصيل

// منتجات بتفاصيلها الكاملة + الباقي بالاسم والسعر بس (عشان الرد يفضل سريع ورخيص)
export const AGENT_STORE_LIMITS = { detailed: 30, names: 150, optionLines: 12, soldOutOptions: 12, areas: 30, categories: 40 };

type Money = (usd: number) => string;

// "العباية السودا" ← كلمات البحث من غير ال / و / ب / ل في الأول
export function searchWords(text: string): string[] {
  const words = normalizeSearch(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  const out = new Set<string>();
  for (const w of words) {
    out.add(w);
    const bare = w.replace(/^(?:و|ف)?(?:بال|كال|لل|ال)/, "");
    if (bare !== w && bare.length >= 3) out.add(bare);
  }
  return [...out];
}

export interface RankItem {
  id: string;
  name: string;
  searchText: string; // بعد normalizeSearch
  featured: boolean;
  soldCount: number;
  soldOut: boolean;
}

const hits = (words: string[], text: string, tokens: Set<string>) => words.reduce((n, w) => n + (w.length >= 3 ? (text.includes(w) ? 1 : 0) : tokens.has(w) ? 1 : 0), 0);

// الأقرب لكلام العميل الأول: الرسالة الجديدة أهم من اللي قبلها، والاسم أهم من باقي البيانات.
// مفيش تطابق (عربي وأسماء إنجليزي مثلًا) = المميز ثم الأكتر مبيعًا
export function rankProducts<T extends RankItem>(items: T[], message: string, earlier: string): T[] {
  const now = searchWords(message);
  const before = searchWords(earlier);
  const scored = items.map((it, i) => {
    const name = normalizeSearch(it.name);
    const nameTokens = new Set(name.split(" "));
    const tokens = new Set(it.searchText.split(" "));
    return { it, i, score: hits(now, name, nameTokens) * 6 + hits(now, it.searchText, tokens) * 3 + hits(before, name, nameTokens) * 2 + hits(before, it.searchText, tokens) };
  });
  return scored
    .sort((a, b) => b.score - a.score || Number(a.it.soldOut) - Number(b.it.soldOut) || Number(b.it.featured) - Number(a.it.featured) || b.it.soldCount - a.it.soldCount || a.i - b.i)
    .map((x) => x.it);
}

const bilingual = (o: { label: string; labelAr?: string | null }) => (o.labelAr && o.labelAr !== o.label ? `${o.label} / ${o.labelAr}` : o.label);

// المتاح والخلصان من اختيارات المنتج: "Color Black → Size: S, M". السعر بيتكتب جنب الاختيار لو بيختلف
export function optionFacts(resolved: ResolvedAttr[], product: SaleFields & StockProduct, variations: VariationRow[], now: Date, money: Money): { available: string[]; soldOut: string[] } {
  const attrs = resolved.filter((a) => a.forVariations);
  const last = attrs[attrs.length - 1];
  if (!last) return { available: [], soldOut: [] };
  const rows = variations
    .filter((v) => v.enabled)
    .flatMap((v) => {
      const picked = attrs.map((a) => a.options.find((o) => o.id === v.attrs[a.key]));
      if (picked.some((o) => !o)) return [];
      const labels = picked.map((o) => bilingual(o!));
      return [{ labels, price: effectivePrice(variationSale(product, v), now).price, soldOut: isSoldOut(product, v) }];
    });
  const samePrice = new Set(rows.map((r) => r.price)).size <= 1;
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    if (r.soldOut) continue;
    const key = r.labels.slice(0, -1).map((l, i) => `${attrs[i].name} ${l}`).join(", ");
    const value = r.labels[r.labels.length - 1] + (samePrice ? "" : ` (${money(r.price)})`);
    groups.set(key, [...(groups.get(key) ?? []), value]);
  }
  return {
    available: [...groups].map(([key, values]) => `${key ? `${key} → ` : ""}${last.name}: ${values.join(", ")}`),
    soldOut: rows.filter((r) => r.soldOut).map((r) => r.labels.join(" + ")),
  };
}

// السعر للعميل: "QAR 50.00" أو "QAR 40.00 – QAR 60.00" + السعر قبل التخفيض
export function priceText(s: { minPrice: number; maxPrice: number; minRegular: number; onSale: boolean }, money: Money): string {
  if (s.minPrice !== s.maxPrice) return `${money(s.minPrice)} – ${money(s.maxPrice)}${s.onSale ? " (some on sale now)" : ""}`;
  return `${money(s.minPrice)}${s.onSale && s.minRegular > s.minPrice ? ` (on sale now, was ${money(s.minRegular)})` : ""}`;
}

// طرق التوصيل الشغالة كجمل قصيرة (نفس اللي العميل بيشوفه في صفحة الدفع)
export function deliveryFacts(methods: ShippingMethod[], money: Money): string[] {
  const free = (over: number | null) => (over != null ? `, free over ${money(over)}` : "");
  const fee = (usd: number) => (usd > 0 ? money(usd) : "free");
  const where = (countries: string[]) => (countries.length ? ` (only to: ${countries.join(", ")})` : "");
  const out: string[] = [];
  for (const m of methods) {
    if (!m.enabled) continue;
    const eta = m.estimate ? ` — ${m.estimate}` : "";
    if (m.type === "PICKUP") out.push(`${m.label}: free pickup${m.address ? ` from ${m.address}` : ""}${eta}`);
    else if (m.type === "FREE") out.push(`${m.label}: free delivery${m.minOrder != null ? ` for orders over ${money(m.minOrder)}` : ""}${where(m.countries)}${eta}`);
    else if (m.type === "FLAT") out.push(`${m.label}: ${fee(m.fee)}${free(m.freeOver)}${where(m.countries)}${eta}`);
    else if (m.type === "CARRIER") out.push(`${m.label}: the price is calculated at checkout from the address${free(m.freeOver)}${where(m.countries)}${eta}`);
    else if (m.type === "LOCAL") {
      const areas = m.areas.slice(0, AGENT_STORE_LIMITS.areas).map((a) => `${a.name} ${fee(a.fee)}${free(a.freeOver ?? m.freeOver)}`);
      out.push(areas.length ? `${m.label} to these areas only: ${areas.join("; ")}${m.areas.length > areas.length ? "; more areas at checkout" : ""}${eta}` : `${m.label}: ${fee(m.fee)}${free(m.freeOver)}${eta}`);
    } else {
      const zones = m.zones.slice(0, AGENT_STORE_LIMITS.areas).map((z) => {
        const places = [...z.areas, ...z.cities, ...z.countries].slice(0, 15).join(", ");
        return `${z.name}${places ? ` [${places}]` : ""} ${fee(z.fee)}${free(z.freeOver ?? m.freeOver)}`;
      });
      out.push(`${m.label} by zone: ${zones.join("; ")}${eta}`);
    }
  }
  return out;
}

// سطر المنتج في تعليمات المساعد
export function productLine(p: AgentStoreProduct): string {
  const parts = [`${p.name} — ${p.price}${p.category ? ` [${p.category}]` : ""}`];
  if (p.soldOut) parts.push("SOLD OUT");
  if (p.available.length) parts.push(`available: ${p.available.join("; ")}`);
  if (p.unavailable.length) parts.push(`sold out options: ${p.unavailable.join("; ")}`);
  if (p.description) parts.push(p.description);
  parts.push(p.link);
  return parts.join(" — ");
}
