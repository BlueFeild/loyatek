import { describe, expect, it } from "vitest";
import { basePrice, cateringSchema, pickAddons, pickTier, readCatering, tierLabel } from "../modules/catalog/catering";
import { imageTypeOf } from "../modules/catering/photo-from-url";

const cart = {
  serviceType: "live_station", pricing: "tiers", unit: "cups", minPeople: 1,
  tiers: [{ id: "a", qty: 50, price: 233 }, { id: "b", qty: 100, price: 412, popular: true, note: "Most asked" }],
  addons: [{ id: "x", name: "Extra barista", price: 82 }],
};

describe("catering tiers and add-ons", () => {
  it("reads tiers, labels them and uses the lowest price as the base", () => {
    const c = readCatering(cart)!;
    expect(basePrice(c, 9)).toBe(233);
    expect(tierLabel(c, pickTier("Cart", c, "b").qty)).toBe("100 cups");
    expect(() => pickTier("Cart", c, undefined)).toThrow(/sizes of Cart/);
    expect(() => pickTier("Cart", c, "zzz")).toThrow();
  });
  it("counts an add-on once and refuses unknown ones", () => {
    const c = readCatering(cart)!;
    expect(pickAddons("Cart", c, ["x", "x"])).toHaveLength(1);
    expect(pickAddons("Cart", c, undefined)).toEqual([]);
    expect(() => pickAddons("Cart", c, ["nope"])).toThrow();
  });
  it("refuses empty tiers, repeated quantities and negative prices", () => {
    expect(cateringSchema.safeParse({ ...cart, tiers: [] }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...cart, tiers: [{ id: "a", qty: 50, price: 1 }, { id: "b", qty: 50, price: 2 }] }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...cart, addons: [{ id: "x", name: "A", price: -5 }] }).success).toBe(false);
  });
  it("keeps old packages working", () => {
    const old = readCatering({ serviceType: "open_buffet", pricing: "per_person", minPeople: 20 })!;
    expect(old.tiers).toEqual([]);
    expect(old.unit).toBe("guests");
    expect(basePrice(old, 45)).toBe(45);
  });
  it("knows a photo by its content", () => {
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageTypeOf(Buffer.from("<html>not a photo</html>"))).toBeNull();
  });
});
