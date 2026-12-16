// إحصائيات الحجز + شاشة المطبخ (PRD-R-18، PRD-R-21) - Postgres محلي بس.
//   DATABASE_URL=postgresql://... TS_NODE_TRANSPILE_ONLY=1 npx ts-node e2e/low-fixes.e2e.ts
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only");
import { prisma } from "../src/config/db";
import { getBookingStats } from "../src/modules/booking/bookings.service";
import { kitchenOrders } from "../src/modules/catalog/kitchen";
import { parseCalendarDate, todayKeyInTimezone } from "../src/utils/calendarDate";
let fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { if (!ok) fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}`, ok ? "" : x); };
(async () => {
  const t = await prisma.tenant.create({ data: { name: "low", slug: `low-${Date.now()}`, industry: "RETAIL", branches: { create: { name: "Main" } } }, include: { branches: true } });
  const branchId = t.branches[0].id, tenantId = t.id;
  const r = await prisma.resource.create({ data: { tenantId, branchId, name: "R", type: "STAFF" } });
  // منطقتين بينهم 25 ساعة: يوم الشركة مختلف عن يوم UTC في واحدة منهم على الأقل في أي وقت
  for (const timezone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    await prisma.booking.deleteMany({ where: { tenantId } });
    await prisma.bookingSettings.upsert({ where: { tenantId }, create: { tenantId, openHour: 8, closeHour: 18, timezone }, update: { timezone } });
    const date = parseCalendarDate(todayKeyInTimezone(timezone))!;
    const add = (hour: number, durationMin: number | null) => prisma.booking.create({ data: { tenantId, branchId, resourceId: r.id, customerName: "C", customerPhone: "+97455555555", date, hour, durationMin } });
    await add(8, 420); await add(15, 30); await add(16, 30);
    const s = await getBookingStats(tenantId, branchId);
    check(`${timezone}: today is the company's day`, s.bookingsToday === 3 && s.bookingsThisWeek === 3, s);
    check(`${timezone}: 8 booked hours of 70, not 3 bookings`, s.resourceUtilizationPct === 11, s);
  }
  const order = (name: string, hoursAgo: number, paymentStatus: "PAID" | "NOT_REQUIRED" | "AWAITING_PAYMENT", more = {}) =>
    prisma.catalogOrder.create({ data: { tenantId, branchId, mode: "PICKUP", customerName: name, customerPhone: "1", totalAmount: 5, paymentStatus, paymentMethodType: "BANK_TRANSFER", createdAt: new Date(Date.now() - hoursAgo * 3600_000), ...more } });
  await order("paid-next-day", 25, "PAID"); await order("unpaid", 25, "AWAITING_PAYMENT"); await order("too-old", 49, "PAID");
  await order("old-unfinished", 25, "NOT_REQUIRED"); await order("fresh", 1, "NOT_REQUIRED"); await order("ready-long-ago", 25, "PAID", { readyAt: new Date(Date.now() - 4 * 3600_000) });
  const shown = (await kitchenOrders(tenantId)).map((o) => o.customerName).join();
  check("a transfer confirmed the next day reaches the kitchen, the rest is unchanged", shown === "paid-next-day,fresh", shown);
  await prisma.tenant.delete({ where: { id: tenantId } });
  console.log(fail ? `${fail} FAILED` : "ALL PASS");
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
})();
