import { randomUUID } from "crypto";
import { z } from "zod";
import { CURRENCY_CODES, payableAmount, rateFor, type Rates } from "../../utils/money";

// طرق الدفع اللي التاجر بيعرضها لعملاءه - ممكن أكتر من طريقة مع بعض،
// والعميل بيختار وهو بيحجز/بيطلب:
//  - SKIPCASH: دفع أونلاين بمفاتيح SkipCash بتاعة التاجر، والتأكيد تلقائي (البوابة الجديدة)
//  - MYFATOORAH: دفع أونلاين بمفتاح التاجر، والتأكيد تلقائي (للتجار القدام - لسه شغالة)
//  - LINK: لينك دفع من أي مزوّد (SADAD / Dibsy / Tap / PayTabs / Stripe...)
//  - BANK_TRANSFER: تحويل بنكي / Fawran / محفظة - بنعرض البيانات للعميل
//  - FAWRAN: «فورًا» (قطر) - رقم/اسم مستعار + اسم الحساب، والعميل بيحوّل ويرفع صورة التحويل
//  - INSTAPAY: إنستا باي (مصر) - لينك أو عنوان الدفع، وبنفس طريقة فورًا
//  - CASH: كاش عند الوصول أو الاستلام - الحجز/الأوردر بيتأكد فورًا
//  - CASH_OR_TRANSFER: اختيار واحد مدموج - العميل بيدفع كاش أو تحويل (براحته)
//    عند الوصول/الاستلام؛ بنعرضله بيانات التحويل، والحجز/الأوردر بيتأكد فورًا زي الكاش
// كل الطرق ماعدا SkipCash و MyFatoorah التاجر بيأكد فيها الدفع بنفسه بزرار "Mark paid"
export const PAYMENT_METHOD_TYPES = ["SKIPCASH", "MYFATOORAH", "LINK", "BANK_TRANSFER", "FAWRAN", "INSTAPAY", "CASH", "CASH_OR_TRANSFER"] as const;
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];

// الدفع بيحصل في المكان (كاش، أو كاش/تحويل) - الحجز/الأوردر بيتأكد فورًا
// وقت الطلب، و"Mark paid" بعدها مابيبعتش تأكيد تاني
export function confirmsOnOrder(type: string | null | undefined): boolean {
  return type === "CASH" || type === "CASH_OR_TRANSFER";
}

// البوابات اللي بتأكد الدفع لوحدها (العميل بيتحوّل لصفحة دفع، والتأكيد بييجي من البوابة)
export function isAutoGateway(type: string | null | undefined): boolean {
  return type === "SKIPCASH" || type === "MYFATOORAH";
}

// تحويل: العميل بيشوف بيانات الحساب ويحوّل من موبايله، والحجز/الأوردر بيستنى التاجر يدوس "Mark paid"
export function isTransfer(type: string | null | undefined): boolean {
  return type === "BANK_TRANSFER" || type === "FAWRAN" || type === "INSTAPAY";
}

export interface PaymentMethod {
  id: string;
  type: PaymentMethodType;
  label: string;
  url?: string;
  details?: string;
  // عملة الدفع بالطريقة دي (InstaPay = جنيه، فورًا = ريال). مش موجودة = عملة الشركة
  currency?: (typeof CURRENCY_CODES)[number];
}

export const MAX_PAYMENT_METHODS = 10;

// اللينك لازم يكون https فقط (مفيش javascript: أو http) لأنه بيتفتح
// للعميل. {amount} و{reference} اختيارية جوه اللينك
export const httpsPaymentUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      return new URL(v.replace(/\{(amount|reference)\}/g, "x")).protocol === "https:";
    } catch {
      return false;
    }
  }, "Payment link must be a valid https:// URL");

const methodSchema = z
  .object({
    id: z.string().trim().min(1).max(64).optional(),
    type: z.enum(PAYMENT_METHOD_TYPES),
    label: z.string().trim().min(1).max(60),
    url: httpsPaymentUrl.optional(),
    details: z.string().trim().max(500).optional(),
    currency: z.enum(CURRENCY_CODES).nullish().transform((c) => c ?? undefined),
  })
  .superRefine((m, ctx) => {
    if (m.type === "LINK" && !m.url) ctx.addIssue({ code: "custom", path: ["url"], message: "A payment link needs its https:// link" });
    if (m.type === "INSTAPAY" && !m.url && !m.details) ctx.addIssue({ code: "custom", path: ["details"], message: "Add your InstaPay link or address" });
    if ((m.type === "BANK_TRANSFER" || m.type === "FAWRAN" || m.type === "CASH_OR_TRANSFER") && !m.details)
      ctx.addIssue({ code: "custom", path: ["details"], message: "Add the account details your customers transfer to" });
  });

export const paymentMethodsInputSchema = z.object({
  methods: z.array(methodSchema).max(MAX_PAYMENT_METHODS),
});

// بينضّف اللي جاي من التاجر: id لكل طريقة، ومفيش حقول ملهاش لازمة
// (مثلاً url على طريقة كاش)
export function normalizePaymentMethods(input: z.infer<typeof paymentMethodsInputSchema>["methods"]): PaymentMethod[] {
  const seen = new Set<string>();
  return input.map((m) => {
    const id = m.id && !seen.has(m.id) ? m.id : randomUUID();
    seen.add(id);
    const out: PaymentMethod = { id, type: m.type, label: m.label };
    if ((m.type === "LINK" || m.type === "INSTAPAY") && m.url) out.url = m.url;
    // SkipCash / MyFatoorah: العملة بتتحدد من البوابة نفسها
    if (m.currency && !isAutoGateway(m.type)) out.currency = m.currency;
    if ((isTransfer(m.type) || m.type === "CASH" || m.type === "CASH_OR_TRANSFER") && m.details) out.details = m.details;
    return out;
  });
}

interface PaymentSettingsLike {
  methods: unknown;
  provider: string;
  customProviderName: string | null;
  customPaymentUrl: string | null;
  myFatoorahApiKey: string | null;
  // SkipCash متوصّل؟ (المفتاح السري متشفّر - بنشوف إنه موجود بس)
  skipcashSecretKey?: string | null;
}

// طرق الدفع الفعلية للتاجر. methods = null معناها التاجر لسه ما استخدمش
// الشاشة الجديدة - بنحوّل إعداده القديم (طريقة واحدة) لطريقة في القايمة
// عشان محدش يتأثر. MyFatoorah من غير مفتاح متسجّل مابتظهرش للعميل
export function resolvePaymentMethods(settings: PaymentSettingsLike): PaymentMethod[] {
  if (settings.methods !== null && settings.methods !== undefined) {
    const parsed = z.array(methodSchema).safeParse(settings.methods);
    if (!parsed.success) return [];
    return parsed.data
      .filter((m) => m.id)
      .map((m) => m as PaymentMethod)
      .filter((m) => m.type !== "MYFATOORAH" || Boolean(settings.myFatoorahApiKey))
      .filter((m) => m.type !== "SKIPCASH" || Boolean(settings.skipcashSecretKey));
  }
  if (settings.provider === "CUSTOM_LINK" && settings.customPaymentUrl) {
    return [{ id: "legacy-link", type: "LINK", label: settings.customProviderName || "Pay online", url: settings.customPaymentUrl }];
  }
  if (settings.myFatoorahApiKey) {
    return [{ id: "legacy-myfatoorah", type: "MYFATOORAH", label: "Card / Apple Pay / Google Pay" }];
  }
  return [];
}

// اللي العميل يشوفه في الصفحة العامة: من غير اللينك نفسه (بيتبعتله بعد
// ما الحجز/الأوردر يتحفظ ومعاه رقم المرجع الصح)
// money موجودة = بنرجّع كمان العملة المختلفة وسعرها (عشان الصفحة تعرض "ستدفع 1,320 جنيه" قبل التأكيد)
export function publicPaymentMethods(methods: PaymentMethod[], money?: { currency: string; rates: Rates }) {
  return methods.map((m) => {
    const other = money && m.currency && m.currency !== money.currency ? m.currency : null;
    return { id: m.id, type: m.type, label: m.label, details: m.details ?? null, currency: other, rate: other ? rateFor(other, money!.rates) : null };
  });
}

// المبلغ اللي العميل يدفعه فعلًا بالطريقة دي (بعملة الطريقة، أو عملة الشركة)
export function chargeFor(method: { currency?: string } | null | undefined, usd: number, money: { currency: string; rates: Rates }) {
  const currency = method?.currency ?? money.currency;
  return { amount: payableAmount(usd, currency, money.rates), currency };
}

// تعليمات الدفع اللي العميل بيشوفها بعد الحجز/الطلب (مصدر واحد لكل الخدمات)
export function paymentInstructionsFor(method: PaymentMethod, charge: { amount: number; currency: string }, id: string) {
  const reference = shortReference(id);
  return {
    type: method.type,
    label: method.label,
    details: method.details ?? null,
    amount: charge.amount,
    currency: charge.currency,
    reference,
    // InstaPay: زرار "ادفع الآن" بيفتح اللينك
    payUrl: method.type === "INSTAPAY" && method.url ? buildPaymentLink(method.url, charge.amount, reference) : null,
  };
}

// العميل اختار طريقة - لو مابعتش اختيار (أو داشبورد التاجر نفسه) بناخد
// أول طريقة. لو بعت id مش موجود بنرجّع null (طلب غلط)
export function pickPaymentMethod(methods: PaymentMethod[], methodId?: string | null): PaymentMethod | null {
  if (methods.length === 0) return null;
  if (!methodId) return methods[0];
  return methods.find((m) => m.id === methodId) ?? null;
}

export function buildPaymentLink(url: string, amount: number, reference: string) {
  return url.replace(/\{amount\}/g, encodeURIComponent(String(amount))).replace(/\{reference\}/g, encodeURIComponent(reference));
}

// رقم مرجع قصير يكتبه العميل في التحويل، ويشوفه التاجر جنب الحجز/الأوردر
export function shortReference(id: string) {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

// طريقة الدفع اللي طلب قديم اتعمل بيها: بالنوع والاسم، ولو التاجر غيّر الاسم = نفس النوع لو واحدة بس
// (لو عنده حسابين بنك مانخمّنش - مانعرضش بيانات حساب غلط)
export function findOrderMethod(methods: PaymentMethod[], type: string | null, label: string | null): PaymentMethod | undefined {
  const same = methods.filter((m) => m.type === type);
  return same.find((m) => m.label === label) ?? (same.length === 1 ? same[0] : undefined);
}
