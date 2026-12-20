import { prisma } from "../../config/db";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { renderTemplateBody, sendBookingTemplate, templateParams, type TemplateLang } from "../whatsapp/booking-templates";
import { formatCalendarDate } from "../../utils/calendarDate";
import { isValidEmail, sendEmail } from "../../utils/email";
import { sendAutoSms } from "../sms/sms-auto";
import { frontendBaseUrl } from "./booking-manage-link";
import { timeLabel } from "./slot-times";

// رسالة "تم إلغاء حجزك" للعميل لما التاجر يلغي الحجز من لوحة التحكم (2026-12-19).
// العميل اللي لغى بنفسه من صفحة "غيّر / الغي" مابيوصلوش حاجة (هو عارف).
// ترتيب الواتساب زي التأكيد: القالب المعتمد bf_booking_cancelled_* (بيوصل لأي رقم)،
// وإلا نص حر (بيوصل بس جوه نافذة الـ24 ساعة). + إيميل لو العميل كتبه + SMS تلقائي لو مفعّل.
// أي فشل هنا مابيوقفش الإلغاء نفسه.

export interface CancelMessageInput {
  customerName: string;
  business: string;
  date: Date;
  hour: number;
  minute?: number | null;
  bookLink: string;
}

// القيم اللي القالب / النص / الإيميل / SMS بيستخدموها (دالة صافية - متختبرة)
export function cancelMessageValues(b: CancelMessageInput) {
  return {
    customer_name: b.customerName.trim() || "Customer",
    business: b.business.trim() || "—",
    date: formatCalendarDate(b.date),
    time: timeLabel(b.hour, b.minute ?? 0),
    book_link: b.bookLink,
  };
}

export function cancelEmail(lang: TemplateLang, values: ReturnType<typeof cancelMessageValues>) {
  const text = renderTemplateBody("BOOKING_CANCELLED", lang, templateParams("BOOKING_CANCELLED", values));
  const subject =
    lang === "ar" ? `تم إلغاء حجزك في ${values.business} — ${values.date} ${values.time}` : `Your booking at ${values.business} was cancelled — ${values.date} ${values.time}`;
  return { subject, text };
}

// رسالة التاجر للعميل (السبب) - بتتضاف تحت النص (مش جوه قالب ميتا: القالب نصه ثابت)
export function withReason(text: string, lang: TemplateLang, reason?: string | null) {
  const r = (reason ?? "").trim().slice(0, 300);
  if (!r) return text;
  return `${text}\n\n${lang === "ar" ? "رسالة من النشاط" : "Message from the business"}: ${r}`;
}

const metaUnreachable = (r: { ok: boolean; error?: string } | null | undefined) => Boolean(r && !r.ok && r.error?.startsWith("Could not reach Meta"));

export async function notifyBookingCancelled(tenantId: string, bookingId: string, reason?: string | null) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, tenantId } });
  if (!booking) return { whatsapp: false, email: false };
  const [settings, tenant] = await Promise.all([
    prisma.bookingSettings.findUnique({ where: { tenantId } }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true, name: true } }),
  ]);
  const lang: TemplateLang = settings?.waTemplateLang === "ar" ? "ar" : "en";
  const values = cancelMessageValues({
    customerName: booking.customerName,
    business: settings?.brandName || tenant?.name || "",
    date: booking.date,
    hour: booking.hour,
    minute: booking.minute,
    bookLink: `${frontendBaseUrl()}/book/${tenant?.slug ?? ""}`,
  });

  let whatsapp = false;
  try {
    const wa = await getOrCreateWhatsappSettings(tenantId);
    const phone = booking.customerPhone.replace(/[^\d]/g, "");
    const waReady = wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId;
    // التاجر قافل رسايل الحجز التلقائية = مابنبعتش واتساب هنا كمان
    if (waReady && phone && settings?.waAutomation !== false) {
      let result = await sendBookingTemplate(tenantId, "BOOKING_CANCELLED", lang, phone, values, booking.customerName);
      if (!result?.ok && !metaUnreachable(result)) {
        const text = withReason(renderTemplateBody("BOOKING_CANCELLED", lang, templateParams("BOOKING_CANCELLED", values)), lang, reason);
        const r = await sendWhatsappTextMessage(wa.metaAccessToken!, wa.metaPhoneNumberId!, phone, text);
        await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: phone, contactName: booking.customerName, body: text, kind: "text", waMessageId: r.messageId, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.error });
        result = r;
      }
      whatsapp = Boolean(result?.ok);
    }
  } catch (err) {
    console.warn(`[booking] cancel WhatsApp not sent for tenant ${tenantId}: ${(err as Error)?.message}`);
  }

  // SMS تلقائي (لو التاجر مفعّل "Booking cancelled" في SMS)
  await sendAutoSms(
    tenantId,
    "booking_cancelled",
    booking.customerPhone,
    { name: values.customer_name, business: values.business, date: values.date, time: values.time, link: values.book_link },
    { whatsappDelivered: whatsapp, ref: booking.id }
  );

  let email = false;
  try {
    if (isValidEmail(booking.customerEmail)) {
      const m = cancelEmail(lang, values);
      await sendEmail(booking.customerEmail, m.subject, withReason(m.text, lang, reason));
      email = true;
    }
  } catch {
    // best effort
  }
  return { whatsapp, email };
}

// من غير ما نستنى: الإلغاء يرجع للتاجر فورًا
export function notifyBookingCancelledLater(tenantId: string, bookingId: string, reason?: string | null) {
  void notifyBookingCancelled(tenantId, bookingId, reason).catch((err) => console.warn(`[booking] cancel message crashed: ${(err as Error)?.message}`));
}

// ---------- نقل الحجز لميعاد تاني (التاجر نقله من لوحة التحكم) ----------
// إيميل (لو العميل كتبه) + واتساب نص حر (بيوصل بس جوه نافذة الـ24 ساعة؛ مفيش قالب ميتا للنقل لسه).
export function movedMessage(lang: TemplateLang, v: { customer_name: string; business: string; old: string; when: string; manage: string | null }, reason?: string | null) {
  const subject = lang === "ar" ? `تم تغيير موعد حجزك في ${v.business} — ${v.when}` : `Your booking at ${v.business} was moved — ${v.when}`;
  const lines =
    lang === "ar"
      ? [`مرحبًا ${v.customer_name}،`, `تم تغيير موعد حجزك في ${v.business}.`, `الموعد السابق: ${v.old}`, `الموعد الجديد: ${v.when}`]
      : [`Hi ${v.customer_name},`, `Your booking at ${v.business} has been moved.`, `Old time: ${v.old}`, `New time: ${v.when}`];
  if (v.manage) lines.push(lang === "ar" ? `لتغيير الموعد أو إلغائه: ${v.manage}` : `To change or cancel it: ${v.manage}`);
  return { subject, text: withReason(lines.join("\n"), lang, reason) };
}

export async function notifyBookingMoved(tenantId: string, bookingId: string, old: { date: Date; hour: number; minute: number | null }, reason?: string | null) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, tenantId } });
  if (!booking) return { whatsapp: false, email: false };
  const [settings, tenant] = await Promise.all([
    prisma.bookingSettings.findUnique({ where: { tenantId } }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
  ]);
  const lang: TemplateLang = settings?.waTemplateLang === "ar" ? "ar" : "en";
  const { bookingManageUrl } = await import("./booking-manage-link");
  const m = movedMessage(
    lang,
    {
      customer_name: booking.customerName.trim() || (lang === "ar" ? "عميلنا" : "there"),
      business: settings?.brandName || tenant?.name || "",
      old: `${formatCalendarDate(old.date)} ${timeLabel(old.hour, old.minute ?? 0)}`,
      when: `${formatCalendarDate(booking.date)} ${timeLabel(booking.hour, booking.minute ?? 0)}`,
      manage: await bookingManageUrl(tenantId, booking.id).catch(() => null),
    },
    reason
  );
  let whatsapp = false;
  try {
    const wa = await getOrCreateWhatsappSettings(tenantId);
    const phone = booking.customerPhone.replace(/[^\d]/g, "");
    if (wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId && phone && settings?.waAutomation !== false) {
      const r = await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, phone, m.text);
      await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: phone, contactName: booking.customerName, body: m.text, kind: "text", waMessageId: r.messageId, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.error });
      whatsapp = r.ok;
    }
  } catch (err) {
    console.warn(`[booking] move WhatsApp not sent for tenant ${tenantId}: ${(err as Error)?.message}`);
  }
  let email = false;
  try {
    if (isValidEmail(booking.customerEmail)) {
      await sendEmail(booking.customerEmail, m.subject, m.text);
      email = true;
    }
  } catch {
    // best effort
  }
  return { whatsapp, email };
}

export function notifyBookingMovedLater(tenantId: string, bookingId: string, old: { date: Date; hour: number; minute: number | null }, reason?: string | null) {
  void notifyBookingMoved(tenantId, bookingId, old, reason).catch((err) => console.warn(`[booking] move message crashed: ${(err as Error)?.message}`));
}
