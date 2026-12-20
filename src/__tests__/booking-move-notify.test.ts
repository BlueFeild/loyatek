import { describe, expect, it, vi } from "vitest";
vi.mock("../config/db", () => ({ prisma: {} }));
import { movedMessage, withReason } from "../modules/booking/booking-cancel-notify";

describe("booking move / cancel reason", () => {
  it("adds the merchant's reason only when written", () => {
    expect(withReason("Hi", "en", "  ")).toBe("Hi");
    expect(withReason("Hi", "en", "Doctor is away")).toBe("Hi\n\nMessage from the business: Doctor is away");
    expect(withReason("مرحبا", "ar", "x".repeat(400)).length).toBeLessThan(330);
  });
  it("moved message has old + new time, link and reason", () => {
    const m = movedMessage("ar", { customer_name: "سارة", business: "BlueField", old: "22 Dec 2:00 AM", when: "23 Dec 4:00 PM", manage: "https://x/m" }, "الدكتور مسافر");
    expect(m.subject).toContain("23 Dec 4:00 PM");
    expect(m.text).toContain("الموعد السابق: 22 Dec 2:00 AM");
    expect(m.text).toContain("https://x/m");
    expect(m.text).toContain("الدكتور مسافر");
    expect(movedMessage("en", { customer_name: "Sara", business: "B", old: "a", when: "b", manage: null }).text).not.toContain("change or cancel");
  });
});
