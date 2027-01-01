import { z } from "zod";
import { RAW_SMS_COSTS } from "./sms-cost-data";

// تسعير الـ SMS: تكلفة المزوّد حسب دولة المستلم + هامش ربح = سعر البيع (بالدولار).
// الرصيد "رسايل" بسعر دولة الشركة (home). رسالة لدولة أغلى بتستهلك أكتر من رسالة واحدة،
// عشان محدش يشتري رصيد بسعر دولة رخيصة ويبعته لدولة غالية (كنا هنخسر)
export interface SmsRateOverride {
  costUsd?: number | null;
  marginPct?: number | null;
}
export type SmsRateOverrides = Record<string, SmsRateOverride>;

// دولة مش في قايمة المزوّد: رقم عالي عشان نفضل في الأمان
export const OTHER_COST_USD = 0.6;
export const DEFAULT_SMS_MARGIN_PCT = 30;
export const DEFAULT_SMS_MONTHLY_INCLUDED = 20;
// شركة لسه ماتحددتش دولتها
export const FALLBACK_HOME = "QA";
// أقل ربح مقبول لما رسالة تروح لدولة تانية (5%)
const MIN_KEEP = 1.05;

const rows = RAW_SMS_COSTS.split(",").map((r) => r.split(":"));
export const DEFAULT_SMS_COSTS: Record<string, number> = { ...Object.fromEntries(rows.map(([c, , p]) => [c, Number(p)])), OTHER: OTHER_COST_USD };
const DIALS: [string, string][] = rows.map(([c, d]) => [d, c] as [string, string]);

export const smsRateOverridesSchema = z.record(
  z.string().regex(/^([A-Z]{2}|OTHER)$/, "Use a 2-letter country code (e.g. QA) or OTHER"),
  z.object({
    costUsd: z.number().min(0.0001, "The cost must be more than 0").max(5).nullable().optional(),
    marginPct: z.number().min(0).max(500).nullable().optional(),
  })
);

export function readSmsRateOverrides(raw: unknown): SmsRateOverrides {
  const r = smsRateOverridesSchema.safeParse(raw ?? {});
  return r.success ? r.data : {};
}

// رقم بكود الدولة → الدولة (أطول كود الأول، وأول دولة في اللستة لو الكود مشترك)
export function smsCountryForPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  let best: [string, string] | null = null;
  for (const d of DIALS) if (digits.startsWith(d[0]) && (!best || d[0].length > best[0].length)) best = d;
  return best?.[1] ?? "OTHER";
}

export class SmsRates {
  constructor(
    private readonly overrides: SmsRateOverrides = {},
    private readonly marginPct = DEFAULT_SMS_MARGIN_PCT
  ) {}

  known(country: string | null | undefined): string {
    const c = String(country ?? "").toUpperCase();
    return c in DEFAULT_SMS_COSTS || c in this.overrides ? c : "OTHER";
  }
  cost(country: string): number {
    const c = this.known(country);
    return this.overrides[c]?.costUsd ?? DEFAULT_SMS_COSTS[c] ?? OTHER_COST_USD;
  }
  margin(country: string): number {
    return this.overrides[this.known(country)]?.marginPct ?? this.marginPct;
  }
  // سعر البيع للرسالة الواحدة بالدولار (6 خانات: عشان باقة كبيرة بالريال تطلع بالرقم المظبوط)
  sell(country: string): number {
    return Math.round(this.cost(country) * (1 + this.margin(country) / 100) * 1e6) / 1e6;
  }
  // الرسالة الواحدة للدولة دي بتستهلك كام من رصيد شركة دولتها home
  units(home: string, dest: string): number {
    if (this.known(home) === this.known(dest) || this.cost(dest) <= this.cost(home)) return 1;
    return Math.max(1, Math.ceil((this.cost(dest) * MIN_KEEP) / this.sell(home) - 1e-9));
  }
  countries(): string[] {
    return Array.from(new Set([...Object.keys(DEFAULT_SMS_COSTS), ...Object.keys(this.overrides)]));
  }
  // سعر الباقة بالدولار (عدد الرسايل × سعر دولة الشركة)
  packPrice(messages: number, home: string): number {
    return Math.max(0.5, Math.round(messages * this.sell(home) * 100) / 100);
  }
}
