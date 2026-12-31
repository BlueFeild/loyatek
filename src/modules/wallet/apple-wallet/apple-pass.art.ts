// رسم الصورة العريضة (strip) والشعار على كارت Apple Wallet عشان يبقى زي معاينة الاستوديو:
// العنوان، الرصيد الكبير، الأختام، المكافأة والمزايا. Apple بتسمح بصف واحد بس من الحقول، فالباقي بيترسم هنا.
// دالة نقية: SVG → PNG بخطوط مرفقة مع المشروع (عربي + رموز)، من غير أي طلب للإنترنت.
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { EMOJI_ART } from "./emoji-art";

export const STRIP_W = 375;
export const STRIP_H = 144;
const PAD = 16;

const pkgDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`));
let fonts: string[] | null = null;
function fontFiles() {
  fonts ??= [
    path.join(pkgDir("@expo-google-fonts/cairo"), "600SemiBold", "Cairo_600SemiBold.ttf"),
    path.join(pkgDir("@expo-google-fonts/cairo"), "800ExtraBold", "Cairo_800ExtraBold.ttf"),
    path.join(pkgDir("@expo-google-fonts/noto-emoji"), "700Bold", "NotoEmoji_700Bold.ttf"),
    path.join(pkgDir("@expo-google-fonts/noto-sans-symbols-2"), "400Regular", "NotoSansSymbols2_400Regular.ttf"),
  ];
  return fonts;
}
const resvg = (svg: string, width?: number) =>
  new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fontFiles(), defaultFontFamily: "Cairo" }, ...(width ? { fitTo: { mode: "width" as const, value: width } } : {}) });

const esc = (s: string) => s.replace(/[\u0000-\u001f\ufe0e\ufe0f]/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const isRtl = (s: string) => /^[^A-Za-z\u0590-\u08ff]*[\u0590-\u08ff]/.test(s);
const svgOpen = (w: number, h: number) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;

function textWidth(text: string, size: number, weight: number) {
  if (!text.trim()) return 0;
  const box = resvg(`${svgOpen(2000, 100)}<text x="500" y="60" font-family="Cairo" font-size="${size}" font-weight="${weight}">${esc(bidi(text))}</text></svg>`).getBBox();
  return box?.width ?? 0;
}
// النص العربي اللي فيه أرقام أو إنجليزي لازم يتقري من اليمين
const bidi = (t: string) => (isRtl(t) ? `\u202b${t}\u202c` : t);

function wrap(text: string, size: number, weight: number, max: number, lines: number) {
  const out: string[] = [];
  let line = "";
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (textWidth(next, size, weight) <= max || !line) { line = next; continue; }
    if (out.length === lines - 1) { out.push(`${line}…`); return out; }
    out.push(line);
    line = words[i];
  }
  if (line) out.push(line);
  return out;
}

const fit = (text: string, size: number, weight: number, max: number) => {
  let t = text.trim();
  if (textWidth(t, size, weight) <= max) return [t];
  while (t.length > 1 && textWidth(`${t}…`, size, weight) > max) t = t.slice(0, -1);
  return [`${t.trimEnd()}…`];
};

// المزايا ليها مكان جنب "المستوى التالي" تحت الصورة؟ (Apple بتقص الطويل)
export const benefitsFitRow = (text: string) => textWidth(text, 15, 600) <= 215;

export type StampArt = { kind: "glyph"; glyph: string } | { kind: "image"; dataUrl: string };
export type IconMode = "badge" | "watermark" | "corner";
export type ArtSize = "s" | "m" | "l";
export type StripInput = {
  rtl: boolean;
  ink: string;
  accent: string;
  serviceTitle: string;
  balance: string;
  unit: string;
  stamps: { total: number; filled: number; icons: StampArt[] } | null;
  gift: string | null; // سطر المكافأة (للأختام أو لما تكون جاهزة)
  member: { label: string; text: string };
  level: { label: string; text: string } | null;
  benefits: { label: string; text: string } | null; // بس لو النص أطول من مكانه تحت الصورة
  titleIcon?: string | null; // الأيقونة الصغيرة قبل العنوان
  icon: (StampArt & { mode: IconMode; size: ArtSize }) | null; // أيقونة الاستوديو
};

const okImage = (u: string | null | undefined): u is string => !!u && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(u);

// ملونة زي ما التاجر شايفها وهو بيختار. ★ و♛ و✓ رموز بلون الكتابة
function glyphArt(g: string, cx: number, cy: number, d: number, ink: string) {
  const key = g.replace(/\ufe0f/g, "");
  const colored = EMOJI_ART[key];
  if (colored) { const w = d * 1.12; return `<g transform="translate(${cx - w / 2} ${cy - w / 2}) scale(${w / 128})">${colored}</g>`; }
  return `<text x="${cx}" y="${cy + d * 0.36}" text-anchor="middle" font-family="Cairo" font-weight="800" font-size="${d}" fill="${ink}">${esc(g)}</text>`;
}

function art(a: StampArt, cx: number, cy: number, d: number, ink: string, id: string) {
  if (a.kind === "image") {
    if (!okImage(a.dataUrl)) return "";
    return `<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${d / 2}"/></clipPath><image clip-path="url(#${id})" x="${cx - d / 2}" y="${cy - d / 2}" width="${d}" height="${d}" preserveAspectRatio="xMidYMid slice" xlink:href="${a.dataUrl}"/>`;
  }
  return glyphArt(a.glyph, cx, cy, d, ink);
}
const check = (cx: number, cy: number, r: number, ink: string) =>
  `<path d="M${cx - r * 0.4} ${cy + r * 0.02}L${cx - r * 0.1} ${cy + r * 0.32}L${cx + r * 0.42} ${cy - r * 0.3}" fill="none" stroke="${ink}" stroke-width="${Math.max(1.8, r * 0.17)}" stroke-linecap="round" stroke-linejoin="round"/>`;
const giftBox = (cx: number, cy: number, r: number, ink: string) => {
  const s = r * 0.42;
  return `<g fill="none" stroke="${ink}" stroke-width="${Math.max(1.3, r * 0.1)}" stroke-linejoin="round"><rect x="${cx - s}" y="${cy - s * 0.1}" width="${s * 2}" height="${s * 1.15}"/><rect x="${cx - s * 1.2}" y="${cy - s * 0.65}" width="${s * 2.4}" height="${s * 0.55}"/><path d="M${cx} ${cy - s * 0.65}V${cy + s * 1.05}M${cx} ${cy - s * 0.65}C${cx - s * 1.3} ${cy - s * 1.7} ${cx - s * 0.2} ${cy - s * 1.8} ${cx} ${cy - s * 0.65}C${cx + s * 0.2} ${cy - s * 1.8} ${cx + s * 1.3} ${cy - s * 1.7} ${cx} ${cy - s * 0.65}"/></g>`;
};

export function stripSvg(i: StripInput): string {
  const { ink, accent, rtl } = i;
  const start = rtl ? STRIP_W - PAD : PAD;
  const anchor = rtl ? "end" : "start";
  const full = STRIP_W - PAD * 2;
  const dense = !!i.stamps;
  const parts: { h: number; draw: (y: number) => string }[] = [];
  let stampsAt = -1; // مكان صف الأختام بين الأجزاء
  const text = (t: string, y: number, size: number, weight: number, opacity = 1, x = start) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Cairo" font-size="${size}" font-weight="${weight}" fill="${ink}" fill-opacity="${opacity}">${esc(bidi(t))}</text>`;
  // مقاس الأيقونة (نص القطر): مع الأختام المساحة أقل
  const iconR = !i.icon || i.icon.mode === "watermark" ? 0 : (i.icon.mode === "corner" ? { s: 13, m: 18, l: 23 } : dense ? { s: 17, m: 21, l: 25 } : { s: 20, m: 26, l: 31 })[i.icon.size];
  const iconRoom = iconR ? iconR * 2 + 12 : 0;

  if (i.serviceTitle) {
    const size = dense ? 10.5 : 13, h = dense ? 18 : 24;
    const lead = i.titleIcon ? size * 1.5 : 0;
    const [title] = fit(i.serviceTitle, size, 800, full - iconRoom - 24 - lead);
    const w = textWidth(title, size, 800) + 24 + lead;
    const x = rtl ? start - w : start;
    const mid = x + w / 2 + (rtl ? -lead : lead) / 2;
    parts.push({ h, draw: (y) => `<rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="${(h - 1) / 2}" fill="${accent}" fill-opacity="0.24" stroke="${accent}" stroke-opacity="0.6"/><text x="${mid}" y="${y + h / 2 + size * 0.36}" text-anchor="middle" font-family="Cairo" font-size="${size}" font-weight="800" fill="${ink}">${esc(bidi(title))}</text>${i.titleIcon ? glyphArt(i.titleIcon, rtl ? x + w - 12 - size * 0.5 : x + 12 + size * 0.5, y + h / 2, size, ink) : ""}` });
  }
  {
    let size = dense ? 24 : 34;
    const unitSize = dense ? 13 : 15, unitW = textWidth(i.unit, unitSize, 800);
    while (size > 16 && textWidth(i.balance, size, 800) + 8 + unitW > full - iconRoom) size -= 2;
    const w = textWidth(i.balance, size, 800);
    parts.push({ h: size * 0.78, draw: (y) => text(i.balance, y + size * 0.76, size, 800) + text(i.unit, y + size * 0.76, unitSize, 800, 0.85, rtl ? start - w - 8 : start + w + 8) });
  }
  if (i.stamps) {
    const { total, icons } = i.stamps;
    const rows = total > 10 ? 2 : 1, perRow = Math.ceil(total / rows), gap = rows === 2 ? 4 : 8;
    const d = Math.min(rows === 2 ? 16 : 31, (full - gap * (perRow - 1)) / perRow);
    // خمس أختام أو أقل بيتوزعوا على العرض كله زي المعاينة
    const step = Math.min(d + 46, perRow > 1 ? (full - d) / (perRow - 1) : 0);
    stampsAt = parts.length;
    parts.push({
      h: rows * d + (rows - 1) * gap,
      draw: (y) => Array.from({ length: total }, (_, k) => {
        const off = (k % perRow) * step + d / 2;
        const cx = rtl ? start - off : start + off, cy = y + Math.floor(k / perRow) * (d + gap) + d / 2, r = d / 2 - 1;
        const on = k < i.stamps!.filled;
        const ic = icons.length ? icons[k % icons.length] : null;
        const ringSvg = on
          ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${accent}" fill-opacity="0.28" stroke="${accent}" stroke-width="1.6"/>`
          : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${ink}" stroke-opacity="0.45" stroke-width="1.4" stroke-dasharray="3 2.4"/>`;
        return ringSvg + (on ? (ic ? art(ic, cx, cy, ic.kind === "image" ? d * 0.72 : d * 0.5, ink, `s${k}`) : check(cx, cy, r, ink)) : k === total - 1 ? giftBox(cx, cy, r, ink) : "");
      }).join(""),
    });
  }
  if (i.gift) {
    const [line] = wrap(i.gift, 11.5, 600, full, 1);
    parts.push({ h: 11, draw: (y) => text(line, y + 9.5, 11.5, 600) });
  }
  // العضو على جنب والمستوى على الجنب التاني، وتحتهم خط فاصل - نفس ترتيب المعاينة
  {
    const small = dense ? 9 : 11, big = dense ? 12.5 : 15, end = rtl ? PAD : STRIP_W - PAD, endAnchor = rtl ? "start" : "end";
    const levelW = i.level ? Math.max(textWidth(i.level.text, big, 800), textWidth(i.level.label, small, 600)) : 0;
    const [name] = fit(i.member.text, big, 800, full - (levelW ? Math.min(levelW, full / 2) + 16 : 0));
    const h = small + big * 1.15;
    const cell = (x: number, a: string, f: { label: string; text: string }, value: string, color: string) =>
      `<text x="${x}" y="${H1}" text-anchor="${a}" font-family="Cairo" font-size="${small}" font-weight="600" fill="${ink}" fill-opacity="0.75">${esc(bidi(f.label))}</text><text x="${x}" y="${H2}" text-anchor="${a}" font-family="Cairo" font-size="${big}" font-weight="800" fill="${color}">${esc(bidi(value))}</text>`;
    let H1 = 0, H2 = 0;
    parts.push({
      h,
      draw: (y) => {
        H1 = y + small * 0.8; H2 = y + h - big * 0.12;
        return cell(start, anchor, i.member, name, ink) + (i.level ? cell(end, endAnchor, i.level, fit(i.level.text, big, 800, full / 2)[0], accent) : "")
          + (i.benefits ? "" : `<rect x="${PAD}" y="${STRIP_H - 1.2}" width="${full}" height="1" fill="${ink}" fill-opacity="0.18"/>`);
      },
    });
  }
  if (i.benefits && dense) {
    const [line] = fit(`${i.benefits.label}: ${i.benefits.text}`, 11.5, 600, full);
    parts.push({ h: 11, draw: (y) => text(line, y + 9.5, 11.5, 600) });
  } else if (i.benefits) {
    const lines = wrap(i.benefits.text, 12.5, 600, full, i.gift ? 1 : 2);
    parts.push({ h: 12 + lines.length * 15, draw: (y) => text(i.benefits!.label, y + 7, 10, 600, 0.75) + lines.map((l, k) => text(l, y + 21 + k * 15, 12.5, 600)).join("") });
  }

  const used = parts.reduce((a, p) => a + p.h, 0);
  const gap = Math.min(dense ? 8 : 13, (STRIP_H - 9 - used) / Math.max(1, parts.length - 1));
  // الأيقونة ماتركبش على آخر ختم: من غير عنوان خدمة بننزّل الأختام تحتها، ولو المساحة ماتكفيش الأيقونة بتصغر
  let shownR = iconR, drop = 0;
  if (stampsAt >= 0 && iconR) {
    const stampsY = 3 + parts.slice(0, stampsAt).reduce((a, p) => a + p.h + gap, 0);
    const free = STRIP_H - 6 - (3 + used + gap * (parts.length - 1));
    drop = Math.min(Math.max(0, iconR * 2 + 7 - stampsY), Math.max(0, free));
    shownR = Math.max(10, Math.min(iconR, (stampsY + drop - 6) / 2));
  }
  let y = 3;
  let body = "";
  parts.forEach((p, k) => { if (k === stampsAt) y += drop; body += p.draw(y); y += p.h + gap; });

  let icon = "";
  if (i.icon) {
    const far = (r: number) => (rtl ? PAD + r : STRIP_W - PAD - r);
    const img = i.icon.kind === "image", r = shownR, cy = r + 3;
    if (i.icon.mode === "watermark") {
      const d = { s: 84, m: 112, l: 140 }[i.icon.size];
      icon = `<g opacity="0.16">${art(i.icon, far(d / 2), STRIP_H / 2, img ? d : d * 0.85, ink, "ic")}</g>`;
    } else if (i.icon.mode === "corner") icon = art(i.icon, far(r), cy, img ? r * 2 : r * 1.6, ink, "ic");
    else icon = `<circle cx="${far(r)}" cy="${cy}" r="${r}" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="2"/>${art(i.icon, far(r), cy, img ? r * 1.9 : r, ink, "ic")}`;
  }
  return `${svgOpen(STRIP_W, STRIP_H)}${icon}${body}</svg>`;
}

export function stripPngs(i: StripInput) {
  const svg = stripSvg(i);
  const at = (k: number) => Buffer.from(resvg(svg, STRIP_W * k).render().asPng());
  return { "strip.png": at(1), "strip@2x.png": at(2), "strip@3x.png": at(3) };
}

// الشعار بالإطار والحجم اللي التاجر اختارهم. مافيش صورة = الأيقونة الجاهزة أو أول حرف من الاسم (زي بطاقة الموقع).
// أقصى ارتفاع بتسمح بيه Apple = 50
export type LogoArt = { dataUrl: string | null; shape: string; size: ArtSize; icon: string; name: string; ink: string };
const LOGO_SIZE: Record<ArtSize, number> = { s: 34, m: 44, l: 50 };
function logoBody(l: LogoArt) {
  const S = LOGO_SIZE[l.size], top = (50 - S) / 2, plain = l.shape === "plain";
  const r = l.shape === "circle" ? S / 2 : l.shape === "square" ? 3 : S * 0.24;
  const frame = plain ? "" : `<rect y="${top}" width="${S}" height="${S}" rx="${r}" fill="#fff"/>`;
  if (!okImage(l.dataUrl)) {
    const g = l.icon || [...l.name.trim()][0]?.toUpperCase() || "★";
    return { S, svg: frame + glyphArt(g, S / 2, 25, S * 0.56, plain ? l.ink : "#0f172a") };
  }
  const inset = plain ? 0 : l.shape === "circle" ? S * 0.14 : S * 0.06;
  return { S, svg: `${frame}<image x="${inset}" y="${top + inset}" width="${S - inset * 2}" height="${S - inset * 2}" preserveAspectRatio="xMidYMid meet" xlink:href="${l.dataUrl}"/>` };
}
const threeSizes = (svg: string, w: number) => {
  const at = (k: number) => Buffer.from(resvg(svg, w * k).render().asPng());
  return { "logo.png": at(1), "logo@2x.png": at(2), "logo@3x.png": at(3) };
};
export function logoPngs(l: LogoArt) {
  const { S, svg } = logoBody(l);
  return threeSizes(`${svgOpen(S, 50)}${svg}</svg>`, S);
}

// لوجو Google Wallet (بيتقص دايرة): 660×660 أبيض واللوجو في المساحة الآمنة جوه الدايرة
export function roundLogoPng(dataUrl: string | null): Buffer | null {
  if (!okImage(dataUrl)) return null;
  return Buffer.from(resvg(`${svgOpen(660, 660)}<rect width="660" height="660" fill="#fff"/><image x="100" y="100" width="460" height="460" preserveAspectRatio="xMidYMid meet" xlink:href="${dataUrl}"/></svg>`).render().asPng());
}

// الشعار ومعاه اسم المحل على سطرين (160×50 أقصى مساحة بتسمح بيها Apple للشعار).
// بيتستخدم للأسماء الطويلة بس، لأن Apple بتقص الاسم لو كان نص عادي. null = الاسم قصير
export function namedLogoPngs(l: LogoArt) {
  if (textWidth(l.name, 17, 800) <= 165) return null;
  const W = 160, H = 50, { S, svg: logo } = logoBody(l), x = S + 8, max = W - x;
  let size = 15, lines = wrap(l.name, size, 800, max, 3);
  while (size > 8 && (lines.length > 2 || lines.some((k) => k.endsWith("…") || textWidth(k, size, 800) > max))) lines = wrap(l.name, --size, 800, max, 3);
  lines = lines.slice(0, 2).map((k) => fit(k, size, 800, max)[0]);
  const lh = size * 1.3, top = H / 2 - ((lines.length - 1) * lh) / 2 + size * 0.36;
  return threeSizes(`${svgOpen(W, H)}${logo}${lines.map((k, n) => `<text x="${x}" y="${top + n * lh}" font-family="Cairo" font-weight="800" font-size="${size}" fill="${l.ink}">${esc(bidi(k))}</text>`).join("")}</svg>`, W);
}
