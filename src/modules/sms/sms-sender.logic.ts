// طلب تسجيل اسم مرسل: قواعد الملف (صافية) - قاعدة الاسم نفسها SENDER_NAME_RE في sms-text.ts
export const SENDER_USAGES = ["both", "otp", "marketing"] as const;
export const SENDER_DOC_MAX = 5 * 1024 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// نوع الملف من أول بايتات (مش من الاسم ولا من المتصفح)
export function docMime(b: Buffer): "application/pdf" | "image/png" | "image/jpeg" | null {
  if (b.length < 8) return null;
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (b.subarray(0, 8).equals(PNG)) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

const EXT = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" } as const;
export function safeDocName(name: string, mime: keyof typeof EXT): string {
  const base = name.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 60) || "document";
  return `${base}.${EXT[mime]}`;
}
