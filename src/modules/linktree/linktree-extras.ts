// Link-in-Bio (2026-12-01): إخفاء لينك / يظهر لحد تاريخ، أرقام حقيقية (زيارات + نقرات باليوم)، واسم صفحة قصير (handle)
import { z } from "zod";
import { prisma } from "../../config/db";

// ---------- الظهور ----------
// لينك ظاهر للزوار = مش مخفي ومعدّاش تاريخ "يظهر لحد"
export function linkVisible(l: { hidden?: boolean | null; showUntil?: Date | string | null }, now: Date = new Date()): boolean {
  if (l.hidden) return false;
  if (l.showUntil && new Date(l.showUntil).getTime() <= now.getTime()) return false;
  return true;
}

// ---------- اسم الصفحة (handle) ----------
// حروف إنجليزي صغيرة وأرقام و"-"، 3-30، ومايبدأش أو يخلّصش بـ "-"
export const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/;
const RESERVED = new Set(["admin", "api", "app", "bluefield", "blue-field", "login", "signup", "support", "help", "www", "l", "linktree", "settings", "dashboard"]);

export const handleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((v) => HANDLE_RE.test(v), "Use 3-30 English letters, numbers or - (no spaces)")
  .refine((v) => !RESERVED.has(v), "This name is reserved. Please pick another one.");

// الاسم متاح؟ (مش handle لشركة تانية، ومش slug لشركة تانية)
export async function handleTaken(handle: string, tenantId: string): Promise<boolean> {
  const [byHandle, bySlug] = await Promise.all([
    prisma.linktreeSettings.findFirst({ where: { handle, NOT: { tenantId } }, select: { id: true } }),
    prisma.tenant.findFirst({ where: { slug: handle, NOT: { id: tenantId } }, select: { id: true } }),
  ]);
  return Boolean(byHandle || bySlug);
}

// الصفحة العامة: الاسم القصير الأول، وإلا اسم الشركة (اللينك القديم يفضل شغال)
export async function tenantIdForPage(slugOrHandle: string): Promise<string | null> {
  const key = slugOrHandle.trim().toLowerCase();
  const byHandle = await prisma.linktreeSettings.findFirst({ where: { handle: key }, select: { tenantId: true } });
  if (byHandle) return byHandle.tenantId;
  const tenant = await prisma.tenant.findUnique({ where: { slug: slugOrHandle }, select: { id: true } });
  return tenant?.id ?? null;
}

// ---------- الأرقام ----------
const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

// زيارة واحدة لكل جهاز كل 30 دقيقة (في الذاكرة - تقريبي ومش لازم يبقى دقيق)
const seen = new Map<string, number>();
export function shouldCountView(key: string, now = Date.now()): boolean {
  const last = seen.get(key);
  if (last && now - last < 30 * 60_000) return false;
  seen.set(key, now);
  if (seen.size > 50_000) for (const [k, t] of seen) if (now - t > 30 * 60_000) seen.delete(k);
  return true;
}

export async function recordView(tenantId: string, now = new Date()) {
  const day = utcDay(now);
  await prisma.$executeRaw`
    INSERT INTO "linktree_daily_stats" ("tenantId", "day", "views", "clicks") VALUES (${tenantId}, ${day}, 1, 0)
    ON CONFLICT ("tenantId", "day") DO UPDATE SET "views" = "linktree_daily_stats"."views" + 1`;
}

export async function recordClick(tenantId: string, linkId: string, now = new Date()) {
  const day = utcDay(now);
  await prisma.$transaction([
    prisma.linktreeLink.update({ where: { id: linkId }, data: { clicks: { increment: 1 } } }),
    prisma.$executeRaw`
      INSERT INTO "linktree_daily_stats" ("tenantId", "day", "views", "clicks") VALUES (${tenantId}, ${day}, 0, 1)
      ON CONFLICT ("tenantId", "day") DO UPDATE SET "clicks" = "linktree_daily_stats"."clicks" + 1`,
    prisma.$executeRaw`
      INSERT INTO "linktree_link_daily_clicks" ("tenantId", "linkId", "day", "clicks") VALUES (${tenantId}, ${linkId}, ${day}, 1)
      ON CONFLICT ("linkId", "day") DO UPDATE SET "clicks" = "linktree_link_daily_clicks"."clicks" + 1`,
  ]);
}

export interface LinktreeStats {
  days: number;
  views: number;
  clicks: number;
  rate: number | null; // نقرات ÷ زيارات (%)
  prev: { views: number; clicks: number };
  perDay: { day: string; views: number; clicks: number }[];
  perLink: { id: string; label: string; clicks: number }[];
}

// آخر N يوم + الفترة اللي قبلها للمقارنة
export async function linktreeStats(tenantId: string, days: number, now = new Date()): Promise<LinktreeStats> {
  const end = utcDay(now);
  const from = new Date(end.getTime() - (days - 1) * 86_400_000);
  const prevFrom = new Date(from.getTime() - days * 86_400_000);
  const [rows, prevRows, linkRows, links] = await Promise.all([
    prisma.$queryRaw<{ day: Date; views: number; clicks: number }[]>`SELECT "day", "views", "clicks" FROM "linktree_daily_stats" WHERE "tenantId" = ${tenantId} AND "day" >= ${from} AND "day" <= ${end}`,
    prisma.$queryRaw<{ views: bigint | null; clicks: bigint | null }[]>`SELECT SUM("views") AS views, SUM("clicks") AS clicks FROM "linktree_daily_stats" WHERE "tenantId" = ${tenantId} AND "day" >= ${prevFrom} AND "day" < ${from}`,
    prisma.$queryRaw<{ linkId: string; clicks: bigint }[]>`SELECT "linkId", SUM("clicks") AS clicks FROM "linktree_link_daily_clicks" WHERE "tenantId" = ${tenantId} AND "day" >= ${from} GROUP BY "linkId"`,
    prisma.linktreeLink.findMany({ where: { tenantId }, select: { id: true, label: true } }),
  ]);
  const byDay = new Map(rows.map((r) => [utcDay(new Date(r.day)).toISOString().slice(0, 10), r]));
  const perDay = Array.from({ length: days }, (_, i) => {
    const key = new Date(from.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    const r = byDay.get(key);
    return { day: key, views: Number(r?.views ?? 0), clicks: Number(r?.clicks ?? 0) };
  });
  const views = perDay.reduce((n, d) => n + d.views, 0);
  const clicks = perDay.reduce((n, d) => n + d.clicks, 0);
  const label = new Map(links.map((l) => [l.id, l.label]));
  const perLink = linkRows
    .filter((r) => label.has(r.linkId))
    .map((r) => ({ id: r.linkId, label: label.get(r.linkId)!, clicks: Number(r.clicks) }))
    .sort((a, b) => b.clicks - a.clicks);
  return {
    days,
    views,
    clicks,
    rate: views > 0 ? Math.round((clicks / views) * 1000) / 10 : null,
    prev: { views: Number(prevRows[0]?.views ?? 0), clicks: Number(prevRows[0]?.clicks ?? 0) },
    perDay,
    perLink,
  };
}
