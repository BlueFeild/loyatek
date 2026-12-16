// إصلاحات فحص الجاهزية (area core) اللي محتاجة Postgres حقيقي: الأقفال، الحملات المقطوعة، التذكيرات.
// ممنوع على الإنتاج. من backend/:  META_GRAPH_BASE_URL=http://127.0.0.1:4632 DATABASE_URL=postgresql://... TS_NODE_TRANSPILE_ONLY=1 npx ts-node e2e/readiness-core-repos.e2e.ts
import { randomUUID } from "crypto";
import http from "http";
import { PrismaClient } from "@prisma/client";
import { PrismaCampaignRepository } from "../src/modules/whatsapp/campaign.repository";
import { PrismaWaLoginStore } from "../src/modules/wa-login/wa-login.repository";
import { SeatRepository } from "../src/modules/seats/seat.repository";
import { PrismaAutoSettingsStore } from "../src/modules/sms/sms-auto";
import { PrismaSmsStore } from "../src/modules/sms/sms.repository";
import { PrismaSocialRepository } from "../src/modules/social/social.repository";
import { sendCardLink } from "../src/modules/wallet/wallet-notify";
import { createBooking } from "../src/modules/booking/bookings.service";

if (process.env.META_GRAPH_BASE_URL !== "http://127.0.0.1:4632") throw new Error("Set META_GRAPH_BASE_URL=http://127.0.0.1:4632 (local fake Meta)");
if (/railway|rlwy|blue-field/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against production");
const db = new PrismaClient();
let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, extra?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + JSON.stringify(extra)}`);
};

async function main() {
  const tag = Date.now().toString(36);
  const t = await db.tenant.create({ data: { name: `Repos ${tag}`, slug: `repos-${tag}`, industry: "HOSPITALITY" } as never });

  // SEC-R-01: 40 طلب كود في نفس اللحظة لنفس الرقم = 3 بس
  const wa = new PrismaWaLoginStore(db);
  const now = Date.now();
  const limits = { since: new Date(now - 600_000), perPhone: 3, perIp: 10, hourAgo: new Date(now - 3600_000), perTenantHour: 12 };
  const reserve = (phone: string, ip: string) => wa.reserveCode({ tenantId: t.id, phone, codeHash: "x", expiresAt: new Date(now + 300_000), ip, source: "site", purpose: "login" } as never, limits);
  const codes = await Promise.all(Array.from({ length: 40 }, (_, i) => reserve("97455551234", `10.0.0.${i}`)));
  check("SEC-R-01 40 parallel requests for one phone → 3 codes", codes.filter(Boolean).length === 3, codes.filter(Boolean).length);
  const many = await Promise.all(Array.from({ length: 30 }, (_, i) => reserve(`9745500${1000 + i}`, `10.0.1.${i}`)));
  check("SEC-R-01 company hourly cap holds across phones and IPs", many.filter(Boolean).length === 9, many.filter(Boolean).length);

  // OPS-R-06: حملة اتقطعت
  const repo = new PrismaCampaignRepository(db);
  const c = await db.whatsappCampaign.create({ data: { tenantId: t.id, name: "n", segmentDesc: "s", templateText: "x", status: "SENDING", sendingAt: new Date(now - 3600_000), sentCount: 0 } });
  const send = (phone: string, ok: boolean) => repo.recordOutgoing({ tenantId: t.id, contactPhone: phone, contactName: null, body: "b", waMessageId: ok ? `w${randomUUID()}` : null, ok, error: null, campaignId: c.id });
  await Promise.all([send("1", true), send("2", true), send("3", false)]);
  await repo.expireStale(null, new Date(now - 900_000), [], "stopped");
  const closed = await db.whatsappCampaign.findUniqueOrThrow({ where: { id: c.id } });
  check("OPS-R-06 the job closes interrupted campaigns of any company with the real count", closed.status === "FAILED" && closed.sentCount === 2 && closed.lastError === "stopped", closed);
  check("OPS-R-06 who already got it", [...(await repo.alreadySent(c.id))].sort().join() === "1,2");
  await repo.newRound(c.id);
  check("OPS-R-06 a new list starts from zero, messages stay in the report", (await repo.alreadySent(c.id)).size === 0 && (await db.whatsappMessage.count({ where: { campaignId: c.id } })) === 3);

  // PRD-R-14: 600 طلب لسه بدري + 10 جه ميعادهم
  const seats = new SeatRepository(db);
  const ev = (h: number, reminderHours: number) => db.seatEvent.create({ data: { tenantId: t.id, title: "E", startsAt: new Date(now + h * 3600_000), layout: {}, status: "ON_SALE", reminderHours } });
  const late = await ev(70, 24);
  const due = await ev(20, 24);
  const order = (eventId: string, createdAt: Date) => ({ tenantId: t.id, eventId, status: "CONFIRMED", customerPhone: "+97455550000", ticketCode: randomUUID(), createdAt });
  const old = new Date(now - 10 * 86400_000);
  await db.seatOrder.createMany({ data: [...Array.from({ length: 600 }, () => order(late.id, old)), ...Array.from({ length: 10 }, () => order(due.id, old)), order(due.id, new Date(now - 60_000))] });
  const events = (await seats.reminderEvents(new Date(now))).filter((e) => [late.id, due.id].includes(e.id));
  const orders = events.length ? await seats.reminderOrders(events[0].id, events[0].windowStart, null) : [];
  check("PRD-R-14 600 orders that are too early don't hide the 10 due ones", events.length === 1 && events[0].id === due.id && orders.length === 10, { events: events.length, orders: orders.length });

  // PRD-R-16
  const auto = new PrismaAutoSettingsStore();
  const same = await Promise.all(Array.from({ length: 8 }, () => auto.reserveMessage({ id: randomUUID(), tenantId: t.id, to: "97455551234", body: "b", segments: 1, provider: "fake", event: "booking_confirmed", ref: "b1" })));
  check("PRD-R-16 8 parallel events → one SMS", same.filter(Boolean).length === 1, same);
  const sc = await db.smsCampaign.create({ data: { tenantId: t.id, name: "n", body: "b" } as never });
  await db.smsMessage.createMany({ data: ["QUEUED", "SENT", "FAILED"].map((status, i) => ({ tenantId: t.id, campaignId: sc.id, to: `p${i}`, body: "b", segments: 1, status, provider: "fake" })) as never });
  check("PRD-R-16 a message with an unknown result isn't sent again", [...(await new PrismaSmsStore().sentPhonesForCampaign(sc.id))].sort().join() === "p0,p1");

  // PRD-R-15
  const post = await db.socialPost.create({ data: { tenantId: t.id, caption: "x", status: "PUBLISHING", publishingAt: new Date(now - 3600_000) } as never });
  const closedPosts = await new PrismaSocialRepository(db).expireStale(new Date(now - 1200_000));
  check("PRD-R-15 interrupted posts are returned (so the series continues)", closedPosts.some((p) => p.id === post.id && p.tenantId === t.id && p.status === "FAILED"), closedPosts);

  // Meta وهمي: بيعد الرسايل، ويقدر يقطع الاتصال
  let calls = 0;
  let broken = false;
  const meta = http.createServer((req, res) => {
    req.resume();
    if (req.url?.includes("/messages")) calls++;
    if (broken) return void req.socket.destroy();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ messages: [{ id: `w${randomUUID()}` }] }));
  });
  await new Promise<void>((r) => meta.listen(4632, "127.0.0.1", r));
  await db.whatsappSettings.create({ data: { tenantId: t.id, isConnected: true, metaAccessToken: "x", metaPhoneNumberId: "1" } });

  // SEC-R-02: حد بيكتب رقم مشترك 10 مرات ورا بعض
  await db.walletSettings.create({ data: { tenantId: t.id } });
  const member = await db.walletCustomer.create({ data: { tenantId: t.id, name: "Sara", phone: "+97455557777" } });
  for (let i = 0; i < 10; i++) await sendCardLink(t.id, member.id, { rejoin: true });
  check("SEC-R-02 typing a member's number 10 times sends one WhatsApp", calls === 1, calls);

  // PRD-R-11: Meta مابتردش - محاولة واحدة لكل رسالة، والحجز بيتحفظ
  broken = true;
  calls = 0;
  const branch = await db.branch.create({ data: { tenantId: t.id, name: "B" } });
  const res = await db.resource.create({ data: { tenantId: t.id, branchId: branch.id, name: "R", type: "STAFF" } });
  const day = new Date(now + 3 * 86400_000).toISOString().slice(0, 10);
  await createBooking({ tenantId: t.id, branchId: branch.id, resourceId: res.id, customerName: "Sara", customerPhone: "+97455557777", date: day, hour: 12 } as never).catch((e) => console.log(String(e)));
  check("PRD-R-11 Meta unreachable: booking saved, one try only", (await db.booking.count({ where: { tenantId: t.id } })) === 1 && calls === 1, { calls });
  meta.close();

  await db.tenant.delete({ where: { id: t.id } });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
