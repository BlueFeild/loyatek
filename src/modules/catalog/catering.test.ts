import { describe, it, expect } from "vitest";
import { cateringLinePrice, cateringSchema, checkEventTime, checkPeople, readCatering, CateringError } from "./catering";

const base = { serviceType: "open_buffet", pricing: "per_person", minPeople: 20, maxPeople: 100, step: 5, prepHours: 48, includes: ["staff"] };

describe("catering packages", () => {
  it("validates the package fields", () => {
    expect(cateringSchema.safeParse(base).success).toBe(true);
    expect(cateringSchema.safeParse({ ...base, maxPeople: 10 }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...base, serviceType: "custom" }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...base, serviceType: "custom", customType: "Iftar tent" }).success).toBe(true);
    expect(readCatering(null)).toBeNull();
    expect(readCatering({ junk: 1 })).toBeNull();
  });

  it("keeps an album of up to 7 extra photos (8 with the main photo)", () => {
    const img = "data:image/jpeg;base64,AAAA";
    expect(readCatering(base)!.photos).toEqual([]);
    expect(cateringSchema.safeParse({ ...base, photos: Array(7).fill(img) }).success).toBe(true);
    expect(cateringSchema.safeParse({ ...base, photos: Array(8).fill(img) }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...base, photos: [""] }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...base, photos: ["data:image/svg+xml;base64,AAAA"] }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...base, photos: ["data:image/jpeg;base64," + "A".repeat(1_000_001)] }).success).toBe(false);
  });

  it("prices per person and per package", () => {
    const c = readCatering(base)!;
    expect(cateringLinePrice(c, 10, 2, 30)).toBe(360);
    expect(cateringLinePrice({ ...c, pricing: "per_package" }, 500, 20, 30)).toBe(520);
  });

  it("enforces min / max / step", () => {
    const c = readCatering(base)!;
    expect(checkPeople("Buffet", c, 25)).toBe(25);
    expect(() => checkPeople("Buffet", c, 15)).toThrow(CateringError);
    expect(() => checkPeople("Buffet", c, 105)).toThrow(/at most 100/);
    expect(() => checkPeople("Buffet", c, 27)).toThrow(/steps of 5/);
    expect(() => checkPeople("Buffet", c, undefined)).toThrow(/how many people/);
  });

  it("needs the event at least prep hours ahead (business time zone)", () => {
    const now = new Date("2026-12-10T09:00:00Z"); // 12:00 Qatar
    expect(() => checkEventTime("2026-12-12", "11:00", "Asia/Qatar", 48, now)).toThrow(/48 hours/); // 08:00Z = 47h
    expect(checkEventTime("2026-12-12", "12:00", "Asia/Qatar", 48, now).toISOString()).toBe("2026-12-12T09:00:00.000Z");
    expect(() => checkEventTime(undefined, "12:00", "Asia/Qatar", 0, now)).toThrow(/date and time/);
    expect(() => checkEventTime("2026-13-40", "12:00", "Asia/Qatar", 0, now)).toThrow();
  });
});

import { formatEventLocal } from "./catering";
describe("event time in the business time zone", () => {
  it("shows 19:00 Qatar as 7:00 PM whatever the viewer's zone", () => {
    const at = new Date("2026-12-20T16:00:00Z");
    expect(formatEventLocal(at, "Asia/Qatar")).toBe("Dec 20, 2026, 7:00 PM");
    expect(formatEventLocal(at, "Africa/Cairo")).toBe("Dec 20, 2026, 6:00 PM");
    expect(formatEventLocal(null, "Asia/Qatar")).toBeNull();
  });
});
