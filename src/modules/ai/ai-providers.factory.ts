import { AnthropicCopyGenerator } from "./anthropic-copy-generator";
import { AnthropicAccountAuditor } from "./anthropic-account-auditor";
import type { CopyGenerator } from "./copy-generator";
import { FakeCopyGenerator } from "./fake-copy-generator";
import { FakeAccountAuditor, FakeImageGenerator, FakeVideoGenerator } from "./fake-media-providers";
import { GeminiCopyGenerator } from "./gemini-copy-generator";
import { GeminiAccountAuditor, GeminiImageGenerator, GeminiVideoGenerator } from "./gemini-media-providers";
import type { AccountAuditor, ImageGenerator, VideoGenerator } from "./media-types";
import type { AgentResponder } from "./agent-types";
import type { IdeaGenerator } from "./ideas-types";
import type { VoiceGenerator } from "./voice-types";
import type { SubtitleGenerator } from "./subtitle-types";
import { FakeSubtitleGenerator, GeminiSubtitleGenerator } from "./subtitle-generators";
import { FakeVoiceGenerator, GeminiVoiceGenerator } from "./voice-generators";
import { AnthropicIdeaGenerator, FakeIdeaGenerator, GeminiIdeaGenerator } from "./idea-generators";
import { AnthropicAgentResponder, FakeAgentResponder, GeminiAgentResponder } from "./agent-responders";
import { OpenAiAccountAuditor, OpenAiAgentResponder, OpenAiCopyGenerator, OpenAiIdeaGenerator, OpenAiImageGenerator } from "./openai-providers";
import { FallbackAccountAuditor, FallbackAgentResponder, FallbackCopyGenerator, FallbackIdeaGenerator, FallbackImageGenerator, ImageModelRouter } from "./ai-fallback";

export interface AiProviders {
  copy: CopyGenerator | null;
  image: ImageGenerator | null;
  video: VideoGenerator | null;
  voice: VoiceGenerator | null;
  subtitles: SubtitleGenerator | null;
  auditor: AccountAuditor | null;
  // موظف واتساب الذكي (نفس مزوّد الكتابة)
  agent: AgentResponder | null;
  // أفكار الأسبوع (نفس مزوّد الكتابة)
  ideas: IdeaGenerator | null;
}

// اختيار المزوّدين من Railway Variables:
// AI_PROVIDER = anthropic | gemini | openai | fake (fake للتجارب المحلية بس) - للكتابة والتحليل.
// من غيره: Claude لو ANTHROPIC_API_KEY موجود، وإلا Gemini لو GEMINI_API_KEY موجود.
// الصور والفيديو: Gemini بس (Claude مابيعملش صور/فيديو)
export function makeAiProviders(env: NodeJS.ProcessEnv = process.env): AiProviders {
  const provider = (env.AI_PROVIDER ?? "").trim().toLowerCase();
  if (provider === "fake") {
    return { copy: new FakeCopyGenerator(), image: new FakeImageGenerator(), video: new FakeVideoGenerator(), voice: new FakeVoiceGenerator(), subtitles: new FakeSubtitleGenerator(), auditor: new FakeAccountAuditor(), agent: new FakeAgentResponder(), ideas: new FakeIdeaGenerator() };
  }
  const hasClaude = Boolean(env.ANTHROPIC_API_KEY?.trim());
  const hasGemini = Boolean(env.GEMINI_API_KEY?.trim());
  const hasOpenAi = Boolean(env.OPENAI_API_KEY?.trim());
  const textProvider =
    provider === "anthropic" ? (hasClaude ? "anthropic" : null)
    : provider === "gemini" ? (hasGemini ? "gemini" : null)
    : provider === "openai" ? (hasOpenAi ? "openai" : null)
    : hasClaude ? "anthropic" : hasGemini ? "gemini" : hasOpenAi ? "openai" : null;

  // مزوّد احتياطي: OpenAI لو مفتاحه موجود والأساسي مش OpenAI، وإلا Gemini لو الأساسي OpenAI
  const backup = textProvider && textProvider !== "openai" && hasOpenAi ? "openai" : textProvider === "openai" && hasGemini ? "gemini" : null;

  type Kit = { copy: CopyGenerator; auditor: AccountAuditor; agent: AgentResponder; ideas: IdeaGenerator };
  const kit = (p: string | null): Kit | null =>
    p === "anthropic" ? { copy: new AnthropicCopyGenerator(), auditor: new AnthropicAccountAuditor(), agent: new AnthropicAgentResponder(), ideas: new AnthropicIdeaGenerator() }
    : p === "gemini" ? { copy: new GeminiCopyGenerator(), auditor: new GeminiAccountAuditor(), agent: new GeminiAgentResponder(), ideas: new GeminiIdeaGenerator() }
    : p === "openai" ? { copy: new OpenAiCopyGenerator(), auditor: new OpenAiAccountAuditor(), agent: new OpenAiAgentResponder(), ideas: new OpenAiIdeaGenerator() }
    : null;
  const main = kit(textProvider);
  const spare = kit(backup);

  // الصور: Gemini أولًا ولو وقع OpenAI (gpt-image)؛ لو مفيش غير OpenAI يبقى هو. الفيديو والصوت: Gemini بس
  const openaiFirst = provider === "openai" || !hasGemini;
  const imageMain: ImageGenerator | null = openaiFirst ? (hasOpenAi ? new OpenAiImageGenerator() : null) : new GeminiImageGenerator();
  const imageSpare: ImageGenerator | null = openaiFirst ? (hasOpenAi && hasGemini ? new GeminiImageGenerator() : null) : hasOpenAi ? new OpenAiImageGenerator() : null;

  const imageAuto = imageMain && imageSpare ? new FallbackImageGenerator(imageMain, imageSpare) : imageMain;
  // نفس التكلفة تقريبًا عند المزوّد (حوالي 3-4 سنت للصورة) فالنقاط واحدة لأي اختيار
  const image = imageAuto && new ImageModelRouter(imageAuto, {
    ...(hasGemini ? { "nano-banana-2.1": new GeminiImageGenerator(undefined, "gemini-nano-banana-2.1"), "nano-banana-3": new GeminiImageGenerator(undefined, "gemini-nano-banana-3") } : {}),
    ...(hasOpenAi ? { "gpt-image": new OpenAiImageGenerator() } : {}),
  });

  return {
    copy: main ? (spare ? new FallbackCopyGenerator(main.copy, spare.copy) : main.copy) : null,
    auditor: main ? (spare ? new FallbackAccountAuditor(main.auditor, spare.auditor) : main.auditor) : null,
    agent: main ? (spare ? new FallbackAgentResponder(main.agent, spare.agent) : main.agent) : null,
    ideas: main ? (spare ? new FallbackIdeaGenerator(main.ideas, spare.ideas) : main.ideas) : null,
    image,
    video: hasGemini ? new GeminiVideoGenerator() : null,
    voice: hasGemini ? new GeminiVoiceGenerator() : null,
    subtitles: hasGemini ? new GeminiSubtitleGenerator() : null,
  };
}

export function makeCopyGenerator(env: NodeJS.ProcessEnv = process.env): CopyGenerator | null {
  return makeAiProviders(env).copy;
}
