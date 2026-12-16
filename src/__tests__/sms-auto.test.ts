import { describe, expect, it } from "vitest";
import { decide, defaultRules, mergeRules, parseRules, renderAutoText, textFor, AUTO_EVENTS, AUTO_DEFAULT_TEXTS } from "../modules/sms/sms-auto.logic";
import { SmsAutoService, type AutoSettingsStore } from "../modules/sms/sms-auto";
import { FakeSmsProvider } from "../modules/sms/sms-provider";
import type { AutoRules } from "../modules/sms/sms-auto.logic";

function setup(opts: { rules?: Partial<AutoRules>; live?: boolean; balance?: number; optedOut?: string[] } = {}) {
  const rules = { ...defaultRules(), ...(opts.rules ?? {}) } as AutoRules;
  const msgs: { id: string; status: string; ref: string | null; event: string; body: string }[] = [];
  let balance = opts.balance ?? 10;
  const ledgerLog: number[] = [];
  const store: AutoSettingsStore = {
    get: async () => ({ lang: "en", rules }),
    save: async () => {},
    moduleLive: async () => opts.live ?? true,
    alreadySent: async (_t, e, ref) => msgs.some((m) => m.event === e && m.ref === ref && m.status !== "FAILED"),
    createMessage: async (m) => void msgs.push({ id: m.id, status: "QUEUED", ref: m.ref, event: m.event, body: m.body }),
    finishMessage: async (id, d) => void (msgs.find((m) => m.id === id)!.status = d.status),
  };
  const ledger = {
    spend: async (_t: string, n: number) => (balance >= n ? ((balance -= n), ledgerLog.push(-n), true) : false),
    adjust: async (_t: string, n: number) => ((balance += n), ledgerLog.push(n), balance),
    account: async () => ({ balance, senderName: null, unlimited: false }),
    optedOutPhones: async (_t: string, p: string[]) => new Set(p.filter((x) => (opts.optedOut ?? []).includes(x))),
  };
  const provider = new FakeSmsProvider();
  const svc = new SmsAutoService(store, ledger as never, () => provider);
  return { svc, msgs, provider, get balance() { return balance; }, ledgerLog };
}
const on = (mode: "always" | "if_whatsapp_fails") => ({ booking_confirmed: { enabled: true, mode, text: null } });
const vars = { name: "Sara", business: "Clinic", date: "Dec 5", time: "10:00", link: "https://x.test/m" };

describe("sms-auto logic", () => {
  it("decide: off / always / fallback", () => {
    const r = defaultRules().booking_confirmed;
    expect(decide(r, false)).toBe("off");
    expect(decide({ ...r, enabled: true, mode: "always" }, true)).toBe("send");
    expect(decide({ ...r, enabled: true }, true)).toBe("whatsapp_delivered");
    expect(decide({ ...r, enabled: true }, false)).toBe("send");
  });
  it("render fills placeholders and keeps unknown ones", () => {
    expect(renderAutoText("Hi {name}, {x} at {business} !", { name: "Sara", business: "" })).toBe("Hi Sara, {x} at!");
  });
  it("parse/merge rules tolerate junk and reset empty text", () => {
    expect(parseRules("bad").order_ready.enabled).toBe(false);
    const r = parseRules({ order_ready: { enabled: true, mode: "nope" }, wallet_card: { enabled: true } });
    expect(r.wallet_card.enabled).toBe(true);
    expect(r.order_ready.enabled).toBe(false);
    const m = mergeRules(r, { wallet_card: { text: "  " }, order_ready: { text: "Ready {name}" } });
    expect(m.wallet_card.text).toBeNull();
    expect(textFor("order_ready", m.order_ready, "ar")).toBe("Ready {name}");
  });
  it("every event has EN + AR defaults", () => {
    for (const e of AUTO_EVENTS) expect(AUTO_DEFAULT_TEXTS[e].en && AUTO_DEFAULT_TEXTS[e].ar).toBeTruthy();
  });
});

describe("SmsAutoService", () => {
  it("two events at the same moment: the loser is refunded and nothing is sent twice (PRD-R-16)", async () => {
    const t = setup({ rules: on("always") });
    (t.svc as any).settingsStore.alreadySent = async () => false; // الاتنين عدّوا من الفحص الأول
    (t.svc as any).settingsStore.reserveMessage = async (m: any) => {
      if (t.msgs.some((x) => x.ref === m.ref)) return false;
      t.msgs.push({ id: m.id, status: "QUEUED", ref: m.ref, event: m.event, body: m.body });
      return true;
    };
    const before = t.balance;
    const r = await Promise.all([1, 2].map(() => t.svc.send("t", "booking_confirmed", "+97455551234", vars, { whatsappDelivered: false, ref: "b1" })));
    expect(r.sort()).toEqual(["duplicate", "sent"]);
    expect(t.msgs).toHaveLength(1);
    expect(t.ledgerLog.reduce((a, b) => a + b, 0)).toBe(t.ledgerLog[0]); // خصم واحد بس
    expect(t.balance).toBe(before + t.ledgerLog[0]);
  });
  it("always mode sends even when WhatsApp worked, once per ref", async () => {
    const t = setup({ rules: on("always") });
    expect(await t.svc.send("t", "booking_confirmed", "+974 5555 1234", vars, { whatsappDelivered: true, ref: "b1" })).toBe("sent");
    expect(await t.svc.send("t", "booking_confirmed", "+974 5555 1234", vars, { whatsappDelivered: true, ref: "b1" })).toBe("duplicate");
    expect(t.provider.sent[0].body).toContain("Sara");
    expect(t.balance).toBe(9);
  });
  it("fallback mode only when WhatsApp failed", async () => {
    const t = setup({ rules: on("if_whatsapp_fails") });
    expect(await t.svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: true })).toBe("whatsapp_delivered");
    expect(await t.svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: false })).toBe("sent");
  });
  it("skips without error: no module, no balance, off, opted out, bad phone", async () => {
    expect(await setup().svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: false })).toBe("off");
    expect(await setup({ rules: on("always"), live: false }).svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: false })).toBe("no_module");
    const poor = setup({ rules: on("always"), balance: 0 });
    expect(await poor.svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: false })).toBe("no_balance");
    expect(poor.msgs.length).toBe(0);
    expect(await setup({ rules: on("always"), optedOut: ["97455551234"] }).svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: false })).toBe("opted_out");
    expect(await setup({ rules: on("always") }).svc.send("t", "booking_confirmed", "5551234", vars, { whatsappDelivered: false })).toBe("bad_phone");
  });
  it("refunds when the provider fails", async () => {
    const t = setup({ rules: on("always") });
    t.provider.failNumber("97455551234");
    expect(await t.svc.send("t", "booking_confirmed", "97455551234", vars, { whatsappDelivered: false })).toBe("failed");
    expect(t.balance).toBe(10);
  });
});
