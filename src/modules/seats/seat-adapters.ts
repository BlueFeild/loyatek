import { prisma } from "../../config/db";
import { getTenantPaymentMethods, startTenantPayment, verifyTenantGatewayPayment } from "../checkout/myfatoorah";
import { getTenantMoney } from "../../utils/money";
import { chargeFor } from "../payment-settings/payment-methods";
import { notifyAwaitingTransfer } from "../payment-proof/payment-proof.wiring";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { createNotification } from "../notifications/notifications.service";
import { isValidEmail, sendEmail } from "../../utils/email";
import { isValidTimeZone, utcToZonedParts } from "../../utils/timezone";
import { sendTicketMessage, ticketMessageSettings } from "./ticket-notify";
import type { SeatNotifier, SeatPayments, SeatSettingsReader, SeatTicketInfo } from "./seat-booking.service";

// توصيل خدمة الكراسي بالدفع الموجود (نفس طرق دفع التاجر في الحجز والمنيو)
export class TenantSeatPayments implements SeatPayments {
  methods(tenantId: string) {
    return getTenantPaymentMethods(tenantId);
  }
  async payable(tenantId: string, usd: number, method?: { currency?: string } | null) {
    return chargeFor(method, usd, await getTenantMoney(tenantId));
  }
  awaitingTransfer(orderId: string) {
    notifyAwaitingTransfer("seat", orderId);
  }
  start(tenantId: string, method: Parameters<typeof startTenantPayment>[1], input: Parameters<typeof startTenantPayment>[2]) {
    return startTenantPayment(tenantId, method, input);
  }
  verify(tenantId: string, methodType: string | null, invoiceId: string | null, paymentId: string | undefined) {
    return verifyTenantGatewayPayment(tenantId, { paymentMethodType: methodType, invoiceId }, paymentId);
  }
}

// إعدادات صفحة التذاكر: إعدادات التذاكر الأول، ولو مش موجودة بنستخدم إعدادات الحجز (الشركات
// اللي بدأت التذاكر وهي جوه الحجز)، وإلا اسم الشركة
export class SeatSettingsStore implements SeatSettingsReader {
  async timezone(tenantId: string) {
    const [own, booking] = await Promise.all([
      prisma.seatSettings.findUnique({ where: { tenantId }, select: { timezone: true } }),
      prisma.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }),
    ]);
    const tz = own?.timezone || booking?.timezone;
    return tz && isValidTimeZone(tz) ? tz : "Asia/Qatar";
  }

  async brand(tenantId: string) {
    const [tenant, own, booking] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } }),
      prisma.seatSettings.findUnique({ where: { tenantId } }),
      prisma.bookingSettings.findUnique({ where: { tenantId }, select: { brandName: true, logoDataUrl: true, themeColor: true, waTemplateLang: true } }),
    ]);
    return {
      name: own?.brandName || booking?.brandName || tenant?.name || "",
      logoDataUrl: own?.logoDataUrl ?? booking?.logoDataUrl ?? null,
      color: own?.accentColor || null,
      slug: tenant?.slug ?? null,
      // شكل الصفحة العامة
      template: own?.pageTemplate ?? "bluefield",
      style: own?.pageStyle ?? null,
      coverDataUrl: own?.coverDataUrl ?? null,
      lang: booking?.waTemplateLang === "ar" ? ("ar" as const) : ("en" as const),
    };
  }
}

const frontendBase = () => process.env.FRONTEND_BASE_URL || "http://localhost:5173";

// التذكرة: إشعار للتاجر + رسالة واتساب للعميل فيها رابط التذكرة + إيميل لو كتبه
export class SeatTicketNotifier implements SeatNotifier {
  constructor(private readonly store: SeatSettingsStore) {}

  async confirmed(info: SeatTicketInfo) {
    const [tz, brand] = await Promise.all([this.store.timezone(info.tenantId), this.msgLang(info.tenantId)]);
    const when = utcToZonedParts(info.startsAt, tz);
    const link = `${frontendBase()}/ticket/${info.ticketCode}`;
    const seats = info.seats.join(", ");
    const text = brand.lang === "ar"
      ? `🎟️ تذاكرك جاهزة يا ${info.customerName}\n${info.title}\n📅 ${when.date} - ${when.time}\n💺 المقاعد: ${seats}${info.amountText ? `\n💳 ${info.amountText}` : ""}\nاعرض هذا الرمز عند المدخل:\n${link}`
      : `🎟️ Your tickets are ready, ${info.customerName}\n${info.title}\n📅 ${when.date} at ${when.time}\n💺 Seats: ${seats}${info.amountText ? `\n💳 ${info.amountText}` : ""}\nShow this at the door:\n${link}`;

    await createNotification({ tenantId: info.tenantId, type: "BOOKING_CONFIRMED", title: "New tickets booked", body: `${info.customerName} booked ${info.seats.length} seat(s) for ${info.title} (${seats})`, link: "/tickets" });
    // القالب المعتمد الأول، وإلا النص ده (24 ساعة بس)
    await sendTicketMessage({ tenantId: info.tenantId, purpose: "TICKET_CONFIRMED", customerName: info.customerName, customerPhone: info.customerPhone, event: info.title, date: when.date, time: when.time, seats, ticketCode: info.ticketCode, fallbackText: text, force: info.force });
    await this.mail(info.customerEmail, `Your tickets — ${info.title}`, text);
  }

  async reminder(info: SeatTicketInfo) {
    const [tz, brand] = await Promise.all([this.store.timezone(info.tenantId), this.msgLang(info.tenantId)]);
    const when = utcToZonedParts(info.startsAt, tz);
    const link = `${frontendBase()}/ticket/${info.ticketCode}`;
    const seats = info.seats.join(", ");
    const text = brand.lang === "ar"
      ? `⏰ تذكير ${info.customerName}: ${info.title}\n📅 ${when.date} - ${when.time}\n💺 ${seats}\nتذكرتك:\n${link}`
      : `⏰ Reminder, ${info.customerName}: ${info.title}\n📅 ${when.date} at ${when.time}\n💺 ${seats}\nYour ticket:\n${link}`;
    const r = await sendTicketMessage({ tenantId: info.tenantId, purpose: "TICKET_REMINDER", customerName: info.customerName, customerPhone: info.customerPhone, event: info.title, date: when.date, time: when.time, seats, ticketCode: info.ticketCode, fallbackText: text });
    const wa = r === "template" || r === "text";
    const mail = await this.mail(info.customerEmail, `Reminder — ${info.title}`, text);
    return wa || mail;
  }

  async paidAfterCancel(info: { tenantId: string; title: string; customerName: string; customerPhone: string; amountText: string | null; eventCancelled: boolean; late?: boolean }) {
    const who = `${info.customerName} (${info.customerPhone}) paid${info.amountText ? ` ${info.amountText}` : ""} for ${info.title}`;
    await createNotification({
      tenantId: info.tenantId,
      type: "BOOKING_CONFIRMED",
      title: info.late ? "Late payment received" : "Payment received for cancelled tickets",
      body: info.late ? `${who}, but the show has already started. We didn't send them a ticket message. Please contact them if they missed it.` : `${who}, but ${info.eventCancelled ? "this show was cancelled" : "their booking was already cancelled"}. Please contact them to ${info.eventCancelled ? "refund them" : "book again or refund them"}.`,
      link: "/tickets",
    });
  }

  async waitlistOpen(info: { tenantId: string; eventId: string; title: string; startsAt: Date; name: string; phone: string; email: string | null }) {
    const [tz, brand] = await Promise.all([this.store.timezone(info.tenantId), this.store.brand(info.tenantId)]);
    const when = utcToZonedParts(info.startsAt, tz);
    const link = `${frontendBase()}/events/${brand.slug}/${info.eventId}`;
    const text = brand.lang === "ar"
      ? `🎉 خبر سار يا ${info.name}! توفّرت مقاعد في ${info.title} (${when.date} - ${when.time}).\nاحجز بسرعة قبل نفادها:\n${link}`
      : `🎉 Good news, ${info.name}! Seats just opened up for ${info.title} (${when.date} at ${when.time}).\nBook quickly before they go:\n${link}`;
    const wa = await this.send(info.tenantId, info.phone, info.name, text);
    const mail = await this.mail(info.email, `Seats available — ${info.title}`, text);
    return wa || mail;
  }

  // لغة الرسايل = لغة رسايل التذاكر (أو الحجز لو لسه مفيش إعدادات)
  private async msgLang(tenantId: string) {
    return { lang: (await ticketMessageSettings(tenantId)).lang };
  }

  // نص حر: Meta بتوصله بس لو العميل كلّم رقم الشركة في آخر 24 ساعة
  private async send(tenantId: string, phone: string, name: string, text: string) {
    try {
      const wa = await getOrCreateWhatsappSettings(tenantId);
      const to = phone.replace(/[^\d]/g, "");
      if (!(wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId && to)) return false;
      const r = await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, to, text);
      await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: to, contactName: name, body: text, kind: "text", waMessageId: r.messageId, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.error });
      return r.ok;
    } catch {
      return false; // best effort
    }
  }

  private async mail(to: string | null, subject: string, text: string) {
    try {
      if (!isValidEmail(to)) return false;
      return (await sendEmail(to, subject, text)).ok;
    } catch {
      return false;
    }
  }
}
