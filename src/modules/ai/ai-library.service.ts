import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import type { AssetStore } from "./ai-asset.repository";
import type { LibraryStore } from "./ai-library.repository";
import { MAX_PHOTO_BYTES, PHOTO_MIME, describeInput, extractRefs, extractTexts, libraryTypeOf, type LibraryQuery } from "./ai-library.logic";
import { PROMPT_MAX } from "./media-types";

export interface LibraryItem {
  id: string;
  type: string;
  tool: string;
  kind: string;
  status: string;
  favorite: boolean;
  title: string;
  // النص الكامل للطلب - "استخدمها تاني"
  reuse: string;
  texts: string[];
  refs: { id: string; role: string }[];
  creditsUsed: number;
  createdAt: Date;
  assets: { id: string; kind: string; mimeType: string; size: number }[];
}

// المكتبة: عرض / ⭐ / مسح / "استخدمها صورة طبق أو منتج" (نسخة من الملف على السيرفر، نفس الشركة بس)
export class AiLibraryService {
  constructor(private readonly store: LibraryStore, private readonly assets: Pick<AssetStore, "get">) {}

  async list(tenantId: string, q: LibraryQuery): Promise<{ items: LibraryItem[]; nextBefore: string | null }> {
    const rows = await this.store.list(tenantId, q);
    const items = rows.map((r) => ({
      id: r.id,
      type: libraryTypeOf(r.tool) ?? "text",
      tool: r.tool,
      kind: r.kind,
      status: r.status,
      favorite: r.favorite,
      title: describeInput(r.input),
      reuse: describeInput(r.input, PROMPT_MAX),
      texts: extractTexts(r.output),
      refs: extractRefs(r.input),
      creditsUsed: r.creditsUsed,
      createdAt: r.createdAt,
      assets: r.assets,
    }));
    const nextBefore = rows.length === q.limit ? rows[rows.length - 1].createdAt.toISOString() : null;
    return { items, nextBefore };
  }

  async setFavorite(tenantId: string, id: string, favorite: boolean) {
    if (!(await this.store.setFavorite(tenantId, id, favorite))) throw new NotFoundError("Item not found");
    return { id, favorite };
  }

  async remove(tenantId: string, id: string) {
    const r = await this.store.remove(tenantId, id);
    if (r === "missing") throw new NotFoundError("Item not found");
    if (r === "pending") throw new AppError(409, "STILL_WORKING", "This video is still being made. You can delete it when it's ready.");
    return { ok: true };
  }

  photoTargets(tenantId: string) {
    return this.store.photoTargets(tenantId);
  }

  async useAsPhoto(tenantId: string, assetId: string, target: "menu" | "store", itemId: string) {
    const asset = await this.assets.get(tenantId, assetId);
    if (!asset) throw new NotFoundError("File not found");
    if (asset.kind !== "image" || !PHOTO_MIME.includes(asset.mimeType)) throw new ValidationError("Only pictures can be used as a photo.");
    if (asset.data.length > MAX_PHOTO_BYTES) throw new ValidationError("This picture is too big to use as a photo.");
    const dataUrl = `data:${asset.mimeType};base64,${asset.data.toString("base64")}`;
    const ok = target === "menu" ? await this.store.setMenuPhoto(tenantId, itemId, dataUrl) : await this.store.addStorePhoto(tenantId, itemId, dataUrl);
    if (!ok) throw new NotFoundError(target === "menu" ? "Dish not found" : "Product not found");
    return { ok: true, target, itemId };
  }
}
