// مواعيد استقبال الطلبات + إيقاف مؤقت + "خلص النهارده" للصنف - 2026-12-01
// openingHours = {"0".."6": {open:"09:00", close:"23:00"} | null} (0 = الأحد). null للمنيو كله = مفتوح دايمًا (القديم).
// يوم مش موجود = مفتوح طول اليوم، يوم null = مقفول. close <= open = بيقفل بعد نص الليل.
import { z } from "zod";
import { isValidTimeZone, utcToZonedParts, zonedDateTimeToUtc } from "../../utils/timezone";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00");
const dayHours = z.object({ open: hhmm, close: hhmm }).nullable();
export const openingHoursSchema = z.record(z.enum(["0", "1", "2", "3", "4", "5", "6"]), dayHours);
export type OpeningHours = z.infer<typeof openingHoursSchema>;

export const DEFAULT_MENU_TZ = "Asia/Qatar";
export function menuTimezone(tz: string | null | undefined, fallback?: string | null) {
  if (tz && isValidTimeZone(tz)) return tz;
  if (fallback && isValidTimeZone(fallback)) return fallback;
  return DEFAULT_MENU_TZ;
}

export function readOpeningHours(raw: unknown): OpeningHours | null {
  if (!raw || typeof raw !== "object") return null;
  const p = openingHoursSchema.safeParse(raw);
  return p.success ? p.data : null;
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// اليوم (0 = الأحد) + الدقيقة بتوقيت المحل
export function localNow(tz: string, now: Date) {
  const { date, time } = utcToZonedParts(now, tz);
  const [y, m, d] = date.split("-").map(Number);
  return { date, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), minute: toMin(time) };
}

function dayRange(hours: OpeningHours, weekday: number): { open: number; close: number } | null | "all" {
  const k = String(weekday) as keyof OpeningHours;
  if (!(k in hours)) return "all";
  const h = hours[k];
  if (!h) return null;
  return { open: toMin(h.open), close: toMin(h.close) };
}

export interface OpenState {
  open: boolean;
  reason: "closed" | "paused" | null;
  // وقف مؤقت: لحد إمتى
  pausedUntil: string | null;
  // أول ميعاد فتح جاي: اليوم (0-6) + الوقت + بعد كام يوم (0 = النهارده)
  opensAt: { day: number; time: string; inDays: number } | null;
}

export function isOpenAt(hours: OpeningHours | null, weekday: number, minute: number): boolean {
  if (!hours) return true;
  const today = dayRange(hours, weekday);
  if (today === "all") return true;
  if (today) {
    const overnight = today.close <= today.open;
    if (today.open === today.close) return true; // 24 ساعة
    if (overnight ? minute >= today.open : minute >= today.open && minute < today.close) return true;
  }
  // الليلة اللي فاتت كانت لسه مفتوحة بعد نص الليل
  const y = dayRange(hours, (weekday + 6) % 7);
  if (y && y !== "all" && y.close < y.open && minute < y.close) return true;
  return false;
}

function nextOpening(hours: OpeningHours, weekday: number, minute: number): OpenState["opensAt"] {
  for (let d = 0; d <= 7; d += 1) {
    const day = (weekday + d) % 7;
    const r = dayRange(hours, day);
    if (r === null) continue;
    if (r === "all") return d === 0 ? null : { day, time: "00:00", inDays: d };
    if (d === 0 && r.open <= minute) continue;
    const time = `${String(Math.floor(r.open / 60)).padStart(2, "0")}:${String(r.open % 60).padStart(2, "0")}`;
    return { day, time, inDays: d };
  }
  return null;
}

export function menuOpenState(input: { hours: unknown; pausedUntil: Date | null; tz: string }, now: Date = new Date()): OpenState {
  const hours = readOpeningHours(input.hours);
  const { weekday, minute } = localNow(input.tz, now);
  if (!isOpenAt(hours, weekday, minute)) {
    return { open: false, reason: "closed", pausedUntil: null, opensAt: hours ? nextOpening(hours, weekday, minute) : null };
  }
  if (input.pausedUntil && input.pausedUntil.getTime() > now.getTime()) {
    return { open: false, reason: "paused", pausedUntil: input.pausedUntil.toISOString(), opensAt: null };
  }
  return { open: true, reason: null, pausedUntil: null, opensAt: null };
}

// "خلص النهارده": لحد الساعة 4 الفجر اليوم اللي بعده بتوقيت المحل (يغطي المحلات اللي بتقفل بعد نص الليل)
export function endOfBusinessDay(tz: string, now: Date = new Date()): Date {
  const { date, minute } = localNow(tz, now);
  const [y, m, d] = date.split("-").map(Number);
  // قبل 4 الفجر = لسه "يوم امبارح" → لحد 4 النهارده
  const base = new Date(Date.UTC(y, m - 1, d + (minute < 240 ? 0 : 1)));
  const key = base.toISOString().slice(0, 10);
  return zonedDateTimeToUtc(key, "04:00", tz) ?? new Date(now.getTime() + 24 * 3600_000);
}

export function isSoldOut(item: { soldOut?: boolean | null; soldOutUntil?: Date | string | null }, now: Date = new Date()): boolean {
  if (!item.soldOut) return false;
  if (!item.soldOutUntil) return true;
  return new Date(item.soldOutUntil).getTime() > now.getTime();
}
