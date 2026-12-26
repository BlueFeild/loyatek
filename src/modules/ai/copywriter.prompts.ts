import type { BusinessContext, CopyBrief } from "./copy-generator";

// كل نصوص التعليمات في مكان واحد (سهل تتعدّل من غير ما نلمس الكود)
const DIALECT_GUIDE: Record<CopyBrief["dialect"], string> = {
  qatari: "Qatari Arabic dialect, natural, as Qataris write on social media.",
  gulf: "general Gulf Arabic dialect, understood across Qatar, UAE, Saudi Arabia and Kuwait.",
  msa: "Modern Standard Arabic (fusha), clear and elegant, not stiff.",
  egyptian: "Egyptian Arabic dialect.",
  english: "English.",
};

const KIND_GUIDE: Record<CopyBrief["kind"], string> = {
  caption:
    "a social media post caption with a hook in the first line, a short body and a clear call to action. Usually 2-5 short lines.",
  ad: "paid-ad copy: a punchy headline line, one benefit line and a call to action. Keep the main text under 125 characters.",
  product:
    "a product description for an online store: a one-line hook, 3-5 short benefit bullets (start each with •), then a one-line call to action.",
  hashtags:
    "a set of 15-20 relevant hashtags (a mix of popular Qatar/Gulf tags, niche tags and one brand tag). Put the tags in the hashtags list; the text is one short line explaining the mix.",
  sms: "an SMS marketing message. HARD LIMIT: 70 characters for Arabic or 160 for English (one SMS segment), including the call to action. No hashtags and no emojis.",
  whatsapp:
    "a WhatsApp marketing message: a friendly greeting, the offer in 2-3 short lines and a call to action. Light emoji use. No hashtags.",
  reply:
    "a reply from the business to a customer's comment or direct message on social media (the topic is what the customer wrote). Warm, polite and short (1-3 lines), in the same language as the customer when possible; answer only with the facts given, otherwise invite them to message the business privately. Thank them for kind words. Never argue. No hashtags.",
  script:
    "a 30-second vertical reel script ready to film: 3-4 scenes, each on its own lines as [0:00-0:05] then what we see, then the spoken line in quotes, then the on-screen text. Hook in the first 3 seconds and a call to action in the last scene. Write the scene notes in the same language. No hashtags.",
  image_prompt:
    "a better image description: rewrite the topic as ONE clear paragraph (about 60 words when the topic is short; when it is already detailed keep EVERY detail and exact wording the merchant asked for, never shorten it) for an image generator — subject, setting, light, colours, camera angle, mood. Keep the merchant's product and language. Never add prices, text overlays or facts. No hashtags.",
  video_prompt:
    "a better video description: rewrite the topic as ONE clear paragraph (about 60 words when the topic is short; when it is already detailed keep EVERY detail and exact wording the merchant asked for, never shorten it) for a short video generator — what happens, setting, light, camera movement, mood. Keep the merchant's product and language. Never add prices, text overlays or facts. No hashtags.",
};

export const COPYWRITER_SYSTEM = `You are a senior marketing copywriter for businesses in Qatar and the Gulf.
Write copy that sounds like a local professional wrote it and respects Gulf culture and Islamic values.
Never invent prices, discounts, dates, phone numbers, addresses or claims that the merchant did not give you; if a detail is missing, write around it (for example "contact us" instead of a made-up number).
Each variant takes a clearly different angle (for example benefit-led, emotion-led, offer-led).
Hashtags have no spaces and start with #; return an empty hashtags list when the kind does not use hashtags.`;

// 3 نسخ A/B/C بزوايا ثابتة (الشاشة بتكتب اسم كل زاوية)
const ABC_KINDS: CopyBrief["kind"][] = ["caption", "ad", "whatsapp"];
const ABC_GUIDE =
  "Variant 1: direct and offer-led. Variant 2: a short story or feeling. Variant 3: opens with a question that invites people to answer. Keep this order.";

const PLATFORM_KINDS: CopyBrief["kind"][] = ["caption", "ad", "hashtags"];

export function buildCopyPrompt(brief: CopyBrief, business: BusinessContext): string {
  return [
    `Business: ${business.name} (industry: ${business.industry.toLowerCase()}).`,
    business.brand ? `About the business:
${business.brand}` : "",
    `Write ${brief.variants} variant(s) of ${KIND_GUIDE[brief.kind]}`,
    brief.variants === 3 && ABC_KINDS.includes(brief.kind) ? ABC_GUIDE : "",
    `Language: ${DIALECT_GUIDE[brief.dialect]}`,
    `Tone: ${brief.tone}.`,
    PLATFORM_KINDS.includes(brief.kind) ? `Platform: ${brief.platform}.` : "",
    `Topic: ${brief.topic}`,
    brief.details ? `Facts from the merchant you may use:\n${brief.details}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
