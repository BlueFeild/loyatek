import { describe, expect, it } from "vitest";
import { OwnMediaService } from "../modules/ai/own-media.service";
import { ownMediaProblem, ownMediaQuerySchema, sniffMatches } from "../modules/ai/own-media";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);

function make(count = 0) {
  const gens: any[] = [];
  const assets: any[] = [];
  const store: any = {
    create: async (g: any) => (gens.push(g), { id: "g" + gens.length }),
    recent: async (tenantId: string, tool: string) => gens.filter((g) => g.tenantId === tenantId && g.tool === tool),
    countSince: async () => count,
  };
  const assetStore: any = { save: async (a: any) => (assets.push(a), { id: "a" + assets.length, size: 1 }), get: async () => null };
  const svc = new OwnMediaService(store, assetStore, { sources: async () => ({ logoDataUrl: null, brandName: "X", items: [] }) });
  return { svc, gens, assets };
}

describe("own media (poster + slideshow)", () => {
  it("saves a poster for free with the right tenant", async () => {
    const { svc, gens, assets } = make();
    const q = ownMediaQuerySchema.parse({ tool: "poster", kind: "story", mimeType: "image/png", title: "Eid" });
    const r = await svc.save("t1", "u1", q, PNG);
    expect(r).toEqual({ id: "g1", assetId: "a1" });
    expect(gens[0]).toMatchObject({ tenantId: "t1", tool: "poster", kind: "story", creditsUsed: 0 });
    expect(assets[0]).toMatchObject({ tenantId: "t1", generationId: "g1", kind: "image" });
  });

  it("refuses a fake file type, wrong tool/kind, too big and too many", async () => {
    const { svc } = make();
    const poster = ownMediaQuerySchema.parse({ tool: "poster", kind: "post", mimeType: "image/png" });
    await expect(svc.save("t1", null, poster, WEBM)).rejects.toThrow(/doesn't look/);
    const badVideo = ownMediaQuerySchema.parse({ tool: "poster", kind: "post", mimeType: "video/webm" });
    expect(ownMediaProblem(badVideo, 10)).toMatch(/picture/);
    const slide = ownMediaQuerySchema.parse({ tool: "slideshow", kind: "slideshow", mimeType: "video/webm" });
    expect(ownMediaProblem(slide, 41 * 1024 * 1024)).toMatch(/too big/);
    expect(ownMediaProblem(slide, 0)).toMatch(/empty/);
    await expect(make(60).svc.save("t1", null, slide, WEBM)).rejects.toMatchObject({ status: 429 });
    expect(ownMediaQuerySchema.safeParse({ tool: "poster", kind: "post", mimeType: "image/svg+xml" }).success).toBe(false);
  });

  it("sniffs real file headers", () => {
    expect(sniffMatches("image/png", PNG)).toBe(true);
    expect(sniffMatches("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(sniffMatches("video/webm", WEBM)).toBe(true);
    expect(sniffMatches("video/mp4", Buffer.from("0000ftypisom0000"))).toBe(true);
    expect(sniffMatches("image/jpeg", PNG)).toBe(false);
  });
});
