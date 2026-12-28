import { AppError, ServiceUnavailableError } from "../../core/errors";
import { AGENT_OUTPUT_SCHEMA, agentReplySchema, cleanAgentReply, type AgentInput, type AgentResponder, type CleanAgentReply } from "./agent-types";
import { AGENT_SYSTEM, buildAgentPrompt } from "./agent.prompts";
import { copyResultSchema, sanitizeCopyResult, type BusinessContext, type CopyBrief, type CopyGenerator, type CopyResult } from "./copy-generator";
import { COPY_OUTPUT_SCHEMA } from "./copy-output-schema";
import { buildCopyPrompt, COPYWRITER_SYSTEM } from "./copywriter.prompts";
import { buildIdeasPrompt, IDEAS_OUTPUT_SCHEMA, IDEAS_SYSTEM, ideasResultSchema, type IdeaGenerator, type IdeasBrief, type IdeasResult } from "./ideas-types";
import { AUDIT_OUTPUT_SCHEMA, briefAttachments, parseAuditReport, type AccountAuditor, type AuditInput, type AuditMetrics, type AuditReport, type GeneratedMedia, type ImageBrief, type ImageGenerator, type InputImage } from "./media-types";
import { AUDIT_SYSTEM, buildAuditPrompt, buildImagePrompt } from "./media.prompts";
import { parseStructured, UNEXPECTED_AI_ANSWER } from "./structured-output";

// مزوّد OpenAI (المفتاح OPENAI_API_KEY في Railway Variables بس - عمره ما يتكتب في الكود أو الشات).
// بنكلّم الـ API بـ fetch مباشرة (من غير مكتبة جديدة). الموديلات قابلة للتغيير من Railway:
// OPENAI_MODEL (الكتابة/التحليل) و OPENAI_IMAGE_MODEL (الصور). OPENAI_BASE_URL = سيرفر وهمي للتجارب المحلية بس.

const TEXT_TIMEOUT_MS = 45_000;
const IMAGE_TIMEOUT_MS = 120_000;

function baseUrl(): string {
  return (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com").replace(/\/+$/, "");
}
export function openaiTextModel(): string {
  return process.env.OPENAI_MODEL?.trim() || "gpt-6.1-terra";
}
export function openaiImageModel(): string {
  return process.env.OPENAI_IMAGE_MODEL?.trim() || "gpt-image-2.6-flare";
}

// خطأ من OpenAI ← رسالة مفهومة للتاجر (من غير ما نكشف المفتاح أو تفاصيل داخلية)
export function translateOpenAiError(status: number, message: string, what: string): AppError {
  console.warn(`[openai] ${what} failed: ${status} ${message.slice(0, 300)}`);
  if (status === 401 || status === 403) return new ServiceUnavailableError("The AI service isn't set up yet — please contact support.");
  if (status === 429) {
    if (/quota|billing|insufficient/i.test(message)) return new ServiceUnavailableError("The AI service needs billing to be set up — nothing was charged.");
    return new AppError(429, "AI_BUSY", "The AI is busy right now — please try again in a minute. Nothing was charged.");
  }
  if (status === 400 && /safety|content_policy|moderation/i.test(message)) return new AppError(422, "AI_REFUSED", "The AI couldn't make this one — please change the description.");
  if (status >= 500 || status === 0) return new ServiceUnavailableError("The AI is busy right now — please try again in a minute. Nothing was charged.");
  return new ServiceUnavailableError("The AI couldn't finish this — please try again. Nothing was charged.");
}

async function call(path: string, init: RequestInit, timeoutMs: number, what: string): Promise<any> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new ServiceUnavailableError("The AI service isn't set up yet — please contact support.");
  let res: Response;
  try {
    res = await fetch(`${baseUrl()}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw timedOut
      ? new ServiceUnavailableError("The AI took too long — please try again. Nothing was charged.")
      : translateOpenAiError(0, String(err), what);
  }
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      message = JSON.parse(text)?.error?.message ?? text;
    } catch {
      /* نص عادي */
    }
    throw translateOpenAiError(res.status, String(message), what);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceUnavailableError(UNEXPECTED_AI_ANSWER);
  }
}

type UserContent = string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];

// طلب نص بشكل JSON ثابت (نفس الـ schema اللي بنديها لـ Gemini/Claude)
export async function openaiJson(opts: { system: string; user: UserContent; schema: object; name: string; what: string; model?: string; history?: { role: "user" | "assistant"; content: string }[]; timeoutMs?: number }): Promise<string> {
  const body = {
    model: opts.model ?? openaiTextModel(),
    messages: [
      { role: "system", content: opts.system },
      ...(opts.history ?? []),
      { role: "user", content: opts.user },
    ],
    response_format: { type: "json_schema", json_schema: { name: opts.name, schema: opts.schema, strict: false } },
  };
  const data = await call("/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, opts.timeoutMs ?? TEXT_TIMEOUT_MS, opts.what);
  const choice = data?.choices?.[0];
  if (choice?.message?.refusal) throw new AppError(422, "AI_REFUSED", "The AI couldn't write this one — please rephrase it.");
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new ServiceUnavailableError(UNEXPECTED_AI_ANSWER);
  return content;
}

const dataUrl = (img: InputImage) => `data:${img.mimeType};base64,${img.base64}`;

export class OpenAiCopyGenerator implements CopyGenerator {
  readonly model = openaiTextModel();
  async generate(brief: CopyBrief, business: BusinessContext): Promise<CopyResult> {
    const text = await openaiJson({ system: COPYWRITER_SYSTEM, user: buildCopyPrompt(brief, business), schema: COPY_OUTPUT_SCHEMA, name: "copy", what: "writing", model: this.model });
    const clean = sanitizeCopyResult(parseStructured(copyResultSchema, text));
    if (!clean) throw new ServiceUnavailableError(UNEXPECTED_AI_ANSWER);
    return clean;
  }
}

export class OpenAiAgentResponder implements AgentResponder {
  readonly model = openaiTextModel();
  async reply(input: AgentInput): Promise<CleanAgentReply> {
    const text = await openaiJson({ system: AGENT_SYSTEM, user: buildAgentPrompt(input), schema: AGENT_OUTPUT_SCHEMA, name: "reply", what: "agent", model: this.model });
    const clean = cleanAgentReply(parseStructured(agentReplySchema, text));
    if (!clean) throw new ServiceUnavailableError(UNEXPECTED_AI_ANSWER);
    return clean;
  }
}

export class OpenAiIdeaGenerator implements IdeaGenerator {
  readonly model = openaiTextModel();
  async generate(brief: IdeasBrief, business: BusinessContext): Promise<IdeasResult> {
    const text = await openaiJson({ system: IDEAS_SYSTEM, user: buildIdeasPrompt(brief, business), schema: IDEAS_OUTPUT_SCHEMA, name: "ideas", what: "ideas", model: this.model });
    return parseStructured(ideasResultSchema, text);
  }
}

export class OpenAiAccountAuditor implements AccountAuditor {
  readonly model = openaiTextModel();
  async audit(input: AuditInput, metrics: AuditMetrics, business: BusinessContext): Promise<AuditReport> {
    const user: UserContent = [
      { type: "text", text: buildAuditPrompt(input, metrics, business) },
      ...input.screenshots.map((s) => ({ type: "image_url" as const, image_url: { url: dataUrl(s) } })),
    ];
    const text = await openaiJson({ system: AUDIT_SYSTEM, user, schema: AUDIT_OUTPUT_SCHEMA, name: "audit", what: "audit", model: this.model });
    return parseAuditReport(text);
  }
}

// جودة ثابتة: من غيرها OpenAI بيختار لوحده وممكن الصورة تتكلف أضعاف
const IMAGE_QUALITY = "medium";

// مقاسات gpt-image: مربع / طولي / عرضي
const IMAGE_SIZES: Record<string, string> = { "1:1": "1024x1024", "4:5": "1024x1536", "9:16": "1024x1536", "16:9": "1536x1024", "3:4": "1024x1536", "2:3": "1024x1536", "4:3": "1536x1024", "3:2": "1536x1024", "21:9": "1536x1024" };

export class OpenAiImageGenerator implements ImageGenerator {
  readonly model = openaiImageModel();
  async generate(brief: ImageBrief, business: BusinessContext): Promise<GeneratedMedia> {
    // المنطقة المحددة بالظبط عند جوجل بس
    if (brief.mask) throw new ServiceUnavailableError("Editing a selected part isn't available right now — please try again later. Nothing was charged.");
    const prompt = buildImagePrompt(brief, business);
    const size = brief.editOf ? "auto" : IMAGE_SIZES[brief.aspectRatio] ?? "1024x1024";
    const photos: InputImage[] = [...(brief.referenceImage ? [brief.referenceImage] : []), ...briefAttachments(brief)];
    let data: any;
    if (photos.length) {
      // صورة المنتج/الأصل ← endpoint التعديل (multipart)
      const form = new FormData();
      form.set("model", this.model);
      form.set("prompt", prompt);
      form.set("size", size);
      form.set("quality", IMAGE_QUALITY);
      photos.forEach((photo, i) => {
        const ext = photo.mimeType === "image/png" ? "png" : photo.mimeType === "image/webp" ? "webp" : "jpg";
        form.append(photos.length > 1 ? "image[]" : "image", new Blob([Buffer.from(photo.base64, "base64")], { type: photo.mimeType }), `photo${i + 1}.${ext}`);
      });
      data = await call("/v1/images/edits", { method: "POST", body: form }, IMAGE_TIMEOUT_MS, "image");
    } else {
      data = await call(
        "/v1/images/generations",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: this.model, prompt, size, quality: IMAGE_QUALITY, n: 1 }) },
        IMAGE_TIMEOUT_MS,
        "image"
      );
    }
    const b64 = data?.data?.[0]?.b64_json;
    if (typeof b64 !== "string" || !b64) throw new AppError(422, "AI_REFUSED", "The AI didn't return an image — please change the description and try again.");
    return { base64: b64, mimeType: "image/png", model: this.model };
  }
}
