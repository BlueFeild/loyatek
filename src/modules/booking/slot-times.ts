import { dayRange, type OpeningSettings } from "./opening-hours";

// مواعيد بالدقيقة (2026-11-30، قرار هبة): مدة الحجز = مدة الخدمات اللي العميل اختارها، والمواعيد
// بتظهر كل slotDurationMin دقيقة (30 → 9:00، 9:30، 10:00…). الحجز القديم من غير مدة = ساعة كاملة.
// bufferMin مش مستخدم هنا عن قصد: قيمته الافتراضية 15 كانت هتقفل ساعات عند الشركات القديمة.

export interface SlotSettings extends OpeningSettings {
  slotDurationMin: number;
  services?: string[];
  serviceDetails?: unknown;
}

export interface TakenRange {
  start: number; // دقيقة من أول اليوم
  end: number;
}

export interface SlotTime {
  hour: number;
  minute: number;
  time: string; // "09:30"
  available: boolean;
}

export const LEGACY_DURATION_MIN = 60;
export const MAX_BOOKING_MINUTES = 8 * 60;

export function pad2(n: number) {
  return String(n).padStart(2, "0");
}

export function timeLabel(hour: number, minute = 0) {
  return `${pad2(hour)}:${pad2(minute)}`;
}

// المواعيد بتظهر كل كام دقيقة (من 15 لـ 60)
export function slotStepMin(settings: { slotDurationMin: number }) {
  const v = Math.round(Number(settings.slotDurationMin) || 60);
  return Math.min(60, Math.max(15, v));
}

function detailMinutes(details: unknown, name: string): number | null {
  if (!details || typeof details !== "object") return null;
  const d = (details as Record<string, { durationMin?: unknown } | undefined>)[name];
  const m = Number(d?.durationMin);
  return Number.isFinite(m) && m >= 5 ? Math.round(m) : null;
}

// مدة الحجز: مجموع مدد الخدمات اللي اتختارت. خدمة من غير مدة = طول الموعد العادي.
// مفيش ولا خدمة ليها مدة (الشركات القديمة) = طول الموعد العادي مرة واحدة زي الأول.
export function bookingDurationMin(settings: SlotSettings, picked: string[] | undefined) {
  const base = Math.max(5, Math.round(Number(settings.slotDurationMin) || LEGACY_DURATION_MIN));
  const names = (picked ?? []).filter((n) => (settings.services ?? []).includes(n));
  const explicit = names.map((n) => detailMinutes(settings.serviceDetails, n));
  if (!names.length || explicit.every((m) => m === null)) return Math.min(MAX_BOOKING_MINUTES, base);
  const sum = explicit.reduce<number>((n, m) => n + (m ?? base), 0);
  return Math.min(MAX_BOOKING_MINUTES, Math.max(5, sum));
}

export function bookingRange(b: { hour: number; minute?: number | null; durationMin?: number | null }): TakenRange {
  const start = b.hour * 60 + (b.minute ?? 0);
  return { start, end: start + (b.durationMin && b.durationMin > 0 ? b.durationMin : LEGACY_DURATION_MIN) };
}

export function overlaps(a: TakenRange, b: TakenRange) {
  return a.start < b.end && b.start < a.end;
}

// كل بدايات المواعيد في اليوم ده + هل كل واحد فاضي لمدة الحجز دي كلها.
// nowMinute = الدقيقة الحالية بتوقيت البيزنس لو اليوم ده هو النهارده (المواعيد اللي فاتت مقفولة)
export function slotTimes(settings: SlotSettings, dateKey: string, taken: TakenRange[], durationMin: number, nowMinute: number | null = null): SlotTime[] {
  const range = dayRange(settings, dateKey);
  if (!range) return [];
  const step = slotStepMin(settings);
  const open = range.open * 60;
  const close = range.close * 60;
  const blocked: TakenRange[] = [...taken, ...settings.disabledHours.map((h) => ({ start: h * 60, end: h * 60 + 60 }))];
  const out: SlotTime[] = [];
  for (let s = open; s < close; s += step) {
    const hour = Math.floor(s / 60);
    // بداية جوه الاستراحة مابتظهرش خالص (زي الأول)
    if (settings.disabledHours.includes(hour)) continue;
    const mine = { start: s, end: s + durationMin };
    const available = mine.end <= close && !blocked.some((b) => overlaps(mine, b)) && (nowMinute === null || s > nowMinute);
    out.push({ hour, minute: s % 60, time: timeLabel(hour, s % 60), available });
  }
  return out;
}

// هل البداية دي واحدة من المواعيد اللي بتظهر (للحماية: الصفحة العامة مابتقبلش 3:17 الفجر)
// durationMin = مدة الزيارة: لازم تخلص قبل القفل وماتعديش على الاستراحة (PRD-R-03)
export function isOfferedStart(settings: SlotSettings, dateKey: string, hour: number, minute: number, durationMin = 0) {
  const range = dayRange(settings, dateKey);
  if (!range) return false;
  const s = hour * 60 + minute;
  if (s < range.open * 60 || s >= range.close * 60 || settings.disabledHours.includes(hour)) return false;
  const mine = { start: s, end: s + durationMin };
  if (mine.end > range.close * 60 || settings.disabledHours.some((h) => overlaps(mine, { start: h * 60, end: h * 60 + 60 }))) return false;
  return (s - range.open * 60) % slotStepMin(settings) === 0;
}

// الدقيقة الحالية من أول اليوم بتوقيت البيزنس (9:30 الصبح = 570)
export function nowMinuteInTimezone(timezone: string | null | undefined, now: Date = new Date()) {
  let tz = timezone || "Asia/Qatar";
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); } catch { tz = "Asia/Qatar"; }
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
  return (get("hour") % 24) * 60 + get("minute");
}
