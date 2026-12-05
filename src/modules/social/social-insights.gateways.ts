import { metaGraph } from "./meta-graph";
import { SocialPlatformError } from "./social-types";

// أرقام البوست بعد ما نزل: كل منصة ليها مصدر بيطبّق InsightsSource (+ نسخة وهمية في الاختبارات عن طريق META_GRAPH_BASE_URL / TIKTOK_API_BASE_URL)

export interface InsightNumbers {
  reach: number | null;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  videoViews: number | null;
}

export interface InsightTarget {
  platform: string;
  externalPostId: string;
  mediaKind: "image" | "video" | null;
  token: string;
}

// المنصة رفضت عشان صلاحية ناقصة / التطبيق لسه مش متراجع - مش خطأ، بنكتب "مش متاحة"
export class InsightsUnavailable extends Error {}

export interface InsightsSource {
  fetch(t: InsightTarget): Promise<InsightNumbers>;
}

const EMPTY: InsightNumbers = { reach: null, impressions: null, likes: null, comments: null, shares: null, saves: null, videoViews: null };
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);

// 10 / 200-299 = صلاحية ناقصة عند Meta
const isPermission = (e: unknown) => e instanceof SocialPlatformError && !e.needsReconnect && (e.platformCode === 10 || (e.platformCode !== undefined && e.platformCode >= 200 && e.platformCode < 300));

async function soft<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof SocialPlatformError && e.needsReconnect) throw e;
    return null;
  }
}

function metricMap(data: unknown): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const m of Array.isArray(data) ? data : []) {
    const v = m?.values?.[0]?.value ?? m?.total_value?.value;
    if (m?.name) out[String(m.name)] = num(v);
  }
  return out;
}

export class MetaInsightsSource implements InsightsSource {
  async fetch(t: InsightTarget): Promise<InsightNumbers> {
    return t.platform === "INSTAGRAM" ? this.instagram(t) : this.facebook(t);
  }

  private async facebook(t: InsightTarget): Promise<InsightNumbers> {
    const id = encodeURIComponent(t.externalPostId);
    let base: Record<string, any>;
    try {
      base =
        t.mediaKind === "video"
          ? await metaGraph(`/${id}?fields=likes.summary(true).limit(0),comments.summary(true).limit(0)`, { token: t.token })
          : await metaGraph(`/${id}?fields=reactions.summary(true).limit(0),comments.summary(true).limit(0),shares`, { token: t.token });
    } catch (e) {
      if (isPermission(e)) throw new InsightsUnavailable("Facebook hasn't allowed reading this post's numbers yet.");
      throw e;
    }
    const out: InsightNumbers = {
      ...EMPTY,
      likes: num(base.reactions?.summary?.total_count ?? base.likes?.summary?.total_count),
      comments: num(base.comments?.summary?.total_count),
      shares: num(base.shares?.count) ?? (t.mediaKind === "video" ? null : 0),
    };
    if (t.mediaKind === "video") {
      const v = await soft(() => metaGraph(`/${id}/video_insights?metric=total_video_views,total_video_impressions_unique`, { token: t.token }));
      const m = metricMap(v?.data);
      out.videoViews = m.total_video_views ?? null;
      out.reach = m.total_video_impressions_unique ?? null;
    } else {
      const ins = await soft(() => metaGraph(`/${id}/insights?metric=post_impressions,post_impressions_unique`, { token: t.token }));
      const m = metricMap(ins?.data);
      out.impressions = m.post_impressions ?? null;
      out.reach = m.post_impressions_unique ?? null;
    }
    return out;
  }

  private async instagram(t: InsightTarget): Promise<InsightNumbers> {
    const id = encodeURIComponent(t.externalPostId);
    let base: Record<string, any>;
    try {
      base = await metaGraph(`/${id}?fields=like_count,comments_count,media_type`, { token: t.token });
    } catch (e) {
      if (isPermission(e)) throw new InsightsUnavailable("Instagram hasn't allowed reading this post's numbers yet.");
      throw e;
    }
    const isVideo = t.mediaKind === "video" || base.media_type === "VIDEO" || base.media_type === "REELS";
    const ins = await soft(() => metaGraph(`/${id}/insights?metric=reach,saved,shares,views`, { token: t.token }));
    const m = metricMap(ins?.data);
    return { ...EMPTY, likes: num(base.like_count), comments: num(base.comments_count), reach: m.reach ?? null, saves: m.saved ?? null, shares: m.shares ?? null, impressions: m.views ?? null, videoViews: isVideo ? (m.views ?? null) : null };
  }
}

const tiktokBase = () => (process.env.TIKTOK_API_BASE_URL || "https://open.tiktokapis.com").replace(/\/+$/, "");

// تيك توك: /v2/video/query محتاج صلاحية video.list (لو مش موجودة = "مش متاحة")
export class TikTokInsightsSource implements InsightsSource {
  async fetch(t: InsightTarget): Promise<InsightNumbers> {
    let res: Response;
    try {
      res = await fetch(`${tiktokBase()}/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count`, {
        method: "POST",
        headers: { Authorization: `Bearer ${t.token}`, "Content-Type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ filters: { video_ids: [t.externalPostId] } }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new SocialPlatformError(`Couldn't reach TikTok: ${(err as Error).message}`);
    }
    const d = (await res.json().catch(() => ({}))) as Record<string, any>;
    const code = d.error?.code;
    if (code === "scope_not_authorized" || code === "scope_permission_missed" || res.status === 403) throw new InsightsUnavailable("TikTok hasn't allowed reading video numbers — reconnect TikTok after the app is approved.");
    if (code === "access_token_invalid") throw new SocialPlatformError("TikTok needs to be connected again.", true);
    if (!res.ok || (code && code !== "ok")) throw new SocialPlatformError(`TikTok: ${d.error?.message || code || `error ${res.status}`}`);
    const v = (d.data?.videos ?? [])[0];
    if (!v) throw new InsightsUnavailable("TikTok didn't return this video (it may be private or still processing).");
    return { ...EMPTY, likes: num(v.like_count), comments: num(v.comment_count), shares: num(v.share_count), videoViews: num(v.view_count) };
  }
}

export class RoutingInsightsSource implements InsightsSource {
  constructor(private readonly byPlatform: Record<string, InsightsSource>) {}
  fetch(t: InsightTarget) {
    const s = this.byPlatform[t.platform];
    if (!s) return Promise.reject(new InsightsUnavailable("Numbers aren't available for this platform yet."));
    return s.fetch(t);
  }
}
