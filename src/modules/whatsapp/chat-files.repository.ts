import type { PrismaClient } from "@prisma/client";
import type { IncomingFile } from "./chat-files.logic";

export interface ChatFileRow {
  id: string;
  messageId: string;
  waMediaId: string;
  phoneNumberId: string | null;
  kind: string;
  mimeType: string;
  name: string | null;
  size: number;
  status: string;
  attempts: number;
  triedAt: Date | null;
  createdAt: Date;
}

export interface ChatFileStore {
  create(tenantId: string, messageId: string, phoneNumberId: string | null, file: IncomingFile): Promise<ChatFileRow | null>;
  get(tenantId: string, id: string): Promise<ChatFileRow | null>;
  // محاولة واحدة في نفس الوقت (الشاشة والـ webhook مع بعض)
  claim(tenantId: string, id: string, attempts: number, now: Date): Promise<boolean>;
  finish(tenantId: string, id: string, status: "READY" | "FAILED" | "TOO_BIG", data: Buffer | null, mimeType: string | null, quotaBytes: number): Promise<void>;
  read(tenantId: string, id: string, start: number, end: number): Promise<Buffer | null>;
  clear(tenantId: string, id: string): Promise<boolean>;
}

const view = { id: true, messageId: true, waMediaId: true, phoneNumberId: true, kind: true, mimeType: true, name: true, size: true, status: true, attempts: true, triedAt: true, createdAt: true } as const;

export class PrismaChatFileRepository implements ChatFileStore {
  constructor(private readonly db: PrismaClient) {}

  create(tenantId: string, messageId: string, phoneNumberId: string | null, f: IncomingFile) {
    return this.db.whatsappChatFile
      .create({ data: { tenantId, messageId, phoneNumberId, waMediaId: f.mediaId, kind: f.kind, mimeType: f.mimeType, name: f.name }, select: view })
      .catch((err: { code?: string }) => {
        if (err?.code === "P2002") return null; // Meta بعتت نفس الرسالة مرتين
        throw err;
      });
  }

  get(tenantId: string, id: string) {
    return this.db.whatsappChatFile.findFirst({ where: { id, tenantId }, select: view });
  }

  async claim(tenantId: string, id: string, attempts: number, now: Date) {
    const r = await this.db.whatsappChatFile.updateMany({ where: { id, tenantId, attempts, status: { in: ["PENDING", "FAILED"] } }, data: { attempts: { increment: 1 }, triedAt: now } });
    return r.count === 1;
  }

  async finish(tenantId: string, id: string, status: "READY" | "FAILED" | "TOO_BIG", data: Buffer | null, mimeType: string | null, quotaBytes: number) {
    await this.db.$transaction(
      async (tx) => {
        if (data) {
          // المساحة خلصت: محتوى الأقدم بيتشال (الرسالة نفسها بتفضل)
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"wa-chat-files:" + tenantId}))`;
          let used = ((await tx.whatsappChatFile.aggregate({ where: { tenantId, status: "READY" }, _sum: { size: true } }))._sum.size ?? 0) + data.length;
          while (used > quotaBytes) {
            const old = await tx.whatsappChatFile.findFirst({ where: { tenantId, status: "READY" }, orderBy: { createdAt: "asc" }, select: { id: true, size: true } });
            if (!old) break;
            await tx.whatsappChatFile.update({ where: { id: old.id }, data: { data: null, status: "REMOVED" }, select: { id: true } });
            used -= old.size;
          }
        }
        // لو موظف حذفه وهو بينزل → يفضل محذوف
        await tx.whatsappChatFile.updateMany({
          where: { id, tenantId, status: { in: ["PENDING", "FAILED"] } },
          data: { status, ...(data ? { data: data as never, size: data.length } : {}), ...(mimeType ? { mimeType } : {}) },
        });
      },
      { timeout: 60_000 }
    );
  }

  async read(tenantId: string, id: string, start: number, end: number) {
    const rows = await this.db.$queryRaw<{ part: Buffer | null }[]>`
      SELECT substring("data" FROM ${start + 1}::int FOR ${end - start + 1}::int) AS part FROM "whatsapp_chat_files" WHERE "id" = ${id} AND "tenantId" = ${tenantId}`;
    return rows[0]?.part ? Buffer.from(rows[0].part) : null;
  }

  async clear(tenantId: string, id: string) {
    return (await this.db.whatsappChatFile.updateMany({ where: { id, tenantId }, data: { data: null, size: 0, status: "REMOVED" } })).count > 0;
  }
}
