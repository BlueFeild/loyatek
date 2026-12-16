import { describe, expect, it } from "vitest";
import { applyTicketTypeChanges, catalogFromTypes, gaSeatId, pickGaSeats, quantitiesProblem, readTicketTypes, remainingByType, ticketsSummary, ticketTypesSchema, type TicketType } from "./seat-catalog";
import { priceOrder, promoAppliesTo, type PromoRule } from "./seat-pricing";

const types: TicketType[] = [
  { id: "vip", name: "VIP", priceUsd: 50, quantity: 3, maxPerOrder: 2 },
  { id: "gen", name: "General", priceUsd: 10, quantity: 100 },
];
const now = new Date("2026-12-03T10:00:00Z");

describe("general admission tickets", () => {
  it("validates ticket types", () => {
    expect(ticketTypesSchema.safeParse(types).success).toBe(true);
    expect(ticketTypesSchema.safeParse([]).success).toBe(false);
    expect(ticketTypesSchema.safeParse([types[0], { ...types[1], id: "vip" }]).success).toBe(false);
    expect(readTicketTypes("bad")).toEqual([]);
  });

  it("checks quantities against what's left, per-type max and order max", () => {
    const left = remainingByType(types, [gaSeatId("vip", 1), gaSeatId("vip", 2)]);
    expect(left.get("vip")).toBe(1);
    expect(quantitiesProblem(types, { vip: 1, gen: 2 }, left, { maxPerOrder: 10, now })).toBeNull();
    expect(quantitiesProblem(types, { vip: 2 }, left, { maxPerOrder: 10, now })).toMatch(/Only 1/);
    expect(quantitiesProblem(types, { gen: 11 }, left, { maxPerOrder: 10, now })).toMatch(/up to 10/);
    expect(quantitiesProblem(types, {}, left, { maxPerOrder: 10, now })).toMatch(/at least one/);
    expect(quantitiesProblem(types, { nope: 1 }, left, { maxPerOrder: 10, now })).toMatch(/doesn't exist/);
    const ended = [{ ...types[1], salesEndAt: "2026-12-01T00:00:00Z" }];
    expect(quantitiesProblem(ended, { gen: 1 }, remainingByType(ended, []), { maxPerOrder: 10, now })).toMatch(/ended/);
    expect(quantitiesProblem(ended, { gen: 1 }, remainingByType(ended, []), { maxPerOrder: 10, now, ignoreSalesEnd: true })).toBeNull();
  });

  it("picks only free ticket numbers and never more than exist", () => {
    const taken = new Set([gaSeatId("vip", 1), gaSeatId("vip", 3)]);
    expect(pickGaSeats(types, { vip: 1 }, taken)).toEqual([gaSeatId("vip", 2)]);
    expect(pickGaSeats(types, { vip: 2 }, taken)).toBeNull();
    const ids = pickGaSeats(types, { gen: 5 }, new Set())!;
    expect(new Set(ids).size).toBe(5);
  });

  it("prices tickets server-side with early bird and promo per type", () => {
    const cat = catalogFromTypes(types);
    const ids = [gaSeatId("vip", 1), gaSeatId("gen", 1), gaSeatId("gen", 2)];
    expect(priceOrder(cat, ids, { now }).amount).toBe(70);
    const promo: PromoRule = { id: "p", code: "X", kind: "PERCENT", value: 50, maxUses: null, usedCount: 0, startsAt: null, endsAt: null, eventId: null, tierIds: ["vip"], active: true };
    const r = priceOrder(cat, ids, { earlyBird: { pct: 10, endsAt: new Date("2027-01-01") }, promo, now });
    expect(r.subtotal).toBe(70);
    expect(r.amount).toBe(63 - 22.5);
    expect(promoAppliesTo(cat, [gaSeatId("gen", 1)], promo)).toBe(false);
    // التاجر قلّل العدد بعد ما التذكرة رقم 9 اتباعت (PRD-R-02): بتفضل من نوعها وتتحسب عادي، ونوع مش موجود لسه مرفوض
    expect(priceOrder(cat, [gaSeatId("vip", 9)], { now }).amount).toBe(priceOrder(cat, [gaSeatId("vip", 1)], { now }).amount);
    expect(() => priceOrder(cat, [gaSeatId("nope", 1)], { now })).toThrow();
    expect(ticketsSummary(cat, ids)).toEqual(["VIP ×1", "General ×2"]);
  });

  it("doesn't let the merchant remove a sold type or go below sold", () => {
    const sold = new Map([["vip", 2]]);
    expect(() => applyTicketTypeChanges(types, [types[1]], sold)).toThrow(/can't remove/);
    expect(() => applyTicketTypeChanges(types, [{ ...types[0], quantity: 1 }, types[1]], sold)).toThrow(/less than/);
    expect(applyTicketTypeChanges(types, [{ ...types[0], quantity: 5, priceUsd: 60 }, types[1]], sold)[0].quantity).toBe(5);
  });
});
