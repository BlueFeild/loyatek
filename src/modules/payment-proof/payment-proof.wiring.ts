import { prisma } from "../../config/db";
import { getOrCreateTenantPaymentSettings } from "../checkout/myfatoorah";
import { resolvePaymentMethods } from "../payment-settings/payment-methods";
import { createNotification } from "../notifications/notifications.service";
import { isValidEmail, sendEmail } from "../../utils/email";
import { getOrCreateWhatsappSettings, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { PaymentProofRepository, type ProofKind } from "./payment-proof.repository";
import { PaymentProofService, type PaymentNotice, type PaymentNotifier } from "./payment-proof.service";

// إشعار في الداشبورد + إيميل + واتساب (نص حر: Meta بتوصله بس لو رقم التاجر كلّم رقم الشركة في آخر 24 ساعة)
class MerchantPaymentNotifier implements PaymentNotifier {
  async send({ ref, contacts, title, text }: PaymentNotice) {
    await createNotification({ tenantId: ref.tenantId, type: ref.kind === "booking" || ref.kind === "seat" ? "BOOKING_CONFIRMED" : "CATALOG_ORDER", title, body: text.replace(/\n/g, " · "), link: ref.link });
    if (isValidEmail(contacts.email)) await sendEmail(contacts.email, `${title} — ${ref.customerName}`, `${text}\n\n${(process.env.FRONTEND_BASE_URL || "http://localhost:5173").replace(/\/+$/, "")}${ref.link}`).catch(() => {});
    const to = (contacts.whatsapp ?? "").replace(/[^\d]/g, "");
    if (to.length < 6) return;
    const wa = await getOrCreateWhatsappSettings(ref.tenantId);
    if (wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId) await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, to, `💳 ${title}\n${text}`);
  }
}

// مش في container.ts: bookings.service بتستخدمها والـ container بيستورد bookings (حلقة imports)
export const paymentProofs = new PaymentProofService(
  new PaymentProofRepository(prisma),
  { methods: async (tenantId) => resolvePaymentMethods(await getOrCreateTenantPaymentSettings(tenantId)) },
  new MerchantPaymentNotifier()
);

// في الخلفية: فشل التنبيه مايوقفش الحجز/الطلب
export function notifyAwaitingTransfer(kind: ProofKind, id: string) {
  void paymentProofs.awaiting(kind, id).catch((e: Error) => console.warn("[payment-proof] notice failed:", e.message));
}
