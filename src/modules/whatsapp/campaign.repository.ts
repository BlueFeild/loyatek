import { Prisma, PrismaClient } from "@prisma/client";
import { isMetaTestNumber, recordWhatsappMessage } from "./whatsapp.service";
import { openTenantIds } from "../../utils/account-access";

// اللي خدمة إرسال الحملات محتاجاه من التخزين (Prisma أو نسخة في الذاكرة للاختبار)

export interface MetaConnection {
  token: string;
  phoneNumberId: string;
  // رقم حقيقي (مش رقم تجربة من ميتا): ميتا بترفض hello_world منه
  realNumber?: boolean;
}

export interface CampaignTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
  metaTemplateId: string | null;
  bodyText: string;
  format: string | null;
  headerImageDataUrl: string | null;
  headerType?: string | null;
  headerMediaDataUrl?: string | null;
  headerFileName?: string | null;
  footerText?: string | null;
  buttons?: unknown;
  buttonText?: string | null;
  buttonUrl?: string | null;
  cards: unknown;
}

export interface CampaignForSend {
  id: string;
  tenantId: string;
  kind: "TEXT" | "VOICE";
  status: string;
  sentCount: number;
  audioBase64: string | null;
  recipients: { phone: string; name: string }[];
  // فاضي = قايمة الإكسل. غير كده = المشتركين في دفتر جهات الاتصال اللي عليهم التاجز دي
  audienceTags: string[];
  audienceMatch: "any" | "all";
  template: CampaignTemplate | null;
  // محفوظة من شاشة الحملات ولسه ماتطلقتش
  unfinished?: boolean;
}

export interface OutgoingMessage {
  tenantId: string;
  contactPhone: string;
  contactName: string | null;
  body: string;
  waMessageId: string | null;
  ok: boolean;
  error: string | null;
  unknown?: boolean; // Meta ماردتش في الوقت: ممكن تكون وصلت
  campaignId?: string | null;
}

export interface CampaignStore {
  connection(tenantId: string): Promise<MetaConnection | null>;
  findForSend(tenantId: string, id: string): Promise<CampaignForSend | null>;
  setTemplateStatus(templateId: string, status: string, rejectionReason: string | null): Promise<CampaignTemplate>;
  // قفل ذرّي: DRAFT / READY / SCHEDULED / FAILED ← SENDING. false = حد تاني بيبعتها أو اتبعتت خلاص
  claim(tenantId: string, id: string): Promise<boolean>;
  // الجمهور من دفتر جهات الاتصال (المشتركين بس) + مين في القايمة ألغى الاشتراك
  audience(tenantId: string, tags: string[], match: "any" | "all"): Promise<{ phone: string; name: string }[]>;
  optedOutAmong(tenantId: string, phones: string[]): Promise<Set<string>>;
  // جدولة: DRAFT / READY / FAILED / SCHEDULED ← SCHEDULED بميعاد. false = بتتبعت أو اتبعتت
  schedule(tenantId: string, id: string, at: Date): Promise<boolean>;
  unschedule(tenantId: string, id: string): Promise<boolean>;
  // حملة مجدولة بتستنى (موافقة ميتا): ميعاد جديد + ملاحظة
  postpone(id: string, at: Date, note: string): Promise<void>;
  dueScheduled(now: Date, limit: number): Promise<{ id: string; tenantId: string }[]>;
  // حملة مجدولة ماقدرتش تتبعت في ميعادها (القالب اترفض مثلًا) ← FAILED مع السبب
  markFailed(id: string, error: string): Promise<void>;
  // لو التحضير فشل بعد القفل (رفع صورة مثلًا) نرجّعها للحالة اللي كانت عليها
  release(id: string, status: string): Promise<void>;
  progress(id: string, sent: number, failed: number): Promise<void>;
  finish(id: string, status: "SENT" | "FAILED", sent: number, failed: number, skipped?: number, lastError?: string | null): Promise<void>;
  // مين مانبعتلوش تاني في التكملة: اللي وصلته + اللي مش معروف (مهلة). sent = المؤكد بس (للعدّاد)
  alreadySent(id: string): Promise<{ phones: Set<string>; sent: number }>;
  // إرسال جديد للحملة نفسها (قايمة جديدة): رسايل المرات اللي فاتت مابتتحسبش "وصلته خلاص"
  newRound(id: string): Promise<void>;
  // حملات فضلت SENDING من غير أي تقدم (السيرفر اتعاد تشغيله) ← FAILED عشان تتبعت تاني
  // tenantId = null ← كل الشركات (الـ job)
  expireStale(tenantId: string | null, before: Date, exceptIds: string[], note: string): Promise<number>;
  recordOutgoing(m: OutgoingMessage): Promise<void>;
}

const CLAIMABLE = ["DRAFT", "READY", "SCHEDULED", "FAILED"] as const;
const SCHEDULABLE = ["DRAFT", "READY", "FAILED", "SCHEDULED"] as const;

// الوصول لقاعدة البيانات بس - مفيش منطق هنا
export class PrismaCampaignRepository implements CampaignStore {
  constructor(private readonly db: PrismaClient) {}

  async connection(tenantId: string) {
    const s = await this.db.whatsappSettings.findUnique({ where: { tenantId }, select: { isConnected: true, metaAccessToken: true, metaPhoneNumberId: true, displayPhoneNumber: true } });
    if (!s?.isConnected || !s.metaAccessToken || !s.metaPhoneNumberId) return null;
    return { token: s.metaAccessToken, phoneNumberId: s.metaPhoneNumberId, realNumber: !isMetaTestNumber(s.displayPhoneNumber) };
  }

  async findForSend(tenantId: string, id: string): Promise<CampaignForSend | null> {
    const c = await this.db.whatsappCampaign.findFirst({
      where: { id, tenantId },
      select: { id: true, tenantId: true, kind: true, status: true, sentCount: true, audioBase64: true, recipients: true, audienceTags: true, audienceMatch: true, template: { select: templateFields } },
    });
    if (!c) return null;
    const saved = c.template ? 0 : await this.db.whatsappCampaign.count({ where: { id, tenantId, draft: { not: Prisma.AnyNull } } });
    const recipients = Array.isArray(c.recipients) ? (c.recipients as { phone: string; name: string }[]) : [];
    return { ...c, recipients, unfinished: saved > 0, audienceMatch: c.audienceMatch === "all" ? "all" : "any" };
  }

  setTemplateStatus(templateId: string, status: string, rejectionReason: string | null) {
    return this.db.whatsappTemplate.update({ where: { id: templateId }, data: { status: status as never, rejectionReason }, select: templateFields });
  }

  async claim(tenantId: string, id: string) {
    const r = await this.db.whatsappCampaign.updateMany({
      where: { id, tenantId, status: { in: [...CLAIMABLE] } },
      data: { status: "SENDING", sentCount: 0, failedCount: 0, skippedCount: 0, sendingAt: new Date(), lastError: null },
    });
    return r.count === 1;
  }

  async audience(tenantId: string, tags: string[], match: "any" | "all") {
    const rows = await this.db.whatsappContact.findMany({
      where: { tenantId, optedOut: false, tags: match === "all" ? { hasEvery: tags } : { hasSome: tags } },
      select: { phone: true, name: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => ({ phone: r.phone, name: r.name ?? "" }));
  }

  async optedOutAmong(tenantId: string, phones: string[]) {
    if (phones.length === 0) return new Set<string>();
    const rows = await this.db.whatsappContact.findMany({ where: { tenantId, optedOut: true, phone: { in: phones } }, select: { phone: true } });
    return new Set(rows.map((r) => r.phone));
  }

  async schedule(tenantId: string, id: string, at: Date) {
    const r = await this.db.whatsappCampaign.updateMany({ where: { id, tenantId, status: { in: [...SCHEDULABLE] } }, data: { status: "SCHEDULED", scheduledAt: at, lastError: null } });
    return r.count === 1;
  }

  async postpone(id: string, at: Date, note: string) {
    await this.db.whatsappCampaign.updateMany({ where: { id, status: "SCHEDULED" }, data: { scheduledAt: at, lastError: note } });
  }

  async unschedule(tenantId: string, id: string) {
    const r = await this.db.whatsappCampaign.updateMany({ where: { id, tenantId, status: "SCHEDULED" }, data: { status: "DRAFT", scheduledAt: null } });
    return r.count === 1;
  }

  // شركة موقوفة/مؤرشفة: حملتها المجدولة بتستنى (ماتتبعتش) لحد ما الحساب يرجع (تدقيق MSG-05)
  async dueScheduled(now: Date, limit: number) {
    const due = await this.db.whatsappCampaign.findMany({ where: { status: "SCHEDULED", scheduledAt: { lte: now } }, orderBy: { scheduledAt: "asc" }, take: limit * 4, select: { id: true, tenantId: true } });
    const open = await openTenantIds(due.map((d: { tenantId: string }) => d.tenantId));
    return due.filter((d: { tenantId: string }) => open.has(d.tenantId)).slice(0, limit);
  }

  async markFailed(id: string, error: string) {
    await this.db.whatsappCampaign.updateMany({ where: { id, status: { in: ["SCHEDULED", "SENDING"] } }, data: { status: "FAILED", lastError: error.slice(0, 1000), sendingAt: null } });
  }

  async release(id: string, status: string) {
    await this.db.whatsappCampaign.updateMany({ where: { id, status: "SENDING" }, data: { status: status as never, sendingAt: null } });
  }

  async progress(id: string, sent: number, failed: number) {
    await this.db.whatsappCampaign.updateMany({ where: { id, status: "SENDING" }, data: { sentCount: sent, failedCount: failed, sendingAt: new Date() } });
  }

  async finish(id: string, status: "SENT" | "FAILED", sent: number, failed: number, skipped = 0, lastError: string | null = null) {
    await this.db.whatsappCampaign.updateMany({ where: { id }, data: { status, sentCount: sent, failedCount: failed, skippedCount: skipped, lastError, sendingAt: null } });
  }

  async alreadySent(id: string) {
    const rows = await this.db.whatsappMessage.findMany({ where: { campaignId: id, direction: "OUT", kind: "campaign", status: { not: "failed" } }, select: { contactPhone: true, status: true } });
    return { phones: new Set(rows.map((r) => r.contactPhone)), sent: new Set(rows.filter((r) => r.status !== "unknown").map((r) => r.contactPhone)).size };
  }

  async newRound(id: string) {
    await this.db.whatsappMessage.updateMany({ where: { campaignId: id, kind: "campaign" }, data: { kind: "campaign_past" } });
  }

  async expireStale(tenantId: string | null, before: Date, exceptIds: string[], note: string) {
    const where = { ...(tenantId ? { tenantId } : {}), status: "SENDING" as const, OR: [{ sendingAt: null }, { sendingAt: { lt: before } }], id: { notIn: exceptIds } };
    const stale = await this.db.whatsappCampaign.findMany({ where, select: { id: true }, take: 50 });
    let n = 0;
    for (const { id } of stale) {
      // العدد الحقيقي من الرسايل المسجلة (العدّاد بيتحدث كل 10 رسايل بس)
      const sentCount = (await this.alreadySent(id)).sent;
      n += (await this.db.whatsappCampaign.updateMany({ where: { ...where, id }, data: { status: "FAILED", sendingAt: null, sentCount, lastError: note } })).count;
    }
    return n;
  }

  async recordOutgoing(m: OutgoingMessage) {
    await recordWhatsappMessage({
      tenantId: m.tenantId,
      direction: "OUT",
      contactPhone: m.contactPhone,
      contactName: m.contactName,
      body: m.body,
      kind: "campaign",
      waMessageId: m.waMessageId,
      status: m.ok ? "sent" : m.unknown ? "unknown" : "failed",
      error: m.error,
      campaignId: m.campaignId ?? null,
    });
  }
}

const templateFields = {
  id: true,
  name: true,
  language: true,
  status: true,
  metaTemplateId: true,
  bodyText: true,
  format: true,
  headerImageDataUrl: true,
  headerType: true,
  headerMediaDataUrl: true,
  headerFileName: true,
  footerText: true,
  buttons: true,
  buttonText: true,
  buttonUrl: true,
  cards: true,
} as const;
