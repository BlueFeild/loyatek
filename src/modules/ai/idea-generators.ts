import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { AppError } from "../../core/errors";
import type { BusinessContext } from "./copy-generator";
import { anthropicModel, responseText, translateAnthropicError } from "./anthropic-shared";
import { defaultGeminiClient, GEMINI_TEXT_HTTP, geminiTextModels, withModelFallback } from "./gemini-client";
import { translateGeminiError } from "./gemini-errors";
import { parseStructured } from "./structured-output";
import { buildIdeasPrompt, IDEA_TYPES, IDEAS_OUTPUT_SCHEMA, IDEAS_SYSTEM, ideasResultSchema, type IdeaGenerator, type IdeasBrief, type IdeasResult } from "./ideas-types";

// مولّدات "أفكار الأسبوع": Claude / Gemini / وهمي (AI_PROVIDER=fake)

export class AnthropicIdeaGenerator implements IdeaGenerator {
  constructor(
    private readonly client: Anthropic = new Anthropic({ timeout: 90_000, maxRetries: 2 }),
    readonly model: string = anthropicModel()
  ) {}

  async generate(brief: IdeasBrief, business: BusinessContext): Promise<IdeasResult> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium", format: { type: "json_schema", schema: IDEAS_OUTPUT_SCHEMA } },
        system: IDEAS_SYSTEM,
        messages: [{ role: "user", content: buildIdeasPrompt(brief, business) }],
      });
    } catch (err) {
      throw translateAnthropicError(err, "writing");
    }
    if (response.stop_reason === "refusal") throw new AppError(422, "AI_REFUSED", "The AI couldn't plan this week — please try again.");
    return parseStructured(ideasResultSchema, responseText(response));
  }
}

export class GeminiIdeaGenerator implements IdeaGenerator {
  readonly model: string;
  private readonly models: string[];
  constructor(
    private readonly client: GoogleGenAI = defaultGeminiClient(),
    models: string | string[] = geminiTextModels()
  ) {
    this.models = Array.isArray(models) ? models : [models];
    this.model = this.models[0];
  }

  async generate(brief: IdeasBrief, business: BusinessContext): Promise<IdeasResult> {
    let text: string | undefined;
    try {
      const response = await withModelFallback(this.models, (model) =>
        this.client.models.generateContent({
          model,
          contents: buildIdeasPrompt(brief, business),
          config: { systemInstruction: IDEAS_SYSTEM, responseMimeType: "application/json", responseJsonSchema: IDEAS_OUTPUT_SCHEMA, httpOptions: GEMINI_TEXT_HTTP },
        })
      );
      if (response.promptFeedback?.blockReason) throw new AppError(422, "AI_REFUSED", "The AI couldn't plan this week — please try again.");
      text = response.text;
    } catch (err) {
      throw translateGeminiError(err, "writing");
    }
    return parseStructured(ideasResultSchema, text);
  }
}

// نسخة وهمية ثابتة (نفس المدخلات = نفس الأفكار)
export class FakeIdeaGenerator implements IdeaGenerator {
  readonly model = "fake";
  calls: { brief: IdeasBrief; business: BusinessContext }[] = [];
  failNext: Error | null = null;

  async generate(brief: IdeasBrief, business: BusinessContext): Promise<IdeasResult> {
    this.calls.push({ brief, business });
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
    const ar = brief.lang === "ar";
    return {
      ideas: brief.days.map((d, i) => {
        const type = d.occasions.length ? "occasion" : IDEA_TYPES[i % 4];
        const occasion = d.occasions[0] ?? "";
        return {
          date: d.date,
          type,
          occasion,
          title: ar ? `فكرة ${i + 1}: ${occasion || type} — ${business.name}` : `Idea ${i + 1}: ${occasion || type} — ${business.name}`,
          caption: ar ? `بوست ${type} ليوم ${d.weekday}${brief.focus ? ` عن ${brief.focus}` : ""}.` : `A ${type} post for ${d.weekday}${brief.focus ? ` about ${brief.focus}` : ""}.`,
          imagePrompt: `A clean photo for ${business.name}: ${type}`,
        };
      }),
    };
  }
}
