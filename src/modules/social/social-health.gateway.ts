import { metaGraph } from "./meta-graph";
import { SocialPlatformError } from "./social-types";
import type { DiscoveredAccount, TikTokCreatorInfo } from "./social-types";
import type { AccountHealthProbe, ProbeAccount, ProbeResult } from "./social-health.service";

// فحص الحسابات عند المنصات نفسها: التوكن شغال؟ الصفحة لسه معانا؟ انستجرام متربط؟ تيك توك متوافق عليه؟
export interface HealthProbeDeps {
  tiktokCreatorInfo?: (accessToken: string) => Promise<TikTokCreatorInfo>;
  snapchatProfile?: (accessToken: string) => Promise<unknown>;
  blueskyConnect?: (handle: string, appPassword: string) => Promise<DiscoveredAccount>;
}

function reconnect(err: unknown): ProbeResult | null {
  if (err instanceof SocialPlatformError && err.needsReconnect) return { needsReconnect: true, reconnectReason: err.message, problems: [] };
  return null;
}

export class PlatformHealthProbe implements AccountHealthProbe {
  constructor(private readonly deps: HealthProbeDeps = {}) {}

  async check(a: ProbeAccount): Promise<ProbeResult> {
    let token: string;
    try {
      token = await a.readToken();
    } catch (err) {
      return reconnect(err) ?? { needsReconnect: true, reconnectReason: "The saved connection can't be read", problems: [] };
    }
    try {
      if (a.platform === "FACEBOOK") return await this.facebook(a, token);
      if (a.platform === "INSTAGRAM") return await this.instagram(a, token);
      if (a.platform === "TIKTOK") return await this.tiktok(token);
      if (a.platform === "SNAPCHAT") {
        await this.deps.snapchatProfile?.(token);
        return { problems: [] };
      }
      if (a.platform === "BLUESKY") return await this.bluesky(a, token);
      return { problems: [] };
    } catch (err) {
      const r = reconnect(err);
      if (r) return r;
      // 10 / 200 = صلاحية ناقصة في نافذة Meta (التاجر شال علامة وقت الربط)
      if (err instanceof SocialPlatformError && (err.platformCode === 10 || err.platformCode === 200)) {
        return { problems: [{ code: "MISSING_PERMISSION", message: `${a.name}: a permission is missing. Press Connect again and allow everything in the Meta window.`, fix: "meta_permissions", level: "error" }] };
      }
      throw err;
    }
  }

  private async facebook(a: ProbeAccount, token: string): Promise<ProbeResult> {
    const d = await metaGraph(`/${encodeURIComponent(a.externalId)}?fields=id,name,instagram_business_account`, { token });
    const linked = Boolean(d.instagram_business_account?.id);
    return { instagramLinked: linked, problems: [] };
  }

  private async instagram(a: ProbeAccount, token: string): Promise<ProbeResult> {
    await metaGraph(`/${encodeURIComponent(a.externalId)}?fields=id,username`, { token });
    return { problems: [] };
  }

  private async tiktok(token: string): Promise<ProbeResult> {
    if (!this.deps.tiktokCreatorInfo) return { problems: [] };
    const info = await this.deps.tiktokCreatorInfo(token);
    const opts = info.privacyLevelOptions;
    // تطبيقنا لسه ماعداش مراجعة تيك توك → البوست بيظهر لصاحبه بس
    if (opts.length && opts.every((o) => o === "SELF_ONLY")) {
      return { problems: [{ code: "TIKTOK_NOT_APPROVED", message: "TikTok hasn't approved BlueField yet, so posts are only visible to you (private) for now.", fix: "tiktok_review", level: "warning" }] };
    }
    return { problems: [] };
  }

  private async bluesky(a: ProbeAccount, appPassword: string): Promise<ProbeResult> {
    if (!this.deps.blueskyConnect) return { problems: [] };
    try {
      await this.deps.blueskyConnect(a.username || a.externalId, appPassword);
    } catch (err) {
      // Bluesky رفض الـ App Password (اتمسح أو اتغيّر)
      if (err instanceof Error && /didn't accept/i.test(err.message)) return { needsReconnect: true, reconnectReason: "Bluesky didn't accept the App Password anymore", problems: [] };
      throw err;
    }
    return { problems: [] };
  }
}
