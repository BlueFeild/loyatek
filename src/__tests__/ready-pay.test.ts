import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// إصلاحات الدفع (تدقيق الجاهزية 2026-12-16) - الأجزاء اللي من غير قاعدة بيانات (الباقي في e2e/ready-pay.e2e.ts)
const { verify, notifyOnce } = vi.hoisted(() => ({ verify: vi.fn(), notifyOnce: vi.fn(async () => null) }));
vi.mock("../modules/checkout/myfatoorah", () => ({ verifyTenantGatewayPayment: verify }));
vi.mock("../modules/notifications/notifications.service", () => ({ createNotificationOnce: notifyOnce }));

import { findOrderMethod, type PaymentMethod } from "../modules/payment-settings/payment-methods";
import { platformSandboxProblem, SkipCashService } from "../modules/payments/skipcash.service";
import { askGateway, forEachPage } from "../modules/payments/unpaid-sweep";

describe("PAY-R-05 production never uses SkipCash's test site by accident", () => {
  const keys = { SKIPCASH_CLIENT_ID: "a", SKIPCASH_KEY_ID: "b", SKIPCASH_SECRET_KEY: "c", SKIPCASH_WEBHOOK_KEY: "d" };
  const ready = (env: Record<string, string>) => new SkipCashService({} as any, {} as any, () => "", { ...keys, ...env } as any).platformReady();
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());
  it("missing or sandbox URL in production = not ready, with a reason", () => {
    expect(ready({ NODE_ENV: "production" })).toBe(false);
    expect(ready({ NODE_ENV: "production", SKIPCASH_BASE_URL: "https://skipcashtest.azurewebsites.net/" })).toBe(false);
    expect(platformSandboxProblem({ NODE_ENV: "production" } as any)).toMatch(/SKIPCASH_BASE_URL/);
  });
  it("live URL, an explicit allow, or local work = ready", () => {
    expect(ready({ NODE_ENV: "production", SKIPCASH_BASE_URL: "https://api.skipcash.app" })).toBe(true);
    expect(ready({ NODE_ENV: "production", SKIPCASH_ALLOW_TEST: "1" })).toBe(true);
    expect(ready({ NODE_ENV: "test" })).toBe(true);
    expect(ready({})).toBe(true);
  });
});

describe("PAY-R-03 unpaid sweep", () => {
  const row = { tenantId: "t", paymentMethodType: "SKIPCASH", myFatoorahInvoiceId: "i", createdAt: new Date(Date.now() - 3600_000) };
  beforeEach(() => {
    verify.mockReset();
    notifyOnce.mockClear();
  });
  it("goes through every page, and one failing row doesn't stop the rest", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const all = Array.from({ length: 7 }, (_, i) => ({ id: `id${i}` }));
    const seen: string[] = [];
    await forEachPage(async (after) => all.filter((r) => r.id > after).slice(0, 3), async (r) => {
      seen.push(r.id);
      if (r.id === "id1") throw new Error("boom");
    });
    expect(seen).toHaveLength(7);
    vi.restoreAllMocks();
  });
  it("keys removed = unknown (never 'unpaid') and the merchant is told", async () => {
    verify.mockResolvedValue({ paid: false, paymentId: null, unreachable: true, noKeys: true });
    expect(await askGateway(row)).toBe("unknown");
    expect(notifyOnce).toHaveBeenCalledTimes(1);
  });
  it("a short outage is unknown without bothering the merchant", async () => {
    verify.mockRejectedValue(new Error("timeout"));
    expect(await askGateway(row)).toBe("unknown");
    expect(notifyOnce).not.toHaveBeenCalled();
  });
  it("no payment page was ever opened = unpaid, gateway not asked", async () => {
    expect(await askGateway({ ...row, myFatoorahInvoiceId: null })).toBe("unpaid");
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("PAY-R-16 details of the method an old order used", () => {
  const m = (id: string, type: string, label: string) => ({ id, type, label, details: id }) as PaymentMethod;
  it("renamed method is still found by its type", () => {
    expect(findOrderMethod([m("1", "BANK_TRANSFER", "New name")], "BANK_TRANSFER", "Old name")?.id).toBe("1");
  });
  it("exact label wins; two accounts of the same type are never guessed", () => {
    const two = [m("1", "BANK_TRANSFER", "QNB"), m("2", "BANK_TRANSFER", "CBQ")];
    expect(findOrderMethod(two, "BANK_TRANSFER", "CBQ")?.id).toBe("2");
    expect(findOrderMethod(two, "BANK_TRANSFER", "Old")).toBeUndefined();
  });
});
