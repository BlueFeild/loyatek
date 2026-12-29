// ملفات المحادثات (من غير قاعدة بيانات): قراءة الملف من رسالة Meta، والحدود، والعرض الآمن
export const CHAT_FILE_LIMITS = {
  maxBytes: 20 * 1024 * 1024, // أكبر من كده يتفتح من الموبايل
  quotaBytes: 300 * 1024 * 1024, // لكل شركة؛ الأقدم بيتشال الأول
  expireMs: 7 * 24 * 3600_000, // رقم الملف في إشعار Meta صالح 7 أيام
  retryMs: 30_000,
  maxAttempts: 6,
} as const;

export const CHAT_FILE_KINDS = ["image", "video", "audio", "document", "sticker"] as const;
export type ChatFileKind = (typeof CHAT_FILE_KINDS)[number];

export interface IncomingFile {
  mediaId: string;
  kind: ChatFileKind;
  mimeType: string;
  name: string | null;
  caption: string;
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const baseMime = (v: unknown) => clean(v, 120).split(";")[0].trim().toLowerCase();

// m = رسالة من webhook بتاع Meta: { type: "image", image: { id, mime_type, caption } }
export function fileFromMessage(m: unknown): IncomingFile | null {
  const msg = (m ?? {}) as Record<string, unknown>;
  const kind = CHAT_FILE_KINDS.find((k) => k === msg.type);
  const f = kind ? (msg[kind] as Record<string, unknown> | undefined) : undefined;
  if (!kind || !f?.id) return null;
  const name = clean(f.filename, 200).split(/[\\/]/).pop()!.replace(/["<>|:*?]/g, "").trim();
  return { mediaId: String(f.id), kind, mimeType: baseMime(f.mime_type) || "application/octet-stream", name: name || null, caption: clean(f.caption, 1500) };
}

// اللي يتعرض جوه الصفحة بس. أي حاجة تانية (HTML، SVG، PDF…) تنزيل بس، عشان ملف من عميل مايشغّلش كود عندنا
const INLINE = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/3gpp", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr"]);
export function servedType(mimeType: string): { type: string; inline: boolean } {
  return INLINE.has(mimeType) ? { type: mimeType, inline: true } : { type: "application/octet-stream", inline: false };
}

// التوكن مايتبعتش غير لسيرفرات Meta
export function isMetaFileHost(url: string, graph: string): boolean {
  try {
    const u = new URL(url);
    if (u.origin === new URL(graph).origin) return true;
    return u.protocol === "https:" && /(^|\.)(facebook\.com|fbsbx\.com|fbcdn\.net|whatsapp\.net)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

// نجرّب نجيبه تاني؟
export function canRetry(f: { status: string; attempts: number; triedAt: Date | null; createdAt: Date }, now: Date): boolean {
  if (f.status !== "PENDING" && f.status !== "FAILED") return false;
  if (f.attempts >= CHAT_FILE_LIMITS.maxAttempts || now.getTime() - f.createdAt.getTime() > CHAT_FILE_LIMITS.expireMs) return false;
  return !f.triedAt || now.getTime() - f.triedAt.getTime() > CHAT_FILE_LIMITS.retryMs;
}
