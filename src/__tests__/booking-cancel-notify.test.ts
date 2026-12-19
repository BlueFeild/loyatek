import { describe, expect, it } from "vitest";
import { cancelEmail, cancelMessageValues } from "../modules/booking/booking-cancel-notify";
import { BOOKING_TEMPLATES, BOOKING_TEMPLATE_PURPOSES, renderTemplateBody, templateName, templateParams } from "../modules/whatsapp/booking-templates";
import { AUTO_DEFAULT_TEXTS, AUTO_EVENTS, AUTO_PLACEHOLDERS } from "../modules/sms/sms-auto.logic";

const values = cancelMessageValues({
  customerName: "Sara",
  business: "Glow Salon",
  date: new Date(Date.UTC(2026, 11, 24)),
  hour: 9,
  minute: 30,
  bookLink: "https://digital.blue-field.co/book/glow",
});

describe("booking cancelled message", () => {
  it("is a managed booking template submitted with the others", () => {
    expect(BOOKING_TEMPLATE_PURPOSES).toContain("BOOKING_CANCELLED");
    expect(templateName("BOOKING_CANCELLED", "en")).toBe("bf_booking_cancelled_en");
    expect(templateName("BOOKING_CANCELLED", "ar")).toBe("bf_booking_cancelled_ar");
  });

  it("starts and ends with text (Meta rule) and uses every param", () => {
    const def = BOOKING_TEMPLATES.BOOKING_CANCELLED;
    for (const lang of ["en", "ar"] as const) {
      const body = def.body[lang];
      expect(body.trim().startsWith("{{")).toBe(false);
      expect(body.trim().endsWith("}}")).toBe(false);
      for (let i = 1; i <= def.params.length; i++) expect(body).toContain(`{{${i}}}`);
    }
    expect(def.example).toHaveLength(def.params.length);
  });

  it("fills name, business, date, time and the booking link", () => {
    const text = renderTemplateBody("BOOKING_CANCELLED", "en", templateParams("BOOKING_CANCELLED", values));
    expect(text).toContain("Hi Sara,");
    expect(text).toContain("Glow Salon");
    expect(text).toContain("09:30");
    expect(text).toContain("https://digital.blue-field.co/book/glow");
    expect(text).not.toMatch(/\{\{\d\}\}/);
    const ar = renderTemplateBody("BOOKING_CANCELLED", "ar", templateParams("BOOKING_CANCELLED", values));
    expect(ar).toContain("تم إلغاء");
    expect(ar).toContain("Sara");
  });

  it("email has a subject in the template language", () => {
    expect(cancelEmail("en", values).subject).toContain("cancelled");
    expect(cancelEmail("ar", values).subject).toContain("إلغاء");
    expect(cancelEmail("en", values).text).toContain("book/glow");
  });

  it("empty customer name never leaves a blank template param", () => {
    const v = cancelMessageValues({ customerName: "  ", business: "", date: new Date(), hour: 10, bookLink: "x" });
    expect(v.customer_name).not.toBe("");
    expect(v.business).not.toBe("");
  });

  it("has an auto-SMS event with default texts", () => {
    expect(AUTO_EVENTS).toContain("booking_cancelled");
    expect(AUTO_PLACEHOLDERS.booking_cancelled).toContain("link");
    expect(AUTO_DEFAULT_TEXTS.booking_cancelled.ar).toContain("إلغاء");
  });
});
