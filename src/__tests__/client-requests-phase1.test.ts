import { describe, expect, it } from "vitest";
import { cateringSchema } from "../modules/catalog/catering";
import { updateListingSchema } from "../modules/properties/properties.schemas";

const base = { serviceType: "open_buffet", pricing: "per_person", minPeople: 10 } as const;

describe("catering: merchant's own included items", () => {
  it("defaults to empty for old packages, trims and removes repeats", () => {
    expect(cateringSchema.parse(base).customIncludes).toEqual([]);
    expect(cateringSchema.parse({ ...base, customIncludes: [" Flowers ", "FLOWERS", "", "عصير"] }).customIncludes).toEqual(["Flowers", "عصير"]);
  });
  it("limits the number and length", () => {
    expect(cateringSchema.safeParse({ ...base, customIncludes: Array(13).fill("x") }).success).toBe(false);
    expect(cateringSchema.safeParse({ ...base, customIncludes: ["x".repeat(61)] }).success).toBe(false);
  });
});

describe("property video / virtual tour links", () => {
  it("accepts https only and turns empty into null", () => {
    expect(updateListingSchema.parse({ videoUrl: " https://youtu.be/abc " }).videoUrl).toBe("https://youtu.be/abc");
    expect(updateListingSchema.parse({ tourUrl: "" }).tourUrl).toBeNull();
    for (const bad of ["javascript:alert(1)", "http://a.com", "https://u:p@a.com", "nope"]) expect(updateListingSchema.safeParse({ videoUrl: bad }).success).toBe(false);
  });
});
