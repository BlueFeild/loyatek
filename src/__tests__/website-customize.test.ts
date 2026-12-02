import { describe, expect, it } from "vitest";
import { contentSchema, pageStyleSchema, readContent, settingsSchema } from "../modules/website/website.schemas";

// تخصيص الموقع (2026-12-02): الشكل + أشكال الأقسام + SEO
describe("website customization", () => {
  it("old content stays valid and has no variants (template default)", () => {
    const old = readContent({ sections: [{ id: "hero", on: true }], hero: { title: "Hi" } });
    expect(old.variants).toEqual({});
    expect(old.hero.title).toBe("Hi");
  });

  it("accepts known variants and refuses unknown ones/keys", () => {
    const c = contentSchema.parse({ variants: { hero: "center", gallery: "carousel", pricing: "table" } });
    expect(c.variants.hero).toBe("center");
    expect(() => contentSchema.parse({ variants: { hero: "weird" } })).toThrow();
    expect(() => contentSchema.parse({ variants: { footer: "cards" } })).toThrow();
  });

  it("page style: all optional, strict", () => {
    expect(pageStyleSchema.parse({})).toEqual({});
    const s = pageStyleSchema.parse({ font: "mono", corners: "round", buttons: "outline", mode: "dark", animate: false, waButton: false, spacing: "airy" });
    expect(s.mode).toBe("dark");
    expect(pageStyleSchema.parse({ font: null }).font).toBeNull();
    expect(() => pageStyleSchema.parse({ glow: true })).toThrow();
    expect(() => pageStyleSchema.parse({ buttons: "round" })).toThrow();
  });

  it("SEO ids and images", () => {
    expect(settingsSchema.parse({ gaId: " g-abc1234 " }).gaId).toBe("G-ABC1234");
    expect(settingsSchema.parse({ gaId: "" }).gaId).toBeNull();
    expect(settingsSchema.safeParse({ gaId: "UA-1234" }).success).toBe(false);
    expect(settingsSchema.parse({ metaPixelId: "1234567890" }).metaPixelId).toBe("1234567890");
    expect(settingsSchema.safeParse({ metaPixelId: "12a" }).success).toBe(false);
    expect(settingsSchema.safeParse({ faviconDataUrl: "data:image/png;base64,AAAA" }).success).toBe(true);
    expect(settingsSchema.safeParse({ faviconDataUrl: "data:image/jpeg;base64,AAAA" }).success).toBe(false);
    expect(settingsSchema.safeParse({ faviconDataUrl: "data:image/png;base64," + "A".repeat(300_000) }).success).toBe(false);
    expect(settingsSchema.safeParse({ ogImageDataUrl: "data:image/jpeg;base64,AAAA" }).success).toBe(true);
    expect(settingsSchema.safeParse({ ogImageDataUrl: null }).success).toBe(true);
  });
});
