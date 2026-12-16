// مواعيد معاينة العقارات (2026-12-01) - منطق خالص بيتختبر لوحده
// viewingHours = {"0".."6": {open, close} | null} (0 = الأحد)، يوم null أو مش موجود = مفيش معاينات
import { z } from "zod";
import { openingHoursSchema, localNow, menuTimezone, type OpeningHours } from "../catalog/menu-hours";

export const VIEWING_STATUSES = ["REQUESTED", "CONFIRMED", "DONE", "CANCELLED", "NO_SHOW"] as const;
export const ACTIVE_VIEWING = ["REQUESTED", "CONFIRMED"] as const;
export const VIEWING_DAYS_AHEAD = 14;
export const SLOT_CHOICES = [15, 30, 45, 60, 90] as const;

// الافتراضي: السبت-الخميس 10 الصبح - 6 المغرب، الجمعة لأ
export const DEFAULT_VIEWING_HOURS: OpeningHours = {
  "0": { open: "10:00", close: "18:00" },
  "1": { open: "10:00", close: "18:00" },
  "2": { open: "10:00", close: "18:00" },
  "3": { open: "10:00", close: "18:00" },
  "4": { open: "10:00", close: "18:00" },
  "5": null,
  "6": { open: "10:00", close: "18:00" },
};

export const viewingHoursSchema = openingHoursSchema;
export const viewingTimezone = (tz: string | null | undefined) => menuTimezone(tz);

export function readViewingHours(raw: unknown): OpeningHours {
  const p = openingHoursSchema.safeParse(raw);
  return p.success && raw ? p.data : DEFAULT_VIEWING_HOURS;
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function addDays(dateKey: string, n: number) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function weekdayOf(dateKey: string) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// كل الأوقات في اليوم ده (من غير اللي فات ولا المحجوز). lead = أقل مدة قبل الميعاد (دقايق)
export function slotsForDay(opts: { hours: OpeningHours; slotMin: number; date: string; today: string; nowMinute: number; taken: Set<string>; leadMin?: number }): string[] {
  const h = opts.hours[String(weekdayOf(opts.date)) as keyof OpeningHours];
  if (!h) return [];
  const open = toMin(h.open);
  const close = toMin(h.close);
  if (close <= open) return [];
  const step = Math.max(15, Math.min(180, opts.slotMin || 30));
  const out: string[] = [];
  for (let m = open; m + step <= close; m += step) {
    if (opts.date === opts.today && m < opts.nowMinute + (opts.leadMin ?? 60)) continue;
    const t = toTime(m);
    if (!opts.taken.has(t)) out.push(t);
  }
  return out;
}

// الأيام الجاية (النهارده + 13) مع أوقاتها الفاضية
export function viewingCalendar(opts: { hours: OpeningHours; slotMin: number; tz: string; now: Date; takenByDay: Map<string, Set<string>>; days?: number }) {
  const local = localNow(opts.tz, opts.now);
  const out: { date: string; times: string[] }[] = [];
  for (let i = 0; i < (opts.days ?? VIEWING_DAYS_AHEAD); i++) {
    const date = addDays(local.date, i);
    out.push({ date, times: slotsForDay({ hours: opts.hours, slotMin: opts.slotMin, date, today: local.date, nowMinute: local.minute, taken: opts.takenByDay.get(date) ?? new Set() }) });
  }
  return out;
}

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day");
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time");
const phone = z
  .string()
  .max(30)
  .transform((v) => v.replace(/[^\d+]/g, ""))
  .refine((v) => /^\+?\d{7,15}$/.test(v), "Please write a valid phone number");

export const publicViewingSchema = z
  .object({
    name: z.string().trim().min(2, "Please write your name").max(100),
    phone,
    email: z.string().trim().max(160).email("Please write a valid email").nullable().optional().or(z.literal("").transform(() => null)),
    date: dateKey,
    time: hhmm,
    message: z.string().trim().max(1000).nullable().optional(),
    website: z.string().max(200).optional(),
    // توكن تأكيد رقم الواتساب (لو التاجر طالبه على صفحة العقارات)
    waLoginToken: z.string().max(2000).optional(),
  })
  .strict();

export const agentViewingSchema = z
  .object({
    listingId: z.string().uuid(),
    inquiryId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(2, "Please write the name").max(100),
    phone,
    date: dateKey,
    time: hhmm,
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export const viewingPatchSchema = z
  .object({
    status: z.enum(VIEWING_STATUSES).optional(),
    date: dateKey.optional(),
    time: hhmm.optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

// "الأحد 7 ديسمبر · 10:30"
export function viewingWhen(date: string, time: string, lang: "en" | "ar") {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
  return { day, time };
}
