import { NotFoundError, ValidationError } from "../../core/errors";
import { isValidEmail } from "../../utils/email";
import { monthRange } from "../../utils/period";
import type { ReportStore } from "./social-report.repository";

// تقرير السوشيال الشهري (زي Metricool): النشر + التعليقات والرسايل + الإعلانات + واتساب،
// باسم ولوجو الوكالة (White label)، ولينك عام يتبعت للعميل ويتحفظ PDF من المتصفح

export const REPORT_LIMITS = { maxRecipients: 10, logoMaxChars: 400_000, maxListedPosts: 60 } as const;

export interface ReportSettingsView {
  brandName: string | null;
  logoDataUrl: string | null;
  accentColor: string | null;
  hidePlatformName: boolean;
  recipients: string[];
  monthlyEmail: boolean;
  shareToken: string;
  lastSentPeriod: string | null;
}

export interface ReportInput {
  messages: { kind: string; direction: string; threadKey: string; accountId: string; sentById: string | null; createdAt: Date }[];
  targets: { platform: string; accountName: string; status: string; permalink: string | null; publishedAt: Date | null; caption: string; mediaKind: string | null }[];
  ads: { platform: string; objective: string; status: string; currency: string; spend: number; impressions: number; reach: number; clicks: number; conversations: number }[];
  whatsapp: { direction: string; count: number }[];
  previous: { published: number; messagesIn: number };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// الأرقام نفسها (دالة نقية - بتتختبر لوحدها)
export function buildReport(input: ReportInput) {
  const published = input.targets.filter((t) => t.status === "PUBLISHED");
  const byPlatform: Record<string, { published: number; failed: number }> = {};
  for (const t of input.targets) {
    const row = (byPlatform[t.platform] ??= { published: 0, failed: 0 });
    if (t.status === "PUBLISHED") row.published++;
    else if (t.status === "FAILED") row.failed++;
  }

  const inbound = input.messages.filter((m) => m.direction === "IN");
  const staffReplies = input.messages.filter((m) => m.direction === "OUT" && m.sentById);
  // سرعة الرد: من أول رسالة جاية في المحادثة لحد أول رد بعدها
  const threads = new Map<string, { firstIn: number | null; firstReply: number | null }>();
  for (const m of [...input.messages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const key = `${m.accountId}|${m.kind}|${m.threadKey}`;
    const t = threads.get(key) ?? { firstIn: null, firstReply: null };
    if (m.direction === "IN" && t.firstIn === null) t.firstIn = m.createdAt.getTime();
    else if (m.direction === "OUT" && t.firstIn !== null && t.firstReply === null) t.firstReply = m.createdAt.getTime();
    threads.set(key, t);
  }
  const waits = [...threads.values()].filter((t) => t.firstIn !== null && t.firstReply !== null).map((t) => (t.firstReply! - t.firstIn!) / 60000);
  const answered = [...threads.values()].filter((t) => t.firstIn !== null);

  const spendByCurrency: Record<string, number> = {};
  for (const a of input.ads) spendByCurrency[a.currency] = round1((spendByCurrency[a.currency] ?? 0) + a.spend);
  const adsByPlatform: Record<string, { campaigns: number; reach: number; spendByCurrency: Record<string, number> }> = {};
  for (const a of input.ads) {
    const p = (adsByPlatform[a.platform] ??= { campaigns: 0, reach: 0, spendByCurrency: {} });
    p.campaigns++;
    p.reach += a.reach;
    p.spendByCurrency[a.currency] = round1((p.spendByCurrency[a.currency] ?? 0) + a.spend);
  }
  // أسابيع الشهر: 1-7، 8-14، 15-21، 22-28، 29-آخره
  const weekly = Array.from({ length: 5 }, () => ({ published: 0, messages: 0 }));
  const weekOf = (d: Date) => Math.floor((d.getUTCDate() - 1) / 7);
  for (const t of published) if (t.publishedAt) weekly[weekOf(t.publishedAt)].published++;
  for (const m of inbound) weekly[weekOf(m.createdAt)].messages++;

  const sum = (k: "impressions" | "reach" | "clicks" | "conversations") => input.ads.reduce((n, a) => n + a[k], 0);

  const waIn = input.whatsapp.find((w) => w.direction === "IN")?.count ?? 0;
  const waOut = input.whatsapp.find((w) => w.direction === "OUT")?.count ?? 0;

  return {
    weekly,
    publishing: {
      published: published.length,
      failed: input.targets.filter((t) => t.status === "FAILED").length,
      previousPublished: input.previous.published,
      byPlatform,
      posts: published
        .sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0))
        .slice(0, REPORT_LIMITS.maxListedPosts)
        .map((t) => ({ platform: t.platform, account: t.accountName, caption: t.caption.slice(0, 220), permalink: t.permalink, publishedAt: t.publishedAt, mediaKind: t.mediaKind })),
    },
    inbox: {
      comments: inbound.filter((m) => m.kind === "COMMENT").length,
      messages: inbound.filter((m) => m.kind === "DM").length,
      previousIn: input.previous.messagesIn,
      replies: staffReplies.length,
      conversations: answered.length,
      answeredPct: answered.length ? Math.round((waits.length / answered.length) * 100) : null,
      avgFirstReplyMinutes: waits.length ? round1(waits.reduce((a, b) => a + b, 0) / waits.length) : null,
    },
    ads: {
      byPlatform: adsByPlatform,
      campaigns: input.ads.length,
      spendByCurrency,
      impressions: sum("impressions"),
      reach: sum("reach"),
      clicks: sum("clicks"),
      whatsappChats: sum("conversations"),
    },
    whatsapp: { received: waIn, sent: waOut },
  };
}

export function previousMonth(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// أرقام البوستات (وصول/تفاعل) في التقرير الشهري - بتتوصّل من social-growth.wiring
export type ReportPostNumbers = (tenantId: string, month: string, accountIds: string[] | null) => Promise<unknown>;
let postNumbersSource: ReportPostNumbers | null = null;
export function setReportPostNumbers(fn: ReportPostNumbers | null) {
  postNumbersSource = fn;
}

// ?accounts=id,id (فاضي = كل الحسابات)
export function parseReportAccounts(raw: unknown): string[] | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return [...new Set(raw.split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 50);
}

export class SocialReportService {
  constructor(
    private readonly store: ReportStore,
    private readonly opts: { frontendBaseUrl: () => string; sendEmail: (to: string, subject: string, text: string) => Promise<{ ok: boolean; error?: string } | void>; now?: () => Date }
  ) {}

  private now() {
    return this.opts.now ? this.opts.now() : new Date();
  }

  settings(tenantId: string) {
    return this.store.settings(tenantId);
  }

  async updateSettings(tenantId: string, p: Partial<Omit<ReportSettingsView, "shareToken" | "lastSentPeriod">>) {
    const data: Record<string, unknown> = {};
    if (p.brandName !== undefined) data.brandName = p.brandName?.trim() || null;
    if (p.logoDataUrl !== undefined) {
      if (p.logoDataUrl && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(p.logoDataUrl)) throw new ValidationError("The logo must be a PNG, JPG or WebP image.");
      if (p.logoDataUrl && p.logoDataUrl.length > REPORT_LIMITS.logoMaxChars) throw new ValidationError("The logo is too large — use a smaller image.");
      data.logoDataUrl = p.logoDataUrl || null;
    }
    if (p.accentColor !== undefined) {
      if (p.accentColor && !/^#[0-9a-fA-F]{6}$/.test(p.accentColor)) throw new ValidationError("Pick a color like #2563eb.");
      data.accentColor = p.accentColor || null;
    }
    if (p.hidePlatformName !== undefined) data.hidePlatformName = p.hidePlatformName;
    if (p.recipients !== undefined) {
      const list = [...new Set(p.recipients.map((r) => r.trim().toLowerCase()).filter(Boolean))];
      if (list.length > REPORT_LIMITS.maxRecipients) throw new ValidationError(`Up to ${REPORT_LIMITS.maxRecipients} emails.`);
      const bad = list.find((r) => !isValidEmail(r));
      if (bad) throw new ValidationError(`This email isn't valid: ${bad}`);
      data.recipients = list;
    }
    if (p.monthlyEmail !== undefined) data.monthlyEmail = p.monthlyEmail;
    await this.store.updateSettings(tenantId, data);
    return this.store.settings(tenantId);
  }

  // لينك جديد (القديم يبطل)
  async rotateShareLink(tenantId: string) {
    await this.store.rotate(tenantId);
    return this.store.settings(tenantId);
  }

  // ملخص الفريق على شهر معيّن (فاضي = يتمسح) - بيظهر للعميل في اللينك
  async saveNotes(tenantId: string, month: string, text: string) {
    if (!monthRange(month)) throw new ValidationError("Choose a month like 2026-11.");
    const notes = text.trim();
    await this.store.saveNote(tenantId, month, notes);
    return { month, notes: notes || null };
  }

  reportUrl(token: string, month: string) {
    return `${this.opts.frontendBaseUrl()}/report/${token}?month=${month}`;
  }

  async report(tenantId: string, month: string, accountIds: string[] | null = null) {
    const range = monthRange(month);
    if (!range) throw new ValidationError("Choose a month like 2026-11.");
    const prev = monthRange(previousMonth(range.from))!;
    const [settings, rows, notes] = await Promise.all([this.store.settings(tenantId), this.store.rows(tenantId, range, prev, accountIds), this.store.note(tenantId, month)]);
    if (!rows.company) throw new NotFoundError("Company not found");
    const chosen = accountIds ? rows.accounts.filter((a) => accountIds.includes(a.id)) : rows.accounts;
    // حساب اتفصل أو مش بتاع الشركة: نقول، مانطلعش تقرير أصفار
    if (accountIds && !chosen.length) throw new ValidationError("This account isn't connected anymore. Choose another one.");
    return {
      month,
      brand: { name: settings.brandName || rows.company, logoDataUrl: settings.logoDataUrl, accentColor: settings.accentColor, hidePlatformName: settings.hidePlatformName },
      company: rows.company,
      accounts: chosen.map(({ id: _id, ...a }) => a),
      filtered: accountIds !== null,
      allAccounts: rows.accounts,
      generatedAt: this.now(),
      notes,
      ...buildReport(rows),
      postNumbers: postNumbersSource ? await postNumbersSource(tenantId, month, accountIds).catch(() => null) : null,
    };
  }

  // اللينك العام (من غير دخول)
  async publicReport(token: string, month: string, accountIds: string[] | null = null) {
    if (!/^[a-f0-9]{48}$/.test(token)) throw new NotFoundError("This report link isn't valid anymore.");
    const tenantId = await this.store.tenantByToken(token);
    if (!tenantId) throw new NotFoundError("This report link isn't valid anymore.");
    // العميل مايشوفش قائمة باقي الحسابات
    const { allAccounts: _all, ...report } = await this.report(tenantId, month, accountIds);
    return report;
  }

  // أول كل شهر: إيميل بلينك تقرير الشهر اللي فات لكل اللي مكتوبين (مرة واحدة للشهر)
  async sendMonthly(limit = 50) {
    const period = previousMonth(this.now());
    const due = await this.store.dueMonthly(period, limit);
    let sent = 0;
    for (const s of due) {
      if (!(await this.store.claimMonthly(s.tenantId, period))) continue;
      const brand = s.brand;
      const url = this.reportUrl(s.shareToken, period);
      let delivered = 0;
      for (const to of s.recipients) {
        await this.opts.sendEmail(to, `${brand} — social media report for ${period}`, `Hello,\n\nYour social media report for ${period} is ready:\n${url}\n\nOpen it to see posts, comments, messages and ads for the month. You can save it as a PDF from your browser (Print → Save as PDF).\n\n${brand}`)
          .then((r) => {
            // sendEmail مابترميش خطأ: بترجّع ok=false
            if (r && r.ok === false) throw new Error(r.error ?? "not sent");
            delivered++;
          })
          .catch((err) => console.warn(`[social-reports] email failed for tenant ${s.tenantId}: ${(err as Error)?.message}`));
      }
      // ولا إيميل وصل: نحاول تاني في التشغيلة الجاية، أول 3 أيام من الشهر بس (عنوان غلط مايفضلش يتكرر ويعطّل غيره)
      if (s.recipients.length && !delivered && this.now().getUTCDate() <= 3) await this.store.releaseMonthly(s.tenantId, period);
      else if (delivered) sent++;
    }
    return { period, sent };
  }
}
