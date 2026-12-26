import { Prisma, PrismaClient } from "@prisma/client";
import { AppError } from "../../core/errors";
import { LIBRARY_TOOLS, TOOLS_BY_TYPE, type LibraryQuery } from "./ai-library.logic";
import { MAX_PHOTOS } from "../store/store.logic";

export interface LibraryRow {
  id: string;
  tool: string;
  kind: string;
  input: unknown;
  output: unknown;
  status: string;
  favorite: boolean;
  creditsUsed: number;
  createdAt: Date;
  assets: { id: string; kind: string; mimeType: string; size: number }[];
}

export interface PhotoTarget {
  id: string;
  name: string;
  group: string | null;
  hasPhoto: boolean;
}

// اللي الخدمة محتاجاه من التخزين - كل حاجة بشركة صاحب الطلب بس
export interface LibraryStore {
  list(tenantId: string, q: LibraryQuery): Promise<LibraryRow[]>;
  setFavorite(tenantId: string, id: string, favorite: boolean): Promise<boolean>;
  // false = مش موجود (أو لسه بيتعمل - فيديو PENDING مابيتمسحش عشان رجوع النقاط)
  remove(tenantId: string, id: string): Promise<"deleted" | "missing" | "pending">;
  photoTargets(tenantId: string): Promise<{ menu: PhotoTarget[]; store: PhotoTarget[] }>;
  setMenuPhoto(tenantId: string, itemId: string, dataUrl: string): Promise<boolean>;
  addStorePhoto(tenantId: string, productId: string, dataUrl: string): Promise<boolean>;
}

const ASSETS = { assets: { select: { id: true, kind: true, mimeType: true, size: true }, orderBy: { createdAt: "asc" as const } } };

// الوصول لقاعدة البيانات بس (مفيش منطق هنا)
export class AiLibraryRepository implements LibraryStore {
  constructor(private readonly db: PrismaClient) {}

  async list(tenantId: string, q: LibraryQuery): Promise<LibraryRow[]> {
    const tools = q.type ? TOOLS_BY_TYPE[q.type] : LIBRARY_TOOLS;
    const where: Prisma.AiGenerationWhereInput = { tenantId, tool: { in: tools }, status: { not: "FAILED" } };
    if (q.favorite) where.favorite = true;
    if (q.before) where.createdAt = { lt: new Date(q.before) };
    if (q.q) {
      // البحث في نص الطلب والنتيجة (JSON كنص) - بنجيب الأرقام الأول بشركة صاحب الطلب
      const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const ids = await this.db.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT "id" FROM "ai_generations" WHERE "tenantId" = ${tenantId} AND "tool" IN (${Prisma.join(tools)})
          AND ("input"::text ILIKE ${like} OR "output"::text ILIKE ${like}) ORDER BY "createdAt" DESC LIMIT 500`
      );
      where.id = { in: ids.map((r) => r.id) };
    }
    return this.db.aiGeneration.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: q.limit,
      select: { id: true, tool: true, kind: true, input: true, output: true, status: true, favorite: true, creditsUsed: true, createdAt: true, ...ASSETS },
    });
  }

  async setFavorite(tenantId: string, id: string, favorite: boolean) {
    const r = await this.db.aiGeneration.updateMany({ where: { id, tenantId, tool: { in: LIBRARY_TOOLS } }, data: { favorite } });
    return r.count === 1;
  }

  async remove(tenantId: string, id: string) {
    const before = await this.db.aiGeneration.findFirst({ where: { id, tenantId, tool: "image" }, select: { input: true } });
    const r = await this.db.aiGeneration.deleteMany({ where: { id, tenantId, tool: { in: LIBRARY_TOOLS }, status: { not: "PENDING" } } });
    if (r.count === 1) {
      await this.dropUnusedReferences(tenantId, before?.input);
      return "deleted" as const;
    }
    const pending = await this.db.aiGeneration.count({ where: { id, tenantId, status: "PENDING" } });
    return pending ? ("pending" as const) : ("missing" as const);
  }

  // الصور اللي اترفعت مع التصميم: بتتمسح لو مفيش تصميم تاني بيستخدمها
  private async dropUnusedReferences(tenantId: string, input: unknown) {
    const refs = (input as { refs?: { id?: unknown }[] } | null)?.refs;
    if (!Array.isArray(refs)) return;
    for (const id of new Set(refs.map((x) => x?.id).filter((x): x is string => typeof x === "string"))) {
      const used = JSON.stringify({ refs: [{ id }] });
      await this.db.$executeRaw(
        Prisma.sql`DELETE FROM "ai_assets" WHERE "id" = ${id} AND "tenantId" = ${tenantId} AND "kind" = 'reference'
          AND NOT EXISTS (SELECT 1 FROM "ai_generations" WHERE "tenantId" = ${tenantId} AND "tool" = 'image' AND "input" @> ${used}::jsonb)`
      );
    }
  }

  async photoTargets(tenantId: string) {
    const [items, products] = await Promise.all([
      this.db.menuItem.findMany({
        where: { tenantId, category: { isDemo: false } },
        select: { id: true, name: true, category: { select: { name: true } } },
        orderBy: [{ category: { sortOrder: "asc" } }, { sortOrder: "asc" }],
        take: 500,
      }),
      this.db.storeProduct.findMany({ where: { tenantId }, select: { id: true, name: true, _count: { select: { photos: true } } }, orderBy: { createdAt: "desc" }, take: 500 }),
    ]);
    // هل الطبق عنده صورة؟ (من غير ما نجيب الصورة نفسها)
    const withPhoto = new Set(
      (await this.db.menuItem.findMany({ where: { tenantId, photoDataUrl: { not: null } }, select: { id: true } })).map((r) => r.id)
    );
    return {
      menu: items.map((i) => ({ id: i.id, name: i.name, group: i.category?.name ?? null, hasPhoto: withPhoto.has(i.id) })),
      store: products.map((p) => ({ id: p.id, name: p.name, group: null, hasPhoto: p._count.photos > 0 })),
    };
  }

  async setMenuPhoto(tenantId: string, itemId: string, dataUrl: string) {
    const r = await this.db.menuItem.updateMany({ where: { id: itemId, tenantId }, data: { photoDataUrl: dataUrl } });
    return r.count === 1;
  }

  // نفس حد المتجر (12 صورة للمنتج) + قفل على المنتج عشان طلبين في نفس اللحظة مايعدّوش الحد
  async addStorePhoto(tenantId: string, productId: string, dataUrl: string) {
    return this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT "id" FROM "store_products" WHERE "id" = ${productId} AND "tenantId" = ${tenantId} FOR UPDATE`
      );
      if (locked.length === 0) return false;
      const count = await tx.storeProductPhoto.count({ where: { tenantId, productId } });
      if (count >= MAX_PHOTOS) throw new AppError(400, "TOO_MANY_PHOTOS", `Up to ${MAX_PHOTOS} photos per product.`);
      const last = await tx.storeProductPhoto.aggregate({ where: { tenantId, productId }, _max: { sortOrder: true } });
      await tx.storeProductPhoto.create({ data: { tenantId, productId, dataUrl, sortOrder: (last._max.sortOrder ?? -1) + 1 } });
      return true;
    });
  }
}

