import { describe, expect, it } from "vitest";
import { CampaignDraftService, campaignDraftSchema, type CampaignDraft, type CampaignDraftStore } from "../modules/whatsapp/campaign-drafts.service";
import { isMetaTestNumber } from "../modules/whatsapp/whatsapp.service";
import { CampaignSender } from "../modules/whatsapp/campaign-sender.service";

const input = {
  name: "New year", mode: "numbers", numbers: "+97455551234", kind: "text", body: "Happy new year",
  order: { on: false, text: "Order now", url: "" }, contact: { on: true, text: "Contact us", kind: "reply", phone: "" },
};
const draft = campaignDraftSchema.parse(input);
const store = (over: Partial<CampaignDraftStore> = {}): CampaignDraftStore => ({
  create: async () => ({ id: "c1" }), update: async () => "ok", attach: async () => true, read: async () => ({ status: "DRAFT", draft }), ...over,
});

describe("saved campaigns", () => {
  it("fills the fields that were left empty", () => {
    expect(draft).toMatchObject({ tags: [], file: null, later: false, media: null, sent: null, ratio: "1:1" });
  });
  it("an unfinished campaign can be saved, a wrong one can't", () => {
    expect(campaignDraftSchema.safeParse({ ...input, name: "", body: "" }).success).toBe(true);
    expect(campaignDraftSchema.safeParse({ ...input, kind: "audio" }).success).toBe(false);
    expect(campaignDraftSchema.safeParse({ ...input, media: { id: "not-an-id", kind: "image", name: "x" } }).success).toBe(false);
  });
  it("opens with the same fields, and says why it can't change a sent one", async () => {
    expect((await new CampaignDraftService(store()).open("t", "c1")).draft).toEqual(draft);
    await expect(new CampaignDraftService(store({ update: async () => "busy" })).update("t", "c1", draft)).rejects.toMatchObject({ status: 409 });
    await expect(new CampaignDraftService(store({ update: async () => "missing" })).update("t", "c1", draft)).rejects.toMatchObject({ status: 404 });
    await expect(new CampaignDraftService(store({ read: async () => ({ status: "SENT", draft: null }) })).open("t", "c1")).rejects.toMatchObject({ code: "NO_DRAFT" });
  });
});

describe("campaigns without an approved message", () => {
  const send = (campaign: object, realNumber: boolean) =>
    new CampaignSender({ connection: async () => ({ token: "t", phoneNumberId: "1", realNumber }), findForSend: async () => ({ id: "c", tenantId: "t", kind: "TEXT", status: "DRAFT", sentCount: 0, audioBase64: null, recipients: [{ phone: "97455551234", name: "" }], audienceTags: [], audienceMatch: "any", template: null, ...campaign }) } as never, {} as never).start("t", "c");
  it("a saved campaign doesn't go out by itself", async () => {
    await expect(send({ unfinished: true }, false)).rejects.toThrow(/only saved/);
  });
  it("Meta's hello_world is never used from a real number", async () => {
    await expect(send({}, true)).rejects.toThrow(/Meta approved/);
  });
  it("knows Meta's free test numbers", () => {
    expect(isMetaTestNumber("+1 555-677-7585")).toBe(true);
    expect(isMetaTestNumber("+974 6654 9998")).toBe(false);
    expect(isMetaTestNumber(null)).toBe(false);
  });
});
