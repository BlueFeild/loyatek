// أي اختيار في تصميم البطاقة لازم يغيّر شكل كارت Apple نفسه (مش المعاينة بس)
import { describe, expect, it } from "vitest";
import { logoPngs, stripSvg, type LogoArt, type StripInput } from "../modules/wallet/apple-wallet/apple-pass.art";
import { EMOJI_ART } from "../modules/wallet/apple-wallet/emoji-art";

const base: StripInput = {
  rtl: false, ink: "#ffffff", accent: "#A78BFA", serviceTitle: "Coffee club", titleIcon: "☕", balance: "450", unit: "Points", stamps: null, gift: null,
  member: { label: "Member", text: "Sara" }, level: { label: "Level", text: "Gold" }, benefits: null,
  icon: { kind: "glyph", glyph: "☕", mode: "badge", size: "m" },
};
const logo: LogoArt = { dataUrl: null, shape: "soft", size: "m", icon: "☕", name: "Café Doha", ink: "#ffffff" };
const all = <T>(items: T[]) => new Set(items.map(String)).size;

describe("اختيارات التصميم على كارت Apple", () => {
  it("مكان الأيقونة × حجمها = 9 أشكال مختلفة، ومن غير أيقونة شكل عاشر", () => {
    const out = (["badge", "watermark", "corner"] as const).flatMap((mode) => (["s", "m", "l"] as const).map((size) => stripSvg({ ...base, icon: { kind: "glyph", glyph: "☕", mode, size } })));
    expect(all([...out, stripSvg({ ...base, icon: null })])).toBe(10);
  });
  it("الأيقونة الصغيرة جنب العنوان بتظهر وتختفي", () => {
    expect(stripSvg(base)).not.toBe(stripSvg({ ...base, titleIcon: null }));
  });
  it("كل أيقونات الاستوديو الجاهزة ليها رسمة ملونة", () => {
    for (const g of ["☕", "🛍️", "⭐", "🍽️", "🍰", "✂️", "🏋️", "🚗", "🎁", "❤️", "🍕", "🍔", "🍦", "🥐", "💈", "⚡", "🌟", "🐾", "💎"]) expect(EMOJI_ART[g.replace(/\ufe0f/g, "")], g).toBeTruthy();
  });
  it("حجم الشعار وإطاره والأيقونة الجاهزة بيغيّروا صورة الشعار", () => {
    const png = (x: Partial<LogoArt>) => logoPngs({ ...logo, ...x })["logo@2x.png"].toString("base64");
    const v = [png({}), png({ size: "s" }), png({ size: "l" }), png({ shape: "circle" }), png({ shape: "square" }), png({ shape: "plain" }), png({ icon: "⭐" }), png({ icon: "" })];
    expect(all(v)).toBe(8);
  });
  it("رصيد كبير ووحدة طويلة ما بيخرجوش برا الكارت", () => {
    const svg = stripSvg({ ...base, balance: "1234567890", unit: "فنجان قهوة مختصة" });
    expect(Number(/font-size="(\d+)"[^>]*>1234567890/.exec(svg)![1])).toBeLessThan(34);
  });
});
