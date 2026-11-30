import { describe, expect, it } from "vitest";
import { MenuOptionError, optionGroupsSchema, optionsText, readOptionGroups, resolveOptions } from "./menu-options";
import { endOfBusinessDay, isOpenAt, isSoldOut, menuOpenState } from "./menu-hours";

const groups = optionGroupsSchema.parse([
  { id: "size", name: "Size", type: "one", required: true, choices: [{ id: "s", name: "Small", price: 0 }, { id: "l", name: "Large", price: 1.5 }] },
  { id: "extra", name: "Extras", type: "many", max: 2, choices: [{ id: "shot", name: "Extra shot", price: 0.8 }, { id: "oat", name: "Oat milk", price: 0.5 }, { id: "syr", name: "Syrup", price: 0.3 }] },
]);

describe("menu options", () => {
  it("adds the price of the chosen options", () => {
    const r = resolveOptions("Latte", groups, [{ groupId: "size", choiceIds: ["l"] }, { groupId: "extra", choiceIds: ["shot", "oat"] }]);
    expect(r.extraUsd).toBeCloseTo(2.8);
    expect(r.chosen.map((c) => c.choice)).toEqual(["Large", "Extra shot", "Oat milk"]);
    expect(optionsText(r.chosen)).toBe("Large · Extra shot, Oat milk");
  });
  it("needs the required group", () => {
    expect(() => resolveOptions("Latte", groups, [])).toThrow(MenuOptionError);
    expect(() => resolveOptions("Latte", groups, [])).toThrow(/choose Size/);
  });
  it("refuses two sizes, too many extras and unknown ids", () => {
    expect(() => resolveOptions("Latte", groups, [{ groupId: "size", choiceIds: ["s", "l"] }])).toThrow(/only one/);
    expect(() => resolveOptions("Latte", groups, [{ groupId: "size", choiceIds: ["s"] }, { groupId: "extra", choiceIds: ["shot", "oat", "syr"] }])).toThrow(/up to 2/);
    expect(() => resolveOptions("Latte", groups, [{ groupId: "size", choiceIds: ["xl"] }])).toThrow(MenuOptionError);
    expect(() => resolveOptions("Latte", groups, [{ groupId: "milk", choiceIds: ["x"] }, { groupId: "size", choiceIds: ["s"] }])).toThrow(MenuOptionError);
  });
  it("items without options ignore nothing and cost nothing extra", () => {
    expect(resolveOptions("Tea", [], undefined)).toEqual({ chosen: [], extraUsd: 0 });
    expect(readOptionGroups({ broken: true })).toEqual([]);
  });
  it("rejects duplicate ids in the schema", () => {
    expect(optionGroupsSchema.safeParse([{ id: "a", name: "A", type: "one", choices: [{ id: "x", name: "X" }, { id: "x", name: "Y" }] }]).success).toBe(false);
  });
});

describe("menu hours", () => {
  // الأحد-الخميس 08:00-23:00، الجمعة مقفول، السبت لحد 02:00 بعد نص الليل
  const hours = { "0": { open: "08:00", close: "23:00" }, "4": { open: "08:00", close: "23:00" }, "5": null, "6": { open: "16:00", close: "02:00" } };
  it("open and closed times", () => {
    expect(isOpenAt(hours, 0, 9 * 60)).toBe(true);
    expect(isOpenAt(hours, 0, 23 * 60)).toBe(false);
    expect(isOpenAt(hours, 5, 12 * 60)).toBe(false);
    expect(isOpenAt(hours, 6, 23 * 60 + 30)).toBe(true);
    expect(isOpenAt(hours, 0, 60)).toBe(true); // بعد نص ليل السبت
    expect(isOpenAt(hours, 0, 3 * 60)).toBe(false);
    expect(isOpenAt(hours, 2, 3 * 60)).toBe(true); // يوم مش متحدد = مفتوح
    expect(isOpenAt(null, 5, 12 * 60)).toBe(true);
  });
  it("tells when it opens next (Qatar time)", () => {
    // الجمعة 2026-12-04 الساعة 12 ظهرًا بتوقيت قطر = 09:00 UTC
    const s = menuOpenState({ hours, pausedUntil: null, tz: "Asia/Qatar" }, new Date("2026-12-04T09:00:00Z"));
    expect(s).toMatchObject({ open: false, reason: "closed", opensAt: { day: 6, time: "16:00", inDays: 1 } });
  });
  it("pause wins while it lasts", () => {
    const now = new Date("2026-12-06T07:00:00Z"); // الأحد 10 الصبح
    expect(menuOpenState({ hours, pausedUntil: new Date(now.getTime() + 600_000), tz: "Asia/Qatar" }, now).reason).toBe("paused");
    expect(menuOpenState({ hours, pausedUntil: new Date(now.getTime() - 1000), tz: "Asia/Qatar" }, now).open).toBe(true);
  });
  it("sold out today ends at 4am business time", () => {
    const now = new Date("2026-12-06T18:00:00Z"); // 9 بالليل قطر
    expect(endOfBusinessDay("Asia/Qatar", now).toISOString()).toBe("2026-12-07T01:00:00.000Z");
    const late = new Date("2026-12-06T22:00:00Z"); // 1 بعد نص الليل
    expect(endOfBusinessDay("Asia/Qatar", late).toISOString()).toBe("2026-12-07T01:00:00.000Z");
    expect(isSoldOut({ soldOut: true, soldOutUntil: null })).toBe(true);
    expect(isSoldOut({ soldOut: true, soldOutUntil: new Date(Date.now() - 1) })).toBe(false);
    expect(isSoldOut({ soldOut: false })).toBe(false);
  });
});
