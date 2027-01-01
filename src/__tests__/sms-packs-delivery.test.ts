import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_SMS_PACKS, findPack, grantSmsPack, readSmsPacks, smsPacksSchema } from "../modules/sms/sms-packs";
import { canMoveTo, mapTwilioStatus, smsOptIntent, statusesBelow, twilioSignature, validTwilioSignature } from "../modules/sms/sms-twilio-webhook";
import { TwilioSmsProvider, twilioStatusUrl } from "../modules/sms/sms-provider";

describe("SMS packs", () => {
  it("falls back to the default packs when nothing (or junk) is saved", () => {
    expect(readSmsPacks([])).toEqual(DEFAULT_SMS_PACKS);
    expect(readSmsPacks(null)).toEqual(DEFAULT_SMS_PACKS);
    expect(readSmsPacks([{ id: "x", messages: -1, priceUsd: 2 }])).toEqual(DEFAULT_SMS_PACKS);
    expect(readSmsPacks([{ id: "Big", messages: 100, priceUsd: 3.456 }])).toEqual([{ id: "big", messages: 100 }]);
  });
  it("takes the biggest provider tier (1,250,000 messages)", () => {
    const packs = [500, 2000, 5000, 10000, 20000, 40000, 80000, 160000, 320000, 640000, 1250000].map((messages, i) => ({ id: `t${i}`, messages }));
    expect(readSmsPacks(packs).map((p) => p.messages)).toEqual(packs.map((p) => p.messages));
    expect(readSmsPacks([{ id: "x", messages: 10_000_001 }])).not.toContainEqual({ id: "x", messages: 10_000_001 });
  });

  it("takes up to 40 packs (all the provider tiers)", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, messages: i + 1 }));
    expect(readSmsPacks(many(40))).toHaveLength(40);
    expect(smsPacksSchema.safeParse(many(41)).success).toBe(false);
  });

  it("refuses duplicate ids and finds packs case-insensitively", () => {
    expect(smsPacksSchema.safeParse([{ id: "a", messages: 1, priceUsd: 1 }, { id: "A", messages: 2, priceUsd: 2 }]).success).toBe(false);
    expect(findPack(DEFAULT_SMS_PACKS, "P500")?.messages).toBe(500);
    expect(findPack(DEFAULT_SMS_PACKS, "nope")).toBeNull();
  });
  it("adds a pack once per order", async () => {
    const ledger: { refId: string; amount: number }[] = [];
    let balance = 10;
    const tx = {
      smsCreditTransaction: {
        findFirst: async (a: { where: { refId: string } }) => ledger.find((l) => l.refId === a.where.refId) ?? null,
        create: async (a: { data: { refId: string; amount: number } }) => ledger.push(a.data),
      },
      smsSettings: { upsert: async (a: { update: { balance: { increment: number } } }) => (balance += a.update.balance.increment) },
    };
    expect(await grantSmsPack(tx, "t1", 500, "order-1")).toBe(500);
    expect(await grantSmsPack(tx, "t1", 500, "order-1")).toBe(0);
    expect(balance).toBe(510);
  });
});

describe("Twilio webhooks", () => {
  // نفس الخطوات المكتوبة في دوكيومنتيشن Twilio: URL + (اسم+قيمة) مترتبين بالاسم ← HMAC-SHA1 ← base64
  it("signs like Twilio documents it", () => {
    const params = { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" };
    const url = "https://example.com/myapp.php?foo=1&bar=2";
    const manual = createHmac("sha1", "12345").update(url + "CallSidCA1234567890ABCDECaller+12349013030Digits1234From+12349013030To+18005551212").digest("base64");
    expect(twilioSignature("12345", url, params)).toBe(manual);
    expect(validTwilioSignature("12345", url, params, manual)).toBe(true);
    expect(validTwilioSignature("12345", url, { ...params, Digits: "9" }, manual)).toBe(false);
    expect(validTwilioSignature("other", url, params, manual)).toBe(false);
    expect(validTwilioSignature("12345", url, params, undefined)).toBe(false);
    expect(validTwilioSignature("", url, params, "x")).toBe(false);
  });
  it("moves message status forward only", () => {
    expect(mapTwilioStatus("delivered")).toBe("DELIVERED");
    expect(mapTwilioStatus("undelivered")).toBe("FAILED");
    expect(mapTwilioStatus("queued")).toBeNull();
    expect(canMoveTo("SENT", "DELIVERED")).toBe(true);
    expect(canMoveTo("DELIVERED", "SENT")).toBe(false);
    expect(canMoveTo("DELIVERED", "FAILED")).toBe(false);
    expect(statusesBelow("DELIVERED").sort()).toEqual(["QUEUED", "SENT"]);
    expect(statusesBelow("SENT")).toEqual(["QUEUED"]);
  });
  it("understands STOP / START in English and Arabic", () => {
    expect(smsOptIntent("STOP")).toBe("OUT");
    expect(smsOptIntent(" Unsubscribe ")).toBe("OUT");
    expect(smsOptIntent("إلغاء")).toBe("OUT");
    expect(smsOptIntent("START")).toBe("IN");
    expect(smsOptIntent("اشتراك")).toBe("IN");
    expect(smsOptIntent("stop my booking please")).toBeNull();
    expect(smsOptIntent("yes")).toBeNull();
  });
  it("asks Twilio for delivery reports on every message", async () => {
    let body = "";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_u: string, init: { body: string }) => {
      body = init.body;
      return new Response(JSON.stringify({ sid: "SM1", status: "queued" }), { status: 201 });
    }) as never;
    try {
      const url = twilioStatusUrl({ PUBLIC_API_BASE_URL: "https://api.example.com/" } as never);
      expect(url).toBe("https://api.example.com/api/public/sms/twilio/status");
      const r = await new TwilioSmsProvider({ accountSid: "AC1", authToken: "t", from: "+1555", statusCallbackUrl: url }).send({ to: "97455551234", body: "hi" });
      expect(r).toEqual({ ok: true, providerId: "SM1" });
      expect(new URLSearchParams(body).get("StatusCallback")).toBe(url);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
