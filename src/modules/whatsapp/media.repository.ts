import { Prisma, type PrismaClient } from "@prisma/client";
import type { MediaKind } from "./media.logic";

// مكتبة الوسائط من التخزين - القايمة من غير البايتات أبدًا
export interface MediaItem {
  id: string;
  kind: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: Date;
}

export interface MediaStore {
  list(tenantId: string, q: { kind?: MediaKind; search?: string; skip: number; take: number }): Promise<{ items: MediaItem[]; total: number }>;
  usage(tenantId: string): Promise<{ files: number; bytes: number }>;
  // بيرجّع null لو الحصة اتملت (الحساب والإضافة تحت قفل واحد عشان رفعين مع بعض مايعدّوش الحد)
  create(tenantId: string, input: { kind: MediaKind; name: string; mimeType: string; data: Buffer }, quotaBytes: number): Promise<MediaItem | null>;
  meta(tenantId: string, id: string): Promise<MediaItem | null>;
  read(tenantId: string, id: string, start: number, end: number): Promise<Buffer | null>;
  remove(tenantId: string, id: string): Promise<boolean>;
}

const view = { id: true, kind: true, name: true, mimeType: true, size: true, createdAt: true } as const;

export class PrismaMediaRepository implements MediaStore {
  constructor(private readonly db: PrismaClient) {}

  async list(tenantId: string, q: { kind?: MediaKind; search?: string; skip: number; take: number }) {
    const where: Prisma.WhatsappMediaWhereInput = { tenantId, ...(q.kind ? { kind: q.kind } : {}), ...(q.search ? { name: { contains: q.search, mode: "insensitive" } } : {}) };
    const [items, total] = await Promise.all([
      this.db.whatsappMedia.findMany({ where, select: view, orderBy: { createdAt: "desc" }, skip: q.skip, take: q.take }),
      this.db.whatsappMedia.count({ where }),
    ]);
    return { items, total };
  }

  async usage(tenantId: string) {
    const r = await this.db.whatsappMedia.aggregate({ where: { tenantId }, _count: true, _sum: { size: true } });
    return { files: r._count, bytes: r._sum.size ?? 0 };
  }

  create(tenantId: string, input: { kind: MediaKind; name: string; mimeType: string; data: Buffer }, quotaBytes: number) {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"wa-media:" + tenantId}))`;
        const used = (await tx.whatsappMedia.aggregate({ where: { tenantId }, _sum: { size: true } }))._sum.size ?? 0;
        if (used + input.data.length > quotaBytes) return null;
        return tx.whatsappMedia.create({ data: { tenantId, kind: input.kind, name: input.name, mimeType: input.mimeType, size: input.data.length, data: input.data as never }, select: view });
      },
      { timeout: 60_000 }
    );
  }

  meta(tenantId: string, id: string) {
    return this.db.whatsappMedia.findFirst({ where: { id, tenantId }, select: view });
  }

  async read(tenantId: string, id: string, start: number, end: number) {
    const rows = await this.db.$queryRaw<{ part: Buffer }[]>`
      SELECT substring("data" FROM ${start + 1}::int FOR ${end - start + 1}::int) AS part FROM "whatsapp_media" WHERE "id" = ${id} AND "tenantId" = ${tenantId}`;
    return rows[0] ? Buffer.from(rows[0].part) : null;
  }

  async remove(tenantId: string, id: string) {
    return (await this.db.whatsappMedia.deleteMany({ where: { id, tenantId } })).count > 0;
  }
}
