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
