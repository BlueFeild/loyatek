// إصلاحات فحص الجاهزية (area core) من خلال الـ API - سيرفر + Postgres محليين بس (ممنوع على الإنتاج).
//   API=http://localhost:4361 DATABASE_URL=postgresql://... node e2e/readiness-core.e2e.mjs
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { PrismaClient } = require("@prisma/client");

const API = process.env.API ?? "http://localhost:4361";
if (/railway\.app|blue-field\.co|rlwy/.test(API + (process.env.DATABASE_URL ?? ""))) throw new Error("Refusing to run against production");
const db = new PrismaClient();
let pass = 0;
let fail = 0;
const check = (name, ok, extra) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + JSON.stringify(extra)?.slice(0, 600)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipN = 1;
const freshIp = () => `10.77.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
async function call(m, u, b, t, ip = freshIp()) {
  const r = await fetch(API + u, { method: m, headers: { "Content-Type": "application/json", "X-Real-IP": ip, ...(t ? { Authorization: "Bearer " + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
  const x = await r.text();
  let d;
  try {
    d = JSON.parse(x);
  } catch {
    d = x;
  }
  return { s: r.status, d };
}
const tag = Date.now().toString(36);
const far = () => new Date(Date.now() + 30 * 864e5).toISOString();
async function company(name, modules) {
  const email = `${name.toLowerCase().replace(/\W/g, "")}-${tag}@example.test`;
  const reg = await call("POST", "/api/auth/register", { companyName: `${name} ${tag}`, industry: "HOSPITALITY", ownerName: "Owner " + name, email, password: "LocalPass123" });
  if (reg.s !== 201) throw new Error("register failed " + JSON.stringify(reg));
  const me = (await call("GET", "/api/tenants/me", null, reg.d.accessToken)).d;
  await db.tenant.update({ where: { id: me.id }, data: { subscribedModules: modules, moduleExpirations: Object.fromEntries(modules.map((m) => [m, far()])), trialExpiresAt: null, isPlatformOwner: false } });
  const branchId = (await call("GET", "/api/tenants/branches", null, reg.d.accessToken)).d[0].id;
  return { t: reg.d.accessToken, id: me.id, slug: me.slug, email, branchId, ownerName: "Owner " + name };
}

const key = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function main() {
  // ---- OPS-R-01 / SEC-R-03: حجم الطلب والحدود ----
  const t0 = Date.now();
  const huge = await call("POST", "/api/public/booking/x/bookings", { services: new Array(400_000).fill(1) });
  check("OPS-R-01 a 1 MB body on a public page is refused (413)", huge.s === 413, huge);
  check("OPS-R-01 ... quickly", Date.now() - t0 < 1500, Date.now() - t0);

  const a = await company("Core A", ["booking", "properties", "store", "catalog", "walogin"]);
  const health = await call("GET", "/health");
  const ready = await call("GET", "/health/ready");
  check("OPS-R-11 /health stays cheap and /health/ready reports the database", health.s === 200 && ready.s === 200 && ready.d.database === true, ready);

  // ---- SEC-R-04: نموذج التواصل ----
  const msg = { fullName: "Test Person", businessEmail: "t@example.test", companyName: "C", message: "Hello there" };
  const ip = freshIp();
  const contact = [];
  for (let i = 0; i < 7; i++) contact.push((await call("POST", "/api/public/contact", msg, null, ip)).s);
  check("SEC-R-04 contact form: 5 per device then 429", contact.join() === "201,201,201,201,201,429,429", contact);
  check("SEC-R-04 long message refused", (await call("POST", "/api/public/contact", { ...msg, message: "x".repeat(5000) })).s === 400);

  // ---- PRD-R-03: الزيارة كلها جوه ساعات الشغل ----
  const photo = "data:image/png;base64," + "A".repeat(60_000);
  const resource = await db.resource.create({ data: { tenantId: a.id, branchId: a.branchId, name: "Dr One", type: "STAFF", photoDataUrl: photo } });
  await call("GET", "/api/bookings/settings", null, a.t);
  await db.bookingSettings.update({
    where: { tenantId: a.id },
    data: { services: ["Long", "Short"], openHour: 9, closeHour: 17, disabledHours: [13], slotDurationMin: 30, serviceDetails: { Long: { durationMin: 180 }, Short: { durationMin: 60 } }, merchantWhatsapp: "97455550000", merchantEmail: "owner@example.test", customerCanChange: true },
  });
  const book = (o) => call("POST", `/api/public/booking/${a.slug}/bookings`, { resourceId: resource.id, customerName: "Sara", customerPhone: "+97455551234", date: key(5), minute: 0, services: ["Long"], ...o });
  check("PRD-R-03 3 h visit at 16:30 refused (closes 17:00)", (await book({ hour: 16, minute: 30 })).s === 400);
  check("PRD-R-03 3 h visit at 12:00 refused (break 13:00)", (await book({ hour: 12 })).s === 400);
  const edge = await book({ hour: 14 });
  check("PRD-R-03 ending exactly at closing time works", edge.s === 201, edge);
  const token = String(edge.d.manageUrl ?? "").split("/manage/")[1];
  const move = (hour, minute = 0) => call("POST", `/api/public/booking/${a.slug}/manage/${token}/reschedule`, { date: key(6), hour, minute });
  check("PRD-R-03 customer can't move it over the break / past closing", (await move(12)).s === 400 && (await move(16)).s === 400);
  check("PRD-R-03 customer can move it to a time that fits", (await move(9)).s === 200);
  const own = await call("POST", "/api/bookings", { branchId: a.branchId, resourceId: resource.id, customerName: "VIP", customerPhone: "+97455551235", date: key(7), hour: 16, services: ["Long"] }, a.t);
  check("PRD-R-03 the merchant can still book outside the rule", own.s === 201, own);

  // ---- OPS-R-14 / SEC-R-17 / SEC-R-03 ----
  const list = await call("GET", "/api/bookings", null, a.t);
  check("OPS-R-14 bookings list: person's name and title, no photo", list.d.length === 2 && list.d[0].resource.name === "Dr One" && !JSON.stringify(list.d).includes("base64"), JSON.stringify(list.d).length);
  const pub = await call("GET", `/api/public/booking/${a.slug}/settings`);
  const leaked = ["merchantWhatsapp", "merchantEmail", "waTemplate", "waMerchantTemplate", "reminderEnabled", "waTemplateLang", "updatedAt"].filter((k) => k in pub.d);
  check("SEC-R-17 public booking settings: no merchant contacts / templates", pub.s === 200 && leaked.length === 0 && Array.isArray(pub.d.services), leaked);
  check("SEC-R-03 a 5,000-character name is refused", (await book({ hour: 9, customerName: "x".repeat(5000) })).s === 400);
  const slots = await call("GET", `/api/public/booking/${a.slug}/slots?resourceId=${resource.id}&date=${key(8)}&services=${encodeURIComponent('["Long"]')}`);
  const slotList = Array.isArray(slots.d) ? slots.d : slots.d?.slots;
  check("OPS-R-13 free times still correct after reading fewer columns", slots.s === 200 && slotList?.find((x) => x.time === "14:00")?.available === true && slotList?.find((x) => x.time === "14:30")?.available === false, slots);

  // ---- SEC-R-06: معاينة عقار بتطلب كود الواتساب ----
  const listing = await db.propertyListing.create({ data: { tenantId: a.id, title: "Villa" } });
  const viewing = (extra = {}) => call("POST", `/api/public/properties/${a.slug}/listings/${listing.id}/viewings`, { name: "Sara", phone: "+97455551234", date: key(2), time: "10:00", ...extra });
  const free = await viewing();
  check("SEC-R-06 without the rule the request isn't asked for a code", free.d?.code !== "WA_LOGIN_REQUIRED", free);
  const setWa = { enabled: true, requirePages: ["properties"] };
  await db.waLoginSettings.upsert({ where: { tenantId: a.id }, create: { tenantId: a.id, ...setWa }, update: setWa });
  await db.whatsappSettings.upsert({ where: { tenantId: a.id }, create: { tenantId: a.id, isConnected: true, metaAccessToken: "x", metaPhoneNumberId: "1" }, update: { isConnected: true, metaAccessToken: "x", metaPhoneNumberId: "1" } });
  await sleep(1200);
  const page = await call("GET", `/api/public/properties/${a.slug}`);
  const locked = await viewing({ time: "11:00" });
  check("SEC-R-06 with the rule a viewing needs the code", page.d.whatsappLogin?.required === true && locked.s === 401 && locked.d.code === "WA_LOGIN_REQUIRED", { page: page.d.whatsappLogin, locked });

  // ---- SEC-R-05 / D1: الحدود عمرها ماتوقف السلة ----
  const product = await db.storeProduct.create({ data: { tenantId: a.id, name: "Cup", price: 10, status: "PUBLISHED" } });
  const quote = (ip, couponCode) => call("POST", `/api/public/store/${a.slug}/quote`, { items: [{ productId: product.id, qty: 1 }], fulfillment: "PICKUP", couponCode }, null, ip);
  await db.storeCoupon.create({ data: { tenantId: a.id, code: "REAL10", kind: "PERCENT", amount: 10 } });
  const quoteIp = freshIp();
  const codes = [];
  for (let i = 0; i < 31; i++) codes.push(await quote(quoteIp, "TRY" + i));
  check("SEC-R-05 guessing stops after 30 codes, the quote itself still works", codes.every((c) => c.s === 200 && c.d.total === 10) && /isn't valid/.test(codes[29].d.couponError) && /Too many codes/.test(codes[30].d.couponError), codes[30]);
  const blocked = await quote(quoteIp, "REAL10");
  check("SEC-R-05 a right code isn't revealed while blocked; other devices can use it", /Too many codes/.test(blocked.d.couponError) && (await quote(freshIp(), "REAL10")).d.discount === 1, blocked);
  const mall = freshIp();
  let bad = 0;
  for (let k = 0; k < 13; k++) bad += (await Promise.all(Array.from({ length: 50 }, () => quote(mall, "REAL10")))).filter((r) => r.s !== 200 || r.d.discount !== 1).length;
  check("D1 650 quotes from one shared IP: none fails", bad === 0, bad);

  // ---- D2: مابنقولش "بعتنا" إلا لو بعتنا ----
  const w = await company("Core W", ["wallet"]);
  const join = () => call("POST", `/api/public/wallet/${w.slug}/join`, { name: "Sara", phone: "+97455558888", consent: true });
  const first = await join();
  const again = [await join(), await join(), await join()];
  check("D2 WhatsApp not connected: never says it was sent", first.s === 201 && again.every((r) => r.s === 409 && r.d.sentOnWhatsapp === false), { first, again });

  // ---- D3: من غير توكن صحيح = 100KB على أي مسار ----
  const raw = (path, token) => call("POST", path, { x: "a".repeat(2_000_000) }, token);
  const sizes = [await raw("/api/nothing"), await raw("/api/nothing", "forged.token.here"), await raw("/api/linktree/links/file", "forged.token.here")].map((r) => r.s);
  check("D3 2 MB without a real token is refused before parsing", sizes.join() === "413,413,413", sizes);
  check("D3 signed-in uploads of 2 MB still reach the route", (await raw("/api/nothing", w.t)).s === 404);

  // ---- OPS-R-16 ----
  const idx = await db.$queryRaw`SELECT indexname FROM pg_indexes WHERE indexname IN ('bookings_tenantId_date_idx','bookings_paymentStatus_createdAt_idx','subscription_orders_status_createdAt_idx','store_orders_paymentStatus_createdAt_idx','seat_orders_paymentStatus_createdAt_idx','platform_events_createdAt_idx')`;
  check("OPS-R-16 all 6 indexes exist", idx.length === 6, idx);

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
