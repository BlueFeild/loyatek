import { z } from "zod";
import { AppError, NotFoundError, ServiceUnavailableError } from "../../core/errors";
import type { GenerationStore } from "./ai-generation.repository";
import { AI_LIMITS } from "./ai-pricing";
import type { BusinessProfileReader } from "./business-profile.repository";
import type { CopyGenerator } from "./copy-generator";
import { PROMPT_MAX } from "./media-types";

export const enhanceSchema = z.object({
  text: z.string().trim().min(3, "Write a few words first").max(PROMPT_MAX, "This description is too long — please shorten it a little."),
  target: z.enum(["image", "video"]),
});
export type EnhanceRequest = z.infer<typeof enhanceSchema>;

// "تحسين الوصف": كلمتين من التاجر ← وصف كامل للصورة/الفيديو. مجاني، بحد في الساعة للشركة
export class PromptEnhancerService {
  constructor(
    private readonly generator: CopyGenerator | null,
    private readonly generations: GenerationStore,
    private readonly profiles: BusinessProfileReader
  ) {}

  get isAvailable(): boolean {
    return this.generator !== null;
  }

  async enhance(tenantId: string, userId: string | null, req: EnhanceRequest) {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("AI writing isn't set up yet — please contact support.");
    const business = await this.profiles.business(tenantId);
    if (!business) throw new NotFoundError("Company not found");
    if ((await this.generations.countSince(tenantId, "enhance", new Date(Date.now() - 3600_000))) >= AI_LIMITS.enhancePerHour) {
      throw new AppError(429, "TOO_MANY_REQUESTS", "You improved a lot of descriptions in the last hour — please try again later.");
    }
    const out = await generator.generate(
      {
        kind: req.target === "image" ? "image_prompt" : "video_prompt",
        dialect: /[\u0600-\u06FF]/.test(req.text) ? "msa" : "english",
        tone: "professional",
        platform: "any",
        topic: req.text,
        variants: 1,
      },
      business
    );
    const text = out.variants[0].text.slice(0, PROMPT_MAX);
    await this.generations.create({ tenantId, userId, tool: "enhance", kind: req.target, input: { text: req.text }, output: { text }, creditsUsed: 0, model: generator.model });
    return { text };
  }
}
