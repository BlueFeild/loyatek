import { describe, expect, it } from "vitest";
import { CreditService } from "../modules/credits/credit.service";
import { ImageStudioService } from "../modules/ai/image-studio.service";
import { VideoStudioService } from "../modules/ai/video-studio.service";
import { FakeVideoGenerator } from "../modules/ai/fake-media-providers";
import { SubtitleService } from "../modules/ai/subtitle.service";
import { FakeSubtitleGenerator } from "../modules/ai/subtitle-generators";
import { subtitleEditSchema, type SubtitleEdit } from "../modules/ai/subtitle-types";
import { extractRefs } from "../modules/ai/ai-library.logic";
import { imageBriefSchema, videoBriefSchema, type ImageGenerator } from "../modules/ai/media-types";
import { parseReportAccounts, SocialReportService } from "../modules/social/social-report.service";
import type { ReportStore } from "../modules/social/social-report.repository";
import { MemoryAssets, MemoryCredits, MemoryGenerations, MemoryProfiles } from "./helpers/ai-memory-stores";

const b64 = (s: string) => Buffer.from(s.padEnd(40, ".")).toString("base64");
const credits = () => new CreditService(new MemoryCredits({ a: { balance: 100, isPlatformOwner: false }, b: { balance: 100, isPlatformOwner: false } }));

function wav(seconds: number) {
  const data = Buffer.alloc(seconds * 32_000);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1"); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8, "latin1"); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16_000, 24); h.writeUInt32LE(32_000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1"); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

describe("designs keep their photos", () => {
  const generator = { model: "m", generate: async () => ({ base64: b64("result"), mimeType: "image/png" }) } as unknown as ImageGenerator;
  const brief = imageBriefSchema.parse({ prompt: "a dish", attachments: [{ base64: b64("dish"), mimeType: "image/jpeg", role: "product" }, { base64: b64("logo"), mimeType: "image/png", role: "logo" }] });

  it("stores each photo once for several designs, with its role", async () => {
    const assets = new MemoryAssets();
    const gens = new MemoryGenerations(assets);
    const svc = new ImageStudioService(generator, credits(), gens, assets, new MemoryProfiles());
    await svc.create("a", "u", brief);
    await svc.create("a", "u", brief);
    expect(assets.references.size).toBe(2);
    const refs = extractRefs(gens.rows[0].input);
    expect(refs.map((r) => r.role)).toEqual(["product", "logo"]);
    expect(assets.references.get(refs[0].id)).toMatchObject({ tenantId: "a", base64: b64("dish") });
    // شركة تانية بنفس الصورة = رقم تاني
    await svc.create("b", "u", brief);
    expect(assets.references.size).toBe(4);
    await expect(svc.get("b", gens.rows[0].id)).rejects.toThrow("Image not found");
  });

  it("keeps a paid design when saving its photos fails", async () => {
    const assets = new MemoryAssets();
    assets.saveReferences = async () => { throw new Error("disk"); };
    const svc = new ImageStudioService(generator, credits(), new MemoryGenerations(assets), assets, new MemoryProfiles());
    expect((await svc.create("a", "u", brief)).assetId).toBeTruthy();
  });

  it("reads old designs without photos", () => {
    expect(extractRefs({ prompt: "x", photos: 2 })).toEqual([]);
    expect(extractRefs(null)).toEqual([]);
  });
});

describe("videos keep their photos", () => {
  const img = (s: string) => ({ base64: b64(s), mimeType: "image/jpeg" as const });
  it("remembers which photo was first, last or inside the scene", async () => {
    const assets = new MemoryAssets();
    const gens = new MemoryGenerations(assets);
    const svc = new VideoStudioService(new FakeVideoGenerator(), credits(), gens, assets, new MemoryProfiles());
    const one = await svc.start("a", "u", videoBriefSchema.parse({ prompt: "steam", sourceImage: img("one"), lastImage: img("two") }));
    const two = await svc.start("a", "u", videoBriefSchema.parse({ prompt: "steam", ingredients: [img("two"), img("cup")] }));
    await svc.whenIdle();
    const first = extractRefs((await svc.get("a", one.id)).input);
    expect(first.map((r) => r.role)).toEqual(["first", "last"]);
    expect(assets.references.get(first[0].id)).toMatchObject({ tenantId: "a", base64: b64("one") });
    expect(extractRefs((await svc.get("a", two.id)).input).map((r) => r.role)).toEqual(["inside", "inside"]);
    expect(assets.references.size).toBe(3);
    await expect(svc.get("b", one.id)).rejects.toThrow("Video not found");
  });

  it("still makes the video when keeping its photos fails", async () => {
    const assets = new MemoryAssets();
    assets.saveReferences = async () => { throw new Error("disk"); };
    const svc = new VideoStudioService(new FakeVideoGenerator(), credits(), new MemoryGenerations(assets), assets, new MemoryProfiles());
    const { id } = await svc.start("a", "u", videoBriefSchema.parse({ prompt: "steam", sourceImage: img("one") }));
    await svc.whenIdle();
    expect((await svc.get("a", id)).status).toBe("DONE");
  });
});

describe("subtitle history", () => {
  const edit: SubtitleEdit = { lines: [{ start: 0, end: 1, ar: "معدّل", en: "edited" }], lang: "ar", style: { place: "top", size: "l", box: false, boxColor: "#000000", boxStrength: 50, color: "#ffffff", arFont: "El Messiri", enFont: "" } };

  it("lists, reopens, saves and deletes - own company only", async () => {
    const gens = new MemoryGenerations();
    const svc = new SubtitleService(new FakeSubtitleGenerator(), credits(), gens);
    const made = await svc.create("a", "u", wav(2), "reel.mp4");
    expect(await svc.history("a")).toMatchObject([{ id: made.id, name: "reel.mp4", seconds: 2, count: 2 }]);
    expect(await svc.history("b")).toEqual([]);
    await svc.update("a", made.id, edit);
    expect(await svc.get("a", made.id)).toMatchObject({ lines: edit.lines, lang: "ar", style: { arFont: "El Messiri" } });
    // نفس الفيديو تاني = التعديلات المحفوظة من غير خصم
    expect(await svc.create("a", "u", wav(2))).toMatchObject({ id: made.id, reused: true, creditsUsed: 0, lines: edit.lines });
    await expect(svc.get("b", made.id)).rejects.toThrow("not found");
    await expect(svc.update("b", made.id, edit)).rejects.toThrow("not found");
    await expect(svc.remove("b", made.id)).rejects.toThrow("not found");
    await svc.remove("a", made.id);
    expect(await svc.history("a")).toEqual([]);
  });

  it("refuses a strange style", () => {
    expect(subtitleEditSchema.safeParse(edit).success).toBe(true);
    expect(subtitleEditSchema.safeParse({ ...edit, style: { ...edit.style, color: "red;x" } }).success).toBe(false);
  });
});

describe("report for chosen accounts", () => {
  const acc = (id: string, platform: string) => ({ id, platform, name: id, username: null, pictureUrl: null });
  const seen: unknown[] = [];
  const store = {
    settings: async () => ({ brandName: null, logoDataUrl: null, accentColor: null, hidePlatformName: false }),
    note: async () => null,
    tenantByToken: async () => "a",
    rows: async (_t: string, _r: unknown, _p: unknown, ids: unknown) => (seen.push(ids), { company: "Co", accounts: [acc("fb", "FACEBOOK"), acc("ig", "INSTAGRAM")], messages: [], targets: [], ads: [], whatsapp: [], previous: { published: 0, messagesIn: 0 } }),
  } as unknown as ReportStore;
  const svc = new SocialReportService(store, { frontendBaseUrl: () => "", sendEmail: async () => undefined });

  it("parses the list", () => {
    expect(parseReportAccounts(undefined)).toBeNull();
    expect(parseReportAccounts("")).toBeNull();
    expect(parseReportAccounts("a, b,a,")).toEqual(["a", "b"]);
  });
  it("filters, and refuses an unknown account", async () => {
    const all = await svc.report("a", "2026-12");
    expect(all.filtered).toBe(false);
    expect(all.accounts).toHaveLength(2);
    const one = await svc.report("a", "2026-12", ["ig"]);
    expect(one.accounts.map((a) => a.platform)).toEqual(["INSTAGRAM"]);
    expect(seen.at(-1)).toEqual(["ig"]);
    await expect(svc.report("a", "2026-12", ["other"])).rejects.toThrow("isn't connected");
  });
  it("never shows the client the other accounts", async () => {
    const pub = await svc.publicReport("a".repeat(48), "2026-12", ["ig"]);
    expect(JSON.stringify(pub)).not.toContain("FACEBOOK");
  });
});
