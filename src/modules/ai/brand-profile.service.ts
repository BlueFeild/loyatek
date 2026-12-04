import { NotFoundError } from "../../core/errors";
import { buildBrandContext, type BrandProfileInput } from "./brand-profile";
import type { BrandProfileStore } from "./brand-profile.repository";

// "نشاطك التجاري": المحفوظ لو موجود، وإلا اقتراح من إعدادات الخدمات (saved = false)
export class BrandProfileService {
  constructor(private readonly store: BrandProfileStore) {}

  async get(tenantId: string) {
    const [saved, prices] = await Promise.all([this.store.saved(tenantId), this.store.realPrices(tenantId)]);
    if (saved) return { saved: true, profile: saved, prices };
    const prefill = await this.store.prefill(tenantId);
    if (!prefill) throw new NotFoundError("Company not found");
    return { saved: false, profile: prefill, prices };
  }

  save(tenantId: string, input: BrandProfileInput) {
    return this.store.save(tenantId, input);
  }

  // السياق اللي بيتبعت للذكاء الاصطناعي (فاضي لو مفيش حاجة معروفة)
  async context(tenantId: string): Promise<{ name: string | null; dialect: string | null; text: string }> {
    const [saved, prices] = await Promise.all([this.store.saved(tenantId), this.store.realPrices(tenantId)]);
    return { name: saved?.name ?? null, dialect: saved?.dialect ?? null, text: buildBrandContext(saved, prices) };
  }
}
