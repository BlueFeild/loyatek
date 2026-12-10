import { describe, expect, it } from "vitest";
import { propertyMoney } from "../modules/properties/properties.service";
import { settingsSchema } from "../modules/properties/properties.schemas";

describe("property currency", () => {
  const company = { currency: "QAR", rates: { USD: 1, QAR: 3.64, EGP: 48.5 } };
  it("uses the currency chosen inside Properties", () => {
    expect(propertyMoney({ currency: "EGP" }, company)).toEqual({ currency: "EGP", rates: company.rates });
  });
  it("falls back to the company currency", () => {
    expect(propertyMoney({ currency: null }, company).currency).toBe("QAR");
    expect(propertyMoney({ currency: "XYZ" }, company).currency).toBe("QAR");
  });
  it("only accepts known currencies (or null)", () => {
    expect(settingsSchema.safeParse({ currency: "USD" }).success).toBe(true);
    expect(settingsSchema.safeParse({ currency: null }).success).toBe(true);
    expect(settingsSchema.safeParse({ currency: "XYZ" }).success).toBe(false);
  });
});

import { resolveListingPrice, toSummary, createListingSchema } from "../modules/properties/properties.schemas";

describe("per-property price currency", () => {
  const toUsd = (a: number, c: string) => a / ({ USD: 1, EGP: 48.5, QAR: 3.64 } as Record<string, number>)[c];
  it("keeps the typed amount + currency and stores USD for sorting", () => {
    const r = resolveListingPrice({ price: 4_850_000, priceCurrency: "EGP" }, null, toUsd);
    expect(r).toEqual({ price: 100000, priceCurrency: "EGP", priceAmount: 4_850_000 });
  });
  it("no currency = old behaviour (price is USD)", () => {
    expect(resolveListingPrice({ price: 500 }, null, toUsd)).toEqual({ price: 500, priceCurrency: null, priceAmount: null });
    expect(resolveListingPrice({ title: "x" } as never, null, toUsd)).toEqual({});
  });
  it("price on request keeps the currency", () => {
    expect(resolveListingPrice({ price: null, priceCurrency: "QAR" }, null, toUsd)).toEqual({ price: null, priceCurrency: "QAR", priceAmount: null });
  });
  it("changing only the currency reinterprets the stored amount", () => {
    const r = resolveListingPrice({ priceCurrency: "QAR" }, { price: 100000, priceCurrency: "EGP", priceAmount: 4_850_000 }, toUsd);
    expect(r.priceAmount).toBe(4_850_000);
    expect(r.priceCurrency).toBe("QAR");
  });
  it("summary shows the exact amount, hidden when prices are off", () => {
    const row = { id: "1", title: "t", purpose: "SALE", propertyType: "VILLA", status: "AVAILABLE", price: "100000", priceCurrency: "EGP", priceAmount: "4850000", rentPeriod: null, areaSqm: null, bedrooms: null, bathrooms: null, parking: null, furnished: null, location: null, featured: false, sortOrder: 0, views: 0, createdAt: new Date(), updatedAt: new Date(), photos: [] };
    expect(toSummary(row)).toMatchObject({ price: 100000, priceCurrency: "EGP", priceAmount: 4850000 });
    expect(toSummary(row, { hidePrice: true })).toMatchObject({ price: null, priceCurrency: null, priceAmount: null });
    expect(toSummary({ ...row, priceCurrency: null, priceAmount: null })).toMatchObject({ priceCurrency: null, priceAmount: null });
  });
  it("schema accepts known currencies only", () => {
    expect(createListingSchema.safeParse({ title: "a", price: 1, priceCurrency: "EGP" }).success).toBe(true);
    expect(createListingSchema.safeParse({ title: "a", price: 1, priceCurrency: "XYZ" }).success).toBe(false);
  });
});
