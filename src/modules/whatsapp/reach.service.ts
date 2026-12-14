import { reachCsv, reachTotals, clickLabel } from "./reach.logic";
import type { ReachQuery, ReachStore } from "./reach.repository";

export const REACH_PAGE = 50;
export const REACH_EXPORT_MAX = 20_000;

export interface InboundTap {
  from: string;
  text: string;
  type: string;
  replyId?: string;
  contextId?: string;
}

export class ReachService {
  constructor(private readonly store: ReachStore) {}

  async report(tenantId: string, q: ReachQuery, page: number) {
    const [counts, skipped, items, total, campaigns] = await Promise.all([
      this.store.counts(tenantId, q.campaignId),
      this.store.skipped(tenantId, q.campaignId),
      this.store.rows(tenantId, q, (page - 1) * REACH_PAGE, REACH_PAGE),
      this.store.count(tenantId, q),
      this.store.campaigns(tenantId),
    ]);
    return { totals: reachTotals(counts, skipped), items, total, page, pageSize: REACH_PAGE, campaigns };
  }

  async csv(tenantId: string, q: ReachQuery) {
    return reachCsv(await this.store.rows(tenantId, q, 0, REACH_EXPORT_MAX));
  }

  // رسالة جاية من زرار رد سريع على رسالة حملة ← تتسجل كضغطة (أول ضغطة بس).
  // ميتا مابتبلّغش عن ضغطات أزرار اللينكات أو الاتصال
  async noteTap(tenantId: string, m: InboundTap, at = new Date()): Promise<boolean> {
    if (!m.contextId || (m.type !== "button" && m.type !== "interactive")) return false;
    return this.store.recordClick({ tenantId, phone: m.from.replace(/\D/g, ""), contextId: m.contextId, button: clickLabel(m.text, m.replyId), at });
  }
}
