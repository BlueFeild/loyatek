import type { PrismaClient } from "@prisma/client";

// الحجوزات والطلبات اللي ممكن العميل يدفعها بتحويل ويرفع صورته
export const PROOF_KINDS = ["booking", "menu", "store", "seat"] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

export interface PayableRef {
  kind: ProofKind;
  id: string;
  tenantId: string;
  customerName: string;
  customerPhone: string;
  methodType: string | null;
  methodLabel: string | null;
  amount: number | null;
  currency: string | null;
  paid: boolean;
  cancelled: boolean;
  // صفحة التاجر اللي فيها الطلب
  link: string;
  // الكلمة اللي بتظهر للتاجر ("booking" / "order #12" / "ticket booking")
  what: string;
}

export interface MerchantContacts {
  name: string;
  email: string | null;
  whatsapp: string | null;
}

const num = (v: unknown) => (v == null ? null : Number(v));

// كل كلام قاعدة البيانات هنا بس
export class PaymentProofRepository {
  constructor(private readonly db: PrismaClient) {}

  async findRef(kind: ProofKind, id: string): Promise<PayableRef | null> {
    if (kind === "booking") {
      const b = await this.db.booking.findUnique({ where: { id } });
      return b && {
        kind, id, tenantId: b.tenantId, customerName: b.customerName, customerPhone: b.customerPhone, methodType: b.paymentMethodType, methodLabel: b.paymentMethodLabel,
        amount: num(b.payAmount), currency: b.payCurrency, paid: b.paymentStatus !== "AWAITING_PAYMENT", cancelled: b.status === "CANCELLED", link: "/booking?tab=today", what: "booking",
      };
    }
    if (kind === "menu") {
      const o = await this.db.catalogOrder.findUnique({ where: { id } });
      return o && {
        kind, id, tenantId: o.tenantId, customerName: o.customerName, customerPhone: o.customerPhone ?? "", methodType: o.paymentMethodType, methodLabel: o.paymentMethodLabel,
        amount: num(o.payAmount), currency: o.payCurrency, paid: o.paymentStatus !== "AWAITING_PAYMENT", cancelled: o.status === "CANCELLED",
        link: o.isCatering ? "/catering" : "/catalog?tab=orders", what: o.isCatering ? "catering order" : `order${o.orderNumber ? ` #${o.orderNumber}` : ""}`,
      };
    }
    if (kind === "store") {
      const o = await this.db.storeOrder.findUnique({ where: { id } });
      return o && {
        kind, id, tenantId: o.tenantId, customerName: o.customerName, customerPhone: o.customerPhone, methodType: o.paymentMethodType, methodLabel: o.paymentMethodLabel,
        amount: num(o.payableAmount), currency: o.currency, paid: o.paymentStatus !== "UNPAID", cancelled: o.status === "CANCELLED", link: "/store", what: `shop order #${o.number}`,
      };
    }
    const s = await this.db.seatOrder.findUnique({ where: { id } });
    return s && {
      kind, id, tenantId: s.tenantId, customerName: s.customerName ?? "", customerPhone: s.customerPhone ?? "", methodType: s.paymentMethodType, methodLabel: s.paymentMethodLabel,
      amount: num(s.payAmount), currency: s.payCurrency, paid: s.paymentStatus !== "AWAITING_PAYMENT", cancelled: ["CANCELLED", "EXPIRED", "HELD"].includes(s.status), link: "/tickets", what: "ticket booking",
    };
  }

  // إيميل ورقم التاجر للخدمة دي؛ مفيش إيميل مكتوب = إيميل صاحب الحساب (عشان التنبيه يوصل دايمًا)
  async contacts(tenantId: string, kind: ProofKind): Promise<MerchantContacts> {
    const [tenant, owner, booking, catalog, store] = await Promise.all([
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      this.db.user.findFirst({ where: { tenantId, role: "OWNER", isActive: true }, select: { email: true }, orderBy: { createdAt: "asc" } }),
      kind === "booking" || kind === "seat" ? this.db.bookingSettings.findUnique({ where: { tenantId }, select: { brandName: true, merchantEmail: true, merchantWhatsapp: true } }) : null,
      kind === "menu" ? this.db.catalogSettings.findUnique({ where: { tenantId }, select: { brandName: true, merchantEmail: true, kitchenWhatsapp: true } }) : null,
      kind === "store" ? this.db.storeSettings.findUnique({ where: { tenantId }, select: { brandName: true, merchantEmail: true, merchantWhatsapp: true } }) : null,
    ]);
    const s = booking ?? store;
    return {
      // الاسم الافتراضي (لسه ماغيّروش) = اسم الشركة
      name: [(booking ?? catalog ?? store)?.brandName].find((n) => n && n !== "My Business" && n !== "My Restaurant") || tenant?.name || "",
      email: s?.merchantEmail || catalog?.merchantEmail || owner?.email || null,
      whatsapp: s?.merchantWhatsapp || catalog?.kitchenWhatsapp || null,
    };
  }

  async tenantOpen(tenantId: string) {
    return (await this.db.tenant.count({ where: { id: tenantId, accountStatus: "ACTIVE" } })) > 0;
  }

  async saveProof(ref: PayableRef, mimeType: string, data: Buffer) {
    const value = { tenantId: ref.tenantId, mimeType, data, createdAt: new Date() };
    await this.db.paymentProof.upsert({ where: { kind_refId: { kind: ref.kind, refId: ref.id } }, create: { kind: ref.kind, refId: ref.id, ...value }, update: value });
  }

  async proofTime(kind: ProofKind, refId: string) {
    return (await this.db.paymentProof.findUnique({ where: { kind_refId: { kind, refId } }, select: { createdAt: true } }))?.createdAt ?? null;
  }

  // للتاجر: كل الطلبات اللي ليها صورة (من غير الصور نفسها)
  list(tenantId: string, kind: ProofKind) {
    return this.db.paymentProof.findMany({ where: { tenantId, kind }, select: { refId: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 500 });
  }

  file(tenantId: string, kind: ProofKind, refId: string) {
    return this.db.paymentProof.findFirst({ where: { tenantId, kind, refId }, select: { mimeType: true, data: true } });
  }
}
