import { createHash, randomUUID } from "crypto";
import { AppError, NotFoundError, ServiceUnavailableError, ValidationError } from "../../core/errors";
import type { CreditService } from "../credits/credit.service";
import type { GenerationRow, GenerationStore } from "./ai-generation.repository";
import { AI_COSTS } from "./ai-pricing";
import { cleanLines, SUBTITLE_LIMITS, wavSeconds, type SubtitleEdit, type SubtitleGenerator, type SubtitleLine } from "./subtitle-types";

const TOOL = "subtitles";
const HISTORY = 50;

type Saved = Partial<SubtitleEdit> & { lines?: SubtitleLine[] };
const savedOf = (g: GenerationRow) => (g.output ?? {}) as Saved;

function summary(g: GenerationRow) {
  const input = (g.input ?? {}) as { name?: string; seconds?: number };
  const lines = savedOf(g).lines ?? [];
  return { id: g.id, name: input.name ?? "", seconds: input.seconds ?? 0, count: lines.length, preview: lines[0]?.ar || lines[0]?.en || "", createdAt: g.createdAt };
}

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

  async create(tenantId: string, userId: string | null, wav: Buffer, name = ""): Promise<{ id: string; lines: SubtitleLine[]; creditsUsed: number; reused: boolean }> {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("Video subtitles aren't set up yet — please contact support.");
    const seconds = wavSeconds(wav);
    if (seconds === null || seconds < 0.5) throw new ValidationError("We couldn't read the sound of this video.");
    if (seconds > SUBTITLE_LIMITS.maxSeconds + 1) throw new ValidationError("The video is too long — 2 minutes at most.");

    // نفس الفيديو تاني (قفل الصفحة مثلًا) = نفس السطور من غير خصم
    const hash = createHash("sha256").update(wav).digest("hex");
    const before = (await this.generations.recent(tenantId, TOOL, HISTORY)).find((g) => (g.input as { hash?: string } | null)?.hash === hash);
    const saved = before && savedOf(before).lines;
    if (before && saved?.length) return { id: before.id, lines: saved, creditsUsed: 0, reused: true };

    const id = randomUUID();
    const cost = AI_COSTS.subtitles;
    const { result } = await this.credits.chargeFor({ tenantId, cost, reason: "AI_SUBTITLES", userId, refId: id }, async () => {
      const lines = cleanLines(await generator.transcribe(wav, seconds), seconds);
      if (!lines.length) throw new AppError(422, "NO_SPEECH", "We didn't hear anyone speaking in this video.");
      await this.generations.create({ id, tenantId, userId, tool: TOOL, kind: TOOL, input: { hash, seconds: Math.round(seconds), name: name.trim().slice(0, 120) }, output: { lines } as object, creditsUsed: cost, model: generator.model });
      return lines;
    });
    return { id, lines: result, creditsUsed: cost, reused: false };
  }

  // "فيديوهاتي المترجمة": النص والشكل محفوظين على السيرفر، والفيديو نفسه بيفضل على جهاز التاجر
  async history(tenantId: string) {
    return (await this.generations.recent(tenantId, TOOL, HISTORY)).map(summary);
  }

  async get(tenantId: string, id: string) {
    const g = await this.generations.find(tenantId, id);
    if (!g || g.tool !== TOOL) throw new NotFoundError("Subtitles not found");
    const { lines = [], lang = null, style = null } = savedOf(g);
    return { ...summary(g), lines, lang, style };
  }

  async update(tenantId: string, id: string, edit: SubtitleEdit) {
    if (!(await this.generations.updateOutput(tenantId, TOOL, id, edit))) throw new NotFoundError("Subtitles not found");
    return { ok: true };
  }

  async remove(tenantId: string, id: string) {
    if (!(await this.generations.remove(tenantId, TOOL, id))) throw new NotFoundError("Subtitles not found");
    return { ok: true };
  }
}
