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
process.env.PAYMENT_CHECKS_PER_ORDER_10MIN = "5";
process.env.PAYMENT_CHECKS_PER_10MIN = "12";
const OUTBOX = (process.env.EMAIL_OUTBOX_FILE = require("path").join(require("os").tmpdir(), `ready-pay-${process.pid}.txt`));
import { randomBytes } from "crypto";
import { existsSync, readFileSync, rmSync } from "fs";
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
const askedIds: string[] = [];
const paidLater = new Set<string>(); // اتدفع بعد ما الطلب اتعمل
const gateway = http.createServer((q, r) => {
  const id = decodeURIComponent((q.url ?? "").split("/").pop() ?? "");
  r.setHeader("content-type", "application/json");
  if (q.method === "POST") return void r.writeHead(400).end(JSON.stringify({ resultObj: null, returnCode: 400, errorMessage: "refused", hasError: true }));
  asked++;
  askedIds.push(id);
  if (id.startsWith("cut-")) return void q.socket.destroy(); // مارديتش خالص
  if (id.startsWith("slow404-")) return void setTimeout(() => r.writeHead(404).end("{}"), 1100);
  if (id.startsWith("down-")) return void r.writeHead(503).end("{}");
  r.end(JSON.stringify({ resultObj: { id, statusId: id.startsWith("paid-") || paidLater.has(id) ? 2 : 0, amount: "10.00", currency: "QAR", visaId: `V${id}` }, returnCode: 200 }));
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
    const oldPaid = await mk({ status: "PAID", skipcashPaymentId: `paid-o${tag}`, createdAt: ago(60 * 24 * 29) });
    for (let i = 0; i < 60; i++) await mk({ status: "PENDING", skipcashPaymentId: `wait-${tag}${i}`, createdAt: ago(60) });
    const late = await mk({ status: "PENDING", skipcashPaymentId: `paid-z${tag}` });
    const [a, b] = await Promise.all([runPaymentSync(), runPaymentSync()]);
    const st = async (id: string) => (await p.subscriptionOrder.findUnique({ where: { id } })).status;
    // الجولتين في نفس اللحظة: واحدة ممكن تلاقي طلب اتفعّل خلاص من التانية، فواحدة على الأقل لازم تشوف الكل
    check("PAY-R-07 more than 50 orders: all checked; a 29-day-old paid order is activated", Math.max(a.checked, b.checked) >= 62 && (await st(oldPaid.id)) === "ACTIVATED" && (await st(late.id)) === "ACTIVATED", { a, b });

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

  // ===== ملاحظات المراجع (N1-N8) =====
  const title = "Late payment received";
  const bodies = async (t: any) => (await p.notification.findMany({ where: { tenantId: t.id } })).map((x: any) => x.title);
  const outbox = () => (existsSync(OUTBOX) ? readFileSync(OUTBOX, "utf8") : "");
  const waitMails = () => new Promise((r) => setTimeout(r, 400));
  const menuOrder = (t: any, x: object) => p.catalogOrder.create({ data: { tenantId: t.id, branchId: t.branches[0].id, mode: "PICKUP", customerName: "C", customerPhone: "+97455551234", totalAmount: 10, payAmount: 10, payCurrency: "QAR", paymentStatus: "AWAITING_PAYMENT", paymentMethodType: "SKIPCASH", ...x } });
  const show = (t: any, startsAt: Date) => p.seatEvent.create({ data: { tenantId: t.id, title: "Show", startsAt, layout: {}, seating: "GENERAL", ticketTypes: [{ id: "gen", name: "General", priceUsd: 10, quantity: 9 }], status: "ON_SALE" } });
  const ticketOrder = async (t: any, e: any, x: object, seat = "GA.gen.1") => {
    const o = await p.seatOrder.create({ data: { tenantId: t.id, eventId: e.id, status: "AWAITING_PAYMENT", paymentStatus: "AWAITING_PAYMENT", paymentMethodType: "SKIPCASH", seatIds: [seat], amount: 10, subtotal: 10, discount: 0, payAmount: 10, payCurrency: "QAR", customerName: "C", customerPhone: "+97455551234", customerEmail: "buyer@x.test", holdTokenHash: randomBytes(16).toString("hex"), ticketCode: randomBytes(10).toString("hex"), ...x } });
    if ((x as any).status !== "CANCELLED") await p.seatReservation.create({ data: { tenantId: t.id, eventId: e.id, orderId: o.id, seatId: seat } });
    return o;
  };
  const storeOrder = (t: any, number: number, x: object) => p.storeOrder.create({ data: { tenantId: t.id, number, customerName: "C", customerPhone: "+97455551234", fulfillment: "PICKUP", items: [], subtotal: 10, total: 10, payableAmount: 10, currency: "QAR", paymentStatus: "UNPAID", paymentMethodType: "SKIPCASH", ...x } });

  await section("N1", async () => {
    const t = await tenant({ subscribedModules: ["catalog", "tickets", "booking"] });
    await p.catalogSettings.create({ data: { tenantId: t.id, merchantEmail: "kitchen@x.test" } });
    const old = await menuOrder(t, { myFatoorahInvoiceId: `paid-n1a${tag}`, createdAt: ago(60 * 24 * 200) });
    const e = await show(t, ago(60 * 24 * 150));
    const tk = await ticketOrder(t, e, { myFatoorahInvoiceId: `paid-n1b${tag}`, createdAt: ago(60 * 24 * 200) });
    const b = await booking(t, { myFatoorahInvoiceId: `paid-n1c${tag}`, createdAt: ago(60 * 24 * 200), date: new Date(Date.UTC(2026, 0, 5)) });
    if (existsSync(OUTBOX)) rmSync(OUTBOX);
    await Promise.all([runOrderPaymentExpiry(), runOrderPaymentExpiry(), expireUnpaidBookings()]);
    await runOrderPaymentExpiry();
    await waitMails();
    const [m, s, bk] = [await p.catalogOrder.findUnique({ where: { id: old.id } }), await p.seatOrder.findUnique({ where: { id: tk.id } }), await p.booking.findUnique({ where: { id: b.id } })];
    check("N1 old menu order / finished show / past booking: the payment is recorded", m.paymentStatus === "PAID" && s.paymentStatus === "PAID" && s.status === "CONFIRMED" && bk.paymentStatus === "PAID", { m: m.paymentStatus, s: s.status, b: bk.paymentStatus });
    const titles = await bodies(t);
    check("N1 one merchant notice each, no 'new order' / 'booking confirmed'", titles.length === 3 && titles.every((x: string) => x === title), titles);
    check("N1 no email to the kitchen or to the ticket buyer", !outbox().includes("kitchen@x.test") && !outbox().includes("buyer@x.test"), outbox().slice(0, 300));
    const today = await menuOrder(t, { myFatoorahInvoiceId: `paid-n1d${tag}`, createdAt: ago(30) });
    const soon = await menuOrder(t, { myFatoorahInvoiceId: `paid-n1e${tag}`, createdAt: ago(60 * 24 * 3), isCatering: true, people: 10, eventAt: new Date(Date.now() + 864e5) });
    const next = await ticketOrder(t, await show(t, new Date(Date.now() + 864e5)), { myFatoorahInvoiceId: `paid-n1f${tag}`, createdAt: ago(30) });
    await runOrderPaymentExpiry();
    await waitMails();
    const after = await bodies(t);
    check("N1 today's order, upcoming catering and upcoming show still get the normal messages", after.includes("New order received") && after.includes("New catering order") && after.filter((x: string) => x === title).length === 3 && outbox().includes("kitchen@x.test") && outbox().includes("buyer@x.test"), { after, ids: [today.id, soon.id, next.id] });
  });

  await section("N2", async () => {
    const sub = (t: any, x: object) => p.subscriptionOrder.create({ data: { tenantId: t.id, selectedModules: ["booking"], amount: 10, currency: "QAR", paymentProvider: "SKIPCASH", status: "PAID", ...x } });
    const st = async (id: string) => (await p.subscriptionOrder.findUnique({ where: { id } })).status;
    const t = await tenant({}, false);
    const old = await sub(t, { skipcashPaymentId: `paid-n2a${tag}`, createdAt: ago(60 * 24 * 31) });
    const oldPending = await sub(t, { status: "PENDING", skipcashPaymentId: `paid-n2b${tag}`, createdAt: ago(60 * 24 * 31) });
    await p.notification.deleteMany({ where: { tenantId: admin.id } });
    await runPaymentSync();
    await fetch(`${base}/api/public/checkout/orders/${oldPending.id}/status`);
    await runPaymentSync();
    const adminTitles = await bodies(admin);
    check("N2 orders older than 30 days stay PAID, no service added", (await st(old.id)) === "PAID" && (await st(oldPending.id)) === "PAID" && (await p.tenant.findUnique({ where: { id: t.id } })).subscribedModules.length === 0, [await st(old.id), await st(oldPending.id)]);
    check("N2 one super admin notice over several runs", adminTitles.filter((x: string) => x === "Old paid orders need your decision").length === 1, adminTitles);
    const r = await fetch(`${base}/api/super-admin/orders/${old.id}/check-payment`, { method: "POST", headers: auth(admin, true) });
    check("N2 the Check payment button activates it by hand", r.status === 200 && (await st(old.id)) === "ACTIVATED", { s: r.status, b: await r.text() });
    const u = await tenant({ subscribedModules: ["booking", "store"], moduleExpirations: { store: ago(60 * 24).toISOString() } }, false);
    const o = await sub(u, { selectedModules: ["booking", "store", "ai"] });
    await activateSubscriptionOrder(o.id);
    const f = await p.tenant.findUnique({ where: { id: u.id } });
    check("N2 an unlimited service stays unlimited; the expired and the new one get a date", !("booking" in f.moduleExpirations) && new Date(f.moduleExpirations.store) > new Date() && Boolean(f.moduleExpirations.ai) && f.subscribedModules.length === 3, f.moduleExpirations);
  });

  await section("N4", async () => {
    const t = await tenant({ subscribedModules: ["catalog", "tickets", "booking", "store"] });
    const e = await show(t, new Date(Date.now() + 9e8));
    const id = (k: string) => `wait-n4${k}${tag}`;
    const at = { createdAt: ago(60 * 4) };
    const m = await menuOrder(t, { ...at, myFatoorahInvoiceId: id("m") });
    const c = await menuOrder(t, { ...at, myFatoorahInvoiceId: id("c"), isCatering: true });
    const s = await ticketOrder(t, e, { ...at, myFatoorahInvoiceId: id("s") });
    const b = await booking(t, { ...at, myFatoorahInvoiceId: id("b") });
    const st = await storeOrder(t, 1, { ...at, status: "NEW", myFatoorahInvoiceId: id("st") });
    const ancient = await menuOrder(t, { createdAt: ago(60 * 24 * 4), status: "CANCELLED", myFatoorahInvoiceId: id("old") });
    const run = async (now = new Date()) => { await runOrderPaymentExpiry(now as any); await expireUnpaidBookings(now); await storeService.expireUnpaidOrders(now, 60); };
    await run();
    const view = async () => ({ m: await p.catalogOrder.findUnique({ where: { id: m.id } }), c: await p.catalogOrder.findUnique({ where: { id: c.id } }), s: await p.seatOrder.findUnique({ where: { id: s.id } }), b: await p.booking.findUnique({ where: { id: b.id } }), st: await p.storeOrder.findUnique({ where: { id: st.id } }) });
    const v1: any = await view();
    const allCancelled = Object.values(v1).every((x: any) => x.status === "CANCELLED" && x.paymentStatus !== "PAID");
    for (const k of ["m", "c", "s", "b", "st", "old"]) paidLater.add(id(k));
    await Promise.all([run(), run()]);
    await run();
    const v2: any = await view();
    check("N4 paid after the automatic cancel, customer never came back: the job records it (menu, catering, tickets, booking, store)", allCancelled && Object.values(v2).every((x: any) => x.status === "CANCELLED" && x.paymentStatus === "PAID"), Object.fromEntries(Object.entries(v2).map(([k, x]: any) => [k, `${x.status}/${x.paymentStatus}`])));
    const titles = (await bodies(t)).filter((x: string) => x.startsWith("Payment received for"));
    check("N4 one paid-after-cancel notice each", titles.length === 5, titles);
    check("N4 orders older than 3 days are not asked about", !askedIds.includes(id("old")) && (await p.catalogOrder.findUnique({ where: { id: ancient.id } })).paymentStatus === "AWAITING_PAYMENT");
  });

  await section("N5", async () => {
    const owners = await Promise.all(Array.from({ length: 24 }, () => tenant({}, false)));
    const orders = await Promise.all(owners.map((t) => p.subscriptionOrder.create({ data: { tenantId: t.id, orderType: "EXTRA_COMPANY", extraCompanyName: `Same ${tag}`, extraCompanyIndustry: "RETAIL", selectedModules: ["sms", "ai"], amount: 10, status: "PAID" } })));
    const t0 = Date.now();
    const r = await Promise.all(orders.map((o: any) => code(activateSubscriptionOrder(o.id))));
    check("N5 24 extra companies with the same name at once: all created, pool never blocks", r.every((x) => x === "ok") && Date.now() - t0 < 9000, { ms: Date.now() - t0, r: r.filter((x) => x !== "ok").slice(0, 3) });
  });

  await section("N6", async () => {
    const t = await tenant({ subscribedModules: ["store", "catalog", "tickets", "booking"] });
    const get = async (path: string) => (await (await fetch(`${base}${path}`)).json()) as any;
    const cash = await storeOrder(t, 1, { paymentMethodType: "CASH" });
    for (let i = 0; i < 30; i++) await get(`/api/public/store/${t.slug}/orders/${cash.id}`);
    // ناس تانية على نفس الـ IP خلّصوا الحد الواسع (12)
    const noisy = await menuOrder(t, { myFatoorahInvoiceId: `wait-n6${tag}` });
    for (let i = 0; i < 30; i++) await get(`/api/public/menu/${t.slug}/orders/${noisy.id}/payment-status`);
    const st = await storeOrder(t, 2, { myFatoorahInvoiceId: `paid-n6a${tag}` });
    const m = await menuOrder(t, { myFatoorahInvoiceId: `paid-n6b${tag}` });
    const s = await ticketOrder(t, await show(t, new Date(Date.now() + 9e8)), { myFatoorahInvoiceId: `paid-n6c${tag}` });
    const b = await booking(t, { myFatoorahInvoiceId: `paid-n6d${tag}` });
    const seen = [await get(`/api/public/store/${t.slug}/orders/${st.id}`), await get(`/api/public/menu/${t.slug}/orders/${m.id}/payment-status`), await get(`/api/public/seats/${t.slug}/orders/${s.id}/payment-status`), await get(`/api/public/booking/${t.slug}/bookings/${b.id}/payment-status`)].map((x) => x.paymentStatus);
    check("N6 real payers on a busy shared IP still see PAID (store, menu, tickets, booking)", seen.every((x) => x === "PAID"), seen);
    asked = 0;
    for (let i = 0; i < 10; i++) await get(`/api/public/store/${t.slug}/orders/${st.id}`);
    check("N6 an already paid order never asks the gateway", asked === 0, asked);
    const late = await menuOrder(t, { myFatoorahInvoiceId: `wait-n6z${tag}` });
    for (let i = 0; i < 8; i++) await get(`/api/public/menu/${t.slug}/orders/${late.id}/payment-status`);
    await p.catalogOrder.update({ where: { id: late.id }, data: { paymentStatus: "PAID" } });
    check("N6 over the limit the page shows the stored status", (await get(`/api/public/menu/${t.slug}/orders/${late.id}/payment-status`)).paymentStatus === "PAID");
  });

  await section("N7/N8", async () => {
    const t = await tenant({}, false);
    await p.notification.deleteMany({ where: { tenantId: admin.id } });
    const o = await p.subscriptionOrder.create({ data: { tenantId: t.id, selectedModules: ["booking"], amount: 10, currency: "QAR", paymentProvider: "SKIPCASH", status: "PENDING", skipcashPaymentId: `paid-n8${tag}` } });
    const real = p.subscriptionOrder.updateMany;
    let once = true;
    // السوبر أدمن بيلغي بالظبط بين "اتسجّل مدفوع" و"اتفعّل"
    p.subscriptionOrder.updateMany = async (a: any) => {
      const r = await real.call(p.subscriptionOrder, a);
      if (once && a.data.status === "PAID") { once = false; await real.call(p.subscriptionOrder, { where: { id: o.id }, data: { status: "CANCELLED" } }); }
      return r;
    };
    const r = await syncOrderPayment(o.id).catch((e) => ({ status: e.message }));
    p.subscriptionOrder.updateMany = real;
    await runPaymentSync();
    check("N8 cancelled between paid and activated → super admin told once, no service", r.status === "CANCELLED" && (await notices(admin.id, "Payment received for a cancelled order")) === 1 && (await p.tenant.findUnique({ where: { id: t.id } })).subscribedModules.length === 0, r);
    const v: any = await (await fetch(`${base}/api/public/checkout/orders/${o.id}/status`)).json();
    check("N7 checkout status tells the page: CANCELLED + paidAfterCancel", v.status === "CANCELLED" && v.paidAfterCancel === true, v);
  });

  await section("N10", async () => {
    const t = await tenant({}, false);
    const c = await p.smsCampaign.create({ data: { tenantId: t.id, name: "C", body: "x" } });
    const msg = (x: object) => p.smsMessage.create({ data: { tenantId: t.id, campaignId: c.id, to: "+97455551234", body: "x", segments: 2, ...x } });
    await msg({ status: "DELIVERED", providerId: `a${tag}` });
    await msg({ status: "FAILED", providerId: `b${tag}` });
    await msg({ status: "FAILED" });
    const { PrismaSmsStore } = require("../src/modules/sms/sms.repository");
    check("N10 a message the provider accepted but the phone network refused stays charged; a refused one doesn't", (await new PrismaSmsStore().sentSegmentsForCampaign(c.id)) === 4);
  });

  await section("R1", async () => {
    const t = await tenant({ subscribedModules: ["catalog"] });
    const uid = (k: string) => `${k}${randomBytes(4).toString("hex").slice(1)}-0000-4000-8000-${randomBytes(6).toString("hex")}`;
    const st = async (id: string) => (await p.catalogOrder.findUnique({ where: { id } })).paymentStatus;
    for (let i = 0; i < 4; i++) await menuOrder(t, { id: uid("0"), createdAt: ago(60 * 24 * 9), myFatoorahInvoiceId: `slow404-${i}${tag}` });
    const paid = await menuOrder(t, { id: uid("f"), createdAt: ago(20), myFatoorahInvoiceId: `paid-r1a${tag}` });
    await runOrderPaymentExpiry();
    check("R1 four old orders with a slow 404 don't block a paid order (one run)", (await st(paid.id)) === "PAID");
    const u = await tenant({ subscribedModules: ["catalog"] });
    for (let i = 0; i < 4; i++) await menuOrder(u, { id: uid(String(i * 4)), createdAt: ago(60 * 24 * 9), myFatoorahInvoiceId: `cut-${i}${tag}` });
    const late = await menuOrder(u, { id: uid("f"), createdAt: ago(20), myFatoorahInvoiceId: `paid-r1b${tag}` });
    const gone = await menuOrder(u, { id: uid("f"), createdAt: ago(20), status: "CANCELLED", myFatoorahInvoiceId: `paid-r1c${tag}` });
    let runs = 0;
    while (runs < 40 && ((await st(late.id)) !== "PAID" || (await st(gone.id)) !== "PAID")) { runs++; await runOrderPaymentExpiry(); }
    check("R1 orders the gateway never answers about can't starve a paid one, waiting or cancelled", (await st(late.id)) === "PAID" && (await st(gone.id)) === "PAID", { runs });
    await p.catalogOrder.updateMany({ where: { tenantId: { in: [t.id, u.id] }, paymentStatus: "AWAITING_PAYMENT" }, data: { paymentMethodType: "CASH" } });
  });

  await section("R2", async () => {
    const soon = new Date(Date.now() + 5 * 864e5).toISOString();
    const t = await tenant({ subscribedModules: ["booking", "store"], moduleExpirations: { store: soon } }, false);
    const call = async (path: string, modules: string[]) => {
      const r = await fetch(`${base}/api/checkout/${path}`, { method: "POST", headers: auth(t), body: JSON.stringify({ selectedModules: modules, phone: "+97455551234" }) });
      return { s: r.status, b: (await r.json()) as any };
    };
    const a = [await call("quote", ["booking", "store"]), await call("orders", ["booking", "store"])];
    check("R2 a service with no end date: quote and order refused, the service is named, no order row", a.every((x) => x.s === 409 && x.b.code === "ALREADY_UNLIMITED" && x.b.error.includes("Booking system") && !x.b.error.includes("Online Store") && x.b.modules.join() === "booking") && (await p.subscriptionOrder.count({ where: { tenantId: t.id } })) === 0, a);
    const q = await call("quote", ["store", "ai"]);
    const o = await call("orders", ["store"]);
    const row = await p.subscriptionOrder.findFirst({ where: { tenantId: t.id } });
    await p.subscriptionOrder.update({ where: { id: row.id }, data: { status: "PAID" } });
    await activateSubscriptionOrder(row.id);
    const f = await p.tenant.findUnique({ where: { id: t.id } });
    check("R2 renewing a dated service still works and adds to its date", q.s === 200 && q.b.total > 0 && o.s < 300 && (new Date(f.moduleExpirations.store).getTime() - Date.now()) / 864e5 > 32 && !("booking" in f.moduleExpirations), { q, o, e: f.moduleExpirations });
  });

  await section("R3/R4", async () => {
    const t = await tenant({ subscribedModules: ["tickets"] });
    const pay = async (min: number, k: string) => {
      const o = await ticketOrder(t, await show(t, ago(min)), { createdAt: ago(5), customerEmail: `${k}@x.test`, myFatoorahInvoiceId: `paid-r3${k}${tag}` });
      await confirmMerchantSkipCashPayment(t.id, `paid-r3${k}${tag}`);
      return o;
    };
    await pay(1, "door");
    await pay(170, "almost");
    await pay(190, "over");
    await waitMails();
    const mails = outbox();
    check("R3 paid up to 3 h after the start → ticket message; later → merchant notice only", mails.includes("door@x.test") && mails.includes("almost@x.test") && !mails.includes("over@x.test") && (await notices(t.id, title)) === 1, (await bodies(t)));
    await p.notification.deleteMany({ where: { tenantId: admin.id } });
    await p.subscriptionOrder.create({ data: { tenantId: t.id, selectedModules: ["booking"], amount: 10, status: "PAID", skipcashPaymentId: `paid-r4${tag}`, createdAt: ago(60 * 24 * 40) } });
    const name = "Old paid orders need your decision";
    await runPaymentSync();
    await p.notification.updateMany({ where: { tenantId: admin.id, title: name }, data: { createdAt: ago(60 * 24 * 6) } });
    await runPaymentSync();
    const six = await notices(admin.id, name);
    await p.notification.updateMany({ where: { tenantId: admin.id, title: name }, data: { createdAt: ago(60 * 24 * 8) } });
    await runPaymentSync();
    check("R4 the old-orders notice comes back after a week, not before", six === 1 && (await notices(admin.id, name)) === 2, { six });
  });

  if (existsSync(OUTBOX)) rmSync(OUTBOX);
  console.log(`\n${pass} passed, ${fail} failed`);
  api.close();
  gateway.close();
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
})();
