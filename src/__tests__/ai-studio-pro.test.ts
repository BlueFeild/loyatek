import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { GoogleGenAI } from "@google/genai";
import { CreditService } from "../modules/credits/credit.service";
import { AI_COSTS, videoCost } from "../modules/ai/ai-pricing";
import { FallbackImageGenerator, ImageModelRouter } from "../modules/ai/ai-fallback";
import { FakeImageGenerator, FakeVideoGenerator } from "../modules/ai/fake-media-providers";
import { GeminiImageGenerator, GeminiVideoGenerator } from "../modules/ai/gemini-media-providers";
import { ImageStudioService } from "../modules/ai/image-studio.service";
import { imageBriefSchema, videoBriefSchema } from "../modules/ai/media-types";
import { buildImagePrompt, buildVideoPrompt } from "../modules/ai/media.prompts";
import { OpenAiImageGenerator } from "../modules/ai/openai-providers";
import { VideoStudioService } from "../modules/ai/video-studio.service";
import { MemoryAssets, MemoryCredits, MemoryGenerations, MemoryProfiles } from "./helpers/ai-memory-stores";

const B64 = Buffer.alloc(60, 7).toString("base64");
const jpg = { base64: B64, mimeType: "image/jpeg" as const };
const png = { base64: B64, mimeType: "image/png" as const };
const biz = { name: "Cafe", industry: "FOOD", country: "QA" } as never;
const ID = "11111111-1111-4111-8111-111111111111";

function setup() {
  const store = new MemoryCredits({ a: { balance: 100, isPlatformOwner: false }, b: { balance: 100, isPlatformOwner: false } });
  const assets = new MemoryAssets();
  return { store, credits: new CreditService(store), assets, gens: new MemoryGenerations(assets), profiles: new MemoryProfiles() };
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("images: several photos, edit, selected part", () => {
  it("validates photos, mask, sizes and model", () => {
    const ok = (v: object) => imageBriefSchema.safeParse({ prompt: "a cup", ...v }).success;
    expect(ok({ attachments: Array(10).fill({ ...jpg, role: "logo" }) })).toBe(true);
    expect(ok({ attachments: Array(11).fill(jpg) })).toBe(false);
    expect(ok({ mask: png })).toBe(false);
    expect(ok({ mask: jpg, editOf: ID })).toBe(false);
    expect(ok({ mask: png, editOf: ID })).toBe(true);
    expect(ok({ editOf: ID, variationOf: ID })).toBe(false);
    expect(ok({ aspectRatio: "21:9" })).toBe(true);
    expect(ok({ aspectRatio: "21:9", model: "gpt-image" })).toBe(false);
    expect(ok({ aspectRatio: "2:3", model: "gpt-image" })).toBe(true);
    expect(ok({ option: { n: 5, of: 5 } })).toBe(false);
  });

  it("numbers every photo with its role, in the order it is sent", () => {
    const p = buildImagePrompt({ ...imageBriefSchema.parse({ prompt: "logo on the cup", attachments: [{ ...jpg, role: "product" }, { ...jpg, role: "logo" }] }) }, biz);
    expect(p).toMatch(/Attached image 1 is the product[\s\S]*Attached image 2 is the business's own logo/);
    const e = buildImagePrompt({ ...imageBriefSchema.parse({ prompt: "make it blue", editOf: ID, mask: png, attachments: [{ ...jpg, role: "other" }] }) }, biz);
    expect(e).toContain("image 2 is its mask");
    expect(e).toContain("Attached image 3 is an extra picture");
    expect(e).toContain("make it blue");
  });

  it("edits only the company's own design, charges once, and never stores the uploaded photos", async () => {
    const { store, credits, gens, assets, profiles } = setup();
    const gen = new FakeImageGenerator();
    const svc = new ImageStudioService(gen, credits, gens, assets, profiles);
    const first = await svc.create("a", null, imageBriefSchema.parse({ prompt: "a cup" }));
    const edit = imageBriefSchema.parse({ prompt: "blue cup", editOf: first.assetId, mask: png, attachments: [{ ...jpg, role: "logo" }] });
    await expect(svc.create("b", null, edit)).rejects.toThrow("Choose one of your AI images");
    expect(store.tenants.b.balance).toBe(100);
    await svc.create("a", null, edit);
    expect(store.tenants.a.balance).toBe(100 - 2 * AI_COSTS.image);
    expect(gen.calls[1].brief.referenceImage?.base64).toBeTruthy();
    const saved = JSON.stringify(await svc.history("a"));
    expect(saved).toContain('"partOnly":true');
    expect(saved).not.toContain(B64);
  });

  it("the Google SDK really sends the base image and the mask tags", async () => {
    let body: any;
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => { body = JSON.parse(raw); res.writeHead(400, { "content-type": "application/json" }); res.end('{"error":{"message":"stop"}}'); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const client = new GoogleGenAI({ apiKey: "x", httpOptions: { baseUrl: `http://127.0.0.1:${port}` } });
    await new GeminiImageGenerator(client, "gemini-nano-banana-3").generate({ ...imageBriefSchema.parse({ prompt: "blue", editOf: ID, mask: png, attachments: [jpg] }), referenceImage: jpg }, biz).catch(() => {});
    await new Promise((r) => server.close(r));
    expect(body.model).toBe("gemini-nano-banana-3");
    expect(body.input.map((p: any) => p.annotations?.[0]?.reference_type ?? p.type)).toEqual(["text", "base_image", "mask", "image"]);
    expect(body.response_format.aspect_ratio).toBeUndefined();
  });

  it("a chosen model is used as is; auto falls back; a selected part always goes to nano-banana-3", async () => {
    const main = new FakeImageGenerator(), spare = new FakeImageGenerator(), three = new FakeImageGenerator(), gpt = new FakeImageGenerator();
    const r = new ImageModelRouter(new FallbackImageGenerator(main, spare), { "nano-banana-3": three, "gpt-image": gpt });
    const brief = (v: object) => imageBriefSchema.parse({ prompt: "a cup", ...v });
    main.failNext = new Error("busy");
    await r.generate(brief({}), biz);
    expect(spare.calls).toHaveLength(1);
    gpt.failNext = new Error("busy");
    await expect(r.generate(brief({ model: "gpt-image" }), biz)).rejects.toThrow("busy");
    expect(spare.calls).toHaveLength(1);
    await r.generate(brief({ model: "gpt-image", editOf: ID, mask: png }), biz);
    expect(three.calls).toHaveLength(1);
    await expect(r.generate(brief({ model: "nano-banana-2.1" }), biz)).rejects.toThrow("isn't available");
  });

  it("OpenAI gets every photo in one request", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test");
    let form: FormData | undefined;
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { form = init.body as FormData; return new Response(JSON.stringify({ data: [{ b64_json: B64 }] })); });
    const out = await new OpenAiImageGenerator().generate(imageBriefSchema.parse({ prompt: "a cup", attachments: [jpg, png] }), biz);
    expect(form!.getAll("image[]")).toHaveLength(2);
    expect(out.model).toMatch(/gpt-image/);
  });
});

describe("video: any length 3-10, photo roles, 4 at a time", () => {
  it("credits follow the seconds and old prices stay the same", () => {
    expect([3, 4, 5, 10].map((s) => videoCost(s))).toEqual([6, 8, AI_COSTS.videoShort, AI_COSTS.video]);
    expect((["360p", "720p", "1080p"] as const).map((q) => videoCost(10, false, q))).toEqual([10, 20, 30]);
    expect(videoCost(10, true, "1080p")).toBe(AI_COSTS.video);
    const ok = (v: object) => videoBriefSchema.safeParse({ prompt: "steam", ...v }).success;
    expect(ok({ quality: "240p" })).toBe(false);
    expect(videoBriefSchema.parse({ prompt: "steam" }).quality).toBe("720p");
    expect(ok({ durationSec: 3 })).toBe(true);
    for (const d of [2, 11, 4.5]) expect(ok({ durationSec: d })).toBe(false);
    expect(ok({ lastImage: jpg })).toBe(false);
    expect(ok({ sourceImage: jpg, lastImage: jpg })).toBe(true);
    expect(ok({ sourceImage: jpg, ingredients: [jpg] })).toBe(false);
    expect(ok({ ingredients: Array(6).fill(jpg) })).toBe(true);
    expect(ok({ ingredients: Array(7).fill(jpg) })).toBe(false);
  });

  it("charges by the second, sends first + last, and allows 4 running", async () => {
    const { store, credits, gens, assets, profiles } = setup();
    const gen = new FakeVideoGenerator();
    const svc = new VideoStudioService(gen, credits, gens, assets, profiles);
    const brief = videoBriefSchema.parse({ prompt: "steam", durationSec: 3, sourceImage: jpg, lastImage: png });
    for (let i = 0; i < 4; i++) await svc.start("a", null, brief);
    await expect(svc.start("a", null, brief)).rejects.toThrow("already have videos");
    expect(store.tenants.a.balance).toBe(100 - 4 * 6);
    await svc.whenIdle();
    expect(gen.calls[0].brief).toMatchObject({ durationSec: 3, image: jpg, lastImage: png });
    expect(JSON.stringify(await svc.history("a"))).not.toContain(B64);
  });

  it("asks Google for the exact length and tells it what each photo is", async () => {
    const seen: any[] = [];
    const client = { interactions: { create: async (r: unknown) => (seen.push(r), { output_video: { data: B64, mime_type: "video/mp4" } }) } } as unknown as GoogleGenAI;
    const g = new GeminiVideoGenerator(client);
    const base = { prompt: "logo on the cup", aspectRatio: "9:16" as const, durationSec: 4, motion: "slow" as const };
    await g.generate({ ...base, image: jpg, lastImage: png }, biz);
    await g.generate({ ...base, ingredients: [jpg, png, jpg] }, biz);
    expect(seen[0].response_format.duration).toBe("4s");
    expect(seen[0].input.map((p: any) => p.type)).toEqual(["image", "image", "text"]);
    expect(seen[0].input[2].text).toContain("exact last frame");
    expect(seen[1].input).toHaveLength(4);
    expect(buildVideoPrompt("x", biz, "ingredients")).toContain("Do not use them as the first frame");
  });
});
