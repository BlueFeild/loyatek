import { NotFoundError } from "../../core/errors";
import { CHAT_FILE_LIMITS, canRetry, type IncomingFile } from "./chat-files.logic";
import type { ChatFileRow, ChatFileStore } from "./chat-files.repository";

export interface ChatFileFetcher {
  fetch(token: string, phoneNumberId: string, mediaId: string): Promise<{ tooBig: true } | { tooBig: false; data: Buffer; mimeType: string | null }>;
}
// التوكن بتاع الرقم اللي الملف وصل عليه
export type ChatFileSender = (tenantId: string, phoneNumberId: string | null) => Promise<{ token: string; phoneNumberId: string } | null>;

// صور وصوت وفيديو وملفات العملاء: تتحفظ أول ما توصل، ولو التنزيل فشل بنحاول تاني لما الموظف يفتح المحادثة
export class WhatsappChatFileService {
  constructor(
    private readonly store: ChatFileStore,
    private readonly fetcher: ChatFileFetcher,
    private readonly sender: ChatFileSender,
    private readonly now: () => Date = () => new Date()
  ) {}

  // من الـ webhook: بيسجّل الملف فورًا، والتنزيل في الخلفية (الرد الآلي مايستناش)
  async receive(tenantId: string, messageId: string, phoneNumberId: string | null, file: IncomingFile): Promise<void> {
    const row = await this.store.create(tenantId, messageId, phoneNumberId, file);
    if (row) void this.download(tenantId, row);
  }

  async download(tenantId: string, f: ChatFileRow): Promise<void> {
    if (!canRetry(f, this.now()) || !(await this.store.claim(tenantId, f.id, f.attempts, this.now()))) return;
    try {
      const conn = await this.sender(tenantId, f.phoneNumberId);
      if (!conn) throw new Error("WhatsApp isn't connected");
      const got = await this.fetcher.fetch(conn.token, conn.phoneNumberId, f.waMediaId);
      if (got.tooBig) await this.store.finish(tenantId, f.id, "TOO_BIG", null, null, CHAT_FILE_LIMITS.quotaBytes);
      else await this.store.finish(tenantId, f.id, "READY", got.data, got.mimeType, CHAT_FILE_LIMITS.quotaBytes);
    } catch (err) {
      console.warn(`[whatsapp-files] ${f.kind} ${f.id}: ${(err as Error)?.message}`);
      await this.store.finish(tenantId, f.id, "FAILED", null, null, CHAT_FILE_LIMITS.quotaBytes).catch(() => {});
    }
  }

  async open(tenantId: string, id: string): Promise<ChatFileRow> {
    let f = await this.store.get(tenantId, id);
    if (f && f.status !== "READY" && canRetry(f, this.now())) {
      await this.download(tenantId, f);
      f = await this.store.get(tenantId, id);
    }
    if (!f || f.status !== "READY") throw new NotFoundError("This file isn't available here. Open WhatsApp on the phone to see it.");
    return f;
  }

  read(tenantId: string, id: string, start: number, end: number) {
    return this.store.read(tenantId, id, start, end);
  }

  async remove(tenantId: string, id: string) {
    if (!(await this.store.clear(tenantId, id))) throw new NotFoundError("File not found");
    return { ok: true as const };
  }
}
