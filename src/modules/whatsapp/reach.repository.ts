import { Prisma, type PrismaClient } from "@prisma/client";
import { statusesFor, type ReachFilter, type ReachRow, type StatusCount } from "./reach.logic";

export interface ReachQuery {
  campaignId?: string;
  search?: string;
  filter: ReachFilter;
}

export interface ReachStore {
  counts(tenantId: string, campaignId?: string): Promise<StatusCount[]>;
  skipped(tenantId: string, campaignId?: string): Promise<number>;
  rows(tenantId: string, q: ReachQuery, skip: number, take: number): Promise<ReachRow[]>;
  count(tenantId: string, q: ReachQuery): Promise<number>;
  campaigns(tenantId: string): Promise<{ id: string; name: string; createdAt: Date }[]>;
  // أول ضغطة على زرار رسالة حملة (contextId = رسالتنا اللي العميل رد عليها)
  recordClick(input: { tenantId: string; phone: string; contextId: string; button: string; at: Date }): Promise<boolean>;
}

export class PrismaReachRepository implements ReachStore {
  constructor(private readonly db: PrismaClient) {}

  async counts(tenantId: string, campaignId?: string) {
    const g = await this.db.whatsappMessage.groupBy({
      by: ["status"],
      where: { tenantId, direction: "OUT", campaignId: campaignId ?? { not: null } },
      _count: { _all: true, clickedAt: true },
    });
    return g.map((r) => ({ status: r.status, count: r._count._all, clicked: r._count.clickedAt }));
  }

  async skipped(tenantId: string, campaignId?: string) {
    const r = await this.db.whatsappCampaign.aggregate({ where: { tenantId, ...(campaignId ? { id: campaignId } : {}) }, _sum: { skippedCount: true } });
    return r._sum.skippedCount ?? 0;
  }

  private where(tenantId: string, q: ReachQuery): Prisma.WhatsappMessageWhereInput {
    const statuses = statusesFor(q.filter);
    const digits = (q.search ?? "").replace(/\D/g, "");
    return {
      tenantId,
      direction: "OUT",
      campaignId: q.campaignId ?? { not: null },
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(q.filter === "clicked" ? { clickedAt: { not: null } } : {}),
      ...(q.search ? { OR: [{ contactName: { contains: q.search, mode: "insensitive" } }, ...(digits ? [{ contactPhone: { contains: digits } }] : [])] } : {}),
    };
  }

  async rows(tenantId: string, q: ReachQuery, skip: number, take: number): Promise<ReachRow[]> {
    const rows = await this.db.whatsappMessage.findMany({
      where: this.where(tenantId, q),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take,
      select: { id: true, contactName: true, contactPhone: true, campaignId: true, status: true, error: true, clickedButton: true, clickedAt: true, createdAt: true },
    });
    const ids = [...new Set(rows.map((r) => r.campaignId).filter((x): x is string => Boolean(x)))];
    const names = new Map((await this.db.whatsappCampaign.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    return rows.map((r) => ({
      id: r.id,
      name: r.contactName,
      phone: r.contactPhone,
      campaignId: r.campaignId,
      campaign: r.campaignId ? names.get(r.campaignId) ?? null : null,
      status: r.status,
      error: r.error,
      clickedButton: r.clickedButton,
      clickedAt: r.clickedAt,
      at: r.createdAt,
    }));
  }

  count(tenantId: string, q: ReachQuery) {
    return this.db.whatsappMessage.count({ where: this.where(tenantId, q) });
  }

  campaigns(tenantId: string) {
    return this.db.whatsappCampaign.findMany({ where: { tenantId, status: { in: ["SENT", "SENDING", "FAILED"] } }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, name: true, createdAt: true } });
  }

  async recordClick(i: { tenantId: string; phone: string; contextId: string; button: string; at: Date }) {
    const r = await this.db.whatsappMessage.updateMany({
      where: { tenantId: i.tenantId, waMessageId: i.contextId, contactPhone: i.phone, direction: "OUT", campaignId: { not: null }, clickedAt: null },
      data: { clickedButton: i.button, clickedAt: i.at },
    });
    return r.count > 0;
  }
}
