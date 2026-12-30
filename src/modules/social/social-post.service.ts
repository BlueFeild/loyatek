import { trackWork } from "../../utils/shutdown";
import crypto from "crypto";
import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import type { MediaRef, PostPatch, SocialStore } from "./social.repository";
import type { PostInput } from "./social.schemas";
import { SOCIAL_LIMITS, SOCIAL_MEDIA_TYPES, SocialPlatformError, type PostOptions, type PublishMedia, type SocialPublisher } from "./social-types";
import { SocialTokenService } from "./social-token.service";
import { SNAPCHAT_LIMITS } from "./snapchat.gateway";
import { BLUESKY_LIMITS, graphemeLength } from "./bluesky.gateway";

// المنصات اللي النشر عليها شغال دلوقتي
const PUBLISHABLE = new Set(["FACEBOOK", "INSTAGRAM", "TIKTOK", "SNAPCHAT", "BLUESKY"]);
const TIKTOK_CAPTION_MAX = 2200;
// أقصى مدة لتكرار البوست
const REPEAT_MAX_DAYS = 366;

// بعد ما بوست يخلص نشر (التكرار + الـ webhooks الخارجية)
export interface PublishHooks {
  afterPublish?(post: { id: string; tenantId: string; status: "PUBLISHED" | "PARTIAL" | "FAILED" }): Promise<void>;
}

// البوستات: كتابة / جدولة / نشر. النشر نفسه دايمًا في الخلفية (انستجرام بياخد وقت مع الفيديو):
// "انشر دلوقتي" = SCHEDULED بميعاد دلوقتي + نبدأ على طول، والـ job بيلم أي بوست جه ميعاده
export class SocialPostService {
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly store: SocialStore,
    private readonly publisher: SocialPublisher,
    // عنوان الباك إند العام (انستجرام لازم يجيب الصورة/الفيديو من لينك على النت)
    private readonly publicBaseUrl: () => string,
    private readonly now: () => Date = () => new Date(),
    private readonly tokens: SocialTokenService = new SocialTokenService(store),
    private readonly hooks: PublishHooks = {}
  ) {}

  // ---------- الملفات ----------
  async uploadMedia(tenantId: string, mimeType: string, data: Buffer) {
    const kind = SOCIAL_MEDIA_TYPES[mimeType];
    if (!kind) throw new ValidationError("Use a JPG or PNG photo, or an MP4 / MOV video.");
    if (data.length === 0) throw new ValidationError("The file is empty");
    const max = kind === "image" ? SOCIAL_LIMITS.imageMaxBytes : SOCIAL_LIMITS.videoMaxBytes;
    if (data.length > max) throw new AppError(413, "FILE_TOO_LARGE", `The file is too large (max ${Math.round(max / 1024 / 1024)} MB).`);
    const publicKey = crypto.randomBytes(24).toString("hex");
    return this.store.saveMedia({ tenantId, kind, mimeType, data, publicKey });
  }

  mediaByKey(publicKey: string) {
    if (!/^[a-f0-9]{48}$/.test(publicKey)) return Promise.resolve(null);
    return this.store.mediaByKey(publicKey);
  }

  // ---------- البوستات ----------
  list(tenantId: string, range: { from?: Date; to?: Date }) {
    return this.store.listPosts(tenantId, range);
  }

  async get(tenantId: string, id: string) {
    const p = await this.store.getPost(tenantId, id);
    if (!p) throw new NotFoundError("Post not found");
    return p;
  }

  async create(tenantId: string, userId: string | null, input: PostInput) {
    const fields = await this.validate(tenantId, input);
    const id = await this.store.createPost({ tenantId, createdById: userId, ...fields });
    if (input.when === "now") this.start(id);
    return this.get(tenantId, id);
  }

  async update(tenantId: string, id: string, input: PostInput) {
    const fields = await this.validate(tenantId, input);
    const patch: PostPatch = fields;
    if (!(await this.store.updatePost(tenantId, id, patch))) {
      throw new AppError(409, "POST_LOCKED", "This post is already published or being published — it can't be edited.");
    }
    if (input.when === "now") this.start(id);
    return this.get(tenantId, id);
  }

  async remove(tenantId: string, id: string) {
    if (!(await this.store.deletePost(tenantId, id))) throw new AppError(409, "POST_LOCKED", "This post is being published right now — try again in a minute.");
    return { ok: true };
  }

  // إعادة نشر الحسابات اللي فشلت بس (اللي نزل مابيتكررش)
  async retry(tenantId: string, id: string) {
    if (!(await this.store.retry(tenantId, id, this.now()))) throw new AppError(409, "NOT_RETRYABLE", "Only failed posts can be retried.");
    this.start(id);
    return this.get(tenantId, id);
  }

  private async validate(tenantId: string, input: PostInput) {
    const now = this.now();
    const caption = input.caption.trim();
    const accountIds = [...new Set(input.accountIds)];
    const accounts = await this.store.accountsByIds(tenantId, accountIds);
    if (accounts.length !== accountIds.length) throw new ValidationError("One of the chosen accounts isn't connected to this company.");
    for (const a of accounts) {
      if (!PUBLISHABLE.has(a.platform)) throw new ValidationError(`Publishing to ${a.platform} isn't available yet.`);
      if (a.status !== "ACTIVE") throw new ValidationError("One of the chosen accounts needs to be connected again (Connect Facebook & Instagram).");
    }

    // الألبوم: كل الملفات لازم تكون بتاعة نفس الشركة، والأول هو mediaId بتاع البوست
    const mediaIds = input.options?.mediaIds?.length ? input.options.mediaIds : input.mediaId ? [input.mediaId] : [];
    if (new Set(mediaIds).size !== mediaIds.length) throw new ValidationError("The same photo is in the album twice.");
    const files: MediaRef[] = [];
    for (const mid of mediaIds) {
      const ref = await this.store.mediaRef(tenantId, mid);
      if (!ref) throw new ValidationError("The photo/video wasn't found — upload it again.");
      files.push(ref);
    }
    const media = files[0] ?? null;
    const kind = input.options?.kind;
    this.checkKind(kind, files, accounts.map((a) => a.platform));
    const toInstagram = accounts.some((a) => a.platform === "INSTAGRAM");
    if (toInstagram && !media) throw new ValidationError("Instagram needs a photo or a video.");
    if (!media && !caption) throw new ValidationError("Write something or add a photo/video.");
    if (toInstagram && caption.length > SOCIAL_LIMITS.instagramCaptionMax) {
      throw new ValidationError(`Instagram captions can be up to ${SOCIAL_LIMITS.instagramCaptionMax} characters.`);
    }
    if (accounts.some((a) => a.platform === "BLUESKY")) {
      if (media?.kind === "video") throw new ValidationError("Bluesky takes text and photos only — remove the video or untick Bluesky.");
      if (graphemeLength(caption) > BLUESKY_LIMITS.textMax) throw new ValidationError(`Bluesky posts can be up to ${BLUESKY_LIMITS.textMax} characters.`);
    }
    if (accounts.some((a) => a.platform === "SNAPCHAT")) {
      if (!media) throw new ValidationError("Snapchat needs a photo or a video.");
      if (files.length > 1) throw new ValidationError("Snapchat takes one photo or video at a time — untick Snapchat or use one photo.");
      if (media.kind === "video" && media.mimeType !== "video/mp4") throw new ValidationError("Snapchat needs an MP4 video — save the video as MP4 or untick Snapchat.");
      if (media.kind === "video" && kind !== "story" && caption.length > SNAPCHAT_LIMITS.descriptionMax) throw new ValidationError(`Snapchat Spotlight text can be up to ${SNAPCHAT_LIMITS.descriptionMax} characters.`);
    }
    const options: PostOptions = {};
    if (kind && kind !== "post") options.kind = kind;
    if (files.length > 1) options.mediaIds = files.map((f) => f.id);
    const firstComment = input.options?.firstComment?.trim();
    if (firstComment && kind !== "story") {
      if (!accounts.some((a) => a.platform === "FACEBOOK" || a.platform === "INSTAGRAM")) throw new ValidationError("The first comment works on Facebook and Instagram only.");
      options.firstComment = firstComment;
    }
    if (accounts.some((a) => a.platform === "TIKTOK")) {
      if (!media) throw new ValidationError("TikTok needs a video or a photo.");
      if (files.some((f) => f.kind === "image" && f.mimeType !== "image/jpeg")) throw new ValidationError("TikTok photos must be JPG — upload the photo again.");
      if (caption.length > TIKTOK_CAPTION_MAX) throw new ValidationError(`TikTok captions can be up to ${TIKTOK_CAPTION_MAX} characters.`);
      const t = input.options?.tiktok;
      // شرط تيك توك: التاجر يختار بنفسه مين يشوف البوست (مفيش اختيار افتراضي)
      if (!t?.privacyLevel) throw new ValidationError("Choose who can see the TikTok post.");
      if (t.brandedContent && t.privacyLevel === "SELF_ONLY") throw new ValidationError("Branded content can't be private on TikTok — choose another “who can see it”.");
      options.tiktok = t;
    }

    // نسخة مقصوصة لانستجرام (المتصفح بيعملها) - لازم تكون صورة بتاعة نفس الشركة
    const igMediaId = input.options?.instagramMediaId;
    if (files.length > 1 && toInstagram && input.options?.instagramMediaIds?.some(Boolean)) {
      const copies: (string | null)[] = [];
      for (let i = 0; i < files.length; i++) {
        const copyId = input.options.instagramMediaIds[i] ?? null;
        const ig = copyId ? await this.store.mediaRef(tenantId, copyId) : null;
        if (copyId && (!ig || ig.kind !== "image")) throw new ValidationError("The Instagram photo wasn't found — upload the photo again.");
        copies.push(ig?.id ?? null);
      }
      options.instagramMediaIds = copies;
    } else if (igMediaId && toInstagram && media?.kind === "image" && files.length === 1) {
      const ig = await this.store.mediaRef(tenantId, igMediaId);
      if (!ig || ig.kind !== "image") throw new ValidationError("The Instagram photo wasn't found — upload the photo again.");
      options.instagramMediaId = ig.id;
    }

    let scheduledAt: Date | null = null;
    if (input.when === "now") scheduledAt = now;
    else if (input.scheduledAt) {
      scheduledAt = input.scheduledAt;
      if (input.when === "schedule") {
        if (scheduledAt.getTime() < now.getTime() - 60_000) throw new ValidationError("The publish time is in the past.");
        if (scheduledAt.getTime() > now.getTime() + SOCIAL_LIMITS.scheduleMaxDays * 86400000) {
          throw new ValidationError(`You can schedule up to ${SOCIAL_LIMITS.scheduleMaxDays} days ahead.`);
        }
      }
    }
    const repeatEvery = input.repeatEvery ?? null;
    let repeatUntil: Date | null = null;
    if (repeatEvery) {
      if (input.when !== "schedule" && input.when !== "now") throw new ValidationError("A repeating post needs a publish time.");
      repeatUntil = input.repeatUntil ?? null;
      const start = scheduledAt ?? now;
      if (repeatUntil && repeatUntil.getTime() <= start.getTime()) throw new ValidationError("“Repeat until” must be after the first publish time.");
      if (repeatUntil && repeatUntil.getTime() > start.getTime() + REPEAT_MAX_DAYS * 86400000) throw new ValidationError("A post can repeat for up to one year.");
    }
    return { caption, mediaId: media?.id ?? null, accountIds, options: Object.keys(options).length ? options : null, status: input.when === "draft" ? ("DRAFT" as const) : ("SCHEDULED" as const), scheduledAt, repeatEvery, repeatUntil };
  }

  // نوع المحتوى مع الملفات والمنصات: بنرفض بوضوح قبل الحفظ بدل ما المنصة ترفض وقت النشر
  private checkKind(kind: PostOptions["kind"], files: MediaRef[], platforms: string[]) {
    const { albumMin, albumMax, blueskyAlbumMax } = SOCIAL_LIMITS;
    if (kind === "album" || files.length > 1) {
      if (kind && kind !== "album") throw new ValidationError("Choose “Photo album” to post more than one photo.");
      if (files.length < albumMin) throw new ValidationError(`An album needs at least ${albumMin} photos.`);
      if (files.length > albumMax) throw new ValidationError(`An album can have up to ${albumMax} photos.`);
      if (files.some((f) => f.kind !== "image")) throw new ValidationError("Albums take photos only — use a reel for the video.");
      if (platforms.includes("BLUESKY") && files.length > blueskyAlbumMax) throw new ValidationError(`Bluesky takes up to ${blueskyAlbumMax} photos — remove some or untick Bluesky.`);
    }
    if (kind === "reel" && files[0]?.kind !== "video") throw new ValidationError("A reel needs a video.");
    if (kind === "story") {
      if (!files.length) throw new ValidationError("A story needs a photo or a video.");
      if (platforms.some((p) => p !== "FACEBOOK" && p !== "INSTAGRAM" && p !== "SNAPCHAT")) throw new ValidationError("Stories can be posted to Facebook, Instagram and Snapchat only — untick the other accounts.");
      if (files[0].kind === "video" && platforms.includes("FACEBOOK")) throw new ValidationError("Facebook stories take a photo here — untick Facebook or use a photo.");
    }
  }

  // الملف زي ما المنصات محتاجاه: لينك عام + تحميل البايتات
  private toPublishMedia(m: MediaRef): PublishMedia {
    return {
      kind: m.kind,
      url: `${this.publicBaseUrl()}/api/public/social/media/${m.publicKey}`,
      mimeType: m.mimeType,
      load: async () => {
        const data = await this.store.mediaData(m.id);
        if (!data) throw new SocialPlatformError("The photo/video file is missing — upload it again.");
        return data;
      },
    };
  }

  // صور الألبوم بالترتيب (نسخة انستجرام المقصوصة لو موجودة)
  private async albumItems(tenantId: string, ids: string[]): Promise<PublishMedia[]> {
    const out: PublishMedia[] = [];
    for (const id of ids) {
      const ref = await this.store.mediaRef(tenantId, id);
      if (!ref) throw new SocialPlatformError("One of the album photos is missing — upload it again.");
      out.push(this.toPublishMedia(ref));
    }
    return out;
  }

  // ---------- النشر ----------
  private start(id: string) {
    if (this.running.has(id)) return;
    const work = this.publishPost(id)
      .catch((err) => console.error(`[social] publishing post ${id} failed:`, err))
      .finally(() => this.running.delete(id));
    this.running.set(id, work);
    void trackWork(work);
  }

  // للاختبارات: نستنى أي نشر شغال في الخلفية
  async idle() {
    await Promise.all([...this.running.values()]);
  }

  // كل البوستات اللي جه ميعادها (الـ job كل دقيقة)
  async runDue(limit = 20) {
    const now = this.now();
    const interrupted = await this.store.expireStale(new Date(now.getTime() - SOCIAL_LIMITS.staleAfterMs));
    const expired = interrupted.length;
    // البوست المتكرر اللي اتقطع: السلسلة تكمّل عادي (قبل كده كانت بتقف من غير ما حد يعرف)
    for (const p of interrupted) await this.afterPublish(p.id, p.tenantId, p.status);
    const ids = await this.store.dueIds(now, limit);
    let published = 0;
    for (const id of ids) {
      if (this.running.has(id)) continue;
      this.start(id);
      await this.running.get(id);
      published++;
    }
    return { expired, started: published };
  }

  async publishPost(id: string): Promise<void> {
    if (!(await this.store.claim(id, this.now()))) return;
    const post = await this.store.postForPublish(id);
    if (!post) return;
    const m = post.media;
    // انستجرام: النسخة المقصوصة لو موجودة (فيسبوك وباقي المنصات بياخدوا الأصل)
    const igRef = post.options?.instagramMediaId ? await this.store.mediaRef(post.tenantId, post.options.instagramMediaId) : null;
    const igMedia = igRef ? this.toPublishMedia(igRef) : null;
    const media = m ? this.toPublishMedia(m) : null;
    const { kind, firstComment } = post.options ?? {};
    // الألبوم بيتحسب بس لو أول صورة فيه هي ملف البوست (لو الملف اتغيّر من مكان تاني = بوست عادي)
    const ids = post.options?.mediaIds;
    const albumIds = m && ids && ids.length > 1 && ids[0] === m.id ? ids : null;

    let ok = 0;
    let failed = 0;
    for (const t of post.targets) {
      if (t.status === "PUBLISHED") {
        ok++;
        continue;
      }
      const account = await this.store.accountForPublish(t.accountId);
      if (!account || account.tenantId !== post.tenantId || account.status !== "ACTIVE" || !account.accessToken) {
        failed++;
        await this.store.finishTarget(t.id, { status: "FAILED", error: "This account needs to be connected again." });
        continue;
      }
      try {
        const accessToken = await this.tokens.accessToken(account);
        const toIg = account.platform === "INSTAGRAM";
        const igIds = post.options?.instagramMediaIds;
        const items = albumIds ? await this.albumItems(post.tenantId, toIg && igIds ? albumIds.map((x, i) => igIds[i] ?? x) : albumIds) : undefined;
        const r = await this.publisher.publish(
          { platform: account.platform, externalId: account.externalId, username: account.username, accessToken },
          {
            caption: post.caption,
            media: items ? items[0] : toIg && igMedia ? igMedia : media,
            options: post.options ?? undefined,
            ...(items ? { items } : {}),
            ...(kind ? { kind } : {}),
            ...(firstComment ? { firstComment } : {}),
          }
        );
        ok++;
        await this.store.finishTarget(t.id, { status: "PUBLISHED", externalPostId: r.externalPostId, permalink: r.permalink, error: r.note ? r.note.slice(0, 500) : null, publishedAt: this.now() });
      } catch (err) {
        failed++;
        const message = err instanceof Error ? err.message : "Publishing failed";
        await this.store.finishTarget(t.id, { status: "FAILED", error: message.slice(0, 500) });
        if (err instanceof SocialPlatformError && err.needsReconnect) await this.store.markAccount(account.id, "NEEDS_RECONNECT", message.slice(0, 500));
      }
    }
    const status = failed === 0 ? "PUBLISHED" : ok === 0 ? "FAILED" : "PARTIAL";
    await this.store.finishPost(id, status, ok > 0 ? this.now() : null);
    await this.afterPublish(id, post.tenantId, status);
  }

  private async afterPublish(id: string, tenantId: string, status: "PUBLISHED" | "PARTIAL" | "FAILED") {
    if (this.hooks.afterPublish) await this.hooks.afterPublish({ id, tenantId, status }).catch((err) => console.warn(`[social] after-publish for ${id} failed: ${(err as Error)?.message}`));
  }
}
