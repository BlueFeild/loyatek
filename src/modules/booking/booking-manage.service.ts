import { prisma } from "../../config/db";
import { AppError } from "../../core/errors";
import { calendarDateKey, formatCalendarDate, parseCalendarDate, todayKeyInTimezone } from "../../utils/calendarDate";
import { zonedDateHourToUtc } from "../../utils/timezone";
import { isValidEmail, sendEmail } from "../../utils/email";
import { createNotification } from "../notifications/notifications.service";
import { shortReference } from "../payment-settings/payment-methods";
import { cancelBooking, getOrCreateSettings, rescheduleBooking } from "./bookings.service";
import { readBookingManageToken } from "./booking-manage-link";
import { isOfferedStart, timeLabel } from "./slot-times";

// العميل بيغيّر / بيلغي حجزه بنفسه من اللينك اللي وصله (2026-11-30، قرار هبة).
// القواعد: التاجر سايب الخاصية مفتوحة، الحجز مش ملغي، وفاضل على الميعاد customerChangeHours ساعة على الأقل.
// الحجز المدفوع أونلاين (MyFatoorah / SkipCash) مايتلغيش من هنا - الفلوس محتاجة التاجر - بس ينفع يتغيّر ميعاده.

const ONLINE_PAID = ["MYFATOORAH", "SKIPCASH"];

async function load(tenantId: string, token: string) {
  const id = readBookingManageToken(token);
  if (!id) throw new AppError(404, "BOOKING_NOT_FOUND", "This link isn't valid anymore.");
  const booking = await prisma.booking.findFirst({ where: { id, tenantId }, include: { resource: { select: { id: true, name: true, title: true } } } });
  if (!booking) throw new AppError(404, "BOOKING_NOT_FOUND", "This link isn't valid anymore.");
  const settings = await getOrCreateSettings(tenantId);
  return { booking, settings };
}

type Loaded = Awaited<ReturnType<typeof load>>;

function rules({ booking, settings }: Loaded, now = new Date()) {
  const startsAt = new Date(zonedDateHourToUtc(calendarDateKey(booking.date), booking.hour, settings.timezone || "Asia/Qatar").getTime() + (booking.minute ?? 0) * 60000);
  const hoursLeft = (startsAt.getTime() - now.getTime()) / 3600000;
  let reason: string | null = null;
  if (booking.status === "CANCELLED") reason = "CANCELLED";
  else if (!settings.customerCanChange) reason = "NOT_ALLOWED";
  else if (hoursLeft < 0) reason = "PASSED";
  else if (hoursLeft < settings.customerChangeHours) reason = "TOO_LATE";
  const canChange = reason === null;
  const paidOnline = booking.paymentStatus === "PAID" && ONLINE_PAID.includes(booking.paymentMethodType ?? "");
  return { canChange, canCancel: canChange && !paidOnline, reason, paidOnline };
}

export async function viewManagedBooking(tenantId: string, token: string) {
  const loaded = await load(tenantId, token);
  const { booking, settings } = loaded;
  const r = rules(loaded);
  return {
    reference: shortReference(booking.id),
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    paymentMethodLabel: booking.paymentMethodLabel,
    amount: booking.amount === null ? null : Number(booking.amount),
    date: calendarDateKey(booking.date),
    hour: booking.hour,
    minute: booking.minute ?? 0,
    time: timeLabel(booking.hour, booking.minute ?? 0),
    durationMin: booking.durationMin ?? 60,
    services: booking.services,
    customerName: booking.customerName,
    resource: { id: booking.resource.id, name: booking.resource.name, title: booking.resource.title ?? null },
    business: { name: settings.brandName, address: settings.address ?? null, mapUrl: settings.mapUrl ?? null },
    changeHours: settings.customerChangeHours,
    ...r,
  };
}

function refuse(r: ReturnType<typeof rules>, action: "change" | "cancel") {
  const msg: Record<string, string> = {
    CANCELLED: "This booking is already cancelled.",
    NOT_ALLOWED: "Please contact the business to change this booking.",
    PASSED: "This booking time has already passed.",
    TOO_LATE: "It's too close to your booking time to change it here — please contact the business.",
  };
  if (r.reason) throw new AppError(409, `BOOKING_${r.reason}`, msg[r.reason]);
  if (action === "cancel" && !r.canCancel) throw new AppError(409, "BOOKING_PAID_ONLINE", "This booking was paid online — please contact the business to cancel it. You can still change the time.");
}

async function tellMerchant(tenantId: string, title: string, body: string) {
  await createNotification({ tenantId, type: "BOOKING_CONFIRMED", title, body, link: "/booking?tab=calendar" }).catch(() => undefined);
  const settings = await getOrCreateSettings(tenantId);
  if (isValidEmail(settings.merchantEmail)) await sendEmail(settings.merchantEmail, title, body).catch(() => undefined);
}

export async function customerCancelBooking(tenantId: string, token: string) {
  const loaded = await load(tenantId, token);
  refuse(rules(loaded), "cancel");
  const { booking } = loaded;
  await cancelBooking(tenantId, booking.id);
  await tellMerchant(tenantId, "Booking cancelled by the customer", `${booking.customerName} (${booking.customerPhone}) cancelled ${formatCalendarDate(booking.date)} at ${timeLabel(booking.hour, booking.minute ?? 0)} with ${booking.resource.name}. The time is free again.`);
  return viewManagedBooking(tenantId, token);
}

export async function customerRescheduleBooking(tenantId: string, token: string, input: { date: string; hour: number; minute: number }) {
  const loaded = await load(tenantId, token);
  refuse(rules(loaded), "change");
  const { booking, settings } = loaded;
  const day = parseCalendarDate(input.date);
  if (!day) throw new AppError(400, "BAD_DATE", "Please pick a day again.");
  const key = calendarDateKey(day);
  if (key < todayKeyInTimezone(settings.timezone)) throw new AppError(400, "DAY_PASSED", "This day has already passed — please pick another day.");
  if (!isOfferedStart(settings, key, input.hour, input.minute, booking.durationMin ?? 60)) throw new AppError(400, "TIME_NOT_OFFERED", "This time isn't available — please pick one of the times shown.");
  const startsAt = new Date(zonedDateHourToUtc(key, input.hour, settings.timezone || "Asia/Qatar").getTime() + input.minute * 60000);
  if (startsAt.getTime() <= Date.now()) throw new AppError(400, "TIME_PASSED", "This time has already passed — please pick a later time.");
  try {
    await rescheduleBooking(tenantId, booking.id, key, input.hour, input.minute);
  } catch (err) {
    throw new AppError(409, "SLOT_TAKEN", err instanceof Error ? err.message : "This slot is already taken — please pick another time");
  }
  await tellMerchant(
    tenantId,
    "Booking moved by the customer",
    `${booking.customerName} (${booking.customerPhone}) moved their booking with ${booking.resource.name} from ${formatCalendarDate(booking.date)} ${timeLabel(booking.hour, booking.minute ?? 0)} to ${formatCalendarDate(day)} ${timeLabel(input.hour, input.minute)}.`
  );
  return viewManagedBooking(tenantId, token);
}
