import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/db", () => ({ prisma: {} }));
import { SocialPostService } from "../modules/social/social-post.service";
import { MetaSocialGateway } from "../modules/social/meta-social.gateway";
import { postInputSchema } from "../modules/social/social.schemas";
import { computeBestTime } from "../modules/social/social-health.service";
import { encryptToken } from "../modules/social/token-crypto";
import type { NewPost, SocialStore } from "../modules/social/social.repository";
import type { PublishAccount, PublishContent } from "../modules/social/social-types";

process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-refresh-secret";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FB = uuid(901), IG = uuid(902), TT = uuid(903), BS = uuid(904);
const PLATFORM: Record<string, string> = { [FB]: "FACEBOOK", [IG]: "INSTAGRAM", [TT]: "TIKTOK", [BS]: "BLUESKY" };

// 1-12 صور للشركة t1، 20 فيديو، 50 صورة شركة تانية
function setup(noteFor?: string) {
  let saved: NewPost | null = null;
  const finished: any[] = [];
  const calls: { account: PublishAccount; content: PublishContent }[] = [];
  const ref = (id: string) => {
    const n = Number(id.slice(-3));
    return { id, kind: n === 20 ? ("video" as const) : ("image" as const), mimeType: n === 20 ? "video/mp4" : "image/jpeg", publicKey: `k${n}` };
  };
  const store = {
    accountsByIds: async (_t: string, ids: string[]) => ids.map((id) => ({ id, platform: PLATFORM[id], status: "ACTIVE" })),
    mediaRef: async (t: string, id: string) => (t === "t1" && Number(id.slice(-3)) !== 50 ? ref(id) : null),
    mediaData: async () => Buffer.from("x"),
    createPost: async (p: NewPost) => ((saved = p), "p1"),
    getPost: async () => ({ id: "p1" }),
    claim: async () => true,
    postForPublish: async () => ({ id: "p1", tenantId: "t1", caption: saved!.caption, options: saved!.options, media: saved!.mediaId ? ref(saved!.mediaId) : null, targets: saved!.accountIds.map((a) => ({ id: `tg-${a}`, accountId: a, status: "PENDING" })) }),
    accountForPublish: async (id: string) => ({ id, tenantId: "t1", platform: PLATFORM[id], externalId: `x-${PLATFORM[id]}`, username: null, accessToken: encryptToken("tok"), tokenExpiresAt: null, refreshToken: null, status: "ACTIVE" }),
    finishTarget: async (id: string, r: any) => void finished.push({ id, ...r }),
    finishPost: async (_: string, status: string) => void finished.push({ post: status }),
    markAccount: async () => undefined,
  } as unknown as SocialStore;
  const publisher = { publish: async (account: PublishAccount, content: PublishContent) => (calls.push({ account, content }), { externalPostId: "e1", permalink: null, note: noteFor === account.platform ? "Published, but the first comment wasn't added: no permission" : null }) };
  const service = new SocialPostService(store, publisher, () => "https://api.test");
  const create = async (body: object) => {
    await service.create("t1", "u1", postInputSchema.parse({ caption: "hi", when: "now", accountIds: [FB, IG], ...body }));
    await service.idle();
  };
  return { create, calls, finished, saved: () => saved! };
}

describe("albums, stories and first comment: validation", () => {
  it("keeps the album order, the first photo as the post file, and Instagram copies", async () => {
    const s = setup();
    await s.create({ options: { kind: "album", mediaIds: [uuid(3), uuid(1), uuid(2)], instagramMediaIds: [null, uuid(9), null], firstComment: "  #tags " } });
    expect(s.saved().mediaId).toBe(uuid(3));
    expect(s.saved().options).toEqual({ kind: "album", mediaIds: [uuid(3), uuid(1), uuid(2)], instagramMediaIds: [null, uuid(9), null], firstComment: "#tags" });
    const [fb, ig] = s.calls;
    expect(fb.content.items!.map((m) => m.url.split("/").pop())).toEqual(["k3", "k1", "k2"]);
    expect(ig.content.items!.map((m) => m.url.split("/").pop())).toEqual(["k3", "k9", "k2"]);
    expect(fb.content.firstComment).toBe("#tags");
  });

  it.each([
    ["one photo", { options: { kind: "album", mediaIds: [uuid(1)] } }, /at least 2/],
    ["a video inside", { options: { kind: "album", mediaIds: [uuid(1), uuid(20)] } }, /photos only/],
    ["same photo twice", { options: { kind: "album", mediaIds: [uuid(1), uuid(1)] } }, /twice/],
    ["another company's photo", { options: { kind: "album", mediaIds: [uuid(1), uuid(50)] } }, /wasn't found/],
    ["another company's Instagram copy", { options: { kind: "album", mediaIds: [uuid(1), uuid(2)], instagramMediaIds: [uuid(50), null] } }, /Instagram photo wasn't found/],
    ["many photos in a normal post", { options: { kind: "post", mediaIds: [uuid(1), uuid(2)] } }, /Photo album/],
    ["5 photos on Bluesky", { accountIds: [BS], options: { kind: "album", mediaIds: [1, 2, 3, 4, 5].map(uuid) } }, /Bluesky takes up to 4/],
    ["a reel without video", { mediaId: uuid(1), options: { kind: "reel" } }, /needs a video/],
    ["an empty story", { accountIds: [FB], options: { kind: "story" } }, /story needs/],
    ["a TikTok story", { accountIds: [IG, TT], mediaId: uuid(1), options: { kind: "story" } }, /Facebook, Instagram and Snapchat only/],
    ["a Facebook video story", { accountIds: [FB], mediaId: uuid(20), options: { kind: "story" } }, /take a photo/],
    ["a first comment on Bluesky only", { accountIds: [BS], options: { firstComment: "x" } }, /first comment/i],
  ])("refuses %s", async (_n, body, msg) => {
    await expect(setup().create(body)).rejects.toThrow(msg);
  });

  it("refuses more than 10 photos in the schema", () => {
    const r = postInputSchema.safeParse({ accountIds: [IG], when: "now", options: { kind: "album", mediaIds: Array.from({ length: 11 }, (_, i) => uuid(i + 1)) } });
    expect(r.success).toBe(false);
  });

  it("a failed first comment is a note, the post stays published", async () => {
    const s = setup("INSTAGRAM");
    await s.create({ mediaId: uuid(1), options: { firstComment: "link" } });
    expect(s.finished).toContainEqual(expect.objectContaining({ id: `tg-${FB}`, status: "PUBLISHED", error: null }));
    expect(s.finished).toContainEqual(expect.objectContaining({ id: `tg-${IG}`, status: "PUBLISHED", error: expect.stringContaining("first comment wasn't added") }));
    expect(s.finished).toContainEqual({ post: "PUBLISHED" });
  });
});

describe("Meta payloads", () => {
  let sent: { path: string; body: any }[];
  let failComments = false;
  beforeEach(() => {
    sent = [];
    failComments = false;
    let n = 0;
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      const path = new URL(url).pathname.replace(/^\/v[\d.]+/, "");
      if (init?.method === "POST") sent.push({ path, body: JSON.parse(init.body) });
      if (failComments && path.endsWith("/comments")) return new Response(JSON.stringify({ error: { message: "no permission", code: 200 } }), { status: 400 });
      return new Response(JSON.stringify({ id: `id${++n}`, post_id: path.endsWith("/photo_stories") ? "story9" : undefined, status_code: "FINISHED", permalink: "https://ig/x" }), { status: 200 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const gw = () => new MetaSocialGateway();
  const img = (n: number) => ({ kind: "image" as const, url: `https://m/${n}` });
  const fb = { platform: "FACEBOOK" as const, externalId: "page", accessToken: "t" };
  const ig = { platform: "INSTAGRAM" as const, externalId: "iguser", accessToken: "t" };

  it("Facebook album = hidden photos + one feed post in order, then the first comment", async () => {
    const r = await gw().publish(fb, { caption: "c", media: img(1), items: [img(1), img(2)], kind: "album", firstComment: "hello" });
    expect(sent).toEqual([
      { path: "/page/photos", body: { url: "https://m/1", published: false } },
      { path: "/page/photos", body: { url: "https://m/2", published: false } },
      { path: "/page/feed", body: { message: "c", attached_media: [{ media_fbid: "id1" }, { media_fbid: "id2" }] } },
      { path: "/id3/comments", body: { message: "hello" } },
    ]);
    expect(r).toEqual({ externalPostId: "id3", permalink: "https://www.facebook.com/id3" });
  });

  it("Instagram album = carousel items + CAROUSEL container", async () => {
    await gw().publish(ig, { caption: "c", media: img(1), items: [img(1), img(2)], kind: "album" });
    expect(sent.map((s) => s.path)).toEqual(["/iguser/media", "/iguser/media", "/iguser/media", "/iguser/media_publish"]);
    expect(sent[0].body).toEqual({ image_url: "https://m/1", is_carousel_item: true });
    expect(sent[2].body).toEqual({ media_type: "CAROUSEL", children: "id1,id2", caption: "c" });
  });

  it("stories: Instagram STORIES and Facebook photo_stories, never a comment", async () => {
    await gw().publish(ig, { caption: "c", media: { kind: "video", url: "https://m/v" }, kind: "story", firstComment: "x" });
    expect(sent[0].body).toEqual({ media_type: "STORIES", video_url: "https://m/v" });
    sent = [];
    const r = await gw().publish(fb, { caption: "c", media: img(1), kind: "story", firstComment: "x" });
    expect(sent.map((s) => s.path)).toEqual(["/page/photos", "/page/photo_stories"]);
    expect(r.externalPostId).toBe("story9");
    expect(sent.some((s) => s.path.endsWith("/comments"))).toBe(false);
  });

  it("a refused comment comes back as a note", async () => {
    failComments = true;
    const r = await gw().publish(fb, { caption: "c", media: img(1), firstComment: "x" });
    expect(r.externalPostId).toBeTruthy();
    expect(r.note).toMatch(/first comment wasn't added: no permission/);
  });
});

describe("peak hours map", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  it("usual hours when there is no data, real hours when there is", () => {
    const d = computeBestTime({ posts: [], inbound: [], timezone: "Asia/Qatar", now });
    expect(d.source).toBe("default");
    expect(d.week).toHaveLength(7);
    expect(d.week[4].hours).toContainEqual({ hour: 20, peak: true });
    // 25 رسالة الاثنين 18:00 بتوقيت قطر
    const r = computeBestTime({ posts: [], inbound: Array.from({ length: 25 }, () => new Date("2026-12-14T15:10:00Z")), timezone: "Asia/Qatar", now });
    expect(r.week[1].hours).toEqual([{ hour: 18, peak: true }]);
    expect(r.week[2].hours).toEqual([]);
  });
});
