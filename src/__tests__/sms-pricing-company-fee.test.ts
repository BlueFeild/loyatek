import { describe, expect, it } from "vitest";
import { SmsRates, readSmsRateOverrides, smsCountryForPhone } from "../modules/sms/sms-rates";
import { companyFeeDue, nextCompanyFeeEnd } from "../modules/checkout/company-fee";
import { DEFAULT_PRICING, extraCompanyDiscountPct, extraCompanyQuote } from "../modules/checkout/pricing";
import { ALL_MODULES } from "../utils/modules";

const DAY = 86_400_000;
const now = new Date("2026-12-13T10:00:00Z");
const inDays = (n: number) => new Date(now.getTime() + n * DAY);

describe("SMS pricing = provider cost + margin", () => {
  const r = new SmsRates();
  it("Qatar: cost 0.2634 + 30% = 0.3424", () => {
    expect(r.cost("QA")).toBe(0.2634);
    expect(r.sell("QA")).toBeCloseTo(0.3424, 4);
    expect(r.packPrice(100, "QA")).toBe(34.24);
  });
  it("super admin overrides cost and margin for one country", () => {
    const o = new SmsRates({ QA: { costUsd: 0.1, marginPct: 50 }, EG: { marginPct: 10 } }, 30);
    expect(o.sell("QA")).toBe(0.15);
    expect(o.sell("EG")).toBeCloseTo(0.4355, 4);
    expect(o.sell("SA")).toBeCloseTo(0.2534, 4);
  });
  it("broken stored values are ignored", () => {
    expect(readSmsRateOverrides({ QA: { costUsd: -1 } })).toEqual({});
    expect(readSmsRateOverrides(null)).toEqual({});
  });
  it("finds the country from the number", () => {
    expect(smsCountryForPhone("+974 5555 1234")).toBe("QA");
    expect(smsCountryForPhone("201001234567")).toBe("EG");
    expect(smsCountryForPhone("12425551234")).toBe("BS"); // 1242 قبل 1
    expect(smsCountryForPhone("12125551234")).toBe("US");
    expect(smsCountryForPhone("999")).toBe("OTHER");
  });
  it("never sells below cost: every home/destination pair", () => {
    for (const home of r.countries()) for (const dest of r.countries()) expect(r.units(home, dest) * r.sell(home)).toBeGreaterThan(r.cost(dest));
    expect(r.units("QA", "QA")).toBe(1);
    expect(r.units("QA", "EG")).toBe(2);
    expect(r.units("QA", "AE")).toBe(1);
    expect(r.units("US", "QA")).toBeGreaterThan(20);
  });
});

describe("extra company price", () => {
  it("one service, several, all services (20% off the services, not the fee)", () => {
    expect(extraCompanyQuote(["booking"], "monthly")).toMatchObject({ fee: 19, services: 39, discount: 0, total: 58 });
    expect(extraCompanyDiscountPct(["booking", "sms"])).toBe(0);
    const all = [...ALL_MODULES];
    const sum = all.reduce((s, m) => s + DEFAULT_PRICING.modulePrices[m], 0);
    const q = extraCompanyQuote(all, "monthly");
    expect(q.discountPct).toBe(20);
    expect(q.total).toBeCloseTo(19 + sum * 0.8, 2);
    expect(extraCompanyQuote(["booking", "sms"], "monthly", { ...DEFAULT_PRICING, extraCompanyMultiPct: 10 }).total).toBeCloseTo(19 + 58 * 0.9, 2);
  });
});

describe("company fee with every renewal", () => {
  const t = { isExtraCompany: true, isPlatformOwner: false, companyFeePaidUntil: inDays(3), moduleExpirations: { booking: inDays(3).toISOString(), sms: inDays(3).toISOString() } };
  it("renewal pays the fee", () => expect(companyFeeDue(t, ["booking"], "monthly", now)).toBe(true));
  it("second service renewed in a separate order doesn't pay it again", () => {
    const after = { ...t, companyFeePaidUntil: nextCompanyFeeEnd(t.companyFeePaidUntil, "monthly", now), moduleExpirations: { ...t.moduleExpirations, booking: inDays(34).toISOString() } };
    expect(companyFeeDue(after, ["sms"], "monthly", now)).toBe(false);
    expect(companyFeeDue(after, ["booking"], "monthly", now)).toBe(true);
  });
  it("adding a service in the middle of a paid month is free of the fee", () => {
    expect(companyFeeDue({ ...t, companyFeePaidUntil: inDays(20) }, ["store"], "monthly", now)).toBe(false);
    expect(companyFeeDue({ ...t, companyFeePaidUntil: inDays(20) }, ["store"], "yearly", now)).toBe(true);
  });
  it("main and free companies never pay it; an ended one always does", () => {
    expect(companyFeeDue({ ...t, isExtraCompany: false }, ["booking"], "monthly", now)).toBe(false);
    expect(companyFeeDue({ ...t, isPlatformOwner: true }, ["booking"], "monthly", now)).toBe(false);
    expect(companyFeeDue({ ...t, companyFeePaidUntil: inDays(-1) }, ["store"], "monthly", now)).toBe(true);
  });
});
