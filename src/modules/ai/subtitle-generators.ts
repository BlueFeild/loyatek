import type { GoogleGenAI } from "@google/genai";
import { defaultGeminiClient, geminiTextModels, withModelFallback } from "./gemini-client";
import { translateGeminiError } from "./gemini-errors";
import { parseStructured } from "./structured-output";
import { buildSubtitlePrompt, SUBTITLE_OUTPUT_SCHEMA, subtitleAnswerSchema, type SubtitleGenerator, type SubtitleLine } from "./subtitle-types";

export class GeminiSubtitleGenerator implements SubtitleGenerator {
  readonly model: string;
  constructor(private readonly client: GoogleGenAI = defaultGeminiClient(), private readonly models: string[] = geminiTextModels()) {
    this.model = models[0];
  }

  async transcribe(wav: Buffer, seconds: number): Promise<SubtitleLine[]> {
    let text: string | undefined;
    try {
      const r = await withModelFallback(this.models, (model) =>
        this.client.interactions.create(
          {
            model,
            input: [{ type: "audio", data: wav.toString("base64"), mime_type: "audio/wav" }, { type: "text", text: buildSubtitlePrompt(seconds) }],
            response_format: { type: "text", mime_type: "application/json", schema: SUBTITLE_OUTPUT_SCHEMA },
            store: false,
          },
          { maxRetries: 0, timeout: 90_000 }
        )
      );
      text = r.output_text;
    } catch (err) {
      throw translateGeminiError(err, "subtitles");
    }
    return parseStructured(subtitleAnswerSchema, text).lines as SubtitleLine[];
  }
}

// للتجارب المحلية
export class FakeSubtitleGenerator implements SubtitleGenerator {
  readonly model = "fake-subtitles";
  calls: number[] = [];
  next: SubtitleLine[] | Error | null = null;
  async transcribe(_wav: Buffer, seconds: number): Promise<SubtitleLine[]> {
    this.calls.push(seconds);
    const n = this.next;
    this.next = null;
    if (n instanceof Error) throw n;
    if (n) return n;
    return [
      { start: 0.2, end: seconds / 2, ar: "أهلًا وسهلًا بكم في مقهى الدوحة", en: "Welcome to Doha Cafe" },
      { start: seconds / 2, end: seconds, ar: "جرّبوا قهوتنا الجديدة اليوم", en: "Try our new coffee today" },
    ];
  }
}
