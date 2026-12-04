import { AppError, ValidationError } from "../../core/errors";
import type { GenerationRow, GenerationStore } from "./ai-generation.repository";
import type { AssetStore } from "./ai-asset.repository";
import { OWN_MEDIA_LIMITS, ownMediaProblem, sniffMatches, type OwnMediaInput, type OwnMediaTool, type PosterSourceReader } from "./own-media";

export interface OwnMediaCounter {
  countSince(tenantId: string, tool: string, since: Date): Promise<number>;
}

// حفظ البوستر/الفيديو اللي المتصفح عمله: مجاني (0 نقاط)، بيتسجل كعملية DONE + ملف للشركة دي بس
export class OwnMediaService {
  constructor(
    private readonly generations: GenerationStore,
    private readonly assets: AssetStore,
    private readonly sourcesReader: PosterSourceReader
  ) {}

  sources(tenantId: string) {
    return this.sourcesReader.sources(tenantId);
  }

  async history(tenantId: string, tool: OwnMediaTool): Promise<GenerationRow[]> {
    return this.generations.recent(tenantId, tool);
  }

  async save(tenantId: string, userId: string | null, q: OwnMediaInput, data: Buffer) {
    const problem = ownMediaProblem(q, data.length);
    if (problem) throw new ValidationError(problem);
    if (!sniffMatches(q.mimeType, data)) throw new ValidationError("This file doesn't look like a real picture or video.");

    const hourAgo = new Date(Date.now() - 3600_000);
    const recent = await this.generations.countSince(tenantId, q.tool, hourAgo);
    if (recent >= OWN_MEDIA_LIMITS.perHour) throw new AppError(429, "TOO_MANY_FILES", "You saved a lot of files in the last hour — please try again later.");

    const gen = await this.generations.create({
      tenantId,
      userId,
      tool: q.tool,
      kind: q.kind,
      input: { title: q.title },
      output: { size: data.length, mimeType: q.mimeType },
      creditsUsed: 0,
      model: "browser",
    });
    const asset = await this.assets.save({
      tenantId,
      generationId: gen.id,
      kind: q.mimeType.startsWith("video/") ? "video" : "image",
      mimeType: q.mimeType,
      base64: data.toString("base64"),
    });
    return { id: gen.id, assetId: asset.id };
  }
}
