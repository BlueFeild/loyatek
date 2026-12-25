import type { BusinessContext } from "./copy-generator";
import { briefAttachments, type AuditInput, type AuditMetrics, type ImageBrief, type ImageRole, type VideoBrief } from "./media-types";

// تعليمات الصور والفيديو والتحليل في مكان واحد (سهل تتعدّل من غير ما نلمس الكود)

const SCENES: Record<ImageBrief["scene"], string> = {
  none: "",
  studio: "a clean professional studio with soft, even lighting",
  lusail: "an elegant evening setting with the Lusail city skyline in Qatar softly blurred in the background",
  souq_waqif: "a warm traditional setting inspired by Souq Waqif in Doha, with soft lantern light",
  majlis: "a luxurious Qatari majlis interior with rich textures and warm light",
  corniche: "the Doha Corniche at golden hour with the West Bay towers in the distance",
  desert: "golden Qatari desert dunes at sunset",
  pearl: "a refined marina setting inspired by The Pearl-Qatar",
  flat_lay: "a tidy top-down flat lay on a neutral surface",
};

const STYLES: Record<ImageBrief["style"], string> = {
  photo: "photorealistic commercial photography",
  luxury: "premium luxury advertising look, elegant and rich",
  social: "bold scroll-stopping social media ad visual with a clear focal point and empty space for a caption",
  three_d: "polished 3D render, soft studio lighting, floating product on a podium, smooth materials",
  food: "professional food and drinks studio photography, appetising close-up, fresh details, steam or condensation, shallow depth of field",
  minimal: "minimal, clean composition with plenty of negative space",
  vibrant: "bright, vibrant, eye-catching social media look",
  illustration: "modern flat illustration",
};

const ROLES: Record<ImageRole, string> = {
  product: "the product. Remove its original background and use the exact same product (do not change its shape, colours, label or logo) with realistic lighting and shadow",
  logo: "the business's own logo. Reproduce it exactly as it is (same shapes, letters and colours) where the description asks for it, following the surface naturally; if no place is mentioned, put it on the product or its packaging",
  theme: "a style reference. Match its colours, mood and lighting, but do not copy its objects or text",
  background: "the background. Place the scene in this setting and keep it recognisable",
  other: "an extra picture. Use what it shows the way the description asks",
};

// "Image 1 is ..." بنفس ترتيب الصور في الطلب (first = رقم أول صورة مرفوعة)
function describeAttachments(brief: ImageBrief, first: number): string {
  const list = briefAttachments(brief);
  if (!list.length) return "";
  return list.map((a, i) => `Attached image ${first + i} is ${ROLES[a.role]}.`).join("\n");
}

function buildImageEditPrompt(brief: ImageBrief): string {
  return [
    brief.mask
      ? "Attached image 1 is a finished design and attached image 2 is its mask. Change only the white area of the mask, exactly as asked below, and blend it naturally with the rest."
      : "Attached image 1 is a finished design. Edit it exactly as asked below. Keep everything that isn't mentioned the same: product, composition, colours, lighting, text and logo.",
    describeAttachments(brief, brief.mask ? 3 : 2),
    `The change: ${brief.prompt}`,
    brief.option ? `This is option ${brief.option.n} of ${brief.option.of}: make the requested change in a slightly different way from the other options.` : "",
    "Return the full edited image. Respectful of Gulf culture: modest clothing if people appear, no alcohol, no other brands' logos.",
  ].filter(Boolean).join("\n");
}

export function buildImagePrompt(brief: ImageBrief, business: BusinessContext): string {
  if (brief.editOf) return buildImageEditPrompt(brief);
  const parts = [
    `Create a marketing image for "${business.name}" (${business.industry.toLowerCase()}), a business in Qatar.`,
    business.brand ? `About the business (for context only; never write prices or text in the image):
${business.brand}` : "",
    `Style: ${STYLES[brief.style]}.`,
    SCENES[brief.scene] ? `Setting: ${SCENES[brief.scene]}.` : "",
    describeAttachments(brief, brief.referenceImage ? 2 : 1),
    brief.referenceImage
      ? "Attached image 1 is an earlier design. Make a clearly different variation of it: same product and idea, new composition, camera angle and lighting. Do not copy any logo badge in its corner."
      : "",
    `What to show: ${brief.prompt}`,
    brief.option ? `This is option ${brief.option.n} of ${brief.option.of}: give it its own composition, camera angle and lighting so the options look clearly different.` : "",
    "Respectful of Gulf culture: modest clothing if people appear, no alcohol, no text overlays unless asked, no other brands' logos.",
  ];
  return parts.filter(Boolean).join("\n");
}

const MOTIONS: Record<VideoBrief["motion"], string> = {
  cinematic: "Smooth cinematic camera movement",
  dynamic: "Fast, energetic camera moves with quick changes of angle",
  slow: "Elegant slow motion with fine detail",
  orbit: "The camera slowly circles around the product",
};

// دور الصور في الفيديو: لقطة البداية / البداية والنهاية / عناصر جوه المشهد
export type VideoImageUse = "first" | "first_last" | "ingredients";

export function buildVideoPrompt(prompt: string, business: BusinessContext, images: boolean | VideoImageUse, motion: VideoBrief["motion"] = "cinematic"): string {
  return [
    images === "first_last"
      ? `A short, smooth marketing video for "${business.name}", a business in Qatar. The first attached image is the exact first frame and the second attached image is the exact last frame: move smoothly from one to the other in a single shot. Keep the product exactly as it is.`
      : images === "ingredients"
      ? `A short marketing video for "${business.name}" (${business.industry.toLowerCase()}), a business in Qatar. The attached images are references for things that appear inside the scene (such as a product, a logo or a person), in the order they are attached. Do not use them as the first frame. Keep each one looking exactly like its image, and place it where the description says.`
      : images
      ? `Animate this image into a short, smooth marketing video for "${business.name}", a business in Qatar. Keep the product exactly as it is.`
      : `A short marketing video for "${business.name}" (${business.industry.toLowerCase()}), a business in Qatar.`,
    business.brand ? `About the business (context only):
${business.brand}` : "",
    prompt,
    `${MOTIONS[motion]}, respectful of Gulf culture, no on-screen text, no spoken words, no other brands' logos.`,
  ]
    .filter(Boolean)
    .join("\n");
}

// فيديو مرفوع: يا تعديل عليه بالظبط زي ما طلب، يا مرجع للأسلوب بس
export function buildVideoFromVideoPrompt(prompt: string, business: BusinessContext, use: "edit" | "reference", motion: VideoBrief["motion"] = "cinematic"): string {
  if (use === "edit")
    return [
      "Edit the attached video exactly as asked below. Keep everything that isn't mentioned the same: people, product, framing and timing.",
      prompt,
      "Don't add text, logos or spoken words unless asked. Keep it respectful of Gulf culture.",
    ].join("\n");
  return [
    "Use the attached video only as a reference for its style, camera movement, pace and mood. Make a new video, don't copy it.",
    buildVideoPrompt(prompt, business, false, motion),
  ].join("\n");
}

export const AUDIT_SYSTEM = `You are a senior social media strategist for businesses in Qatar and the Gulf.
You write an honest account audit for the merchant in clear, simple words, entirely in the report language you are given.
Use only the numbers and screenshots you are given; never invent follower counts, statistics or results. If something is unknown, say what to check.
healthScore is 0-100 (50 = average for the niche in the Gulf).
The ad plan budget is in Qatari riyals (QAR) per day and must be realistic for a small business (usually 30-300 QAR/day).
Content ideas must fit Gulf culture and Qatari seasons (Ramadan, Eid, National Day, summer, back to school) where relevant.`;

export function buildAuditPrompt(input: AuditInput, metrics: AuditMetrics, business: BusinessContext): string {
  const n = (v: number | undefined) => (v === undefined ? "unknown" : String(v));
  return [
    `Business: ${business.name} (industry: ${business.industry.toLowerCase()}).`,
    `Platform: ${input.platform}. Account: ${input.handle}.`,
    input.niche ? `Niche: ${input.niche}.` : "",
    input.goal ? `Merchant's goal: ${input.goal}.` : "",
    `Followers: ${n(input.followers)}. Following: ${n(input.following)}. Posts per week: ${n(input.postsPerWeek)}.`,
    `Average likes: ${n(input.avgLikes)}. Average comments: ${n(input.avgComments)}. Average views: ${n(input.avgViews)}.`,
    `Engagement rate (calculated): ${metrics.engagementRate === null ? "unknown" : `${metrics.engagementRate}%`}. View rate: ${metrics.viewRate === null ? "unknown" : `${metrics.viewRate}%`}.`,
    input.screenshots.length ? `${input.screenshots.length} screenshot(s) of the account/insights are attached — read them carefully.` : "No screenshots were provided.",
    "Give 3-5 items in each SWOT list, 3-5 quick wins and 4-6 content plan items.",
    input.language === "ar"
      ? "Report language: Arabic. Write EVERY text value in simple Modern Standard Arabic (العربية الفصحى المبسطة), including contentPlan pillars, the posting schedule and the ad plan. Only account names, brand names and platform names may stay in Latin letters. Use Latin digits (0-9)."
      : "Report language: English. Write EVERY text value in English.",
  ]
    .filter(Boolean)
    .join("\n");
}
