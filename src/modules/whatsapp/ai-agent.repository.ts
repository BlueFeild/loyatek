import { PrismaClient } from "@prisma/client";
import type { AgentBusinessContext, AgentDialect, AgentHandoff, AgentTone, AgentTurn } from "../ai/agent-types";
import { AGENT_DIALECTS, AGENT_HANDOFFS, AGENT_LIMITS, AGENT_TONES } from "../ai/agent-types";
import { formatUsdAs, getRates, moneyOf } from "../../utils/money";
import { activeServiceDiscounts, priceView } from "../../utils/discount";
import { discountedServicePrices } from "../booking/service-pricing";
import { describeOpeningHours } from "../booking/opening-hours";
import { recordWhatsappMessage, sendWhatsappTextMessage } from "./whatsapp.service";

// اللي موظف واتساب الذكي + حالة المحادثات محتاجينه من التخزين (Prisma أو نسخة في الذاكرة للاختبار)

export interface AgentSettings {
  enabled: boolean;
  knowledge: string;
  dialect: AgentDialect;
  tone: AgentTone;
  handoff: AgentHandoff;
  maxRepliesPerHour: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = { enabled: false, knowledge: "", dialect: "auto", tone: "friendly", handoff: "unknown", maxRepliesPerHour: 8 };

// عمود dialect بيشيل "اللهجة|النبرة|قاعدة التحويل" (القيم القديمة = اللهجة بس)
export function packStyle(s: Pick<AgentSettings, "dialect" | "tone" | "handoff">): string {
  return s.tone === "friendly" && s.handoff === "unknown" ? s.dialect : `${s.dialect}|${s.tone}|${s.handoff}`;
}
export function unpackStyle(raw: string): Pick<AgentSettings, "dialect" | "tone" | "handoff"> {
  const [d, t, h] = raw.split("|");
  return {
    dialect: (AGENT_DIALECTS as readonly string[]).includes(d) ? (d as AgentDialect) : "auto",
    tone: (AGENT_TONES as readonly string[]).includes(t) ? (t as AgentTone) : "friendly",
    handoff: (AGENT_HANDOFFS as readonly string[]).includes(h) ? (h as AgentHandoff) : "unknown",
  };
}

export type ConversationStatus = "open" | "handoff" | "closed";

export interface ConversationState {
  phone: string;
  status: ConversationStatus;
  assignedToUserId: string | null;
  handoffReason: string | null;
  aiPausedUntil: Date | null;
  lastInboundAt: Date | null;
  // جه من إعلان Click-to-WhatsApp (عنوان الإعلان)
  sourceAdHeadline?: string | null;
  sourceAt?: Date | null;
}

export interface AiAgentStore {
  settings(tenantId: string): Promise<AgentSettings>;
  saveSettings(tenantId: string, s: AgentSettings): Promise<AgentSettings>;
  // بيانات الشركة اللي الموظف بيرد منها (المنيو + الخدمات + اللينكات بعملة الشركة)
  businessContext(tenantId: string, settings: AgentSettings): Promise<AgentBusinessContext | null>;
  accountActive(tenantId: string): Promise<boolean>;
  history(tenantId: string, phone: string, limit: number): Promise<AgentTurn[]>;
  aiRepliesSince(tenantId: string, phone: string, since: Date): Promise<number>;
  // رسالة جاية: المحادثة تتسجل / تتفتح تاني لو كانت مقفولة
  touchInbound(tenantId: string, phone: string, at: Date): Promise<ConversationState>;
  conversations(tenantId: string, phones: string[]): Promise<Map<string, ConversationState>>;
  updateConversation(tenantId: string, phone: string, data: Partial<Omit<ConversationState, "phone">>): Promise<ConversationState>;
}

export interface AgentMessenger {
  // phone = العميل (الرد بيطلع من نفس رقم الشركة اللي كتب عليه)
  connection(tenantId: string, phone?: string): Promise<{ token: string; phoneNumberId: string } | null>;
  sendText(conn: { token: string; phoneNumberId: string }, to: string, text: string): Promise<{ ok: boolean; messageId?: string; error?: string }>;
  record(m: { tenantId: string; phone: string; name: string | null; body: string; waMessageId: string | null; ok: boolean; error: string | null; phoneNumberId?: string | null }): Promise<void>;
}

const stateSelect = { phone: true, status: true, assignedToUserId: true, handoffReason: true, aiPausedUntil: true, lastInboundAt: true, sourceAdHeadline: true, sourceAt: true } as const;
const asState = (r: {
  phone: string;
  status: string;
  assignedToUserId: string | null;
  handoffReason: string | null;
  aiPausedUntil: Date | null;
  lastInboundAt: Date | null;
  sourceAdHeadline?: string | null;
  sourceAt?: Date | null;
}): ConversationState => ({
  ...r,
  status: r.status === "handoff" || r.status === "closed" ? r.status : "open",
});

function publicBase() {
  return (process.env.FRONTEND_BASE_URL || "https://digital.blue-field.co").replace(/\/+$/, "");
}

// الوصول لقاعدة البيانات بس - مفيش منطق هنا
export class PrismaAiAgentRepository implements AiAgentStore {
  constructor(private readonly db: PrismaClient) {}

  async settings(tenantId: string): Promise<AgentSettings> {
    const s = await this.db.whatsappAiAgent.findUnique({ where: { tenantId } });
    if (!s) return { ...DEFAULT_AGENT_SETTINGS };
    return { enabled: s.enabled, knowledge: s.knowledge, ...unpackStyle(s.dialect), maxRepliesPerHour: s.maxRepliesPerHour };
  }

  async saveSettings(tenantId: string, s: AgentSettings) {
    const row = { enabled: s.enabled, knowledge: s.knowledge, dialect: packStyle(s), maxRepliesPerHour: s.maxRepliesPerHour };
    await this.db.whatsappAiAgent.upsert({ where: { tenantId }, create: { tenantId, ...row }, update: row });
    return s;
  }

  async businessContext(tenantId: string, settings: AgentSettings): Promise<AgentBusinessContext | null> {
    const tenant = await this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true, industry: true, slug: true, displayCurrency: true, displayRate: true, subscribedModules: true } });
    if (!tenant) return null;
    const [items, booking, live] = await Promise.all([
      this.db.menuItem.findMany({
        where: { tenantId, hidden: false, category: { isDemo: false } },
        orderBy: [{ category: { sortOrder: "asc" } }, { sortOrder: "asc" }],
        take: AGENT_LIMITS.maxMenuItems,
        select: { name: true, description: true, price: true, discountPct: true, discountEndsAt: true, category: { select: { name: true } } },
      }),
      this.db.bookingSettings.findUnique({ where: { tenantId }, select: { services: true, servicePrices: true, serviceDiscounts: true, openHour: true, closeHour: true, disabledHours: true, weeklyHours: true, holidays: true } }),
      getRates(),
    ]);
    const { currency, rates } = moneyOf(tenant, live);
    // الأسعار بعد الخصم الشغال (نفس اللي هيتحسب في الحجز/الطلب)
    const now = new Date();
    const prices = booking ? discountedServicePrices(booking, now) : {};
    const discounts = booking ? activeServiceDiscounts(booking.serviceDiscounts, booking.services, now) : {};
    const withDiscount = (text: string, pct: number | null | undefined) => (pct ? `${text} (${pct}% off now)` : text);
    const base = publicBase();
    return {
      name: tenant.name,
      industry: String(tenant.industry),
      currency,
      knowledge: settings.knowledge,
      dialect: settings.dialect,
      tone: settings.tone,
      handoff: settings.handoff,
      menu: items.map((i) => {
        const v = priceView(Number(i.price), i.discountPct, i.discountEndsAt, now);
        return { name: i.name, price: withDiscount(formatUsdAs(v.finalPrice, currency, rates), v.discountPct), category: i.category.name, description: i.description };
      }),
      services: (booking?.services ?? []).slice(0, AGENT_LIMITS.maxServices).map((name) => ({ name, price: prices[name] ? withDiscount(formatUsdAs(prices[name], currency, rates), discounts[name]) : null })),
      bookingHours: booking ? describeOpeningHours(booking) : null,
      links: {
        booking: tenant.slug && booking ? `${base}/book/${tenant.slug}` : null,
        menu: tenant.slug && items.length ? `${base}/menu/${tenant.slug}` : null,
        links: tenant.slug ? `${base}/l/${tenant.slug}` : null,
      },
      // المواعيد الفاضية بتتحط من AgentBooker في الخدمة
      booking: null,
    };
  }

  async accountActive(tenantId: string) {
    const t = await this.db.tenant.findUnique({ where: { id: tenantId }, select: { accountStatus: true, isPlatformOwner: true } });
    return Boolean(t && (t.isPlatformOwner || t.accountStatus === "ACTIVE"));
  }

  async history(tenantId: string, phone: string, limit: number): Promise<AgentTurn[]> {
    const rows = await this.db.whatsappMessage.findMany({ where: { tenantId, contactPhone: phone }, orderBy: { createdAt: "desc" }, take: limit, select: { direction: true, body: true } });
    return rows.reverse().map((r) => ({ from: r.direction === "IN" ? "customer" : "business", text: r.body }));
  }

  aiRepliesSince(tenantId: string, phone: string, since: Date) {
    return this.db.whatsappMessage.count({ where: { tenantId, contactPhone: phone, direction: "OUT", kind: "ai", createdAt: { gte: since } } });
  }

  async touchInbound(tenantId: string, phone: string, at: Date) {
    const existing = await this.db.whatsappConversation.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: stateSelect });
    const row = existing
      ? await this.db.whatsappConversation.update({ where: { tenantId_phone: { tenantId, phone } }, data: { lastInboundAt: at, ...(existing.status === "closed" ? { status: "open" } : {}) }, select: stateSelect })
      : await this.db.whatsappConversation.upsert({ where: { tenantId_phone: { tenantId, phone } }, create: { tenantId, phone, lastInboundAt: at }, update: { lastInboundAt: at }, select: stateSelect });
    return asState(row);
  }

  async conversations(tenantId: string, phones: string[]) {
    const rows = phones.length ? await this.db.whatsappConversation.findMany({ where: { tenantId, phone: { in: phones } }, select: stateSelect }) : [];
    return new Map(rows.map((r) => [r.phone, asState(r)]));
  }

  async updateConversation(tenantId: string, phone: string, data: Partial<Omit<ConversationState, "phone">>) {
    const row = await this.db.whatsappConversation.upsert({ where: { tenantId_phone: { tenantId, phone } }, create: { tenantId, phone, ...data }, update: data, select: stateSelect });
    return asState(row);
  }
}

// الإرسال الحقيقي (Meta) + التسجيل في Team Inbox كرسالة "ai"
export class MetaAgentMessenger implements AgentMessenger {
  constructor(private readonly senders: { senderFor(tenantId: string, opts: { customerPhone?: string | null }): Promise<{ token: string; phoneNumberId: string } | null> }) {}

  async connection(tenantId: string, phone?: string) {
    const s = await this.senders.senderFor(tenantId, { customerPhone: phone });
    return s ? { token: s.token, phoneNumberId: s.phoneNumberId } : null;
  }

  sendText(conn: { token: string; phoneNumberId: string }, to: string, text: string) {
    return sendWhatsappTextMessage(conn.token, conn.phoneNumberId, to, text);
  }

  async record(m: { tenantId: string; phone: string; name: string | null; body: string; waMessageId: string | null; ok: boolean; error: string | null; phoneNumberId?: string | null }) {
    await recordWhatsappMessage({ tenantId: m.tenantId, direction: "OUT", contactPhone: m.phone, contactName: m.name, body: m.body, kind: "ai", waMessageId: m.waMessageId, status: m.ok ? "sent" : "failed", error: m.error, phoneNumberId: m.phoneNumberId });
  }
}
