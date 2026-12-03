import { describe, expect, it } from "vitest";
import { manageActions, type ManageOrderFacts, type ManageRules } from "./ticket-manage";
import { renderTemplateBody, templateName, templateParams } from "../whatsapp/booking-templates";

const now = new Date("2026-12-10T12:00:00Z");
const base: ManageOrderFacts = { status: "CONFIRMED", channel: "ONLINE", paymentStatus: "NOT_REQUIRED", paymentMethodType: "CASH", checkedInAt: null, eventStatus: "ON_SALE", startsAt: new Date("2026-12-12T18:00:00Z") };
const on: ManageRules = { customerCanCancel: true, cancelHours: 24, allowTransfer: true };

describe("ticket manage rules", () => {
  it("off by default", () => {
    const a = manageActions(base, { customerCanCancel: false, cancelHours: 24, allowTransfer: false }, now);
    expect(a.cancel).toBe("off");
    expect(a.transfer).toBe(false);
  });
  it("allows cancel + transfer before the deadline", () => {
    const a = manageActions(base, on, now);
    expect(a.cancel).toBeNull();
    expect(a.transfer).toBe(true);
  });
  it("too late inside cancelHours, transfer still ok", () => {
    const a = manageActions({ ...base, startsAt: new Date("2026-12-11T06:00:00Z") }, on, now);
    expect(a.cancel).toBe("too_late");
    expect(a.transfer).toBe(true);
  });
  it("online-paid can't self cancel", () => {
    expect(manageActions({ ...base, paymentStatus: "PAID", paymentMethodType: "MYFATOORAH" }, on, now).cancel).toBe("paid_online");
    expect(manageActions({ ...base, paymentStatus: "PAID", paymentMethodType: "BANK_TRANSFER" }, on, now).cancel).toBeNull();
  });
  it("used / past / cancelled event / box office", () => {
    expect(manageActions({ ...base, checkedInAt: now }, on, now)).toMatchObject({ cancel: "used", transfer: false });
    expect(manageActions({ ...base, startsAt: new Date("2026-12-01T00:00:00Z") }, on, now)).toMatchObject({ cancel: "event_over", transfer: false });
    expect(manageActions({ ...base, eventStatus: "CANCELLED" }, on, now)).toMatchObject({ cancel: "not_active", transfer: false });
    expect(manageActions({ ...base, channel: "COMP" }, on, now).cancel).toBe("not_online");
  });
});

describe("ticket templates", () => {
  it("names + params + body", () => {
    expect(templateName("TICKET_CONFIRMED", "ar")).toBe("bf_ticket_confirmed_ar");
    expect(templateName("TICKET_REMINDER", "en")).toBe("bf_ticket_reminder_en");
    const p = templateParams("TICKET_CONFIRMED", { customer_name: "Sara", event: "Show", date: "2026-12-20", time: "19:30", seats: "A-1", link: "https://x/ticket/1" });
    expect(p).toEqual(["Sara", "Show", "2026-12-20", "19:30", "A-1", "https://x/ticket/1"]);
    const body = renderTemplateBody("TICKET_CONFIRMED", "en", p);
    expect(body).toContain("Hi Sara");
    expect(body).toContain("https://x/ticket/1");
    expect(body).not.toMatch(/\{\{\d\}\}/);
    // Meta: ممنوع متغير في أول أو آخر النص
    for (const purpose of ["TICKET_CONFIRMED", "TICKET_REMINDER"] as const)
      for (const lang of ["en", "ar"] as const) {
        const raw = renderTemplateBody(purpose, lang, ["{{1}}", "{{2}}", "{{3}}", "{{4}}", "{{5}}", "{{6}}"]).trim();
        expect(raw.startsWith("{{")).toBe(false);
        expect(raw.endsWith("}}")).toBe(false);
      }
  });
});
