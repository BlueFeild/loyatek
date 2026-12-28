import { describe, expect, it, vi } from "vitest";
import { CardCheckService, MAX_REFUND_TRIES, type CardCheckRow, type CardCheckStore } from "../modules/payments/card-check.service";

function setup(over: { refundOk?: boolean; token?: string | null } = {}) {
  const row: CardCheckRow = { id: "c1", tenantId: "t1", amount: 1, status: "PENDING", cardSaved: false, skipcashPaymentId: "p1", refundTries: 0, updatedAt: new Date() };
  const store: CardCheckStore = {
    create: async () => ({ ...row }), setPayment: async () => {}, remove: async () => {},
    byId: async (t, id) => (t === row.tenantId && id === row.id ? { ...row } : null),
    byPayment: async (p) => (p === "p1" ? { ...row } : null),
    get: async () => ({ ...row }),
    markPaid: async (_i, saved) => (row.status === "PENDING" ? (Object.assign(row, { status: "PAID", cardSaved: saved }), true) : false),
    claimRefund: async (r) => (row.status === r.status && row.refundTries === r.refundTries ? (Object.assign(row, { status: "REFUNDING", refundTries: r.refundTries + 1, updatedAt: new Date() }), true) : false),
    finishRefund: async (_i, r) => { Object.assign(row, { status: r.status }); },
    due: async () => [{ ...row }],
  };
  let statusId = 0;
  const refund = vi.fn(async () => (over.refundOk === false ? { ok: false as const, error: "no" } : { ok: true as const, refundId: "r1" }));
  const skipcash = { platformReady: () => true, platformCredentials: () => ({}), check: async () => ({ ok: true, paid: statusId === 2, problem: null, payment: { statusId, tokenId: over.token === undefined ? "tok-12345678" : over.token } }) };
  const capture = vi.fn(async () => {});
  const failed = vi.fn(async () => {});
  const svc = new CardCheckService(store, skipcash as never, { refundPayment: refund } as never, { capture } as never, failed);
  return { row, svc, refund, capture, failed, pay: (s = 2) => (statusId = s) };
}

describe("add a card (verification amount, refunded)", () => {
  it("nothing happens before the payment is confirmed", async () => {
    const x = setup();
    expect(await x.svc.status("t1", "c1")).toEqual({ status: "PENDING", cardSaved: false });
    expect(x.refund).not.toHaveBeenCalled();
  });
  it("saves the card and refunds exactly once, even when asked many times at once", async () => {
    const x = setup();
    x.pay();
    await Promise.all([x.svc.status("t1", "c1"), x.svc.handlePayment("p1"), x.svc.runDue()]);
    await x.svc.runDue();
    expect(x.capture).toHaveBeenCalledWith("t1", "tok-12345678");
    expect(x.refund).toHaveBeenCalledTimes(1);
    expect(x.row).toMatchObject({ status: "REFUNDED", cardSaved: true });
  });
  it("still refunds when Save Card wasn't ticked, and other companies can't see it", async () => {
    const x = setup({ token: null });
    x.pay();
    expect(await x.svc.status("t1", "c1")).toEqual({ status: "REFUNDED", cardSaved: false });
    await expect(x.svc.status("t2", "c1")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("a failed refund waits, retries, then tells the super admin", async () => {
    const x = setup({ refundOk: false });
    x.pay();
    await x.svc.runDue();
    await x.svc.runDue();
    expect(x.refund).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 8; i++) await x.svc.runDue(Date.now() + 11 * 60_000);
    expect(x.refund).toHaveBeenCalledTimes(MAX_REFUND_TRIES);
    expect(x.failed).toHaveBeenCalledTimes(1);
    expect(x.row.status).toBe("REFUND_FAILED");
  });
  it("a refund whose answer was lost isn't asked for twice", async () => {
    const x = setup({ refundOk: false });
    x.pay();
    await x.svc.runDue();
    x.pay(7);
    await x.svc.runDue(Date.now() + 11 * 60_000);
    expect(x.refund).toHaveBeenCalledTimes(1);
    expect(x.row.status).toBe("REFUNDED");
  });
});
