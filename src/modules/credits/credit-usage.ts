import type { PrismaClient } from "@prisma/client";
import { AI_COSTS } from "../ai/ai-pricing";
import { todayKeyInTimezone } from "../../utils/calendarDate";

// استهلاك نقاط الذكاء الاصطناعي (2026-12-23): بيتحسب من سجل الحركات الموجود - مفيش جدول جديد
export const DEFAULT_USAGE_TIMEZONE = "Asia/Qatar";
export const USAGE_TOOLS = ["image", "video", "copy", "ideas", "voice", "subtitles", "audit", "agent", "other"] as const;
export type UsageTool = (typeof USAGE_TOOLS)[number];

const TOOL_OF: Record<string, UsageTool> = {
  AI_IMAGE: "image", AI_VIDEO: "video", AI_COPY: "copy", AI_IDEAS: "ideas", AI_VOICE: "voice", AI_SUBTITLES: "subtitles", AI_AUDIT: "audit", AI_AGENT: "agent", AI_AGENT_TEST: "agent",
};

// صف مجمّع من السجل: نفس الشركة/الشخص/السبب/المبلغ + عدد مرات التكرار
export interface UsageRow {
  tenantId: string;
  userId: string | null;
  reason: string;
  note: string | null;
  amount: number;
  count: number;
}
export interface UsageSummary {
  credits: number;
  // ثواني محسوبة بسعر 720p (1080p = ثانية ونص) - للتقدير بس
  videoSeconds: number;
  tools: { tool: UsageTool; count: number; credits: number }[];
}

// الاستهلاك الصافي: عملية فشلت ورجعت نقاطها (REFUND ومكتوب في note سببها الأصلي) مابتتحسبش
export function summarizeUsage(rows: UsageRow[]): UsageSummary {
  const by = new Map<UsageTool, { count: number; credits: number }>();
  let videoSeconds = 0;
  for (const r of rows) {
    const refund = r.reason === "REFUND";
    const source = refund ? r.note ?? "" : r.reason;
    // شراء/هدية/اشتراك مش استهلاك
    if (!source.startsWith("AI_") || (!refund && r.amount >= 0)) continue;
    const tool = TOOL_OF[source] ?? "other";
    const sign = refund ? -1 : 1;
    const t = by.get(tool) ?? { count: 0, credits: 0 };
    t.count += sign * r.count;
    t.credits += sign * Math.abs(r.amount) * r.count;
    by.set(tool, t);
    if (tool === "video") videoSeconds += (sign * r.count * Math.abs(r.amount)) / AI_COSTS.videoSecond;
  }
  // رجوع نقاط عملية من امبارح ممكن يطلّع سالب - نوقف عند صفر
  const tools = [...by]
    .map(([tool, v]) => ({ tool, count: Math.max(0, v.count), credits: Math.max(0, v.credits) }))
    .filter((t) => t.count > 0 || t.credits > 0)
    .sort((a, b) => b.credits - a.credits);
  return { credits: tools.reduce((n, t) => n + t.credits, 0), videoSeconds: Math.max(0, videoSeconds), tools };
}

// بداية يوم (YYYY-MM-DD) في منطقة زمنية معيّنة كلحظة UTC
function zonedMidnight(key: string, timezone: string): Date {
  const target = Date.parse(`${key}T00:00:00Z`);
  const wall = (at: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
        .formatToParts(new Date(at)).map((x) => [x.type, x.value])
    );
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  };
  let at = target;
  for (let i = 0; i < 2; i++) at += target - wall(at);
  return new Date(at);
}

export function usagePeriods(now: Date, timezone: string | null | undefined) {
  let tz = timezone || DEFAULT_USAGE_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    tz = DEFAULT_USAGE_TIMEZONE;
  }
  const today = todayKeyInTimezone(tz, now);
  return { today: zonedMidnight(today, tz), month: zonedMidnight(`${today.slice(0, 7)}-01`, tz) };
}

export interface UsageStore {
  rows(since: Date, tenantId?: string): Promise<UsageRow[]>;
  timezone(tenantId: string): Promise<string | null>;
  userNames(tenantId: string, ids: string[]): Promise<Map<string, string>>;
  accounts(): Promise<{ id: string; name: string; balance: number; unlimited: boolean }[]>;
}

export class PrismaUsageStore implements UsageStore {
  constructor(private readonly db: PrismaClient) {}

  async rows(since: Date, tenantId?: string): Promise<UsageRow[]> {
    const g = await this.db.creditTransaction.groupBy({
      by: ["tenantId", "createdById", "reason", "note", "amount"],
      where: { ...(tenantId ? { tenantId } : {}), createdAt: { gte: since }, OR: [{ reason: { startsWith: "AI_" }, amount: { lt: 0 } }, { reason: "REFUND" }] },
      _count: { _all: true },
    });
    return g.map((x) => ({ tenantId: x.tenantId, userId: x.createdById, reason: x.reason, note: x.note, amount: x.amount, count: x._count._all }));
  }
  async timezone(tenantId: string) {
    return (await this.db.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }))?.timezone ?? null;
  }
  async userNames(tenantId: string, ids: string[]) {
    const users = await this.db.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }
  async accounts() {
    const t = await this.db.tenant.findMany({ select: { id: true, name: true, creditBalance: true, isPlatformOwner: true } });
    return t.map((x) => ({ id: x.id, name: x.name, balance: x.creditBalance, unlimited: x.isPlatformOwner }));
  }
}

export class CreditUsageService {
  constructor(private readonly store: UsageStore) {}

  // استهلاك الشركة. people = كل شخص استخدم كام (للمالك والأدمن بس). مفيش أي تكلفة بالدولار هنا
  async forTenant(tenantId: string, withPeople: boolean, now = new Date()) {
    const p = usagePeriods(now, await this.store.timezone(tenantId));
    const [today, month] = await Promise.all([this.store.rows(p.today, tenantId), this.store.rows(p.month, tenantId)]);
    const view = (rows: UsageRow[]) => { const { credits, tools } = summarizeUsage(rows); return { credits, tools }; };
    return { today: view(today), month: view(month), people: withPeople ? await this.people(tenantId, today, month) : [] };
  }

  private async people(tenantId: string, today: UsageRow[], month: UsageRow[]) {
    const groups = groupBy(month, (r) => r.userId ?? "");
    const todayBy = groupBy(today, (r) => r.userId ?? "");
    const names = await this.store.userNames(tenantId, [...groups.keys()].filter(Boolean));
    return [...groups]
      // name = null: رد تلقائي (مساعد الواتساب) أو حساب مابقاش في الشركة
      .map(([id, rows]) => ({ name: names.get(id) ?? null, today: summarizeUsage(todayBy.get(id) ?? []).credits, month: summarizeUsage(rows).credits }))
      .filter((x) => x.month > 0)
      .sort((a, b) => b.month - a.month);
  }

  // السوبر أدمن: كل الشركات (اللي استخدمت الأول). ثواني الفيديو عشان تقدير التكلفة في الشاشة
  async overview(now = new Date()) {
    const p = usagePeriods(now, DEFAULT_USAGE_TIMEZONE);
    const [accounts, today, month] = await Promise.all([this.store.accounts(), this.store.rows(p.today), this.store.rows(p.month)]);
    const t = groupBy(today, (r) => r.tenantId), m = groupBy(month, (r) => r.tenantId);
    return accounts
      .map((a) => ({ ...a, today: summarizeUsage(t.get(a.id) ?? []), month: summarizeUsage(m.get(a.id) ?? []) }))
      .sort((a, b) => b.month.credits - a.month.credits || a.name.localeCompare(b.name));
  }
}

function groupBy<T>(rows: T[], key: (r: T) => string) {
  const map = new Map<string, T[]>();
  for (const r of rows) map.set(key(r), [...(map.get(key(r)) ?? []), r]);
  return map;
}
