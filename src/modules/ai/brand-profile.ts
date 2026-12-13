import { z } from "zod";
import { DIALECTS, TONES } from "./copy-generator";

// "نشاطك التجاري": الحاجات اللي الذكاء الاصطناعي بيعرفها عن الشركة (منطق بحت من غير قاعدة بيانات)
export const BRAND_LIMITS = { about: 600, audience: 200, keywords: 300, colors: 4, logoChars: 400_000, prices: 15 } as const;
export const BRAND_LINK_KEYS = ["website", "booking", "menu", "store", "instagram"] as const;

const hexColor = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Colours must look like #0284c7");
const httpsLink = z
  .string()
  .trim()
  .max(300)
  .refine((v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v), "Links must start with https://");

export const brandProfileInputSchema = z.object({
  name: z.string().trim().min(1, "Write your business name").max(80),
  about: z.string().trim().max(BRAND_LIMITS.about).default(""),
  audience: z.string().trim().max(BRAND_LIMITS.audience).default(""),
  keywords: z.string().trim().max(BRAND_LIMITS.keywords).default(""),
  tone: z.enum(TONES).default("friendly"),
  dialect: z.enum(DIALECTS).default("qatari"),
  logoDataUrl: z
    .string()
    .max(BRAND_LIMITS.logoChars, "The logo is too big")
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Logo must be a PNG, JPG or WebP image")
    .nullable()
    .default(null),
  colors: z.array(hexColor).max(BRAND_LIMITS.colors).default([]),
  links: z.object(Object.fromEntries(BRAND_LINK_KEYS.map((k) => [k, httpsLink.optional()])) as Record<(typeof BRAND_LINK_KEYS)[number], z.ZodOptional<typeof httpsLink>>).default({}),
});
export type BrandProfileInput = z.infer<typeof brandProfileInputSchema>;
export type BrandLinks = Partial<Record<(typeof BRAND_LINK_KEYS)[number], string>>;

export interface BrandProfile {
  name: string;
  about: string;
  // الجمهور المستهدف + كلمات البراند
  audience: string;
  keywords: string;
  tone: string;
  dialect: string;
  logoDataUrl: string | null;
  colors: string[];
  links: BrandLinks;
}

// سعر حقيقي من المنيو/المتجر/خدمات الحجز (متحوّل لعملة الشركة) - الذكاء الاصطناعي مايستخدمش غيرهم
export interface RealPrice {
  name: string;
  price: string;
  source: "menu" | "store" | "booking";
}

// النص اللي بيتبعت كسياق للذكاء الاصطناعي (الكاتب/الصور/الفيديو/الأفكار)
export function buildBrandContext(profile: BrandProfile | null, prices: RealPrice[]): string {
  if (!profile && prices.length === 0) return "";
  const lines: string[] = [];
  if (profile?.about) lines.push(`What the business sells / does: ${profile.about}`);
  if (profile?.audience) lines.push(`Target audience: ${profile.audience}.`);
  if (profile?.keywords) lines.push(`Brand keywords to reflect naturally: ${profile.keywords}.`);
  if (profile?.tone) lines.push(`Preferred tone: ${profile.tone}.`);
  if (profile?.colors?.length) lines.push(`Brand colours: ${profile.colors.join(", ")}.`);
  const links = Object.entries(profile?.links ?? {}).filter(([, v]) => v);
  if (links.length) lines.push(`Links: ${links.map(([k, v]) => `${k} ${v}`).join(", ")}.`);
  if (prices.length) {
    lines.push("Real prices (use ONLY these exact prices; never invent or change a price):");
    for (const p of prices.slice(0, BRAND_LIMITS.prices)) lines.push(`- ${p.name}: ${p.price}`);
  } else {
    lines.push("No prices are listed in the system: only use a price if the merchant wrote it in the request.");
  }
  return lines.join("\n");
}

export function cleanLinks(raw: unknown): BrandLinks {
  const out: BrandLinks = {};
  if (raw && typeof raw === "object") {
    for (const k of BRAND_LINK_KEYS) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
  }
  return out;
}
