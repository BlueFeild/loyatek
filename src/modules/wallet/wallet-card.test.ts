import { describe, expect, it } from "vitest";
import { progressText, readWalletCardToken, walletCardToken, walletCardUrl } from "./wallet-card";
import { LOYALTY_TEMPLATES, LOYALTY_TEMPLATE_PURPOSES, renderTemplateBody, templateParams } from "../whatsapp/booking-templates";

const ID = "a9e1b049-7019-4430-9f46-1321a2bee7e3";

describe("wallet card link", () => {
  it("token round-trips and rejects tampering", () => {
    const tok = walletCardToken(ID);
    expect(readWalletCardToken(tok)).toBe(ID);
    expect(readWalletCardToken(tok.slice(0, -1) + (tok.endsWith("0") ? "1" : "0"))).toBeNull();
    expect(readWalletCardToken(`${ID}.${"0".repeat(32)}`)).toBeNull();
    expect(readWalletCardToken("abc.def")).toBeNull();
    expect(readWalletCardToken("")).toBeNull();
    // رقم عميل تاني بنفس التوقيع = مرفوض
    expect(readWalletCardToken(`b9e1b049-7019-4430-9f46-1321a2bee7e3.${tok.split(".")[1]}`)).toBeNull();
  });
  it("url has the slug and token", () => {
    expect(walletCardUrl("karak-house", ID)).toMatch(/\/card\/karak-house\/a9e1b049-.+\.[0-9a-f]{32}$/);
  });
  it("progress text", () => {
    expect(progressText("stamp", 5, 9, "Free karak", "en")).toBe("5 of 9 stamps — 4 more for Free karak");
    expect(progressText("stamp", 5, 9, "كرك مجاني", "ar")).toBe("5 من 9 أختام، وباقي 4 للحصول على كرك مجاني");
    expect(progressText("points", 120, 9, "", "en")).toBe("Your balance: 120 points");
  });
});

describe("loyalty WhatsApp templates (Meta rules)", () => {
  for (const purpose of LOYALTY_TEMPLATE_PURPOSES) {
    const def = LOYALTY_TEMPLATES[purpose];
    for (const lang of ["en", "ar"] as const) {
      it(`${purpose} ${lang}: placeholders match, no variable at the start or end`, () => {
        const body = def.body[lang];
        const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
        expect(new Set(nums).size).toBe(def.params.length);
        expect(Math.max(...nums)).toBe(def.params.length);
        expect(def.example.length).toBe(def.params.length);
        expect(body.trim().startsWith("{{")).toBe(false);
        expect(body.trim().endsWith("}}")).toBe(false);
        const out = renderTemplateBody(purpose, lang, templateParams(purpose, Object.fromEntries(def.params.map((p, i) => [p, def.example[i]]))));
        expect(out).not.toMatch(/\{\{\d+\}\}/);
      });
    }
  }
});
