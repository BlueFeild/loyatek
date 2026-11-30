import { describe, expect, it } from "vitest";
import { bookingDurationMin, bookingRange, isOfferedStart, slotTimes, type SlotSettings } from "./slot-times";
import { bookingManageToken, readBookingManageToken } from "./booking-manage-link";

const base: SlotSettings = {
  openHour: 9,
  closeHour: 12,
  disabledHours: [],
  slotDurationMin: 30,
  services: ["Check-up", "X-ray", "Cleaning"],
  serviceDetails: { "Check-up": { durationMin: 30 }, Cleaning: { durationMin: 60 } },
};
const DAY = "2026-12-01";

describe("booking durations", () => {
  it("sums the chosen services; a service without a length counts as one normal slot", () => {
    expect(bookingDurationMin(base, ["Check-up"])).toBe(30);
    expect(bookingDurationMin(base, ["Check-up", "Cleaning"])).toBe(90);
    expect(bookingDurationMin(base, ["Check-up", "X-ray"])).toBe(60);
    expect(bookingDurationMin(base, [])).toBe(30);
  });

  it("old companies (no lengths, 60-minute slots) keep one hour per booking", () => {
    const old = { ...base, slotDurationMin: 60, serviceDetails: {} };
    expect(bookingDurationMin(old, ["Check-up", "X-ray"])).toBe(60);
    expect(slotTimes(old, DAY, [], 60).map((s) => s.time)).toEqual(["09:00", "10:00", "11:00"]);
  });

  it("old bookings without a length block a full hour", () => {
    expect(bookingRange({ hour: 10 })).toEqual({ start: 600, end: 660 });
    expect(bookingRange({ hour: 10, minute: 30, durationMin: 30 })).toEqual({ start: 630, end: 660 });
  });
});

describe("free times", () => {
  it("shows every 30 minutes and blocks overlaps for the chosen length", () => {
    const taken = [bookingRange({ hour: 10, minute: 0, durationMin: 30 })];
    const s30 = slotTimes(base, DAY, taken, 30);
    expect(s30.filter((s) => s.available).map((s) => s.time)).toEqual(["09:00", "09:30", "10:30", "11:00", "11:30"]);
    // ساعة ونص: 9:00 بيخبط في 10:00، و 10:30 لازم يخلص قبل 12
    const s90 = slotTimes(base, DAY, taken, 90);
    expect(s90.filter((s) => s.available).map((s) => s.time)).toEqual(["10:30"]);
  });

  it("break hours and past times are not bookable", () => {
    const withBreak = { ...base, disabledHours: [10] };
    expect(slotTimes(withBreak, DAY, [], 30).map((s) => s.time)).toEqual(["09:00", "09:30", "11:00", "11:30"]);
    expect(slotTimes(withBreak, DAY, [], 60).find((s) => s.time === "09:30")?.available).toBe(false);
    expect(slotTimes(base, DAY, [], 30, 9 * 60 + 40).filter((s) => s.available)[0].time).toBe("10:00");
  });

  it("only offered starts are accepted", () => {
    expect(isOfferedStart(base, DAY, 9, 30)).toBe(true);
    expect(isOfferedStart(base, DAY, 9, 17)).toBe(false);
    expect(isOfferedStart(base, DAY, 3, 0)).toBe(false);
  });
});

describe("customer change link", () => {
  it("signs the booking id and refuses a changed link", () => {
    const id = "6c1f2f0e-8f43-4a4f-9a1e-0b2b8c8d1a11";
    const token = bookingManageToken(id);
    expect(readBookingManageToken(token)).toBe(id);
    expect(readBookingManageToken(token.slice(0, -1) + (token.endsWith("a") ? "b" : "a"))).toBeNull();
    expect(readBookingManageToken("6c1f2f0e-8f43-4a4f-9a1e-0b2b8c8d1a12" + token.slice(36))).toBeNull();
    expect(readBookingManageToken("nonsense")).toBeNull();
  });
});
