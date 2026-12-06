import { describe, expect, it } from "vitest";
import { sniffVideo } from "../modules/website/website-video";
import { contentSchema, heroVideoIdFromUrl, heroVideoUrl, keepKnownPhotos, referencedPhotoIds, WEBSITE_TEMPLATES } from "../modules/website/website.schemas";
import { LUX_STARTERS, LUX_TEMPLATE_IDS, buildStarterContent, generateSchema } from "../modules/website/website-starter";

const ID = "11111111-2222-4333-8444-555555555555";

describe("website hero video", () => {
  it("sniffs MP4 / WebM from the first bytes and refuses anything else", () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.alloc(20)]);
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);
    expect(sniffVideo(mp4)).toBe("video/mp4");
    expect(sniffVideo(webm)).toBe("video/webm");
    expect(sniffVideo(Buffer.from("<html>not a video</html>"))).toBeNull();
    expect(sniffVideo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
  });

  it("content accepts only our own video URL shape; old content gets nulls", () => {
    expect(contentSchema.parse({}).hero.videoUrl).toBeNull();
    expect(contentSchema.parse({}).hero.posterPhotoId).toBeNull();
    const ok = contentSchema.parse({ hero: { videoUrl: heroVideoUrl(ID), posterPhotoId: ID } });
    expect(ok.hero.videoUrl).toBe(`/api/public/website/video/${ID}`);
    expect(heroVideoIdFromUrl(ok.hero.videoUrl)).toBe(ID);
    for (const bad of ["https://evil.example/x.mp4", "javascript:alert(1)", `/api/public/website/video/${ID}/x`, "/api/public/website/video/abc"]) {
      expect(contentSchema.safeParse({ hero: { videoUrl: bad } }).success).toBe(false);
    }
  });

  it("the poster photo counts as used (not deleted as an orphan) and unknown posters are dropped", () => {
    const c = contentSchema.parse({ hero: { posterPhotoId: ID } });
    expect(referencedPhotoIds(c)).toContain(ID);
    expect(keepKnownPhotos(c, new Set()).hero.posterPhotoId).toBeNull();
    expect(keepKnownPhotos(c, new Set([ID])).hero.posterPhotoId).toBe(ID);
  });
});

describe("luxury template starters", () => {
  it("every lx_* template has EN + AR text and builds a valid site with no invented prices/reviews", () => {
    for (const t of LUX_TEMPLATE_IDS) {
      expect(WEBSITE_TEMPLATES as readonly string[]).toContain(t);
      for (const language of ["en", "ar"] as const) {
        const st = LUX_STARTERS[language][t];
        const input = generateSchema.parse({ businessType: "business", language, brandName: "Pearl", city: "Doha", template: t });
        const c = contentSchema.parse(buildStarterContent(input, { services: [], servicesFrom: null, hours: null }));
        expect(c.hero.title).toContain("Pearl");
        expect(c.services.heading).toBe(st.servicesHeading);
        expect(c.services.items.every((s) => s.price === null)).toBe(true);
        expect(c.testimonials.items).toHaveLength(0);
        expect(c.hero.videoUrl).toBeNull();
      }
    }
  });
});
