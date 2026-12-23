import { createHash, randomUUID } from "crypto";
import { AppError, ServiceUnavailableError, ValidationError } from "../../core/errors";
import type { CreditService } from "../credits/credit.service";
import type { GenerationStore } from "./ai-generation.repository";
import { AI_COSTS } from "./ai-pricing";
import { cleanLines, SUBTITLE_LIMITS, wavSeconds, type SubtitleGenerator, type SubtitleLine } from "./subtitle-types";

const TOOL = "subtitles";

// ترجمة الفيديو: يتأكد من الصوت ← يخصم ← يكتب السطور ← يحفظها. الصوت نفسه مابيتخزنش
export class SubtitleService {
  constructor(
    private readonly generator: SubtitleGenerator | null,
    private readonly credits: CreditService,
    private readonly generations: GenerationStore
  ) {}

  get isAvailable(): boolean {
    return this.generator !== null;
  }

  async create(tenantId: string, userId: string | null, wav: Buffer): Promise<{ lines: SubtitleLine[]; creditsUsed: number; reused: boolean }> {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("Video subtitles aren't set up yet — please contact support.");
    const seconds = wavSeconds(wav);
    if (seconds === null || seconds < 0.5) throw new ValidationError("We couldn't read the sound of this video.");
    if (seconds > SUBTITLE_LIMITS.maxSeconds + 1) throw new ValidationError("The video is too long — 2 minutes at most.");

    // نفس الفيديو تاني (قفل الصفحة مثلًا) = نفس السطور من غير خصم
    const hash = createHash("sha256").update(wav).digest("hex");
    const before = (await this.generations.recent(tenantId, TOOL)).find((g) => (g.input as { hash?: string } | null)?.hash === hash);
    const saved = (before?.output as { lines?: SubtitleLine[] } | undefined)?.lines;
    if (saved?.length) return { lines: saved, creditsUsed: 0, reused: true };

    const id = randomUUID();
    const cost = AI_COSTS.subtitles;
    const { result } = await this.credits.chargeFor({ tenantId, cost, reason: "AI_SUBTITLES", userId, refId: id }, async () => {
      const lines = cleanLines(await generator.transcribe(wav, seconds), seconds);
      if (!lines.length) throw new AppError(422, "NO_SPEECH", "We didn't hear anyone speaking in this video.");
      await this.generations.create({ id, tenantId, userId, tool: TOOL, kind: TOOL, input: { hash, seconds: Math.round(seconds) }, output: { lines } as object, creditsUsed: cost, model: generator.model });
      return lines;
    });
    return { lines: result, creditsUsed: cost, reused: false };
  }
}
