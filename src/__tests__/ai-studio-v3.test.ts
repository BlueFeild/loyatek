import { describe, expect, it } from "vitest";
import type { GoogleGenAI } from "@google/genai";
import { CreditService } from "../modules/credits/credit.service";
import { AI_COSTS, AI_LIMITS } from "../modules/ai/ai-pricing";
import { ImageStudioService } from "../modules/ai/image-studio.service";
import { VideoStudioService } from "../modules/ai/video-studio.service";
import { VoiceStudioService } from "../modules/ai/voice-studio.service";
import { PromptEnhancerService } from "../modules/ai/prompt-enhancer.service";
import { FakeVoiceGenerator, GeminiVoiceGenerator } from "../modules/ai/voice-generators";
import { buildVoicePrompt, cleanSpokenText, toPlayableAudio, voiceBriefSchema } from "../modules/ai/voice-types";
import { FakeImageGenerator, FakeVideoGenerator } from "../modules/ai/fake-media-providers";
import { FakeCopyGenerator } from "../modules/ai/fake-copy-generator";
import { copyBriefSchema } from "../modules/ai/copy-generator";
import { buildCopyPrompt } from "../modules/ai/copywriter.prompts";
import { buildImagePrompt } from "../modules/ai/media.prompts";
import { imageBriefSchema, videoBriefSchema } from "../modules/ai/media-types";
import { buildBrandContext } from "../modules/ai/brand-profile";
import { MemoryAssets, MemoryCredits, MemoryGenerations, MemoryProfiles } from "./helpers/ai-memory-stores";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const biz = { name: "Doha Cafe", industry: "HOSPITALITY" };
function setup(balance = 100) {
  const store = new MemoryCredits({ a: { balance, isPlatformOwner: false }, b: { balance: 100, isPlatformOwner: false } });
  const assets = new MemoryAssets();
  return { store, credits: new CreditService(store), assets, gens: new MemoryGenerations(assets), profiles: new MemoryProfiles() };
}

describe("image variations and the company logo", () => {
  it("a variation sends the first image to the AI; another company's image is refused before charging", async () => {
    const { store, credits, assets, gens, profiles } = setup();
    const gen = new FakeImageGenerator();
    const svc = new ImageStudioService(gen, credits, gens, assets, profiles);
    const first = await svc.create("a", null, imageBriefSchema.parse({ prompt: "latte" }));
    await svc.create("a", null, imageBriefSchema.parse({ prompt: "latte", variationOf: first.assetId }));
    expect(gen.calls[1].brief.referenceImage?.base64).toBe(PNG);
    expect(JSON.stringify(gens.rows[1].input)).not.toContain(PNG);
    expect(buildImagePrompt(gen.calls[1].brief, biz)).toContain("variation");
    await expect(svc.create("b", null, imageBriefSchema.parse({ prompt: "latte", variationOf: first.assetId }))).rejects.toThrow("Choose one of your AI images");
    expect(store.tenants.b.balance).toBe(100);
  });
  it("the version with the logo replaces the file, only for the owner company and only a real picture", async () => {
    const { credits, assets, gens, profiles } = setup();
    const svc = new ImageStudioService(new FakeImageGenerator(), credits, gens, assets, profiles);
    const img = await svc.create("a", null, imageBriefSchema.parse({ prompt: "latte" }));
    const png = Buffer.from(PNG, "base64");
    await expect(svc.replace("b", img.id, "image/png", png)).rejects.toThrow("not found");
    await expect(svc.replace("a", img.id, "image/png", Buffer.from("<script>"))).rejects.toThrow();
    const r = await svc.replace("a", img.id, "image/png", png);
    expect(r.assetId).not.toBe(img.assetId);
    expect((await svc.history("a"))[0].assetIds).toEqual([r.assetId]);
  });
});

describe("video length", () => {
  it("5 seconds costs less than 10, and a failed short video refunds its own price", async () => {
    const { store, credits, assets, gens, profiles } = setup();
    const gen = new FakeVideoGenerator();
    const svc = new VideoStudioService(gen, credits, gens, assets, profiles);
    await svc.start("a", null, videoBriefSchema.parse({ prompt: "coffee", durationSec: 5, motion: "slow" }));
    await svc.whenIdle();
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.videoShort);
    expect(gen.calls[0].brief).toMatchObject({ durationSec: 5, motion: "slow" });
    gen.failNext = new Error("x");
    await svc.start("a", null, videoBriefSchema.parse({ prompt: "coffee", durationSec: 5 }));
    await svc.whenIdle();
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.videoShort);
    expect(videoBriefSchema.safeParse({ prompt: "coffee", durationSec: 30 }).success).toBe(false);
  });
});

describe("voice-over", () => {
  it("charges, stores audio; failure is refunded", async () => {
    const { store, credits, assets, gens } = setup();
    const gen = new FakeVoiceGenerator();
    const svc = new VoiceStudioService(gen, credits, gens, assets);
    const brief = voiceBriefSchema.parse({ text: "أهلا وسهلا بكم", voice: "gulf_female" });
    await svc.create("a", null, brief);
    expect(assets.items[0]).toMatchObject({ kind: "audio", mimeType: "audio/wav", tenantId: "a" });
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.voice);
    gen.failNext = new Error("busy");
    await expect(svc.create("a", null, brief)).rejects.toThrow("busy");
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.voice);
  });
  it("raw PCM gets a WAV header; mp3 is left alone", () => {
    const wav = Buffer.from(toPlayableAudio(Buffer.alloc(100).toString("base64"), "audio/l16;rate=16000").base64, "base64");
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.length).toBe(144);
    expect(toPlayableAudio("AAAA", "audio/mp3")).toEqual({ base64: "AAAA", mimeType: "audio/mpeg" });
  });
  it("asks Google for audio with the chosen voice", async () => {
    let body: Record<string, unknown> = {};
    const client = { interactions: { create: async (b: Record<string, unknown>) => ((body = b), { output_audio: { data: "AAAA", mime_type: "audio/wav" } }) } };
    await new GeminiVoiceGenerator(client as unknown as GoogleGenAI, ["tts"]).speak({ text: "hello there", voice: "gulf_male" });
    expect(body).toMatchObject({ model: "tts", response_format: { type: "audio" }, generation_config: { speech_config: [{ voice: "Charon" }] } });
  });
});

describe("improve my description", () => {
  it("is free, returns one text and stops after the hourly limit", async () => {
    const { store, gens, profiles } = setup(0);
    const gen = new FakeCopyGenerator();
    const svc = new PromptEnhancerService(gen, gens, profiles);
    const r = await svc.enhance("a", null, { text: "كوب قهوة", target: "image" });
    expect(r.text).toContain("كوب قهوة");
    expect(gen.calls[0].brief).toMatchObject({ kind: "image_prompt", dialect: "msa", variants: 1 });
    expect(store.log).toHaveLength(0);
    for (let i = 1; i < AI_LIMITS.enhancePerHour; i++) await svc.enhance("a", null, { text: "coffee", target: "video" });
    await expect(svc.enhance("a", null, { text: "coffee", target: "image" })).rejects.toThrow("last hour");
  });
  it("internal kinds can't be sent to the writer API; reel scripts can", () => {
    expect(copyBriefSchema.safeParse({ kind: "image_prompt", topic: "coffee" }).success).toBe(false);
    const script = copyBriefSchema.parse({ kind: "script", topic: "coffee" });
    expect(buildCopyPrompt(script, biz)).toContain("30-second");
    expect(buildCopyPrompt(copyBriefSchema.parse({ kind: "caption", topic: "coffee" }), biz)).toContain("Variant 2");
  });
  it("audience and keywords reach the AI", () => {
    const t = buildBrandContext({ name: "x", about: "", audience: "Families", keywords: "fresh", tone: "friendly", dialect: "qatari", logoDataUrl: null, colors: [], links: {} }, []);
    expect(t).toContain("Families");
    expect(t).toContain("fresh");
  });
});

describe("voice-over reads only the script (2026-12-19)", () => {
  it("drops a lead-in line and quotes, keeps normal text", () => {
    expect(cleanSpokenText("Here is your voice-over script: Book your visit today.")).toBe("Book your visit today.");
    expect(cleanSpokenText("إليك النص: احجز موعدك اليوم")).toBe("احجز موعدك اليوم");
    expect(cleanSpokenText("“Fresh coffee every morning.”")).toBe("Fresh coffee every morning.");
    expect(cleanSpokenText("Our offer: two for one")).toBe("Our offer: two for one");
  });
  it("prompt tells the model to say nothing but the transcript; English voices exist", () => {
    const p = buildVoicePrompt(voiceBriefSchema.parse({ text: "Here's the script: Hello Doha", voice: "british_male" }));
    expect(p).toContain("Say ONLY the transcript");
    expect(p).toContain("<<<\nHello Doha\n>>>");
    expect(p).toContain("British English");
    for (const v of ["english_male", "british_female", "british_male", "english_female"]) expect(voiceBriefSchema.safeParse({ text: "Hello there", voice: v }).success).toBe(true);
  });
});
