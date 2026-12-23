import { GoogleGenAI } from "@google/genai";
import { AppError } from "../../core/errors";
import type { BusinessContext } from "./copy-generator";
import { defaultGeminiClient, geminiTextModels, withModelFallback } from "./gemini-client";
import { translateGeminiError } from "./gemini-errors";
import {
  AUDIT_OUTPUT_SCHEMA,
  parseAuditReport,
  type AccountAuditor,
  type AuditInput,
  type AuditMetrics,
  type AuditReport,
  type GeneratedMedia,
  type ImageBrief,
  type ImageGenerator,
  type InputImage,
  type VideoRequest,
  type VideoGenerator,
} from "./media-types";
import { AUDIT_SYSTEM, buildAuditPrompt, buildImagePrompt, buildVideoFromVideoPrompt, buildVideoPrompt } from "./media.prompts";

// مزوّدات Google Gemini (Interactions API) - المفتاح GEMINI_API_KEY في Railway Variables بس.
// أسماء الموديلات قابلة للتغيير من Railway لو جوجل غيّرتها (حصل مع Veo في أكتوبر 2026)

type Part = { type: "text"; text: string } | { type: "video"; data: string; mime_type: string } | { type: "image"; data: string; mime_type: string };

// مكتبة جوجل بتعيد المحاولة لوحدها بعد "limit reached" وبتقع في خطأ داخلي ("unusable") بدل
// الرسالة الواضحة - فبنقفل إعادة المحاولة ونرجّع للتاجر رسالة مفهومة (يجرب تاني بنفسه)
const NO_RETRY = { maxRetries: 0 };

const imagePart = (img: InputImage): Part => ({ type: "image", data: img.base64, mime_type: img.mimeType });


export class GeminiImageGenerator implements ImageGenerator {
  readonly model: string;
  constructor(
    private readonly client: GoogleGenAI = defaultGeminiClient(),
    model = process.env.GEMINI_IMAGE_MODEL?.trim() || "gemini-nano-banana-2.1"
  ) {
    this.model = model;
  }

  async generate(brief: ImageBrief, business: BusinessContext): Promise<GeneratedMedia> {
    const text = buildImagePrompt(brief, business);
    const photo = brief.productImage ?? brief.referenceImage;
    const input: Part[] = photo ? [{ type: "text", text }, imagePart(photo)] : [{ type: "text", text }];
    let out: { data?: string; mime_type?: string } | undefined;
    try {
      const interaction = await this.client.interactions.create({
        model: this.model,
        input,
        response_format: { type: "image", aspect_ratio: brief.aspectRatio, image_size: "1K" },
        store: false,
      }, NO_RETRY);
      out = interaction.output_image;
    } catch (err) {
      throw translateGeminiError(err, "image");
    }
    if (!out?.data) throw new AppError(422, "AI_REFUSED", "The AI didn't return an image — please change the description and try again.");
    return { base64: out.data, mimeType: out.mime_type || "image/png" };
  }
}

export class GeminiVideoGenerator implements VideoGenerator {
  readonly model: string;
  constructor(
    private readonly client: GoogleGenAI = defaultGeminiClient(),
    model = process.env.GEMINI_VIDEO_MODEL?.trim() || "gemini-omni-1.2-flash"
  ) {
    this.model = model;
  }

  async generate(brief: VideoRequest, business: BusinessContext): Promise<GeneratedMedia> {
    const source = brief.video;
    const text = source ? buildVideoFromVideoPrompt(brief.prompt, business, source.use, brief.motion) : buildVideoPrompt(brief.prompt, business, Boolean(brief.image), brief.motion);
    const input: Part[] = source ? [{ type: "video", data: source.base64, mime_type: source.mimeType }, { type: "text", text }] : brief.image ? [imagePart(brief.image), { type: "text", text }] : [{ type: "text", text }];
    let out: { data?: string; mime_type?: string } | undefined;
    try {
      const interaction = await this.client.interactions.create({
        model: this.model,
        input,
        // التعديل بياخد مقاس وطول الفيديو الأصلي
        response_format: source?.use === "edit" ? { type: "video", resolution: "720p" } : { type: "video", aspect_ratio: brief.aspectRatio, resolution: "720p", duration: `${brief.durationSec}s` },
        ...(source ? { generation_config: { video_config: { task: source.use === "edit" ? ("edit" as const) : ("reference_to_video" as const) } } } : {}),
        store: false,
      }, NO_RETRY);
      out = interaction.output_video;
    } catch (err) {
      throw translateGeminiError(err, "video");
    }
    if (!out?.data) throw new AppError(422, "AI_REFUSED", "The AI didn't return a video — please change the description and try again.");
    return { base64: out.data, mimeType: out.mime_type || "video/mp4" };
  }
}

export class GeminiAccountAuditor implements AccountAuditor {
  readonly model: string;
  private readonly models: string[];
  constructor(
    private readonly client: GoogleGenAI = defaultGeminiClient(),
    models: string | string[] = geminiTextModels()
  ) {
    this.models = Array.isArray(models) ? models : [models];
    this.model = this.models[0];
  }

  async audit(input: AuditInput, metrics: AuditMetrics, business: BusinessContext): Promise<AuditReport> {
    const parts: Part[] = [{ type: "text", text: buildAuditPrompt(input, metrics, business) }, ...input.screenshots.map(imagePart)];
    let text: string | undefined;
    try {
      // لو الموديل الأساسي مزحوم (503) نجرب البديل
      const interaction = await withModelFallback(this.models, (model) =>
        this.client.interactions.create(
          {
            model,
            input: parts,
            system_instruction: AUDIT_SYSTEM,
            response_format: { type: "text", mime_type: "application/json", schema: AUDIT_OUTPUT_SCHEMA },
            store: false,
          },
          NO_RETRY
        )
      );
      text = interaction.output_text;
    } catch (err) {
      throw translateGeminiError(err, "audit");
    }
    return parseAuditReport(text);
  }
}
