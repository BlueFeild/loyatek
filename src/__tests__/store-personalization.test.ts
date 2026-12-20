import { describe, expect, it } from "vitest";
import { answersKey, personalizationSchema, resolveAnswers, sniffImage } from "../modules/store/store-personalization";
import { productInput } from "../modules/store/store.logic";

const fields = personalizationSchema.parse([
  { id: "hero", type: "text", label: "Character", required: true, suggestions: ["Hero"], suggestionsByChoice: { Boy: ["Lion", "Pilot"], Girl: ["Princess"] } },
  { id: "kid", type: "photos", label: "Child photos", required: true, minPhotos: 1, maxPhotos: 3 },
  { id: "note", type: "text", label: "Dedication", required: false, maxLength: 10 },
]);
const U = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

describe("store personalization", () => {
  it("fills defaults and limits fields", () => {
    expect(fields[0]).toMatchObject({ maxLength: 100, suggestionsByChoice: { Boy: ["Lion", "Pilot"] } });
    expect(fields[1]).toMatchObject({ minPhotos: 1, maxPhotos: 3 });
    expect(personalizationSchema.safeParse(Array.from({ length: 7 }, (_, i) => ({ id: `f${i}`, type: "text", label: "x" }))).success).toBe(false);
    expect(personalizationSchema.safeParse([{ id: "a", type: "text", label: "x" }, { id: "a", type: "text", label: "y" }]).success).toBe(false);
    expect(productInput.safeParse({ name: "Book", price: 10, personalization: [{ id: "a", type: "video", label: "x" }] }).success).toBe(false);
  });
  it("checks required, length and photo count; free text allowed", () => {
    expect(() => resolveAnswers("Book", fields, [{ fieldId: "kid", uploadIds: [U(1)] }])).toThrow(/Character/);
    expect(() => resolveAnswers("Book", fields, [{ fieldId: "hero", text: "Lion" }])).toThrow(/photos/);
    expect(() => resolveAnswers("Book", fields, [{ fieldId: "hero", text: "x" }, { fieldId: "kid", uploadIds: [U(1), U(2), U(3), U(4)] }])).toThrow(/Up to 3/);
    expect(() => resolveAnswers("Book", fields, [{ fieldId: "hero", text: "x" }, { fieldId: "kid", uploadIds: [U(1)] }, { fieldId: "note", text: "12345678901" }])).toThrow(/too long/);
    expect(() => resolveAnswers("Book", fields, [{ fieldId: "zzz", text: "x" }])).toThrow();
    const a = resolveAnswers("Book", fields, [{ fieldId: "hero", text: " Space cat " }, { fieldId: "kid", uploadIds: [U(1), U(1)] }]);
    expect(a).toEqual([{ fieldId: "hero", label: "Character", value: "Space cat" }, { fieldId: "kid", label: "Child photos", uploadIds: [U(1)] }]);
    expect(answersKey(a)).not.toBe(answersKey([{ fieldId: "hero", label: "Character", value: "Lion" }]));
  });
  it("sniffs image types", () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("<svg></svg>"))).toBeNull();
  });
});
