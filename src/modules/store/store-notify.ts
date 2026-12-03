// رسايل واتساب المتجر (2026-12-01): للعميل (وصل طلبك / اتشحن / اتسلّم) + تنبيه للتاجر بطلب جديد.
// القالب المعتمد من Meta الأول (بيوصل لأي حد)، وإلا نص عادي (بيوصل بس جوه نافذة الـ 24 ساعة).
// كل رسالة بتتبعت مرة واحدة بس للطلب (claim على عمود الوقت). best effort: أي فشل مايوقفش الطلب.
import { prisma } from "../../config/db";
import { formatUsdAs, getTenantMoney } from "../../utils/money";
import { frontendBaseUrl } from "../booking/booking-manage-link";
import { renderTemplateBody, sendBookingTemplate, templateParams, type StoreTemplatePurpose, type TemplateLang } from "../whatsapp/booking-templates";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { sendAutoSms } from "../sms/sms-auto";

export type StoreNotifyResult = "template" | "text" | "failed" | "not_connected" | "off" | "already";
type Kind = "received" | "shipped" | "delivered";
const COLUMN = { received: "waReceivedAt", shipped: "waShippedAt", delivered: "waDeliveredAt" } as const;
const PURPOSE: Record<Kind, StoreTemplatePurpose> = { received: "STORE_ORDER_RECEIVED", shipped: "STORE_ORDER_SHIPPED", delivered: "STORE_ORDER_DELIVERED" };

const clean = (v: string, max = 200) => v.replace(/\s+/g, " ").trim().slice(0, max) || "—";

export function storeOrderUrl(slug: string, orderId: string) {
  return `${frontendBaseUrl()}/shop/${slug}/order/${orderId}`;
}

export function itemsLine(items: unknown) {
  const list = Array.isArray(items) ? (items as { name?: string; qty?: number; options?: Record<string, string> }[]) : [];
  return clean(
    list.map((l) => `${l.qty ?? 1}× ${l.name ?? ""}${l.options && Object.keys(l.options).length ? ` (${Object.values(l.options).join(" / ")})` : ""}`).join(", "),
    300
  );
}

async function send(tenantId: string, purpose: StoreTemplatePurpose, lang: TemplateLang, to: { name: string; phone: string }, values: Record<string, string>): Promise<StoreNotifyResult> {
  const wa = await getOrCreateWhatsappSettings(tenantId);
  if (!(wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId)) return "not_connected";
  const viaTemplate = await sendBookingTemplate(tenantId, purpose, lang, to.phone, values, to.name);
  if (viaTemplate) return viaTemplate.ok ? "template" : "failed";
  const phone = to.phone.replace(/[^\d]/g, "");
  if (phone.length < 6) return "failed";
  const body = renderTemplateBody(purpose, lang, templateParams(purpose, values));
  const sent = await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, phone, body);
  await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: phone, contactName: to.name, body, kind: "store", waMessageId: sent.messageId, status: sent.ok ? "sent" : "failed", error: sent.ok ? null : sent.error });
  return sent.ok ? "text" : "failed";
}

async function context(tenantId: string) {
  const [tenant, s] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } }),
    prisma.storeSettings.findUnique({ where: { tenantId }, select: { brandName: true, waNotify: true, waTemplateLang: true, merchantWhatsapp: true } }),
  ]);
  return { tenant, s, lang: (s?.waTemplateLang === "ar" ? "ar" : "en") as TemplateLang, business: clean(s?.brandName || tenant?.name || "") };
}

// رسالة للعميل عن طلبه - مرة واحدة لكل نوع (لو فشلت، العمود بيرجع فاضي عشان تتجرب تاني)
export async function notifyCustomer(tenantId: string, orderId: string, kind: Kind): Promise<StoreNotifyResult> {
  const { tenant, s, lang, business } = await context(tenantId);
  if (!tenant?.slug) return "failed";
  if (s && s.waNotify === false) return "off";
  const col = COLUMN[kind];
  const claimed = await prisma.storeOrder.updateMany({ where: { id: orderId, tenantId, [col]: null }, data: { [col]: new Date() } });
  if (!claimed.count) return "already";
  const o = await prisma.storeOrder.findFirst({ where: { id: orderId, tenantId } });
  if (!o) return "failed";
  let result: StoreNotifyResult = "failed";
  try {
    const values: Record<string, string> = { customer_name: clean(o.customerName), business, number: String(o.number), link: storeOrderUrl(tenant.slug, o.id) };
    if (kind === "received") {
      const money = await getTenantMoney(tenantId);
      values.total = formatUsdAs(Number(o.total), money.currency, money.rates);
    }
    result = await send(tenantId, PURPOSE[kind], lang, { name: o.customerName, phone: o.customerPhone }, values);
  } catch {
    result = "failed";
  }
  // ماوصلتش (مش متوصل / فشل): نفضّي العمود - التاجر يقدر يدوس "ابعت تاني"
  if (result === "failed" || result === "not_connected") await prisma.storeOrder.updateMany({ where: { id: orderId, tenantId }, data: { [col]: null } });
  return result;
}

// تنبيه التاجر على رقم الواتساب بتاعه (لو كتبه في الإعدادات)
export async function notifyMerchantWhatsapp(tenantId: string, orderId: string): Promise<StoreNotifyResult> {
  const { s, lang, business } = await context(tenantId);
  if (!s?.merchantWhatsapp) return "off";
  const o = await prisma.storeOrder.findFirst({ where: { id: orderId, tenantId } });
  if (!o) return "failed";
  const money = await getTenantMoney(tenantId);
  return send(tenantId, "STORE_NEW_ORDER", lang, { name: business, phone: s.merchantWhatsapp }, {
    business,
    number: String(o.number),
    customer_name: clean(o.customerName),
    phone: clean(o.customerPhone, 40),
    total: formatUsdAs(Number(o.total), money.currency, money.rates),
    items: itemsLine(o.items),
  }).catch(() => "failed" as const);
}

// الطلب اتأكد إنه حقيقي (اتدفع أو طريقة مش أونلاين): رسالة للعميل + تنبيه للتاجر
export function onOrderPlaced(tenantId: string, orderId: string) {
  void notifyCustomer(tenantId, orderId, "received").catch(() => {});
  void notifyMerchantWhatsapp(tenantId, orderId).catch(() => {});
}

export function onOrderStatus(tenantId: string, orderId: string, status: string) {
  if (status === "SHIPPED") {
    void notifyCustomer(tenantId, orderId, "shipped")
      .catch(() => "failed" as const)
      .then((r) => smsShipped(tenantId, orderId, r === "template" || r === "text" || r === "already"))
      .catch(() => {});
  }
  if (status === "DELIVERED") void notifyCustomer(tenantId, orderId, "delivered").catch(() => {});
}

// SMS تلقائي "طلبك اتشحن" (لو التاجر مفعّله) - بعد محاولة الواتساب
async function smsShipped(tenantId: string, orderId: string, whatsappDelivered: boolean) {
  const { tenant, business } = await context(tenantId);
  const o = await prisma.storeOrder.findFirst({ where: { id: orderId, tenantId }, select: { id: true, number: true, customerName: true, customerPhone: true, trackingUrl: true } });
  if (!o || !tenant?.slug) return;
  await sendAutoSms(tenantId, "store_shipped", o.customerPhone, { name: o.customerName, business, number: String(o.number), link: o.trackingUrl || storeOrderUrl(tenant.slug, o.id) }, { whatsappDelivered, ref: o.id });
}
