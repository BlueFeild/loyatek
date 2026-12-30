import { AppError } from "../../core/errors";
import { assertSafeUrl, pinnedRequest } from "../integrations/webhook-signing";

// صورة الباقة من رابط: https عام بس، 8 ميجا بالكتير، والنوع بيتعرف من محتوى الملف نفسه مش من كلام السيرفر التاني
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export function imageTypeOf(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function photoFromUrl(raw: string): Promise<string> {
  let url: URL;
  try { url = await assertSafeUrl(raw); }
  catch (e) { throw new AppError(400, "PHOTO_URL_FAILED", e instanceof Error ? e.message : "Check the link"); }
  const res = await pinnedRequest(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; ImageFetcher/1.0)", Accept: "image/*" }, timeoutMs: TIMEOUT_MS });
  const stop = () => (res.body as unknown as { destroy?: () => void }).destroy?.();
  if (res.status !== 200 || Number(res.headers["content-length"] ?? 0) > MAX_BYTES) {
    stop();
    throw new AppError(422, "PHOTO_URL_FAILED", res.status !== 200 ? "This link doesn't open a photo directly. Save the photo on your device and upload it." : "This photo is too big. Use one under 8 MB.");
  }
  // مهلة على التنزيل كله (سيرفر بيبعت بالقطّارة مايعلّقش الطلب)
  const timer = setTimeout(stop, TIMEOUT_MS);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of res.body) {
      size += c.length;
      if (size > MAX_BYTES) { stop(); throw new AppError(422, "PHOTO_URL_FAILED", "This photo is too big. Use one under 8 MB."); }
      chunks.push(Buffer.from(c));
    }
    const data = Buffer.concat(chunks);
    const type = imageTypeOf(data);
    if (!type) throw new AppError(422, "PHOTO_URL_FAILED", "This link isn't a photo (JPG, PNG or WebP). Save the photo on your device and upload it.");
    return `data:${type};base64,${data.toString("base64")}`;
  } finally { clearTimeout(timer); }
}
