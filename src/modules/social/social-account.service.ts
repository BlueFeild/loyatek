import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import type { SocialStore } from "./social.repository";
import type { DiscoveredAccount, MetaAccountConnector, OAuthConnector, TikTokConnector } from "./social-types";
import { SocialTokenService } from "./social-token.service";
import { decryptToken, encryptToken } from "./token-crypto";

// لينك ربط تيك توك صالح 15 دقيقة
const TIKTOK_STATE_TTL_MS = 15 * 60 * 1000;

export interface SocialAccountOptions {
  tiktok?: TikTokConnector;
  snapchat?: OAuthConnector;
  tokens?: SocialTokenService;
  // عنوان الباك إند العام (تيك توك بيرجع على /api/public/social/tiktok/callback)
  publicApiBaseUrl?: () => string;
  // عنوان الموقع (بعد ربط تيك توك نرجّع التاجر لصفحة النشر)
  frontendBaseUrl?: () => string;
  // الإعلانات المدفوعة: توكن المستخدم الطويل بيتحفظ هنا وقت الربط
  adsAuth?: { saveConnection(tenantId: string, userId: string | null, userToken: string, expiresAt: Date | null): Promise<void> };
  // Bluesky: handle + App Password
  bluesky?: { connect(handle: string, appPassword: string): Promise<DiscoveredAccount> };
  now?: () => Date;
}

// ربط حسابات السوشيال: التاجر يدوس "Connect Facebook & Instagram"، يختار صفحاته في نافذة Meta،
// والكود بيوصل هنا → بنجيب الصفحات + حسابات انستجرام المتربطة ونحفظها (التوكن متشفّر).
// تيك توك: لينك دخول تيك توك → بيرجع على الـ callback بكود → بنحفظ الحساب
export class SocialAccountService {
  private readonly tiktok?: TikTokConnector;
  private readonly tokens: SocialTokenService;
  private readonly now: () => Date;

  constructor(
    private readonly store: SocialStore,
    private readonly meta: MetaAccountConnector,
    private readonly opts: SocialAccountOptions = {}
  ) {
    this.tiktok = opts.tiktok;
    this.tokens = opts.tokens ?? new SocialTokenService(store);
    this.now = opts.now ?? (() => new Date());
  }

  // الإعدادات العامة لزرار الربط (مفيش أسرار هنا)
  config() {
    const appId = process.env.META_APP_ID?.trim() || null;
    const configId = process.env.META_SOCIAL_CONFIG_ID?.trim() || null;
    const hasSecret = Boolean(process.env.META_APP_SECRET?.trim());
    return {
      meta: {
        enabled: Boolean(appId && configId && hasSecret),
        appId,
        configId,
        graphVersion: (process.env.META_GRAPH_VERSION || "v26.0").trim(),
      },
      tiktok: { enabled: Boolean(this.tiktok?.enabled) },
      snapchat: { enabled: Boolean(this.opts.snapchat?.enabled) },
      bluesky: { enabled: Boolean(this.opts.bluesky) },
    };
  }

  list(tenantId: string) {
    return this.store.listAccounts(tenantId);
  }

  // صفحة/حساب متوصّل في شركة تانية مابيتوصّلش هنا (تدقيق MSG-07): الرسايل والتعليقات بتتوجّه لشركة
  // واحدة بس، فقبل كده آخر شركة توصّل الصفحة كانت بتسحب رسايل العملاء من الشركة الأولى
  private async save(tenantId: string, userId: string | null, found: DiscoveredAccount[]) {
    const taken = new Set(this.store.activeElsewhere ? await this.store.activeElsewhere(tenantId, found) : []);
    const mine = found.filter((a) => !taken.has(a.externalId));
    const skipped = found.filter((a) => taken.has(a.externalId));
    if (!mine.length && skipped.length) {
      throw new AppError(409, "ACCOUNT_CONNECTED_ELSEWHERE", "This account is already connected to another BlueField company. Disconnect it there first, or contact BlueField.");
    }
    await this.store.upsertAccounts(
      tenantId,
      userId,
      mine.map((a) => ({ ...a, accessToken: encryptToken(a.accessToken), refreshToken: a.refreshToken ? encryptToken(a.refreshToken) : null }))
    );
    return { saved: mine, skipped };
  }

  async connectMeta(tenantId: string, userId: string | null, login: { code: string } | { accessToken: string }) {
    const connection = this.meta.connect ? await this.meta.connect(login) : null;
    const found = connection ? connection.accounts : await this.meta.discoverAccounts(login);
    if (found.length === 0) {
      throw new AppError(422, "NO_PAGES", "No Facebook Page was shared — press Connect again and tick your Page (and its Instagram account) in the Meta window.");
    }
    const { saved, skipped } = await this.save(tenantId, userId, found);
    if (connection && this.opts.adsAuth) await this.opts.adsAuth.saveConnection(tenantId, userId, connection.userToken, connection.userTokenExpiresAt);
    // التعليقات والرسايل الجديدة توصل لوحدها (لو فشل، زرار "Check for new" بيجيبها)
    if (this.meta.subscribePage) {
      for (const p of saved.filter((a) => a.platform === "FACEBOOK")) {
        await this.meta.subscribePage(p.externalId, p.accessToken).catch((err) => console.warn(`[social] subscribing page ${p.externalId} to webhooks failed: ${(err as Error).message}`));
      }
    }
    const accounts = await this.store.listAccounts(tenantId);
    const hasInstagram = found.some((a) => a.platform === "INSTAGRAM");
    return {
      accounts,
      connected: saved.length,
      // الصفحة متربطة بس من غير انستجرام بيزنس → نقول للتاجر يربطه من إعدادات الصفحة
      warning: skipped.length
        ? `Not connected (already connected to another BlueField company): ${skipped.map((a) => a.name).join(", ")}`
        : hasInstagram
          ? null
          : "No Instagram business account is linked to these Pages. Link it in Instagram (Settings → Account type → Business) and connect again.",
    };
  }

  // ---------- Bluesky ----------
  async connectBluesky(tenantId: string, userId: string | null, handle: string, appPassword: string) {
    if (!this.opts.bluesky) throw new AppError(503, "BLUESKY_NOT_SET_UP", "Connecting Bluesky isn't switched on yet.");
    const account = await this.opts.bluesky.connect(handle, appPassword);
    await this.save(tenantId, userId, [account]);
    return { accounts: await this.store.listAccounts(tenantId), connected: 1 };
  }

  // ---------- تيك توك ----------
  private tiktokRedirectUri() {
    const configured = process.env.TIKTOK_REDIRECT_URI?.trim();
    if (configured) return configured;
    return `${(this.opts.publicApiBaseUrl ?? (() => "http://localhost:4000"))()}/api/public/social/tiktok/callback`;
  }

  private requireTikTok(): TikTokConnector {
    if (!this.tiktok?.enabled) throw new AppError(503, "TIKTOK_NOT_SET_UP", "Connecting TikTok isn't switched on yet — please contact BlueField support.");
    return this.tiktok;
  }

  // لينك دخول تيك توك. الـ state متشفّر (مين الشركة + صلاحيته) - محدش يقدر يربط حسابه بشركة غيره
  tiktokConnectUrl(tenantId: string, userId: string | null) {
    const tiktok = this.requireTikTok();
    const state = Buffer.from(encryptToken(JSON.stringify({ t: tenantId, u: userId, e: this.now().getTime() + TIKTOK_STATE_TTL_MS }))).toString("base64url");
    return { url: tiktok.authorizeUrl(state, this.tiktokRedirectUri()) };
  }

  // تيك توك رجّع التاجر بكود → نحفظ الحساب ونرجّعه لصفحة النشر (بنتيجة الربط في اللينك)
  async tiktokCallback(query: { code?: string; state?: string; error?: string; error_description?: string }): Promise<string> {
    const back = (params: Record<string, string>) => `${(this.opts.frontendBaseUrl ?? (() => ""))()}/social?${new URLSearchParams({ tool: "publish", ...params }).toString()}`;
    let state: { t: string; u: string | null; e: number };
    try {
      state = JSON.parse(decryptToken(Buffer.from(String(query.state ?? ""), "base64url").toString("utf8")));
    } catch {
      return back({ tiktok_error: "This TikTok link isn't valid — press Connect TikTok again." });
    }
    if (!state?.t || state.e < this.now().getTime()) return back({ tiktok_error: "The TikTok link expired — press Connect TikTok again." });
    if (query.error || !query.code) return back({ tiktok_error: query.error === "access_denied" ? "TikTok connection was cancelled." : `TikTok: ${query.error_description || query.error || "no code returned"}` });
    // مابنحفظش الحساب هنا: الربط بيكمل من لوحة التحكم وصاحبها داخل بحسابه (tiktokComplete).
    // قبل كده أي حد يبعت لينك الربط بتاعه لتاجر تاني، حساب تيك توك بتاع التاني كان بيتربط بشركة المهاجم (تدقيق MSG-02)
    return back({ tiktok_code: query.code, tiktok_state: String(query.state) });
  }

  // الخطوة الأخيرة: لازم نفس الشركة ونفس الشخص اللي بدأ الربط يكونوا داخلين دلوقتي
  async tiktokComplete(tenantId: string, userId: string | null, code: string, rawState: string) {
    let state: { t: string; u: string | null; e: number };
    try {
      state = JSON.parse(decryptToken(Buffer.from(rawState, "base64url").toString("utf8")));
    } catch {
      throw new ValidationError("This TikTok link isn't valid — press Connect TikTok again.");
    }
    if (!state?.t || state.e < this.now().getTime()) throw new ValidationError("The TikTok link expired — press Connect TikTok again.");
    if (state.t !== tenantId || (state.u ?? null) !== (userId ?? null)) {
      throw new AppError(403, "TIKTOK_WRONG_ACCOUNT", "This TikTok connection was started from another account — press Connect TikTok again from here.");
    }
    const account = await this.requireTikTok().exchangeCode(code, this.tiktokRedirectUri());
    await this.save(tenantId, userId, [account]);
    return { accounts: await this.store.listAccounts(tenantId), connected: 1 };
  }

  // ---------- سناب شات (نفس طريقة تيك توك: الربط بيكمل من لوحة التحكم وصاحبها داخل بحسابه) ----------
  private snapchatRedirectUri() {
    return process.env.SNAPCHAT_REDIRECT_URI?.trim() || `${(this.opts.publicApiBaseUrl ?? (() => "http://localhost:4000"))()}/api/public/social/snapchat/callback`;
  }

  private requireSnapchat(): OAuthConnector {
    if (!this.opts.snapchat?.enabled) throw new AppError(503, "SNAPCHAT_NOT_SET_UP", "Connecting Snapchat isn't switched on yet — please contact BlueField support.");
    return this.opts.snapchat;
  }

  // null = لينك بايظ أو تابع لمنصة تانية أو خلص وقته
  private readSnapchatState(raw: string | undefined): { t: string; u: string | null } | null {
    try {
      const s = JSON.parse(decryptToken(Buffer.from(String(raw ?? ""), "base64url").toString("utf8"))) as { p?: string; t?: string; u?: string | null; e?: number };
      return s.p === "SNAPCHAT" && s.t && Number(s.e) >= this.now().getTime() ? { t: s.t, u: s.u ?? null } : null;
    } catch {
      return null;
    }
  }

  snapchatConnectUrl(tenantId: string, userId: string | null) {
    const snapchat = this.requireSnapchat();
    const state = Buffer.from(encryptToken(JSON.stringify({ p: "SNAPCHAT", t: tenantId, u: userId, e: this.now().getTime() + TIKTOK_STATE_TTL_MS }))).toString("base64url");
    return { url: snapchat.authorizeUrl(state, this.snapchatRedirectUri()) };
  }

  snapchatCallback(query: { code?: string; state?: string; error?: string; error_description?: string }): string {
    const back = (params: Record<string, string>) => `${(this.opts.frontendBaseUrl ?? (() => ""))()}/social?${new URLSearchParams({ tool: "accounts", ...params }).toString()}`;
    if (!this.readSnapchatState(query.state)) return back({ snapchat_error: "The Snapchat link expired — press Connect Snapchat again." });
    if (query.error || !query.code) return back({ snapchat_error: !query.error || query.error === "access_denied" ? "Snapchat connection was cancelled." : `Snapchat: ${query.error_description || query.error}` });
    return back({ snapchat_code: query.code, snapchat_state: String(query.state) });
  }

  async snapchatComplete(tenantId: string, userId: string | null, code: string, rawState: string) {
    const state = this.readSnapchatState(rawState);
    if (!state) throw new ValidationError("The Snapchat link expired — press Connect Snapchat again.");
    if (state.t !== tenantId || state.u !== (userId ?? null)) {
      throw new AppError(403, "SNAPCHAT_WRONG_ACCOUNT", "This Snapchat connection was started from another account — press Connect Snapchat again from here.");
    }
    const account = await this.requireSnapchat().exchangeCode(code, this.snapchatRedirectUri());
    await this.save(tenantId, userId, [account]);
    return { accounts: await this.store.listAccounts(tenantId), connected: 1 };
  }

  // بيانات الحساب اللي تيك توك بيطلب نعرضها قبل النشر (مين يقدر يشوف، التعليقات...)
  async tiktokCreatorInfo(tenantId: string, accountId: string) {
    const tiktok = this.requireTikTok();
    const a = await this.store.accountForPublish(accountId);
    if (!a || a.tenantId !== tenantId || a.platform !== "TIKTOK") throw new NotFoundError("TikTok account not found");
    if (a.status !== "ACTIVE") throw new ValidationError("This TikTok account needs to be connected again.");
    try {
      return await tiktok.creatorInfo(await this.tokens.accessToken(a));
    } catch (err) {
      if (err instanceof AppError && (err as { needsReconnect?: boolean }).needsReconnect) await this.store.markAccount(a.id, "NEEDS_RECONNECT", err.message);
      throw err;
    }
  }

  async disconnect(tenantId: string, id: string) {
    if (!(await this.store.disconnectAccount(tenantId, id))) throw new NotFoundError("Account not found");
    return { ok: true };
  }
}
