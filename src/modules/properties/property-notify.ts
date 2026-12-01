// رسايل واتساب كتالوج العقارات (2026-12-01): تنبيه الوكيل (استفسار / طلب معاينة) + تأكيد المعاينة للعميل.
// القالب المعتمد من Meta الأول، وإلا نص عادي (بيوصل بس جوه نافذة الـ 24 ساعة). best effort.
import { prisma } from "../../config/db";
import { renderTemplateBody, sendBookingTemplate, templateParams, type PropertyTemplatePurpose, type TemplateLang } from "../whatsapp/booking-templates";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { viewingWhen } from "./property-viewings";

export type PropertyNotifyResult = "template" | "text" | "failed" | "not_connected" | "off";
const clean = (v: string | null | undefined, max = 200) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || "—";

async function send(tenantId: string, purpose: PropertyTemplatePurpose, lang: TemplateLang, to: { name: string; phone: string }, values: Record<string, string>): Promise<PropertyNotifyResult> {
  const wa = await getOrCreateWhatsappSettings(tenantId);
  if (!(wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId)) return "not_connected";
  const viaTemplate = await sendBookingTemplate(tenantId, purpose, lang, to.phone, values, to.name);
  if (viaTemplate) return viaTemplate.ok ? "template" : "failed";
  const phone = to.phone.replace(/[^\d]/g, "");
  if (phone.length < 6) return "failed";
  const body = renderTemplateBody(purpose, lang, templateParams(purpose, values));
  const sent = await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, phone, body);
  await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: phone, contactName: to.name, body, kind: "property", waMessageId: sent.messageId, status: sent.ok ? "sent" : "failed", error: sent.ok ? null : sent.error });
  return sent.ok ? "text" : "failed";
}

async function context(tenantId: string) {
  const [tenant, s] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
    prisma.propertySettings.findUnique({ where: { tenantId }, select: { brandName: true, alertWhatsapp: true, waTemplateLang: true } }),
  ]);
  return { business: clean(s?.brandName || tenant?.name), alert: s?.alertWhatsapp ?? null, lang: (s?.waTemplateLang === "ar" ? "ar" : "en") as TemplateLang };
}

// استفسار جديد → واتساب الوكيل
export async function alertNewEnquiry(tenantId: string, e: { name: string; phone: string; message?: string | null; listingTitle?: string | null }): Promise<PropertyNotifyResult> {
  const c = await context(tenantId);
  if (!c.alert) return "off";
  return send(tenantId, "PROPERTY_NEW_ENQUIRY", c.lang, { name: c.business, phone: c.alert }, {
    business: c.business,
    customer_name: clean(e.name),
    phone: clean(e.phone, 40),
    property: clean(e.listingTitle ?? (c.lang === "ar" ? "استفسار عام" : "General question")),
    message: clean(e.message, 300),
  }).catch(() => "failed" as const);
}

// طلب معاينة جديد → واتساب الوكيل
export async function alertNewViewing(tenantId: string, v: { name: string; phone: string; date: string; time: string; listingTitle: string }): Promise<PropertyNotifyResult> {
  const c = await context(tenantId);
  if (!c.alert) return "off";
  const when = viewingWhen(v.date, v.time, c.lang);
  return send(tenantId, "PROPERTY_NEW_VIEWING", c.lang, { name: c.business, phone: c.alert }, {
    business: c.business,
    customer_name: clean(v.name),
    phone: clean(v.phone, 40),
    property: clean(v.listingTitle),
    date: when.day,
    time: when.time,
  }).catch(() => "failed" as const);
}

// الوكيل أكّد → واتساب للعميل (مرة واحدة لكل تأكيد؛ لو الميعاد اتغير بيتبعت تاني)
export async function sendViewingConfirmed(tenantId: string, viewingId: string): Promise<PropertyNotifyResult> {
  const v = await prisma.propertyViewing.findFirst({ where: { id: viewingId, tenantId } });
  if (!v) return "failed";
  const listing = await prisma.propertyListing.findFirst({ where: { id: v.listingId, tenantId }, select: { title: true, location: true } });
  const c = await context(tenantId);
  const date = v.date.toISOString().slice(0, 10);
  const when = viewingWhen(date, v.time, c.lang);
  const r = await send(tenantId, "PROPERTY_VIEWING_CONFIRMED", c.lang, { name: v.name, phone: v.phone }, {
    customer_name: clean(v.name),
    business: c.business,
    property: clean(listing?.title),
    date: when.day,
    time: when.time,
    place: clean(listing?.location),
  }).catch(() => "failed" as const);
  if (r === "template" || r === "text") await prisma.propertyViewing.updateMany({ where: { id: v.id, tenantId }, data: { waConfirmedAt: new Date() } });
  return r;
}
