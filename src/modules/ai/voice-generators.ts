import type { GoogleGenAI } from "@google/genai";
import { AppError } from "../../core/errors";
import { defaultGeminiClient, withModelFallback } from "./gemini-client";
import { translateGeminiError } from "./gemini-errors";
import type { GeneratedMedia } from "./media-types";
import { buildVoicePrompt, toPlayableAudio, VOICES, type VoiceBrief, type VoiceGenerator } from "./voice-types";

function ttsModels(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...new Set([env.GEMINI_TTS_MODEL?.trim() || "gemini-3.8-flash-tts", env.GEMINI_TTS_FALLBACK_MODEL?.trim() || "gemini-3.8-flash-lite-tts"])].filter((m) => m !== "none");
}

export class GeminiVoiceGenerator implements VoiceGenerator {
  readonly model: string;
  constructor(private readonly client: GoogleGenAI = defaultGeminiClient(), private readonly models: string[] = ttsModels()) {
    this.model = models[0];
  }

  async speak(brief: VoiceBrief): Promise<GeneratedMedia> {
    let out: { data?: string; mime_type?: string; sample_rate?: number; channels?: number } | undefined;
    try {
      const r = await withModelFallback(this.models, (model) =>
        this.client.interactions.create(
          {
            model,
            input: buildVoicePrompt(brief),
            response_format: { type: "audio" },
            generation_config: { speech_config: [{ voice: VOICES[brief.voice].google }] },
            store: false,
          },
          { maxRetries: 0, timeout: 90_000 }
        )
      );
      out = r.output_audio;
    } catch (err) {
      throw translateGeminiError(err, "voice-over");
    }
    if (!out?.data) throw new AppError(422, "AI_REFUSED", "The AI didn't return a voice — please change the text and try again.");
    return toPlayableAudio(out.data, out.mime_type, out.sample_rate, out.channels);
  }
}

// للتجارب المحلية: نغمة قصيرة حقيقية (WAV) عشان المشغّل والدمج يتجربوا
export class FakeVoiceGenerator implements VoiceGenerator {
  readonly model = "fake-voice";
  calls: VoiceBrief[] = [];
  failNext: Error | null = null;
  async speak(brief: VoiceBrief): Promise<GeneratedMedia> {
    this.calls.push(brief);
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    const n = 24_000 * 2;
    const pcm = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * 330 * i) / 24_000)), i * 2);
    return toPlayableAudio(pcm.toString("base64"), "audio/l16;rate=24000");
  }
}
