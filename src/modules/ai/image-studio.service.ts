import { randomUUID } from "crypto";
import { NotFoundError, ServiceUnavailableError, ValidationError } from "../../core/errors";
import type { CreditService } from "../credits/credit.service";
import { referenceId, type AssetStore } from "./ai-asset.repository";
import type { GenerationStore } from "./ai-generation.repository";
import type { BusinessProfileReader } from "./business-profile.repository";
import { AI_COSTS } from "./ai-pricing";
import { briefAttachments, type ImageBrief, type ImageGenerator, type InputImage } from "./media-types";
import { OWN_MEDIA_LIMITS, sniffMatches } from "./own-media";

// صانع الصور: يخصم الأول ← يولّد ← يحفظ الصورة (لو حاجة فشلت النقاط بترجع)
export class ImageStudioService {
  constructor(
    private readonly generator: ImageGenerator | null,
    private readonly credits: CreditService,
    private readonly generations: GenerationStore,
    private readonly assets: AssetStore,
    private readonly profiles: BusinessProfileReader
  ) {}

  get isAvailable(): boolean {
    return this.generator !== null;
  }

  get models() {
    return this.generator?.choices ?? [];
  }

  async create(tenantId: string, userId: string | null, brief: ImageBrief) {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("AI images aren't set up yet — please contact support.");
    const business = await this.profiles.business(tenantId);
    if (!business) throw new NotFoundError("Company not found");

    const source = brief.editOf ?? brief.variationOf;
    const referenceImage = source ? await this.reference(tenantId, source) : undefined;
    const cost = AI_COSTS.image;
    const id = randomUUID();
    const { result: asset, balance } = await this.credits.chargeFor({ tenantId, cost, reason: "AI_IMAGE", userId, refId: id }, async () => {
      const media = await generator.generate({ ...brief, referenceImage }, business);
      // الصور المرفوعة بتتحفظ مع التصميم عشان "استخدمها تاني" ترجّع الوصف والصور مع بعض
      const photos = briefAttachments(brief);
      const refs = photos.map((p) => ({ id: referenceId(tenantId, p.base64), role: p.role }));
      const { productImage: _p, attachments: _a, mask, referenceImage: _ref, ...rest } = brief;
      await this.generations.create({
        id,
        tenantId,
        userId,
        tool: "image",
        kind: brief.editOf ? "edit" : brief.scene,
        input: { ...rest, withProductPhoto: photos.some((p) => p.role === "product"), photos: photos.length, refs, partOnly: Boolean(mask) },
        output: {},
        creditsUsed: cost,
        model: media.model ?? generator.model,
      });
      const saved = await this.assets.save({ tenantId, generationId: id, kind: "image", mimeType: media.mimeType, base64: media.base64 });
      // بعد صف التصميم (المسح بيشوف مين بيستخدم الصورة). لو فشلت: التصميم نفسه جاهز ومدفوع، مانضيّعوش
      await this.assets
        .saveReferences(tenantId, photos.map((p, i) => ({ id: refs[i].id, mimeType: p.mimeType, base64: p.base64 })))
        .catch((err) => console.warn(`[ai-images] couldn't keep the photos of ${id}: ${(err as Error)?.message}`));
      return saved;
    });
    return { id, assetId: asset.id, creditsUsed: cost, balance };
  }

  // الصورة الأصلية للتنويعة - لنفس الشركة بس
  private async reference(tenantId: string, assetId: string): Promise<InputImage> {
    const a = await this.assets.get(tenantId, assetId);
    if (!a || a.kind !== "image") throw new ValidationError("Choose one of your AI images");
    const mimeType = a.mimeType === "image/jpeg" || a.mimeType === "image/webp" ? a.mimeType : "image/png";
    return { base64: a.data.toString("base64"), mimeType };
  }

  // المتصفح حط لوجو الشركة على الصورة ← النسخة دي بتحل محل الأصلية (مجانًا)
  async replace(tenantId: string, id: string, mimeType: "image/jpeg" | "image/png", data: Buffer) {
    const gen = await this.generations.find(tenantId, id);
    if (!gen || gen.tool !== "image") throw new NotFoundError("Image not found");
    if (data.length > OWN_MEDIA_LIMITS.imageMaxBytes) throw new ValidationError("The file is too big (max 8 MB).");
    if (!sniffMatches(mimeType, data)) throw new ValidationError("This file doesn't look like a real picture or video.");
    const asset = await this.assets.replace({ tenantId, generationId: id, kind: "image", mimeType, base64: data.toString("base64") });
    return { id, assetId: asset.id };
  }

  // تصميم واحد بوصفه وصوره ("استخدمها تاني" من الأرشيف)
  async get(tenantId: string, id: string) {
    const gen = await this.generations.find(tenantId, id);
    if (!gen || gen.tool !== "image") throw new NotFoundError("Image not found");
    return gen;
  }

  history(tenantId: string) {
    return this.generations.recent(tenantId, "image");
  }
}
