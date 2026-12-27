import { describe, expect, it } from "vitest";
import type { GoogleGenAI } from "@google/genai";
import { CreditService } from "../modules/credits/credit.service";
import { AI_COSTS } from "../modules/ai/ai-pricing";
import { SubtitleService } from "../modules/ai/subtitle.service";
import { FakeSubtitleGenerator, GeminiSubtitleGenerator } from "../modules/ai/subtitle-generators";
import { cleanLines, wavSeconds } from "../modules/ai/subtitle-types";
import { VideoStudioService } from "../modules/ai/video-studio.service";
import { FakeVideoGenerator } from "../modules/ai/fake-media-providers";
import { GeminiVideoGenerator } from "../modules/ai/gemini-media-providers";
import { videoBriefSchema } from "../modules/ai/media-types";
import { MemoryAssets, MemoryCredits, MemoryGenerations, MemoryProfiles } from "./helpers/ai-memory-stores";

function wav(seconds: number, fill = 1): Buffer {
  const data = Buffer.alloc(Math.round(seconds * 32_000), fill);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16_000, 24);
  h.writeUInt32LE(32_000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
function setup() {
  const store = new MemoryCredits({ a: { balance: 100, isPlatformOwner: false }, b: { balance: 100, isPlatformOwner: false }, poor: { balance: 1, isPlatformOwner: false } });
  const assets = new MemoryAssets();
  return { store, credits: new CreditService(store), assets, gens: new MemoryGenerations(assets), profiles: new MemoryProfiles() };
}
const stub = (answer: object, seen: unknown[]) => ({ interactions: { create: async (r: unknown) => (seen.push(r), answer) } }) as unknown as GoogleGenAI;
// أول بايتات MP4 حقيقي (ftyp)
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(120)]).toString("base64");

describe("video subtitles", () => {
  it("charges once; the same video again is free, but not for another company", async () => {
    const { store, credits, gens } = setup();
    const gen = new FakeSubtitleGenerator();
    const svc = new SubtitleService(gen, credits, gens);
    const r = await svc.create("a", null, wav(4));
    expect(r.lines).toHaveLength(2);
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.subtitles);
    expect((await svc.create("a", null, wav(4))).reused).toBe(true);
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.subtitles);
    expect((await svc.create("b", null, wav(4))).reused).toBe(false);
    expect(gen.calls).toHaveLength(2);
  });
  it("no speech or a provider failure returns the credits; no credits = the AI isn't called", async () => {
    const { store, credits, gens } = setup();
    const gen = new FakeSubtitleGenerator();
    const svc = new SubtitleService(gen, credits, gens);
    gen.next = [];
    await expect(svc.create("a", null, wav(3))).rejects.toThrow("didn't hear anyone");
    gen.next = new Error("busy");
    await expect(svc.create("a", null, wav(3))).rejects.toThrow();
    expect(store.tenants.a.balance).toBe(100);
    const calls = gen.calls.length;
    await expect(svc.create("poor", null, wav(3))).rejects.toThrow();
    expect(gen.calls).toHaveLength(calls);
  });
  it("refuses anything that isn't our WAV and anything over 2 minutes", async () => {
    const { store, credits, gens } = setup();
    const svc = new SubtitleService(new FakeSubtitleGenerator(), credits, gens);
    await expect(svc.create("a", null, Buffer.alloc(500))).rejects.toThrow("read the sound");
    await expect(svc.create("a", null, wav(125))).rejects.toThrow("too long");
    expect(store.tenants.a.balance).toBe(100);
    expect(wavSeconds(wav(2.5))).toBeCloseTo(2.5);
  });
  it("repairs bad timings: order, overlap, past the end, empty lines", () => {
    const l = cleanLines([
      { start: 5, end: 99, ar: "ب", en: "b" }, { start: -1, end: 7, ar: " أ  أ ", en: "a" }, { start: 3, end: 2, ar: "ج", en: "c" },
      { start: 20, end: 22, ar: "x", en: "x" }, { start: 1, end: 2, ar: " ", en: "" },
    ], 10);
    expect(l).toEqual([{ start: 0, end: 3, ar: "أ أ", en: "a" }, { start: 3, end: 5, ar: "ج", en: "c" }, { start: 5, end: 10, ar: "ب", en: "b" }]);
  });
  it("sends the audio to Gemini and reads its answer", async () => {
    const seen: any[] = [];
    const lines = [{ start: 0, end: 1, ar: "أهلًا", en: "Hi" }];
    expect(await new GeminiSubtitleGenerator(stub({ output_text: JSON.stringify({ lines }) }, seen), ["m1"]).transcribe(wav(1), 1)).toEqual(lines);
    expect(seen[0].input[0]).toMatchObject({ type: "audio", mime_type: "audio/wav" });
    expect(seen[0].store).toBe(false);
    await expect(new GeminiSubtitleGenerator(stub({ output_text: "oops" }, []), ["m1"]).transcribe(wav(1), 1)).rejects.toThrow("unexpected answer");
  });
});

describe("video from the merchant's own video", () => {
  it("editing costs the 10-second price and never stores the uploaded file", async () => {
    const { store, credits, assets, gens, profiles } = setup();
    const gen = new FakeVideoGenerator();
    const svc = new VideoStudioService(gen, credits, gens, assets, profiles);
    const sourceVideo = { base64: MP4, mimeType: "video/mp4", use: "edit" };
    await svc.start("a", null, videoBriefSchema.parse({ prompt: "make it night", durationSec: 5, quality: "1080p", sourceVideo }));
    await svc.whenIdle();
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.video);
    expect(gen.calls[0].brief).toMatchObject({ quality: "720p", video: { use: "edit" } });
    expect(JSON.stringify(gens.rows)).not.toContain(MP4);
    expect(gens.rows[0].kind).toBe("video_edit");
    await svc.start("a", null, videoBriefSchema.parse({ prompt: "same mood", durationSec: 5, sourceVideo: { ...sourceVideo, use: "reference" } }));
    await svc.whenIdle();
    expect(store.tenants.a.balance).toBe(100 - AI_COSTS.video - AI_COSTS.videoShort);
    await expect(svc.start("a", null, videoBriefSchema.parse({ prompt: "x y z", sourceVideo: { ...sourceVideo, base64: Buffer.alloc(200, 65).toString("base64") } }))).rejects.toThrow("read this video");
  });
  it("the chosen quality is charged, saved, sent to Google, and refunded in full on failure", async () => {
    const { store, credits, assets, gens, profiles } = setup();
    const seen: any[] = [];
    const google = new GeminiVideoGenerator(stub({ output_video: { data: MP4, mime_type: "video/mp4" } }, seen));
    const svc = new VideoStudioService(google, credits, gens, assets, profiles);
    await svc.start("a", null, videoBriefSchema.parse({ prompt: "steam", durationSec: 5, quality: "1080p" }));
    await svc.whenIdle();
    expect(seen[0].response_format).toMatchObject({ resolution: "1080p", duration: "5s" });
    expect(store.tenants.a.balance).toBe(85);
    expect(gens.rows[0].input).toMatchObject({ quality: "1080p" });
    const bad = new FakeVideoGenerator();
    bad.failNext = new Error("busy");
    const failing = new VideoStudioService(bad, credits, gens, assets, profiles);
    await failing.start("a", null, videoBriefSchema.parse({ prompt: "steam", quality: "360p" }));
    expect(store.tenants.a.balance).toBe(75);
    await failing.whenIdle();
    expect(store.tenants.a.balance).toBe(85);
  });
  it("photo + video together is refused", () => {
    expect(videoBriefSchema.safeParse({ prompt: "abc", sourceAssetId: "8c0f5a0e-6f0e-4a56-9b55-0f5d7f6f0001", sourceVideo: { base64: MP4, mimeType: "video/mp4", use: "edit" } }).success).toBe(false);
  });
  it("asks Gemini for edit / reference_to_video", async () => {
    const seen: any[] = [];
    const g = new GeminiVideoGenerator(stub({ output_video: { data: "BBBB" } }, seen));
    const base = { prompt: "make it night", aspectRatio: "9:16" as const, durationSec: 5 as const, motion: "cinematic" as const };
    const biz = { name: "Doha Cafe", industry: "HOSPITALITY" };
    await g.generate({ ...base, video: { base64: MP4, mimeType: "video/mp4", use: "edit" } }, biz);
    await g.generate({ ...base, video: { base64: MP4, mimeType: "video/mp4", use: "reference" } }, biz);
    await g.generate(base, biz);
    expect(seen[0]).toMatchObject({ generation_config: { video_config: { task: "edit" } }, input: [{ type: "video", mime_type: "video/mp4" }, { type: "text" }] });
    expect(seen[0].response_format.duration).toBeUndefined();
    expect(seen[1]).toMatchObject({ generation_config: { video_config: { task: "reference_to_video" } }, response_format: { duration: "5s", aspect_ratio: "9:16" } });
    expect(seen[2].generation_config).toBeUndefined();
  });
});

describe("Google's region block", () => {
  it("says it plainly instead of 'change the description'", async () => {
    const g = new GeminiVideoGenerator({ interactions: { create: async () => { throw Object.assign(new Error("400 Input blocked: Using uploaded video or audio for video generation isn't available in your region."), { status: 400 }); } } } as unknown as GoogleGenAI);
    await expect(g.generate({ prompt: "abc", aspectRatio: "9:16", durationSec: 5, motion: "slow", video: { base64: MP4, mimeType: "video/mp4", use: "edit" } }, { name: "x", industry: "RETAIL" })).rejects.toThrow("server's region");
  });
});
