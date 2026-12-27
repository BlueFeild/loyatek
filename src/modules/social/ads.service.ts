import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { isCurrencyCode, rateFor, type Rates } from "../../utils/money";
import { AD_LIMITS, statusFromMeta, toMinorUnits, type AdObjective, type AdsPlatform, type AdTargeting } from "./ads-types";
import type { AdCampaignRow, AdsStore, BoostTarget } from "./ads.repository";
import { SocialPlatformError } from "./social-types";
import { decryptToken, encryptToken } from "./token-crypto";
import { adResults, presetDailies, presetDaily, type BudgetPreset } from "./ads-presets";

// حدود الإعلانات من السوبر أدمن (platform_settings)
export interface AdsLimits {
  maxDailyBudgetUsd: number;
  maxDays: number;
}

export interface AdsServiceOptions {
  limits: () => Promise<AdsLimits>;
  rates: () => Promise<Rates>;
  // لينك عام لملف البوست (Meta بتنزّل الصورة منه لإعلان واتساب)
  publicMediaUrl?: (publicKey: string) => string;
  // إعلان واتساب محتاج رقم واتساب متوصل في الشركة
  whatsappReady?: (tenantId: string) => Promise<boolean>;
  now?: () => Date;
}

export interface BoostInput {
  // واحد من الاتنين: منشور اتنشر، أو صورة مرفوعة على أكونت محدد
  targetId?: string;
  upload?: { accountId: string; mediaId: string; caption: string };
  adAccountId: string;
  objective: AdObjective;
  // يا رقم بإيده (Custom) يا اختيار جاهز (صغير / متوسط / كبير) - السيرفر بيحسبه بنفسه
  dailyBudget?: number;
  budgetPreset?: BudgetPreset;
  days: number;
  startAt?: Date;
  targeting: AdTargeting;
  // المبلغ اللي التاجر شافه ووافق عليه (الميزانية × الأيام) - لازم يطابق حسابنا
  confirmedTotal: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PAUSABLE = ["ACTIVE", "PENDING_REVIEW", "ISSUE"];
const FINAL = ["FAILED", "CREATING"];

const round2 = (n: number) => Math.round(n * 100) / 100;

// "تمويل بوست" على فيسبوك / انستجرام. الفلوس بتتدفع من حساب إعلانات التاجر نفسه (مش من عندنا)،
// وإحنا بنحمي التاجر: حد أقصى للميزانية والمدة، تأكيد المبلغ قبل الصرف، وسجل لكل حركة
export class SocialAdsService {
  private readonly now: () => Date;

  constructor(
    private readonly store: AdsStore,
    private readonly platform: AdsPlatform,
    private readonly opts: AdsServiceOptions
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  // بيتنده وقت "Connect Facebook & Instagram" - توكن المستخدم الطويل (متشفّر)
  async saveConnection(tenantId: string, userId: string | null, userToken: string, expiresAt: Date | null) {
    await this.store.saveAuth(tenantId, { accessToken: encryptToken(userToken), tokenExpiresAt: expiresAt, connectedById: userId });
  }

  private reconnectError(message = "Your Facebook connection for ads has expired — press “Connect Facebook & Instagram” again.") {
    return new AppError(409, "ADS_RECONNECT", message);
  }

  private async userToken(tenantId: string): Promise<string> {
    const auth = await this.store.getAuth(tenantId);
    if (!auth) throw this.reconnectError("Connect Facebook & Instagram again (and allow ads) to run ads from here.");
    if (auth.tokenExpiresAt && auth.tokenExpiresAt <= this.now()) throw this.reconnectError();
    try {
      return decryptToken(auth.accessToken);
    } catch {
      throw this.reconnectError();
    }
  }

  // أخطاء Meta بكلام التاجر: التوكن انتهى / الصلاحية ناقصة / الباقي زي ما هو
  private friendly(err: unknown): unknown {
    if (!(err instanceof SocialPlatformError)) return err;
    if (err.needsReconnect) return this.reconnectError();
    if (/whatsapp/i.test(err.message)) {
      return new ValidationError(`Meta: ${err.message} — make sure your WhatsApp Business number is linked to this Facebook Page (Page settings → Linked accounts → WhatsApp).`);
    }
    if (err.platformCode === 200 || err.platformCode === 10 || err.platformCode === 294) {
      return this.reconnectError("Meta didn't allow ads for this connection yet — press “Connect Facebook & Instagram” again and allow ads (manage ads) in the Meta window.");
    }
    return err;
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw this.friendly(err);
    }
  }

  // الحد الأقصى/الأدنى للميزانية اليومية بعملة حساب الإعلانات
  private async budgetRange(currency: string) {
    if (currency !== "USD" && !isCurrencyCode(currency)) {
      throw new ValidationError(`Ad accounts in ${currency} aren't supported yet — use an ad account in USD, QAR or another Gulf currency.`);
    }
    const [limits, rates] = await Promise.all([this.opts.limits(), this.opts.rates()]);
    const rate = rateFor(currency, rates);
    return {
      rate,
      min: Math.ceil(AD_LIMITS.minDailyUsd * rate * 100) / 100,
      max: Math.floor(limits.maxDailyBudgetUsd * rate * 100) / 100,
      maxDays: limits.maxDays,
    };
  }

  async overview(tenantId: string) {
    const [auth, limits] = await Promise.all([this.store.getAuth(tenantId), this.opts.limits()]);
    const expired = Boolean(auth?.tokenExpiresAt && auth.tokenExpiresAt <= this.now());
    return { connected: Boolean(auth) && !expired, expired, limits: { maxDailyBudgetUsd: limits.maxDailyBudgetUsd, maxDays: limits.maxDays, minDailyUsd: AD_LIMITS.minDailyUsd } };
  }

  async adAccounts(tenantId: string) {
    const token = await this.userToken(tenantId);
    const accounts = await this.call(() => this.platform.listAdAccounts(token));
    const out = [];
    for (const a of accounts) {
      const supported = a.currency === "USD" || isCurrencyCode(a.currency);
      const range = supported ? await this.budgetRange(a.currency) : null;
      out.push({ ...a, supported, minDaily: range?.min ?? null, maxDaily: range?.max ?? null, maxDays: range?.maxDays ?? null, presets: range ? presetDailies(range.rate, range) : null });
    }
    return out;
  }

  async searchCities(tenantId: string, query: string) {
    const token = await this.userToken(tenantId);
    return this.call(() => this.platform.searchCities(token, query));
  }

  // مصدر الإعلان: منشور موجود، أو صورة مرفوعة (رقمها عندنا بيبدأ بـ upload: عشان قفل الضغطة المكررة والسجل)
  private async source(tenantId: string, input: BoostInput): Promise<BoostTarget> {
    if (input.upload) {
      const u = await this.store.uploadSource(tenantId, input.upload.accountId, input.upload.mediaId);
      if (!u) throw new NotFoundError("Account or photo not found");
      if (u.media.kind !== "image") throw new ValidationError("Upload a photo for the ad — for a video ad, publish the video first and choose it.");
      return { ...u, targetId: "", status: "PUBLISHED", externalPostId: `upload:${input.upload.mediaId}`, permalink: null, caption: input.upload.caption };
    }
    const target = input.targetId ? await this.store.boostTarget(tenantId, input.targetId) : null;
    if (!target) throw new NotFoundError("Post not found");
    return target;
  }

  async boost(tenantId: string, userId: string | null, input: BoostInput) {
    const now = this.now();
    const target = await this.source(tenantId, input);
    if (target.platform !== "FACEBOOK" && target.platform !== "INSTAGRAM") throw new ValidationError("Only Facebook and Instagram posts can be boosted for now.");
    if (target.status !== "PUBLISHED" || !target.externalPostId) throw new ValidationError("Only a published post can be boosted.");
    if (target.story) throw new ValidationError("A story can't be boosted — pick a normal post, album or reel.");
    if (target.accountStatus !== "ACTIVE") throw new ValidationError("This page needs to be connected again before you can boost its posts.");
    const pageId = target.platform === "INSTAGRAM" ? target.accountParentId : target.accountExternalId;
    if (!pageId) throw new ValidationError("This Instagram account isn't linked to a Facebook Page — connect it again.");
    if (input.objective === "WHATSAPP") {
      if (this.opts.whatsappReady && !(await this.opts.whatsappReady(tenantId))) {
        throw new ValidationError("Connect your WhatsApp number first (WhatsApp page → connection) — the ad opens a chat with it.");
      }
      if (!target.media) throw new ValidationError("A WhatsApp ad needs a post with a photo or a video.");
      if (target.platform === "INSTAGRAM" && target.media.kind !== "image") throw new ValidationError("For Instagram, WhatsApp ads work with photo posts — pick a photo post or use the Facebook video post.");
    }

    // المدة والميعاد
    const days = input.days;
    const startAt = input.startAt && input.startAt > now ? input.startAt : now;
    if (startAt.getTime() - now.getTime() > 30 * DAY_MS) throw new ValidationError("The ad can start at most 30 days from today.");
    const endAt = new Date(startAt.getTime() + days * DAY_MS);

    const token = await this.userToken(tenantId);
    const adAccount = (await this.call(() => this.platform.listAdAccounts(token))).find((a) => a.id === input.adAccountId);
    if (!adAccount) throw new ValidationError("That ad account isn't available on your Meta connection.");
    if (!adAccount.active) throw new ValidationError(`This ad account can't run ads right now (${adAccount.statusText}).`);

    // حماية الفلوس: الحد الأدنى والأقصى + المدة + المبلغ اللي اتأكد
    const range = await this.budgetRange(adAccount.currency);
    if (days < 1 || days > range.maxDays) throw new ValidationError(`An ad can run between 1 and ${range.maxDays} days.`);
    if (input.dailyBudget === undefined && !input.budgetPreset) throw new ValidationError("Choose a daily budget.");
    const daily = input.budgetPreset ? presetDaily(input.budgetPreset, range.rate, range) : round2(input.dailyBudget!);
    if (daily < range.min) throw new ValidationError(`The daily budget must be at least ${range.min} ${adAccount.currency}.`);
    if (daily > range.max) throw new ValidationError(`The daily budget can't be more than ${range.max} ${adAccount.currency} (platform limit).`);
    const total = round2(daily * days);
    if (Math.abs(round2(input.confirmedTotal) - total) > 0.005) {
      throw new ValidationError(`Please confirm the total again: ${total} ${adAccount.currency} (${daily} × ${days} days).`);
    }
    if (await this.store.creatingSince(tenantId, target.externalPostId, new Date(now.getTime() - AD_LIMITS.duplicateWindowMs))) {
      throw new AppError(409, "BOOST_IN_PROGRESS", "This post is already being boosted — wait a moment and refresh.");
    }

    const id = await this.store.createCampaign({
      tenantId,
      accountId: target.accountId,
      platform: target.platform,
      postExternalId: target.externalPostId,
      permalink: target.permalink,
      caption: target.caption ? target.caption.slice(0, 500) : null,
      adAccountId: adAccount.id,
      adAccountName: adAccount.name,
      currency: adAccount.currency,
      objective: input.objective,
      dailyBudget: daily,
      startAt,
      endAt,
      targeting: input.targeting,
      createdById: userId,
    });
    const details = { dailyBudget: daily, days, total, currency: adAccount.currency, objective: input.objective, adAccountId: adAccount.id };
    try {
      const ids = await this.call(() =>
        this.platform.createBoost(token, {
          adAccountId: adAccount.id,
          name: `BlueField boost · ${target.accountName} · ${now.toISOString().slice(0, 10)}`,
          objective: input.objective,
          platform: target.platform as "FACEBOOK" | "INSTAGRAM",
          pageId,
          instagramUserId: target.platform === "INSTAGRAM" ? target.accountExternalId : null,
          postExternalId: input.upload ? null : target.externalPostId!,
          caption: target.caption || null,
          mediaUrl: target.media && this.opts.publicMediaUrl ? this.opts.publicMediaUrl(target.media.publicKey) : null,
          mediaKind: target.media ? (target.media.kind === "video" ? "VIDEO" : "IMAGE") : null,
          dailyBudgetMinor: toMinorUnits(daily),
          startAt,
          endAt,
          targeting: input.targeting,
        })
      );
      await this.store.updateCampaign(id, {
        status: "PENDING_REVIEW",
        metaStatus: "PENDING_REVIEW",
        metaCampaignId: ids.campaignId,
        metaAdSetId: ids.adSetId,
        metaCreativeId: ids.creativeId,
        metaAdId: ids.adId,
        syncedAt: now,
      });
      await this.store.addEvent({ tenantId, campaignId: id, userId, action: "CREATED", details });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Meta refused the ad";
      await this.store.updateCampaign(id, { status: "FAILED", error: message });
      await this.store.addEvent({ tenantId, campaignId: id, userId, action: "FAILED", details: { ...details, error: message } });
      throw err;
    }
    return this.view((await this.store.getCampaign(tenantId, id))!);
  }

  // الأرقام والحالة من Meta (لو أقدم من 10 دقايق، أو force)
  private async refresh(c: AdCampaignRow, token: string | null, force: boolean): Promise<AdCampaignRow> {
    if (!token || !c.metaAdId || !c.metaCampaignId || FINAL.includes(c.status)) return c;
    const now = this.now();
    // إعلان خلص: نجيب أرقامه النهائية مرة بعد ما يخلص بيوم وخلاص
    if (c.status === "COMPLETED" && c.syncedAt && c.syncedAt.getTime() > c.endAt.getTime() + DAY_MS) return c;
    if (!force && c.syncedAt && now.getTime() - c.syncedAt.getTime() < AD_LIMITS.refreshAfterMs) return c;
    try {
      const [state, insights] = await Promise.all([this.platform.getState(token, c.metaAdId), this.platform.getInsights(token, c.metaCampaignId)]);
      const patch = { status: statusFromMeta(state.metaStatus, c.endAt, now), metaStatus: state.metaStatus, reviewFeedback: state.reviewFeedback, ...insights, syncedAt: now };
      await this.store.updateCampaign(c.id, patch);
      return { ...c, ...patch };
    } catch (err) {
      console.warn(`[social-ads] refreshing ${c.id} failed: ${(err as Error).message}`);
      return c;
    }
  }

  private async tokenOrNull(tenantId: string) {
    try {
      return await this.userToken(tenantId);
    } catch {
      return null;
    }
  }

  private view(c: AdCampaignRow, rates?: Rates) {
    const days = Math.max(1, Math.round((c.endAt.getTime() - c.startAt.getTime()) / DAY_MS));
    const { tenantId: _t, metaAdSetId: _s, ...rest } = c;
    // النتيجة بكلام عادي (صرف / وصل / رسايل أو ضغطات / تكلفة الواحدة) + بالدولار عشان تتعرض بعملة الشركة
    const results = rates ? adResults(c, rateFor(c.currency, rates)) : null;
    return { ...rest, days, maxTotal: round2(c.dailyBudget * days), results };
  }

  async list(tenantId: string) {
    const rows = await this.store.listCampaigns(tenantId);
    const token = rows.some((r) => !FINAL.includes(r.status)) ? await this.tokenOrNull(tenantId) : null;
    // أول 10 بس بيتحدّثوا في الطلب الواحد (الباقي في المرة الجاية)
    const fresh = await Promise.all(rows.map((r, i) => (i < 10 ? this.refresh(r, token, false) : r)));
    const chats = await this.store.adChats(tenantId, fresh.filter((r) => r.objective === "WHATSAPP" && r.metaAdId).map((r) => r.metaAdId!));
    const rates = await this.opts.rates();
    return { campaigns: fresh.map((r) => ({ ...this.view(r, rates), inboxChats: r.metaAdId ? chats.get(r.metaAdId) ?? 0 : 0 })), overview: await this.overview(tenantId) };
  }

  async get(tenantId: string, id: string) {
    const c = await this.store.getCampaign(tenantId, id);
    if (!c) throw new NotFoundError("Ad not found");
    const fresh = await this.refresh(c, await this.tokenOrNull(tenantId), true);
    return { ...this.view(fresh, await this.opts.rates()), events: await this.store.events(tenantId, id) };
  }

  private async mustGet(tenantId: string, id: string) {
    const c = await this.store.getCampaign(tenantId, id);
    if (!c) throw new NotFoundError("Ad not found");
    if (!c.metaCampaignId || !c.metaAdSetId) throw new ValidationError("This ad was never created at Meta.");
    return c;
  }

  async pause(tenantId: string, userId: string | null, id: string) {
    const c = await this.mustGet(tenantId, id);
    if (!PAUSABLE.includes(c.status)) throw new ValidationError("Only a running ad can be paused.");
    const token = await this.userToken(tenantId);
    await this.call(() => this.platform.setStatus(token, c.metaCampaignId!, "PAUSED"));
    await this.store.updateCampaign(id, { status: "PAUSED", metaStatus: "CAMPAIGN_PAUSED" });
    await this.store.addEvent({ tenantId, campaignId: id, userId, action: "PAUSED" });
    return this.get(tenantId, id);
  }

  async resume(tenantId: string, userId: string | null, id: string) {
    const c = await this.mustGet(tenantId, id);
    if (c.status !== "PAUSED") throw new ValidationError("Only a paused ad can be started again.");
    if (c.endAt <= this.now()) throw new ValidationError("This ad's end date has passed — boost the post again instead.");
    const token = await this.userToken(tenantId);
    await this.call(() => this.platform.setStatus(token, c.metaCampaignId!, "ACTIVE"));
    await this.store.updateCampaign(id, { status: "ACTIVE", metaStatus: "ACTIVE" });
    await this.store.addEvent({ tenantId, campaignId: id, userId, action: "RESUMED" });
    return this.get(tenantId, id);
  }

  async changeBudget(tenantId: string, userId: string | null, id: string, dailyBudget: number) {
    const c = await this.mustGet(tenantId, id);
    if (!PAUSABLE.includes(c.status) && c.status !== "PAUSED") throw new ValidationError("This ad has finished — its budget can't change.");
    const range = await this.budgetRange(c.currency);
    const daily = round2(dailyBudget);
    if (daily < range.min) throw new ValidationError(`The daily budget must be at least ${range.min} ${c.currency}.`);
    if (daily > range.max) throw new ValidationError(`The daily budget can't be more than ${range.max} ${c.currency} (platform limit).`);
    const token = await this.userToken(tenantId);
    await this.call(() => this.platform.setDailyBudget(token, c.metaAdSetId!, toMinorUnits(daily)));
    await this.store.updateCampaign(id, { dailyBudget: daily });
    await this.store.addEvent({ tenantId, campaignId: id, userId, action: "BUDGET_CHANGED", details: { from: c.dailyBudget, to: daily, currency: c.currency } });
    return this.get(tenantId, id);
  }
}
