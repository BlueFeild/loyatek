import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { MEDIA_LIMITS, checkMedia, cleanMediaName, quotaProblem, sniffMedia } from "../modules/whatsapp/media.logic";
import { WhatsappMediaService, type ChatMediaGateway } from "../modules/whatsapp/media.service";
import type { MediaStore } from "../modules/whatsapp/media.repository";
import { finalAudience, parseAudienceFile, parseTypedNumbers } from "../modules/whatsapp/audience-input";
import { clickLabel, reachCsv, reachTotals, statusesFor } from "../modules/whatsapp/reach.logic";
import { ReachService } from "../modules/whatsapp/reach.service";
import type { ReachStore } from "../modules/whatsapp/reach.repository";
import { parseWebhookPayload } from "../modules/whatsapp/webhook";
import { packStyle, unpackStyle } from "../modules/whatsapp/ai-agent.repository";
import { buildAgentPrompt } from "../modules/ai/agent.prompts";

const pad = (head: number[] | string, size = 64) => Buffer.concat([typeof head === "string" ? Buffer.from(head, "latin1") : Buffer.from(head), Buffer.alloc(size)]);
const JPG = pad([0xff, 0xd8, 0xff, 0xe0]);
const MP4 = pad("\0\0\0\x18ftypisom");

describe("media validation", () => {
  it("detects the real type from the bytes", () => {
    expect(sniffMedia(JPG)).toBe("image/jpeg");
    expect(sniffMedia(pad([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    expect(sniffMedia(pad("RIFF\0\0\0\0WEBP"))).toBe("image/webp");
    expect(sniffMedia(MP4)).toBe("video/mp4");
  });
  it("refuses other files (svg, html, pdf, heic, mov)", () => {
    for (const f of ["<svg xmlns='http://www.w3.org/2000/svg'>", "<!DOCTYPE html>", "%PDF-1.7      ", "\0\0\0\x18ftypheic", "\0\0\0\x14ftypqt  "]) expect(checkMedia(pad(f)).ok).toBe(false);
    expect(checkMedia(Buffer.alloc(0)).ok).toBe(false);
  });
  it("applies Meta's size limits per kind", () => {
    expect(checkMedia(pad([0xff, 0xd8, 0xff], MEDIA_LIMITS.imageMaxBytes)).ok).toBe(false);
    expect(checkMedia(pad("\0\0\0\x18ftypmp42", MEDIA_LIMITS.imageMaxBytes)).ok).toBe(true);
    expect(checkMedia(pad("\0\0\0\x18ftypmp42", MEDIA_LIMITS.videoMaxBytes)).ok).toBe(false);
  });
  it("cleans names and checks the quota", () => {
    expect(cleanMediaName("../../etc/صورة 1.jpg", "image")).toBe("صورة 1.jpg");
    expect(cleanMediaName("", "video")).toBe("video.mp4");
    expect(quotaProblem(90, 10, 100)).toBeNull();
    expect(quotaProblem(91, 10, 100)).not.toBeNull();
  });
});

describe("media in a chat", () => {
  const item = { id: "m1", kind: "image", name: "a.jpg", mimeType: "image/jpeg", size: JPG.length, createdAt: new Date() };
  const make = (lastIn: Date | null, mimeType = "image/jpeg") => {
    const log: string[] = [];
    const store = { meta: async (t: string, id: string) => (t === "A" && id === "m1" ? { ...item, mimeType } : null), read: async () => JPG } as unknown as MediaStore;
    const chat: ChatMediaGateway = {
      sender: async () => ({ token: "t", phoneNumberId: "p" }),
      lastInboundAt: async () => lastIn,
      upload: async () => (log.push("upload"), { ok: true, mediaId: "meta1" }),
      send: async (_t, _p, to, kind, id, caption) => (log.push(`send ${to} ${kind} ${id} ${caption}`), { ok: true, messageId: "w1" }),
      record: async (m) => (log.push(`record ${m.kind} ${m.body}`), m),
    };
    return { s: new WhatsappMediaService(store, chat), log };
  };
  it("uploads, sends and records inside the 24h window", async () => {
    const { s, log } = make(new Date());
    await s.sendToChat("A", "+974 5555 1234", "m1", "Hi");
    expect(log).toEqual(["upload", "send 97455551234 image meta1 Hi", "record image:m1 Hi"]);
  });
  it("refuses outside the window, WebP, and another company's file", async () => {
    for (const [svc, tenant] of [[make(new Date(Date.now() - 25 * 3600_000)), "A"], [make(null), "A"], [make(new Date(), "image/webp"), "A"], [make(new Date()), "B"]] as const) {
      await expect(svc.s.sendToChat(tenant, "97455551234", "m1", "")).rejects.toThrow();
      expect(svc.log).toEqual([]);
    }
  });
});

describe("campaign audience", () => {
  it("cleans typed numbers: separators, names, Arabic digits, duplicates, missing country code", () => {
    const r = parseTypedNumbers("+974 5555 1234\n0097455551234, 97455550001\nسارة ٩٧٤٥٥٥٥٠٠٠٢\n97455550003, Omar Ali\n55551234\n\nabc");
    expect(r.people).toEqual([
      { phone: "97455551234", name: "" },
      { phone: "97455550001", name: "" },
      { phone: "97455550002", name: "سارة" },
      { phone: "97455550003", name: "Omar Ali" },
    ]);
    expect(r).toMatchObject({ found: 7, duplicates: 1, invalid: 2, invalidSamples: ["55551234", "abc"] });
  });
  const file = (rows: unknown[][], type: "xlsx" | "csv" = "xlsx") => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "S");
    return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: type })).toString("base64");
  };
  it("reads Excel and CSV with headers in both languages, and files without headers", async () => {
    const en = (await parseAudienceFile(file([["Name", "Phone"], ["Sara", 97455551234], ["Dup", "+97455551234"], ["Bad", "12"]])))!;
    expect(en.people).toEqual([{ phone: "97455551234", name: "Sara" }]);
    expect(en).toMatchObject({ found: 3, duplicates: 1, invalid: 1 });
    expect((await parseAudienceFile(file([["الاسم", "رقم الجوال"], ["عمر", "97455550001"]])))!.people).toEqual([{ phone: "97455550001", name: "عمر" }]);
    expect((await parseAudienceFile(file([["97455550001", "Omar"], ["97455550002", "Mona"]], "csv")))!.people).toEqual([
      { phone: "97455550001", name: "Omar" },
      { phone: "97455550002", name: "Mona" },
    ]);
  });
  it("removes unsubscribed people before the cap", () => {
    const people = ["1", "2", "3", "4"].map((phone) => ({ phone, name: "" }));
    expect(finalAudience(people, new Set(["1"]), 2)).toEqual({ people: [people[1], people[2]], optedOut: 1, overLimit: 1 });
    expect(finalAudience(people, new Set(), null)).toMatchObject({ optedOut: 0, overLimit: 0 });
  });
});

describe("reach", () => {
  it("totals are cumulative and count unsubscribed people as targeted", () => {
    expect(
      reachTotals(
        [
          { status: "sent", count: 4, clicked: 0 },
          { status: "delivered", count: 3, clicked: 1 },
          { status: "read", count: 2, clicked: 2 },
          { status: "failed", count: 1, clicked: 0 },
        ],
        5
      )
    ).toEqual({ targeted: 15, sent: 9, delivered: 5, read: 2, clicked: 3, failed: 1, skipped: 5 });
    expect(statusesFor("delivered")).toEqual(["delivered", "read"]);
    expect(statusesFor("clicked")).toBeNull();
  });
  it("CSV can't carry a formula", () => {
    const csv = reachCsv([{ id: "1", name: "=HYPERLINK(1)", phone: "97455551234", campaignId: "c", campaign: 'A "B"', status: "read", error: null, clickedButton: null, clickedAt: null, at: new Date(0) }]);
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).toContain('"A ""B"""');
  });
  const value = (m: object) => ({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" }, messages: [m] } }] }] });
  it("records the first tap of a quick reply, with the card number", async () => {
    const saved: unknown[] = [];
    const s = new ReachService({ recordClick: async (c: unknown) => (saved.push(c), true) } as unknown as ReachStore);
    const [tap] = parseWebhookPayload(value({ from: "97455551234", id: "in1", type: "button", button: { text: "Order now", payload: "card2_btn1" }, context: { id: "wamid.1" } }))[0].messages;
    expect(tap.contextId).toBe("wamid.1");
    expect(await s.noteTap("T", tap, new Date(0))).toBe(true);
    expect(saved).toEqual([{ tenantId: "T", phone: "97455551234", contextId: "wamid.1", button: "Order now · #2", at: new Date(0) }]);
    const [text] = parseWebhookPayload(value({ from: "97455551234", id: "in2", type: "text", text: { body: "hi" }, context: { id: "wamid.1" } }))[0].messages;
    expect(await s.noteTap("T", text)).toBe(false);
    expect(saved).toHaveLength(1);
    expect(clickLabel("Contact us", "btn2")).toBe("Contact us");
  });
});

describe("AI tone and hand-over", () => {
  it("is stored beside the dialect and old values still read", () => {
    expect(unpackStyle("qatari")).toEqual({ dialect: "qatari", tone: "friendly", handoff: "unknown" });
    const s = { dialect: "msa", tone: "formal", handoff: "asked" } as const;
    expect(unpackStyle(packStyle(s))).toEqual(s);
    expect(packStyle({ dialect: "auto", tone: "friendly", handoff: "unknown" })).toBe("auto");
  });
  it("reaches the prompt", () => {
    const business = { name: "A", industry: "X", currency: "QAR", knowledge: "", menu: [], services: [], bookingHours: null, links: { booking: null, menu: null, links: null }, dialect: "auto" as const, booking: null };
    const ask = { history: [], message: "hi", customerName: null };
    expect(buildAgentPrompt({ ...ask, business: { ...business, tone: "formal", handoff: "asked" } })).toMatch(/formal and respectful[\s\S]*hand-over rule/);
    expect(buildAgentPrompt({ ...ask, business })).not.toMatch(/hand-over rule|Tone:/);
  });
});
