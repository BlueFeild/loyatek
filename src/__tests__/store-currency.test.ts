import { describe, expect, it } from "vitest";
import { scaleMoneyJson } from "../modules/store/store-currency.service";

describe("store currency: keep the same numbers", () => {
  it("scales only money inside delivery areas and shipping methods", () => {
    const src = [{ id: "a", type: "CARRIER", markupPct: 10, handlingFee: 5, freeOver: null, minOrder: 200, zones: [{ name: "Doha", fee: 20, freeOver: 100 }] }];
    const out = scaleMoneyJson(src, 1 / 3.64) as typeof src;
    expect(out[0].markupPct).toBe(10);
    expect(out[0].freeOver).toBeNull();
    expect(out[0].zones[0].name).toBe("Doha");
    expect((out[0].zones[0].fee * 3.64).toFixed(2)).toBe("20.00");
    expect((out[0].minOrder * 3.64).toFixed(2)).toBe("200.00");
    expect((out[0].handlingFee * 3.64).toFixed(2)).toBe("5.00");
  });
});
