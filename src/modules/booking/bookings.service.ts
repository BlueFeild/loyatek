import { defaultBrand } from "../../utils/default-brand";
import { Prisma } from "@prisma/client";
import { sendAutoSmsLater } from "../sms/sms-auto";
import { answersText, resolveAnswers } from "./booking-questions";
const DbNull = Prisma.DbNull;
import { prisma } from "../../config/db";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTestMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { sendBookingTemplate, type TemplateLang } from "../whatsapp/booking-templates";
import { renderMessageTemplate } from "../../utils/messageTemplate";
import { createNotification } from "../notifications/notifications.service";
import { startTenantPayment, getTenantPaymentMethods, verifyTenantGatewayPayment } from "../checkout/myfatoorah";
import { chargeFor, confirmsOnOrder, isTransfer, paymentInstructionsFor, pickPaymentMethod, shortReference, type PaymentMethod } from "../payment-settings/payment-methods";
import { calendarDateKey, formatCalendarDate, parseCalendarDate, todayCalendarDate, todayKeyInTimezone } from "../../utils/calendarDate";
import { dayRange, openHoursForDay, weeklyOpenHours } from "./opening-hours";
import { isValidEmail, sendEmail } from "../../utils/email";
import { getTenantMoney } from "../../utils/money";
import { notifyAwaitingTransfer } from "../payment-proof/payment-proof.wiring";
import { computeBookingAmount, hasPricedServices } from "./service-pricing";
import { emitEvent } from "../integrations/events";
import { bookingEventData } from "../integrations/event-data";
import { assertTenantOwns } from "../../utils/tenant-owned";
import { zeroOnUniqueClash } from "../../utils/prisma-errors";
import { AppError } from "../../core/errors";
import { AUTO_GATEWAYS, askGateway, forEachPage, recheckCancelled } from "../payments/unpaid-sweep";
import { promoCodes } from "../promo/promo.wiring";
import { bookingDurationMin, bookingRange, nowMinuteInTimezone, overlaps, slotTimes, timeLabel, type TakenRange } from "./slot-times";
import { bookingManageUrl } from "./booking-manage-link";
import { notifyBookingCancelledLater, notifyBookingMovedLater } from "./booking-cancel-notify";

// إعدادات الحجز لكل شركة - بتتنشئ تلقائيًا بقيم افتراضية أول مرة
export async function getOrCreateSettings(tenantId: string) {
  const existing = await prisma.bookingSettings.findUnique({ where: { tenantId } });
  if (existing) return existing;
  // أول زيارة: طلبين في نفس اللحظة ممكن يحاولوا يعملوا الصف → اللي يتأخر يقرا اللي اتعمل
  try {
    return await prisma.bookingSettings.create({ data: { tenantId, brandName: await defaultBrand(tenantId) } });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
    return prisma.bookingSettings.findUniqueOrThrow({ where: { tenantId } });
  }
}

interface UpdateSettingsInput {
  industry?: string;
  brandName?: string;
  logoDataUrl?: string | null;
  services?: string[];
  servicePrices?: Record<string, number>;
  serviceDiscounts?: Record<string, { pct: number; endsAt?: string | null }>;
  openHour?: number;
  closeHour?: number;
  disabledHours?: number[];
  // مواعيد كل يوم لوحده (null = يوم مقفول) + أيام الإجازة - شوفي opening-hours.ts
  weeklyHours?: Record<string, { open: number; close: number } | null> | null;
  holidays?: string[];
  slotDurationMin?: number;
  bufferMin?: number;
  peakFlag?: boolean;
  waAutomation?: boolean;
  waTemplate?: string;
  allocationMode?: string;
  themeColor?: string;
  paymentRequired?: boolean;
  paymentAmount?: number;
  merchantWhatsapp?: string;
  merchantEmail?: string;
  waMerchantTemplate?: string;
  askCustomerEmail?: boolean;
  waTemplateLang?: string;
  reminderEnabled?: boolean;
  reminderHoursBefore?: number;
  timezone?: string;
  // شكل صفحة الحجز
  pageTemplate?: string;
  pageStyle?: { accent?: string | null; font?: string };
  coverDataUrl?: string | null;
  heroTitle?: string;
  heroSubtitle?: string;
  serviceDetails?: Record<string, unknown>;
  questions?: unknown[];
}

export async function updateSettings(tenantId: string, data: UpdateSettingsInput) {
  await getOrCreateSettings(tenantId); // يضمن وجود صف قبل التحديث
  // weeklyHours = null → يرجع لنفس المواعيد كل يوم (عمود JSON محتاج DbNull)
  const { weeklyHours, ...rest } = data;
  const patch = { ...rest, ...(weeklyHours === undefined ? {} : { weeklyHours: weeklyHours === null ? DbNull : weeklyHours }) };
  return prisma.bookingSettings.update({ where: { tenantId }, data: patch as Prisma.BookingSettingsUpdateInput });
}

// الأماكن المتاحة فعليًا لمورد معيّن في يوم معيّن - بناءً على إعدادات
// ساعات العمل الحقيقية، مطروح منها الساعات المعطّلة والحجوزات
// الموجودة بالفعل. مش قائمة ثابتة.
// services = الخدمات اللي العميل اختارها (مدتها بتحدد الميعاد فاضي ولا لأ)، excludeBookingId = لما بنغيّر ميعاد
// حجز موجود (ميعاده القديم مايعتبرش مشغول عليه هو)
export async function getAvailableSlots(tenantId: string, resourceId: string, date: string | Date, opts: { services?: string[]; durationMin?: number; excludeBookingId?: string } = {}) {
  // من غير اللوجو والغلاف وباقي صور الصفحة (OPS-R-13)
  const settings =
    (await prisma.bookingSettings.findUnique({
      where: { tenantId },
      select: { openHour: true, closeHour: true, disabledHours: true, weeklyHours: true, holidays: true, slotDurationMin: true, services: true, serviceDetails: true, timezone: true },
    })) ?? (await getOrCreateSettings(tenantId));
  const dayStart = requireCalendarDate(date);
  const taken = await takenRanges(tenantId, resourceId, dayStart, opts.excludeBookingId);
  const key = calendarDateKey(dayStart);
  const nowMinute = key === todayKeyInTimezone(settings.timezone) ? nowMinuteInTimezone(settings.timezone) : key < todayKeyInTimezone(settings.timezone) ? 24 * 60 : null;
  const duration = opts.durationMin ?? bookingDurationMin(settings, opts.services);
  // مواعيد اليوم ده بالذات (يوم إجازة / مقفول = مفيش مواعيد)
  return slotTimes(settings, key, taken, duration, nowMinute);
}

async function takenRanges(tenantId: string, resourceId: string, day: Date, excludeBookingId?: string, db: Pick<typeof prisma, "booking"> = prisma): Promise<TakenRange[]> {
  const rows = await db.booking.findMany({
    where: { tenantId, resourceId, date: day, status: { not: "CANCELLED" }, ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}) },
    select: { hour: true, minute: true, durationMin: true },
  });
  return rows.map(bookingRange);
}

// قفل لكل (مورد + يوم) جوه الـ transaction: حجزين في نفس اللحظة مايتداخلوش (9:00 لمدة ساعة و 9:30)
async function lockResourceDay(tx: Prisma.TransactionClient, resourceId: string, day: Date) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"booking:" + resourceId + ":" + calendarDateKey(day)}))`;
}

const SLOT_TAKEN = "SLOT_TAKEN";
async function assertFree(tx: Prisma.TransactionClient, tenantId: string, resourceId: string, day: Date, mine: TakenRange, excludeBookingId?: string) {
  await lockResourceDay(tx, resourceId, day);
  const taken = await takenRanges(tenantId, resourceId, day, excludeBookingId, tx);
  if (taken.some((b) => overlaps(mine, b))) throw Object.assign(new Error(SLOT_TAKEN), { code: SLOT_TAKEN });
}

interface CreateBookingInput {
  tenantId: string;
  branchId: string;
  resourceId: string;
  customerName: string;
  customerPhone: string;
  // يوم الحجز "YYYY-MM-DD" (يوم تقويم - شوفي utils/calendarDate.ts)
  date: string | Date;
  hour: number;
  // دقيقة البداية (9:30 = hour 9 + minute 30) - القديم من غير دقيقة = 0
  minute?: number;
  note?: string;
  // إيميل العميل (اختياري) - بيوصله تأكيد الحجز بالإيميل لو Resend متظبط
  customerEmail?: string;
  // الخدمات اللي العميل اختارها (أسماء من إعدادات الحجز)
  services?: string[];
  // إجابات أسئلة الحجز {questionId: optionId} (booking-questions.ts)
  answers?: Record<string, string>;
  // كود خصم من صفحة الحجز (modules/promo) - الخصم بيتحسب هنا على السيرفر بس
  promoCode?: string;
}

function requireCalendarDate(value: string | Date) {
  const day = parseCalendarDate(value);
  if (!day) throw new Error("Invalid date — please pick a day again");
  return day;
}

const metaUnreachable = (r: { ok: boolean; error?: string } | null | undefined) => Boolean(r && !r.ok && r.error?.startsWith("Could not reach Meta"));

// خطوات "تأكيد" الحجز الحقيقية - واتساب + إشعار داخلي. بتتنفّذ فورًا
// لو الدفع مش مفعّل، أو بس بعد ما الدفع يتأكد فعليًا لو مفعّل - عشان
// التاجر ميتاكدش من حجز حد لسه ما دفعش
async function runBookingConfirmationSideEffects(
  booking: { id: string; tenantId?: string; resourceId: string; customerName: string; customerPhone: string; customerEmail?: string | null; paymentMethodLabel?: string | null; date: Date; hour: number; minute?: number; services?: string[]; answers?: unknown },
  tenantId: string,
  resourceName: string
) {
  let whatsappConfirmationSent = false;
  const bookingSettings = await getOrCreateSettings(tenantId);
  const waSettings = await getOrCreateWhatsappSettings(tenantId);
  const digits = (v: string) => v.replace(/[^\d]/g, "");
  // رقم مقدم الخدمة اللي العميل يكلمه: رقم التاجر، وإلا رقم واتساب البيزنس نفسه
  const providerPhoneDigits = digits(bookingSettings.merchantWhatsapp ?? "") || digits(waSettings.displayPhoneNumber ?? "");
  const vars = {
    name: booking.customerName,
    phone: booking.customerPhone,
    resource: resourceName,
    date: formatCalendarDate(booking.date),
    time: timeLabel(booking.hour, booking.minute ?? 0),
    payment: booking.paymentMethodLabel ?? "—",
    // Meta مابتقبلش متغير فاضي في القالب
    services: [(booking.services ?? []).join(", "), answersText(booking.answers)].filter(Boolean).join(" · ") || "Appointment",
    business: bookingSettings.brandName,
    reference: shortReference(booking.id),
    provider_phone: providerPhoneDigits ? `+${providerPhoneDigits}` : "—",
    address: bookingSettings.address?.trim() || "—",
    map: bookingSettings.mapUrl?.trim() || "—",
    manage_link: bookingSettings.customerCanChange ? (await bookingManageUrl(tenantId, booking.id)) ?? "—" : "—",
  };
  // نفس القيم بالأسامي اللي ممكن التاجر يكتبها في رسالته
  const allVars = { ...vars, customer_name: vars.name, provider_name: vars.business, service_type: vars.services, specialist: vars.resource };
  const lang: TemplateLang = bookingSettings.waTemplateLang === "ar" ? "ar" : "en";
  const templateValues = { ...allVars };
  // نص حر + تسجيله في Team Inbox
  async function sendText(to: string, text: string, contactName?: string) {
    const r = await sendWhatsappTextMessage(waSettings.metaAccessToken!, waSettings.metaPhoneNumberId!, to, text);
    await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: to, contactName, body: text, kind: "text", waMessageId: r.messageId, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.error });
    return r;
  }
  // العنوان ولينك "غيّر / الغي" بيتضافوا آخر الرسالة لو التاجر ماحطهمش بنفسه في نصه
  function withExtras(text: string, template: string) {
    const lines = [text];
    if (vars.address !== "—" && !template.includes("{address}")) lines.push(`📍 ${vars.address}${vars.map !== "—" && !template.includes("{map}") ? ` ${vars.map}` : ""}`);
    if (vars.manage_link !== "—" && !template.includes("{manage_link}")) lines.push(`Change or cancel / تغيير أو إلغاء: ${vars.manage_link}`);
    return lines.join("\n");
  }
  try {
    const waReady = waSettings.isConnected && waSettings.metaAccessToken && waSettings.metaPhoneNumberId;
    if (bookingSettings.waAutomation && waReady) {
      const phone = digits(booking.customerPhone);
      // 1) القالب المعتمد (بيوصل لأي رقم). 2) لو لسه مش معتمد: رسالة التاجر
      // كنص حر (بتوصل بس جوه نافذة الـ24 ساعة). 3) آخر حل: hello_world
      // ميتا مابتردش: مانجرّبش الباقي (العميل واقف مستني، والرسالة ممكن تكون وصلت فعلًا) - PRD-R-11
      let result = await sendBookingTemplate(tenantId, "BOOKING_CONFIRMATION", lang, phone, templateValues, booking.customerName);
      if (!result?.ok && !metaUnreachable(result)) result = await sendText(phone, withExtras(renderMessageTemplate(bookingSettings.waTemplate, allVars), bookingSettings.waTemplate), booking.customerName);
      if (result && !result.ok && !metaUnreachable(result)) result = await sendWhatsappTestMessage(waSettings.metaAccessToken!, waSettings.metaPhoneNumberId!, phone);
      whatsappConfirmationSent = Boolean(result?.ok);
    }
    // إشعار واتساب للتاجر نفسه (رقمه هو) بكل حجز جديد: القالب المعتمد
    // BOOKING_MERCHANT_ALERT لو موجود، وإلا نص حر (جوه نافذة الـ24 ساعة بس)
    if (waReady && digits(bookingSettings.merchantWhatsapp)) {
      const to = digits(bookingSettings.merchantWhatsapp);
      let result = await sendBookingTemplate(tenantId, "BOOKING_MERCHANT_ALERT", lang, to, templateValues);
      if (!result?.ok && !metaUnreachable(result) && bookingSettings.waMerchantTemplate.trim()) result = await sendText(to, renderMessageTemplate(bookingSettings.waMerchantTemplate, allVars));
      if (result && !result.ok) console.warn(`[booking] merchant WhatsApp notification not delivered for tenant ${tenantId}: ${result.error}`);
    }
  } catch {
    // فشل الإرسال ميوقفش نجاح الحجز نفسه - ده feature إضافي مش أساسي
  }
  // SMS تلقائي (لو التاجر مفعّله): دايمًا أو بس لو الواتساب ماوصلش
  sendAutoSmsLater(tenantId, "booking_confirmed", booking.customerPhone, { name: booking.customerName, business: vars.business, date: vars.date, time: vars.time, link: vars.manage_link === "—" ? "" : vars.manage_link }, { whatsappDelivered: whatsappConfirmationSent, ref: booking.id });

  // إيميلات (لو Resend متظبط في Railway): للتاجر بكل حجز، وللعميل لو كتب إيميله
  try {
    const when = `${vars.date} at ${vars.time}`;
    if (isValidEmail(bookingSettings.merchantEmail)) {
      await sendEmail(
        bookingSettings.merchantEmail,
        `New booking — ${booking.customerName}, ${when}`,
        renderMessageTemplate(bookingSettings.waMerchantTemplate, allVars) || `New booking: ${booking.customerName} (${booking.customerPhone}) — ${vars.services} with ${resourceName}, ${when} (ref ${vars.reference})`
      );
    }
    if (isValidEmail(booking.customerEmail)) {
      await sendEmail(
        booking.customerEmail,
        `Booking request received — ${vars.services} at ${bookingSettings.brandName}, ${when}`,
        withExtras(renderMessageTemplate(bookingSettings.waTemplate, allVars) || `Your booking at ${bookingSettings.brandName} is confirmed for ${when}.`, bookingSettings.waTemplate)
      );
    }
  } catch {
    // best effort
  }

  await createNotification({
    tenantId,
    type: "BOOKING_CONFIRMED",
    title: "New booking confirmed",
    body: `${booking.customerName} booked ${resourceName} on ${formatCalendarDate(booking.date)} at ${vars.time}`,
    link: "/booking",
  }).catch((err) => console.warn(`[booking] notification not saved: ${(err as Error)?.message}`)); // الحجز اتحفظ خلاص

  return whatsappConfirmationSent;
}

// إنشاء حجز فعلي - الـ unique constraint على (resourceId, date, hour) بيمنع
// تعارض الحجز على مستوى قاعدة البيانات نفسها، مش بس فحص في الكود.
// redirectionUrlBase من غير أي query params - بنضيف bookingId بعد ما
// الحجز يتحفظ فعليًا ونعرف الـ id بتاعه
// حجز جديد + حدث booking.created للـ webhooks الخارجية
export async function createBooking(input: CreateBookingInput & { redirectionUrlBase?: string; paymentMethodId?: string }) {
  const booking = await createBookingInner(input);
  emitEvent(input.tenantId, "booking.created", bookingEventData(booking));
  const settings = await getOrCreateSettings(input.tenantId);
  const manageUrl = settings.customerCanChange && booking.status !== "CANCELLED" ? await bookingManageUrl(input.tenantId, booking.id) : null;
  return { ...booking, manageUrl };
}

async function createBookingInner(input: CreateBookingInput & { redirectionUrlBase?: string; paymentMethodId?: string }) {
  const dayStart = requireCalendarDate(input.date);
  // المورد (والفرع) لازم يكونوا تبع نفس الشركة - غير كده أي حد (حتى من
  // صفحة الحجز العامة) يقدر يحجز/يقفل ميعاد على مورد شركة تانية
  await assertTenantOwns(input.tenantId, { branchIds: [input.branchId], resourceIds: [input.resourceId] });

  const settings = await getOrCreateSettings(input.tenantId);
  // يوم إجازة / اليوم ده مقفول
  if (!dayRange(settings, calendarDateKey(dayStart))) throw new Error("We're closed on this day — please pick another day.");
  // المبلغ = مجموع أسعار الخدمات اللي اختارها (من الأسعار المحفوظة)، أو
  // المبلغ الثابت لو مفيش خدمات بسعر
  const pricing = computeBookingAmount(settings, input.services);
  // مدة الحجز = مدة الخدمات اللي اختارها (slot-times.ts)
  const minute = input.minute ?? 0;
  const durationMin = bookingDurationMin(settings, pricing.services);
  const mine = { start: input.hour * 60 + minute, end: input.hour * 60 + minute + durationMin };
  if (settings.paymentRequired && hasPricedServices(settings.servicePrices, settings.services) && pricing.services.length === 0) {
    throw new Error("Please choose at least one service.");
  }
  // أسئلة الحجز: إجابة ممكن تزوّد السعر (حجم العربية مثلًا)
  const asked = resolveAnswers(settings.questions, input.answers);
  const fullAmount = Math.round((pricing.amount + asked.extraUsd) * 1e6) / 1e6;
  // كود الخصم: على الإجمالي كله (الخدمات + زيادات الأسئلة). كود غلط/منتهي = 400 برسالة واضحة
  const promo = input.promoCode?.trim() ? await promoCodes.resolve(input.tenantId, "booking", input.promoCode, fullAmount) : null;
  const amount = promo ? promo.totalUsd : fullAmount;
  // الدفع مفعّل بمبلغ صفر = مفيش حاجة تتدفع، فبيتعامل كحجز مجاني عادي
  const paymentOn = settings.paymentRequired && amount > 0;

  // بنختار طريقة الدفع قبل ما نحجز المكان - عشان اختيار غلط مايسيبش
  // ميعاد محجوز من غير ما حد يقدر يدفع
  let method: PaymentMethod | null = null;
  if (paymentOn) {
    const methods = await getTenantPaymentMethods(input.tenantId);
    if (methods.length === 0) throw new Error("This business hasn't set up a payment method yet.");
    method = pickPaymentMethod(methods, input.paymentMethodId);
    if (!method) throw new Error("Please choose one of the available payment methods.");
  }

  let booking;
  try {
    // الحجز + استخدام الكود في transaction واحدة: الميعاد اتاخد أو الكود خلص = ولا حاجة تتحفظ
    booking = await prisma.$transaction(async (tx) => {
      await assertFree(tx, input.tenantId, input.resourceId, dayStart, mine);
      const created = await tx.booking.create({
        data: {
          tenantId: input.tenantId,
          branchId: input.branchId,
          resourceId: input.resourceId,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          customerEmail: isValidEmail(input.customerEmail) ? input.customerEmail.trim() : null,
          date: dayStart,
          hour: input.hour,
          minute,
          durationMin,
          note: input.note,
          services: pricing.services,
          ...(asked.answers.length ? { answers: asked.answers } : {}),
          paymentStatus: paymentOn ? "AWAITING_PAYMENT" : "NOT_REQUIRED",
          amount: paymentOn ? amount : null,
          promoCode: promo?.code ?? null,
          discountUsd: promo ? promo.discountUsd : null,
          paymentMethodType: method?.type ?? null,
          paymentMethodLabel: method?.label ?? null,
        },
        include: { resource: true },
      });
      if (promo) await promoCodes.redeem(tx, input.tenantId, "booking", promo, created.id);
      return created;
    });
  } catch (err: unknown) {
    if (typeof err === "object" && err !== null && "code" in err && ((err as { code: string }).code === "P2002" || (err as { code: string }).code === SLOT_TAKEN)) {
      throw new Error("This slot was just booked by someone else — please pick another time");
    }
    throw err;
  }

  // من غير دفع - نفس السلوك القديم بالظبط، تأكيد فوري
  if (!paymentOn || !method) {
    const whatsappConfirmationSent = await runBookingConfirmationSideEffects(booking, input.tenantId, booking.resource.name);
    return { ...booking, whatsappConfirmationSent, paymentUrl: null, paymentError: null, paymentInstructions: null };
  }

  // المبلغ متخزن بالدولار - العميل بيدفع بعملة الشركة بسعر الصرف الحالي
  const money = await getTenantMoney(input.tenantId);
  // (أو بعملة طريقة الدفع نفسها لو التاجر محددها - InstaPay بالجنيه مثلًا)
  const charge = chargeFor(method, amount, money);
  const paymentInstructions = paymentInstructionsFor(method, charge, booking.id);
  await prisma.booking.update({ where: { id: booking.id }, data: { payAmount: charge.amount, payCurrency: charge.currency } });

  // كاش عند الوصول: الميعاد بيتأكد فورًا (واتساب + إشعار)، والفلوس
  // بتتدفع في المكان - التاجر يدوس "Mark paid" لما يستلم
  if (confirmsOnOrder(method.type)) {
    const whatsappConfirmationSent = await runBookingConfirmationSideEffects(booking, input.tenantId, booking.resource.name);
    return { ...booking, whatsappConfirmationSent, paymentUrl: null, paymentError: null, paymentInstructions };
  }

  // تحويل بنكي: الميعاد محجوز بحالة AWAITING_PAYMENT، والعميل بيشوف
  // بيانات التحويل. بيتأكد لما التاجر يدوس "Mark paid"
  if (isTransfer(method.type)) {
    notifyAwaitingTransfer("booking", booking.id);
    return { ...booking, whatsappConfirmationSent: false, paymentUrl: null, paymentError: null, paymentInstructions };
  }

  // MyFatoorah أو لينك دفع - الحجز محفوظ فعليًا بحالة AWAITING_PAYMENT
  // (المكان محجوز فعليًا بفضل الـ unique constraint)، وبيتأكد بس بعد
  // ما الدفع ينجح (MyFatoorah تلقائي / اللينك بـ "Mark paid")
  const payment = await startTenantPayment(input.tenantId, method, {
    amount: charge.amount,
    currency: charge.currency,
    redirectionUrl: `${input.redirectionUrlBase ?? ""}?bookingId=${booking.id}`,
    reference: booking.id,
    customer: { name: input.customerName, phone: input.customerPhone, email: input.customerEmail },
  });

  if (!payment.ok) {
    // الدفع مابدأش خالص = الميعاد يرجع متاح على طول (تدقيق COM-02) بدل ما يفضل محجوز للأبد
    await prisma.booking.updateMany({ where: { id: booking.id, paymentStatus: "AWAITING_PAYMENT" }, data: { status: "CANCELLED" } });
    if (booking.promoCode) await promoCodes.release(input.tenantId, "booking", booking.id);
    return { ...booking, status: "CANCELLED" as const, whatsappConfirmationSent: false, paymentUrl: null, paymentError: payment.error, paymentInstructions: null };
  }

  const updated = await prisma.booking.update({
    where: { id: booking.id },
    data: { myFatoorahInvoiceId: payment.invoiceId, myFatoorahPaymentUrl: payment.paymentUrl },
    include: { resource: true },
  });

  if (method.type === "LINK") notifyAwaitingTransfer("booking", booking.id);
  return { ...updated, whatsappConfirmationSent: false, paymentUrl: payment.paymentUrl, paymentError: null, paymentInstructions: null };
}

// بيتأكد من حالة دفع حجز حقيقي بالسؤال المباشر للبوابة (SkipCash / MyFatoorah بمفتاح
// التاجر نفسه)، ولو الدفع نجح فعليًا بيأكّد الحجز (واتساب + إشعار) -
// أول مرة بس، مش في كل استعلام. SkipCash مش محتاج paymentId من الرابط (رقم الدفعة متخزن عندنا)
export async function confirmBookingPaymentIfPaid(bookingId: string, paymentIdFromQuery?: string | null) {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, include: { resource: true } });
  if (!booking) throw new Error("Booking not found");

  if (booking.paymentStatus === "PAID") return { ...booking, whatsappConfirmationSent: false };
  if (booking.paymentStatus !== "AWAITING_PAYMENT") return { ...booking, whatsappConfirmationSent: false };

  // الدفعة لازم تخص فاتورة/دفعة الحجز ده، ومتكونش اتستخدمت لحجز تاني قبل كده
  const check = await verifyTenantGatewayPayment(booking.tenantId, { paymentMethodType: booking.paymentMethodType, invoiceId: booking.myFatoorahInvoiceId }, paymentIdFromQuery);
  if (!check.paid || !check.paymentId) return { ...booking, whatsappConfirmationSent: false };
  const paymentId = check.paymentId;
  const reused = await prisma.booking.findFirst({ where: { myFatoorahPaymentId: paymentId, id: { not: booking.id } } });
  if (reused) return { ...booking, whatsappConfirmationSent: false };

  // قفل: لو الـ webhook ورجوع العميل وصلوا في نفس اللحظة، التأكيد (والواتساب) مرة واحدة بس
  const claimed = await zeroOnUniqueClash(prisma.booking.updateMany({ where: { id: booking.id, paymentStatus: "AWAITING_PAYMENT" }, data: { paymentStatus: "PAID", myFatoorahPaymentId: paymentId } }));
  const updated = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id }, include: { resource: true } });
  if (claimed.count === 0) return { ...updated, whatsappConfirmationSent: false };

  // العميل دفع لحجز اتلغى (المهلة خلصت أو التاجر لغاه): مانرجّعوش لوحده - التاجر يتبلّغ يكلّمه
  // يحدد ميعاد تاني أو يرجّع الفلوس، ومفيش رسالة تأكيد للعميل على ميعاد مش محجوز له
  if (updated.status === "CANCELLED") {
    await createNotification({
      tenantId: updated.tenantId,
      type: "BOOKING_CONFIRMED",
      title: "Payment received for a cancelled booking",
      body: `${updated.customerName} (${updated.customerPhone}) paid for a booking that was already cancelled. Please contact them to book a new time or refund.`,
      link: "/booking?tab=calendar",
    });
    return { ...updated, whatsappConfirmationSent: false };
  }

  // الميعاد عدّى خلاص (مثلًا البوابة كانت مقفولة ورجعت): الفلوس بتتسجّل والتاجر بس يتبلّغ - العميل مايوصلوش
  // "حجزك اتأكد" على يوم فات (تدقيق N1). اليوم + 36 ساعة = فات في أي توقيت
  if (updated.date.getTime() + 36 * 3600_000 < Date.now()) {
    await createNotification({
      tenantId: updated.tenantId,
      type: "BOOKING_CONFIRMED",
      title: "Late payment received",
      body: `${updated.customerName} (${updated.customerPhone}) paid for a booking whose day has already passed. We didn't message them. Please check it and refund them if needed.`,
      link: "/booking?tab=calendar",
    });
    return { ...updated, whatsappConfirmationSent: false };
  }

  const whatsappConfirmationSent = await runBookingConfirmationSideEffects(updated, updated.tenantId, updated.resource.name);
  return { ...updated, whatsappConfirmationSent };
}

// التاجر بيأكد يدويًا إن العميل دفع (لو بيستخدم لينك دفع من مزوّد تاني)
export async function markBookingPaidManually(tenantId: string, bookingId: string) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, tenantId }, include: { resource: true } });
  if (!booking) throw new Error("Booking not found");
  if (booking.paymentStatus === "PAID") return { ...booking, whatsappConfirmationSent: false };
  if (booking.paymentStatus !== "AWAITING_PAYMENT") throw new Error("This booking isn't waiting for payment");
  const refuseCancelled = () => new AppError(409, "BOOKING_CANCELLED", "This booking was cancelled, so it can't be marked as paid. Please make a new booking for the customer, or refund them.");
  if (booking.status === "CANCELLED") throw refuseCancelled();
  // قفل (تدقيق PAY-R-10): ضغطتين مع بعض = تأكيد واحد بس للعميل، وحجز اتلغى في نفس اللحظة مايتأكدش
  const claimed = await prisma.booking.updateMany({ where: { id: booking.id, paymentStatus: "AWAITING_PAYMENT", status: { not: "CANCELLED" } }, data: { paymentStatus: "PAID" } });
  const updated = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id }, include: { resource: true } });
  if (claimed.count === 0) {
    if (updated.paymentStatus !== "PAID") throw refuseCancelled();
    return { ...updated, whatsappConfirmationSent: false };
  }
  // حجز الكاش اتأكد خلاص وقت الحجز (واتساب اتبعت) - مانبعتش تاني
  if (confirmsOnOrder(booking.paymentMethodType)) return { ...updated, whatsappConfirmationSent: false };
  const whatsappConfirmationSent = await runBookingConfirmationSideEffects(updated, updated.tenantId, updated.resource.name);
  return { ...updated, whatsappConfirmationSent };
}

// حجوزات الدفع الأونلاين (MyFatoorah / SkipCash) اللي العميل فتح صفحة الدفع وماكمّلش: بعد
// BOOKING_PAYMENT_HOLD_MINUTES (افتراضي 60 دقيقة) بنسأل البوابة مرة أخيرة، ولو مادفعش الحجز بيتلغي
// والميعاد يرجع متاح (تدقيق COM-02). التحويل البنكي ولينك الدفع مابيتلغوش لوحدهم - التاجر هو اللي
// بيأكد الاستلام يدويًا (وممكن التحويل ياخد يوم)، وبيظهروا عنده في "Needs payment"
export async function expireUnpaidBookings(now = new Date(), holdMinutes = Number(process.env.BOOKING_PAYMENT_HOLD_MINUTES) || 60) {
  const before = new Date(now.getTime() - holdMinutes * 60_000);
  let expired = 0;
  let paid = 0;
  const silent = new Map<string, number>();
  const select = { id: true, tenantId: true, paymentMethodType: true, myFatoorahInvoiceId: true, createdAt: true } as const;
  await forEachPage(
    (afterId) =>
      prisma.booking.findMany({
        where: { id: { gt: afterId }, paymentStatus: "AWAITING_PAYMENT", status: { not: "CANCELLED" }, paymentMethodType: { in: AUTO_GATEWAYS }, createdAt: { lt: before } },
        select,
        orderBy: { id: "asc" },
        take: 50,
      }),
    async (b) => {
      const answer = await askGateway(b, now, silent);
      // البوابة مارديتش - نجرّب الدورة الجاية بدل ما نلغي حجز ممكن يكون مدفوع
      if (answer === "unknown") return;
      if (answer === "paid") {
        const r = await confirmBookingPaymentIfPaid(b.id);
        if (r.paymentStatus === "PAID") paid++;
        return;
      }
      const done = await prisma.booking.updateMany({ where: { id: b.id, paymentStatus: "AWAITING_PAYMENT", status: { not: "CANCELLED" } }, data: { status: "CANCELLED" } });
      expired += done.count;
      // الكود يرجع للي بعده
      if (done.count) await promoCodes.release(b.tenantId, "booking", b.id);
    },
    "booking-payments"
  );
  await recheckCancelled(
    "booking-payments-cancelled",
    now,
    (since, afterId) =>
      prisma.booking.findMany({
        where: { id: { gt: afterId }, paymentStatus: "AWAITING_PAYMENT", status: "CANCELLED", paymentMethodType: { in: AUTO_GATEWAYS }, myFatoorahInvoiceId: { not: null }, createdAt: { gte: since } },
        select,
        orderBy: { id: "asc" },
        take: 50,
      }),
    (o) => confirmBookingPaymentIfPaid(o.id)
  );
  return { expired, paid };
}

// notifyCustomer: التاجر لغى من لوحة التحكم → رسالة للعميل (واتساب/إيميل/SMS). العميل اللي لغى بنفسه = من غير رسالة
export async function cancelBooking(tenantId: string, bookingId: string, opts: { notifyCustomer?: boolean; reason?: string | null } = {}) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, tenantId } });
  if (!booking) throw new Error("Booking not found");
  const cancelled = await prisma.booking.update({ where: { id: bookingId }, data: { status: "CANCELLED" } });
  // استخدام كود الخصم يرجع (مرة واحدة بس حتى لو اتلغى مرتين)
  if (booking.status !== "CANCELLED") await promoCodes.release(tenantId, "booking", bookingId);
  if (booking.status !== "CANCELLED" && opts.notifyCustomer) notifyBookingCancelledLater(tenantId, bookingId, opts.reason);
  return cancelled;
}

export async function rescheduleBooking(tenantId: string, bookingId: string, newDate: string | Date, newHour: number, newMinute = 0, opts: { notifyCustomer?: boolean; reason?: string | null } = {}) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, tenantId } });
  if (!booking) throw new Error("Booking not found");

  const dayStart = requireCalendarDate(newDate);
  const length = booking.durationMin ?? 60;
  const mine = { start: newHour * 60 + newMinute, end: newHour * 60 + newMinute + length };

  try {
    const moved = await prisma.$transaction(async (tx) => {
      await assertFree(tx, tenantId, booking.resourceId, dayStart, mine, booking.id);
      return tx.booking.update({
        where: { id: bookingId },
        data: { date: dayStart, hour: newHour, minute: newMinute, reminderSentAt: null },
        include: { resource: true },
      });
    });
    const changed = booking.date.getTime() !== dayStart.getTime() || booking.hour !== newHour || (booking.minute ?? 0) !== newMinute;
    if (opts.notifyCustomer && changed && booking.status !== "CANCELLED") notifyBookingMovedLater(tenantId, bookingId, { date: booking.date, hour: booking.hour, minute: booking.minute }, opts.reason);
    return moved;
  } catch (err: any) {
    if (err.code === "P2002" || err.code === SLOT_TAKEN) {
      throw new Error("This slot is already taken — please pick another time");
    }
    throw err;
  }
}

// إحصائيات حقيقية - عدد حجوزات الأسبوع، عدد حجوزات النهاردة، ونسبة
// استغلال الموارد (كام ساعة فعليًا اتحجزت من إجمالي الساعات المتاحة)
export async function getBookingStats(tenantId: string, branchId: string) {
  const settings = await getOrCreateSettings(tenantId);

  // "النهارده" بتوقيت الشركة، متخزن كيوم تقويم (UTC midnight) زي عمود date
  const DAY = 24 * 60 * 60 * 1000;
  const todayStart = parseCalendarDate(todayKeyInTimezone(settings.timezone)) ?? todayCalendarDate();
  const todayEnd = new Date(todayStart.getTime() + DAY);

  const weekStart = new Date(todayStart.getTime() - todayStart.getUTCDay() * DAY);
  const weekEnd = new Date(weekStart.getTime() + 7 * DAY);

  const [week, bookingsToday, resources] = await Promise.all([
    prisma.booking.findMany({
      where: { tenantId, branchId, date: { gte: weekStart, lt: weekEnd }, status: { not: "CANCELLED" } },
      select: { durationMin: true },
    }),
    prisma.booking.count({
      where: { tenantId, branchId, date: { gte: todayStart, lt: todayEnd }, status: { not: "CANCELLED" } },
    }),
    prisma.resource.count({ where: { tenantId, branchId } }),
  ]);

  const bookingsThisWeek = week.length;
  // مدة الحجز الحقيقية (الحجوزات القديمة من غير مدة = ساعة)
  const bookedHours = week.reduce((sum, b) => sum + (b.durationMin ?? 60), 0) / 60;
  const totalWeeklyCapacity = weeklyOpenHours(settings) * Math.max(1, resources);
  const utilization = totalWeeklyCapacity > 0 ? Math.round((bookedHours / totalWeeklyCapacity) * 100) : 0;

  return {
    bookingsThisWeek,
    bookingsToday,
    resourceUtilizationPct: Math.min(100, utilization),
  };
}
