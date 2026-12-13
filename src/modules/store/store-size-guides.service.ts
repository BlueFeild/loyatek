import { Prisma, type PrismaClient } from "@prisma/client";
import { AppError, NotFoundError } from "../../core/errors";
import { MAX_SIZE_GUIDES, sizeGuideView, type SizeGuideInput } from "./store-sizes.logic";

// دليل المقاسات: جدول القياسات بتاع الشركة (كل استعلام متفلتر بالـ tenantId)
export class StoreSizeGuideRepository {
  constructor(private readonly db: PrismaClient) {}
  list(tenantId: string) {
    return this.db.storeSizeGuide.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } });
  }
  get(tenantId: string, id: string) {
    return this.db.storeSizeGuide.findFirst({ where: { id, tenantId } });
  }
  count(tenantId: string) {
    return this.db.storeSizeGuide.count({ where: { tenantId } });
  }
  create(tenantId: string, g: SizeGuideInput) {
    return this.db.storeSizeGuide.create({ data: { tenantId, ...g, columns: g.columns as Prisma.InputJsonValue, rows: g.rows as Prisma.InputJsonValue } });
  }
  update(tenantId: string, id: string, g: SizeGuideInput) {
    return this.db.storeSizeGuide.updateMany({ where: { id, tenantId }, data: { ...g, columns: g.columns as Prisma.InputJsonValue, rows: g.rows as Prisma.InputJsonValue } });
  }
  async remove(tenantId: string, id: string) {
    const [, r] = await this.db.$transaction([
      this.db.storeProduct.updateMany({ where: { tenantId, sizeGuideId: id }, data: { sizeGuideId: null } }),
      this.db.storeSizeGuide.deleteMany({ where: { id, tenantId } }),
    ]);
    return r.count;
  }
  async usage(tenantId: string): Promise<Map<string, number>> {
    const rows = await this.db.storeProduct.groupBy({ by: ["sizeGuideId"], where: { tenantId, sizeGuideId: { not: null } }, _count: { _all: true } });
    return new Map(rows.map((r) => [r.sizeGuideId!, r._count._all]));
  }
}

export class StoreSizeGuideService {
  constructor(private readonly repo: StoreSizeGuideRepository) {}

  async list(tenantId: string) {
    const [list, used] = await Promise.all([this.repo.list(tenantId), this.repo.usage(tenantId)]);
    return list.map((g) => ({ ...sizeGuideView(g), productCount: used.get(g.id) ?? 0 }));
  }
  async create(tenantId: string, input: SizeGuideInput) {
    if ((await this.repo.count(tenantId)) >= MAX_SIZE_GUIDES) throw new AppError(400, "TOO_MANY", `Up to ${MAX_SIZE_GUIDES} size guides.`);
    return { ...sizeGuideView(await this.repo.create(tenantId, input)), productCount: 0 };
  }
  async update(tenantId: string, id: string, input: SizeGuideInput) {
    if ((await this.repo.update(tenantId, id, input)).count === 0) throw new NotFoundError("Size guide not found");
    return (await this.list(tenantId)).find((g) => g.id === id)!;
  }
  async remove(tenantId: string, id: string) {
    if ((await this.repo.remove(tenantId, id)) === 0) throw new NotFoundError("Size guide not found");
  }
  // للمنتج: موجود وبتاع نفس الشركة؟
  async assertOwned(tenantId: string, id: string) {
    if (!(await this.repo.get(tenantId, id))) throw new AppError(400, "BAD_SIZE_GUIDE", "Pick one of your own size guides.");
  }
  async view(tenantId: string, id: string | null) {
    const g = id ? await this.repo.get(tenantId, id) : null;
    return g ? sizeGuideView(g) : null;
  }
}
