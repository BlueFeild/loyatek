import type { PrismaClient } from "@prisma/client";
import { AppError } from "../../core/errors";
import { SKIPCASH_STATUS, type SkipCashApi } from "./skipcash.gateway";
import type { SkipCashService } from "./skipcash.service";
import type { SavedCardService } from "./saved-cards.service";

// "أضف بطاقة" من غير شراء. SkipCash مابتحفظش بطاقة من غير دفعة، فبناخد مبلغ تأكيد صغير ونرجّعه تلقائي.
// الحالات: PENDING (مستني الدفع) → PAID (البطاقة اتحفظت أو العميل ماعلّمش Save Card) → REFUNDING → REFUNDED | REFUND_FAILED
export const CARD_CHECK_QAR = 1;
export const MAX_CHECKS_PER_DAY = 5;
export const MAX_REFUND_TRIES = 5;
const REFUND_STALE_MS = 10 * 60_000;
const PENDING_DAYS = 3;

export interface CardCheckRow {
  id: string;
  tenantId: string;
  amount: unknown;
  status: string;
  cardSaved: boolean;
  skipcashPaymentId: string | null;
  refundTries: number;
  updatedAt: Date;
}

export interface CardCheckStore {
  create(tenantId: string, amount: number, maxPerDay: number): Promise<CardCheckRow | null>;
  setPayment(id: string, paymentId: string): Promise<void>;
  remove(id: string): Promise<void>;
  byId(tenantId: string, id: string): Promise<CardCheckRow | null>;
  byPayment(paymentId: string): Promise<CardCheckRow | null>;
  get(id: string): Promise<CardCheckRow | null>;
  markPaid(id: string, cardSaved: boolean): Promise<boolean>;
  // قفل: واحد بس يقدر يبدأ الاسترجاع
  claimRefund(row: CardCheckRow): Promise<boolean>;
  finishRefund(id: string, r: { status: "PAID" | "REFUNDED" | "REFUND_FAILED"; refundId?: string | null; error?: string | null }): Promise<void>;
  due(staleBefore: Date, pendingSince: Date): Promise<CardCheckRow[]>;
}

export class PrismaCardCheckStore implements CardCheckStore {
  constructor(private readonly db: PrismaClient) {}

  create(tenantId: string, amount: number, maxPerDay: number) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`;
      const today = await tx.cardCheck.count({ where: { tenantId, createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
      return today >= maxPerDay ? null : tx.cardCheck.create({ data: { tenantId, amount } });
    });
  }
  async setPayment(id: string, skipcashPaymentId: string) {
    await this.db.cardCheck.update({ where: { id }, data: { skipcashPaymentId } });
  }
  async remove(id: string) {
    await this.db.cardCheck.deleteMany({ where: { id, skipcashPaymentId: null } });
  }
  byId(tenantId: string, id: string) {
    return this.db.cardCheck.findFirst({ where: { id, tenantId } });
  }
  byPayment(skipcashPaymentId: string) {
    return this.db.cardCheck.findUnique({ where: { skipcashPaymentId } });
  }
  get(id: string) {
    return this.db.cardCheck.findUnique({ where: { id } });
  }
  async markPaid(id: string, cardSaved: boolean) {
    return (await this.db.cardCheck.updateMany({ where: { id, status: "PENDING" }, data: { status: "PAID", cardSaved } })).count === 1;
  }
  async claimRefund(row: CardCheckRow) {
    const r = await this.db.cardCheck.updateMany({ where: { id: row.id, status: row.status, refundTries: row.refundTries }, data: { status: "REFUNDING", refundTries: { increment: 1 } } });
    return r.count === 1;
  }
  async finishRefund(id: string, r: { status: string; refundId?: string | null; error?: string | null }) {
    await this.db.cardCheck.updateMany({ where: { id, status: "REFUNDING" }, data: { status: r.status, refundId: r.refundId ?? undefined, refundError: r.error?.slice(0, 300) ?? null } });
  }
  due(staleBefore: Date, pendingSince: Date) {
    return this.db.cardCheck.findMany({
      where: {
        skipcashPaymentId: { not: null },
        OR: [{ status: "PENDING", createdAt: { gte: pendingSince } }, { status: "PAID" }, { status: "REFUNDING", updatedAt: { lt: staleBefore } }],
      },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
  }
}

export class CardCheckService {
  constructor(
    private readonly store: CardCheckStore,
    private readonly skipcash: SkipCashService,
    private readonly api: SkipCashApi,
    private readonly cards: SavedCardService,
    private readonly onRefundFailed: (row: CardCheckRow, error: string) => Promise<unknown>
  ) {}

  async start(input: { tenantId: string; name?: string | null; email?: string | null; phone?: string; returnBase: string }) {
    if (!this.skipcash.platformReady()) throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Online payment isn't switched on yet.");
    const row = await this.store.create(input.tenantId, CARD_CHECK_QAR, MAX_CHECKS_PER_DAY);
    if (!row) throw new AppError(429, "RATE_LIMITED", "You tried to add a card several times today. Please try again tomorrow.");
    const r = await this.skipcash.start(this.skipcash.platformCredentials(), {
      amountQar: CARD_CHECK_QAR,
      reference: row.id,
      customer: { name: input.name, email: input.email, phone: input.phone },
      returnUrl: `${input.returnBase}/billing?card=${row.id}`,
      webhookUrl: this.skipcash.platformWebhookUrl(),
      subject: "Card check (refunded)",
    });
    if (!r.ok) {
      await this.store.remove(row.id);
      throw new AppError(502, "PAYMENT_START_FAILED", r.error);
    }
    await this.store.setPayment(row.id, r.paymentId);
    return { id: row.id, paymentUrl: r.payUrl };
  }

  async status(tenantId: string, id: string) {
    const row = await this.store.byId(tenantId, id);
    if (!row) throw new AppError(404, "NOT_FOUND", "We couldn't find this card check.");
    const now = await this.process(row);
    return { status: now.status, cardSaved: now.cardSaved };
  }

  async handlePayment(paymentId: string): Promise<boolean> {
    const row = await this.store.byPayment(paymentId);
    if (row) await this.process(row);
    return Boolean(row);
  }

  async runDue(now = Date.now()) {
    if (!this.skipcash.platformReady()) return;
    for (const row of await this.store.due(new Date(now - REFUND_STALE_MS), new Date(now - PENDING_DAYS * 86_400_000))) {
      await this.process(row, now).catch((err) => console.warn(`[card-check] ${row.id}: ${(err as Error).message}`));
    }
  }

  private async process(row: CardCheckRow, now = Date.now()): Promise<CardCheckRow> {
    const stale = row.status === "REFUNDING" && now - row.updatedAt.getTime() > REFUND_STALE_MS;
    if (!row.skipcashPaymentId || !(row.status === "PENDING" || row.status === "PAID" || stale)) return row;
    const creds = this.skipcash.platformCredentials();
    const check = await this.skipcash.check(creds, { paymentId: row.skipcashPaymentId, amountQar: Number(row.amount), reference: row.id });
    if (!check.ok || check.problem) return row;
    let current = row;
    if (row.status === "PENDING") {
      if (!check.paid) return row;
      // الحفظ الأول: لو وقع، الطلب بيفضل PENDING والـ sync يعيده
      await this.cards.capture(row.tenantId, check.payment.tokenId);
      await this.store.markPaid(row.id, check.payment.tokenId !== null);
      current = (await this.store.get(row.id)) ?? row;
    }
    if (current.status === "PAID" || stale) await this.refund(current, check.payment.statusId);
    return (await this.store.get(row.id)) ?? current;
  }

  // statusId من SkipCash نفسها قبل كل محاولة: لو رجعت خلاص (أو بترجع) مانطلبهاش تاني
  private async refund(row: CardCheckRow, statusId: number) {
    if (!(await this.store.claimRefund(row))) return;
    if (statusId === SKIPCASH_STATUS.REFUNDED || statusId === SKIPCASH_STATUS.PENDING_REFUND) return this.store.finishRefund(row.id, { status: "REFUNDED" });
    const r = await this.api.refundPayment(this.skipcash.platformCredentials(), row.skipcashPaymentId!);
    if (r.ok) return this.store.finishRefund(row.id, { status: "REFUNDED", refundId: r.refundId });
    console.warn(`[card-check] refund of ${row.id} failed (try ${row.refundTries + 1}): ${r.error}`);
    if (row.refundTries + 1 >= MAX_REFUND_TRIES) {
      await this.store.finishRefund(row.id, { status: "REFUND_FAILED", error: r.error });
      await this.onRefundFailed(row, r.error);
    }
    // غير كده بيفضل REFUNDING ويتعاد بعد 10 دقايق (مش على طول: ممكن الطلب وصل والرد هو اللي ضاع)
  }
}
