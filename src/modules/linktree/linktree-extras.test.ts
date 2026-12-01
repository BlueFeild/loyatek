import { describe, expect, it } from "vitest";
import { handleSchema, linkVisible, shouldCountView } from "./linktree-extras";

describe("link-in-bio extras", () => {
  it("link visibility", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    expect(linkVisible({}, now)).toBe(true);
    expect(linkVisible({ hidden: true }, now)).toBe(false);
    expect(linkVisible({ showUntil: "2026-12-02T00:00:00Z" }, now)).toBe(true);
    expect(linkVisible({ showUntil: "2026-12-01T09:59:59Z" }, now)).toBe(false);
  });
  it("page name rules", () => {
    expect(handleSchema.safeParse("Karak").data).toBe("karak");
    expect(handleSchema.safeParse("ab").success).toBe(false);
    expect(handleSchema.safeParse("-karak").success).toBe(false);
    expect(handleSchema.safeParse("kar ak").success).toBe(false);
    expect(handleSchema.safeParse("admin").success).toBe(false);
    expect(handleSchema.safeParse("doha-beans-2").success).toBe(true);
  });
  it("one view per device per 30 minutes", () => {
    const t = Date.now();
    expect(shouldCountView("x:1", t)).toBe(true);
    expect(shouldCountView("x:1", t + 10 * 60_000)).toBe(false);
    expect(shouldCountView("x:1", t + 31 * 60_000)).toBe(true);
  });
});
