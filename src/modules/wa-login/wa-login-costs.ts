// جدول الاستهلاك + رسوم Meta التقديرية (حساب بس، من غير DB).
// الصفوف جاية متجمّعة: أول 3 أرقام من الرقم كفاية لمعرفة الدولة (أطول كود عندنا 3)
export interface UsageGroup {
  period: string; // YYYY-MM-DD (اليوم أو أول الشهر)
  channel: string;
  prefix: string;
  test: boolean;
  sent: number;
  verified: number;
}
export interface CostRow {
  period: string;
  whatsapp: number;
  sms: number;
  test: number;
  verified: number;
  costUsd: number;
}

const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function buildCostRows(groups: UsageGroup[], rateFor: (prefix: string) => number): { rows: CostRow[]; total: Omit<CostRow, "period"> } {
  const map = new Map<string, CostRow>();
  for (const g of groups) {
    const row = map.get(g.period) ?? { period: g.period, whatsapp: 0, sms: 0, test: 0, verified: 0, costUsd: 0 };
    // الـ SMS بيتخصم من رصيد الـ SMS، مش من Meta
    if (g.channel === "sms") row.sms += g.sent;
    else {
      row.whatsapp += g.sent;
      row.costUsd += g.sent * rateFor(g.prefix);
    }
    if (g.test) row.test += g.sent;
    row.verified += g.verified;
    map.set(g.period, row);
  }
  const rows = [...map.values()].map((r) => ({ ...r, costUsd: r4(r.costUsd) })).sort((a, b) => b.period.localeCompare(a.period));
  const sum = (k: keyof Omit<CostRow, "period">) => rows.reduce((s, r) => s + r[k], 0);
  return { rows, total: { whatsapp: sum("whatsapp"), sms: sum("sms"), test: sum("test"), verified: sum("verified"), costUsd: r4(sum("costUsd")) } };
}
