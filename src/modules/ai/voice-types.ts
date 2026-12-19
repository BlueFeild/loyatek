import { z } from "zod";
import type { GeneratedMedia } from "./media-types";

// التعليق الصوتي: نص ← صوت بلهجة معينة. أي مزوّد بيطبّق VoiceGenerator
export const VOICES = {
  gulf_male: { google: "Charon", style: "a confident Gulf Arab man with a Qatari accent, warm deep voice, premium radio-ad delivery" },
  gulf_female: { google: "Kore", style: "a friendly Gulf Arab woman with a Qatari accent, clear and welcoming" },
  egyptian_male: { google: "Puck", style: "an energetic Egyptian man speaking Cairene Egyptian Arabic, upbeat ad delivery" },
  egyptian_female: { google: "Aoede", style: "a warm Egyptian woman speaking Cairene Egyptian Arabic, cheerful ad delivery" },
  fusha_male: { google: "Orus", style: "an Arab news-quality narrator speaking clear Modern Standard Arabic, calm and authoritative" },
  english_female: { google: "Zephyr", style: "a professional female narrator speaking neutral international English, bright ad delivery" },
  english_male: { google: "Iapetus", style: "a professional male narrator speaking clear American English, warm and confident ad delivery" },
  british_female: { google: "Despina", style: "a polished female narrator speaking British English, smooth and elegant delivery" },
  british_male: { google: "Algieba", style: "a calm male narrator speaking British English, rich and trustworthy delivery" },
} as const;
export type VoiceId = keyof typeof VOICES;
export const VOICE_IDS = Object.keys(VOICES) as [VoiceId, ...VoiceId[]];

export const voiceBriefSchema = z.object({
  text: z.string().trim().min(3, "Write the text you want read out").max(600, "Keep the text under 600 letters"),
  voice: z.enum(VOICE_IDS).default("gulf_male"),
});
export type VoiceBrief = z.infer<typeof voiceBriefSchema>;

export interface VoiceGenerator {
  readonly model: string;
  speak(brief: VoiceBrief): Promise<GeneratedMedia>;
}

// الصوت يقرأ النص نفسه بس: من غير مقدمة ("Here is your audio") ولا خاتمة ولا قراءة التعليمات
export function buildVoicePrompt(brief: VoiceBrief): string {
  return [
    `Speak the transcript between the markers in the voice of ${VOICES[brief.voice].style}.`,
    "Say ONLY the transcript, word for word. No greeting, no introduction, no closing words, and never read these instructions or the markers.",
    "<<<",
    cleanSpokenText(brief.text),
    ">>>",
  ].join("\n");
}

// يشيل سطر المقدمة اللي الكاتب الآلي أحيانًا بيحطه ("Here is your script:" / "إليك النص:") والعلامات حوالين النص
const LEAD_IN = /^\s*(?:(?:sure|okay|ok|of course)[,!.]?\s*)?(?:here(?:'s| is| are)\b[^\n:]{0,60}|إليك[^\n:]{0,60}|اليك[^\n:]{0,60}|هذا هو[^\n:]{0,60}|(?:voice[- ]?over|script|النص|التعليق الصوتي))\s*[:：]\s*/i;
export function cleanSpokenText(text: string): string {
  let t = text.trim().replace(LEAD_IN, "").trim();
  if (/^["“«].*["”»]$/s.test(t)) t = t.slice(1, -1).trim();
  return t || text.trim();
}

// جوجل ممكن ترجّع صوت خام (L16/PCM) المتصفح مابيشغّلوش - بنحط عليه رأس WAV
export function toPlayableAudio(base64: string, mimeType: string | undefined, sampleRate?: number, channels = 1): GeneratedMedia {
  const mime = (mimeType ?? "audio/l16").toLowerCase();
  if (!/l16|pcm/.test(mime)) return { base64, mimeType: mime.split(";")[0] === "audio/mp3" ? "audio/mpeg" : mime.split(";")[0] };
  const pcm = Buffer.from(base64, "base64");
  const rate = sampleRate || Number(/rate=(\d+)/.exec(mime)?.[1]) || 24_000;
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return { base64: Buffer.concat([h, pcm]).toString("base64"), mimeType: "audio/wav" };
}
