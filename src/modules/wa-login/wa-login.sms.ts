import { randomUUID } from "crypto";
import { prisma } from "../../config/db";
import { isModuleLive } from "../../utils/platform-config";
import { PrismaSmsStore, type SmsStore } from "../sms/sms.repository";
import type { SmsProvider } from "../sms/sms-provider";
import { smsProvider } from "../sms/sms.module";
import { countSegments, normalizePhone } from "../sms/sms-text";
import { smsUnitCounter, type SmsUnitCounter } from "../sms/sms-pricing.service";
import type { SmsOtpSender } from "./wa-login.types";

export { smsProvider };
export const smsStore = new PrismaSmsStore();

// كود الدخول بالـ SMS (بديل لما الواتساب مايوصلش): نفس قواعد باقي الـ SMS -
// لازم اشتراك SMS + مزوّد شغّال + رصيد، العميل اللي بعت STOP مايوصلوش، الخصم قبل الإرسال واسترجاع لو فشل.
export function loginSmsText(code: string, business: string, lang: "en" | "ar") {
  return lang === "ar"
    ? `${code} رمز دخولك إلى ${business}. صالح 5 دقائق. لا تشاركه مع أحد.`
    : `${code} is your ${business} login code. It works for 5 minutes. Don't share it.`;
}

export class LedgerSmsOtpSender implements SmsOtpSender {
  unitCounter: (tenantId: string) => Promise<SmsUnitCounter> = async () => (_p, s) => s;

  constructor(
    private readonly store: Pick<SmsStore, "spend" | "adjust" | "account" | "createMessage" | "updateMessage" | "smsOptedOut">,
    private readonly provider: () => SmsProvider | null,
    private readonly tenantInfo: (tenantId: string) => Promise<{ name: string; smsLive: boolean }>
  ) {}

  async send(tenantId: string, rawPhone: string, code: string, lang: "en" | "ar") {
    const fail = (c: string, error: string) => ({ ok: false as const, code: c, error });
    const info = await this.tenantInfo(tenantId);
    if (!info.smsLive) return fail("SMS_NOT_AVAILABLE", "We couldn't send the code. Please try again later.");
    const provider = this.provider();
    if (!provider) return fail("SMS_NOT_CONFIGURED", "We couldn't send the code. Please try again later.");
    const to = normalizePhone(rawPhone);
    if (!to) return fail("BAD_PHONE", "Enter your number with the country code, like +974 5555 1234.");
    if (await this.store.smsOptedOut?.(tenantId, to)) return fail("SMS_OPTED_OUT", "We couldn't send the code to this number.");
    const body = loginSmsText(code, info.name, lang);
    const segments = (await this.unitCounter(tenantId))(to, Math.max(1, countSegments(body).segments));
    const id = randomUUID();
    if (!(await this.store.spend(tenantId, segments, { reason: "SEND", refId: id, note: "WhatsApp login code (SMS)" }))) {
      return fail("SMS_NO_BALANCE", "We couldn't send the code. Please try again later.");
    }
    const sender = (await this.store.account(tenantId)).senderName;
    // نص الكود مابيتخزنش في سجل الـ SMS (الكود سرّي)
    await this.store.createMessage({ id, tenantId, to, body: "Login code (hidden)", segments, status: "QUEUED", provider: provider.name });
    const res = await provider.send({ to, body, sender }).catch((err) => ({ ok: false, error: String((err as Error)?.message ?? err) }) as const);
    if (res.ok) {
      await this.store.updateMessage(id, { status: "SENT", providerId: res.providerId ?? null });
      return { ok: true as const };
    }
    await this.store.updateMessage(id, { status: "FAILED", error: res.error ?? "Provider error" });
    await this.store.adjust(tenantId, segments, { reason: "REFUND", refId: id, note: "Login code SMS failed" });
    return fail("SMS_SEND_FAILED", "We couldn't send the code. Please try again later.");
  }
}

export const ledgerSmsOtpSender = () => {
  const sender = new LedgerSmsOtpSender(new PrismaSmsStore(), smsProvider, async (tenantId) => {
    const t = await prisma.tenant.findUnique({ where: { id: tenantId } });
    return { name: t?.name ?? "BlueField", smsLive: t ? await isModuleLive(t as never, "sms") : false };
  });
  sender.unitCounter = smsUnitCounter;
  return sender;
};
