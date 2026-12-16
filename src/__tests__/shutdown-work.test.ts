import { describe, expect, it, vi } from "vitest";

vi.mock("../config/db", () => ({ prisma: {} }));
import { isShuttingDown, markShuttingDown, pendingWork, trackWork } from "../utils/shutdown";
import { CampaignSender, INTERRUPTED_NOTE } from "../modules/whatsapp/campaign-sender.service";
import { SmsService } from "../modules/sms/sms.service";

// ملف لوحده: markShuttingDown مالوش رجوع جوه نفس العملية (OPS-R-19 + OPS-R-06)
describe("work in the background at shutdown", () => {
  it("pendingWork waits for running work, including work that starts late or fails", async () => {
    const log: string[] = [];
    void trackWork(
      (async () => {
        await new Promise((r) => setTimeout(r, 20));
        void trackWork(new Promise<void>((r) => setTimeout(() => (log.push("second"), r()), 20)));
        log.push("first");
      })()
    );
    trackWork(Promise.reject(new Error("x"))).catch(() => undefined);
    await pendingWork();
    expect(log).toEqual(["first", "second"]);
  });

  it("campaigns stop between messages and stay resumable; unsent SMS are refunded", async () => {
    const list = Array.from({ length: 40 }, (_, i) => ({ phone: `974550000${String(i).padStart(2, "0")}`, name: "" }));
    let finished: unknown[] = [];
    const sent: string[] = [];
    const store: any = {
      connection: async () => ({ token: "t", phoneNumberId: "p" }),
      findForSend: async () => ({ id: "c1", tenantId: "t1", kind: "TEXT", status: "DRAFT", sentCount: 0, audioBase64: null, recipients: list, audienceTags: [], audienceMatch: "any", template: null }),
      optedOutAmong: async () => new Set(),
      claim: async () => true,
      newRound: async () => {},
      progress: async () => {},
      recordOutgoing: async () => {},
      finish: async (...a: unknown[]) => void (finished = a),
    };
    const gateway: any = { sendHelloWorld: async (_c: unknown, to: string) => (sent.push(to), await new Promise((r) => setTimeout(r, 5)), { ok: true }) };
    const sender = new CampaignSender(store, gateway);
    await sender.start("t1", "c1");

    let balance = 100;
    let smsFinish: any = null;
    const smsStore: any = {
      getCampaign: async () => ({ id: "s1", tenantId: "t1", name: "n", body: "hi", status: "DRAFT", audienceTags: [], recipients: list }),
      claim: async () => true,
      optedOutPhones: async () => new Set(),
      spend: async (_t: string, n: number) => ((balance -= n), true),
      adjust: async (_t: string, n: number) => (balance += n),
      account: async () => ({ balance, senderName: null, unlimited: false }),
      startSending: async () => {},
      createMessage: async () => ({ id: "m" }),
      updateMessage: async () => {},
      progress: async () => {},
      finish: async (_id: string, d: unknown) => void (smsFinish = d),
    };
    const sms = new SmsService(smsStore, () => ({ name: "fake", send: async () => (await new Promise((r) => setTimeout(r, 5)), { ok: true }) }) as any);
    await sms.start("t1", "s1");

    markShuttingDown();
    expect(isShuttingDown()).toBe(true);
    await pendingWork();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThan(40);
    expect(finished.slice(1, 3)).toEqual(["FAILED", sent.length]);
    expect(finished[5]).toBe(INTERRUPTED_NOTE);
    expect(smsFinish.status).toBe("FAILED");
    expect(smsFinish.sentCount).toBeLessThan(40);
    expect(balance).toBe(100 - smsFinish.sentCount);
    expect(smsFinish.segmentsUsed).toBe(smsFinish.sentCount);
  });
});
