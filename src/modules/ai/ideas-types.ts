import { z } from "zod";
import type { BusinessContext } from "./copy-generator";
import type { Occasion, PlanDay } from "./ideas-calendar";

// "أفكار الأسبوع": عقد المولّد (أي مزوّد بيطبّقه + نسخة وهمية للاختبارات)
export const IDEA_TYPES = ["offer", "behind_scenes", "tip", "product", "occasion"] as const;
export type IdeaType = (typeof IDEA_TYPES)[number];

export const ideasRequestSchema = z.object({
  focus: z.string().trim().max(200).optional(),
  lang: z.enum(["en", "ar"]).default("en"),
});
export type IdeasRequest = z.infer<typeof ideasRequestSchema>;

export interface IdeasBrief {
  days: PlanDay[];
  upcoming: Occasion[];
  focus?: string;
  lang: "en" | "ar";
}

export const ideaSchema = z.object({
  date: z.string(),
  type: z.enum(IDEA_TYPES),
  occasion: z.string().default(""),
  title: z.string().min(1).max(160),
  caption: z.string().min(1).max(600),
  imagePrompt: z.string().max(400).default(""),
});
export type Idea = z.infer<typeof ideaSchema>;
export const ideasResultSchema = z.object({ ideas: z.array(ideaSchema).min(1) });
export type IdeasResult = z.infer<typeof ideasResultSchema>;

export const IDEAS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          date: { type: "string" },
          type: { type: "string", enum: [...IDEA_TYPES] },
          occasion: { type: "string" },
          title: { type: "string" },
          caption: { type: "string" },
          imagePrompt: { type: "string" },
        },
        required: ["date", "type", "occasion", "title", "caption", "imagePrompt"],
        additionalProperties: false,
      },
    },
  },
  required: ["ideas"],
  additionalProperties: false,
};

export interface IdeaGenerator {
  readonly model: string;
  generate(brief: IdeasBrief, business: BusinessContext): Promise<IdeasResult>;
}

export const IDEAS_SYSTEM = `You are a social media planner for small businesses in Qatar, the Gulf and Egypt.
You plan one post idea per day for the next 7 days. Mix the types (offer, behind the scenes, tip, product, occasion) and do not repeat the same type twice in a row.
Use an occasion only when it is listed for that exact day; you may prepare for an upcoming big occasion.
Respect Gulf culture (no alcohol, modest people, kind tone during Ramadan).
Never invent prices, discounts, dates, phone numbers or facts. Only use real prices from the business facts; if an offer needs a number the merchant has not given, say "your offer" instead.
caption = 1-3 sentences describing what to post (what to show and say).
imagePrompt = a short English description of a photo to make for the post (no text in the image).`;

export function buildIdeasPrompt(brief: IdeasBrief, business: BusinessContext): string {
  return [
    `Business: ${business.name} (industry: ${business.industry.toLowerCase()}).`,
    business.brand ? `About the business:\n${business.brand}` : "",
    brief.focus ? `The merchant wants to focus on: ${brief.focus}` : "",
    `Write title and caption in ${brief.lang === "ar" ? "simple Arabic" : "simple English"}.`,
    "Days (one idea each, use exactly these dates in order):",
    ...brief.days.map((d) => `- ${d.date} (${d.weekday})${d.occasions.length ? ` — occasion: ${d.occasions.join(", ")}` : ""}`),
    brief.upcoming.length ? `Coming later: ${brief.upcoming.map((o) => `${o.name} on ${o.date}`).join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
