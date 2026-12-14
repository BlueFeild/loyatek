// قواعد مكتبة وسائط واتساب (من غير قاعدة بيانات): الأنواع، الأحجام، التأكد من محتوى الملف، الحصة
export const MEDIA_LIMITS = {
  imageMaxBytes: 5 * 1024 * 1024, // حد ميتا للصور
  videoMaxBytes: 16 * 1024 * 1024, // حد ميتا للفيديو
  quotaBytes: 300 * 1024 * 1024, // لكل شركة
  pageSize: 48,
  maxName: 120,
} as const;

export const MEDIA_TYPES = { "image/jpeg": "image", "image/png": "image", "image/webp": "image", "video/mp4": "video" } as const;
export type MediaMime = keyof typeof MEDIA_TYPES;
export type MediaKind = "image" | "video";

// النوع الحقيقي من أول بايتات الملف - مانثقش في اللي المتصفح بيقوله
export function sniffMedia(b: Buffer): MediaMime | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  // MP4 بس (مش QuickTime/HEIC اللي بيبدأوا بـ ftyp برضه)
  if (b.subarray(4, 8).toString("latin1") === "ftyp") return /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash|3gp[4-6]|f4v )$/.test(b.subarray(8, 12).toString("latin1")) ? "video/mp4" : null;
  return null;
}

const mb = (n: number) => Math.round(n / 1024 / 1024);

export function checkMedia(data: Buffer): { ok: true; mimeType: MediaMime; kind: MediaKind } | { ok: false; problem: string } {
  if (!data.length) return { ok: false, problem: "The file is empty." };
  const mimeType = sniffMedia(data);
  if (!mimeType) return { ok: false, problem: "Use a JPG, PNG or WebP photo, or an MP4 video." };
  const kind = MEDIA_TYPES[mimeType];
  const max = kind === "video" ? MEDIA_LIMITS.videoMaxBytes : MEDIA_LIMITS.imageMaxBytes;
  if (data.length > max) return { ok: false, problem: kind === "video" ? `The video is too big — up to ${mb(max)} MB.` : `The photo is too big — up to ${mb(max)} MB.` };
  return { ok: true, mimeType, kind };
}

// اسم ملف نضيف (من غير مسارات أو رموز تحكم)
export function cleanMediaName(raw: string | undefined, kind: MediaKind): string {
  const name = (raw ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|]/g, "").trim().slice(0, MEDIA_LIMITS.maxName);
  return name || (kind === "video" ? "video.mp4" : "photo.jpg");
}

export function quotaProblem(used: number, adding: number, quota: number = MEDIA_LIMITS.quotaBytes): string | null {
  return used + adding > quota ? `Your library is full (${mb(quota)} MB) — delete files you don't need and try again.` : null;
}
