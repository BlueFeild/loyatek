import type { PrismaClient } from "@prisma/client";
import type { MediaKind } from "./media.logic";
import type { ChatMediaGateway } from "./media.service";
import { uploadImageMedia } from "./rich-templates";
import { graphBase, recordWhatsappMessage } from "./whatsapp.service";

// الإرسال الحقيقي عند ميتا: رفع الملف ← رسالة image / video بالـ id
export class MetaChatMediaGateway implements ChatMediaGateway {
  constructor(
    private readonly db: PrismaClient,
    private readonly senders: { senderFor(tenantId: string, opts: { customerPhone?: string | null }): Promise<{ token: string; phoneNumberId: string } | null> }
  ) {}

  sender(tenantId: string, customerPhone: string) {
    return this.senders.senderFor(tenantId, { customerPhone });
  }

  async lastInboundAt(tenantId: string, phone: string) {
    const m = await this.db.whatsappMessage.findFirst({ where: { tenantId, contactPhone: phone, direction: "IN" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    return m?.createdAt ?? null;
  }

  upload(token: string, phoneNumberId: string, mimeType: string, data: Buffer) {
    return uploadImageMedia(token, phoneNumberId, `data:${mimeType};base64,${data.toString("base64")}`);
  }

  async send(token: string, phoneNumberId: string, to: string, kind: MediaKind, mediaId: string, caption: string) {
    try {
      const res = await fetch(`${graphBase()}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: kind, [kind]: { id: mediaId, ...(caption ? { caption } : {}) } }),
        signal: AbortSignal.timeout(20_000),
      });
      const d = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; error?: { message?: string } };
      if (!res.ok) return { ok: false, error: d.error?.message || "Meta rejected the message" };
      return { ok: true, messageId: d.messages?.[0]?.id };
    } catch (err) {
      return { ok: false, error: `Could not reach Meta: ${(err as Error).message}` };
    }
  }

  record(m: { tenantId: string; phone: string; body: string; kind: string; waMessageId: string | null; ok: boolean; error: string | null; phoneNumberId: string }) {
    return recordWhatsappMessage({ tenantId: m.tenantId, direction: "OUT", contactPhone: m.phone, body: m.body, kind: m.kind, waMessageId: m.waMessageId, status: m.ok ? "sent" : "failed", error: m.error, phoneNumberId: m.phoneNumberId });
  }
}
