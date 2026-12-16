// رسايل SMS التلقائية (2026-12-03): الخدمات التانية (حجز، منيو، متجر، تذاكر، كارت ولاء) بتنادي
// sendAutoSms بعد محاولة الواتساب. القاعدة: أي مشكلة (مفيش اشتراك/رصيد/مزوّد) = بنسكت ومانوقفش
// الحاجة الأصلية أبدًا. الخصم قبل الإرسال واسترجاع لو فشل (زي باقي الـ SMS).
import { randomUUID } from "crypto";
import { prisma } from "../../config/db";
import { isModuleLive } from "../../utils/platform-config";
import { PrismaSmsStore, type SmsStore } from "./sms.repository";
import type { SmsProvider } from "./sms-provider";
import { smsProvider } from "./sms.module";
import { countSegments, normalizePhone } from "./sms-text";
import { smsUnitCounter, type SmsUnitCounter } from "./sms-pricing.service";
import {
  AUTO_DEFAULT_TEXTS,
  AUTO_EVENTS,
  AUTO_PLACEHOLDERS,
  decide,
  mergeRules,
  parseRules,
  renderAutoText,
  textFor,
  type AutoEvent,
  type AutoLang,
  type AutoRule,
  type AutoRules,
} from "./sms-auto.logic";

export type AutoSmsResult =
  | "sent"
  | "off"
  | "whatsapp_delivered"
  | "no_module"
  | "not_configured"
  | "no_balance"
  | "bad_phone"
  | "opted_out"
  | "duplicate"
  | "failed";

export interface AutoSmsInput {
  // true = رسالة الواتساب وصلت (قالب أو نص). في وضع if_whatsapp_fails مش هنبعت SMS
  whatsappDelivered: boolean;
  // مرجع الحاجة (حجز / طلب / تذكرة): نفس الحدث لنفس المرجع مايتبعتش مرتين
  ref?: string | null;
}

type AutoMessage = { id: string; tenantId: string; to: string; body: string; segments: number; provider: string; event: AutoEvent; ref: string | null };

export interface AutoSettingsStore {
  get(tenantId: string): Promise<{ lang: AutoLang; rules: AutoRules }>;
  save(tenantId: string, data: { lang: AutoLang; rules: AutoRules }): Promise<void>;
  moduleLive(tenantId: string): Promise<boolean>;
  alreadySent(tenantId: string, event: AutoEvent, ref: string): Promise<boolean>;
  createMessage(m: { id: string; tenantId: string; to: string; body: string; segments: number; provider: string; event: AutoEvent; ref: string | null }): Promise<void>;
  finishMessage(id: string, data: { status: "SENT" | "FAILED"; providerId?: string | null; error?: string | null }): Promise<void>;
  // زي createMessage بس false لو نفس الحدث اتبعت خلاص (ذرّي). اختياري في الاختبارات
  reserveMessage?(m: AutoMessage & { ref: string }): Promise<boolean>;
}

export class PrismaAutoSettingsStore implements AutoSettingsStore {
  async get(tenantId: string) {
    const row = await prisma.smsAutoSettings.findUnique({ where: { tenantId } });
    return { lang: (row?.lang === "ar" ? "ar" : "en") as AutoLang, rules: parseRules(row?.rules) };
  }
  async save(tenantId: string, data: { lang: AutoLang; rules: AutoRules }) {
    const payload = { lang: data.lang, rules: data.rules as never };
    try {
      await prisma.smsAutoSettings.upsert({ where: { tenantId }, create: { tenantId, ...payload }, update: payload });
    } catch (err) {
      // طلبين أول مرة في نفس اللحظة
      if ((err as { code?: string }).code !== "P2002") throw err;
      await prisma.smsAutoSettings.update({ where: { tenantId }, data: payload });
    }
  }
  async moduleLive(tenantId: string) {
    const t = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!t) return false;
    return isModuleLive(t as never, "sms");
  }
  async alreadySent(tenantId: string, event: AutoEvent, ref: string) {
    const n = await prisma.smsMessage.count({ where: { tenantId, autoEvent: event, autoRef: ref, status: { in: ["QUEUED", "SENT", "DELIVERED"] } } });
    return n > 0;
  }
  // الفحص + الحجز في خطوة واحدة تحت قفل: حدثين في نفس اللحظة = رسالة واحدة (PRD-R-16)
  async reserveMessage(m: AutoMessage & { ref: string }) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sms-auto:${m.tenantId}:${m.event}:${m.ref}`}))`;
      const n = await tx.smsMessage.count({ where: { tenantId: m.tenantId, autoEvent: m.event, autoRef: m.ref, status: { in: ["QUEUED", "SENT", "DELIVERED"] } } });
      if (n > 0) return false;
      await tx.smsMessage.create({
        data: { id: m.id, tenantId: m.tenantId, to: m.to, body: m.body, segments: m.segments, status: "QUEUED", provider: m.provider, autoEvent: m.event, autoRef: m.ref },
      });
      return true;
    });
  }
  async createMessage(m: { id: string; tenantId: string; to: string; body: string; segments: number; provider: string; event: AutoEvent; ref: string | null }) {
    await prisma.smsMessage.create({
      data: { id: m.id, tenantId: m.tenantId, to: m.to, body: m.body, segments: m.segments, status: "QUEUED", provider: m.provider, autoEvent: m.event, autoRef: m.ref },
    });
  }
  async finishMessage(id: string, data: { status: "SENT" | "FAILED"; providerId?: string | null; error?: string | null }) {
    await prisma.smsMessage.update({ where: { id }, data });
  }
}

export class SmsAutoService {
  unitCounter: (tenantId: string) => Promise<SmsUnitCounter> = async () => (_p, s) => s;
  constructor(
    private readonly settingsStore: AutoSettingsStore,
    private readonly ledger: Pick<SmsStore, "spend" | "adjust" | "account" | "optedOutPhones">,
    private readonly provider: () => SmsProvider | null
  ) {}

  // للشاشة: كل حدث + النص الحالي + الافتراضي + الكلمات المتاحة
  async view(tenantId: string) {
    const { lang, rules } = await this.settingsStore.get(tenantId);
    return {
      lang,
      providerReady: this.provider() !== null,
      events: AUTO_EVENTS.map((event) => ({
        event,
        ...rules[event],
        defaultText: AUTO_DEFAULT_TEXTS[event][lang],
        defaults: AUTO_DEFAULT_TEXTS[event],
        placeholders: AUTO_PLACEHOLDERS[event],
      })),
    };
  }

  async update(tenantId: string, patch: { lang?: AutoLang; events?: Partial<Record<AutoEvent, Partial<AutoRule>>> }) {
    const cur = await this.settingsStore.get(tenantId);
    await this.settingsStore.save(tenantId, { lang: patch.lang ?? cur.lang, rules: mergeRules(cur.rules, patch.events ?? {}) });
    return this.view(tenantId);
  }

  async send(tenantId: string, event: AutoEvent, rawPhone: string, vars: Record<string, string | null | undefined>, input: AutoSmsInput): Promise<AutoSmsResult> {
    const { lang, rules } = await this.settingsStore.get(tenantId);
    const rule = rules[event];
    const d = decide(rule, input.whatsappDelivered);
    if (d !== "send") return d;
    if (!(await this.settingsStore.moduleLive(tenantId))) return "no_module";
    const provider = this.provider();
    if (!provider) return "not_configured";
    const to = normalizePhone(rawPhone);
    if (!to) return "bad_phone";
    if ((await this.ledger.optedOutPhones(tenantId, [to])).has(to)) return "opted_out";
    const ref = input.ref ?? null;
    if (ref && (await this.settingsStore.alreadySent(tenantId, event, ref))) return "duplicate";

    const body = renderAutoText(textFor(event, rule, lang), vars);
    if (!body) return "failed";
    const segments = (await this.unitCounter(tenantId))(to, Math.max(1, countSegments(body).segments));
    const id = randomUUID();
    if (!(await this.ledger.spend(tenantId, segments, { reason: "SEND", refId: id, note: `Automatic: ${event}` }))) return "no_balance";
    const message = { id, tenantId, to, body, segments, provider: provider.name, event, ref };
    if (ref && this.settingsStore.reserveMessage) {
      if (!(await this.settingsStore.reserveMessage({ ...message, ref }))) {
        await this.ledger.adjust(tenantId, segments, { reason: "REFUND", refId: id, note: "Automatic SMS already sent" });
        return "duplicate";
      }
    } else await this.settingsStore.createMessage(message);
    const sender = (await this.ledger.account(tenantId)).senderName;
    const res = await provider.send({ to, body, sender }).catch((err) => ({ ok: false, error: String((err as Error)?.message ?? err) }) as const);
    if (res.ok) {
      await this.settingsStore.finishMessage(id, { status: "SENT", providerId: res.providerId ?? null });
      return "sent";
    }
    await this.settingsStore.finishMessage(id, { status: "FAILED", error: res.error ?? "Provider error" });
    await this.ledger.adjust(tenantId, segments, { reason: "REFUND", refId: id, note: "Automatic SMS failed" });
    return "failed";
  }
}

export const smsAutoService = new SmsAutoService(new PrismaAutoSettingsStore(), new PrismaSmsStore(), smsProvider);
smsAutoService.unitCounter = smsUnitCounter;

// اللي الخدمات التانية بتناديه. مابيرميش error أبدًا
export async function sendAutoSms(
  tenantId: string,
  event: AutoEvent,
  phone: string | null | undefined,
  vars: Record<string, string | null | undefined>,
  input: AutoSmsInput
): Promise<AutoSmsResult> {
  try {
    if (!phone) return "bad_phone";
    const r = await smsAutoService.send(tenantId, event, phone, vars, input);
    if (r === "sent" || r === "failed" || r === "no_balance") console.log(`[sms-auto] ${event} tenant=${tenantId}: ${r}`);
    return r;
  } catch (err) {
    console.warn(`[sms-auto] ${event} crashed: ${(err as Error)?.message}`);
    return "failed";
  }
}

// نفس الحاجة بس من غير ما نستنى (للأماكن اللي مش محتاجة النتيجة)
export function sendAutoSmsLater(...args: Parameters<typeof sendAutoSms>) {
  void sendAutoSms(...args);
}
