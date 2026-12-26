import { describe, expect, it, vi } from "vitest";
import { buildImagePrompt } from "../modules/ai/media.prompts";
import { imageBriefSchema, PROMPT_MAX, videoBriefSchema } from "../modules/ai/media-types";
import { enhanceSchema, PromptEnhancerService } from "../modules/ai/prompt-enhancer.service";

// وصف مفصّل: كل كلمة لازم توصل، وآخر تفصيلة بالذات
const long = `${"خلفية رخام أبيض وإضاءة ذهبية ناعمة، ".repeat(300)}END-DETAIL`;

describe("long design descriptions", () => {
  it("accepts a very detailed description for images, videos and improving", () => {
    expect(long.length).toBeGreaterThan(10_000);
    expect(imageBriefSchema.parse({ prompt: long }).prompt).toBe(long);
    expect(videoBriefSchema.parse({ prompt: long }).prompt).toBe(long);
    expect(enhanceSchema.parse({ text: long, target: "image" }).text).toBe(long);
    expect(imageBriefSchema.safeParse({ prompt: "x".repeat(PROMPT_MAX + 1) }).success).toBe(false);
  });
  it("sends the whole description to the image model", () => {
    expect(buildImagePrompt(imageBriefSchema.parse({ prompt: long }), { name: "Shop", industry: "Perfumes" } as never)).toContain("END-DETAIL");
  });
  it("doesn't cut the improved description", async () => {
    const svc = new PromptEnhancerService(
      { model: "fake", generate: vi.fn(async () => ({ variants: [{ text: long, hashtags: [] }] })) } as never,
      { countSince: async () => 0, create: async () => ({}) } as never,
      { business: async () => ({ name: "Shop" }) } as never
    );
    expect((await svc.enhance("t", null, { text: long, target: "image" })).text).toBe(long);
  });
});
