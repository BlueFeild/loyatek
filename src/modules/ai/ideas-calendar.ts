// مناسبات قطر / الخليج / مصر حسب التاريخ (منطق بحت). التواريخ الهجرية تقريبية (رؤية الهلال ممكن تغيّرها يوم)
export interface Occasion {
  date: string; // YYYY-MM-DD
  name: string;
  where: "qatar" | "gulf" | "egypt" | "all";
}

const ISLAMIC: Record<number, { ramadan: string; fitr: string; adha: string; hijri: string; mawlid: string }> = {
  2026: { ramadan: "2026-02-18", fitr: "2026-03-20", adha: "2026-05-27", hijri: "2026-06-16", mawlid: "2026-08-25" },
  2027: { ramadan: "2027-02-08", fitr: "2027-03-10", adha: "2027-05-16", hijri: "2027-06-06", mawlid: "2027-08-14" },
  2028: { ramadan: "2028-01-28", fitr: "2028-02-27", adha: "2028-05-05", hijri: "2028-05-25", mawlid: "2028-08-03" },
};
// شم النسيم = الاتنين بعد عيد القيامة الأرثوذكسي
const SHAM_EL_NESSIM: Record<number, string> = { 2026: "2026-04-13", 2027: "2027-05-03", 2028: "2028-04-17" };

const DAY = 86_400_000;
export const toKey = (d: Date) => d.toISOString().slice(0, 10);
const parse = (k: string) => new Date(`${k}T00:00:00Z`);
const addDays = (k: string, n: number) => toKey(new Date(parse(k).getTime() + n * DAY));

// الثلاثاء التاني من فبراير (اليوم الرياضي للدولة) / الجمعة الرابعة من نوفمبر (الجمعة البيضا)
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return toKey(new Date(Date.UTC(year, month, 1 + offset + (n - 1) * 7)));
}

function occasionsOfYear(y: number): Occasion[] {
  const list: Occasion[] = [
    { date: `${y}-01-01`, name: "New Year", where: "all" },
    { date: `${y}-01-07`, name: "Coptic Christmas", where: "egypt" },
    { date: nthWeekday(y, 1, 2, 2), name: "Qatar National Sport Day", where: "qatar" },
    { date: `${y}-02-22`, name: "Saudi Founding Day", where: "gulf" },
    { date: `${y}-02-25`, name: "Kuwait National Day", where: "gulf" },
    { date: `${y}-03-21`, name: "Mother's Day", where: "all" },
    { date: `${y}-07-23`, name: "Egypt Revolution Day", where: "egypt" },
    { date: `${y}-09-23`, name: "Saudi National Day", where: "gulf" },
    { date: `${y}-10-06`, name: "October 6 (Egypt)", where: "egypt" },
    { date: nthWeekday(y, 10, 5, 4), name: "White Friday sales", where: "all" },
    { date: `${y}-12-02`, name: "UAE National Day", where: "gulf" },
    { date: `${y}-12-18`, name: "Qatar National Day", where: "qatar" },
  ];
  const sham = SHAM_EL_NESSIM[y];
  if (sham) list.push({ date: sham, name: "Sham El-Nessim", where: "egypt" });
  const isl = ISLAMIC[y];
  if (isl) {
    list.push({ date: addDays(isl.ramadan, -1), name: "Ramadan starts tomorrow", where: "all" });
    for (let i = 0; i < 29; i++) list.push({ date: addDays(isl.ramadan, i), name: `Ramadan (day ${i + 1})`, where: "all" });
    list.push({ date: addDays(isl.ramadan, 14), name: "Garangao night", where: "gulf" });
    for (let i = 0; i < 3; i++) list.push({ date: addDays(isl.fitr, i), name: `Eid al-Fitr (day ${i + 1})`, where: "all" });
    list.push({ date: addDays(isl.adha, -1), name: "Day of Arafah", where: "all" });
    for (let i = 0; i < 4; i++) list.push({ date: addDays(isl.adha, i), name: `Eid al-Adha (day ${i + 1})`, where: "all" });
    list.push({ date: isl.hijri, name: "Islamic New Year", where: "all" });
    list.push({ date: isl.mawlid, name: "Prophet's Birthday (Mawlid)", where: "all" });
  }
  return list;
}

// تاريخ النهارده بتوقيت الشركة (الافتراضي الدوحة)
export function todayKey(now: Date, timeZone = "Asia/Qatar"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return toKey(now);
  }
}

export interface PlanDay {
  date: string;
  weekday: string;
  occasions: string[];
}

// الأيام اللي هنعمل لها أفكار + المناسبات في كل يوم
export function planDays(startKey: string, days = 7): PlanDay[] {
  const years = new Set<number>();
  for (let i = 0; i < days; i++) years.add(Number(addDays(startKey, i).slice(0, 4)));
  const all = [...years].flatMap(occasionsOfYear);
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(startKey, i);
    return {
      date,
      weekday: new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }),
      occasions: all.filter((o) => o.date === date).map((o) => o.name),
    };
  });
}

// المناسبات الكبيرة اللي جاية (بعد الأسبوع) عشان الأفكار تجهّز لها
export function upcomingOccasions(startKey: string, fromDay: number, toDay: number): Occasion[] {
  const from = addDays(startKey, fromDay);
  const to = addDays(startKey, toDay);
  const y = Number(startKey.slice(0, 4));
  return [y, y + 1]
    .flatMap(occasionsOfYear)
    .filter((o) => o.date >= from && o.date <= to && !/\(day [2-9]|\(day [1-9]\d/.test(o.name))
    .sort((a, b) => a.date.localeCompare(b.date));
}
