// الكاترينج والبوفيه (2026-12-10) - إضافة مدفوعة لخدمة المنيو (module "catering").
// باكدج الكاترينج = صنف منيو عادي فيه catering JSON. السعر بيتحسب هنا بس (السيرفر)،
// وعدد الأشخاص + ميعاد المناسبة (قبلها بساعات التحضير على الأقل) بيتحققوا هنا.
import { z } from "zod";
import { zonedDateTimeToUtc } from "../../utils/timezone";
import { imageDataUrlSchema } from "../../utils/image-data-url";

// ألبوم صور الباكدج: الصورة الرئيسية (photoDataUrl) + 7 صور إضافية بالكتير = 8 صور
export const CATERING_MAX_EXTRA_PHOTOS = 7;
export const CATERING_PHOTO_MAX_CHARS = 1_000_000;

export const CATERING_SERVICE_TYPES = ["open_buffet", "coffee_break", "plated", "boxed", "live_station", "custom"] as const;
export const CATERING_INCLUDES = ["staff", "heaters", "tables"] as const;
export const CATERING_PREP_HOURS = [0, 6, 12, 24, 48, 72, 96, 168] as const;

// أسعار بالكمية ("50 كوب = 850") + إضافات بسعر ثابت للطلب كله ("باريستا إضافي +300") - 2026-12-30
export const CATERING_UNITS = ["guests", "cups", "boxes", "pieces"] as const;
export const CATERING_MAX_TIERS = 10;
export const CATERING_MAX_ADDONS = 12;
const rowId = z.string().trim().min(1).max(40);
const usd = z.number().min(0, "Prices can't be negative").max(1_000_000);
const uniqueIds = (l: { id: string }[]) => new Set(l.map((x) => x.id)).size === l.length;
const tierSchema = z.object({
  id: rowId,
  qty: z.number().int("Use whole numbers for the quantity").min(1, "Write the quantity of each tier").max(100_000),
  price: usd,
  note: z.string().trim().max(60).optional().default(""),
  popular: z.boolean().optional().default(false),
});
const addonSchema = z.object({ id: rowId, name: z.string().trim().min(1, "Write a name for each add-on").max(60), price: usd });

export const cateringSchema = z
  .object({
    serviceType: z.enum(CATERING_SERVICE_TYPES),
    customType: z.string().trim().max(60).optional().default(""),
    pricing: z.enum(["per_person", "per_package", "tiers"]),
    unit: z.enum(CATERING_UNITS).optional().default("guests"),
    tiers: z.array(tierSchema).max(CATERING_MAX_TIERS, "Up to 10 tiers per package").optional().default([]).refine(uniqueIds, "Two tiers have the same id"),
    addons: z.array(addonSchema).max(CATERING_MAX_ADDONS, "Up to 12 add-ons per package").optional().default([]).refine(uniqueIds, "Two add-ons have the same id"),
    minPeople: z.number().int().min(1).max(10000),
    maxPeople: z.number().int().min(1).max(10000).nullable().optional().default(null),
    step: z.number().int().min(1).max(1000).optional().default(1),
    prepHours: z.number().int().min(0).max(24 * 30).optional().default(24),
    includes: z.array(z.enum(CATERING_INCLUDES)).max(3).optional().default([]),
    // بنود إضافية التاجر بيكتبها بنفسه ("ورد"، "عصير ترحيبي"...) - 12 بالكتير ومن غير تكرار
    customIncludes: z
      .array(z.string().trim().max(60, "Keep each extra item under 60 characters"))
      .max(12, "Up to 12 extra items")
      .optional()
      .default([])
      .transform((list) => {
        const seen = new Set<string>();
        return list.filter((x) => {
          const k = x.toLowerCase();
          if (!k || seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      }),
    photos: z
      .array(z.string().min(1, "Empty photo").pipe(imageDataUrlSchema(CATERING_PHOTO_MAX_CHARS)))
      .max(CATERING_MAX_EXTRA_PHOTOS, "Up to 8 photos per package")
      .optional()
      .default([]),
  })
  .refine((c) => c.maxPeople == null || c.maxPeople >= c.minPeople, { message: "Maximum people must be at least the minimum" })
  .refine((c) => c.pricing !== "tiers" || c.tiers.length > 0, { message: "Add at least one tier with its price" })
  .refine((c) => new Set(c.tiers.map((t) => t.qty)).size === c.tiers.length, { message: "Two tiers have the same quantity" })
  .refine((c) => c.serviceType !== "custom" || c.customType.length > 0, { message: "Write your own service type" });

export type Catering = z.infer<typeof cateringSchema>;

export function readCatering(raw: unknown): Catering | null {
  if (!raw || typeof raw !== "object") return null;
  const p = cateringSchema.safeParse(raw);
  return p.success ? p.data : null;
}

export class CateringError extends Error {
  constructor(message: string, public code = "BAD_CATERING") {
    super(message);
  }
}

// عدد الأشخاص: بين الحد الأدنى والأقصى + مضاعفات الـ step (بداية من الحد الأدنى)
export function checkPeople(name: string, c: Catering, people: number | undefined): number {
  if (!Number.isInteger(people) || (people as number) < 1) throw new CateringError(`Please choose how many people for ${name}.`, "PEOPLE_REQUIRED");
  const n = people as number;
  if (n < c.minPeople) throw new CateringError(`${name} is for at least ${c.minPeople} people.`, "PEOPLE_RANGE");
  if (c.maxPeople != null && n > c.maxPeople) throw new CateringError(`${name} is for at most ${c.maxPeople} people.`, "PEOPLE_RANGE");
  if ((n - c.minPeople) % c.step !== 0) throw new CateringError(`${name}: choose people in steps of ${c.step} (from ${c.minPeople}).`, "PEOPLE_STEP");
  return n;
}

// سعر سطر الكاترينج بالدولار: بالفرد = (السعر بعد الخصم + الإضافات) × الأشخاص، بالباكدج = السعر + الإضافات
export function cateringLinePrice(c: Catering, finalUnitUsd: number, extrasUsd: number, people: number): number {
  const unit = finalUnitUsd + extrasUsd;
  const total = c.pricing === "per_person" ? unit * people : unit;
  return Math.round(total * 1e6) / 1e6;
}

// الكمية اللي العميل اختارها (لازم تكون من المعروضة على الباقة دي)
export function pickTier(name: string, c: Catering, tierId: string | undefined) {
  const tier = c.tiers.find((t) => t.id === tierId);
  if (!tier) throw new CateringError(`Please choose one of the sizes of ${name}.`, "TIER_REQUIRED");
  return tier;
}

// الإضافات المختارة: سعرها ثابت للطلب كله (مش × الأشخاص)، والمكرر بيتحسب مرة
export function pickAddons(name: string, c: Catering, ids: string[] | undefined) {
  return [...new Set(ids ?? [])].map((id) => {
    const a = c.addons.find((x) => x.id === id);
    if (!a) throw new CateringError(`An extra of ${name} isn't available anymore. Please choose again.`, "BAD_ADDON");
    return a;
  });
}

export function tierLabel(c: Catering, qty: number): string {
  return `${qty} ${c.unit}`;
}

// سعر الصنف نفسه (menu_items.price): في أسعار الكميات = أقل سعر (للترتيب والعرض "يبدأ من")
export function basePrice(c: Catering, typed: number | undefined): number | undefined {
  return c.pricing === "tiers" ? Math.min(...c.tiers.map((t) => t.price)) : typed;
}

// ميعاد المناسبة بتوقيت البيزنس → لحظة UTC، ولازم يكون بعد دلوقتي بساعات التحضير (أكبر رقم في الطلب)
export function checkEventTime(date: string | undefined, time: string | undefined, tz: string, prepHours: number, now: Date = new Date()): Date {
  if (!date || !time) throw new CateringError("Please choose the date and time of your event.", "EVENT_REQUIRED");
  const d = new Date(`${date}T00:00:00Z`);
  const realDay = !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
  const at = realDay ? zonedDateTimeToUtc(date, time, tz) : null;
  if (!at) throw new CateringError("Please choose a valid event date and time.", "EVENT_REQUIRED");
  if (at.getTime() < now.getTime() + prepHours * 3600_000) {
    throw new CateringError(`We need at least ${prepHours} hours to prepare. Please choose a later time.`, "EVENT_TOO_SOON");
  }
  if (at.getTime() > now.getTime() + 366 * 24 * 3600_000) throw new CateringError("Please choose a date within the next year.", "EVENT_TOO_FAR");
  return at;
}

const TYPE_LABEL: Record<string, string> = { open_buffet: "Open buffet", coffee_break: "Coffee break", plated: "Plated / set menu", boxed: "Boxed meals", live_station: "Catering cart / station" };
export function cateringTypeLabel(c: Catering): string {
  return c.serviceType === "custom" ? c.customType : TYPE_LABEL[c.serviceType];
}

// ميعاد المناسبة مكتوب بتوقيت المحل (مش توقيت جهاز اللي بيشوف): "Dec 20, 2026, 7:00 PM"
export function formatEventLocal(at: Date | string | null | undefined, tz: string): string | null {
  if (!at) return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
