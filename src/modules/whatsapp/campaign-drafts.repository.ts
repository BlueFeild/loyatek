import type { PrismaClient } from "@prisma/client";
import type { CampaignDraft, CampaignDraftStore } from "./campaign-drafts.service";

const json = (d: CampaignDraft) => d as unknown as object;
const shown = (d: CampaignDraft) => ({ name: d.name || "—", segmentDesc: d.segment || "—", templateText: d.body || "—", draft: json(d) });

export class PrismaCampaignDraftRepository implements CampaignDraftStore {
  constructor(private readonly db: PrismaClient) {}

  create(tenantId: string, draft: CampaignDraft) {
    return this.db.whatsappCampaign.create({ data: { tenantId, ...shown(draft) }, select: { id: true } });
  }

  async update(tenantId: string, id: string, draft: CampaignDraft) {
    // templateId فاضي = لسه ماتطلقتش (الإرسال بيرفضها لحد ما تتطلق من الشاشة)
    const r = await this.db.whatsappCampaign.updateMany({
      where: { id, tenantId, kind: "TEXT", OR: [{ status: { in: ["DRAFT", "READY"] } }, { status: "FAILED", sentCount: 0 }] },
      data: { ...shown(draft), status: "DRAFT", templateId: null, recipients: [], audienceTags: [], failedCount: 0, skippedCount: 0, lastError: null },
    });
    if (r.count) return "ok" as const;
    return (await this.db.whatsappCampaign.count({ where: { id, tenantId } })) ? ("busy" as const) : ("missing" as const);
  }

  async attach(tenantId: string, id: string, draft: CampaignDraft) {
    return (await this.db.whatsappCampaign.updateMany({ where: { id, tenantId }, data: { draft: json(draft) } })).count > 0;
  }

  read(tenantId: string, id: string) {
    return this.db.whatsappCampaign.findFirst({ where: { id, tenantId }, select: { status: true, draft: true } });
  }
}
