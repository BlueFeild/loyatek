// تنبيهات صندوق الواتساب + المحادثات اللي ماتقريتش (2026-12-01)
// - رسالة جديدة من عميل وكل حاجة كانت مقرية ← إشعار واحد (مش إشعار لكل رسالة)
// - المحادثة اتحوّلت لموظف (الموظف الذكي قال "محتاج حد من الفريق") ← إشعار
// - اتقرت = حد فتح المحادثة (lastReadAt). الصفوف القديمة اتعلّمت مقرية في الـ migration.
import { prisma } from "../../config/db";
import { createNotification } from "../notifications/notifications.service";

export interface ConvSnapshot {
  exists: boolean;
  status: string;
  hadUnread: boolean;
}

// حالة المحادثة قبل ما الرسالة الجديدة تتسجل
export async function snapshotConversation(tenantId: string, phone: string): Promise<ConvSnapshot> {
  const c = await prisma.whatsappConversation.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: { status: true, lastInboundAt: true, lastReadAt: true } });
  if (!c) return { exists: false, status: "open", hadUnread: false };
  const hadUnread = Boolean(c.lastInboundAt && (!c.lastReadAt || c.lastInboundAt > c.lastReadAt));
  return { exists: true, status: c.status, hadUnread };
}

const who = (name: string | null | undefined, phone: string) => (name?.trim() ? name.trim() : `+${phone}`);
const preview = (text: string) => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

// بعد ما الرسالة اتعاملت (البوت/الموظف الذكي/السيناريو): إشعار لو لازم
const FILE_TEXT: Record<string, string> = { "[image]": "📷 Photo", "[video]": "🎬 Video", "[audio]": "🎤 Voice message", "[document]": "📄 File" };

export async function alertInbound(tenantId: string, input: { phone: string; name?: string | null; text: string; before: ConvSnapshot }) {
  const after = await prisma.whatsappConversation.findUnique({ where: { tenantId_phone: { tenantId, phone: input.phone } }, select: { status: true, handoffReason: true } });
  const link = `/whatsapp?tab=chats&chat=${input.phone}`;
  // اتحوّلت لموظف دلوقتي (مش كانت محوّلة قبلها)
  if (after?.status === "handoff" && input.before.status !== "handoff") {
    await createNotification({
      tenantId,
      type: "WHATSAPP_MESSAGE",
      title: `${who(input.name, input.phone)} needs a person`,
      body: after.handoffReason ? preview(after.handoffReason) : preview(input.text),
      link,
    });
    return "handoff" as const;
  }
  // أول رسالة جديدة بعد ما كل حاجة اتقرت
  if (!input.before.hadUnread) {
    await createNotification({ tenantId, type: "WHATSAPP_MESSAGE", title: `New WhatsApp message from ${who(input.name, input.phone)}`, body: preview(FILE_TEXT[input.text] ?? (input.text || "(photo / file)")), link });
    return "new" as const;
  }
  return null;
}

// فتح المحادثة = اتقرت
export async function markConversationRead(tenantId: string, phone: string, at: Date = new Date()) {
  await prisma.whatsappConversation.updateMany({ where: { tenantId, phone }, data: { lastReadAt: at } });
}

// عدد الرسايل اللي ماتقريتش لكل رقم (للمحادثات اللي فيها جديد بس)
export async function unreadByPhone(tenantId: string): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ phone: string; n: bigint }[]>`
    SELECT c."phone" AS phone,
      (SELECT count(*) FROM "whatsapp_messages" m
        WHERE m."tenantId" = c."tenantId" AND m."contactPhone" = c."phone" AND m."direction" = 'IN'
          AND m."createdAt" > COALESCE(c."lastReadAt", 'epoch'::timestamp)) AS n
    FROM "whatsapp_conversations" c
    WHERE c."tenantId" = ${tenantId} AND c."lastInboundAt" IS NOT NULL
      AND (c."lastReadAt" IS NULL OR c."lastInboundAt" > c."lastReadAt")`;
  return new Map(rows.filter((r) => Number(r.n) > 0).map((r) => [r.phone, Number(r.n)]));
}

// للشريط الجانبي: كام محادثة فيها جديد + كام محتاجة موظف
export async function unreadSummary(tenantId: string) {
  const [byPhone, handoff] = await Promise.all([unreadByPhone(tenantId), prisma.whatsappConversation.count({ where: { tenantId, status: "handoff" } })]);
  let messages = 0;
  for (const n of byPhone.values()) messages += n;
  return { chats: byPhone.size, messages, handoff };
}
