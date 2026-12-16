// رسايل الواتساب لكارت الولاء (2026-12-01): لينك الكارت (أول ما يشترك / لو نسيه)، ختم جديد، الهدية جاهزة.
// القالب المعتمد من Meta الأول (بيوصل لأي حد)، وإلا نص عادي (بيوصل بس لو العميل كلّم التاجر آخر 24 ساعة).
// best effort: أي فشل مايوقفش الختم ولا الاشتراك.
import { prisma } from "../../config/db";
import { renderTemplateBody, sendBookingTemplate, templateParams, type LoyaltyTemplatePurpose, type TemplateLang } from "../whatsapp/booking-templates";
import { getOrCreateWhatsappSettings, recordWhatsappMessage, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { progressText, walletCardUrl } from "./wallet-card";
import { sendAutoSms } from "../sms/sms-auto";
import { balanceLabel, fillMessage, studioOf, unitLabel, type WalletStudio } from "./wallet-studio";
import { memberLevel } from "./wallet-members";
import { SlidingWindowLimiter } from "../../utils/rate-limit";

export type LoyaltyNotifyResult = "template" | "text" | "failed" | "not_connected" | "off";

const clean = (v: string, max = 200) => v.replace(/\s+/g, " ").trim().slice(0, max);

async function context(tenantId: string) {
  const [tenant, ws] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } }),
    prisma.walletSettings.findUnique({ where: { tenantId }, }),
  ]);
  const studio = ws ? studioOf(ws) : null;
  // الاسم اللي على البطاقة نفسه في الرسايل
  const business = studio?.storeName || tenant?.name || "";
  return { tenant, ws, studio, business, lang: (ws?.waTemplateLang === "ar" ? "ar" : "en") as TemplateLang };
}

// نص التاجر الخاص: واتساب بيسمح بيه بس لو العميل كتب للرقم خلال آخر 24 ساعة - غير كده الرسالة المعتمدة
async function windowOpen(tenantId: string, phone: string) {
  const digits = phone.replace(/\D/g, "");
  const since = new Date(Date.now() - 23.5 * 3600_000);
  const hit = await prisma.whatsappConversation.findFirst({ where: { tenantId, phone: digits, lastInboundAt: { gt: since } }, select: { phone: true } });
  return !!hit;
}

function messageVars(studio: WalletStudio, ws: any, customer: any, business: string, link: string, lang: TemplateLang): Record<string, string> {
  const unit = unitLabel(studio, ws.engine, lang);
  const { tier, next } = memberLevel(studio, customer);
  return {
    customer_name: clean(customer.name),
    store_name: clean(business),
    member_code: customer.displayCode ?? "",
    wallet_link: link,
    points: `${balanceLabel(ws.engine, customer.balance, ws.stampCount)} ${unit}`,
    tier_name: tier.name,
    next_tier: next?.name ?? "",
    reward: clean(ws.rewardText ?? ""),
  };
}

async function send(tenantId: string, purpose: LoyaltyTemplatePurpose, lang: TemplateLang, customer: { name: string; phone: string }, values: Record<string, string>, ownText?: string): Promise<LoyaltyNotifyResult> {
  const wa = await getOrCreateWhatsappSettings(tenantId);
  if (!(wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId)) return "not_connected";
  if (ownText?.trim() && (await windowOpen(tenantId, customer.phone))) return sendPlain(tenantId, wa, customer, ownText);
  const viaTemplate = await sendBookingTemplate(tenantId, purpose, lang, customer.phone, values, customer.name);
  if (viaTemplate) return viaTemplate.ok ? "template" : "failed";
  return sendPlain(tenantId, wa, customer, ownText?.trim() ? ownText : renderTemplateBody(purpose, lang, templateParams(purpose, values)));
}

async function sendPlain(tenantId: string, wa: any, customer: { name: string; phone: string }, body: string): Promise<LoyaltyNotifyResult> {
  const phone = customer.phone.replace(/[^\d]/g, "");
  const sent = await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, phone, body);
  await recordWhatsappMessage({ tenantId, direction: "OUT", contactPhone: phone, contactName: customer.name, body, kind: "loyalty", waMessageId: sent.messageId, status: sent.ok ? "sent" : "failed", error: sent.ok ? null : sent.error });
  return sent.ok ? "text" : "failed";
}

// أي حد يقدر يكتب رقم عميل في صفحة الاشتراك، فكل محاولة كانت بتبعت رسالة مدفوعة للعميل ده (SEC-R-02).
// العدّاد من الرسايل المتسجلة في قاعدة البيانات (بيفضل بعد إعادة التشغيل) + حد في الذاكرة للطلبات المتوازية
const resendNow = new SlidingWindowLimiter(1, 10 * 60_000);
const resendDay = new SlidingWindowLimiter(3, 24 * 3600_000);
async function mayResendCard(tenantId: string, customerId: string, phone: string, link: string): Promise<boolean> {
  if (resendDay.isLimited(customerId) || resendNow.hit(customerId)) return false;
  const digits = phone.replace(/\D/g, "");
  const day = new Date(Date.now() - 24 * 3600_000);
  const [wa, sms] = await Promise.all([
    prisma.whatsappMessage.findMany({ where: { tenantId, direction: "OUT", contactPhone: digits, createdAt: { gte: day }, body: { contains: link } }, select: { createdAt: true }, take: 20 }),
    prisma.smsMessage.findMany({ where: { tenantId, autoEvent: "wallet_card", to: { endsWith: digits }, createdAt: { gte: day } }, select: { createdAt: true }, take: 20 }),
  ]);
  const sent = [...wa, ...sms].map((m) => m.createdAt.getTime());
  if (sent.some((t) => Date.now() - t < 10 * 60_000) || wa.length >= 3 || sms.length >= 3) return false;
  resendDay.hit(customerId);
  return true;
}

// لينك الكارت (أول اشتراك، أو العميل نسي كارته، أو الموظف داس "ابعت الكارت"). force = من التاجر حتى لو الرسايل التلقائية مقفولة
// rejoin = حد كتب رقم مشترك في صفحة الاشتراك العامة: إعداد التاجر بيتحترم (مقفول = مافيش رسالة)، ومرة كل 10 دقايق و3 في اليوم بالكتير
export async function sendCardLink(tenantId: string, customerId: string, opts: { force?: boolean; rejoin?: boolean } = {}): Promise<LoyaltyNotifyResult> {
  const { tenant, ws, studio, business, lang } = await context(tenantId);
  const customer = await prisma.walletCustomer.findFirst({ where: { id: customerId, tenantId } });
  if (!tenant?.slug || !customer) return "failed";
  const link = walletCardUrl(tenant.slug, customer.id);
  const off = !opts.force && ws && (ws.waNotify === false || studio?.wa.cardOn === false);
  if (opts.rejoin && !off && !(await mayResendCard(tenantId, customer.id, customer.phone, link))) return "text"; // لسه باعتينه من شوية
  const own = ws && studio?.wa.cardText ? fillMessage(studio.wa.cardText, messageVars(studio, ws, customer, business, link, lang)) : undefined;
  const r = off ? "off" : await send(tenantId, "LOYALTY_CARD", lang, customer, { customer_name: clean(customer.name), business: clean(business), link }, own).catch(() => "failed" as const);
  // SMS تلقائي بلينك الكارت (لو التاجر مفعّله). من زرار التاجر = مرة كمان، تلقائي = مرة واحدة للعميل
  await sendAutoSms(tenantId, "wallet_card", customer.phone, { name: clean(customer.name), business: clean(business), link }, { whatsappDelivered: r === "template" || r === "text", ref: opts.force || (opts.rejoin && !off) ? null : customer.id });
  return r;
}

// بعد ختم: لو كسب هدية ← "هديتك جاهزة"، غير كده ← "ختم جديد X من Y"
export async function notifyAfterStamp(tenantId: string, customerId: string, rewardsEarned: number): Promise<LoyaltyNotifyResult> {
  const { tenant, ws, studio, business, lang } = await context(tenantId);
  if (!ws || !studio || ws.waNotify === false || !studio.wa.scanOn) return "off";
  const customer = await prisma.walletCustomer.findFirst({ where: { id: customerId, tenantId } });
  if (!tenant?.slug || !customer) return "failed";
  const link = walletCardUrl(tenant.slug, customer.id);
  if (rewardsEarned > 0) {
    return send(tenantId, "LOYALTY_REWARD", lang, customer, { customer_name: clean(customer.name), business: clean(business), reward: clean(ws.rewardText), link });
  }
  const vars = messageVars(studio, ws, customer, business, link, lang);
  const own = studio.wa.scanText ? fillMessage(studio.wa.scanText, vars) : undefined;
  const progress = progressText(ws.engine, customer.balance, ws.stampCount, ws.rewardText, lang, studio.unitName) + (studio.tiersOn ? (lang === "ar" ? `، المستوى: ${vars.tier_name}` : `, level: ${vars.tier_name}`) : "");
  return send(tenantId, "LOYALTY_STAMP", lang, customer, { customer_name: clean(customer.name), business: clean(business), progress, link }, own);
}
