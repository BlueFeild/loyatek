import { describe, expect, it } from "vitest";
import { ATTRIBUTE_PRESETS, arabicName, type ResolvedAttr } from "../modules/store/store-catalog.logic";
import { codeOf, missingSkus, sizeGuideInput, skuBase, stockGridInput } from "../modules/store/store-sizes.logic";

const attr = (key: string, display: string, options: [string, string | null][]): ResolvedAttr => ({
  key, attributeId: null, name: key, display, visible: true, forVariations: true,
  options: options.map(([label, code]) => ({ id: `${key}-${label}`, label, code, color: null, termId: null, hasImage: false })),
});
const size = attr("size", "button", [["S", null], ["M", null]]);
const color = attr("color", "color", [["Black", "BLK"], ["بنفسجي", null]]);

describe("store sizes & colours", () => {
  it("has the client's size templates", () => {
    expect(ATTRIBUTE_PRESETS.abaya.values.map((v) => v.name)).toEqual(["52", "54", "56", "58", "60"]);
    expect(ATTRIBUTE_PRESETS.kids.values.map((v) => v.name)).toEqual(["2Y", "3Y", "4Y", "5Y", "6Y", "7Y", "8Y", "9Y"]);
    expect(new Set(ATTRIBUTE_PRESETS.color.values.map((v) => v.code)).size).toBe(ATTRIBUTE_PRESETS.color.values.length);
  });
  it("knows Arabic names of ready values, the merchant's own name wins", () => {
    expect(arabicName("black", null)).toBe("أسود");
    expect(arabicName("Black", "أسود ملكي")).toBe("أسود ملكي");
    expect(arabicName("Sand", null)).toBeNull();
  });
  it("makes short codes", () => {
    expect(codeOf("Royal Purple", null, 0)).toBe("ROY");
    expect(codeOf("XXL", null, 0)).toBe("XXL");
    expect(codeOf("كحلي", null, 1)).toBe("02");
    expect(codeOf("Navy", "nvy", 1)).toBe("NVY");
  });
  it("fills only empty SKUs: colour then size, never two the same", () => {
    const rows = missingSkus("ABY", [size, color], [
      { id: "1", attrs: { size: "size-S", color: "color-Black" }, sku: null },
      { id: "2", attrs: { size: "size-M", color: "color-Black" }, sku: "ABY-02-S" },
      { id: "3", attrs: { size: "size-S", color: "color-بنفسجي" }, sku: null },
      { id: "4", attrs: { size: "gone", color: "color-Black" }, sku: null },
    ]);
    expect(rows).toEqual([{ id: "1", sku: "ABY-BLK-S" }, { id: "3", sku: "ABY-02-S-2" }]);
  });
  it("uses the product code, then the link name, then the id", () => {
    expect(skuBase({ id: "abcdef12", sku: "AB-1", slug: "x" })).toBe("AB-1");
    expect(skuBase({ id: "abcdef12", sku: null, slug: "linen-dress" })).toBe("LINEN-DRESS");
    expect(skuBase({ id: "abcdef12", sku: null, slug: "عباية" })).toBe("PABCDE");
  });
  it("checks the size guide shape and the stock numbers", () => {
    const g = { name: "Abayas", unit: "cm", columns: [{ name: "Length" }], rows: [{ size: "52", values: ["132"] }] };
    expect(sizeGuideInput.safeParse(g).success).toBe(true);
    expect(sizeGuideInput.safeParse({ ...g, rows: [{ size: "52", values: [] }] }).success).toBe(false);
    expect(sizeGuideInput.safeParse({ ...g, rows: [] }).success).toBe(false);
    expect(stockGridInput.safeParse({ items: [{ id: "x", stock: 1, was: null }] }).success).toBe(false);
  });
});
