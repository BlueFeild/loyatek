import { describe, expect, it } from "vitest";
import { balanceLabel, earnFromAmount, fillMessage, publicStudio, studioOf, studioSchema, tierStatus } from "../modules/wallet/wallet-studio";
import { buildLoyaltyObjectState } from "../modules/wallet/google-wallet.service";

const base = studioOf({ engine: "points", studio: null }, "ar");

describe("استوديو بطاقة الولاء", () => {
  it("شركة قديمة: أيقونتها القديمة ومن غير مستويات على بطاقة الأختام", () => {
    const s = studioOf({ engine: "stamp", studio: null, centerLabel: "Coffee", centerRingColor: "#112233" }, "en");
    expect(s).toMatchObject({ iconGlyph: "☕", accentColor: "#112233", tiersOn: false, consentRequired: false });
  });
  it("المستوى من إجمالي النقاط، واليدوي بيرفع بس", () => {
    expect(tierStatus(base, 299).tier.id).toBe("silver");
    expect(tierStatus(base, 300).tier.id).toBe("gold");
    expect(tierStatus(base, 450).next).toMatchObject({ id: "vip", remaining: 550 });
    expect(tierStatus(base, 5000).next).toBeNull();
    expect(tierStatus(base, 10, "gold").tier.id).toBe("gold");
    expect(tierStatus(base, 1200, "gold").tier.id).toBe("vip");
    expect(tierStatus(base, 10, "deleted").tier.id).toBe("silver");
  });
  it("نقاط الفاتورة", () => {
    expect(earnFromAmount("points", 25, { pointsRate: 1, cashbackPct: 5 }, 10)).toBe(2);
    expect(earnFromAmount("points", 9.99, { pointsRate: 1, cashbackPct: 5 }, 10)).toBe(0);
    expect(earnFromAmount("points", 45.5, { pointsRate: 10, cashbackPct: 5 }, 1)).toBe(455);
    expect(earnFromAmount("cashback", 100, { pointsRate: 1, cashbackPct: 5 }, 1)).toBe(500); // 5.00
    expect(earnFromAmount("points", -5, { pointsRate: 1, cashbackPct: 5 }, 1)).toBe(0);
    expect(balanceLabel("cashback", 500, 9)).toBe("5.00");
    expect(balanceLabel("stamp", 3, 9)).toBe("3 / 9");
  });
  it("أول مستوى يبدأ من 500: قبله من غير مستوى", () => {
    const s = { ...base, tiers: [{ id: "silver", name: "Silver", min: 500, benefits: "" }, { id: "gold", name: "Gold", min: 1000, benefits: "" }] };
    expect(studioSchema.safeParse(s).success).toBe(true);
    expect(tierStatus(s, 499)).toMatchObject({ tier: { id: "", name: "" }, next: { id: "silver", remaining: 1 } });
    expect(tierStatus(s, 500)).toMatchObject({ tier: { id: "silver" }, next: { id: "gold", remaining: 500 } });
    expect(tierStatus(s, 10, "silver").tier.id).toBe("silver");
    expect(tierStatus(s, 10, "deleted").tier.id).toBe("");
  });
  it("التحقق: من غير تكرار", () => {
    expect(studioSchema.safeParse(base).success).toBe(true);
    expect(studioSchema.safeParse({ ...base, tiers: [...base.tiers, { id: "x", name: "X", min: 300, benefits: "" }] }).success).toBe(false);
    expect(studioSchema.safeParse({ ...base, codePrefix: "عضو" }).success).toBe(false);
  });
  it("الصفحة العامة من غير رسايل الواتساب ولا إعدادات الأكواد", () => {
    const p = publicStudio(base) as any;
    expect(p.wa).toBeUndefined();
    expect(p.codeMode).toBeUndefined();
    expect(p.tiers).toHaveLength(3);
  });
  it("الرسالة: المتغيرات المعروفة بس", () => {
    expect(fillMessage("{customer_name} {nope}", { customer_name: "سارة" })).toBe("سارة {nope}");
  });
  it("بطاقة Google بالعربي: الرصيد والمستوى والمستوى التالي", () => {
    const st: any = buildLoyaltyObjectState({ balance: 450, stampCount: 9, rewardText: "قهوة", availableRewards: 0, extras: { lang: "ar", engine: "points", unit: "النقاط", balanceText: "450", tierName: "الذهبي", tierBenefits: "خصم 15%", benefits: { label: "المزايا", text: "خصم 15%" }, next: { name: "النخبة", remaining: 550 }, code: "VIP-10001" } });
    expect(st.loyaltyPoints).toEqual({ label: "النقاط", balance: { string: "450" } });
    expect(st.textModulesData.map((m: any) => m.id)).toEqual(["points", "tier", "benefits", "nextTier"]);
  });
});
