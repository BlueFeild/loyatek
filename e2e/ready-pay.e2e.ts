// اختبارات إصلاحات الدفع (تدقيق الجاهزية 2026-12-16) على Postgres محلي حقيقي وبوابة SkipCash وهمية - ممنوع على الإنتاج.
// التشغيل (من backend/):
//   DATABASE_URL=postgresql://... TS_NODE_TRANSPILE_ONLY=1 npx ts-node e2e/ready-pay.e2e.ts
if (/railway|rlwy|blue-field/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against production");
const PORT = Number(process.env.FAKE_PORT) || 4397;
process.env.SKIPCASH_MERCHANT_BASE_URL = process.env.SKIPCASH_BASE_URL = `http://127.0.0.1:${PORT}`;
process.env.SKIPCASH_CLIENT_ID = process.env.SKIPCASH_KEY_ID = process.env.SKIPCASH_SECRET_KEY = process.env.SKIPCASH_WEBHOOK_KEY = "local-fake";
process.env.PAYMENT_PROVIDER = "SKIPCASH";
process.env.MYFATOORAH_BASE_URL = "http://127.0.0.1:9";
process.env.JWT_ACCESS_SECRET ||= "local-e2e-a";
process.env.JWT_REFRESH_SECRET ||= "local-e2e-b";
process.env.CHECKOUT_ORDERS_PER_10MIN = "3";
process.env.PAYMENT_CHECKS_PER_10MIN = "5";
import { randomBytes } from "crypto";
import http from "http";
import { app } from "../src/app";
import { prisma } from "../src/config/db";
import { container } from "../src/core/container";
import { signAccessToken } from "../src/utils/jwt";
import { runOrderPaymentExpiry } from "../src/jobs/order-payment-expiry";
import { runPaymentSync } from "../src/jobs/payment-sync";
import { expireUnpaidBookings, markBookingPaidManually } from "../src/modules/booking/bookings.service";
import { createOrder, markOrderPaidManually } from "../src/modules/catalog/catalog.service";
import { activateSubscriptionOrder, syncOrderPayment } from "../src/modules/checkout/order-activation";
import { PrismaSkipCashCredentialStore } from "../src/modules/payments/skipcash.service";
import { confirmMerchantSkipCashPayment } from "../src/modules/payments/skipcash-webhook.routes";
import { storeService } from "../src/modules/store/store.routes";

const p: any = prisma;
let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + JSON.stringify(extra)}`);
};
const section = async (name: string, f: () => Promise<void>) => {
  try {
    await f();
  } catch (e) {
    check(`${name} (script error)`, false, (e as Error).stack?.slice(0, 600));
  }
};
// بوابة وهمية: id بيبدأ بـ paid- = مدفوع، down- = مابتردش، غير كده = لسه مش مدفوع. إنشاء دفعة = مرفوض دايمًا
let asked = 0;
const gateway = http.createServer((q, r) => {
  const id = decodeURIComponent((q.url ?? "").split("/").pop() ?? "");
  r.setHeader("content-type", "application/json");
  if (q.method === "POST") return void r.writeHead(400).end(JSON.stringify({ resultObj: null, returnCode: 400, errorMessage: "refused", hasError: true }));
  asked++;
  if (id.startsWith("down-")) return void r.writeHead(503).end("{}");
  r.end(JSON.stringify({ resultObj: { id, statusId: id.startsWith("paid-") ? 2 : 0, amount: "10.00", currency: "QAR", visaId: `V${id}` }, returnCode: 200 }));
});
const tag = Date.now().toString(36);
let n = 0;
async function tenant(extra: object = {}, keys = true) {
  const k = `pay${tag}${n++}`;
  const t = await p.tenant.create({
    data: { name: k, slug: k, industry: "RETAIL", subscribedModules: [], ...extra, users: { create: { name: "O", email: `${k}@x.test`, role: "OWNER", passwordHash: "x" } }, branches: { create: { name: "B" } } },
    include: { branches: true, users: true },
  });
  if (keys) await new PrismaSkipCashCredentialStore(prisma as any).save(t.id, { clientId: "c", keyId: "kkkk", secretKey: "s", webhookKey: "w", isTest: false });
  return t;
}
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const notices = (tenantId: string, title: string) => p.notification.count({ where: { tenantId, title } });
const code = (pr: Promise<unknown>) => pr.then(() => "ok", (e) => e.code ?? e.message);

(async () => {
  await new Promise<void>((r) => gateway.listen(PORT, "127.0.0.1", r));
  const api = app.listen(0);
  const base = `http://127.0.0.1:${(api.address() as any).port}`;

  // بواقي تشغيل سابق على نفس قاعدة الاختبار
  await p.seatOrder.updateMany({ where: { status: "AWAITING_PAYMENT" }, data: { status: "EXPIRED" } });

  await section("PAY-R-01", async () => {
    let lost = 0;
    for (let i = 0; i < 15; i++) {
      const t = await tenant({}, false);
      const mk = (m: string) => p.subscriptionOrder.create({ data: { tenantId: t.id, selectedModules: [m], amount: 10, status: "PAID" } });
      const orders = [await mk("booking"), await mk("catalog"), await mk("store")];
      await Promise.all(orders.map((o) => activateSubscriptionOrder(o.id)));
      const f = await p.tenant.findUnique({ where: { id: t.id } });
      if (f.subscribedModules.length !== 3 || Object.keys(f.moduleExpirations).length !== 3) lost++;
    }
    check("PAY-R-01 three orders activated together keep all services (15 runs)", lost === 0, { lost });
  });

  await section("PAY-R-02", async () => {
    const t = await tenant({}, false);
    const o = await p.subscriptionOrder.create({ data: { tenantId: t.id, orderType: "EXTRA_COMPANY", extraCompanyName: "New", extraCompanyIndustry: "RETAIL", selectedModules: ["ai"], amount: 10, status: "PAID" } });
    const ledger = container.creditLedger as any;
    const orig = ledger.apply;
    ledger.apply = async () => { throw new Error("simulated DB drop"); };
    const first = await code(activateSubscriptionOrder(o.id));
    ledger.apply = orig;
    const links = () => p.companyMembership.count({ where: { ownerUserId: t.users[0].id } });
    const st = (await p.subscriptionOrder.findUnique({ where: { id: o.id } })).status;
    check("PAY-R-02 failure in the middle → order still PAID, no half company", first !== "ok" && st === "PAID" && (await links()) === 0, { first, st });
    const r: any[] = await Promise.all([activateSubscriptionOrder(o.id), activateSubscriptionOrder(o.id)]);
    const made = r.find((x) => x.createdTenantId);
    const c = made && (await p.tenant.findUnique({ where: { id: made.createdTenantId } }));
    check("PAY-R-02 retry (twice at once) creates exactly one full company", r.filter((x) => x.createdTenantId).length === 1 && (await links()) === 1 && c.isExtraCompany && c.subscribedModules.includes("ai"), r);
  });

  const admin = await tenant({}, false);
  await p.user.update({ where: { id: admin.users[0].id }, data: { isSuperAdmin: true } });
  const auth = (t: any, superAdmin = false) => ({ "content-type": "application/json", authorization: `Bearer ${signAccessToken({ userId: t.users[0].id, tenantId: t.id, role: "OWNER", isSuperAdmin: superAdmin } as any)}` });

  await section("PAY-R-06/07/08", async () => {
    const t = await tenant({}, false);
    const mk = (x: object) => p.subscriptionOrder.create({ data: { tenantId: t.id, selectedModules: ["booking"], amount: 10, currency: "QAR", paymentProvider: "SKIPCASH", ...x } });
    const cancelled = await mk({ status: "CANCELLED", skipcashPaymentId: `paid-c${tag}` });
    await syncOrderPayment(cancelled.id);
    await Promise.all([syncOrderPayment(cancelled.id), syncOrderPayment(cancelled.id)]);
    const after = await p.subscriptionOrder.findUnique({ where: { id: cancelled.id } });
    check("PAY-R-06 cancelled platform order paid late: recorded, stays cancelled, super admin told once", after.status === "CANCELLED" && Boolean(after.skipcashVisaId) && (await notices(admin.id, "Payment received for a cancelled order")) === 1, after);
    const oldPaid = await mk({ status: "PAID", skipcashPaymentId: `paid-o${tag}`, createdAt: ago(60 * 24 * 30) });
    for (let i = 0; i < 60; i++) await mk({ status: "PENDING", skipcashPaymentId: `wait-${tag}${i}`, createdAt: ago(60) });
    const late = await mk({ status: "PENDING", skipcashPaymentId: `paid-z${tag}` });
    const [a, b] = await Promise.all([runPaymentSync(), runPaymentSync()]);
    const st = async (id: string) => (await p.subscriptionOrder.findUnique({ where: { id } })).status;
    check("PAY-R-07 more than 50 orders: all checked; a 30-day-old paid order is activated", a.checked >= 62 && (await st(oldPaid.id)) === "ACTIVATED" && (await st(late.id)) === "ACTIVATED", { a, b });

    const cancel = (id: string) => fetch(`${base}/api/super-admin/orders/${id}/cancel`, { method: "POST", headers: auth(admin, true) });
    const r1 = await cancel(oldPaid.id);
    check("PAY-R-08 an ACTIVATED order can't be cancelled", r1.status === 409 && (await st(oldPaid.id)) === "ACTIVATED", r1.status);
    const o2 = await mk({ status: "PAID", skipcashPaymentId: `paid-x${tag}` });
    check("PAY-R-08 a PAID order can still be cancelled (as today)", (await cancel(o2.id)).status === 200 && (await st(o2.id)) === "CANCELLED");

    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(`${base}/api/checkout/orders`, { method: "POST", headers: auth(t), body: "{}" })).status);
    check("PAY-R-07 order creation is limited per company", codes.slice(0, 3).every((c) => c !== 429) && codes.slice(3).every((c) => c === 429), codes);

    asked = 0;
    const codes2: number[] = [];
    const pend = await mk({ status: "PENDING", skipcashPaymentId: `wait-q${tag}` });
    for (let i = 0; i < 9; i++) codes2.push((await fetch(`${base}/api/public/checkout/orders/${pend.id}/status`)).status);
    check("PAY-R-13 status page: gateway asked at most 5 times, page still answers", asked === 5 && codes2.every((c) => c === 200), { asked, codes2 });
  });

  let hour = 0;
  const booking = async (t: any, x: object) => {
    const r = (await p.resource.findFirst({ where: { tenantId: t.id } })) ?? (await p.resource.create({ data: { tenantId: t.id, branchId: t.branches[0].id, name: "R", type: "STAFF" } }));
    const i = hour++;
    return p.booking.create({ data: { tenantId: t.id, branchId: t.branches[0].id, resourceId: r.id, customerName: "C", customerPhone: "+97455551234", date: new Date(Date.UTC(2031, 0, 1 + Math.floor(i / 20))), hour: i % 20, paymentStatus: "AWAITING_PAYMENT", amount: 10, payAmount: 10, payCurrency: "QAR", paymentMethodType: "SKIPCASH", createdAt: ago(120), ...x } });
  };
  await section("PAY-R-03/10", async () => {
    const noKeys = await tenant({}, false);
    const b = await booking(noKeys, { myFatoorahInvoiceId: `paid-nk${tag}` });
    const down = await tenant();
    for (let i = 0; i < 55; i++) await booking(down, { myFatoorahInvoiceId: `down-${i}${tag}`, createdAt: ago(60 * 24 * 40) });
    const other = await tenant({ subscribedModules: ["booking"] });
    const unpaid = await booking(other, { myFatoorahInvoiceId: `wait-1${tag}` });
    const paid = await booking(other, { myFatoorahInvoiceId: `paid-b1${tag}` });
    await Promise.all([expireUnpaidBookings(), expireUnpaidBookings()]);
    await expireUnpaidBookings();
    const get = (id: string) => p.booking.findUnique({ where: { id } });
    const title = "Some online payments can't be checked";
    check("PAY-R-03 (a) keys removed → booking kept, merchant told once", (await get(b.id)).status !== "CANCELLED" && (await notices(noKeys.id, title)) === 1, { n: await notices(noKeys.id, title) });
    check("PAY-R-03 (c) 55 unanswered bookings don't block other companies", (await get(unpaid.id)).status === "CANCELLED" && (await get(paid.id)).paymentStatus === "PAID");
    check("PAY-R-03 gateway down for long → merchant told once, not 55 times", (await notices(down.id, title)) === 1);

    const x = await booking(other, { status: "CANCELLED", paymentMethodType: "BANK_TRANSFER" });
    check("PAY-R-10 mark paid on a cancelled booking → 409", (await code(markBookingPaidManually(other.id, x.id))) === "BOOKING_CANCELLED" && (await get(x.id)).paymentStatus === "AWAITING_PAYMENT");
    const http409 = await fetch(`${base}/api/bookings/${x.id}/mark-paid`, { method: "POST", headers: auth({ ...other }, false) });
    check("PAY-R-10 the route answers 409, not 400", http409.status === 409, http409.status);
    const y = await booking(other, { paymentMethodType: "BANK_TRANSFER" });
    const before = await notices(other.id, "Booking confirmed");
    const all = await p.notification.count({ where: { tenantId: other.id } });
    await Promise.all([1, 2, 3].map(() => markBookingPaidManually(other.id, y.id)));
    const added = (await p.notification.count({ where: { tenantId: other.id } })) - all;
    check("PAY-R-10 three presses at once → paid, at most one confirmation", (await get(y.id)).paymentStatus === "PAID" && added <= 1, { added, before });
  });

  await section("menu", async () => {
    const t = await tenant({ subscribedModules: ["catalog"] });
    const mk = (x: object) => p.catalogOrder.create({ data: { tenantId: t.id, branchId: t.branches[0].id, mode: "PICKUP", customerName: "C", customerPhone: "+97455551234", totalAmount: 10, payAmount: 10, payCurrency: "QAR", paymentStatus: "AWAITING_PAYMENT", paymentMethodType: "SKIPCASH", createdAt: ago(90), ...x } });
    const get = (id: string) => p.catalogOrder.findUnique({ where: { id } });
    const o = {
      unpaid: await mk({ myFatoorahInvoiceId: `wait-m1${tag}` }),
      catering: await mk({ myFatoorahInvoiceId: `wait-m2${tag}`, isCatering: true }),
      paid: await mk({ myFatoorahInvoiceId: `paid-m1${tag}`, createdAt: ago(5) }),
      fresh: await mk({ myFatoorahInvoiceId: `wait-m3${tag}`, createdAt: ago(30) }),
      down: await mk({ myFatoorahInvoiceId: `down-m4${tag}` }),
      bank: await mk({ paymentMethodType: "BANK_TRANSFER", createdAt: ago(9999) }),
      link: await mk({ paymentMethodType: "LINK", createdAt: ago(9999) }),
      cash: await mk({ paymentMethodType: "CASH", createdAt: ago(9999) }),
    };
    const promo = await p.promoCode.create({ data: { tenantId: t.id, service: "menu", code: "ONE", kind: "PERCENT", value: 10, maxUses: 5, usedCount: 1 } });
    await p.promoRedemption.create({ data: { tenantId: t.id, promoId: promo.id, orderType: "menu", orderId: o.unpaid.id, discountUsd: 1 } });
    const r = await Promise.all([runOrderPaymentExpiry(), runOrderPaymentExpiry()]);
    const s = Object.fromEntries(await Promise.all(Object.entries(o).map(async ([k, v]) => { const x = await get(v.id); return [k, `${x.status}/${x.paymentStatus}`]; })));
    check("PAY-R-04 menu + catering: unpaid after 60 min cancelled", s.unpaid === "CANCELLED/AWAITING_PAYMENT" && s.catering === "CANCELLED/AWAITING_PAYMENT", s);
    check("PAY-R-04 paid order confirmed by the job although the customer never came back", s.paid.endsWith("/PAID") && !s.paid.startsWith("CANCELLED"), s);
    check("PAY-R-04 inside the hour / gateway down / transfer / link / cash are untouched", [s.fresh, s.down, s.bank, s.link, s.cash].every((v) => v === "PENDING/AWAITING_PAYMENT"), s);
    check("PAY-R-04 two servers at once: each order once, promo use given back once", r.reduce((a, x) => a + x.menu.expired, 0) >= 2 && (await p.promoCode.findUnique({ where: { id: promo.id } })).usedCount === 0, r);
    await Promise.all([confirmMerchantSkipCashPayment(t.id, `wait-m1${tag}`)]);
    const late = await mk({ myFatoorahInvoiceId: `paid-late${tag}`, status: "CANCELLED" });
    await Promise.all([confirmMerchantSkipCashPayment(t.id, `paid-late${tag}`), confirmMerchantSkipCashPayment(t.id, `paid-late${tag}`)]);
    const l = await get(late.id);
    check("PAY-R-06 menu: paid after cancel → recorded, stays cancelled, one notice", l.status === "CANCELLED" && l.paymentStatus === "PAID" && (await notices(t.id, "Payment received for a cancelled order")) === 1, l);
    check("PAY-R-10 menu: mark paid on a cancelled order → 409", (await code(markOrderPaidManually(t.id, o.catering.id))) === "ORDER_CANCELLED");
    const n0 = await p.notification.count({ where: { tenantId: t.id } });
    await Promise.all([1, 2, 3].map(() => markOrderPaidManually(t.id, o.bank.id)));
    check("PAY-R-10 menu: three presses at once → at most one kitchen notice", (await p.notification.count({ where: { tenantId: t.id } })) - n0 <= 1 && (await get(o.bank.id)).paymentStatus === "PAID");

    // PAY-R-12: صفحة الدفع مااتفتحتش
    await p.catalogSettings.upsert({ where: { tenantId: t.id }, update: { paymentRequired: true }, create: { tenantId: t.id, paymentRequired: true } });
    await p.tenantPaymentSettings.update({ where: { tenantId: t.id }, data: { methods: [{ id: "sc", type: "SKIPCASH", label: "Card" }] } });
    const cat = await p.menuCategory.create({ data: { tenantId: t.id, name: "A" } });
    const item = await p.menuItem.create({ data: { tenantId: t.id, categoryId: cat.id, name: "Tea", price: 10 } });
    const failed: any = await createOrder({ tenantId: t.id, branchId: t.branches[0].id, mode: "PICKUP", customerName: "C", customerPhone: "+97455551234", items: [{ menuItemId: item.id, quantity: 1 }], paymentMethodId: "sc", promoCode: "ONE", redirectionUrlBase: "https://x.test" } as any);
    check("PAY-R-12 payment page didn't open → order cancelled and the code is free again", Boolean(failed.paymentError) && (await get(failed.id)).status === "CANCELLED" && (await p.promoCode.findUnique({ where: { id: promo.id } })).usedCount === 0, failed);
  });

  await section("tickets", async () => {
    const t = await tenant({ subscribedModules: ["tickets"] });
    const types = [{ id: "gen", name: "General", priceUsd: 10, quantity: 3 }];
    const ev = (x: object = {}) => p.seatEvent.create({ data: { tenantId: t.id, title: "Show", startsAt: new Date(Date.now() + 9e8), layout: {}, seating: "GENERAL", ticketTypes: types, status: "ON_SALE", ...x } });
    let k = 0;
    const order = async (e: any, x: object, seat = `GA.gen.${++k}`) => {
      const o = await p.seatOrder.create({ data: { tenantId: t.id, eventId: e.id, status: "AWAITING_PAYMENT", paymentStatus: "AWAITING_PAYMENT", paymentMethodType: "SKIPCASH", seatIds: [seat], amount: 10, subtotal: 10, discount: 0, payAmount: 10, payCurrency: "QAR", customerName: "C", customerPhone: "+97455551234", holdTokenHash: "h", ticketCode: randomBytes(10).toString("hex").toUpperCase(), createdAt: ago(120), ...x } });
      await p.seatReservation.create({ data: { tenantId: t.id, eventId: e.id, orderId: o.id, seatId: seat } });
      return o;
    };
    const get = (id: string) => p.seatOrder.findUnique({ where: { id } });
    const held = (id: string) => p.seatReservation.count({ where: { orderId: id } });
    const e1 = await ev({ ticketTypes: [{ ...types[0], quantity: 50 }] });
    const unpaid = await order(e1, { myFatoorahInvoiceId: `wait-t1${tag}` });
    const paid = await order(e1, { myFatoorahInvoiceId: `paid-t1${tag}`, createdAt: ago(6) });
    const inHold = await order(e1, { myFatoorahInvoiceId: `wait-t2${tag}`, createdAt: ago(65) });
    const down = await order(e1, { myFatoorahInvoiceId: `down-t3${tag}` });
    const bank = await order(e1, { paymentMethodType: "BANK_TRANSFER", createdAt: ago(9999) });
    const r = await Promise.all([runOrderPaymentExpiry(), runOrderPaymentExpiry()]);
    check("PAY-R-04 tickets: unpaid order released, tickets on sale again", (await get(unpaid.id)).status === "CANCELLED" && (await held(unpaid.id)) === 0 && r[0].tickets.expired + r[1].tickets.expired === 1, r);
    check("PAY-R-04 tickets: paid order confirmed by the job", (await get(paid.id)).status === "CONFIRMED" && (await get(paid.id)).paymentStatus === "PAID" && (await held(paid.id)) === 1);
    check("PAY-R-04 tickets: 60 min counted after the seat-choosing time; gateway down + bank transfer untouched", (await Promise.all([inHold, down, bank].map(async (o) => (await get(o.id)).status))).every((s) => s === "AWAITING_PAYMENT"));

    const e2 = await ev({ status: "CANCELLED" });
    const c1 = await order(e2, { myFatoorahInvoiceId: `paid-t9${tag}` });
    await Promise.all([confirmMerchantSkipCashPayment(t.id, `paid-t9${tag}`), runOrderPaymentExpiry()]);
    const x = await get(c1.id);
    check("PRD-R-07 paid for a cancelled show → recorded PAID, no ticket, seats free, one notice", x.status === "CANCELLED" && x.paymentStatus === "PAID" && (await held(c1.id)) === 0 && (await notices(t.id, "Payment received for cancelled tickets")) === 1, x);
    const late = await order(e1, { status: "CANCELLED", myFatoorahInvoiceId: `paid-t10${tag}` });
    await confirmMerchantSkipCashPayment(t.id, `paid-t10${tag}`);
    check("PAY-R-06 tickets: paid after the order was cancelled → recorded + notice", (await get(late.id)).paymentStatus === "PAID" && (await get(late.id)).status === "CANCELLED" && (await notices(t.id, "Payment received for cancelled tickets")) === 2);
    const c2 = await order(e2, { paymentMethodType: "BANK_TRANSFER" });
    check("PRD-R-07 Mark paid for a cancelled show → 409, no ticket", (await code(container.seats.markPaid(t.id, c2.id))) === "EVENT_CANCELLED" && (await get(c2.id)).status === "AWAITING_PAYMENT");
    const e3 = await ev();
    const hold: any = await container.seats.hold(t.id, e3.id, [], undefined, undefined, { gen: 1 });
    await p.seatEvent.update({ where: { id: e3.id }, data: { status: "CANCELLED" } });
    const co = await code(container.seats.checkout(t.id, hold.orderId, { holdToken: hold.holdToken, customerName: "C", customerPhone: "+97455551234" } as any, "https://x.test"));
    check("PRD-R-07 checkout after the show was cancelled → 409 and seats released", co === "EVENT_CANCELLED" && (await held(hold.orderId)) === 0, co);

    // PRD-R-02: اتباعت تذكرة رقم 3، وبعدها التاجر قلّل العدد لـ 1
    const e4 = await ev();
    const sold = await order(e4, { status: "CONFIRMED", paymentStatus: "PAID" }, "GA.gen.3");
    await container.seats.updateEvent(t.id, e4.id, { ticketTypes: [{ ...types[0], quantity: 1 }] } as any);
    const ticket: any = await container.seats.ticket(sold.ticketCode);
    check("PRD-R-02 ticket number above the new quantity keeps its type", ticket.summary.join() === "General ×1" && ticket.seats[0].tier === "General", ticket);
    check("PRD-R-02 and the type shows sold out, not oversold", (await code(container.seats.hold(t.id, e4.id, [], undefined, undefined, { gen: 1 }))) !== "ok");
  });

  await section("store", async () => {
    const t = await tenant({ subscribedModules: ["store"] });
    let num = 0;
    const mk = (x: object) => p.storeOrder.create({ data: { tenantId: t.id, number: ++num, customerName: "C", customerPhone: "+97455551234", fulfillment: "PICKUP", items: [], subtotal: 10, total: 10, payableAmount: 10, currency: "QAR", paymentStatus: "UNPAID", paymentMethodType: "SKIPCASH", createdAt: ago(120), ...x } });
    const get = (id: string) => p.storeOrder.findUnique({ where: { id } });
    const c = await mk({ status: "CANCELLED", myFatoorahInvoiceId: `paid-s1${tag}` });
    const v = await storeService.customerOrder(t.slug, c.id);
    await confirmMerchantSkipCashPayment(t.id, `paid-s1${tag}`);
    check("PAY-R-06 store: paid after cancel → recorded + one notice", v.paymentStatus === "PAID" && (await get(c.id)).status === "CANCELLED" && (await notices(t.id, "Payment received for a cancelled order")) === 1, v.paymentStatus);
    const o = await mk({ status: "NEW", myFatoorahInvoiceId: `paid-s2${tag}` });
    const n0 = await p.notification.count({ where: { tenantId: t.id } });
    await Promise.all([1, 2, 3, 4].map(() => confirmMerchantSkipCashPayment(t.id, `paid-s2${tag}`)).concat([storeService.expireUnpaidOrders(new Date(), 60) as any]));
    check("PAY-R-15 webhook x4 + job at once → paid, one merchant notice", (await get(o.id)).paymentStatus === "PAID" && (await p.notification.count({ where: { tenantId: t.id } })) - n0 === 1, { added: (await p.notification.count({ where: { tenantId: t.id } })) - n0 });
    let revived = 0;
    for (let i = 0; i < 10; i++) {
      const x = await mk({ status: "NEW", paymentMethodType: "CASH" });
      await Promise.all([storeService.updateOrder(t.id, x.id, { status: "CANCELLED" } as any), storeService.updateOrder(t.id, x.id, { status: "SHIPPED" } as any)].map((q) => (q as Promise<unknown>).catch(() => 0)));
      if ((await get(x.id)).status !== "CANCELLED") revived++;
    }
    check("PAY-R-14 cancel + ship at the same moment (10 runs) → never ends as shipped with stock returned", revived === 0, { revived });
    // نفس السباق بشكل مضمون: الموظف شايف نسخة قديمة (NEW) والطلب اتلغى فعلًا
    const stale = await mk({ status: "NEW", paymentMethodType: "CASH" });
    const repo = (storeService as any).repo;
    const read = repo.order.bind(repo);
    const old = await read(t.id, stale.id);
    await storeService.updateOrder(t.id, stale.id, { status: "CANCELLED" } as any);
    let first = true;
    repo.order = (...a: [string, string]) => (first ? ((first = false), Promise.resolve(old)) : read(...a));
    const ship = await code(storeService.updateOrder(t.id, stale.id, { status: "SHIPPED" } as any));
    repo.order = read;
    check("PAY-R-14 shipping from a stale copy of a cancelled order → 409, stays cancelled", ship === "ORDER_CANCELLED" && (await get(stale.id)).status === "CANCELLED", ship);

    await p.tenant.update({ where: { id: t.id }, data: { subscribedModules: [] , trialExpiresAt: null} });
    const z = await mk({ status: "NEW", myFatoorahInvoiceId: `paid-s3${tag}` });
    await confirmMerchantSkipCashPayment(t.id, `paid-s3${tag}`);
    check("PAY-R-06 store: webhook still records the payment when the shop's subscription ended", (await get(z.id)).paymentStatus === "PAID");
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  api.close();
  gateway.close();
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
})();
