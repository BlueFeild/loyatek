import { metaGraph, type GraphRequest } from "./meta-graph";
import {
  SocialPlatformError,
  type DiscoveredAccount,
  type InboxAccount,
  type InboxEvent,
  type MetaAccountConnector,
  type MetaConnection,
  type PublishAccount,
  type PublishContent,
  type PublishResult,
  type RecentInbox,
  type SocialInboxGateway,
  type SocialPublisher,
} from "./social-types";

// فيسبوك + انستجرام عن طريق Graph API (نفس تطبيق Meta بتاع المنصة). META_APP_ID / META_APP_SECRET من Railway

export interface MetaSocialOptions {
  // كل قد إيه نسأل انستجرام "الفيديو جهز؟" وأقصى وقت نستنى
  pollMs?: number;
  maxWaitMs?: number;
}

export class MetaSocialGateway implements MetaAccountConnector, SocialPublisher, SocialInboxGateway {
  private readonly pollMs: number;
  private readonly maxWaitMs: number;

  constructor(opts: MetaSocialOptions = {}) {
    this.pollMs = opts.pollMs ?? 4000;
    this.maxWaitMs = opts.maxWaitMs ?? 5 * 60 * 1000;
  }

  private graph(path: string, opts: GraphRequest = {}) {
    return metaGraph(path, opts);
  }

  // ---------- الربط ----------
  async discoverAccounts(login: { code: string } | { accessToken: string }): Promise<DiscoveredAccount[]> {
    return (await this.connect(login)).accounts;
  }

  // الصفحات + توكن المستخدم الطويل (الإعلانات محتاجاه - توكن الصفحة مايعرفش يعمل إعلان)
  async connect(login: { code: string } | { accessToken: string }): Promise<MetaConnection> {
    const appId = process.env.META_APP_ID?.trim();
    const secret = process.env.META_APP_SECRET?.trim();
    let userToken: string;
    if ("code" in login) {
      if (!appId || !secret) throw new SocialPlatformError("Facebook login isn't set up on the server yet.");
      const q = new URLSearchParams({ client_id: appId, client_secret: secret, code: login.code });
      const r = await this.graph(`/oauth/access_token?${q.toString()}`);
      if (typeof r.access_token !== "string") throw new SocialPlatformError("Meta didn't return an access token");
      userToken = r.access_token;
    } else {
      userToken = login.accessToken;
    }

    // توكن طويل (60 يوم) → توكنات الصفحات اللي جاية منه مابتنتهيش
    let userTokenExpiresAt: Date | null = null;
    if (appId && secret) {
      try {
        const q = new URLSearchParams({ grant_type: "fb_exchange_token", client_id: appId, client_secret: secret, fb_exchange_token: userToken });
        const r = await this.graph(`/oauth/access_token?${q.toString()}`);
        if (typeof r.access_token === "string") userToken = r.access_token;
        if (Number(r.expires_in) > 0) userTokenExpiresAt = new Date(Date.now() + Number(r.expires_in) * 1000);
      } catch (err) {
        // توكن جاي من الشاشة: التبديل بسر تطبيقنا هو اللي بيثبت إنه طالع لتطبيقنا (مش من تطبيق تاني) → لازم ينجح
        if (!("code" in login)) throw new SocialPlatformError(`Facebook didn't accept this login — press Connect again. (${(err as Error).message})`);
        console.warn(`[social] long-lived token exchange skipped: ${(err as Error).message}`);
      }
    } else if (!("code" in login)) {
      throw new SocialPlatformError("Facebook login isn't set up on the server yet.");
    }

    const fields = "id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}";
    const r = await this.graph(`/me/accounts?fields=${encodeURIComponent(fields)}&limit=100`, { token: userToken });
    const pages: any[] = Array.isArray(r.data) ? r.data : [];
    const out: DiscoveredAccount[] = [];
    for (const p of pages) {
      if (!p?.id || typeof p.access_token !== "string") continue;
      out.push({
        platform: "FACEBOOK",
        externalId: String(p.id),
        name: String(p.name ?? "Facebook Page"),
        username: null,
        pictureUrl: p.picture?.data?.url ?? null,
        parentId: null,
        accessToken: p.access_token,
        tokenExpiresAt: null,
      });
      const ig = p.instagram_business_account;
      if (ig?.id) {
        out.push({
          platform: "INSTAGRAM",
          externalId: String(ig.id),
          name: String(ig.name || ig.username || "Instagram"),
          username: ig.username ?? null,
          pictureUrl: ig.profile_picture_url ?? null,
          parentId: String(p.id),
          // انستجرام بيتنشر بتوكن الصفحة المتربط بيها
          accessToken: p.access_token,
          tokenExpiresAt: null,
        });
      }
    }
    return { accounts: out, userToken, userTokenExpiresAt };
  }

  // ---------- النشر ----------
  async publish(account: PublishAccount, content: PublishContent): Promise<PublishResult> {
    let result: PublishResult;
    if (account.platform === "FACEBOOK") result = await this.publishFacebook(account, content);
    else if (account.platform === "INSTAGRAM") result = await this.publishInstagram(account, content);
    else throw new SocialPlatformError(`Publishing to ${account.platform} isn't supported yet`);
    const note = await this.addFirstComment(account, result.externalPostId, content);
    return note ? { ...result, note } : result;
  }

  // أول تعليق: بعد ما البوست ينزل. لو فشل البوست يفضل "نزل" وبنقول للتاجر يكتبه بإيده
  private async addFirstComment(a: PublishAccount, postId: string, c: PublishContent): Promise<string | null> {
    const message = c.firstComment?.trim();
    if (!message || c.kind === "story") return null;
    try {
      await this.graph(`/${postId}/comments`, { method: "POST", token: a.accessToken, body: { message } });
      return null;
    } catch (err) {
      return `Published, but the first comment wasn't added: ${(err as Error).message}`;
    }
  }

  // صورة مرفوعة على الصفحة من غير نشر (للألبوم والستوري)
  private async uploadHiddenPhoto(a: PublishAccount, url: string): Promise<string> {
    const r = await this.graph(`/${a.externalId}/photos`, { method: "POST", token: a.accessToken, body: { url, published: false } });
    return String(r.id);
  }

  private async publishFacebook(a: PublishAccount, c: PublishContent): Promise<PublishResult> {
    const token = a.accessToken;
    if (!c.media) {
      const r = await this.graph(`/${a.externalId}/feed`, { method: "POST", token, body: { message: c.caption } });
      return { externalPostId: String(r.id), permalink: `https://www.facebook.com/${r.id}` };
    }
    if (c.kind === "story") {
      if (c.media.kind !== "image") throw new SocialPlatformError("Facebook stories take a photo here — use a reel for the video.");
      const photoId = await this.uploadHiddenPhoto(a, c.media.url);
      const r = await this.graph(`/${a.externalId}/photo_stories`, { method: "POST", token, body: { photo_id: photoId } });
      return { externalPostId: String(r.post_id ?? r.id ?? photoId), permalink: null };
    }
    const items = c.items ?? [];
    if (items.length > 1) {
      const attached: { media_fbid: string }[] = [];
      for (const m of items) attached.push({ media_fbid: await this.uploadHiddenPhoto(a, m.url) });
      const r = await this.graph(`/${a.externalId}/feed`, { method: "POST", token, body: { message: c.caption, attached_media: attached } });
      return { externalPostId: String(r.id), permalink: `https://www.facebook.com/${r.id}` };
    }
    if (c.media.kind === "image") {
      const r = await this.graph(`/${a.externalId}/photos`, { method: "POST", token, body: { url: c.media.url, message: c.caption } });
      const postId = String(r.post_id ?? r.id);
      return { externalPostId: postId, permalink: `https://www.facebook.com/${postId}` };
    }
    const r = await this.graph(`/${a.externalId}/videos`, { method: "POST", token, body: { file_url: c.media.url, description: c.caption } });
    return { externalPostId: String(r.id), permalink: `https://www.facebook.com/${a.externalId}/videos/${r.id}` };
  }

  private async publishInstagram(a: PublishAccount, c: PublishContent): Promise<PublishResult> {
    if (!c.media) throw new SocialPlatformError("Instagram needs a photo or a video.");
    const token = a.accessToken;
    const items = c.items ?? [];
    let body: Record<string, unknown>;
    if (c.kind === "story") body = { media_type: "STORIES", ...(c.media.kind === "image" ? { image_url: c.media.url } : { video_url: c.media.url }) };
    else if (items.length > 1) {
      // ألبوم: حاوية لكل صورة، وبعدين حاوية CAROUSEL بالترتيب
      const children: string[] = [];
      for (const m of items) {
        const child = await this.graph(`/${a.externalId}/media`, { method: "POST", token, body: { image_url: m.url, is_carousel_item: true } });
        children.push(String(child.id));
      }
      for (const id of children) await this.waitUntilReady(id, token);
      body = { media_type: "CAROUSEL", children: children.join(","), caption: c.caption };
    } else body = c.media.kind === "image" ? { image_url: c.media.url, caption: c.caption } : { media_type: "REELS", video_url: c.media.url, caption: c.caption, share_to_feed: true };
    const container = await this.graph(`/${a.externalId}/media`, { method: "POST", token, body });
    const containerId = String(container.id);
    await this.waitUntilReady(containerId, token);
    const published = await this.graph(`/${a.externalId}/media_publish`, { method: "POST", token, body: { creation_id: containerId } });
    const mediaId = String(published.id);
    let permalink: string | null = null;
    try {
      const m = await this.graph(`/${mediaId}?fields=permalink`, { token });
      permalink = typeof m.permalink === "string" ? m.permalink : null;
    } catch {
      // البوست نزل خلاص - اللينك مش ضروري
    }
    return { externalPostId: mediaId, permalink };
  }

  // ---------- صندوق التعليقات والرسايل ----------

  // الصفحة لازم "تشترك" في تطبيقنا عشان Meta تبعت تعليقاتها ورسايلها على الـ webhook
  async subscribePage(pageId: string, pageToken: string): Promise<void> {
    await this.graph(`/${pageId}/subscribed_apps`, { method: "POST", token: pageToken, body: { subscribed_fields: "feed,messages" } });
  }

  async replyToComment(a: InboxAccount, commentId: string, text: string) {
    // فيسبوك: تعليق على التعليق. انستجرام: endpoint اسمه replies
    const path = a.platform === "INSTAGRAM" ? `/${commentId}/replies` : `/${commentId}/comments`;
    const r = await this.graph(path, { method: "POST", token: a.accessToken, body: { message: text } });
    return { id: String(r.id) };
  }

  async sendDirectMessage(a: InboxAccount, recipientId: string, text: string) {
    // رسايل انستجرام بتتبعت عن طريق صفحة فيسبوك المربوطة بيه
    const pageId = a.platform === "INSTAGRAM" ? a.parentId : a.externalId;
    if (!pageId) throw new SocialPlatformError("This Instagram account isn't linked to a Facebook Page — connect it again.");
    const r = await this.graph(`/${pageId}/messages`, {
      method: "POST",
      token: a.accessToken,
      body: { recipient: { id: recipientId }, messaging_type: "RESPONSE", message: { text } },
    });
    return { id: String(r.message_id ?? r.id) };
  }

  // زراير رد سريع: لحد 13، والعنوان لحد 20 حرف (حدود Meta)
  async sendQuickReplies(a: InboxAccount, recipientId: string, text: string, options: { id: string; title: string }[]) {
    const pageId = a.platform === "INSTAGRAM" ? a.parentId : a.externalId;
    if (!pageId) throw new SocialPlatformError("This Instagram account isn't linked to a Facebook Page — connect it again.");
    const quick_replies = options.slice(0, 13).map((o) => ({ content_type: "text", title: o.title.slice(0, 20), payload: o.id.slice(0, 1000) }));
    const r = await this.graph(`/${pageId}/messages`, {
      method: "POST",
      token: a.accessToken,
      body: { recipient: { id: recipientId }, messaging_type: "RESPONSE", message: { text: text.slice(0, 1000), quick_replies } },
    });
    return { id: String(r.message_id ?? r.id) };
  }

  async privateReply(a: InboxAccount, commentId: string, text: string) {
    // فيسبوك وانستجرام الاتنين: من الصفحة، والمستلم = رقم التعليق (Meta بتوصّلها لصاحبه)
    const pageId = a.platform === "INSTAGRAM" ? a.parentId : a.externalId;
    if (!pageId) throw new SocialPlatformError("This Instagram account isn't linked to a Facebook Page — connect it again.");
    const r = await this.graph(`/${pageId}/messages`, { method: "POST", token: a.accessToken, body: { recipient: { comment_id: commentId }, message: { text } } });
    return { id: String(r.message_id ?? r.id) };
  }

  async lookupName(a: InboxAccount, userId: string): Promise<string | null> {
    const fields = a.platform === "INSTAGRAM" ? "name,username" : "name";
    const r = await this.graph(`/${encodeURIComponent(userId)}?fields=${fields}`, { token: a.accessToken });
    const name = (a.platform === "INSTAGRAM" ? r.username ?? r.name : r.name) as unknown;
    return typeof name === "string" && name ? name : null;
  }

  async fetchRecent(a: InboxAccount): Promise<RecentInbox> {
    if (a.platform !== "FACEBOOK" && a.platform !== "INSTAGRAM") return { events: [], warnings: [] };
    const parts = a.platform === "FACEBOOK" ? [this.fbComments(a), this.conversations(a, a.externalId, "messenger")] : [this.igComments(a), this.conversations(a, a.parentId, "instagram")];
    const results = await Promise.allSettled(parts);
    const ok = results.filter((r): r is PromiseFulfilledResult<InboxEvent[]> => r.status === "fulfilled");
    // جزء فشل (صلاحية الرسايل لسه مش متاحة مثلًا) مايوقفش الباقي
    if (ok.length === 0) throw (results[0] as PromiseRejectedResult).reason;
    const warnings = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => (r.reason instanceof Error ? r.reason.message : "failed"));
    return { events: ok.flatMap((r) => r.value), warnings };
  }

  private async fbComments(a: InboxAccount): Promise<InboxEvent[]> {
    const posts = await this.graph(`/${a.externalId}/posts?fields=id,message&limit=10`, { token: a.accessToken });
    const out: InboxEvent[] = [];
    for (const p of Array.isArray(posts.data) ? posts.data : []) {
      const fields = encodeURIComponent("id,message,from{id,name},created_time,parent{id}");
      const r = await this.graph(`/${p.id}/comments?fields=${fields}&filter=stream&limit=50`, { token: a.accessToken });
      for (const c of Array.isArray(r.data) ? r.data : []) {
        if (!c?.id || !c.message) continue;
        const parent = c.parent?.id ? String(c.parent.id) : null;
        out.push({
          platform: "FACEBOOK",
          accountExternalId: a.externalId,
          kind: "COMMENT",
          direction: c.from?.id === a.externalId ? "OUT" : "IN",
          externalId: String(c.id),
          threadKey: parent ?? String(c.id),
          parentExternalId: parent,
          postExternalId: String(p.id),
          postCaption: typeof p.message === "string" ? p.message.slice(0, 500) : null,
          authorId: c.from?.id ?? null,
          authorName: c.from?.name ?? null,
          text: String(c.message),
          createdAt: new Date(c.created_time ?? Date.now()),
        });
      }
    }
    return out;
  }

  private async igComments(a: InboxAccount): Promise<InboxEvent[]> {
    const media = await this.graph(`/${a.externalId}/media?fields=id,caption&limit=10`, { token: a.accessToken });
    const out: InboxEvent[] = [];
    const one = (c: any, mediaId: string, caption: string | null, parent: string | null): InboxEvent => ({
      platform: "INSTAGRAM",
      accountExternalId: a.externalId,
      kind: "COMMENT",
      direction: c.from?.id === a.externalId ? "OUT" : "IN",
      externalId: String(c.id),
      threadKey: parent ?? String(c.id),
      parentExternalId: parent,
      postExternalId: mediaId,
      postCaption: caption,
      authorId: c.from?.id ?? null,
      authorName: c.username ?? c.from?.username ?? null,
      text: String(c.text),
      createdAt: new Date(c.timestamp ?? Date.now()),
    });
    for (const m of Array.isArray(media.data) ? media.data : []) {
      const caption = typeof m.caption === "string" ? m.caption.slice(0, 500) : null;
      const fields = encodeURIComponent("id,text,username,from{id,username},timestamp,replies{id,text,username,from{id,username},timestamp}");
      const r = await this.graph(`/${m.id}/comments?fields=${fields}&limit=50`, { token: a.accessToken });
      for (const c of Array.isArray(r.data) ? r.data : []) {
        if (!c?.id || !c.text) continue;
        out.push(one(c, String(m.id), caption, null));
        for (const rep of Array.isArray(c.replies?.data) ? c.replies.data : []) if (rep?.id && rep.text) out.push(one(rep, String(m.id), caption, String(c.id)));
      }
    }
    return out;
  }

  private async conversations(a: InboxAccount, pageId: string | null, platform: "messenger" | "instagram"): Promise<InboxEvent[]> {
    if (!pageId) return [];
    const fields = encodeURIComponent("participants,messages.limit(20){id,message,from,created_time}");
    const r = await this.graph(`/${pageId}/conversations?platform=${platform}&fields=${fields}&limit=20`, { token: a.accessToken });
    const out: InboxEvent[] = [];
    for (const conv of Array.isArray(r.data) ? r.data : []) {
      const people: any[] = Array.isArray(conv.participants?.data) ? conv.participants.data : [];
      const customer = people.find((p) => p?.id && p.id !== a.externalId && p.id !== pageId);
      if (!customer) continue;
      for (const m of Array.isArray(conv.messages?.data) ? conv.messages.data : []) {
        if (!m?.id || !m.message) continue;
        const fromUs = m.from?.id === a.externalId || m.from?.id === pageId;
        out.push({
          platform: a.platform === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK",
          accountExternalId: a.externalId,
          kind: "DM",
          direction: fromUs ? "OUT" : "IN",
          externalId: String(m.id),
          threadKey: String(customer.id),
          parentExternalId: null,
          postExternalId: null,
          postCaption: null,
          authorId: m.from?.id ?? null,
          authorName: fromUs ? null : (customer.name ?? customer.username ?? m.from?.name ?? m.from?.username ?? null),
          text: String(m.message),
          createdAt: new Date(m.created_time ?? Date.now()),
        });
      }
    }
    return out;
  }

  // انستجرام بيجهّز الملف الأول (الفيديو ممكن ياخد دقيقة أو اتنين)
  private async waitUntilReady(containerId: string, token: string) {
    const deadline = Date.now() + this.maxWaitMs;
    for (;;) {
      const s = await this.graph(`/${containerId}?fields=status_code,status`, { token });
      if (s.status_code === "FINISHED" || s.status_code === "PUBLISHED" || s.status_code === undefined) return;
      if (s.status_code === "ERROR" || s.status_code === "EXPIRED") {
        throw new SocialPlatformError(`Instagram couldn't process the file${s.status ? ` (${s.status})` : ""}. Check the size and format and try again.`);
      }
      if (Date.now() >= deadline) throw new SocialPlatformError("Instagram took too long to process the file — try again.");
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }
}
