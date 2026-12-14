import { latinDigits } from "./sms-otp.logic";
import { normalizePhone, SMS_PASTE_MAX, type Recipient } from "./sms-text";

// منظّم الأرقام: نص ملخبط (أسماء، شرط، مسافات، أرقام عربية) → أرقام دولية نضيفة
// طول الرقم المحلي لكل دولة (من غير الصفر) - الدولة اللي مش هنا بتتقبل 7-12 رقم
const NATIONAL: Record<string, number[]> = { "974": [8], "966": [9], "971": [8, 9], "20": [10], "965": [8], "973": [8], "968": [8], "962": [8, 9], "961": [7, 8], "964": [10], "212": [9], "213": [9], "216": [8] };
const MARKS = /[‎‏‪-‮⁦-⁩]/g;

function fits(dial: string, national: string) {
  const n = NATIONAL[dial];
  return n ? n.includes(national.length) : national.length >= 7 && national.length <= 12;
}

export function toInternational(raw: string, dial: string): string | null {
  const s = latinDigits(raw).replace(MARKS, "").replace(/[\s\-().]/g, "");
  if (!/^\+?\d+$/.test(s)) return null;
  if (s.startsWith("+") || s.startsWith("00")) {
    const intl = normalizePhone(s);
    if (!intl) return null;
    const known = Object.keys(NATIONAL).find((d) => intl.startsWith(d));
    return known && !fits(known, intl.slice(known.length)) ? null : intl;
  }
  const local = s.replace(/^0/, "");
  if (fits(dial, local) && !local.startsWith("0") && NATIONAL[dial]) return normalizePhone(dial + local);
  // كود دولة مكتوب من غير +  (974.... / 966....)
  for (const d of [dial, ...Object.keys(NATIONAL)]) {
    if (s.startsWith(d) && fits(d, s.slice(d.length))) return normalizePhone(s);
  }
  return fits(dial, local) && !local.startsWith("0") ? normalizePhone(dial + local) : null;
}

export interface OrganizedNumbers {
  contacts: Recipient[];
  invalid: { line: number; text: string }[];
  invalidCount: number;
  duplicates: number;
  tooMany: boolean;
}

const PHONE_IN_TEXT = /\+?\d[\d\s\-().]{4,}\d/;

export function organizeNumbers(text: string, dial: string, max = SMS_PASTE_MAX): OrganizedNumbers {
  const out: OrganizedNumbers = { contacts: [], invalid: [], invalidCount: 0, duplicates: 0, tooMany: false };
  const seen = new Map<string, Recipient>();
  const add = (phone: string, name: string) => {
    const old = seen.get(phone);
    if (old) {
      out.duplicates++;
      if (!old.name && name) old.name = name;
      return;
    }
    if (out.contacts.length >= max) {
      out.tooMany = true;
      return;
    }
    const c = { phone, name };
    seen.set(phone, c);
    out.contacts.push(c);
  };
  latinDigits(String(text ?? ""))
    .replace(MARKS, "")
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const phones: string[] = [];
      const names: string[] = [];
      let bad = 0;
      for (const piece of line.split(/[,،;؛|\t]/)) {
        const m = piece.match(PHONE_IN_TEXT);
        const name = (m ? piece.replace(m[0], " ") : piece).replace(/^[\s\-–:."']+|[\s\-–:."']+$/g, "").replace(/\s+/g, " ");
        if (name && /\p{L}/u.test(name)) names.push(name);
        if (!m) continue;
        const one = toInternational(m[0], dial);
        if (one) {
          phones.push(one);
          continue;
        }
        // كذا رقم في نفس السطر بمسافات
        const parts = m[0].trim().split(/\s+/);
        const many = parts.map((x) => toInternational(x, dial)).filter((x): x is string => !!x);
        if (many.length > 1) {
          phones.push(...many);
          bad += parts.length - many.length;
        } else bad++;
      }
      // عنوان ملف CSV (phone,name) مش رقم غلط
      if (!phones.length && !bad && i === 0 && /phone|mobile|number|رقم|جوال/i.test(line)) return;
      if (!phones.length || bad) {
        out.invalidCount += Math.max(1, bad);
        if (out.invalid.length < 50) out.invalid.push({ line: i + 1, text: line.slice(0, 60) });
      }
      const name = names.join(" ").slice(0, 80);
      for (const p of phones) add(p, phones.length === 1 ? name : "");
    });
  return out;
}
