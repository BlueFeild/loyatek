import crypto from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/db", () => ({ prisma: {} }));
import { SnapchatGateway, encryptForSnapchat, mp4Seconds } from "../modules/social/snapchat.gateway";
import { SocialAccountService } from "../modules/social/social-account.service";
import { SocialPostService } from "../modules/social/social-post.service";
import { buildPlatformCards } from "../modules/social/social-health.service";
import { encryptToken } from "../modules/social/token-crypto";

process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test-refresh-secret";

const ENV = { SNAPCHAT_CLIENT_ID: "cid", SNAPCHAT_CLIENT_SECRET: "sec", SNAPCHAT_API_BASE_URL: "https://snap.test", SNAPCHAT_AUTH_BASE_URL: "https://auth.test" };
const ACCOUNT = { platform: "SNAPCHAT" as const, externalId: "prof-1", username: "karak", accessToken: "tok" };
function mp4(seconds: number) {
  const b = Buffer.alloc(120);
  b.write("mvhd", 8, "latin1");
  b.writeUInt32BE(1000, 24);
  b.writeUInt32BE(seconds * 1000, 28);
  return b;
}

describe("SnapchatGateway (request shapes, fake fetch)", () => {
  const realFetch = globalThis.fetch;
  type Call = { method: string; url: string; auth?: string; body: any };
  let calls: Call[];
  let override: (c: Call) => { status?: number; json?: unknown } | null;

  beforeEach(() => {
    Object.assign(process.env, ENV);
    calls = [];
    override = () => null;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : h["Content-Type"]?.includes("json") ? JSON.parse(String(init.body)) : init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
      const c = { method: init.method ?? "GET", url, auth: h.Authorization, body };
      calls.push(c);
      const p = new URL(url).pathname;
      const r = override(c) ?? {
        json: p.endsWith("/access_token") ? { access_token: "a1", refresh_token: "r1", expires_in: 3600 }
          : p.endsWith("/my_profile") ? { request_status: "SUCCESS", public_profile: { id: "prof-1", display_name: "Karak Cafe", snap_user_name: "karak", logo_urls: { original_logo_url: "https://l/x.png" } } }
          : p.endsWith("/media") ? { request_status: "SUCCESS", media_id: "m1", add_path: "/us/v1/up/m1", finalize_path: "/us/v1/up/m1" }
          : p.endsWith("/spotlights") ? { request_status: "SUCCESS", spotlight_id: "sp1" }
          : { request_status: "SUCCESS", request_id: "rq1" },
      };
      return new Response(JSON.stringify((r as any).json ?? {}), { status: (r as any).status ?? 200 });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(ENV)) delete process.env[k];
  });
  const photo = (data: Buffer, over = {}) => ({ caption: "hi", media: { kind: "image" as const, url: "u", mimeType: "image/jpeg", load: async () => data }, ...over });
  const video = (data: Buffer, over = {}) => ({ caption: "New drink", media: { kind: "video" as const, url: "u", mimeType: "video/mp4", load: async () => data }, ...over });

  it("is off without keys; login link carries scope + state", () => {
    const g = new SnapchatGateway();
    const u = new URL(g.authorizeUrl("st", "https://api.test/cb"));
    expect(u.origin + u.pathname).toBe("https://auth.test/login/oauth2/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({ response_type: "code", client_id: "cid", redirect_uri: "https://api.test/cb", scope: "snapchat-profile-api", state: "st" });
    delete process.env.SNAPCHAT_CLIENT_SECRET;
    expect(g.enabled).toBe(false);
  });

  it("code → tokens → public profile", async () => {
    const a = await new SnapchatGateway().exchangeCode("c1", "https://api.test/cb");
    expect(calls[0].body).toEqual({ client_id: "cid", client_secret: "sec", grant_type: "authorization_code", code: "c1", redirect_uri: "https://api.test/cb" });
    expect(a).toMatchObject({ platform: "SNAPCHAT", externalId: "prof-1", name: "Karak Cafe", username: "karak", accessToken: "a1", refreshToken: "r1" });
  });

  it("keeps the old refresh token when Snapchat doesn't rotate it; a dead one asks to reconnect", async () => {
    override = () => ({ json: { access_token: "a2", expires_in: 3600 } });
    expect(await new SnapchatGateway().refresh("r0")).toMatchObject({ accessToken: "a2", refreshToken: "r0" });
    override = () => ({ status: 400, json: { error: "invalid_grant" } });
    await expect(new SnapchatGateway().refresh("r0")).rejects.toMatchObject({ needsReconnect: true });
  });

  it("photo → encrypted upload → story; the file opens with the key we sent", async () => {
    const data = crypto.randomBytes(5000);
    const r = await new SnapchatGateway().publish(ACCOUNT, photo(data));
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/v1/public_profiles/prof-1/media", "/us/v1/up/m1", "/us/v1/up/m1", "/v1/public_profiles/prof-1/stories"]);
    expect(calls.every((c) => c.auth === "Bearer tok")).toBe(true);
    expect(calls[1].body).toMatchObject({ action: "ADD", part_number: "1" });
    expect(calls[2].body).toEqual({ action: "FINALIZE" });
    const d = crypto.createDecipheriv("aes-256-cbc", Buffer.from(calls[0].body.key, "base64"), Buffer.from(calls[0].body.iv, "base64"));
    const sent = Buffer.from(await (calls[1].body.file as Blob).arrayBuffer());
    expect(Buffer.concat([d.update(sent), d.final()]).equals(data)).toBe(true);
    expect(calls[3].body).toEqual({ media_id: "m1" });
    expect(r).toEqual({ externalPostId: "rq1", permalink: "https://www.snapchat.com/add/karak" });
  });

  it("big files go in numbered parts of at most 32 MB", async () => {
    await new SnapchatGateway().publish(ACCOUNT, photo(Buffer.alloc(33 * 1024 * 1024)));
    const adds = calls.filter((c) => c.body?.action === "ADD");
    expect(adds.map((c) => c.body.part_number)).toEqual(["1", "2"]);
    expect((adds[0].body.file as Blob).size).toBe(32 * 1024 * 1024);
  });

  it("video → Spotlight with the text, or a story when the merchant chose a story", async () => {
    const r = await new SnapchatGateway().publish(ACCOUNT, video(mp4(12)));
    expect(calls.at(-1)).toMatchObject({ url: "https://snap.test/v1/public_profiles/prof-1/spotlights", body: { media_id: "m1", description: "New drink", locale: "en_US" } });
    expect(r.externalPostId).toBe("sp1");
    await new SnapchatGateway().publish(ACCOUNT, video(mp4(12), { kind: "story" }));
    expect(calls.at(-1)!.url).toMatch(/\/stories$/);
  });

  it("Arabic text: falls back only when the language field itself is refused", async () => {
    override = (c) => (c.body?.locale === "ar_SA" ? { status: 400, json: { request_status: "ERROR", error_code: "VALIDATION_ERROR_INVALID_FIELD" } } : null);
    await new SnapchatGateway().publish(ACCOUNT, video(mp4(12), { caption: "مشروب جديد" }));
    expect(calls.filter((c) => c.url.endsWith("/spotlights")).map((c) => c.body.locale)).toEqual(["ar_SA", "en_US"]);
    calls = [];
    override = (c) => (c.url.endsWith("/spotlights") ? { status: 400, json: { request_status: "ERROR", error_code: "MEDIA_INVALID" } } : null);
    await expect(new SnapchatGateway().publish(ACCOUNT, video(mp4(12), { caption: "مشروب جديد" }))).rejects.toThrow(/couldn't use this file/);
    expect(calls.filter((c) => c.url.endsWith("/spotlights"))).toHaveLength(1);
  });

  it("too short a video is refused before anything is uploaded", async () => {
    await expect(new SnapchatGateway().publish(ACCOUNT, video(mp4(3)))).rejects.toThrow(/5 seconds/);
    expect(calls).toHaveLength(0);
    expect(mp4Seconds(Buffer.from("nothing"))).toBeNull();
  });

  it("errors in words the merchant understands; 401 = connect again; the token never goes to another host", async () => {
    override = () => ({ status: 403, json: { request_status: "ERROR", error_code: "AUTHORIZATION_PERMISSION_DENIED" } });
    await expect(new SnapchatGateway().publish(ACCOUNT, photo(Buffer.from("x")))).rejects.toThrow(/isn't allowed to post/);
    override = () => ({ status: 401 });
    await expect(new SnapchatGateway().publish(ACCOUNT, photo(Buffer.from("x")))).rejects.toMatchObject({ needsReconnect: true });
    for (const bad of ["https://evil.test/x", "//evil.test/x", "@evil.test/x", ".evil.test/x"]) {
      calls = [];
      override = (c) => (c.url.endsWith("/media") ? { json: { media_id: "m1", add_path: bad, finalize_path: bad } } : null);
      await expect(new SnapchatGateway().publish(ACCOUNT, photo(Buffer.from("x")))).rejects.toThrow(/didn't accept the file/);
      expect(calls).toHaveLength(1);
    }
  });

  it("different key for every file", () => {
    expect(encryptForSnapchat(Buffer.from("a")).key).not.toBe(encryptForSnapchat(Buffer.from("a")).key);
  });
});

describe("connecting Snapchat", () => {
  const saved: any[] = [];
  const store = { listAccounts: async () => saved, upsertAccounts: async (t: string, _u: unknown, a: any[]) => void saved.push(...a.map((x) => ({ ...x, tenantId: t }))) } as any;
  const snapchat = { enabled: true, authorizeUrl: (s: string, r: string) => `https://x/?state=${encodeURIComponent(s)}&redirect_uri=${encodeURIComponent(r)}`, exchangeCode: async () => ({ platform: "SNAPCHAT", externalId: "p", name: "K", username: "k", pictureUrl: null, parentId: null, accessToken: "plain", tokenExpiresAt: null, refreshToken: "ref" }), refresh: async () => ({}) } as any;
  const service = (over = {}) => new SocialAccountService(store, {} as any, { snapchat, frontendBaseUrl: () => "https://app.test", publicApiBaseUrl: () => "https://api.test", ...over } as any);
  const stateOf = (url: string) => new URL(url).searchParams.get("state")!;

  it("only the company and person who started it can finish, and tokens are stored encrypted", async () => {
    const s = service();
    const { url } = s.snapchatConnectUrl("t1", "u1");
    expect(new URL(url).searchParams.get("redirect_uri")).toBe("https://api.test/api/public/social/snapchat/callback");
    const state = stateOf(url);
    expect(s.snapchatCallback({ code: "c", state })).toContain("https://app.test/social?tool=accounts&snapchat_code=c");
    expect(saved).toHaveLength(0);
    await expect(s.snapchatComplete("t2", "u1", "c", state)).rejects.toMatchObject({ status: 403 });
    await expect(s.snapchatComplete("t1", "u2", "c", state)).rejects.toMatchObject({ status: 403 });
    await s.snapchatComplete("t1", "u1", "c", state);
    expect(saved[0]).toMatchObject({ tenantId: "t1", platform: "SNAPCHAT" });
    expect(saved[0].accessToken).not.toBe("plain");
  });

  it("bad, foreign (TikTok) and cancelled links; not set up", async () => {
    const s = service();
    const tiktokState = Buffer.from(encryptToken(JSON.stringify({ t: "t1", u: "u1", e: Date.now() + 1e6 }))).toString("base64url");
    await expect(s.snapchatComplete("t1", "u1", "c", tiktokState)).rejects.toThrow(/expired/);
    expect(s.snapchatCallback({ code: "c", state: "junk" })).toContain("snapchat_error");
    expect(s.snapchatCallback({ error: "access_denied", state: stateOf(s.snapchatConnectUrl("t1", "u1").url) })).toContain("cancelled");
    expect(() => service({ snapchat: { ...snapchat, enabled: false } }).snapchatConnectUrl("t1", "u1")).toThrow(/isn't switched on/);
  });
});

describe("post rules for Snapchat", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  const make = (mimeType: string) => new SocialPostService({ accountsByIds: async () => [{ id: "a", platform: "SNAPCHAT", status: "ACTIVE" }], mediaRef: async (_t: string, id: string) => ({ id, kind: mimeType.startsWith("video") ? "video" : "image", mimeType, publicKey: "k" }), createPost: async () => "p1", getPost: async () => ({ id: "p1" }) } as any, {} as any, () => "https://api.test");
  const input = (o: object) => ({ caption: "", mediaId: ID, accountIds: ["a"], when: "draft", ...o }) as any;
  it("accepts a photo and a story, refuses text only, MOV, albums and long Spotlight text", async () => {
    await expect(make("image/jpeg").create("t", null, input({ caption: "x".repeat(300) }))).resolves.toBeTruthy();
    await expect(make("video/mp4").create("t", null, input({ options: { kind: "story" } }))).resolves.toBeTruthy();
    await expect(make("image/jpeg").create("t", null, input({ mediaId: null, caption: "hi" }))).rejects.toThrow(/needs a photo or a video/);
    await expect(make("video/quicktime").create("t", null, input({}))).rejects.toThrow(/MP4/);
    await expect(make("video/mp4").create("t", null, input({ caption: "x".repeat(161) }))).rejects.toThrow(/160/);
    await expect(make("image/jpeg").create("t", null, input({ options: { kind: "album", mediaIds: [ID, ID.replace(/1/g, "2")] } }))).rejects.toThrow(/one photo or video/);
  });
});

describe("Snapchat health card", () => {
  it("no expiry warning for the 1-hour token; reconnect button when it breaks; unavailable without keys", () => {
    const now = new Date();
    const acc = { id: "a", platform: "SNAPCHAT", name: "K", username: "k", status: "ACTIVE", lastError: null, tokenExpiresAt: new Date(now.getTime() + 3600_000) } as any;
    const card = (accounts: any[], snapchat: boolean) => buildPlatformCards({ accounts, results: new Map(), config: { meta: true, tiktok: true, bluesky: true, snapchat }, adsExpiresAt: null, now }).find((c) => c.platform === "SNAPCHAT")!;
    expect(card([acc], true)).toMatchObject({ state: "connected", problems: [] });
    expect(card([{ ...acc, status: "NEEDS_RECONNECT" }], true)).toMatchObject({ state: "needs_reconnect", problems: [{ fix: "reconnect_snapchat" }] });
    expect(card([], true).problems[0].fix).toBe("connect_snapchat");
    expect(card([], false).state).toBe("unavailable");
  });
});
