import { Prisma, PrismaClient } from "@prisma/client";

export interface UploadedPhoto {
  id: string;
  name: string | null;
  mimeType: string;
  size: number;
  createdAt: Date;
}
export interface PhotoQuery {
  q?: string;
  skip: number;
  take: number;
}
export interface PhotoStore {
  list(tenantId: string, q: PhotoQuery): Promise<UploadedPhoto[]>;
  count(tenantId: string): Promise<number>;
  has(tenantId: string, id: string): Promise<boolean>;
  // نفس الصورة تاني = نفس الصف (بيطلع فوق)
  keep(tenantId: string, photo: { id: string; name: string; mimeType: string; data: Buffer }): Promise<void>;
  remove(tenantId: string, id: string): Promise<boolean>;
}

const VIEW = { id: true, name: true, mimeType: true, size: true, createdAt: true };

export class PhotoLibraryRepository implements PhotoStore {
  constructor(private readonly db: PrismaClient) {}

  list(tenantId: string, q: PhotoQuery) {
    return this.db.aiAsset.findMany({
      where: { tenantId, kind: "upload", ...(q.q ? { name: { contains: q.q, mode: "insensitive" as const } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: q.skip,
      take: q.take,
      select: VIEW,
    });
  }

  count(tenantId: string) {
    return this.db.aiAsset.count({ where: { tenantId, kind: "upload" } });
  }

  async has(tenantId: string, id: string) {
    return (await this.db.aiAsset.count({ where: { tenantId, id, kind: "upload" } })) > 0;
  }

  // الصورة ممكن تكون محفوظة أصلًا مع تصميم (reference) - بترجع للمكتبة من غير نسخة تانية
  async keep(tenantId: string, p: { id: string; name: string; mimeType: string; data: Buffer }) {
    await this.db.$executeRaw(
      Prisma.sql`INSERT INTO "ai_assets" ("id", "tenantId", "kind", "name", "mimeType", "size", "data", "createdAt")
        VALUES (${p.id}, ${tenantId}, 'upload', ${p.name}, ${p.mimeType}, ${p.data.length}, ${p.data}, ${new Date()})
        ON CONFLICT ("id") DO UPDATE SET "kind" = 'upload', "createdAt" = EXCLUDED."createdAt",
          "name" = CASE WHEN EXCLUDED."name" = '' THEN "ai_assets"."name" ELSE EXCLUDED."name" END
        WHERE "ai_assets"."tenantId" = ${tenantId}`
    );
  }

  // لو تصميم بيستخدمها بتختفي من المكتبة بس، وتفضل محفوظة عشان "استخدمها تاني" تفضل شغالة
  async remove(tenantId: string, id: string) {
    const used = JSON.stringify({ refs: [{ id }] });
    const [hidden, deleted] = await this.db.$transaction([
      this.db.$executeRaw(
        Prisma.sql`UPDATE "ai_assets" SET "kind" = 'reference', "name" = COALESCE("name", '') WHERE "id" = ${id} AND "tenantId" = ${tenantId} AND "kind" = 'upload'
          AND EXISTS (SELECT 1 FROM "ai_generations" WHERE "tenantId" = ${tenantId} AND "tool" = 'image' AND "input" @> ${used}::jsonb)`
      ),
      this.db.$executeRaw(Prisma.sql`DELETE FROM "ai_assets" WHERE "id" = ${id} AND "tenantId" = ${tenantId} AND "kind" = 'upload'`),
    ]);
    return hidden + deleted > 0;
  }
}
