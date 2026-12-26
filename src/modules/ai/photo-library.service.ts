import { z } from "zod";
import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { referenceId } from "./ai-asset.repository";
import { OWN_MEDIA_LIMITS, sniffMatches } from "./own-media";
import type { PhotoStore } from "./photo-library.repository";

// الصور متخزنة في قاعدة البيانات، فلازم حد لكل شركة
export const PHOTO_LIBRARY_MAX = 300;
const PAGE = 40;

export const photoListSchema = z.object({
  q: z.string().trim().max(80).optional(),
  skip: z.coerce.number().int().min(0).max(PHOTO_LIBRARY_MAX).default(0),
});
export const photoUploadSchema = z.object({
  mimeType: z.enum(["image/jpeg", "image/png"]),
  name: z.string().trim().max(200).default(""),
});

export class PhotoLibraryService {
  constructor(private readonly store: PhotoStore, private readonly max = PHOTO_LIBRARY_MAX) {}

  async list(tenantId: string, q: z.infer<typeof photoListSchema>) {
    const [rows, total] = await Promise.all([this.store.list(tenantId, { q: q.q || undefined, skip: q.skip, take: PAGE + 1 }), this.store.count(tenantId)]);
    return { items: rows.slice(0, PAGE), more: rows.length > PAGE, total, max: this.max };
  }

  async add(tenantId: string, q: z.infer<typeof photoUploadSchema>, data: Buffer) {
    if (data.length > OWN_MEDIA_LIMITS.imageMaxBytes) throw new ValidationError("The file is too big (max 8 MB).");
    if (!sniffMatches(q.mimeType, data)) throw new ValidationError("This file doesn't look like a real picture or video.");
    // نفس رقم الصورة اللي بتتحفظ مع التصميم: صورة واحدة مهما اتستخدمت
    const id = referenceId(tenantId, data.toString("base64"));
    if (!(await this.store.has(tenantId, id)) && (await this.store.count(tenantId)) >= this.max) {
      throw new AppError(409, "PHOTO_LIBRARY_FULL", "Your photo library is full — delete some old photos first.");
    }
    await this.store.keep(tenantId, { id, name: q.name, mimeType: q.mimeType, data });
    return { id, name: q.name, mimeType: q.mimeType, size: data.length };
  }

  async remove(tenantId: string, id: string) {
    if (!(await this.store.remove(tenantId, id))) throw new NotFoundError("Photo not found");
    return { deleted: true };
  }
}
