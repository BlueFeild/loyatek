// قائمة الحجوزات بحد أقصى (OPS-R-14) - Postgres محلي بس.
//   DATABASE_URL=postgresql://... TS_NODE_TRANSPILE_ONLY=1 npx ts-node e2e/bookings-list.e2e.ts
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only");
import { prisma } from "../src/config/db";
import { listBookings } from "../src/modules/booking/bookings-list";
let fail = 0;
const check = (n: string, ok: boolean) => { if (!ok) fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}`); };
(async () => {
  const mk = (n: string) => prisma.tenant.create({ data: { name: n, slug: `${n}-${Date.now()}`, industry: "RETAIL", branches: { create: { name: "Main" } } }, include: { branches: true } });
  const a = await mk("list-a"), b = await mk("list-b");
  const add = async (t: typeof a, days: number[], unpaid: number[]) => {
    const r = await prisma.resource.create({ data: { tenantId: t.id, branchId: t.branches[0].id, name: "R", type: "STAFF", photoDataUrl: "data:image/png;base64,AAAA" } });
    for (const d of days) await prisma.booking.create({ data: { tenantId: t.id, branchId: t.branches[0].id, resourceId: r.id, customerName: "d" + d, customerPhone: d % 2 ? "+97455111111" : "+97455222222", date: new Date(Date.UTC(2026, 0, d)), hour: 10, paymentStatus: unpaid.includes(d) ? "AWAITING_PAYMENT" : "NOT_REQUIRED" } });
  };
  await add(a, [1, 2, 3, 4, 5, 6], [1, 6]);
  await add(b, [9], []);
  const now = new Date(Date.UTC(2026, 2, 4)); // آخر 60 يوم = من 3 يناير
  const all = await listBookings(a.id, undefined, undefined, now);
  check("under the limit: everything, newest first, own company only", all.map((x) => x.customerName).join() === "d6,d5,d4,d3,d2,d1");
  check("no staff photo in the list", !JSON.stringify(all).includes("base64"));
  const names = async (max: number, at = now) => (await listBookings(a.id, undefined, max, at)).map((x) => x.customerName).join();
  check("over the limit: nearest days win over far future ones, plus the old unpaid one", (await names(3)) === "d5,d4,d3,d1");
  check("room left is filled with older bookings, no duplicates", (await names(5)) === "d6,d5,d4,d3,d2,d1" && (await names(6)) === "d6,d5,d4,d3,d2,d1");
  check("phone search", (await listBookings(a.id, "+97455111111")).length === 3);
  await prisma.tenant.deleteMany({ where: { id: { in: [a.id, b.id] } } });
  console.log(fail ? `${fail} FAILED` : "ALL PASS");
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
})();
