import { describe, expect, it } from "vitest";
import { carouselCardSchema, plainButtonText, standardButtonSchema } from "../modules/whatsapp/rich-templates";
import { metaReason } from "../modules/whatsapp/whatsapp.service";

describe("button text Meta accepts", () => {
  it("drops emojis, new lines and formatting, keeps Arabic", () => {
    expect(plainButtonText("Order now 🛒")).toBe("Order now");
    expect(plainButtonText("Contact us 💬")).toBe("Contact us");
    expect(plainButtonText("اطلب الآن 🛒")).toBe("اطلب الآن");
    expect(plainButtonText("*Hi*\nthere ❤️ 👍🏽 🇶🇦")).toBe("Hi there");
    expect(plainButtonText("Save 20% - No. 5")).toBe("Save 20% - No. 5");
  });
  it("is applied to standard and carousel buttons", () => {
    expect(standardButtonSchema.parse({ type: "URL", text: "Order now 🛒", url: "https://a.com" }).text).toBe("Order now");
    expect(standardButtonSchema.parse({ type: "PHONE_NUMBER", text: "Call 📞", phone: "97455551234" }).text).toBe("Call");
    const card = carouselCardSchema.parse({ imageBase64: "x".repeat(20), bodyText: "Hi", buttons: [{ type: "QUICK_REPLY", text: "Contact us 💬" }] });
    expect(card.buttons[0].text).toBe("Contact us");
  });
  it("refuses a button that is only an emoji", () => {
    expect(standardButtonSchema.safeParse({ type: "QUICK_REPLY", text: "🛒" }).success).toBe(false);
  });
  it("shows Meta's readable reason", () => {
    expect(metaReason({ message: "Invalid parameter", error_user_msg: "Buttons can't have emojis" }, "x")).toBe("Buttons can't have emojis");
    expect(metaReason({ message: "Invalid parameter", error_data: { details: "Bad link" } }, "x")).toBe("Bad link");
    expect(metaReason({ message: "Invalid parameter" }, "x")).toBe("Invalid parameter");
    expect(metaReason(undefined, "x")).toBe("x");
  });
});
