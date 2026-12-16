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

describe("N3 what counts as production, and the only accepted address", () => {
  const ok = (env: Record<string, string>) => platformSandboxProblem(env as any) === null;
  it("NODE_ENV in any case, or any Railway variable", () => {
    for (const env of [{ NODE_ENV: " Production " }, { RAILWAY_ENVIRONMENT: "production" }, { RAILWAY_PUBLIC_DOMAIN: "x" }, { NODE_ENV: "development", RAILWAY_SERVICE_ID: "1" }] as Record<string, string>[]) {
      expect(ok(env)).toBe(false);
      expect(ok({ ...env, SKIPCASH_BASE_URL: "https://api.skipcash.app/" })).toBe(true);
      expect(ok({ ...env, SKIPCASH_ALLOW_TEST: "1" })).toBe(true);
    }
    expect(ok({ NODE_ENV: "development", SKIPCASH_BASE_URL: "http://127.0.0.1:4627" })).toBe(true);
  });
  it("only https://api.skipcash.app", () => {
    for (const u of ["http://api.skipcash.app", "api.skipcash.app", "https://api.skipcash.app.evil.test", "https://api.skipcash.app:8443", "https://skipcashtest.azurewebsites.net", "https://other.test"])
      expect(ok({ NODE_ENV: "production", SKIPCASH_BASE_URL: u }), u).toBe(false);
  });
});

describe("N9 a gateway that hangs", () => {
  afterEach(() => void vi.useRealTimers());
  it("after 3 slow silences the company's other orders wait for the next run; other companies are still asked; fast errors don't count", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const row = (tenantId: string) => ({ tenantId, paymentMethodType: "SKIPCASH", myFatoorahInvoiceId: "i", createdAt: new Date() }) as any;
    const silent = new Map<string, number>();
    let wait = 8000;
    verify.mockReset().mockImplementation(async (t: string) => {
      if (t === "good") return { paid: true };
      vi.setSystemTime(Date.now() + wait);
      return { paid: false, unreachable: true };
    });
    for (let i = 0; i < 10; i++) expect(await askGateway(row("hangs"), new Date(), silent)).toBe("unknown");
    expect(verify).toHaveBeenCalledTimes(3);
    expect(await askGateway(row("good"), new Date(), silent)).toBe("paid");
    wait = 5;
    for (let i = 0; i < 10; i++) await askGateway(row("fast404"), new Date(), silent);
    expect(verify).toHaveBeenCalledTimes(14);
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
