import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { AUDIENCE_LIMITS, finalAudience, parseAudienceFile, parseTypedNumbers, type AudiencePerson, type ParsedAudience } from "./audience-input";
import { normalizeTags } from "./contact-book.service";
import type { MetaCostEstimator } from "./meta-rates";
import type { OfferGroup } from "./offers";

export interface AudienceInput {
  mode: "numbers" | "file" | "group" | "tags";
  text?: string;
  fileBase64?: string;
  group?: OfferGroup;
  tags?: string[];
  match?: "any" | "all";
  max?: number | null;
}

export interface AudienceStore {
  byTags(tenantId: string, tags: string[], match: "any" | "all"): Promise<AudiencePerson[]>;
  byGroup(tenantId: string, group: OfferGroup): Promise<AudiencePerson[]>;
  optedOut(tenantId: string, phones: string[]): Promise<Set<string>>;
  // false = الحملة مش بتاعة الشركة، أو بتتبعت دلوقتي
  setRecipients(tenantId: string, campaignId: string, people: AudiencePerson[]): Promise<"ok" | "missing" | "busy">;
  saveToBook(tenantId: string, people: AudiencePerson[]): Promise<void>;
}

// جمهور الحملة: معاينة ("هيتبعت لكام" + تكلفة ميتا التقريبية) ثم التثبيت على الحملة - نفس الحساب بالظبط
export class CampaignAudienceService {
  constructor(
    private readonly store: AudienceStore,
    private readonly rates: { estimator(): Promise<MetaCostEstimator> }
  ) {}

  private async resolve(tenantId: string, input: AudienceInput) {
    let parsed: ParsedAudience;
    if (input.mode === "numbers") parsed = parseTypedNumbers(input.text ?? "");
    else if (input.mode === "file") {
      const r = await parseAudienceFile(input.fileBase64 ?? "");
      if (!r) throw new ValidationError("Couldn't read this file — please upload an Excel (.xlsx) or CSV file.");
      parsed = r;
    } else {
      const tags = normalizeTags(input.tags ?? []);
      if (input.mode === "tags" && !tags.length) throw new ValidationError("Pick at least one tag.");
      const people = input.mode === "tags" ? await this.store.byTags(tenantId, tags, input.match ?? "any") : await this.store.byGroup(tenantId, input.group ?? "all");
      parsed = { people, found: people.length, duplicates: 0, invalid: 0, invalidSamples: [] };
    }
    const final = finalAudience(parsed.people, await this.store.optedOut(tenantId, parsed.people.map((p) => p.phone)), input.max);
    return { parsed, final };
  }

  async preview(tenantId: string, input: AudienceInput) {
    const { parsed, final } = await this.resolve(tenantId, input);
    const cost = (await this.rates.estimator()).estimate(final.people.map((p) => p.phone), "marketing");
    return {
      willSend: final.people.length,
      found: parsed.found,
      duplicates: parsed.duplicates,
      invalid: parsed.invalid,
      invalidSamples: parsed.invalidSamples,
      optedOut: final.optedOut,
      overLimit: final.overLimit,
      sample: final.people.slice(0, 5),
      costUsd: cost.total,
      byCountry: cost.byCountry,
    };
  }

  async apply(tenantId: string, campaignId: string, input: AudienceInput) {
    const { final } = await this.resolve(tenantId, input);
    if (!final.people.length) throw new ValidationError("There is nobody to send to yet — add numbers or choose another group.");
    const r = await this.store.setRecipients(tenantId, campaignId, final.people);
    if (r === "missing") throw new NotFoundError("Campaign not found");
    if (r === "busy") throw new AppError(409, "CAMPAIGN_BUSY", "This campaign is being sent right now — wait until it finishes.");
    // الأرقام الجديدة بتتحفظ في دفتر جهات الاتصال (زي رفع الإكسل القديم)
    if (input.mode === "numbers" || input.mode === "file") await this.store.saveToBook(tenantId, final.people).catch((err) => console.warn(`[whatsapp] audience → contacts: ${(err as Error).message}`));
    return { ok: true as const, recipientCount: final.people.length };
  }
}

export const audienceMax = AUDIENCE_LIMITS.maxRecipients;
