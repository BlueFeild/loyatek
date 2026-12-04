// خدمة "الدخول بالواتساب" - الواجهات اللي الـ service بيعتمد عليها (من غير Prisma ولا Meta)

export type WaLoginSource = "booking" | "site" | "test" | "api" | "menu" | "store" | "tickets" | "wallet" | "properties";

export interface WaLoginSettingsView {
  enabled: boolean;
  requireOnBooking: boolean;
  siteOrigins: string[];
  templateLang: "en" | "ar";
  // لو الواتساب ماوصلش نبعت الكود SMS (من رصيد الـ SMS بتاع الشركة)
  smsFallback?: boolean;
}

export type WaLoginChannel = "whatsapp" | "sms";

// صف واحد للتقرير (من غير الكود نفسه)
export interface CodeAttempt {
  id: string;
  phone: string;
  source: string;
  channel: string;
  createdAt: Date;
  usedAt: Date | null;
}

export interface BlockedPhone {
  id: string;
  phone: string;
  reason: string | null;
  createdAt: Date;
}

export interface StoredCode {
  id: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  usedAt: Date | null;
}

export interface WaLoginStore {
  settings(tenantId: string): Promise<WaLoginSettingsView>;
  saveSettings(tenantId: string, patch: Partial<WaLoginSettingsView>): Promise<WaLoginSettingsView>;
  countCodesSince(tenantId: string, by: { phone?: string; ip?: string }, since: Date): Promise<number>;
  createCode(row: { tenantId: string; phone: string; codeHash: string; expiresAt: Date; ip: string | null; source: WaLoginSource; channel?: WaLoginChannel }): Promise<string>;
  deleteCode(id: string): Promise<void>;
  latestOpenCode(tenantId: string, phone: string, now: Date): Promise<StoredCode | null>;
  // بيزوّد المحاولات بشرط إنها لسه أقل من الحد (atomic) - false = خلصت المحاولات
  addAttempt(id: string, max: number): Promise<boolean>;
  // بيعلّم الكود إنه اتستخدم مرة واحدة بس (atomic) - false = اتستخدم قبل كده
  markUsed(id: string, now: Date): Promise<boolean>;
  usage(tenantId: string, since: Date): Promise<{ sent: number; verified: number }>;
  // اختياري (الـ stores القديمة في الاختبارات مش لازم تعملهم)
  setChannel?(id: string, channel: WaLoginChannel): Promise<void>;
  isBlocked?(tenantId: string, phone: string): Promise<boolean>;
  attemptsSince?(tenantId: string, since: Date): Promise<CodeAttempt[]>;
  listBlocks?(tenantId: string): Promise<BlockedPhone[]>;
  addBlock?(tenantId: string, phone: string, reason: string | null): Promise<BlockedPhone>;
  removeBlock?(tenantId: string, id: string): Promise<boolean>;
  // رقم محاولة معيّنة (عشان زرار "امنع" في التقرير من غير ما نرجّع الرقم كامل)
  phoneOfAttempt?(tenantId: string, codeId: string): Promise<string | null>;
}

// بديل الـ SMS: بيخصم من رصيد الشركة ويبعت. ok:false = مااتبعتش ومااتخصمش
export interface SmsOtpSender {
  send(tenantId: string, phone: string, code: string, lang: "en" | "ar"): Promise<{ ok: true } | { ok: false; error: string; code: string }>;
}

// بيبعت الكود للعميل (قالب AUTHENTICATION معتمد على رقم واتساب التاجر)
export interface OtpSender {
  send(tenantId: string, phone: string, code: string, lang: "en" | "ar"): Promise<{ ok: true } | { ok: false; error: string; code?: string }>;
}

export const WA_LOGIN_LIMITS = {
  codeLength: 6,
  ttlMs: 5 * 60 * 1000,
  maxAttempts: 5,
  // نفس الرقم: 3 أكواد كل 10 دقايق، ونفس الجهاز (IP): 10 كل 10 دقايق
  perPhone: 3,
  perIp: 10,
  windowMs: 10 * 60 * 1000,
  tokenDays: 30,
} as const;
