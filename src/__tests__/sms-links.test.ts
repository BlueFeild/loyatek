import { describe, expect, it } from "vitest";
import { applyShortLinks, findLinks, randomCode, recipientKey, safeHttpsUrl, shortUrl } from "../modules/sms/sms-links";

describe("sms short links", () => {
  it("accepts only https links (no javascript:, http, credentials)", () => {
    expect(safeHttpsUrl("https://shop.example.com/sale?x=1")).toBe("https://shop.example.com/sale?x=1");
    expect(safeHttpsUrl("http://example.com")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("https://user:pass@evil.com")).toBeNull();
    expect(safeHttpsUrl("")).toBeNull();
  });

  it("finds https links without trailing punctuation, each once", () => {
    const t = "Sale! https://a.com/x. Also (https://b.com/y) and https://a.com/x again، http://no.com";
    expect(findLinks(t)).toEqual(["https://a.com/x", "https://b.com/y"]);
  });

  it("recipient key is stable per phone and differs between phones", () => {
    expect(recipientKey("abc1234", "97455551234")).toBe(recipientKey("abc1234", "97455551234"));
    expect(recipientKey("abc1234", "97455551234")).not.toBe(recipientKey("abc1234", "97455551235"));
    expect(recipientKey("abc1234", "1")).toMatch(/^[A-Za-z0-9]{5}$/);
  });

  it("replaces every original link with the short one for that phone", () => {
    process.env.SMS_SHORT_LINK_BASE = "https://bf.test";
    const links = [{ code: "Code123", url: "https://a.com/x" }];
    const out = applyShortLinks("Go https://a.com/x now https://a.com/x", links, "974111");
    const s = shortUrl("Code123", recipientKey("Code123", "974111"));
    expect(s.startsWith("https://bf.test/s/Code123/")).toBe(true);
    expect(out).toBe(`Go ${s} now ${s}`);
    delete process.env.SMS_SHORT_LINK_BASE;
  });

  it("random codes use the safe alphabet", () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{7}$/);
  });
});
