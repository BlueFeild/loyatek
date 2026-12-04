import { randomUUID } from "crypto";
import { NotFoundError, ServiceUnavailableError } from "../../core/errors";
import type { CreditService } from "../credits/credit.service";
import type { GenerationStore } from "./ai-generation.repository";
import type { BusinessProfileReader } from "./business-profile.repository";
import { AI_COSTS } from "./ai-pricing";
import { planDays, todayKey, upcomingOccasions } from "./ideas-calendar";
import type { Idea, IdeaGenerator, IdeasRequest } from "./ideas-types";
import { UNEXPECTED_AI_ANSWER } from "./structured-output";

// "أفكار الأسبوع": 7 أفكار لـ 7 أيام بنقطة واحدة (يخصم الأول ← يولّد ← يحفظ؛ لو فشل النقطة بترجع)
export class IdeasService {
  constructor(
    private readonly generator: IdeaGenerator | null,
    private readonly credits: CreditService,
    private readonly generations: GenerationStore,
    private readonly profiles: BusinessProfileReader,
    private readonly now: () => Date = () => new Date()
  ) {}

  get isAvailable(): boolean {
    return this.generator !== null;
  }

  async weekly(tenantId: string, userId: string | null, req: IdeasRequest) {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("AI writing isn't set up yet — please contact support.");
    const business = await this.profiles.business(tenantId);
    if (!business) throw new NotFoundError("Company not found");

    const start = todayKey(this.now());
    const days = planDays(start, 7);
    const brief = { days, upcoming: upcomingOccasions(start, 7, 30), focus: req.focus || undefined, lang: req.lang };
    const id = randomUUID();
    const cost = AI_COSTS.ideas;
    const { result, balance } = await this.credits.chargeFor({ tenantId, cost, reason: "AI_IDEAS", userId, refId: id }, async () => {
      const out = await generator.generate(brief, business);
      // التاريخ والمناسبة من عندنا (مش من الموديل): فكرة لكل يوم بالترتيب
      const ideas: Idea[] = days.map((d, i) => {
        const g = out.ideas[i];
        if (!g) throw new ServiceUnavailableError(UNEXPECTED_AI_ANSWER);
        return { ...g, date: d.date, occasion: d.occasions.includes(g.occasion) ? g.occasion : (d.occasions[0] ?? "") };
      });
      await this.generations.create({ id, tenantId, userId, tool: "ideas", kind: "weekly", input: { topic: req.focus ?? "", focus: req.focus ?? null, lang: req.lang, start }, output: { ideas }, creditsUsed: cost, model: generator.model });
      return ideas;
    });
    return { id, ideas: result, creditsUsed: cost, balance };
  }

  history(tenantId: string) {
    return this.generations.recent(tenantId, "ideas");
  }
}
