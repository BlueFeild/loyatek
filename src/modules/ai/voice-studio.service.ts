import { randomUUID } from "crypto";
import { ServiceUnavailableError } from "../../core/errors";
import type { CreditService } from "../credits/credit.service";
import type { AssetStore } from "./ai-asset.repository";
import type { GenerationStore } from "./ai-generation.repository";
import { AI_COSTS } from "./ai-pricing";
import type { VoiceBrief, VoiceGenerator } from "./voice-types";

// التعليق الصوتي: يخصم ← يولّد ← يحفظ (لو فشل النقاط بترجع)
export class VoiceStudioService {
  constructor(
    private readonly generator: VoiceGenerator | null,
    private readonly credits: CreditService,
    private readonly generations: GenerationStore,
    private readonly assets: AssetStore
  ) {}

  get isAvailable(): boolean {
    return this.generator !== null;
  }

  async create(tenantId: string, userId: string | null, brief: VoiceBrief) {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("AI voice-over isn't set up yet — please contact support.");
    const cost = AI_COSTS.voice;
    const id = randomUUID();
    const { result, balance } = await this.credits.chargeFor({ tenantId, cost, reason: "AI_VOICE", userId, refId: id }, async () => {
      const media = await generator.speak(brief);
      await this.generations.create({ id, tenantId, userId, tool: "voice", kind: brief.voice, input: brief, output: { mimeType: media.mimeType }, creditsUsed: cost, model: generator.model });
      return this.assets.save({ tenantId, generationId: id, kind: "audio", mimeType: media.mimeType, base64: media.base64 });
    });
    return { id, assetId: result.id, creditsUsed: cost, balance };
  }

  history(tenantId: string) {
    return this.generations.recent(tenantId, "voice");
  }
}
