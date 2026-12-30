import crypto from "crypto";
import {
  SocialPlatformError,
  type DiscoveredAccount,
  type OAuthConnector,
  type PublishAccount,
  type PublishContent,
  type PublishResult,
  type RefreshedTokens,
  type SnapchatProfileReader,
  type SocialPublisher,
} from "./social-types";

// سناب شات: Public Profile API (ستوري + Spotlight على الصفحة العامة للنشاط).
// SNAPCHAT_CLIENT_ID (عام) و SNAPCHAT_CLIENT_SECRET (سر - Railway بس). التطبيق لازم يتعمل من
// Business Manager ← Business Details، وسناب لازم توافق عليه (allowlist) قبل أي نشر.
// SNAPCHAT_API_BASE_URL / SNAPCHAT_AUTH_BASE_URL = سناب وهمي للتجارب المحلية بس.
// المرجع: developers.snap.com/api/marketing-api/Public-Profile-API
const SCOPE = "snapchat-profile-api";
const FETCH_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
// أقصى حجم للجزء الواحد في الرفع
const PART_BYTES = 32 * 1024 * 1024;

export const SNAPCHAT_LIMITS = { descriptionMax: 160, videoMinSec: 5, videoMaxSec: 300 } as const;

const FRIENDLY: Record<string, string> = {
  AUTHORIZATION_PERMISSION_DENIED: "Snapchat refused: BlueField isn't allowed to post to this Public Profile yet, or you aren't an admin of it.",
  MEDIA_INVALID: "Snapchat couldn't use this file. Use a photo up to 4320×7680 or an MP4 video from 5 seconds to 5 minutes.",
  MEDIA_EXPIRED: "The upload to Snapchat expired. Try again.",
  MEDIA_POSTING_ALREADY_IN_PROGRESS: "Snapchat is already posting this file. Check the Snapchat app in a few minutes.",
};

const trimBase = (v: string) => v.replace(/\/+$/, "");
const apiBase = () => trimBase(process.env.SNAPCHAT_API_BASE_URL || "https://businessapi.snapchat.com");
const authBase = () => trimBase(process.env.SNAPCHAT_AUTH_BASE_URL || "https://accounts.snapchat.com");

// سناب بتطلب الملف متشفّر AES-256-CBC (نفس openssl enc -nosalt)، والمفتاح والـ iv بـ base64
export function encryptForSnapchat(data: Buffer) {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv("aes-256-cbc", key, iv);
  return { key: key.toString("base64"), iv: iv.toString("base64"), data: Buffer.concat([c.update(data), c.final()]) };
}

// مدة فيديو MP4 بالثواني من صندوق mvhd (null = ماعرفناش نقراها، فنسيب سناب تحكم)
export function mp4Seconds(b: Buffer): number | null {
  const at = b.indexOf("mvhd", 0, "latin1");
  if (at < 0 || at + 36 > b.length) return null;
  const v1 = b[at + 4] === 1;
  const scale = b.readUInt32BE(at + (v1 ? 24 : 16));
  const duration = v1 ? Number(b.readBigUInt64BE(at + 28)) : b.readUInt32BE(at + 20);
  return scale > 0 && duration > 0 ? duration / scale : null;
}

export class SnapchatGateway implements OAuthConnector, SnapchatProfileReader, SocialPublisher {
  get enabled() {
    return Boolean(process.env.SNAPCHAT_CLIENT_ID?.trim() && process.env.SNAPCHAT_CLIENT_SECRET?.trim());
  }

  private keys() {
    const id = process.env.SNAPCHAT_CLIENT_ID?.trim();
    const secret = process.env.SNAPCHAT_CLIENT_SECRET?.trim();
    if (!id || !secret) throw new SocialPlatformError("Snapchat isn't set up on the server yet.");
    return { id, secret };
  }

  authorizeUrl(state: string, redirectUri: string) {
    const q = new URLSearchParams({ response_type: "code", client_id: this.keys().id, redirect_uri: redirectUri, scope: SCOPE, state });
    return `${authBase()}/login/oauth2/authorize?${q.toString()}`;
  }

  // ---------- طلبات ----------
  private async send(url: string, init: RequestInit, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ res: Response; d: Record<string, any> }> {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      return { res, d: (await res.json().catch(() => ({}))) as Record<string, any> };
    } catch (err) {
      throw new SocialPlatformError(`Couldn't reach Snapchat: ${(err as Error).message}`);
    }
  }

  private async token(params: Record<string, string>) {
    const { id, secret } = this.keys();
    const { res, d } = await this.send(`${authBase()}/login/oauth2/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, client_secret: secret, ...params }).toString(),
    });
    if (!res.ok || typeof d.access_token !== "string") {
      const code = typeof d.error === "string" ? d.error : "";
      throw new SocialPlatformError(`Snapchat: ${d.error_description || code || `error ${res.status}`}`, code === "invalid_grant");
    }
    return { accessToken: d.access_token as string, tokenExpiresAt: new Date(Date.now() + Number(d.expires_in ?? 3600) * 1000), refreshToken: String(d.refresh_token ?? "") };
  }

  private async api(path: string, token: string, init: { method?: string; json?: unknown; form?: FormData } = {}): Promise<Record<string, any>> {
    const { res, d } = await this.send(
      `${apiBase()}${path}`,
      {
        method: init.method ?? (init.json !== undefined || init.form ? "POST" : "GET"),
        headers: { Authorization: `Bearer ${token}`, ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      },
      init.form ? UPLOAD_TIMEOUT_MS : FETCH_TIMEOUT_MS
    );
    if (!res.ok || String(d.request_status ?? "").toUpperCase() === "ERROR") {
      const code = String(d.error_code ?? "");
      throw new SnapchatError(FRIENDLY[code] ?? `Snapchat: ${d.display_message || d.debug_message || code || `error ${res.status}`}`, res.status === 401, code);
    }
    return d;
  }

  // ---------- الربط ----------
  async exchangeCode(code: string, redirectUri: string): Promise<DiscoveredAccount> {
    const t = await this.token({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
    const p = await this.myProfile(t.accessToken);
    return { platform: "SNAPCHAT", externalId: p.id, name: p.name, username: p.username, pictureUrl: p.logoUrl, parentId: null, accessToken: t.accessToken, tokenExpiresAt: t.tokenExpiresAt, refreshToken: t.refreshToken || null, refreshExpiresAt: null };
  }

  async refresh(refreshToken: string): Promise<RefreshedTokens> {
    const t = await this.token({ grant_type: "refresh_token", refresh_token: refreshToken });
    return { accessToken: t.accessToken, tokenExpiresAt: t.tokenExpiresAt, refreshToken: t.refreshToken || refreshToken, refreshExpiresAt: null };
  }

  async myProfile(token: string) {
    const d = await this.api("/v1/public_profiles/my_profile", token);
    const p = d.public_profile ?? {};
    if (!p.id) throw new SocialPlatformError("This Snapchat account has no Public Profile. Create one for your business in Snapchat, then connect again.");
    const username = p.snap_user_name ? String(p.snap_user_name) : null;
    return { id: String(p.id), name: String(p.display_name || username || "Snapchat"), username, logoUrl: (p.logo_urls?.manage_profile_logo_url ?? p.logo_urls?.original_logo_url ?? null) as string | null };
  }

  // ---------- النشر ----------
  // فيديو = Spotlight (إلا لو التاجر اختار ستوري)، صورة = ستوري 24 ساعة (سناب مافيهاش بوست صور دائم)
  async publish(account: PublishAccount, content: PublishContent): Promise<PublishResult> {
    const media = content.media;
    if (!media?.load) throw new SocialPlatformError("Snapchat needs a photo or a video.");
    const bytes = await media.load();
    if (media.kind === "video") {
      const sec = mp4Seconds(bytes);
      if (sec !== null && (sec < SNAPCHAT_LIMITS.videoMinSec || sec > SNAPCHAT_LIMITS.videoMaxSec + 1)) throw new SocialPlatformError("Snapchat videos must be from 5 seconds to 5 minutes long.");
    }
    const base = `/v1/public_profiles/${encodeURIComponent(account.externalId)}`;
    const mediaId = await this.upload(base, account.accessToken, media.kind, bytes);
    const permalink = account.username ? `https://www.snapchat.com/add/${encodeURIComponent(account.username)}` : null;

    if (media.kind === "video" && content.kind !== "story") {
      const description = content.caption.trim();
      if (description.length > SNAPCHAT_LIMITS.descriptionMax) throw new SocialPlatformError(`Snapchat Spotlight text can be up to ${SNAPCHAT_LIMITS.descriptionMax} characters.`);
      const body = { media_id: mediaId, ...(description ? { description } : {}) };
      const post = (locale: string) => this.api(`${base}/spotlights`, account.accessToken, { json: { ...body, locale } });
      const arabic = /[\u0600-\u06FF]/.test(description);
      // en_US هو المثال المكتوب عند سناب. العربي بنجربه الأول، ولو اللغة نفسها اترفضت نكمل بالمضمون
      const d = arabic ? await post("ar_SA").catch((e) => { if (e instanceof SnapchatError && e.code === "VALIDATION_ERROR_INVALID_FIELD") return post("en_US"); throw e; }) : await post("en_US");
      return { externalPostId: String(d.spotlight_id ?? d.request_id ?? mediaId), permalink, note: "Sent to Snapchat Spotlight. Snapchat reviews it before people can see it." };
    }
    const d = await this.api(`${base}/stories`, account.accessToken, { json: { media_id: mediaId } });
    return { externalPostId: String(d.request_id ?? mediaId), permalink };
  }

  private async upload(base: string, token: string, kind: "image" | "video", bytes: Buffer): Promise<string> {
    const enc = encryptForSnapchat(bytes);
    const m = await this.api(`${base}/media`, token, { json: { type: kind === "video" ? "VIDEO" : "IMAGE", name: `bluefield-${Date.now()}`, key: enc.key, iv: enc.iv } });
    const mediaId = String(m.media_id ?? "");
    // المسارات راجعة من سناب: لازم تكون مسار نسبي عشان التوكن مايروحش لعنوان تاني
    const path = (v: unknown) => {
      const p = String(v ?? "");
      if (!mediaId || !/^\/?[A-Za-z0-9][\w\-./]*$/.test(p)) throw new SocialPlatformError("Snapchat didn't accept the file. Try again.");
      return p.startsWith("/") ? p : `/${p}`;
    };
    const addPath = path(m.add_path);
    const donePath = path(m.finalize_path ?? m.add_path);
    for (let i = 0, part = 1; i < enc.data.length; i += PART_BYTES, part++) {
      const form = new FormData();
      form.set("action", "ADD");
      form.set("part_number", String(part));
      form.set("file", new Blob([new Uint8Array(enc.data.subarray(i, i + PART_BYTES))]), "media.enc");
      await this.api(addPath, token, { form });
    }
    const done = new FormData();
    done.set("action", "FINALIZE");
    await this.api(donePath, token, { form: done });
    return mediaId;
  }
}

class SnapchatError extends SocialPlatformError {
  constructor(message: string, needsReconnect: boolean, public readonly code: string) {
    super(message, needsReconnect);
  }
}
