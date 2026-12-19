import crypto from "node:crypto";
import { pngFromRgb } from "./png";

// صورة الـ hero العريضة على بطاقة Google Wallet (زي بطاقات الشركات الكبيرة):
// بنرسمها بنفسنا بكسل بكسل (من غير مكتبات رسم) بألوان البطاقة.
// الأختام: دواير مليانة بعلامة ✓ والفاضية حلقة، وآخر خانة شكل هدية.
// النقاط/الكاش باك: شريط تقدّم للمستوى التالي.
export const HERO_W = 1032;
export const HERO_H = 336;
const SS = 1.2; // عرض حافة التنعيم بالبكسل

export type HeroInput = {
  bg: string; // لون البطاقة
  accent: string; // لون الأختام / الشريط
  engine: string; // stamp | points | tier | cashback
  balance: number;
  stampCount: number;
  rewardReady: boolean;
  progress: number | null; // 0..1 للنقاط (null = شريط ممتلئ)
};

type RGB = [number, number, number];

function hexRgb(hex: string, fallback: RGB): RGB {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : fallback;
}
const lum = ([r, g, b]: RGB) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

class Canvas {
  data: Float32Array;
  constructor(public w: number, public h: number) {
    this.data = new Float32Array(w * h * 3);
  }
  // يرسم شكل معرّف بدالة مسافة (سالب = جوه) داخل مستطيل حدود
  shape(x0: number, y0: number, x1: number, y1: number, sdf: (x: number, y: number) => number, color: RGB, alpha = 1) {
    const xa = Math.max(0, Math.floor(x0 - 2)), xb = Math.min(this.w - 1, Math.ceil(x1 + 2));
    const ya = Math.max(0, Math.floor(y0 - 2)), yb = Math.min(this.h - 1, Math.ceil(y1 + 2));
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        const d = sdf(x + 0.5, y + 0.5);
        const cov = Math.max(0, Math.min(1, 0.5 - d / SS)) * alpha;
        if (cov <= 0) continue;
        const i = (y * this.w + x) * 3;
        this.data[i] += (color[0] - this.data[i]) * cov;
        this.data[i + 1] += (color[1] - this.data[i + 1]) * cov;
        this.data[i + 2] += (color[2] - this.data[i + 2]) * cov;
      }
    }
  }
  png(): Buffer {
    const rgb = Buffer.alloc(this.w * this.h * 3);
    for (let i = 0; i < rgb.length; i++) rgb[i] = Math.max(0, Math.min(255, Math.round(this.data[i])));
    return pngFromRgb(rgb, this.w, this.h);
  }
}

const circle = (cx: number, cy: number, r: number) => (x: number, y: number) => Math.hypot(x - cx, y - cy) - r;
const ring = (cx: number, cy: number, r: number, t: number) => (x: number, y: number) => Math.abs(Math.hypot(x - cx, y - cy) - r) - t / 2;
function rrect(cx: number, cy: number, hw: number, hh: number, r: number) {
  return (x: number, y: number) => {
    const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
}
function segment(ax: number, ay: number, bx: number, by: number, t: number) {
  return (x: number, y: number) => {
    const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay;
    const h = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - dx * h, py - dy * h) - t / 2;
  };
}

function drawGift(c: Canvas, cx: number, cy: number, r: number, color: RGB, alpha: number) {
  const s = r * 0.55;
  c.shape(cx - s, cy - s * 0.5, cx + s, cy + s, rrect(cx, cy + s * 0.25, s, s * 0.75, s * 0.15), color, alpha); // العلبة
  c.shape(cx - s * 1.1, cy - s * 0.75, cx + s * 1.1, cy - s * 0.25, rrect(cx, cy - s * 0.5, s * 1.1, s * 0.25, s * 0.1), color, alpha); // الغطا
  c.shape(cx - s * 0.6, cy - s * 1.25, cx + s * 0.6, cy - s * 0.6, ring(cx - s * 0.32, cy - s * 0.95, s * 0.28, s * 0.16), color, alpha); // الفيونكة
  c.shape(cx - s * 0.6, cy - s * 1.25, cx + s * 0.6, cy - s * 0.6, ring(cx + s * 0.32, cy - s * 0.95, s * 0.28, s * 0.16), color, alpha);
}

export function renderHeroPng(input: HeroInput): Buffer {
  const W = HERO_W, H = HERO_H;
  const c = new Canvas(W, H);
  const bg = hexRgb(input.bg, [15, 23, 42]);
  let accent = hexRgb(input.accent, [56, 189, 248]);
  const dark = lum(bg) < 0.55;
  const ink: RGB = dark ? [255, 255, 255] : [15, 23, 42];
  // لو لون الختم قريب جدًا من الخلفية نستخدم لون النص عشان يبان
  if (Math.abs(lum(accent) - lum(bg)) < 0.18) accent = ink;
  const onAccent: RGB = lum(accent) > 0.6 ? [15, 23, 42] : [255, 255, 255];

  // خلفية بتدرّج خفيف + دايرة لامعة في الركن (نفس روح بطاقة الاستوديو)
  const top = mix(bg, [255, 255, 255], dark ? 0.08 : 0.14);
  const bottom = mix(bg, [0, 0, 0], dark ? 0.18 : 0.06);
  for (let y = 0; y < H; y++) {
    const col = mix(top, bottom, y / (H - 1));
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      c.data[i] = col[0]; c.data[i + 1] = col[1]; c.data[i + 2] = col[2];
    }
  }
  c.shape(W - 260, -200, W + 200, 260, circle(W - 30, 30, 230), accent, 0.14);
  c.shape(-120, H - 140, 240, H + 120, circle(40, H + 20, 160), ink, 0.05);

  if (input.engine === "stamp") {
    const total = Math.max(1, Math.min(30, Math.round(input.stampCount) || 1));
    const filled = input.rewardReady ? total : Math.max(0, Math.min(total, Math.round(input.balance)));
    const rows = total > 10 ? (total > 20 ? 3 : 2) : 1;
    const perRow = Math.ceil(total / rows);
    const padX = 70, padY = rows === 1 ? 0 : 40;
    const cellW = (W - padX * 2) / perRow;
    const cellH = (H - padY * 2) / rows;
    const r = Math.min(cellW * 0.38, cellH * 0.36, 62);
    for (let k = 0; k < total; k++) {
      const row = Math.floor(k / perRow), col = k % perRow;
      const inRow = Math.min(perRow, total - row * perRow);
      const offset = (perRow - inRow) * cellW / 2; // نوسّط الصف الأخير
      const cx = padX + offset + cellW * (col + 0.5);
      const cy = (rows === 1 ? H / 2 : padY + cellH * (row + 0.5));
      const isGift = k === total - 1;
      const box = [cx - r - 4, cy - r - 4, cx + r + 4, cy + r + 4] as const;
      if (k < filled) {
        c.shape(...box, circle(cx, cy, r), accent);
        if (isGift) drawGift(c, cx, cy, r, onAccent, 1);
        else {
          const t = Math.max(4, r * 0.16);
          c.shape(...box, segment(cx - r * 0.42, cy + r * 0.02, cx - r * 0.12, cy + r * 0.32, t), onAccent);
          c.shape(...box, segment(cx - r * 0.12, cy + r * 0.32, cx + r * 0.45, cy - r * 0.3, t), onAccent);
        }
      } else {
        c.shape(...box, circle(cx, cy, r), ink, 0.06);
        c.shape(...box, ring(cx, cy, r - 2, Math.max(3, r * 0.07)), ink, 0.38);
        if (isGift) drawGift(c, cx, cy, r, ink, 0.5);
      }
    }
  } else {
    // شريط تقدّم: المستوى الحالي ← التالي
    const p = input.progress == null ? 1 : Math.max(0, Math.min(1, input.progress));
    const x0 = 90, x1 = W - 90, cy = H / 2 + 10, hh = 26;
    c.shape(x0, cy - hh, x1, cy + hh, rrect((x0 + x1) / 2, cy, (x1 - x0) / 2, hh, hh), ink, 0.14);
    if (p > 0) {
      const fx = x0 + Math.max(hh * 2, (x1 - x0) * p);
      c.shape(x0, cy - hh, fx, cy + hh, rrect((x0 + fx) / 2, cy, (fx - x0) / 2, hh, hh), accent);
    }
    // علامات تقسيم صغيرة فوق الشريط
    for (let k = 0; k <= 4; k++) {
      const x = x0 + ((x1 - x0) * k) / 4;
      c.shape(x - 6, cy - hh - 40, x + 6, cy - hh - 20, circle(x, cy - hh - 30, 6), ink, (x0 + (x1 - x0) * p) >= x - 1 ? 0.7 : 0.25);
    }
    drawGift(c, x1 + 0, cy - hh - 78, 40, p >= 1 ? accent : ink, p >= 1 ? 1 : 0.45);
  }
  return c.png();
}

// بصمة المحتوى - للـ ETag ولـ ?v= عشان Google يجيب الصورة الجديدة لما الرصيد يتغيّر
export function heroVersion(input: HeroInput) {
  return crypto.createHash("sha1").update(JSON.stringify(input)).digest("hex").slice(0, 12);
}
