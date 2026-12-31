import { utcToZonedParts, zonedDateHourToUtc, isValidTimeZone } from "../../utils/timezone";

// شاشة "ربط الحسابات" + "أحسن وقت للنشر" (2026-12-05).
// الخدمة دي مابتعرفش Meta ولا Prisma: بتتعامل مع interfaces بس (الـ probe + الـ store)

export type HealthPlatform = "FACEBOOK" | "INSTAGRAM" | "TIKTOK" | "SNAPCHAT" | "BLUESKY";
export const HEALTH_PLATFORMS: HealthPlatform[] = ["FACEBOOK", "INSTAGRAM", "TIKTOK", "SNAPCHAT", "BLUESKY"];

// الزرار اللي بيظهر جنب المشكلة (الواجهة بتحوّله لزرار ربط / شرح)
export type HealthFix = "connect_meta" | "reconnect_meta" | "link_instagram" | "connect_tiktok" | "reconnect_tiktok" | "tiktok_review" | "connect_snapchat" | "reconnect_snapchat" | "connect_bluesky" | "reconnect_bluesky" | "meta_permissions" | null;

export interface HealthProblem {
  code: string;
  message: string;
  fix: HealthFix;
  // warning = شغال بس فيه حاجة ناقصة، error = مش هينشر
  level: "warning" | "error";
}

export interface ProbeAccount {
  id: string;
  platform: string;
  externalId: string;
  name: string;
  username: string | null;
  parentId: string | null;
  status: string;
  lastError: string | null;
  tokenExpiresAt: Date | null;
  // آخر تعديل على الحساب: ربط من جديد = الفحص القديم مابقاش ينفع
  updatedAt?: Date;
  // التوكن بعد فك التشفير/التجديد (null = مش قادرين نقراه)
  readToken(): Promise<string>;
}

export interface ProbeResult {
  // التوكن مابقاش شغال = التاجر يربط تاني
  needsReconnect?: boolean;
  reconnectReason?: string;
  problems: HealthProblem[];
  // صفحة فيسبوك: عليها حساب انستجرام بيزنس؟
  instagramLinked?: boolean;
}

// فحص حساب واحد عند المنصة (Meta / تيك توك / Bluesky) - في الاختبارات بنستخدم نسخة وهمية
export interface AccountHealthProbe {
  check(account: ProbeAccount): Promise<ProbeResult>;
}

export interface HealthStore {
  accounts(tenantId: string): Promise<ProbeAccount[]>;
  adsTokenExpiry(tenantId: string): Promise<Date | null>;
  // حساب اتقطع: نعلّمه NEEDS_RECONNECT (والإشعار بيطلع مرة واحدة من الـ repository)
  markNeedsReconnect(accountId: string, reason: string): Promise<void>;
  // أحسن وقت: البوستات المنشورة (آخر 90 يوم) + عدد التعليقات عليها، ورسايل العملاء الجاية
  publishedWithComments(tenantId: string, since: Date): Promise<{ publishedAt: Date; comments: number }[]>;
  inboundTimes(tenantId: string, since: Date): Promise<Date[]>;
  timezone(tenantId: string): Promise<string | null>;
}

export interface PlatformConfig {
  meta: boolean;
  tiktok: boolean;
  snapchat?: boolean;
  bluesky: boolean;
}

export type CardState = "connected" | "warning" | "needs_reconnect" | "not_connected" | "unavailable";

export interface PlatformCard {
  platform: HealthPlatform;
  state: CardState;
  accounts: { id: string; name: string; username: string | null; status: string; tokenExpiresAt: string | null }[];
  problems: HealthProblem[];
  // أقرب تاريخ انتهاء (توكن الحساب أو توكن الإعلانات لفيسبوك)
  expiresAt: string | null;
}

const CACHE_MS = 5 * 60 * 1000;
// قبل انتهاء التوكن بأسبوعين نحذّر
const EXPIRY_WARN_MS = 14 * 24 * 60 * 60 * 1000;

const RECONNECT_FIX: Record<HealthPlatform, HealthFix> = { FACEBOOK: "reconnect_meta", INSTAGRAM: "reconnect_meta", TIKTOK: "reconnect_tiktok", SNAPCHAT: "reconnect_snapchat", BLUESKY: "reconnect_bluesky" };
const CONNECT_FIX: Record<HealthPlatform, HealthFix> = { FACEBOOK: "connect_meta", INSTAGRAM: "connect_meta", TIKTOK: "connect_tiktok", SNAPCHAT: "connect_snapchat", BLUESKY: "connect_bluesky" };

// ---------- كروت المنصات (دالة صافية - عليها اختبارات) ----------
export function buildPlatformCards(input: {
  accounts: Pick<ProbeAccount, "id" | "platform" | "name" | "username" | "status" | "lastError" | "tokenExpiresAt">[];
  results: Map<string, ProbeResult>;
  config: PlatformConfig;
  adsExpiresAt: Date | null;
  now: Date;
}): PlatformCard[] {
  const { accounts, results, config, now } = input;
  return HEALTH_PLATFORMS.map((platform) => {
    const mine = accounts.filter((a) => a.platform === platform && a.status !== "DISCONNECTED");
    const enabled = platform === "TIKTOK" ? config.tiktok : platform === "SNAPCHAT" ? Boolean(config.snapchat) : platform === "BLUESKY" ? config.bluesky : config.meta;
    const problems: HealthProblem[] = [];
    const expiries: Date[] = [];
    let anyOk = false;

    for (const a of mine) {
      const r = results.get(a.id);
      const broken = a.status === "NEEDS_RECONNECT" || r?.needsReconnect;
      if (broken) {
        problems.push({
          code: "NEEDS_RECONNECT",
          message: `${a.name}: the connection stopped working${r?.reconnectReason || a.lastError ? ` (${(r?.reconnectReason || a.lastError || "").slice(0, 160)})` : ""}. Connect it again.`,
          fix: RECONNECT_FIX[platform],
          level: "error",
        });
      } else {
        anyOk = true;
      }
      for (const p of r?.problems ?? []) problems.push(p);
      if (a.tokenExpiresAt) expiries.push(a.tokenExpiresAt);
    }

    // انستجرام: فيه صفحة فيسبوك من غير انستجرام بيزنس
    if (platform === "INSTAGRAM" && mine.length === 0) {
      const pages = accounts.filter((a) => a.platform === "FACEBOOK" && a.status === "ACTIVE");
      const linkedButNotShared = pages.some((p) => results.get(p.id)?.instagramLinked);
      if (linkedButNotShared) {
        problems.push({
          code: "INSTAGRAM_NOT_SHARED",
          message: "Your Page has an Instagram account, but it wasn't shared with BlueField. Press Connect again and tick the Instagram account in the Meta window.",
          fix: "reconnect_meta",
          level: "warning",
        });
      } else if (pages.length) {
        problems.push({
          code: "INSTAGRAM_NOT_LINKED",
          message: "Instagram isn't linked to your Facebook Page. Make your Instagram a Business account, link it to the Page, then press Connect again.",
          fix: "link_instagram",
          level: "warning",
        });
      }
    }
    if (platform === "FACEBOOK" && input.adsExpiresAt && mine.length) expiries.push(input.adsExpiresAt);

    const soonest = expiries.sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
    if (soonest && anyOk) {
      const left = soonest.getTime() - now.getTime();
      // تيك توك وسناب التوكن بتاعهم بيتجدد لوحده - مانحذّرش منه
      if (platform !== "TIKTOK" && platform !== "SNAPCHAT" && left < EXPIRY_WARN_MS) {
        problems.push({
          code: left <= 0 ? "TOKEN_EXPIRED" : "TOKEN_EXPIRES_SOON",
          message: left <= 0 ? "The connection expired. Connect again." : `The connection ends on ${soonest.toISOString().slice(0, 10)}. Connect again before then so nothing stops.`,
          fix: RECONNECT_FIX[platform],
          level: left <= 0 ? "error" : "warning",
        });
      }
    }

    let state: CardState;
    if (!mine.length) state = !enabled ? "unavailable" : "not_connected";
    else if (!anyOk) state = "needs_reconnect";
    else if (problems.length) state = "warning";
    else state = "connected";

    if (!mine.length && enabled && platform !== "INSTAGRAM") {
      problems.push({ code: "NOT_CONNECTED", message: "Not connected yet.", fix: CONNECT_FIX[platform], level: "warning" });
    }
    if (!mine.length && platform === "INSTAGRAM" && enabled && !problems.length) {
      problems.push({ code: "NOT_CONNECTED", message: "Not connected yet. Instagram comes with your Facebook Page.", fix: "connect_meta", level: "warning" });
    }
    if (!enabled && !mine.length) problems.push({ code: "UNAVAILABLE", message: "Not switched on yet on BlueField.", fix: null, level: "warning" });

    return {
      platform,
      state,
      accounts: mine.map((a) => ({ id: a.id, name: a.name, username: a.username, status: results.get(a.id)?.needsReconnect ? "NEEDS_RECONNECT" : a.status, tokenExpiresAt: a.tokenExpiresAt?.toISOString() ?? null })),
      problems,
      expiresAt: soonest?.toISOString() ?? null,
    };
  });
}

// ---------- أحسن وقت للنشر (دالة صافية) ----------
export type BestTimeSource = "posts" | "inbox" | "default";
export interface BestTimeSlot {
  day: number; // 0 = الأحد
  hour: number;
}
export interface BestTimeResult {
  source: BestTimeSource;
  timezone: string;
  slots: BestTimeSlot[];
  // أقرب 3 مواعيد جاية (ISO) - زرار "Use this time"
  next: string[];
  basedOn: number;
  // خريطة الأسبوع: أعلى 3 ساعات في كل يوم (يوم من غير بيانات = قايمة فاضية)، peak = من أحسن المواعيد
  week: { day: number; hours: { hour: number; peak: boolean }[] }[];
}

const MIN_POSTS = 5;
const MIN_POST_COMMENTS = 3;
const MIN_INBOUND = 20;

// افتراضي حسب البلد: الخليج بالليل، مصر متأخر شوية، الجمعة الضهر
export function defaultSlots(timezone: string): BestTimeSlot[] {
  if (timezone === "Africa/Cairo") return [{ day: 4, hour: 21 }, { day: 5, hour: 14 }, { day: 0, hour: 21 }];
  return [{ day: 4, hour: 20 }, { day: 5, hour: 13 }, { day: 0, hour: 20 }];
}

// الأوقات المعتادة في البلد لكل يوم (بتتعرض على إنها "معتادة" مش بيانات التاجر)
function defaultWeek(timezone: string): Map<string, number> {
  const evening = timezone === "Africa/Cairo" ? 21 : 20;
  const map = new Map<string, number>();
  for (let day = 0; day < 7; day++) {
    for (const [hour, score] of [[13, day === 5 ? 3 : 1], [17, 1], [evening, 2]] as const) map.set(`${day}:${hour}`, score);
  }
  return map;
}

function weekMap(scores: Map<string, number>, slots: BestTimeSlot[]): BestTimeResult["week"] {
  return Array.from({ length: 7 }, (_, day) => ({
    day,
    hours: [...scores.entries()]
      .map(([k, v]) => ({ day: Number(k.split(":")[0]), hour: Number(k.split(":")[1]), v }))
      .filter((x) => x.day === day && x.v > 0)
      .sort((a, b) => b.v - a.v || a.hour - b.hour)
      .slice(0, 3)
      .sort((a, b) => a.hour - b.hour)
      .map((x) => ({ hour: x.hour, peak: slots.some((s) => s.day === day && s.hour === x.hour) })),
  }));
}

function localDayHour(at: Date, tz: string): BestTimeSlot {
  const { date, time } = utcToZonedParts(at, tz);
  const [y, m, d] = date.split("-").map(Number);
  return { day: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), hour: Number(time.slice(0, 2)) };
}

// أعلى 3 خانات (يوم+ساعة)، يوم مختلف لكل واحدة لو أمكن
function topSlots(scores: Map<string, number>): BestTimeSlot[] {
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => ({ day: Number(k.split(":")[0]), hour: Number(k.split(":")[1]) }));
  const out: BestTimeSlot[] = [];
  for (const s of ranked) if (out.length < 3 && !out.some((o) => o.day === s.day)) out.push(s);
  for (const s of ranked) if (out.length < 3 && !out.some((o) => o.day === s.day && o.hour === s.hour)) out.push(s);
  return out;
}

export function computeBestTime(input: { posts: { publishedAt: Date; comments: number }[]; inbound: Date[]; timezone: string; now: Date }): BestTimeResult {
  const tz = isValidTimeZone(input.timezone) ? input.timezone : "Asia/Qatar";
  let source: BestTimeSource = "default";
  let slots: BestTimeSlot[] = [];
  let basedOn = 0;
  let used = new Map<string, number>();

  const totalComments = input.posts.reduce((s, p) => s + p.comments, 0);
  if (input.posts.length >= MIN_POSTS && totalComments >= MIN_POST_COMMENTS) {
    // متوسط التعليقات لكل خانة (يوم+ساعة) اتنشر فيها
    const sum = new Map<string, number>();
    const count = new Map<string, number>();
    for (const p of input.posts) {
      const s = localDayHour(p.publishedAt, tz);
      const k = `${s.day}:${s.hour}`;
      sum.set(k, (sum.get(k) ?? 0) + p.comments);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    const avg = new Map([...sum.entries()].map(([k, v]) => [k, v / (count.get(k) ?? 1)]));
    slots = topSlots(new Map([...avg.entries()].filter(([, v]) => v > 0)));
    used = avg;
    source = "posts";
    basedOn = input.posts.length;
  }
  if (!slots.length && input.inbound.length >= MIN_INBOUND) {
    const scores = new Map<string, number>();
    for (const at of input.inbound) {
      const s = localDayHour(at, tz);
      const k = `${s.day}:${s.hour}`;
      scores.set(k, (scores.get(k) ?? 0) + 1);
    }
    slots = topSlots(scores);
    used = scores;
    source = "inbox";
    basedOn = input.inbound.length;
  }
  if (!slots.length) {
    slots = defaultSlots(tz);
    source = "default";
    basedOn = 0;
    used = defaultWeek(tz);
  }
  return { source, timezone: tz, slots, next: nextOccurrences(slots, tz, input.now), basedOn, week: weekMap(used, slots) };
}

// أقرب ميعاد جاي لكل خانة (بعد ساعة على الأقل من دلوقتي) مترتبين
export function nextOccurrences(slots: BestTimeSlot[], tz: string, now: Date): string[] {
  const minAt = now.getTime() + 60 * 60 * 1000;
  const today = utcToZonedParts(now, tz).date;
  const [y, m, d] = today.split("-").map(Number);
  const out: Date[] = [];
  for (const s of slots) {
    for (let i = 0; i < 15; i++) {
      const day = new Date(Date.UTC(y, m - 1, d + i));
      if (day.getUTCDay() !== s.day) continue;
      const at = zonedDateHourToUtc(day.toISOString().slice(0, 10), s.hour, tz);
      if (at.getTime() >= minAt) {
        out.push(at);
        break;
      }
    }
  }
  return out.sort((a, b) => a.getTime() - b.getTime()).map((x) => x.toISOString());
}

// ---------- الخدمة ----------
export class SocialHealthService {
  private cache = new Map<string, { at: number; stamp: number; result: ProbeResult }>();

  constructor(
    private readonly store: HealthStore,
    private readonly probe: AccountHealthProbe,
    private readonly config: () => PlatformConfig,
    private readonly now: () => Date = () => new Date()
  ) {}

  async health(tenantId: string, opts: { refresh?: boolean } = {}) {
    const accounts = await this.store.accounts(tenantId);
    const results = new Map<string, ProbeResult>();
    const nowMs = this.now().getTime();
    await Promise.all(
      accounts
        .filter((a) => a.status === "ACTIVE")
        .map(async (a) => {
          const stamp = a.updatedAt?.getTime() ?? 0;
          const cached = this.cache.get(a.id);
          if (!opts.refresh && cached && cached.stamp === stamp && nowMs - cached.at < CACHE_MS) return results.set(a.id, cached.result);
          let r: ProbeResult;
          try {
            r = await this.probe.check(a);
          } catch (err) {
            // المنصة مش بترد: مانقولش "اتقطع" - نقول بس إننا ماقدرناش نتأكد
            r = { problems: [{ code: "CHECK_FAILED", message: `${a.name}: we couldn't check this account right now (${(err as Error).message.slice(0, 120)}).`, fix: null, level: "warning" }] };
          }
          // المقطوع مابيتحفظش: أول ما التاجر يربط تاني لازم نفحص من جديد
          if (r.needsReconnect) {
            await this.store.markNeedsReconnect(a.id, (r.reconnectReason || "The connection stopped working").slice(0, 500));
            this.cache.delete(a.id);
          } else this.cache.set(a.id, { at: nowMs, stamp, result: r });
          results.set(a.id, r);
        })
    );
    const cards = buildPlatformCards({ accounts, results, config: this.config(), adsExpiresAt: await this.store.adsTokenExpiry(tenantId), now: this.now() });
    return { platforms: cards, checkedAt: this.now().toISOString() };
  }

  async bestTime(tenantId: string): Promise<BestTimeResult> {
    const since = new Date(this.now().getTime() - 90 * 24 * 60 * 60 * 1000);
    const [posts, inbound, tz] = await Promise.all([this.store.publishedWithComments(tenantId, since), this.store.inboundTimes(tenantId, since), this.store.timezone(tenantId)]);
    return computeBestTime({ posts, inbound, timezone: tz || "Asia/Qatar", now: this.now() });
  }
}
