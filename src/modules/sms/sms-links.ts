import { linkSecret } from "../../utils/link-secret";
import { createHmac, randomBytes, randomUUID } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { publicApiBaseUrl } from "../../utils/public-url";

// روابط مختصرة لحملات الـ SMS: كل لينك https في نص الحملة بيتبدّل بـ <base>/s/<code>/<rk>
// code = اللينك نفسه (في الحملة دي)، rk = بصمة قصيرة لرقم المستلم (عشان نعدّ الضغطات المميزة).
// التحويل بيروح بس للّينك المتخزّن عندنا (https بس) - مفيش open redirect.

export const SHORT_LINK_LIMITS = {
  maxLinksPerCampaign: 5,
  codeLength: 7,
  rkLength: 5,
  maxUrlLength: 2000,
};

const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // من غير الحروف اللي بتتلخبط (l, 1, O, 0, I)
const URL_RE = /https:\/\/[^\s<>"']+/g;
const TRAILING = /[.,;:!?)\]}'"،؛؟]+$/;

export function randomCode(n = SHORT_LINK_LIMITS.codeLength): string {
  const bytes = randomBytes(n);
  let out = "";
  for (let i = 0; i < n; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

// لينك آمن: https بس، من غير يوزر/باسورد، وطوله معقول
export function safeHttpsUrl(raw: string): string | null {
  const s = String(raw ?? "").trim();
  if (!s || s.length > SHORT_LINK_LIMITS.maxUrlLength) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

// اللينكات اللي في النص (https بس، من غير علامات الترقيم في الآخر)، كل لينك مرة واحدة
export function findLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").match(URL_RE) ?? []) {
    const clean = m.replace(TRAILING, "");
    if (safeHttpsUrl(clean) && !out.includes(clean)) out.push(clean);
  }
  return out.slice(0, SHORT_LINK_LIMITS.maxLinksPerCampaign);
}

function secret() {
  return linkSecret("bf-sms-links-dev", "SMS_LINK_SECRET");
}

// بصمة ثابتة لرقم المستلم في لينك معيّن (نفس الرقم = نفس البصمة)
export function recipientKey(code: string, phone: string): string {
  const h = createHmac("sha256", secret()).update(`${code}:${phone}`).digest();
  let out = "";
  for (let i = 0; i < SHORT_LINK_LIMITS.rkLength; i++) out += ALPHABET[h[i] % ALPHABET.length];
  return out;
}

export function shortLinkBase(): string {
  const v = process.env.SMS_SHORT_LINK_BASE?.trim() || process.env.FRONTEND_BASE_URL?.trim() || publicApiBaseUrl();
  return v.replace(/\/+$/, "");
}

export function shortUrl(code: string, rk?: string) {
  return `${shortLinkBase()}/s/${code}${rk ? `/${rk}` : ""}`;
}

// يبدّل كل لينك أصلي بالمختصر بتاعه لرقم معيّن
export function applyShortLinks(body: string, links: { code: string; url: string }[], phone: string): string {
  let out = body;
  // الأطول الأول عشان لينك يكون جزء من لينك تاني ميتلخبطش
  for (const l of [...links].sort((a, b) => b.url.length - a.url.length)) {
    out = out.split(l.url).join(shortUrl(l.code, recipientKey(l.code, phone)));
  }
  return out;
}

export type LinkRenderer = (body: string, phone: string) => string;

export class SmsLinkService {
  constructor(private readonly db: PrismaClient) {}

  list(tenantId: string, campaignId: string) {
    return this.db.smsShortLink.findMany({ where: { tenantId, campaignId }, orderBy: { createdAt: "asc" } });
  }

  // shorten=true: لينك مختصر لكل لينك https في النص (اللي اتعمل قبل كده للّينك ده بيفضل بنفس الكود)
  // shorten=false: يشيل الكل. التعديل للحملات اللي لسه مسودة بس
  async setForCampaign(tenantId: string, campaignId: string, shorten: boolean) {
    const c = await this.db.smsCampaign.findFirst({ where: { id: campaignId, tenantId }, select: { body: true, status: true } });
    if (!c) return null;
    if (c.status !== "DRAFT") return { locked: true as const };
    const urls = shorten ? findLinks(c.body) : [];
    const existing = await this.list(tenantId, campaignId);
    const keep = existing.filter((l) => urls.includes(l.url));
    const drop = existing.filter((l) => !urls.includes(l.url)).map((l) => l.id);
    if (drop.length) await this.db.smsShortLink.deleteMany({ where: { tenantId, id: { in: drop } } });
    for (const url of urls) {
      if (keep.some((l) => l.url === url)) continue;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await this.db.smsShortLink.create({ data: { id: randomUUID(), tenantId, campaignId, code: randomCode(), url } });
          break;
        } catch (err) {
          if ((err as { code?: string })?.code !== "P2002" || attempt === 4) throw err;
        }
      }
    }
    const links = await this.list(tenantId, campaignId);
    return { locked: false as const, links: links.map((l) => ({ url: l.url, short: shortUrl(l.code), example: shortUrl(l.code, "xxxxx".slice(0, SHORT_LINK_LIMITS.rkLength)) })) };
  }

  // اللي SmsService بيستخدمه وقت تجهيز الجمهور: null = الحملة مفيهاش لينكات مختصرة
  async rendererFor(campaignId: string): Promise<LinkRenderer | null> {
    const links = await this.db.smsShortLink.findMany({ where: { campaignId }, select: { code: true, url: true } });
    if (links.length === 0) return null;
    return (body, phone) => applyShortLinks(body, links, phone);
  }

  // ضغطة: يرجّع اللينك الأصلي (أو null). العدّ مش بيوقف التحويل لو فشل
  async resolve(code: string, rk: string | undefined, count: boolean): Promise<string | null> {
    if (!/^[A-Za-z0-9]{4,12}$/.test(code)) return null;
    const link = await this.db.smsShortLink.findUnique({ where: { code } });
    if (!link) return null;
    const url = safeHttpsUrl(link.url);
    if (!url) return null;
    if (count) {
      await this.db.smsShortLink.update({ where: { id: link.id }, data: { clicks: { increment: 1 } } }).catch(() => {});
      if (rk && /^[A-Za-z0-9]{3,10}$/.test(rk)) {
        await this.db.smsLinkClick.createMany({ data: [{ id: randomUUID(), linkId: link.id, tenantId: link.tenantId, rk }], skipDuplicates: true }).catch(() => {});
      }
    }
    return url;
  }

  // تقرير الضغطات: إجمالي + مميز + نسبة الضغط (من اللي اتبعتلهم فعلًا)
  async clicks(tenantId: string, campaignId: string) {
    const c = await this.db.smsCampaign.findFirst({ where: { id: campaignId, tenantId }, select: { sentCount: true } });
    if (!c) return null;
    const links = await this.list(tenantId, campaignId);
    const unique = links.length
      ? await this.db.smsLinkClick.groupBy({ by: ["linkId"], where: { tenantId, linkId: { in: links.map((l) => l.id) } }, _count: { _all: true } })
      : [];
    const uniqueOf = (id: string) => unique.find((u) => u.linkId === id)?._count._all ?? 0;
    const rows = links.map((l) => ({ url: l.url, short: shortUrl(l.code), clicks: l.clicks, uniqueClicks: uniqueOf(l.id) }));
    const totalUnique = rows.reduce((s, r) => s + r.uniqueClicks, 0);
    return {
      sent: c.sentCount,
      links: rows,
      clicks: rows.reduce((s, r) => s + r.clicks, 0),
      uniqueClicks: totalUnique,
      // نسبة الضغط = أكبر عدد مميز على لينك واحد ÷ اللي وصلتهم (عشان حملة فيها لينكين متتحسبش 200%)
      ctr: c.sentCount > 0 ? Math.round((Math.max(0, ...rows.map((r) => r.uniqueClicks)) / c.sentCount) * 1000) / 10 : 0,
    };
  }
}
