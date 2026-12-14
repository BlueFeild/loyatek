import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { MEDIA_LIMITS, checkMedia, cleanMediaName, quotaProblem, type MediaKind } from "./media.logic";
import type { MediaStore } from "./media.repository";

// اللي الخدمة محتاجاه عشان تبعت ملف في محادثة (ميتا الحقيقية أو نسخة للاختبار)
export interface ChatMediaGateway {
  sender(tenantId: string, customerPhone: string): Promise<{ token: string; phoneNumberId: string } | null>;
  lastInboundAt(tenantId: string, phone: string): Promise<Date | null>;
  upload(token: string, phoneNumberId: string, mimeType: string, data: Buffer): Promise<{ ok: boolean; mediaId?: string; error?: string }>;
  send(token: string, phoneNumberId: string, to: string, kind: MediaKind, mediaId: string, caption: string): Promise<{ ok: boolean; messageId?: string; error?: string }>;
  record(m: { tenantId: string; phone: string; body: string; kind: string; waMessageId: string | null; ok: boolean; error: string | null; phoneNumberId: string }): Promise<unknown>;
}

const WINDOW_MS = 24 * 3600_000;

// مكتبة الصور والفيديو + إرسال ملف منها في محادثة (جوه نافذة الـ24 ساعة بس)
export class WhatsappMediaService {
  constructor(
    private readonly store: MediaStore,
    private readonly chat: ChatMediaGateway,
    private readonly now: () => Date = () => new Date()
  ) {}

  async list(tenantId: string, q: { kind?: MediaKind; search?: string; page: number }) {
    const take = MEDIA_LIMITS.pageSize;
    const [r, usage] = await Promise.all([this.store.list(tenantId, { kind: q.kind, search: q.search?.trim() || undefined, skip: (q.page - 1) * take, take }), this.store.usage(tenantId)]);
    return { ...r, page: q.page, pageSize: take, files: usage.files, usedBytes: usage.bytes, quotaBytes: MEDIA_LIMITS.quotaBytes };
  }

  async upload(tenantId: string, name: string | undefined, data: Buffer) {
    const checked = checkMedia(data);
    if (!checked.ok) throw new ValidationError(checked.problem);
    const row = await this.store.create(tenantId, { kind: checked.kind, name: cleanMediaName(name, checked.kind), mimeType: checked.mimeType, data }, MEDIA_LIMITS.quotaBytes);
    if (!row) throw new AppError(413, "MEDIA_QUOTA", quotaProblem(MEDIA_LIMITS.quotaBytes, 1)!);
    return row;
  }

  async meta(tenantId: string, id: string) {
    const m = await this.store.meta(tenantId, id);
    if (!m) throw new NotFoundError("File not found");
    return m;
  }

  read(tenantId: string, id: string, start: number, end: number) {
    return this.store.read(tenantId, id, start, end);
  }

  async remove(tenantId: string, id: string) {
    if (!(await this.store.remove(tenantId, id))) throw new NotFoundError("File not found");
    return { ok: true as const };
  }

  // kind في السجل = "image:<id>" عشان الشاشة تعرض الصورة نفسها من المكتبة
  async sendToChat(tenantId: string, rawPhone: string, mediaId: string, caption: string) {
    const phone = rawPhone.replace(/[^\d]/g, "");
    const m = await this.meta(tenantId, mediaId);
    if (m.mimeType === "image/webp") throw new ValidationError("WhatsApp doesn't accept WebP photos — upload it again as JPG or PNG.");
    const conn = await this.chat.sender(tenantId, phone);
    if (!conn) throw new ValidationError("Connect WhatsApp first.");
    const last = await this.chat.lastInboundAt(tenantId, phone);
    if (!last || this.now().getTime() - last.getTime() >= WINDOW_MS) throw new AppError(422, "WINDOW_CLOSED", "The customer hasn't written in 24h — WhatsApp only allows templates now");
    const data = await this.store.read(tenantId, mediaId, 0, m.size - 1);
    if (!data) throw new NotFoundError("File not found");
    const up = await this.chat.upload(conn.token, conn.phoneNumberId, m.mimeType, data);
    const kind = m.kind as MediaKind;
    const sent = up.ok && up.mediaId ? await this.chat.send(conn.token, conn.phoneNumberId, phone, kind, up.mediaId, caption) : { ok: false, error: up.error ?? "Meta rejected the file", messageId: undefined };
    const row = await this.chat.record({
      tenantId,
      phone,
      body: caption || (kind === "video" ? "🎬" : "🖼️"),
      kind: `${kind}:${m.id}`,
      waMessageId: sent.messageId ?? null,
      ok: sent.ok,
      error: sent.ok ? null : sent.error ?? null,
      phoneNumberId: conn.phoneNumberId,
    });
    if (!sent.ok) throw new ValidationError(sent.error ?? "Meta rejected the file");
    return row;
  }
}
