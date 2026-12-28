import { beforeAll, describe, expect, it } from "vitest";
import { cardExpired, SavedCardService, type SavedCardRow, type SavedCardStore } from "../modules/payments/saved-cards.service";
import { toCardDetails, toPaymentInfo, type SkipCashApi } from "../modules/payments/skipcash.gateway";

const TOKEN = "a1b2c3d4-ec32-4111-6234-aaaa134c55f0";
beforeAll(() => { process.env.JWT_REFRESH_SECRET ??= "test-only-secret"; });

function setup() {
  const rows: (SavedCardRow & { tenantId: string; tokenHash: string })[] = [];
  const store: SavedCardStore = {
    list: async (t) => rows.filter((r) => r.tenantId === t),
    has: async (t, h) => rows.some((r) => r.tenantId === t && r.tokenHash === h),
    add: async (t, c) => { rows.push({ id: `c${rows.length}`, tenantId: t, isDefault: true, ...c }); },
    setDetails: async () => {},
    makeDefault: async (t, id) => rows.some((r) => r.tenantId === t && r.id === id),
    remove: async (t, id) => rows.some((r) => r.tenantId === t && r.id === id),
  };
  const api = { getCardDetails: async () => ({ brand: "Visa", last4: "1111", expiry: "09/2029" }) } as unknown as SkipCashApi;
  return { rows, svc: new SavedCardService(store, api, () => ({}) as never) };
}

describe("saved cards", () => {
  it("keeps the token encrypted, never returns it, and saves the same one once", async () => {
    const { rows, svc } = setup();
    await svc.capture("t1", TOKEN);
    await svc.capture("t1", TOKEN);
    await svc.capture("t1", null);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
    const list = await svc.list("t1");
    expect(list).toEqual([{ id: "c0", brand: "Visa", last4: "1111", expiry: "09/2029", expired: false, isDefault: true }]);
    expect(await svc.tokenFor("t1", "c0")).toBe(TOKEN);
  });
  it("another company can't pay with it, remove it or make it the main card", async () => {
    const { svc } = setup();
    await svc.capture("t1", TOKEN);
    for (const call of [svc.tokenFor("t2", "c0"), svc.remove("t2", "c0"), svc.makeDefault("t2", "c0")]) await expect(call).rejects.toMatchObject({ code: "CARD_NOT_FOUND" });
  });
  it("reads SkipCash's answers", () => {
    expect(toPaymentInfo({ id: "1", tokenId: "NA" }).tokenId).toBeNull();
    expect(toPaymentInfo({ id: "1", tokenId: TOKEN }).tokenId).toBe(TOKEN);
    expect(toCardDetails({ cardNumber: "520000XXXXXX0007", cardType: 2, cardExpiry: "03/2026" })).toEqual({ brand: "Mastercard", last4: "0007", expiry: "03/2026" });
    expect(cardExpired("03/2026", new Date("2026-03-31T10:00:00Z"))).toBe(false);
    expect(cardExpired("03/2026", new Date("2026-04-01T10:00:00Z"))).toBe(true);
  });
});
