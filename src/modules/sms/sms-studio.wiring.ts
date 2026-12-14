import { prisma } from "../../config/db";
import { sendEmail } from "../../utils/email";
import { envNumber } from "../../utils/rate-limit";
import { createNotification } from "../notifications/notifications.service";
import { supportEmailAddress } from "../help-desk/help-desk.repository";
import { PrismaContactBookRepository } from "../whatsapp/contact-book.repository";
import { smsProvider } from "./sms.module";
import { PrismaSmsStore } from "./sms.repository";
import { smsUnitCounter } from "./sms-pricing.service";
import { SmsContactsService } from "./sms-contacts.service";
import { OTP_RULES } from "./sms-otp.logic";
import { PrismaOtpStore } from "./sms-otp.repository";
import { SmsOtpService } from "./sms-otp.service";
import { SenderRequestRepository } from "./sms-sender.repository";
import { SenderRequestService } from "./sms-sender.service";

// توصيل أجزاء صفحة الـ SMS الجديدة (أكواد التحقق، اسم المرسل، جهات الاتصال)
function otpSecret() {
  const s = process.env.SMS_OTP_SECRET || process.env.JWT_ACCESS_SECRET;
  if (!s) throw new Error("JWT_ACCESS_SECRET is missing");
  return `${s}:sms-otp`;
}

export const smsOtpService = new SmsOtpService({
  store: new PrismaOtpStore(prisma),
  ledger: new PrismaSmsStore(),
  provider: smsProvider,
  units: smsUnitCounter,
  businessName: async (tenantId) => (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }))?.name ?? "",
  secret: otpSecret,
  rules: { perPhoneHour: envNumber("SMS_OTP_PER_PHONE_HOUR", OTP_RULES.perPhoneHour), perTenantHour: envNumber("SMS_OTP_PER_TENANT_HOUR", OTP_RULES.perTenantHour) },
});

export const smsContactsService = new SmsContactsService(prisma, new PrismaContactBookRepository(prisma), smsUnitCounter);

export const senderRequestService = new SenderRequestService(new SenderRequestRepository(prisma), {
  requested: (_tenantId, name, company) =>
    sendEmail(
      supportEmailAddress(),
      `SMS sender name request: ${name}`,
      `${company} asked to register the SMS sender name "${name}".\n\nReview it in Super admin → Settings → SMS prices & profit.`
    ).catch(() => null),
  decided: (tenantId, name, approved, note) =>
    createNotification({
      tenantId,
      type: "SUPPORT_REPLY",
      title: approved ? `SMS sender name "${name}" is approved` : `SMS sender name "${name}" wasn't approved`,
      body: note ?? (approved ? "Your SMS now use this name." : ""),
      link: "/sms?tab=sender",
    }),
});
