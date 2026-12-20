import { AppError } from "../../core/errors";
import { Router } from "express";
import { DISCOUNT_MAX_PCT, DISCOUNT_MIN_PCT, readServiceDiscounts } from "../../utils/discount";
import { keepKnownServices, pageDesignFields } from "./page-design";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import {
  getOrCreateSettings,
  updateSettings,
  getAvailableSlots,
  createBooking,
  confirmBookingPaymentIfPaid,
  markBookingPaidManually,
  cancelBooking,
  rescheduleBooking,
  getBookingStats,
} from "./bookings.service";
import { listBookings } from "./bookings-list";
import { parseCalendarDate } from "../../utils/calendarDate";
import { isValidTimeZone } from "../../utils/timezone";
import { holidaysSchema, weeklyHoursSchema } from "./opening-hours";
import { answersInputSchema, questionsSchema } from "./booking-questions";
import { imageDataUrlSchema } from "../../utils/image-data-url";

export const bookingsRouter = Router();

bookingsRouter.use(requireAuth);

// --- Settings ---

bookingsRouter.get("/settings", async (req, res) => {
  const settings = await getOrCreateSettings(req.auth!.tenantId);
  res.json(settings);
});

const updateSettingsSchema = z.object({
  industry: z.string().optional(),
  brandName: z.string().optional(),
  logoDataUrl: imageDataUrlSchema().nullable().optional(),
  services: z.array(z.string().max(120)).max(200).optional(),
  // سعر كل خدمة بالدولار (الفرونت بيحوّل من عملة الشركة)
  servicePrices: z.record(z.string().max(120), z.number().min(0).max(1_000_000)).optional(),
  // خصم كل خدمة: نسبة 1-90 + تاريخ انتهاء اختياري (null = مفتوح)
  serviceDiscounts: z
    .record(z.string().max(120), z.object({ pct: z.number().int().min(DISCOUNT_MIN_PCT).max(DISCOUNT_MAX_PCT), endsAt: z.string().datetime({ offset: true }).nullable().optional() }))
    .optional(),
  openHour: z.number().int().min(0).max(23).optional(),
  closeHour: z.number().int().min(1).max(24).optional(),
  disabledHours: z.array(z.number().int()).max(24).optional(),
  // مواعيد كل يوم لوحده + أيام الإجازة
  weeklyHours: weeklyHoursSchema.optional(),
  holidays: holidaysSchema.optional(),
  slotDurationMin: z.number().int().min(5).optional(),
  bufferMin: z.number().int().min(0).optional(),
  peakFlag: z.boolean().optional(),
  waAutomation: z.boolean().optional(),
  waTemplate: z.string().optional(),
  allocationMode: z.enum(["staff", "asset"]).optional(),
  themeColor: z.string().optional(),
  paymentRequired: z.boolean().optional(),
  paymentAmount: z.number().min(0).optional(),
  // إشعار التاجر بكل حجز (واتساب على رقمه / إيميل)
  merchantWhatsapp: z.string().max(32).optional(),
  merchantEmail: z.union([z.literal(""), z.string().trim().email().max(200)]).optional(),
  waMerchantTemplate: z.string().max(1000).optional(),
  askCustomerEmail: z.boolean().optional(),
  // قوالب الواتساب المعتمدة + التذكير قبل الميعاد
  waTemplateLang: z.enum(["en", "ar"]).optional(),
  reminderEnabled: z.boolean().optional(),
  reminderHoursBefore: z.number().int().min(1).max(72).optional(),
  timezone: z.string().refine(isValidTimeZone, "Unknown time zone").optional(),
  // أسئلة قبل الحجز (ممكن تزوّد السعر)
  questions: questionsSchema.optional(),
  // العنوان + لينك الخريطة (https بس) + العميل يغيّر/يلغي بنفسه
  address: z.string().trim().max(300).nullable().optional(),
  mapUrl: z.union([z.literal(""), z.string().trim().max(500).url().refine((u) => u.startsWith("https://"), "The map link must start with https://")]).nullable().optional(),
  customerCanChange: z.boolean().optional(),
  customerChangeHours: z.number().int().min(0).max(168).optional(),
  // شكل صفحة الحجز (القالب، اللون، الغلاف، صور الخدمات)
  ...pageDesignFields,
});

bookingsRouter.patch("/settings", requireRole("OWNER", "ADMIN", "MANAGER"), async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const data = { ...parsed.data };
  // تفاصيل خدمة مش موجودة في القائمة مابتتحفظش
  if (data.serviceDetails || data.serviceDiscounts) {
    const services = data.services ?? (await getOrCreateSettings(req.auth!.tenantId)).services;
    if (data.serviceDetails) data.serviceDetails = keepKnownServices(data.serviceDetails, services);
    // خصم لخدمة مش موجودة بيتشال (زي servicePrices)
    if (data.serviceDiscounts) data.serviceDiscounts = readServiceDiscounts(data.serviceDiscounts, services);
  }
  const settings = await updateSettings(req.auth!.tenantId, data);
  res.json(settings);
});

// --- Availability ---

// ?services=["Check-up","X-ray"] (JSON) → المواعيد بتتحسب على مدة الخدمات دي
function servicesFromQuery(raw: unknown): string[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 30) : undefined;
  } catch {
    return undefined;
  }
}

bookingsRouter.get("/slots", async (req, res) => {
  const { resourceId, date } = req.query as { resourceId?: string; date?: string };
  if (!resourceId || !date) return res.status(400).json({ error: "resourceId and date are required" });

  if (!parseCalendarDate(date)) return res.status(400).json({ error: "date must be YYYY-MM-DD" });

  const exclude = typeof req.query.excludeBookingId === "string" ? req.query.excludeBookingId : undefined;
  const slots = await getAvailableSlots(req.auth!.tenantId, resourceId, date, { services: servicesFromQuery(req.query.services), excludeBookingId: exclude });
  res.json(slots);
});

// --- Bookings ---

bookingsRouter.get("/", async (req, res) => {
  const phone = req.query.phone as string | undefined;
  res.json(await listBookings(req.auth!.tenantId, phone));
});

const createBookingSchema = z.object({
  branchId: z.string().uuid(),
  resourceId: z.string().uuid(),
  customerName: z.string().trim().min(2).max(100),
  customerPhone: z.string().trim().min(4).max(30),
  date: z.string().max(40),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59).optional(),
  note: z.string().max(1000).optional(),
  paymentMethodId: z.string().max(64).optional(),
  // الخدمات اللي اختارها (السعر بيتحسب على السيرفر)
  services: z.array(z.string().max(120)).max(30).optional(),
  answers: answersInputSchema,
});

bookingsRouter.post("/",requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = createBookingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const frontendBase = process.env.FRONTEND_BASE_URL || "http://localhost:5173";
    const booking = await createBooking({
      tenantId: req.auth!.tenantId,
      branchId: parsed.data.branchId,
      resourceId: parsed.data.resourceId,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      date: parsed.data.date,
      hour: parsed.data.hour,
      minute: parsed.data.minute,
      note: parsed.data.note,
      paymentMethodId: parsed.data.paymentMethodId,
      services: parsed.data.services,
      answers: parsed.data.answers,
      redirectionUrlBase: `${frontendBase}/booking`,
    });
    res.status(201).json(booking);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// العميل بيرجع بعد الدفع (لو حجز اتعمل من داشبورد التاجر نفسه) - نفس
// منطق النسخة العامة بالظبط
bookingsRouter.get("/:id/payment-status", async (req, res) => {
  const booking = await prisma.booking.findFirst({ where: { id: req.params.id, tenantId: req.auth!.tenantId } });
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  const paymentId = req.query.paymentId as string | undefined;
  // SkipCash: بنسأل برقم الدفعة المتخزن عندنا (مش محتاجين paymentId في الرابط)
  if (booking.paymentStatus === "AWAITING_PAYMENT" && (paymentId || booking.paymentMethodType === "SKIPCASH")) {
    try {
      const updated = await confirmBookingPaymentIfPaid(booking.id, paymentId);
      return res.json(updated);
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
  }

  res.json(booking);
});

bookingsRouter.post("/:id/mark-paid", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  try {
    res.json(await markBookingPaidManually(req.auth!.tenantId, req.params.id));
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    res.status(400).json({ error: err.message });
  }
});

bookingsRouter.post("/:id/cancel", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  try {
    // افتراضيًا العميل بيوصله "تم إلغاء حجزك" - التاجر يقدر يبعت {notifyCustomer: false}
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) : null;
    const booking = await cancelBooking(req.auth!.tenantId, req.params.id, { notifyCustomer: req.body?.notifyCustomer !== false, reason });
    res.json(booking);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

const rescheduleSchema = z.object({
  date: z.string(),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59).optional(),
  // افتراضيًا العميل بيوصله "تم تغيير موعد حجزك" + رسالة اختيارية من التاجر
  notifyCustomer: z.boolean().optional(),
  reason: z.string().max(300).optional(),
});

bookingsRouter.post("/:id/reschedule", requireRole("OWNER", "ADMIN", "MANAGER", "STAFF"), async (req, res) => {
  const parsed = rescheduleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const booking = await rescheduleBooking(req.auth!.tenantId, req.params.id, parsed.data.date, parsed.data.hour, parsed.data.minute ?? 0, {
      notifyCustomer: parsed.data.notifyCustomer !== false,
      reason: parsed.data.reason?.trim() || null,
    });
    res.json(booking);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// --- Stats ---

bookingsRouter.get("/stats", async (req, res) => {
  const branchId = req.query.branchId as string;
  if (!branchId) return res.status(400).json({ error: "branchId is required" });

  const stats = await getBookingStats(req.auth!.tenantId, branchId);
  res.json(stats);
});
