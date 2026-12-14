import { describe, expect, it, vi } from "vitest";
import { chargeFor, isTransfer, normalizePaymentMethods, paymentInstructionsFor, paymentMethodsInputSchema, publicPaymentMethods, type PaymentMethod } from "../modules/payment-settings/payment-methods";
import { PaymentProofService, imageTypeOf } from "../modules/payment-proof/payment-proof.service";

const rates = { USD: 1, QAR: 3.64, EGP: 50 };
const money = { currency: "QAR", rates };
const ID = "a1b2c3d4-0000-4000-8000-000000000001";
const parse = (m: unknown) => paymentMethodsInputSchema.safeParse({ methods: [m] });

describe("payment method currency", () => {
  it("charges in the method's currency, else the company's", () => {
    expect(chargeFor({ currency: "EGP" }, 10, money)).toEqual({ amount: 500, currency: "EGP" });
    expect(chargeFor({}, 10, money)).toEqual({ amount: 36.4, currency: "QAR" });
  });
  it("keeps the currency for manual methods and drops it for gateways", () => {
    const ok = paymentMethodsInputSchema.parse({ methods: [{ type: "FAWRAN", label: "Fawran", details: "5xxx", currency: "QAR" }, { type: "SKIPCASH", label: "Card", currency: "EGP" }, { type: "CASH", label: "Cash", currency: null }] });
    const n = normalizePaymentMethods(ok.methods);
    expect(n.map((m) => m.currency)).toEqual(["QAR", undefined, undefined]);
  });
  it("validates Fawran, InstaPay and the currency", () => {
    expect(parse({ type: "FAWRAN", label: "F" }).success).toBe(false);
    expect(parse({ type: "INSTAPAY", label: "I" }).success).toBe(false);
    expect(parse({ type: "INSTAPAY", label: "I", url: "http://x.com" }).success).toBe(false);
    expect(parse({ type: "INSTAPAY", label: "I", url: "https://ipn.eg/S/me" }).success).toBe(true);
    expect(parse({ type: "CASH", label: "C", currency: "XYZ" }).success).toBe(false);
    expect(isTransfer("INSTAPAY") && isTransfer("FAWRAN") && !isTransfer("LINK")).toBe(true);
  });
  it("shows customers another currency without leaking the link", () => {
    const list: PaymentMethod[] = [{ id: "1", type: "INSTAPAY", label: "InstaPay", url: "https://ipn.eg/S/me", currency: "EGP" }, { id: "2", type: "FAWRAN", label: "F", details: "5", currency: "QAR" }];
    const pub = publicPaymentMethods(list, money);
    expect(JSON.stringify(pub)).not.toContain("ipn.eg");
    expect(pub[0]).toMatchObject({ currency: "EGP", rate: 50 });
    expect(pub[1]).toMatchObject({ currency: null, rate: null });
    expect(paymentInstructionsFor(list[0], { amount: 500, currency: "EGP" }, ID)).toMatchObject({ payUrl: "https://ipn.eg/S/me", reference: "A1B2C3D4", amount: 500 });
  });
});

describe("transfer photo", () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
  const make = (over: object = {}) => {
    const ref = { kind: "booking", id: ID, tenantId: "t", customerName: "Sara", customerPhone: "+974", methodType: "FAWRAN", methodLabel: "Fawran", amount: 100, currency: "QAR", paid: false, cancelled: false, link: "/booking", what: "booking", ...over };
    const repo = { findRef: vi.fn(async () => ref), tenantOpen: vi.fn(async () => true), contacts: vi.fn(async () => ({ name: "Biz", email: null, whatsapp: null })), saveProof: vi.fn(async () => {}), proofTime: vi.fn(async () => null) };
    const send = vi.fn(async (_: { text: string }) => {});
    return { repo, send, svc: new PaymentProofService(repo as never, { methods: async () => [] }, { send }) };
  };
  it("recognises images by content", () => {
    expect(imageTypeOf(jpg)).toBe("image/jpeg");
    expect(imageTypeOf(Buffer.from("<svg onload=alert(1)></svg>      "))).toBeNull();
  });
  it("saves and tells the merchant the name, amount and reference", async () => {
    const x = make();
    await x.svc.upload("booking", ID, jpg);
    expect(x.repo.saveProof).toHaveBeenCalledOnce();
    expect(x.send.mock.calls[0][0].text).toMatch(/Sara[\s\S]*QAR 100[\s\S]*A1B2C3D4/);
  });
  it("refuses paid, cancelled, cash and non-images", async () => {
    await expect(make({ paid: true }).svc.upload("booking", ID, jpg)).rejects.toMatchObject({ code: "ALREADY_PAID" });
    await expect(make({ cancelled: true }).svc.upload("booking", ID, jpg)).rejects.toMatchObject({ code: "CANCELLED" });
    await expect(make({ methodType: "CASH" }).svc.upload("booking", ID, jpg)).rejects.toMatchObject({ status: 404 });
    await expect(make().svc.upload("booking", ID, Buffer.alloc(50))).rejects.toMatchObject({ code: "BAD_IMAGE" });
  });
  it("a failed notice never fails the upload", async () => {
    const x = make();
    x.send.mockRejectedValueOnce(new Error("smtp"));
    await expect(x.svc.upload("booking", ID, jpg)).resolves.toMatchObject({ ok: true });
  });
});
