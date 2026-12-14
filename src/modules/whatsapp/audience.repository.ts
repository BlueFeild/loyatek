import type { PrismaClient } from "@prisma/client";
import { AUDIENCE_LIMITS, type AudiencePerson } from "./audience-input";
import type { AudienceStore } from "./audience.service";
import { PrismaContactBookRepository } from "./contact-book.repository";
import { OfferAudienceService, type OfferGroup } from "./offers";

export class PrismaAudienceRepository implements AudienceStore {
  constructor(private readonly db: PrismaClient) {}

  async byTags(tenantId: string, tags: string[], match: "any" | "all") {
    const rows = await this.db.whatsappContact.findMany({
      where: { tenantId, tags: match === "all" ? { hasEvery: tags } : { hasSome: tags } },
      select: { phone: true, name: true },
      orderBy: { createdAt: "asc" },
      take: AUDIENCE_LIMITS.maxRecipients,
    });
    return rows.map((r) => ({ phone: r.phone, name: r.name ?? "" }));
  }

  byGroup(tenantId: string, group: OfferGroup) {
    return new OfferAudienceService(this.db).people(tenantId, group);
  }

  async optedOut(tenantId: string, phones: string[]) {
    if (!phones.length) return new Set<string>();
    const rows = await this.db.whatsappContact.findMany({ where: { tenantId, optedOut: true }, select: { phone: true } });
    const asked = new Set(phones);
    return new Set(rows.map((r) => r.phone).filter((p) => asked.has(p)));
  }

  async setRecipients(tenantId: string, campaignId: string, people: AudiencePerson[]) {
    const own = await this.db.whatsappCampaign.findFirst({ where: { id: campaignId, tenantId }, select: { id: true } });
    if (!own) return "missing" as const;
    const r = await this.db.whatsappCampaign.updateMany({
      where: { id: campaignId, tenantId, status: { not: "SENDING" } },
      data: { recipients: people as unknown as object, audienceTags: [], status: "DRAFT", scheduledAt: null, sentCount: 0, failedCount: 0, skippedCount: 0, lastError: null },
    });
    return r.count ? ("ok" as const) : ("busy" as const);
  }

  async saveToBook(tenantId: string, people: AudiencePerson[]) {
    await new PrismaContactBookRepository(this.db).upsertMany(tenantId, people.map((p) => ({ phone: p.phone, name: p.name || null })), "campaign");
  }
}
