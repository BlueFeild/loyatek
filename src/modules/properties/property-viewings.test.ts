import { describe, expect, it } from "vitest";
import { DEFAULT_VIEWING_HOURS, addDays, readViewingHours, slotsForDay, viewingCalendar, viewingWhen } from "./property-viewings";

describe("property viewings", () => {
  it("default hours: Friday off", () => {
    const h = readViewingHours(null);
    expect(h["5"]).toBeNull();
    expect(h["0"]).toEqual({ open: "10:00", close: "18:00" });
  });

  it("slots every 30 minutes, last one ends at closing", () => {
    // 2026-12-06 = الأحد
    const s = slotsForDay({ hours: DEFAULT_VIEWING_HOURS, slotMin: 30, date: "2026-12-06", today: "2026-12-01", nowMinute: 0, taken: new Set() });
    expect(s[0]).toBe("10:00");
    expect(s.at(-1)).toBe("17:30");
    expect(s).toHaveLength(16);
  });

  it("taken and past times are hidden", () => {
    const s = slotsForDay({ hours: DEFAULT_VIEWING_HOURS, slotMin: 60, date: "2026-12-06", today: "2026-12-06", nowMinute: 11 * 60 + 10, taken: new Set(["14:00"]) });
    // الساعة 11:10 + ساعة على الأقل → أول ميعاد 13:00
    expect(s).toEqual(["13:00", "15:00", "16:00", "17:00"]);
  });

  it("closed day has no times", () => {
    expect(slotsForDay({ hours: DEFAULT_VIEWING_HOURS, slotMin: 30, date: "2026-12-04", today: "2026-12-01", nowMinute: 0, taken: new Set() })).toEqual([]);
  });

  it("calendar covers 14 days in the company time zone", () => {
    const days = viewingCalendar({ hours: DEFAULT_VIEWING_HOURS, slotMin: 60, tz: "Asia/Qatar", now: new Date("2026-12-01T22:30:00Z"), takenByDay: new Map() });
    // 22:30 UTC = 01:30 بتوقيت قطر يوم 2 ديسمبر
    expect(days[0].date).toBe("2026-12-02");
    expect(days).toHaveLength(14);
    expect(days.find((d) => d.date === "2026-12-04")!.times).toEqual([]);
  });

  it("dates and labels", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(viewingWhen("2026-12-06", "10:30", "en").day).toContain("Sunday");
  });
});
