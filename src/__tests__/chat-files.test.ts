import { describe, expect, it, vi } from "vitest";
import { CHAT_FILE_LIMITS, canRetry, fileFromMessage, isMetaFileHost, servedType } from "../modules/whatsapp/chat-files.logic";
import { WhatsappChatFileService, type ChatFileFetcher } from "../modules/whatsapp/chat-files.service";
import type { ChatFileRow, ChatFileStore } from "../modules/whatsapp/chat-files.repository";
import { parseWebhookPayload } from "../modules/whatsapp/webhook";

const T0 = new Date("2026-12-29T10:00:00Z");
const row = (o: Partial<ChatFileRow> = {}): ChatFileRow => ({ id: "f1", messageId: "m1", waMediaId: "99", phoneNumberId: "55", kind: "image", mimeType: "image/jpeg", name: null, size: 0, status: "PENDING", attempts: 0, triedAt: null, createdAt: T0, ...o });

describe("customer files: reading Meta's message", () => {
  it("takes the id, type, name and caption", () => {
    expect(fileFromMessage({ type: "audio", audio: { id: 7, mime_type: "audio/ogg; codecs=opus", voice: true } })).toEqual({ mediaId: "7", kind: "audio", mimeType: "audio/ogg", name: null, caption: "" });
    expect(fileFromMessage({ type: "document", document: { id: "8", mime_type: "application/pdf", filename: "../../a<b>.pdf", caption: "الفاتورة" } })).toMatchObject({ name: "ab.pdf", caption: "الفاتورة" });
    expect(fileFromMessage({ type: "text", text: { body: "hi" } })).toBeNull();
    expect(fileFromMessage({ type: "unsupported" })).toBeNull();
  });
  it("shows the caption as the message text, for customers and for the phone app", () => {
    const v = { metadata: { phone_number_id: "55" }, messages: [{ from: "1", id: "a", type: "image", image: { id: "9", mime_type: "image/jpeg", caption: "كام ده؟" } }], message_echoes: [{ to: "1", id: "b", type: "image", image: { id: "10", mime_type: "image/png" } }] };
    const [b] = parseWebhookPayload({ object: "whatsapp_business_account", entry: [{ changes: [{ value: v }] }] });
    expect(b.messages[0]).toMatchObject({ text: "كام ده؟", file: { mediaId: "9" } });
    expect(b.echoes[0]).toMatchObject({ text: "[image]", file: { mediaId: "10" } });
  });
});

describe("customer files: safety", () => {
  it("never shows HTML or SVG inside our page", () => {
    for (const t of ["text/html", "image/svg+xml", "application/pdf", "application/xhtml+xml"]) expect(servedType(t)).toEqual({ type: "application/octet-stream", inline: false });
    expect(servedType("image/jpeg").inline).toBe(true);
  });
  it("sends the token to Meta only", () => {
    const g = "https://graph.facebook.com/v21.0";
    expect(isMetaFileHost("https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", g)).toBe(true);
    for (const u of ["https://fbsbx.com.evil.io/x", "http://lookaside.fbsbx.com/x", "https://evilfbsbx.com/x", "nonsense"]) expect(isMetaFileHost(u, g)).toBe(false);
  });
  it("retries a few times, not after Meta's 7 days and not a removed file", () => {
    const later = (ms: number) => new Date(T0.getTime() + ms);
    expect(canRetry(row(), T0)).toBe(true);
    expect(canRetry(row({ status: "FAILED", attempts: 1, triedAt: T0 }), later(5_000))).toBe(false);
    expect(canRetry(row({ status: "FAILED", attempts: 1, triedAt: T0 }), later(60_000))).toBe(true);
    expect(canRetry(row({ status: "FAILED", attempts: CHAT_FILE_LIMITS.maxAttempts }), T0)).toBe(false);
    expect(canRetry(row(), later(8 * 24 * 3600_000))).toBe(false);
    expect(canRetry(row({ status: "REMOVED" }), T0)).toBe(false);
  });
});

describe("customer files: service", () => {
  function setup(fetchImpl: ChatFileFetcher["fetch"]) {
    let f = row();
    const store: ChatFileStore = {
      create: async () => f,
      get: async (t, id) => (t === "t1" && id === "f1" ? f : null),
      claim: async (_t, _id, attempts) => (f.attempts === attempts ? ((f = { ...f, attempts: attempts + 1, triedAt: T0 }), true) : false),
      finish: async (_t, _id, status, data) => { f = { ...f, status, size: data?.length ?? 0 }; },
      read: async () => null,
      clear: async () => true,
    };
    const fetcher = { fetch: vi.fn(fetchImpl) };
    return { fetcher, svc: new WhatsappChatFileService(store, fetcher, async () => ({ token: "k", phoneNumberId: "55" }), () => T0), get: () => f };
  }
  it("downloads once and opens for the same company only", async () => {
    const x = setup(async () => ({ tooBig: false, data: Buffer.from("abc"), mimeType: "image/jpeg" }));
    await Promise.all([x.svc.open("t1", "f1"), x.svc.open("t1", "f1").catch(() => {})]);
    expect(x.fetcher.fetch).toHaveBeenCalledTimes(1);
    expect((await x.svc.open("t1", "f1")).size).toBe(3);
    await expect(x.svc.open("t2", "f1")).rejects.toThrow(/isn't available/);
  });
  it("a failure is a clear message, not a crash", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const x = setup(async () => { throw new Error("401"); });
    await expect(x.svc.open("t1", "f1")).rejects.toThrow(/Open WhatsApp on the phone/);
    expect(x.get().status).toBe("FAILED");
  });
});
