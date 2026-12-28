import { createHash } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { AppError } from "../../core/errors";
import { decryptToken, encryptToken } from "../social/token-crypto";
import type { SkipCashApi, SkipCashCardDetails, SkipCashCredentials } from "./skipcash.gateway";

// البطاقات المحفوظة لدفع اشتراك المنصة (https://dev.skipcash.app/doc/tokenization/):
// العميل بيعلّم "Save Card" في صفحة SkipCash، وبعد الدفع SkipCash بتدينا رمز بدل رقم البطاقة.
// الرمز متشفّر ومابيرجعش للمتصفح أبدًا. SkipCash مالهاش API لمسح الرمز: "إزالة" = بنمسحه من عندنا ومابنستخدموش تاني.
export const MAX_SAVED_CARDS = 10;

export interface SavedCardRow {
  id: string;
  token: string;
  brand: string | null;
  last4: string | null;
  expiry: string | null;
  isDefault: boolean;
}
export interface SavedCardView {
  id: string;
  brand: string | null;
  last4: string | null;
  expiry: string | null;
  expired: boolean;
  isDefault: boolean;
}

export interface SavedCardStore {
  list(tenantId: string): Promise<SavedCardRow[]>;
  has(tenantId: string, tokenHash: string): Promise<boolean>;
  add(tenantId: string, card: { token: string; tokenHash: string } & SkipCashCardDetails, max: number): Promise<void>;
  setDetails(tenantId: string, id: string, d: SkipCashCardDetails): Promise<void>;
  makeDefault(tenantId: string, id: string): Promise<boolean>;
  remove(tenantId: string, id: string): Promise<boolean>;
}

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

// "03/2026" = شغالة لآخر يوم في الشهر
export function cardExpired(expiry: string | null, now = new Date()): boolean {
  const m = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(expiry ?? "");
  if (!m) return false;
  const year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  return Date.UTC(year, Number(m[1]), 1) <= now.getTime();
}

export class PrismaSavedCardStore implements SavedCardStore {
  constructor(private readonly db: PrismaClient) {}

  list(tenantId: string) {
    return this.db.savedCard.findMany({ where: { tenantId }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] });
  }

  async has(tenantId: string, tokenHash: string) {
    return (await this.db.savedCard.count({ where: { tenantId, tokenHash } })) > 0;
  }

  // البطاقة الجديدة بتبقى الأساسية، ونفس البطاقة لو اتحفظت تاني برمز جديد بتحل محل القديمة
  async add(tenantId: string, card: { token: string; tokenHash: string } & SkipCashCardDetails, max: number) {
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
      if (await tx.savedCard.count({ where: { tenantId, tokenHash: card.tokenHash } })) return;
      if (card.last4) await tx.savedCard.deleteMany({ where: { tenantId, last4: card.last4, brand: card.brand, expiry: card.expiry } });
      await tx.savedCard.updateMany({ where: { tenantId }, data: { isDefault: false } });
      await tx.savedCard.create({ data: { tenantId, ...card, isDefault: true } });
      const extra = await tx.savedCard.findMany({ where: { tenantId }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], skip: max, select: { id: true } });
      if (extra.length) await tx.savedCard.deleteMany({ where: { tenantId, id: { in: extra.map((x) => x.id) } } });
    });
  }

  async setDetails(tenantId: string, id: string, d: SkipCashCardDetails) {
    await this.db.savedCard.updateMany({ where: { id, tenantId }, data: d });
  }

  makeDefault(tenantId: string, id: string) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
      if (!(await tx.savedCard.count({ where: { id, tenantId } }))) return false;
      await tx.savedCard.updateMany({ where: { tenantId }, data: { isDefault: false } });
      await tx.savedCard.updateMany({ where: { id, tenantId }, data: { isDefault: true } });
      return true;
    });
  }

  remove(tenantId: string, id: string) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
      const gone = await tx.savedCard.deleteMany({ where: { id, tenantId } });
      if (gone.count === 0) return false;
      if (!(await tx.savedCard.count({ where: { tenantId, isDefault: true } }))) {
        const next = await tx.savedCard.findFirst({ where: { tenantId }, orderBy: { createdAt: "desc" }, select: { id: true } });
        if (next) await tx.savedCard.updateMany({ where: { id: next.id, tenantId }, data: { isDefault: true } });
      }
      return true;
    });
  }
}

const NO_DETAILS: SkipCashCardDetails = { brand: null, last4: null, expiry: null };

export class SavedCardService {
  constructor(
    private readonly store: SavedCardStore,
    private readonly api: SkipCashApi,
    private readonly creds: () => SkipCashCredentials
  ) {}

  async list(tenantId: string): Promise<SavedCardView[]> {
    const rows = await this.store.list(tenantId);
    // تفاصيل العرض ممكن تكون ما وصلتش وقت الحفظ - نسأل عنها تاني
    await Promise.all(
      rows.filter((r) => !r.last4).map(async (r) => {
        const d = await this.details(this.open(r.token));
        if (!d.last4) return;
        Object.assign(r, d);
        await this.store.setDetails(tenantId, r.id, d);
      })
    );
    return rows.map((r) => ({ id: r.id, brand: r.brand, last4: r.last4, expiry: r.expiry, expired: cardExpired(r.expiry), isDefault: r.isDefault }));
  }

  // بعد دفعة اتأكدت من SkipCash نفسها
  async capture(tenantId: string, token: string | null): Promise<void> {
    if (!token) return;
    const tokenHash = hashOf(token);
    if (await this.store.has(tenantId, tokenHash)) return;
    await this.store.add(tenantId, { token: encryptToken(token), tokenHash, ...(await this.details(token)) }, MAX_SAVED_CARDS);
  }

  async tokenFor(tenantId: string, cardId: string): Promise<string> {
    const row = (await this.store.list(tenantId)).find((r) => r.id === cardId);
    const token = row ? this.open(row.token) : null;
    if (!token) throw new AppError(404, "CARD_NOT_FOUND", "This saved card isn't available anymore. Please choose another card.");
    return token;
  }

  async makeDefault(tenantId: string, id: string) {
    if (!(await this.store.makeDefault(tenantId, id))) throw new AppError(404, "CARD_NOT_FOUND", "This saved card isn't available anymore. Please choose another card.");
  }

  async remove(tenantId: string, id: string) {
    if (!(await this.store.remove(tenantId, id))) throw new AppError(404, "CARD_NOT_FOUND", "This saved card isn't available anymore. Please choose another card.");
  }

  private open(stored: string): string | null {
    try {
      return decryptToken(stored);
    } catch {
      return null;
    }
  }

  private details(token: string | null) {
    return token ? this.api.getCardDetails(this.creds(), token).then((d) => d ?? NO_DETAILS, () => NO_DETAILS) : Promise.resolve(NO_DETAILS);
  }
}
