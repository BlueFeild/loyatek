import { describe, expect, it } from "vitest";
import { chargeFor } from "../modules/payment-settings/payment-methods";
import { formatUsdAs, moneyOf, payableAmount, rateFor, tenantRates, toUsd, type Rates } from "../utils/money";

const live = (egp: number): Rates => ({ USD: 1, QAR: 3.64, EGP: egp, KWD: 0.3075, EUR: 0.92 });
const egypt = { displayCurrency: "EGP", displayRate: "50.25" };

describe("a company's prices don't follow the exchange rate", () => {
  it("keeps every typed price exactly, whatever the pound does", () => {
    for (const price of [1, 49.99, 350, 500, 1234.5, 25000]) {
      const usd = toUsd(price, "EGP", tenantRates(egypt, live(50.25)));
      for (const today of [44, 48.7, 50.25, 61]) expect(payableAmount(usd, "EGP", tenantRates(egypt, live(today)))).toBe(price);
    }
  });
  it("still charges another currency at today's rate", () => {
    const usd = toUsd(500, "EGP", tenantRates(egypt, live(50.25)));
    const money = moneyOf(egypt, live(48));
    // 500 جنيه بسعر النهارده 48 = 10.4167 دولار = 37.92 ريال
    expect(chargeFor({ currency: "QAR" }, usd, money)).toEqual({ amount: 37.92, currency: "QAR" });
    expect(chargeFor({ currency: "USD" }, usd, money)).toEqual({ amount: 10.42, currency: "USD" });
    expect(chargeFor(null, usd, money)).toEqual({ amount: 500, currency: "EGP" });
  });
  it("changes nothing for a company in dollars or without a fixed rate", () => {
    const now = live(48);
    expect(tenantRates({ displayCurrency: "USD", displayRate: null }, now)).toBe(now);
    expect(tenantRates({ displayCurrency: "EGP" }, now)).toBe(now);
    expect(formatUsdAs(10, "USD", now)).toBe("$10.00");
  });
  it("switching currency converts at today's rate and then stays fixed", () => {
    const usd = toUsd(500, "EGP", tenantRates(egypt, live(50.25)));
    // التحويل للريال: 500 جنيه بسعر النهارده، والسعر الجديد يثبت
    const next = { displayCurrency: "QAR", displayRate: rateFor("QAR", tenantRates(egypt, live(48))) };
    expect(payableAmount(usd, "QAR", tenantRates(next, live(48)))).toBe(37.92);
    expect(payableAmount(usd, "QAR", tenantRates(next, { ...live(60), QAR: 3.7 }))).toBe(37.92);
    const usdCompany = { displayCurrency: "USD", displayRate: rateFor("USD", tenantRates(egypt, live(48))) };
    expect(payableAmount(usd, "USD", tenantRates(usdCompany, live(70)))).toBe(10.42);
  });
});
