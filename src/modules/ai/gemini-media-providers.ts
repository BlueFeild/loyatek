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
  briefAttachments,
  type VideoRequest,
  type VideoGenerator,
} from "./media-types";
import { AUDIT_SYSTEM, buildAuditPrompt, buildImagePrompt, buildVideoFromVideoPrompt, buildVideoPrompt } from "./media.prompts";

// مزوّدات Google Gemini (Interactions API) - المفتاح GEMINI_API_KEY في Railway Variables بس.
// أسماء الموديلات قابلة للتغيير من Railway لو جوجل غيّرتها (حصل مع Veo في أكتوبر 2026)

type ImagePart = { type: "image"; data: string; mime_type: string; annotations?: { type: "image_metadata"; reference_type: "base_image" | "mask" }[] };
type Part = { type: "text"; text: string } | { type: "video"; data: string; mime_type: string } | ImagePart;

// مكتبة جوجل بتعيد المحاولة لوحدها بعد "limit reached" وبتقع في خطأ داخلي ("unusable") بدل
// الرسالة الواضحة - فبنقفل إعادة المحاولة ونرجّع للتاجر رسالة مفهومة (يجرب تاني بنفسه)
const NO_RETRY = { maxRetries: 0 };

const imagePart = (img: InputImage): ImagePart => ({ type: "image", data: img.base64, mime_type: img.mimeType });
// "دي الصورة الأصلية ودي منطقة التعديل" - nano-banana-3 بس بيفهمها
const tagged = (img: InputImage, reference_type: "base_image" | "mask"): ImagePart => ({ ...imagePart(img), annotations: [{ type: "image_metadata", reference_type }] });


// 1K بتبان مبكسلة لما تتكبّر. GEMINI_IMAGE_SIZE=2K في Railway بعد ما نكبّر مساحة قاعدة البيانات (ملفات 2K أكبر)
const imageSize = () => {
  const v = process.env.GEMINI_IMAGE_SIZE?.trim().toUpperCase();
  return v === "2K" || v === "4K" ? v : "1K";
};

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
    const base = brief.referenceImage;
    const input: Part[] = [
      { type: "text", text },
      ...(base ? (brief.mask ? [tagged(base, "base_image"), tagged(brief.mask, "mask")] : [imagePart(base)]) : []),
      ...briefAttachments(brief).map(imagePart),
    ];
    let out: { data?: string; mime_type?: string } | undefined;
    try {
      const interaction = await this.client.interactions.create({
        model: this.model,
        input,
        // التعديل بيفضل بمقاس التصميم الأصلي
        response_format: brief.editOf ? { type: "image", image_size: imageSize() } : { type: "image", aspect_ratio: brief.aspectRatio, image_size: imageSize() },
        store: false,
      }, NO_RETRY);
      out = interaction.output_image;
    } catch (err) {
      throw translateGeminiError(err, "image");
    }
    if (!out?.data) throw new AppError(422, "AI_REFUSED", "The AI didn't return an image — please change the description and try again.");
    return { base64: out.data, mimeType: out.mime_type || "image/png", model: this.model };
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
    const text = source ? buildVideoFromVideoPrompt(brief.prompt, business, source.use, brief.motion) : buildVideoPrompt(brief.prompt, business, brief.ingredients?.length ? "ingredients" : brief.lastImage ? "first_last" : Boolean(brief.image), brief.motion);
    const images = brief.ingredients?.length ? brief.ingredients : [brief.image, brief.lastImage].filter((x): x is InputImage => Boolean(x));
    const input: Part[] = source ? [{ type: "video", data: source.base64, mime_type: source.mimeType }, { type: "text", text }] : [...images.map(imagePart), { type: "text", text }];
    let out: { data?: string; mime_type?: string } | undefined;
    try {
      const interaction = await this.client.interactions.create({
        model: this.model,
        input,
        // التعديل بياخد مقاس وطول الفيديو الأصلي
        response_format: source?.use === "edit" ? { type: "video", resolution: "720p" } : { type: "video", aspect_ratio: brief.aspectRatio, resolution: brief.quality ?? "720p", duration: `${brief.durationSec}s` },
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
