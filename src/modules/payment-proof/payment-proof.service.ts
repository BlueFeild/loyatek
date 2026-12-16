import { AppError, NotFoundError } from "../../core/errors";
import { findOrderMethod, isTransfer, paymentInstructionsFor, shortReference, type PaymentMethod } from "../payment-settings/payment-methods";
import type { MerchantContacts, PayableRef, PaymentProofRepository, ProofKind } from "./payment-proof.repository";

export interface PaymentNotice {
  ref: PayableRef;
  contacts: MerchantContacts;
  title: string;
  text: string;
}
export interface PaymentNotifier {
  send(notice: PaymentNotice): Promise<void>;
}
export interface MethodReader {
  methods(tenantId: string): Promise<PaymentMethod[]>;
}

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;

// نوع الصورة من محتواها نفسه (مش من اللي المتصفح قاله)
export function imageTypeOf(b: Buffer): string | null {
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

// العميل يقدر يرفع صورة لأي طريقة التاجر بيراجعها بنفسه
const acceptsProof = (type: string | null) => isTransfer(type) || type === "LINK" || type === "CASH_OR_TRANSFER";

// تحويلات العميل (فورًا / InstaPay / بنك): صفحة الدفع، رفع صورة التحويل، وتنبيه التاجر.
// الصورة مش تأكيد دفع: التاجر هو اللي بيراجع حسابه ويدوس "Mark paid"
export class PaymentProofService {
  constructor(
    private readonly repo: PaymentProofRepository,
    private readonly methods: MethodReader,
    private readonly notifier: PaymentNotifier
  ) {}

  private amountText(ref: PayableRef) {
    return ref.amount != null && ref.currency ? `${ref.currency} ${ref.amount}` : "";
  }

  // الحجز/الطلب اتعمل والعميل المفروض يحوّل: إيميل + إشعار + واتساب فيهم الاسم والمبلغ ورقم المرجع
  async awaiting(kind: ProofKind, id: string) {
    const ref = await this.repo.findRef(kind, id);
    if (!ref || ref.paid || ref.cancelled) return;
    const contacts = await this.repo.contacts(ref.tenantId, kind);
    await this.notifier.send({
      ref, contacts, title: "Transfer waiting for your check",
      text: `${ref.customerName} (${ref.customerPhone}) made a new ${ref.what} and chose to pay by ${ref.methodLabel ?? "transfer"}.\nAmount: ${this.amountText(ref)}\nReference: ${shortReference(id)}\nCheck your account, then press "Mark paid" to confirm it.`,
    });
  }

  private async requireRef(kind: ProofKind, id: string) {
    const ref = await this.repo.findRef(kind, id);
    if (!ref || !ref.methodType || !acceptsProof(ref.methodType) || !(await this.repo.tenantOpen(ref.tenantId))) throw new NotFoundError("Payment not found");
    return ref;
  }

  // صفحة الدفع للعميل (الـ id عشوائي - محدش يخمّنه). مفيش رقم تليفون ولا بيانات شخصية
  async view(kind: ProofKind, id: string) {
    const ref = await this.requireRef(kind, id);
    const [methods, contacts, uploadedAt] = await Promise.all([this.methods.methods(ref.tenantId), this.repo.contacts(ref.tenantId, kind), this.repo.proofTime(kind, id)]);
    // التاجر غيّر اسم الطريقة بعد الطلب: بيانات التحويل لسه بتظهر (نفس النوع - تدقيق PAY-R-16)
    const method = findOrderMethod(methods, ref.methodType, ref.methodLabel) ?? ({ id: "", type: ref.methodType, label: ref.methodLabel ?? "" } as PaymentMethod);
    return {
      business: contacts.name,
      status: ref.cancelled ? ("cancelled" as const) : ref.paid ? ("paid" as const) : ("waiting" as const),
      instructions: paymentInstructionsFor(method, { amount: ref.amount ?? 0, currency: ref.currency ?? "USD" }, id),
      uploadedAt,
    };
  }

  async upload(kind: ProofKind, id: string, data: Buffer) {
    const ref = await this.requireRef(kind, id);
    if (ref.cancelled) throw new AppError(409, "CANCELLED", "This was cancelled, so there is nothing to pay.");
    if (ref.paid) throw new AppError(409, "ALREADY_PAID", "This payment is already confirmed.");
    const mime = imageTypeOf(data);
    if (!mime) throw new AppError(400, "BAD_IMAGE", "Please upload a photo (JPG, PNG or WebP).");
    if (data.length > MAX_PROOF_BYTES) throw new AppError(413, "TOO_BIG", "This photo is too big — please use one under 5 MB.");
    await this.repo.saveProof(ref, mime, data);
    const contacts = await this.repo.contacts(ref.tenantId, kind);
    await this.notifier
      .send({
        ref, contacts, title: "Transfer photo received",
        text: `${ref.customerName} (${ref.customerPhone}) sent a photo of the transfer for their ${ref.what}.\nAmount: ${this.amountText(ref)}\nPaid by: ${ref.methodLabel ?? ""}\nReference: ${shortReference(id)}\nOpen the dashboard to see the photo, check your account, then press "Mark paid".`,
      })
      .catch(() => {});
    return { ok: true, uploadedAt: new Date() };
  }

  list(tenantId: string, kind: ProofKind) {
    return this.repo.list(tenantId, kind);
  }

  async file(tenantId: string, kind: ProofKind, refId: string) {
    const f = await this.repo.file(tenantId, kind, refId);
    if (!f) throw new NotFoundError("No transfer photo for this order");
    return f;
  }
}
