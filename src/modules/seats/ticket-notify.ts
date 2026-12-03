// رسايل الواتساب للتذاكر (2026-12-03): التذكرة اتأكدت + تذكير قبل العرض.
// القالب المعتمد من Meta الأول (بيوصل لأي حد)، وإلا نص عادي (بيوصل بس لو العميل كلّم التاجر آخر 24 ساعة).
// best effort: أي فشل مايوقفش الحجز.
import { prisma } from "../../config/db";
import { sendBookingTemplate, type TemplateLang, type TicketTemplatePurpose } from "../whatsapp/booking-templates";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { sendAutoSms } from "../sms/sms-auto";

export type TicketNotifyResult = "template" | "text" | "failed" | "not_connected" | "off";

const clean = (v: string, max = 200) => v.replace(/\s+/g, " ").trim().slice(0, max);

export const ticketUrl = (code: string) => `${process.env.FRONTEND_BASE_URL || "http://localhost:5173"}/ticket/${code}`;

// إعدادات الرسايل: لو التاجر لسه ماحفظش إعدادات التذاكر → شغالة وبلغة الحجز
export async function ticketMessageSettings(tenantId: string): Promise<{ on: boolean; lang: TemplateLang }> {
  const [own, booking] = await Promise.all([
    prisma.seatSettings.findUnique({ where: { tenantId }, select: { waNotify: true, waTemplateLang: true } }),
    prisma.bookingSettings.findUnique({ where: { tenantId }, select: { waTemplateLang: true } }),
  ]);
  const lang = (own ? own.waTemplateLang : booking?.waTemplateLang) === "ar" ? "ar" : "en";
  return { on: own ? own.waNotify : true, lang };
}

export interface TicketMessage {
  tenantId: string;
  purpose: TicketTemplatePurpose;
  customerName: string;
  customerPhone: string;
  event: string;
  date: string;
  time: string;
  seats: string;
  ticketCode: string;
  // النص الحر (لو مفيش قالب معتمد)
  fallbackText: string;
  // من التاجر/تحويل تذكرة: يتبعت حتى لو الرسايل التلقائية مقفولة
  force?: boolean;
}

// الواتساب الأول، وبعده SMS تلقائي لو التاجر مفعّله (دايمًا أو بس لو الواتساب ماوصلش)
export async function sendTicketMessage(m: TicketMessage): Promise<TicketNotifyResult> {
  const r = await sendTicketWhatsapp(m);
  await sendAutoSms(
    m.tenantId,
    m.purpose === "TICKET_REMINDER" ? "ticket_reminder" : "ticket_confirmed",
    m.customerPhone,
    { name: m.customerName, event: m.event, date: m.date, time: m.time, seats: m.seats, link: ticketUrl(m.ticketCode) },
    { whatsappDelivered: r === "template" || r === "text", ref: m.ticketCode }
  );
  return r;
}

async function sendTicketWhatsapp(m: TicketMessage): Promise<TicketNotifyResult> {
  try {
    const settings = await ticketMessageSettings(m.tenantId);
    if (!settings.on && !m.force) return "off";
    const phone = m.customerPhone.replace(/[^\d]/g, "");
    if (!phone) return "failed";
    const wa = await getOrCreateWhatsappSettings(m.tenantId);
    if (!(wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId)) return "not_connected";
    const values = {
      customer_name: clean(m.customerName || "-"),
      event: clean(m.event),
      date: clean(m.date),
      time: clean(m.time),
      seats: clean(m.seats || "-"),
      link: ticketUrl(m.ticketCode),
    };
    const viaTemplate = await sendBookingTemplate(m.tenantId, m.purpose, settings.lang, phone, values, m.customerName);
    if (viaTemplate) return viaTemplate.ok ? "template" : "failed";
    const sent = await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, phone, m.fallbackText);
    await recordWhatsappMessage({ tenantId: m.tenantId, direction: "OUT", contactPhone: phone, contactName: m.customerName, body: m.fallbackText, kind: "text", waMessageId: sent.messageId, status: sent.ok ? "sent" : "failed", error: sent.ok ? null : sent.error });
    return sent.ok ? "text" : "failed";
  } catch {
    return "failed";
  }
}
