import * as XLSX from "xlsx";
import { normalizePhone, rowsToContacts } from "./contact-book.service";

// جمهور الحملة من أرقام مكتوبة أو ملف: تنضيف + شيل المكرر + شيل اللي لغى الاشتراك + حد أقصى
export const AUDIENCE_LIMITS = { maxRecipients: 20_000, maxTextChars: 400_000, maxFileBase64: 7_000_000 };

export interface AudiencePerson {
  phone: string;
  name: string;
}
export interface ParsedAudience {
  people: AudiencePerson[];
  found: number; // كل اللي اتقرا
  duplicates: number;
  invalid: number;
  invalidSamples: string[];
}

// رقم كامل بكود الدولة: أقل من 10 أرقام غالبًا رقم محلي ناقص الكود، وميتا بترفضه
function fullNumber(raw: unknown): string | null {
  const p = normalizePhone(raw);
  return p && p.length >= 10 ? p : null;
}

class Collector {
  private readonly byPhone = new Map<string, AudiencePerson>();
  found = 0;
  duplicates = 0;
  invalid = 0;
  readonly samples: string[] = [];

  add(rawPhone: string, name: string) {
    this.found++;
    const phone = fullNumber(rawPhone);
    if (!phone) {
      this.invalid++;
      if (this.samples.length < 5) this.samples.push(rawPhone.trim().slice(0, 40));
      return;
    }
    const prev = this.byPhone.get(phone);
    if (prev) {
      this.duplicates++;
      if (!prev.name && name) prev.name = name;
      return;
    }
    this.byPhone.set(phone, { phone, name });
  }

  result(): ParsedAudience {
    return { people: [...this.byPhone.values()], found: this.found, duplicates: this.duplicates, invalid: this.invalid, invalidSamples: this.samples };
  }
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
const latinDigits = (s: string) => s.replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) & 0xf));

// سطر فيه اسم ("سارة 97455551234" أو "97455551234, Sara") = شخص واحد؛ غير كده أرقام مفصولة بفاصلة أو سطر
export function parseTypedNumbers(text: string): ParsedAudience {
  const c = new Collector();
  for (const rawLine of latinDigits(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/\p{L}/u.test(line)) {
      // أطول سلسلة أرقام في السطر هي الرقم، والباقي هو الاسم
      const runs = line.match(/\+?\d[\d\s().-]*\d/g) ?? [];
      const num = runs.sort((a, b) => b.replace(/\D/g, "").length - a.replace(/\D/g, "").length)[0] ?? "";
      const name = line.replace(num, " ").replace(/[,،;:|\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
      c.add(num || line, name);
      continue;
    }
    for (const part of line.split(/[,،;|\t]+/)) if (part.trim()) c.add(part, "");
  }
  return c.result();
}

export function parseAudienceFile(fileBase64: string): ParsedAudience | null {
  let rows: Record<string, unknown>[];
  let grid: unknown[][];
  try {
    const wb = XLSX.read(Buffer.from(fileBase64, "base64"), { type: "buffer" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
    grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
  } catch {
    return null;
  }
  const c = new Collector();
  // ملف من غير عناوين (أول صف رقم): كل صف = رقم + اسم
  const first = grid[0] ?? [];
  if (first.some((cell) => fullNumber(latinDigits(String(cell))))) {
    for (const r of grid) {
      const cells = r.map((x) => latinDigits(String(x ?? "")).trim());
      const at = cells.findIndex((x) => fullNumber(x) && !/\p{L}/u.test(x));
      if (cells.every((x) => !x)) continue;
      c.add(at >= 0 ? cells[at] : cells[0], cells.find((x, i) => i !== at && /\p{L}/u.test(x)) ?? "");
    }
    return c.result();
  }
  if (!rows.length) return c.result();
  // نفس اختيار الأعمدة بتاع دفتر جهات الاتصال (رقم / اسم بالعربي أو الإنجليزي)، صف صف عشان نعدّ المكرر
  for (const row of rows) {
    if (Object.values(row).every((v) => String(v ?? "").trim() === "")) continue;
    const latin = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, latinDigits(String(v ?? ""))]));
    const one = rowsToContacts([latin]).contacts[0];
    c.add(one?.phone ?? String(Object.values(latin)[0] ?? ""), one?.name ?? "");
  }
  return c.result();
}

// القايمة النهائية: من غير اللي كتبوا STOP، ولحد "الحد الأقصى للرسائل"
export function finalAudience(people: AudiencePerson[], optedOut: Set<string>, max?: number | null): { people: AudiencePerson[]; optedOut: number; overLimit: number } {
  const allowed = people.filter((p) => !optedOut.has(p.phone));
  const cap = Math.min(max && max > 0 ? Math.floor(max) : AUDIENCE_LIMITS.maxRecipients, AUDIENCE_LIMITS.maxRecipients);
  return { people: allowed.slice(0, cap), optedOut: people.length - allowed.length, overLimit: Math.max(0, allowed.length - cap) };
}
