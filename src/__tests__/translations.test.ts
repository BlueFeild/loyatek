import { describe, expect, it } from "vitest";
import { saveSchema, sourceHash, textLang, uniqueEntries } from "../modules/translations/translations.logic";
import { websiteTexts } from "../modules/translations/translations.sources";

describe("content translations", () => {
  it("knows the language from the letters", () => {
    expect(textLang("Burger")).toBe("en");
    expect(textLang("برجر لحم")).toBe("ar");
    expect(textLang("قهوة V60")).toBe("ar");
    expect(textLang("10+ 🎉")).toBeNull();
    expect(textLang("")).toBeNull();
  });
  it("lists a repeated text once and skips numbers", () => {
    const e = (text: string) => ({ group: "g", label: "Name", text });
    expect(uniqueEntries([e("Tea"), e(" Tea "), e("10"), e("شاي")]).map((x) => [x.text, x.lang])).toEqual([["Tea", "en"], ["شاي", "ar"]]);
    expect(sourceHash(" Tea ")).toBe(sourceHash("Tea"));
  });
  it("takes only visible website texts (no links, ids or settings)", () => {
    const texts = websiteTexts({ heading: "Team", members: [{ id: "t1", name: "Sara", role: "Dentist", photoId: "abc" }], url: "https://x.com", buttonKind: "book", plans: [{ features: ["One", "Two"] }] });
    expect(texts).toEqual(["Team", "Sara", "Dentist", "One", "Two"]);
  });
  it("refuses unknown languages", () => {
    expect(saveSchema.safeParse({ items: [{ text: "Tea", lang: "fr", value: "x" }] }).success).toBe(false);
    expect(saveSchema.safeParse({ items: [{ text: "Tea", lang: "ar", value: "" }] }).success).toBe(true);
  });
});

describe("website fixed labels", () => {
  it("keeps the owner's menu names and refuses odd keys", async () => {
    const { contentSchema, readContent } = await import("../modules/website/website.schemas");
    expect(readContent({ labels: { "sections.team": "Our doctors" } }).labels).toEqual({ "sections.team": "Our doctors" });
    expect(readContent({}).labels).toEqual({});
    expect(contentSchema.safeParse({ labels: { "a.b.c": "x" } }).success).toBe(false);
  });
});
