import { describe, expect, it } from "vitest";
import { deliveryFacts, optionFacts, priceText, rankProducts, searchWords, type RankItem } from "../modules/store/store-agent.logic";
import { normalizeSearch, type ResolvedAttr, type VariationRow } from "../modules/store/store-catalog.logic";
import { buildAgentPrompt } from "../modules/ai/agent.prompts";
import { customerWords, type AgentStoreInfo } from "../modules/ai/agent-types";
import { suggestFacts } from "../modules/whatsapp/reply-suggest.service";

const money = (n: number) => `QAR ${n.toFixed(2)}`;
const now = new Date("2026-12-16T10:00:00Z");
const item = (id: string, name: string, extra = "", over: Partial<RankItem> = {}): RankItem => ({ id, name, searchText: normalizeSearch(`${name} ${extra}`), featured: false, soldCount: 0, soldOut: false, ...over });
const opt = (label: string, labelAr: string | null = null) => ({ id: label, label, labelAr, color: null, termId: null, hasImage: false });
const attr = (key: string, name: string, options: ReturnType<typeof opt>[]): ResolvedAttr => ({ key, attributeId: null, name, display: "button", visible: true, forVariations: true, options });
const v = (attrs: Record<string, string>, stock: number | null, price: number | null = null, enabled = true): VariationRow => ({ id: JSON.stringify(attrs), attrs, price, salePrice: null, saleStart: null, saleEnd: null, sku: null, stock, photoId: null, enabled, sortOrder: 0 });
const product = { price: 100, salePrice: null, saleStart: null, saleEnd: null, stock: null, backorders: false };

describe("store products for the WhatsApp assistant", () => {
  it("puts what the customer asked about first, in Arabic too", () => {
    const items = [item("1", "Running shoe"), item("2", "عباية سادة", "أسود"), item("3", "Perfume", "", { featured: true })];
    expect(rankProducts(items, "بكم العباية؟", "")[0].id).toBe("2");
    expect(rankProducts(items, "do you have shoes or a shoe?", "")[0].id).toBe("1");
    // سؤال تكميلي: نفس المنتج اللي كان بيتكلم عنه
    expect(rankProducts(items, "available?", "the running shoe please")[0].id).toBe("1");
    // مفيش تطابق = المميز الأول
    expect(rankProducts(items, "hello", "")[0].id).toBe("3");
    expect(searchWords("والعباية")).toContain("عبايه");
  });

  it("separates available and sold-out sizes, and shows a price only when it differs", () => {
    const attrs = [attr("c", "Color", [opt("Black", "أسود"), opt("White")]), attr("s", "Size", [opt("S"), opt("M")])];
    const rows = [v({ c: "Black", s: "S" }, 2), v({ c: "Black", s: "M" }, 0), v({ c: "White", s: "S" }, null), v({ c: "White", s: "M" }, 5, null, false)];
    expect(optionFacts(attrs, product, rows, now, money)).toEqual({ available: ["Color Black / أسود → Size: S", "Color White → Size: S"], soldOut: ["Black / أسود + M"] });
    const priced = optionFacts([attrs[1]], product, [v({ s: "S" }, 1), v({ s: "M" }, 1, 120)], now, money);
    expect(priced.available).toEqual(["Size: S (QAR 100.00), M (QAR 120.00)"]);
  });

  it("writes prices and delivery like the shop", () => {
    expect(priceText({ minPrice: 80, maxPrice: 80, minRegular: 100, onSale: true }, money)).toBe("QAR 80.00 (on sale now, was QAR 100.00)");
    expect(priceText({ minPrice: 80, maxPrice: 90, minRegular: 80, onSale: false }, money)).toBe("QAR 80.00 – QAR 90.00");
    const base = { enabled: true, estimate: null, freeOver: null };
    const lines = deliveryFacts(
      [
        { ...base, id: "a", type: "LOCAL", label: "Delivery", freeOver: 200, fee: 0, areas: [{ name: "Doha", fee: 15, freeOver: null }] },
        { ...base, id: "b", type: "PICKUP", label: "Pickup", address: "Al Sadd" },
        { ...base, id: "c", type: "FLAT", label: "Old", enabled: false, fee: 5, countries: [] },
      ],
      money
    );
    expect(lines).toEqual(["Delivery to these areas only: Doha QAR 15.00, free over QAR 200.00", "Pickup: free pickup from Al Sadd"]);
  });

  it("reaches the prompt and the reply suggestions", () => {
    const store: AgentStoreInfo = {
      url: "https://x.test/shop/a",
      total: 2,
      products: [{ name: "Abaya", price: "QAR 100.00", category: "Women", soldOut: false, available: ["Size: 52"], unavailable: ["54"], description: "", link: "https://x.test/shop/a/p/abaya" }],
      others: ["Scarf (QAR 20.00)"],
      categories: ["Women"],
      delivery: ["Delivery: QAR 15.00"],
    };
    const business = { name: "A", industry: "RETAIL", currency: "QAR", knowledge: "", menu: [], services: [], bookingHours: null, links: { booking: null, menu: null, links: null }, dialect: "auto" as const, booking: null, store };
    const prompt = buildAgentPrompt({ business, history: [], message: "x", customerName: null });
    for (const part of ["Abaya — QAR 100.00 [Women] — available: Size: 52 — sold out options: 54 — https://x.test/shop/a/p/abaya", "Scarf (QAR 20.00)", "Delivery: QAR 15.00"]) expect(prompt).toContain(part);
    expect(prompt).not.toContain("has not added any details");
    expect(suggestFacts(business)).toContain("/p/abaya");
    expect(customerWords([{ from: "business", text: "hi" }, { from: "customer", text: "abaya" }])).toBe("abaya");
  });
});
