import { describe, expect, it } from "vitest";
import {
  ATTRIBUTE_PRESETS,
  filterAndSort,
  listedInShop,
  missingPresetValues,
  openableInShop,
  priceSummary,
  sellsAsVariable,
  type ListItem,
} from "../modules/store/store-catalog.logic";
import { priceLines, type ProductForPricing } from "../modules/store/store-pricing.logic";

// "خلصان" بيظهر بس لما المخزون فعلًا صفر - والمنتج الظاهر لازم يظهر في المتجر
const NOW = new Date("2026-12-10T12:00:00Z");
const base = { id: "p1", price: 50, salePrice: null, saleStart: null, saleEnd: null, backorders: false };

describe("store: sold out only when stock is really 0", () => {
  it("simple product: empty stock = unlimited, 0 = sold out, backorders never sold out", () => {
    expect(priceSummary({ ...base, type: "simple", stock: null, variations: [] }, NOW).soldOut).toBe(false);
    expect(priceSummary({ ...base, type: "simple", stock: 3, variations: [] }, NOW).soldOut).toBe(false);
    expect(priceSummary({ ...base, type: "simple", stock: 0, variations: [] }, NOW).soldOut).toBe(true);
    expect(priceSummary({ ...base, type: "simple", stock: 0, backorders: true, variations: [] }, NOW).soldOut).toBe(false);
  });
  it("product with choices but no choices made yet = sold like a normal product (the bug: always 'Sold out')", () => {
    const jacket = { ...base, type: "variable", stock: null, variations: [] };
    expect(sellsAsVariable(jacket)).toBe(false);
    expect(priceSummary(jacket, NOW).soldOut).toBe(false);
    expect(priceSummary({ ...jacket, stock: 0 }, NOW).soldOut).toBe(true);
  });
  it("choices with empty stock (no shared stock) = unlimited; all at 0 = sold out", () => {
    const v = (id: string, stock: number | null) => ({ id, attrs: {}, price: null, salePrice: null, saleStart: null, saleEnd: null, sku: null, stock, photoId: null, enabled: true, sortOrder: 0 });
    const p = { ...base, type: "variable", stock: null };
    expect(priceSummary({ ...p, variations: [v("a", null), v("b", null)] }, NOW).soldOut).toBe(false);
    expect(priceSummary({ ...p, variations: [v("a", 0), v("b", null)] }, NOW).soldOut).toBe(false);
    expect(priceSummary({ ...p, variations: [v("a", 0), v("b", 0)] }, NOW).soldOut).toBe(true);
    // مخزون مشترك صفر والاختيارات من غير مخزون خاص = خلصان
    expect(priceSummary({ ...p, stock: 0, variations: [v("a", null)] }, NOW).soldOut).toBe(true);
  });
  it("a variable product with no choices can be ordered as one item", () => {
    const jacket: ProductForPricing = {
      ...base, id: "11111111-1111-4111-8111-111111111111", name: "Jacket", type: "variable", sku: null, stock: null, active: true,
      categoryIds: [], coverPhotoId: null, purchaseNote: null, attrs: [], variations: [],
    };
    const r = priceLines([{ productId: jacket.id, qty: 2 }], [jacket], NOW);
    expect(r.subtotal).toBe(100);
    expect(r.lines[0].variationId).toBeNull();
  });
});

describe("store: public visibility", () => {
  it("published = listed + opens; hidden = opens by link only; draft = neither", () => {
    expect(listedInShop({ status: "PUBLISHED" })).toBe(true);
    expect(openableInShop({ status: "PUBLISHED" })).toBe(true);
    expect(listedInShop({ status: "HIDDEN" })).toBe(false);
    expect(openableInShop({ status: "HIDDEN" })).toBe(true);
    expect(listedInShop({ status: "DRAFT" })).toBe(false);
    expect(openableInShop({ status: "DRAFT" })).toBe(false);
  });
  it("no filters = every listed product shows, even sold out (sold out goes last)", () => {
    const item = (id: string, soldOut: boolean): ListItem => ({
      id, name: id, sku: null, categoryIds: [], tagIds: [], termIds: [], featured: false, sortOrder: 0, createdAt: NOW, soldCount: 0, searchText: id,
      summary: { minPrice: 10, maxPrice: 10, minRegular: 10, maxRegular: 10, onSale: false, soldOut, stockLeft: null, maxDiscountPct: 0 },
    });
    const out = filterAndSort([item("a", true), item("b", false)], { sort: "featured", min: null, max: null });
    expect(out.map((x) => x.id)).toEqual(["b", "a"]);
    // max = 0 بتاع الـ placeholder مايتبعتش؛ ولو اتبعت فعلًا بيفلتر - مش افتراضي
    expect(filterAndSort([item("b", false)], { sort: "featured", max: 0 })).toHaveLength(0);
  });
});

describe("store: ready-made attributes", () => {
  it("size preset has XS–3XL, colours have swatches, only missing values are added", () => {
    expect(ATTRIBUTE_PRESETS.size.values.map((v) => v.name)).toEqual(["XS", "S", "M", "L", "XL", "XXL", "3XL"]);
    expect(ATTRIBUTE_PRESETS.shoe.values[0].name).toBe("36");
    expect(ATTRIBUTE_PRESETS.shoe.values.at(-1)!.name).toBe("46");
    expect(ATTRIBUTE_PRESETS.color.values.every((v) => /^#[0-9a-f]{6}$/i.test(v.color))).toBe(true);
    expect(missingPresetValues("size", ["m", "S"]).map((v) => v.name)).toEqual(["XS", "L", "XL", "XXL", "3XL"]);
  });
});
