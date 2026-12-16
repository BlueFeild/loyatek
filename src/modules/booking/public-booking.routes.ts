import { mayAskGateway } from "../../utils/gateway-check-limit";
import { Router } from "express";
import { answersInputSchema } from "./booking-questions";
import { bookingNeedsWaLogin } from "../wa-login/wa-login.routes";
import { WaLoginService } from "../wa-login/wa-login.service";
import { container } from "../../core/container";
import { keepKnownServices } from "./page-design";
import { phoneMatch } from "../../utils/phone";
import { z } from "zod";
import { prisma } from "../../config/db";
import { getOrCreateSettings, getAvailableSlots, createBooking, confirmBookingPaymentIfPaid } from "./bookings.service";
import { isModuleLive } from "../../utils/platform-config";
import { getPublicPaymentMethods } from "../checkout/myfatoorah";
import { calendarDateKey, parseCalendarDate, todayKeyInTimezone } from "../../utils/calendarDate";
import { getRates, isCurrencyCode, rateFor } from "../../utils/money";
import { discountedServicePrices, publicServicePricing } from "./service-pricing";
import { zodMessage } from "../../utils/validation";
import { bookingDurationMin, isOfferedStart } from "./slot-times";
import { customerCancelBooking, customerRescheduleBooking, viewManagedBooking } from "./booking-manage.service";
import { readBookingManageToken } from "./booking-manage-link";
import { AppError } from "../../core/errors";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { clientIp } from "../../utils/visitor-country";
import { payerView } from "../../utils/payer-view";
import { publicBookingSettings } from "../../utils/public-settings";
import { promoCodes } from "../promo/promo.wiring";

// حد للحجوزات العامة لكل جهاز (تدقيق COM-02): قبل كده أي حد كان يقدر يحجز كل المواعيد بسكريبت
const bookingLimiter = new SlidingWindowLimiter(envNumber("PUBLIC_BOOKINGS_PER_10MIN", 10), 10 * 60_000);
// كل المحاولات (حتى الغلط) قبل فحص البيانات - حد أوسع عشان العميل اللي بيصلّح الفورم مايتقفلش (OPS-R-01)
const bookingTryLimiter = new SlidingWindowLimiter(envNumber("PUBLIC_BOOKING_TRIES_PER_10MIN", 60), 10 * 60_000);

// راوتر عام بالكامل - العميل بيحجز موعد من غير حساب ولا تسجيل دخول،
// بالظبط زي منطق الكتالوج العام، والعزل بين الشركات بيتم عن طريق الـ slug
export const publicBookingRouter = Router();

async function findTenantBySlug(slug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug }, include: { branches: true } });
  // نفس منطق الكتالوج - الرابط العام يشتغل بس لو مشترك فعليًا وماكانش
  // انتهى الاشتراك
  // شغال = اشتراك (شامل أيام السماح) والحساب مش موقوف
  if (!tenant || !(await isModuleLive(tenant, "booking"))) return null;
  return tenant;
}

publicBookingRouter.get("/:slug/settings", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });

  const settings = await getOrCreateSettings(tenant.id);
  // طرق الدفع اللي العميل يختار منها (من غير اللينكات نفسها)
  const paymentMethods = await getPublicPaymentMethods(tenant.id);
  // الحقول المكتوبة في القايمة بس بتطلع للعامة (أي عمود جديد في الجدول مايتسربش لوحده)
  const publicSettings = publicBookingSettings(settings);
  // مبلغ الحجز متخزن بالدولار - الصفحة بتعرضه بعملة الشركة بالسعر ده
  const rates = await getRates();
  const currency = isCurrencyCode(tenant.displayCurrency) ? tenant.displayCurrency : "USD";
  // أسعار الخدمات الموجودة بس (بالدولار) - servicePrices = السعر النهائي بعد
  // الخصم (اللي هيتحسب فعلًا)، و servicePricing = الأصلي + % + النهائي للعرض
  const now = new Date();
  const servicePrices = discountedServicePrices(settings, now);
  const servicePricing = publicServicePricing(settings, now);
  const serviceDetails = keepKnownServices((settings.serviceDetails ?? {}) as Record<string, unknown>, settings.services);
  const whatsappLogin = { required: await bookingNeedsWaLogin(tenant) };
  // فيه أكواد خصم شغالة؟ → الصفحة تعرض خانة "عندك كود خصم؟"
  const promoCodesOn = await promoCodes.hasLive(tenant.id, "booking", now);
  res.json({ ...publicSettings, servicePrices, servicePricing, serviceDetails, paymentMethods, currency, rate: rateFor(currency, rates), whatsappLogin, promoCodes: promoCodesOn });
});

publicBookingRouter.get("/:slug/resources", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });

  const resources = await prisma.resource.findMany({ where: { tenantId: tenant.id } });
  res.json(resources);
});

publicBookingRouter.get("/:slug/slots", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });

  const { resourceId, date } = req.query as { resourceId?: string; date?: string };
  if (!resourceId || !date) return res.status(400).json({ error: "resourceId and date are required" });

  if (!parseCalendarDate(date)) return res.status(400).json({ error: "date must be YYYY-MM-DD" });

  // العميل بيغيّر ميعاده: ميعاده القديم مايتحسبش مشغول عليه
  const manageId = readBookingManageToken(typeof req.query.manage === "string" ? req.query.manage : null);
  const slots = await getAvailableSlots(tenant.id, resourceId, date, { services: servicesFromQuery(req.query.services), excludeBookingId: manageId ?? undefined });
  res.json(slots);
});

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


const createBookingSchema = z.object({
  resourceId: z.string().uuid(),
  customerName: z.string().trim().min(2).max(100),
  customerPhone: z.string().trim().min(4).max(30),
  date: z.string().max(40),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59).optional(),
  note: z.string().max(1000).optional(),
  paymentMethodId: z.string().max(64).optional(),
  // إيميل العميل (اختياري) - فاضي أو إيميل صحيح
  customerEmail: z.union([z.literal(""), z.string().trim().email().max(200)]).optional(),
  // الخدمات اللي اختارها (السعر بيتحسب على السيرفر)
  services: z.array(z.string().max(120)).max(30).optional(),
  answers: answersInputSchema,
  // توكن "الدخول بالواتساب" لو التاجر طالب تأكيد الرقم قبل الحجز
  waLoginToken: z.string().max(2000).optional(),
  // كود خصم (اختياري) - بيتحقق منه السيرفر
  promoCode: z.string().trim().max(40).optional(),
});

publicBookingRouter.post("/:slug/bookings", async (req, res) => {
  if (bookingTryLimiter.hit(clientIp(req))) return res.status(429).json({ error: "Too many bookings from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });

  const branch = tenant.branches[0];
  if (!branch) return res.status(400).json({ error: "This business has no branch set up yet" });

  const parsed = createBookingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  if (bookingLimiter.hit(clientIp(req))) {
    return res.status(429).json({ error: "Too many bookings from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  }

  // التاجر طالب تأكيد رقم الواتساب: لازم توكن سليم لنفس الرقم
  if (await bookingNeedsWaLogin(tenant)) {
    const verified = container.waLogin.readToken(tenant.id, parsed.data.waLoginToken);
    if (!verified || !WaLoginService.samePhone(verified, parsed.data.customerPhone)) {
      return res.status(401).json({ error: "Please confirm your WhatsApp number with the code first.", code: "WA_LOGIN_REQUIRED" });
    }
  }

  // العميل مايقدرش يحجز يوم فات (بتوقيت البيزنس)
  const day = parseCalendarDate(parsed.data.date);
  const bookingSettings = await getOrCreateSettings(tenant.id);
  if (day && calendarDateKey(day) < todayKeyInTimezone(bookingSettings.timezone)) {
    return res.status(400).json({ error: "This day has already passed — please pick another day." });
  }
  // الزيارة كلها (بمدة الخدمات) لازم تكون جوه ساعات الشغل (قبل كده ينفع تحجز 3 الفجر من صفحة الحجز العامة)
  if (day && !isOfferedStart(bookingSettings, calendarDateKey(day), parsed.data.hour, parsed.data.minute ?? 0, bookingDurationMin(bookingSettings, parsed.data.services))) {
    return res.status(400).json({ error: "This time isn't available — please pick one of the times shown." });
  }

  try {
    const frontendBase = process.env.FRONTEND_BASE_URL || "http://localhost:5173";
    const booking = await createBooking({
      tenantId: tenant.id,
      branchId: branch.id,
      resourceId: parsed.data.resourceId,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      date: parsed.data.date,
      hour: parsed.data.hour,
      minute: parsed.data.minute,
      note: parsed.data.note,
      paymentMethodId: parsed.data.paymentMethodId,
      customerEmail: parsed.data.customerEmail || undefined,
      services: parsed.data.services,
      answers: parsed.data.answers,
      promoCode: parsed.data.promoCode || undefined,
      // MyFatoorah v3 بيستخدم رابط رجوع واحد بس، وبيضيف paymentId له
      // تلقائيًا - إحنا اللي بنتأكد من الدفع الحقيقي بعد الرجوع
      redirectionUrlBase: `${frontendBase}/book/${req.params.slug}`,
    });
    res.status(201).json(booking);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// العميل بيرجع له من MyFatoorah بعد الدفع - بنتأكد من الحالة الحقيقية
// بالسؤال المباشر لـ MyFatoorah (بمفتاح التاجر)، مش بالثقة في أي حاجة
// جاية في الرابط
publicBookingRouter.get("/:slug/bookings/:id/payment-status", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });

  const booking = await prisma.booking.findFirst({ where: { id: req.params.id, tenantId: tenant.id }, include: { resource: true } });
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  const paymentId = req.query.paymentId as string | undefined;
  // SkipCash: بنسأل برقم الدفعة المتخزن عندنا (مش محتاجين paymentId في الرابط)
  if (booking.paymentStatus === "AWAITING_PAYMENT" && (paymentId || booking.paymentMethodType === "SKIPCASH") && mayAskGateway(req, booking.id)) {
    try {
      const updated = await confirmBookingPaymentIfPaid(booking.id, paymentId);
      return res.json(payerView(updated));
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
  }

  res.json(payerView(booking));
});

// كان فيه "حجوزاتي برقم التليفون" من غير أي تحقق: أي حد يكتب آخر 8 أرقام من رقم عميل
// كان بيشوف اسمه وإيميله وملاحظاته وروابط الدفع. محدش في الواجهة بيستخدمه → اتقفل (تدقيق أمني 2026-11-23)
// --- العميل بيغيّر / بيلغي حجزه من اللينك (booking-manage.service.ts) ---
const manageLimiter = new SlidingWindowLimiter(envNumber("PUBLIC_BOOKING_CHANGES_PER_10MIN", 30), 10 * 60_000);
const manageMoveSchema = z.object({ date: z.string().max(40), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59).default(0) });

function manageError(res: import("express").Response, err: unknown) {
  if (err instanceof AppError) return res.status(err.status).json({ error: err.message, code: err.code });
  throw err;
}

publicBookingRouter.get("/:slug/manage/:token", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });
  try {
    res.json(await viewManagedBooking(tenant.id, req.params.token));
  } catch (err) {
    manageError(res, err);
  }
});

publicBookingRouter.post("/:slug/manage/:token/cancel", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });
  if (manageLimiter.hit(clientIp(req))) return res.status(429).json({ error: "Too many changes from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  try {
    res.json(await customerCancelBooking(tenant.id, req.params.token));
  } catch (err) {
    manageError(res, err);
  }
});

publicBookingRouter.post("/:slug/manage/:token/reschedule", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Booking page not found" });
  if (manageLimiter.hit(clientIp(req))) return res.status(429).json({ error: "Too many changes from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  const parsed = manageMoveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  try {
    res.json(await customerRescheduleBooking(tenant.id, req.params.token, parsed.data));
  } catch (err) {
    manageError(res, err);
  }
});

publicBookingRouter.get("/:slug/my-bookings", (_req, res) => {
  res.status(410).json({ error: "This lookup is no longer available" });
});
