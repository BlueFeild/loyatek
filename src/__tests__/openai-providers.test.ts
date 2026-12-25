import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, ServiceUnavailableError } from "../core/errors";
import { makeAiProviders } from "../modules/ai/ai-providers.factory";
import { FallbackCopyGenerator, shouldFallBack } from "../modules/ai/ai-fallback";
import { OpenAiCopyGenerator, OpenAiImageGenerator } from "../modules/ai/openai-providers";
import type { CopyGenerator } from "../modules/ai/copy-generator";

const brief = { kind: "caption", dialect: "qatari", tone: "friendly", platform: "instagram", topic: "Eid offer", variants: 1 } as any;
const biz = { name: "Cafe", industry: "food" };

describe("OpenAI providers", () => {
  const calls: { url: string; init: any }[] = [];
  beforeEach(() => {
    calls.length = 0;
    process.env.OPENAI_API_KEY = "test-key";
    process.env.OPENAI_BASE_URL = "http://fake-openai";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_BASE_URL;
  });

  it("writes copy with a JSON schema request and the key only in the header", async () => {
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ variants: [{ text: "عيد سعيد", hashtags: ["#عيد"] }] }) } }] }), { status: 200 });
    });
    const out = await new OpenAiCopyGenerator().generate(brief, biz);
    expect(out.variants[0].text).toBe("عيد سعيد");
    expect(calls[0].url).toBe("http://fake-openai/v1/chat/completions");
    expect(calls[0].init.headers.Authorization).toBe("Bearer test-key");
    const body = JSON.parse(calls[0].init.body);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.messages[0].role).toBe("system");
    expect(calls[0].init.body).not.toContain("test-key");
  });

  it("turns OpenAI errors into clear messages (billing, busy)", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "You exceeded your current quota" } }), { status: 429 }));
    await expect(new OpenAiCopyGenerator().generate(brief, biz)).rejects.toMatchObject({ status: 503 });
    vi.stubGlobal("fetch", async () => new Response("oops", { status: 500 }));
    await expect(new OpenAiCopyGenerator().generate(brief, biz)).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("makes an image and returns base64", async () => {
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: [{ b64_json: "aGVsbG8=" }] }), { status: 200 });
    });
    const img = await new OpenAiImageGenerator().generate({ prompt: "coffee cup", aspectRatio: "16:9" } as any, biz);
    expect(img).toEqual({ base64: "aGVsbG8=", mimeType: "image/png", model: "gpt-image-2.6-flare" });
    expect(calls[0].url).toBe("http://fake-openai/v1/images/generations");
    expect(JSON.parse(calls[0].init.body).size).toBe("1536x1024");
  });
});

describe("fallback", () => {
  const ok: CopyGenerator = { model: "b", generate: async () => ({ variants: [{ text: "from backup", hashtags: [] }] }) };
  it("uses the backup when the main one is busy or down", async () => {
    const busy: CopyGenerator = { model: "a", generate: async () => { throw new ServiceUnavailableError("busy"); } };
    const out = await new FallbackCopyGenerator(busy, ok).generate(brief, biz);
    expect(out.variants[0].text).toBe("from backup");
  });
  it("does not switch on a content refusal or bad input", async () => {
    const refused: CopyGenerator = { model: "a", generate: async () => { throw new AppError(422, "AI_REFUSED", "no"); } };
    await expect(new FallbackCopyGenerator(refused, ok).generate(brief, biz)).rejects.toMatchObject({ status: 422 });
    expect(shouldFallBack(new AppError(400, "VALIDATION_ERROR", "x"))).toBe(false);
    expect(shouldFallBack(new AppError(429, "AI_BUSY", "x"))).toBe(true);
  });
});

describe("provider choice", () => {
  it("Gemini first with OpenAI as backup when both keys exist", () => {
    const p = makeAiProviders({ GEMINI_API_KEY: "g", OPENAI_API_KEY: "o" } as any);
    expect(p.copy?.constructor.name).toBe("FallbackCopyGenerator");
    expect(p.image?.model).toBe("gemini-nano-banana-2.1");
    expect(p.image?.choices).toEqual(["nano-banana-2.1", "nano-banana-3", "gpt-image"]);
    expect(p.video).not.toBeNull();
  });
  it("OpenAI alone: text + images work, video/voice stay off", () => {
    const p = makeAiProviders({ OPENAI_API_KEY: "o" } as any);
    expect(p.copy?.constructor.name).toBe("OpenAiCopyGenerator");
    expect(p.image?.choices).toEqual(["gpt-image"]);
    expect(p.video).toBeNull();
    expect(p.voice).toBeNull();
  });
  it("Gemini alone is unchanged", () => {
    const p = makeAiProviders({ GEMINI_API_KEY: "g" } as any);
    expect(p.copy?.constructor.name).toBe("GeminiCopyGenerator");
    expect(p.image?.choices).toEqual(["nano-banana-2.1", "nano-banana-3"]);
  });
});
