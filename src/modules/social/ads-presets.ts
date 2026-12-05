// الإعلانات ببساطة (2027-01-02): 3 ميزانيات جاهزة + النتيجة بكلام عادي + نصيحة قصيرة. كله حسابات صافية (من غير Meta)

export const BUDGET_PRESETS = ["small", "medium", "large"] as const;
export type BudgetPreset = (typeof BUDGET_PRESETS)[number];

// الميزانية اليومية بالدولار لكل اختيار (بتتحوّل لعملة حساب الإعلانات وبتتقص على حدود السوبر أدمن)
export const BUDGET_PRESETS_USD: Record<BudgetPreset, number> = { small: 5, medium: 15, large: 40 };

// رقم "شكله حلو" بعملة الحساب: أقل من 20 ← أقرب 1، أقل من 200 ← أقرب 5، غير كده ← أقرب 10
function nice(n: number) {
  if (n < 20) return Math.round(n);
  if (n < 200) return Math.round(n / 5) * 5;
  return Math.round(n / 10) * 10;
}

export interface BudgetRange {
  min: number;
  max: number;
}

// الميزانية اليومية لاختيار جاهز بعملة الحساب - دايمًا جوه حدود المنصة
export function presetDaily(preset: BudgetPreset, rate: number, range: BudgetRange): number {
  const v = nice(BUDGET_PRESETS_USD[preset] * rate);
  return Math.round(Math.min(range.max, Math.max(range.min, v)) * 100) / 100;
}

export function presetDailies(rate: number, range: BudgetRange): Record<BudgetPreset, number> {
  return { small: presetDaily("small", rate, range), medium: presetDaily("medium", rate, range), large: presetDaily("large", rate, range) };
}

export type AdAdvice = "too_early" | "good" | "ok" | "better_photo";
export type ActionKind = "messages" | "clicks" | "engagements" | "none";

export interface AdNumbers {
  objective: string;
  spend: number;
  reach: number;
  impressions: number;
  clicks: number;
  engagements: number;
  conversations: number;
}

export interface AdResults {
  spent: number;
  spentUsd: number;
  reached: number;
  action: ActionKind;
  actions: number;
  costPerAction: number | null;
  costPerActionUsd: number | null;
  advice: AdAdvice;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

// النتيجة بكلام التاجر: صرف كام، وصل لكام، كام رسالة/ضغطة، وكل واحدة بكام. rate = وحدات عملة الحساب لكل دولار
export function adResults(n: AdNumbers, rate: number): AdResults {
  const safeRate = rate > 0 ? rate : 1;
  const action: ActionKind = n.objective === "WHATSAPP" ? "messages" : n.clicks > 0 ? "clicks" : n.engagements > 0 ? "engagements" : n.objective === "ENGAGEMENT" ? "engagements" : "clicks";
  const actions = action === "messages" ? n.conversations : action === "clicks" ? n.clicks : n.engagements;
  const cpa = actions > 0 ? r2(n.spend / actions) : null;
  const spentUsd = r2(n.spend / safeRate);
  const cpaUsd = cpa !== null ? r2(cpa / safeRate) : null;

  // النصيحة: قبل 3 دولار أو 500 شخص بدري نحكم
  let advice: AdAdvice;
  if (spentUsd < 3 || n.reach < 500) advice = "too_early";
  else if (action === "messages") advice = cpaUsd === null || cpaUsd > 8 ? "better_photo" : cpaUsd <= 3 ? "good" : "ok";
  else {
    const rateOfAction = n.impressions > 0 ? actions / n.impressions : 0;
    advice = rateOfAction >= 0.015 ? "good" : rateOfAction < 0.005 ? "better_photo" : "ok";
  }
  return { spent: r2(n.spend), spentUsd, reached: n.reach, action, actions, costPerAction: cpa, costPerActionUsd: cpaUsd, advice };
}
