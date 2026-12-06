import { describe, expect, it } from "vitest";
import { BUSINESS_TYPES, SUGGESTED_TEMPLATES, buildStarterContent, generateSchema, hoursFromBooking, hoursFromMenu } from "../modules/website/website-starter";
import { contentSchema, WEBSITE_TEMPLATES } from "../modules/website/website.schemas";

const none = { services: [], servicesFrom: null, hours: null } as const;
const base = (over: Record<string, unknown> = {}) => generateSchema.parse({ businessType: "clinic", language: "en", brandName: "Smile Care", ...over });

describe("website starter (Build my site)", () => {
  it("every business type builds a valid full site in EN and AR", () => {
    for (const t of BUSINESS_TYPES) {
      for (const language of ["en", "ar"] as const) {
        const c = contentSchema.parse(buildStarterContent(base({ businessType: t, language, whatsapp: "+974 5555 1234", city: "Doha" }), { ...none, services: [] }));
        expect(c.hero.title.length).toBeGreaterThan(0);
        expect(c.about.text).toContain("Doha");
        expect(c.services.items.length).toBe(3);
        expect(c.services.items.every((s) => s.price === null)).toBe(true); // مفيش أسعار متألفة
        expect(c.testimonials.items).toHaveLength(0); // مفيش آراء متألفة
        expect(c.faq.items.length).toBeGreaterThan(0);
        expect(c.contact.whatsapp).toBe("97455551234");
      }
      expect(SUGGESTED_TEMPLATES[t]).toHaveLength(3);
      for (const tpl of SUGGESTED_TEMPLATES[t]) expect(WEBSITE_TEMPLATES).toContain(tpl);
    }
  });

  it("uses the company's real services and prices and the real hours", () => {
    const c = contentSchema.parse(
      buildStarterContent(base(), { services: [{ title: "Cleaning", text: "", price: 50 }, { title: "Whitening", text: "Bright", price: null }], servicesFrom: "booking", hours: hoursFromBooking(9, 17, { "5": null }) })
    );
    expect(c.services.items.map((s) => [s.title, s.price])).toEqual([["Cleaning", 50], ["Whitening", null]]);
    expect(c.hours.days[5]).toBe("");
    expect(c.hours.days[0]).toBe("9:00 – 17:00");
    expect(c.sections.find((s) => s.id === "hours")?.on).toBe(true);
    expect(c.hero.buttons.map((b) => b.kind)).toEqual(["book"]); // من غير واتساب = زرار الحجز بس
  });

  it("photos fill the gallery + about photo; AI text replaces the ready about text", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const c = contentSchema.parse(buildStarterContent(base({ photoIds: [id], phone: "97444445555" }), { ...none, services: [] }, "We are great."));
    expect(c.gallery.photoIds).toEqual([id]);
    expect(c.about.photoId).toBe(id);
    expect(c.about.text).toBe("We are great.");
    expect(c.sections.find((s) => s.id === "gallery")?.on).toBe(true);
    expect(c.hero.buttons.map((b) => b.kind)).toEqual(["whatsapp", "call"]);
  });

  it("menu hours: missing day = open all day, null = closed", () => {
    const h = hoursFromMenu({ "0": { open: "08:00", close: "22:00" }, "5": null }, "en")!;
    expect(h[0]).toBe("8:00 – 22:00");
    expect(h[5]).toBe("");
    expect(h[1]).toBe("Open all day");
    expect(hoursFromMenu(null, "en")).toBeNull();
  });

  it("rejects bad input", () => {
    expect(generateSchema.safeParse({ businessType: "zoo", language: "en", brandName: "x" }).success).toBe(false);
    expect(generateSchema.safeParse({ businessType: "clinic", language: "en", brandName: "" }).success).toBe(false);
    expect(generateSchema.safeParse({ businessType: "clinic", language: "en", brandName: "x", photoIds: Array(7).fill("11111111-1111-4111-8111-111111111111") }).success).toBe(false);
  });
});
