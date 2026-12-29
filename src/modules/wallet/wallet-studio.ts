// استوديو بطاقة الولاء (2026-12-13): كل اختيارات الشكل والمستويات ورمز العضوية في حقل JSON واحد.
// دوال نقية (من غير داتابيز): التحقق + القيم الافتراضية + حساب المستوى والنقاط.
import { z } from "zod";

export type StudioLang = "en" | "ar";
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const glyph = z.string().trim().max(16);

export const tierSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,24}$/i),
  name: z.string().trim().min(1).max(40),
  min: z.number().int().min(0).max(10_000_000),
  benefits: z.string().trim().max(160),
});
export type Tier = z.infer<typeof tierSchema>;

const messageSchema = z.object({ cardOn: z.boolean(), cardText: z.string().max(900), scanOn: z.boolean(), scanText: z.string().max(900) });

export const studioSchema = z
  .object({
    storeName: z.string().trim().max(40), // فاضي = اسم الشركة
    serviceTitle: z.string().trim().max(40),
    unitName: z.string().trim().max(20), // فاضي = نقاط / أختام حسب نوع البرنامج
    textColor: hex.nullable(), // null = تلقائي حسب الخلفية
    accentColor: hex,
    logoIcon: glyph, // لما مافيش شعار مرفوع
    logoShape: z.enum(["soft", "circle", "square", "plain"]),
    logoSize: z.enum(["s", "m", "l"]),
    iconShow: z.boolean(),
    iconGlyph: glyph,
    iconMode: z.enum(["badge", "watermark", "corner"]),
    iconSize: z.enum(["s", "m", "l"]),
    hideSmallIcons: z.boolean(),
    showCode: z.boolean(),
    codePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{0,8}$/, "The code prefix can only have English letters, numbers and -"),
    codeMode: z.enum(["sequential", "random"]),
    earnEvery: z.number().int().min(1).max(10_000), // كل كام من العملة = pointsRate نقطة
    tiersOn: z.boolean(),
    tiers: z.array(tierSchema).min(1).max(30),
    consentRequired: z.boolean(),
    consentText: z.string().trim().max(300),
    wa: messageSchema,
  })
  .superRefine((s, ctx) => {
    if (new Set(s.tiers.map((t) => t.id)).size !== s.tiers.length) ctx.addIssue({ code: "custom", message: "Two levels have the same id", path: ["tiers"] });
    if (new Set(s.tiers.map((t) => t.min)).size !== s.tiers.length) ctx.addIssue({ code: "custom", message: "Two levels start at the same number of points — change one of them", path: ["tiers"] });
  });
export type WalletStudio = z.infer<typeof studioSchema>;

const DEFAULT_TIERS: Record<StudioLang, Tier[]> = {
  ar: [
    { id: "silver", name: "الفضي", min: 0, benefits: "جمع النقاط مع كل عملية شراء" },
    { id: "gold", name: "الذهبي", min: 300, benefits: "مشروب مجاني وخصم 15%" },
    { id: "vip", name: "النخبة VIP", min: 1000, benefits: "أولوية في الطلب وخصم دائم 25%" },
  ],
  en: [
    { id: "silver", name: "Silver", min: 0, benefits: "Collect points on every purchase" },
    { id: "gold", name: "Gold", min: 300, benefits: "A free drink and 15% off" },
    { id: "vip", name: "VIP", min: 1000, benefits: "Priority orders and 25% off, always" },
  ],
};

export const DEFAULT_WA: Record<StudioLang, { cardText: string; scanText: string }> = {
  ar: {
    cardText: "مرحبًا {customer_name} 👋\nأهلًا بك في برنامج ولاء {store_name}.\nرمز عضويتك: {member_code}\n\nبطاقتك الرقمية: {wallet_link}",
    scanText: "شكرًا لزيارتك {store_name} 🌟\nرصيدك الآن: {points}\nمستواك: {tier_name}\n\nبطاقتك: {wallet_link}",
  },
  en: {
    cardText: "Hi {customer_name} 👋\nWelcome to the {store_name} loyalty program.\nYour member code: {member_code}\n\nYour digital card: {wallet_link}",
    scanText: "Thank you for visiting {store_name} 🌟\nYour balance: {points}\nYour level: {tier_name}\n\nYour card: {wallet_link}",
  },
};
export const DEFAULT_CONSENT: Record<StudioLang, string> = {
  ar: "أقر بأنني قرأت الشروط والأحكام الخاصة ببرنامج الولاء وأوافق عليها.",
  en: "I have read and agree to the loyalty program's terms and conditions.",
};

// رموز الأيقونة القديمة (centerLabel) → نفس الرمز في الاستوديو
const OLD_ICONS: Record<string, string> = { vip: "♛", coffee: "☕", fitness: "🏋", auto: "🚗", salon: "✂", retail: "🛍", star: "★", discount: "%" };

type SettingsLike = { engine: string; studio?: unknown; centerLabel?: string | null; centerRingColor?: string | null; waTemplateLang?: string | null };

// الاستوديو المحفوظ + القيم الافتراضية. شركة قديمة (studio = null): نفس بطاقتها من غير مستويات جديدة عليها
export function studioOf(s: SettingsLike, lang: StudioLang = s.waTemplateLang === "ar" ? "ar" : "en"): WalletStudio {
  const oldIcon = OLD_ICONS[(s.centerLabel ?? "").trim().toLowerCase()];
  const base: WalletStudio = {
    storeName: "", serviceTitle: "", unitName: "",
    textColor: null, accentColor: /^#[0-9a-f]{6}$/i.test(s.centerRingColor ?? "") ? s.centerRingColor! : "#38BDF8",
    logoIcon: "", logoShape: "soft", logoSize: "m",
    iconShow: true, iconGlyph: oldIcon ?? "★", iconMode: "badge", iconSize: "m", hideSmallIcons: false,
    showCode: true, codePrefix: "VIP-", codeMode: "sequential",
    earnEvery: 1,
    tiersOn: s.engine !== "stamp", tiers: DEFAULT_TIERS[lang],
    consentRequired: false, consentText: DEFAULT_CONSENT[lang],
    wa: { cardOn: true, scanOn: true, cardText: "", scanText: "" },
  };
  if (!s.studio || typeof s.studio !== "object" || Array.isArray(s.studio)) return base;
  const saved = s.studio as Partial<WalletStudio>;
  const parsed = studioSchema.safeParse({ ...base, ...saved, wa: { ...base.wa, ...(saved.wa ?? {}) } });
  return parsed.success ? parsed.data : base;
}

export const sortTiers = (tiers: Tier[]) => [...tiers].sort((a, b) => a.min - b.min);

// أول مستوى ممكن يبدأ من رقم (مثلًا 500): اللي لسه ما وصلوش = من غير مستوى (الاسم فاضي، فالبطاقات بتخفيه)
export const NO_TIER: Tier = { id: "", name: "", min: 0, benefits: "" };

// المستوى الحالي + اللي بعده. المستوى اليدوي بيرفع العميل بس، مابينزّلوش
export function tierStatus(studio: WalletStudio, lifetimePoints: number, manualTierId?: string | null) {
  const tiers = sortTiers(studio.tiers);
  let i = -1;
  tiers.forEach((t, k) => { if (lifetimePoints >= t.min) i = k; });
  const manual = manualTierId ? tiers.findIndex((t) => t.id === manualTierId) : -1;
  if (manual > i) i = manual;
  const next = tiers[i + 1] ?? null;
  return { tier: tiers[i] ?? NO_TIER, next: next ? { ...next, remaining: Math.max(0, next.min - lifetimePoints) } : null };
}

// نقاط عملية الشراء: كل earnEvery من العملة = pointsRate نقطة (الكسور بتتشال). كاش باك = نسبة بالقروش
export function earnFromAmount(engine: string, amount: number, s: { pointsRate: number; cashbackPct: number }, earnEvery: number) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (engine === "cashback") return Math.round((amount * 100 * s.cashbackPct) / 100);
  return Math.floor((amount * s.pointsRate) / Math.max(1, earnEvery) + 1e-6);
}

export function unitLabel(studio: WalletStudio, engine: string, lang: StudioLang) {
  if (studio.unitName) return studio.unitName;
  if (engine === "stamp") return lang === "ar" ? "الأختام" : "Stamps";
  if (engine === "cashback") return lang === "ar" ? "الرصيد" : "Balance";
  return lang === "ar" ? "النقاط" : "Points";
}

// الرصيد كما يقرؤه العميل: "3 / 9" للأختام، "12.50" للكاش باك، "450" للنقاط
export function balanceLabel(engine: string, balance: number, stampCount: number) {
  if (engine === "stamp") return `${Math.min(balance, Math.max(1, stampCount))} / ${Math.max(1, stampCount)}`;
  if (engine === "cashback") return (balance / 100).toFixed(2);
  return String(balance);
}

export const fillMessage = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);

// اللي الصفحات العامة محتاجاه بس (من غير رسايل الواتساب وإعدادات الأكواد)
export function publicStudio(studio: WalletStudio) {
  const { wa: _wa, codeMode: _m, codePrefix: _p, earnEvery: _e, ...rest } = studio;
  return { ...rest, tiers: sortTiers(studio.tiers) };
}

// المزايا على البطاقة: مزايا مستوى العميل، ولو لسه ما وصلش لأول مستوى = مزايا المستوى التالي (اللي مستنيه)
export function memberBenefits(level: ReturnType<typeof tierStatus> | null, lang: StudioLang) {
  if (level?.tier.name) return level.tier.benefits ? { label: lang === "ar" ? "المزايا" : "Benefits", text: level.tier.benefits } : null;
  return level?.next?.benefits ? { label: lang === "ar" ? "مزايا المستوى التالي" : "Next level benefits", text: level.next.benefits } : null;
}
