import { z } from "zod";
import { AppError, NotFoundError } from "../../core/errors";
import { AUDIENCE_LIMITS } from "./audience-input";

// حفظ الحملة والتعديل عليها بعدين: خانات شاشة الحملات زي ما هي (من غير الصور نفسها - رقمها في مكتبة الوسائط بس)
const mediaRef = z.object({ id: z.string().uuid(), kind: z.enum(["image", "video"]), name: z.string().max(200) }).nullable();
export const campaignDraftSchema = z.object({
  name: z.string().trim().max(80),
  segment: z.string().trim().max(200).default(""), // وصف الجمهور في القايمة
  people: z.number().int().min(0).max(1_000_000).default(0), // العدد وقت الحفظ (للعرض بس)
  max: z.string().max(6).default(""),
  mode: z.enum(["numbers", "file", "crm"]),
  numbers: z.string().max(AUDIENCE_LIMITS.maxTextChars, "That's a lot of numbers — upload them as a file.").default(""),
  file: z.object({ name: z.string().max(200), base64: z.string().max(AUDIENCE_LIMITS.maxFileBase64, "The file is too big — up to 5 MB.") }).nullable().default(null),
  group: z.enum(["all", "inactive"]).nullable().default(null),
  tags: z.array(z.string().max(60)).max(20).default([]),
  match: z.enum(["any", "all"]).default("any"),
  existingId: z.string().uuid().or(z.literal("")).default(""),
  kind: z.enum(["text", "image", "video", "carousel"]),
  ratio: z.string().max(10).default("1:1"),
  body: z.string().max(1024).default(""),
  media: mediaRef.default(null),
  cards: z.array(z.object({ media: mediaRef, name: z.string().max(120), price: z.string().max(14), url: z.string().max(2000).optional() })).max(10).default([]),
  cardBtns: z.enum(["both", "order", "contact"]).default("both"),
  order: z.object({ on: z.boolean(), text: z.string().max(60), url: z.string().max(2000) }),
  contact: z.object({ on: z.boolean(), text: z.string().max(60), kind: z.enum(["reply", "call"]), phone: z.string().max(30) }),
  later: z.boolean().default(false),
  at: z.string().max(40).default(""),
  // الرسالة اللي اتبعتت لميتا قبل كده لنفس المحتوى (عشان ماتتبعتش للموافقة مرتين)
  sent: z.object({ key: z.string().max(20_000), templateId: z.string().uuid() }).nullable().default(null),
});
export type CampaignDraft = z.infer<typeof campaignDraftSchema>;

export interface CampaignDraftStore {
  create(tenantId: string, draft: CampaignDraft): Promise<{ id: string }>;
  // مسودة أو حملة فشلت من غير ما توصل لحد: بترجع مسودة. "busy" = مجدولة / بتتبعت / اتبعتت
  update(tenantId: string, id: string, draft: CampaignDraft): Promise<"ok" | "missing" | "busy">;
  attach(tenantId: string, id: string, draft: CampaignDraft): Promise<boolean>;
  read(tenantId: string, id: string): Promise<{ status: string; draft: unknown } | null>;
}

export class CampaignDraftService {
  constructor(private readonly store: CampaignDraftStore) {}

  create(tenantId: string, draft: CampaignDraft) {
    return this.store.create(tenantId, draft);
  }

  async update(tenantId: string, id: string, draft: CampaignDraft) {
    const r = await this.store.update(tenantId, id, draft);
    if (r === "missing") throw new NotFoundError("Campaign not found");
    if (r === "busy") throw new AppError(409, "CAMPAIGN_BUSY", "This campaign is scheduled or was already sent, so it can't be changed. Cancel it first, or use it again as a new one.");
    return { ok: true as const, id };
  }

  // بعد الإطلاق: الخانات تفضل مع الحملة عشان "استخدمها تاني" و"تعديل"
  async attach(tenantId: string, id: string, draft: CampaignDraft) {
    if (!(await this.store.attach(tenantId, id, draft))) throw new NotFoundError("Campaign not found");
    return { ok: true as const };
  }

  async open(tenantId: string, id: string) {
    const row = await this.store.read(tenantId, id);
    if (!row) throw new NotFoundError("Campaign not found");
    const parsed = campaignDraftSchema.safeParse(row.draft);
    if (!parsed.success) throw new AppError(409, "NO_DRAFT", "This campaign was made before saving was added, so it can't be opened for editing.");
    return { id, status: row.status, draft: parsed.data };
  }
}
