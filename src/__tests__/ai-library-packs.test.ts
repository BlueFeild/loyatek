import { describe, expect, it } from "vitest";
import { DEFAULT_AI_CREDIT_PACKS, aiCreditPacksSchema, findAiCreditPack, grantAiCreditPack, readAiCreditPacks } from "../modules/ai/ai-credit-packs";
import { describeInput, extractTexts, libraryTypeOf } from "../modules/ai/ai-library.logic";
import { AiLibraryService } from "../modules/ai/ai-library.service";
import type { LibraryStore } from "../modules/ai/ai-library.repository";

describe("AI credit packs", () => {
  it("falls back to the defaults and normalizes ids/prices", () => {
    expect(readAiCreditPacks([])).toEqual(DEFAULT_AI_CREDIT_PACKS);
    expect(readAiCreditPacks(null)).toEqual(DEFAULT_AI_CREDIT_PACKS);
    expect(readAiCreditPacks([{ id: "x", credits: 0, priceUsd: 2 }])).toEqual(DEFAULT_AI_CREDIT_PACKS);
    expect(readAiCreditPacks([{ id: "Big", credits: 100, priceUsd: 3.456 }])).toEqual([{ id: "big", credits: 100, priceUsd: 3.46 }]);
    expect(aiCreditPacksSchema.safeParse([{ id: "a", credits: 1, priceUsd: 1 }, { id: "A", credits: 2, priceUsd: 2 }]).success).toBe(false);
    expect(findAiCreditPack(DEFAULT_AI_CREDIT_PACKS, "C500")?.credits).toBe(500);
    expect(findAiCreditPack(DEFAULT_AI_CREDIT_PACKS, "nope")).toBeNull();
  });

  it("grants through the ledger with reason PACK and the order id", async () => {
    const calls: any[] = [];
    const ledger = { apply: async (m: any, tx: any) => (calls.push({ m, tx }), 150) };
    expect(await grantAiCreditPack(ledger, "TX", "t1", 100, "order-1")).toBe(100);
    expect(calls[0].m).toMatchObject({ tenantId: "t1", amount: 100, reason: "PACK", refId: "order-1", createdById: null });
    expect(calls[0].tx).toBe("TX");
    expect(await grantAiCreditPack(ledger, "TX", "t1", 0, "order-2")).toBe(0);
    await expect(grantAiCreditPack({ apply: async () => null }, "TX", "t1", 5, "o")).rejects.toThrow();
  });
});

describe("AI library logic", () => {
  it("maps tools to types", () => {
    expect(libraryTypeOf("copywriter")).toBe("text");
    expect(libraryTypeOf("poster")).toBe("poster");
    expect(libraryTypeOf("slideshow")).toBe("video");
    expect(libraryTypeOf("audit")).toBeNull();
  });
  it("extracts texts and titles from any shape without crashing", () => {
    expect(extractTexts({ variants: [{ text: " Hi ", hashtags: ["#a", 3] }, { text: "" }] })).toEqual(["Hi\n\n#a"]);
    expect(extractTexts({ ideas: [{ title: "Eid", caption: "Sale" }] })).toEqual(["Eid\nSale"]);
    expect(extractTexts(null)).toEqual([]);
    expect(describeInput({ topic: "Coffee" })).toBe("Coffee");
    expect(describeInput({ lines: ["", "Line"] })).toBe("Line");
    expect(describeInput(42)).toBe("");
  });
});

function fakeStore(over: Partial<LibraryStore> = {}): LibraryStore {
  return {
    list: async () => [],
    setFavorite: async () => true,
    remove: async () => "deleted",
    photoTargets: async () => ({ menu: [], store: [] }),
    setMenuPhoto: async () => true,
    addStorePhoto: async () => true,
    ...over,
  };
}
const png = { id: "a1", kind: "image", mimeType: "image/png", data: Buffer.from("png") };

describe("AiLibraryService", () => {
  it("copies an image asset as a data URL to the menu item", async () => {
    let got = "";
    const svc = new AiLibraryService(fakeStore({ setMenuPhoto: async (_t, _i, d) => ((got = d), true) }), { save: async () => ({ id: "", size: 0 }), get: async () => png });
    await svc.useAsPhoto("t1", "a1", "menu", "m1");
    expect(got).toBe(`data:image/png;base64,${Buffer.from("png").toString("base64")}`);
  });
  it("refuses videos, other companies' files and missing items", async () => {
    const vid = new AiLibraryService(fakeStore(), { save: async () => ({ id: "", size: 0 }), get: async () => ({ ...png, kind: "video", mimeType: "video/mp4" }) });
    await expect(vid.useAsPhoto("t1", "a1", "menu", "m1")).rejects.toMatchObject({ status: 400 });
    const none = new AiLibraryService(fakeStore(), { save: async () => ({ id: "", size: 0 }), get: async () => null });
    await expect(none.useAsPhoto("t1", "a1", "menu", "m1")).rejects.toMatchObject({ status: 404 });
    const noItem = new AiLibraryService(fakeStore({ addStorePhoto: async () => false }), { save: async () => ({ id: "", size: 0 }), get: async () => png });
    await expect(noItem.useAsPhoto("t1", "a1", "store", "p1")).rejects.toMatchObject({ status: 404 });
  });
  it("won't delete a video that is still being made", async () => {
    const svc = new AiLibraryService(fakeStore({ remove: async () => "pending" }), { save: async () => ({ id: "", size: 0 }), get: async () => null });
    await expect(svc.remove("t1", "g1")).rejects.toMatchObject({ status: 409 });
  });
});
