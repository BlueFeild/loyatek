import type { PrismaClient } from "@prisma/client";

const view = { id: true, tenantId: true, name: true, companyName: true, crNumber: true, phone: true, usage: true, docName: true, docMime: true, status: true, note: true, createdAt: true, reviewedAt: true } as const;
export interface SenderRequestInput {
  name: string;
  companyName: string;
  crNumber: string;
  phone: string | null;
  usage: string;
  document: Buffer;
  docMime: string;
  docName: string;
}
export type CreateResult = { id: string } | "DUPLICATE" | "TOO_MANY";

// كل كلام Prisma لطلبات اسم المرسل
export class SenderRequestRepository {
  constructor(private readonly db: PrismaClient) {}

  list(tenantId: string) {
    return this.db.smsSenderRequest.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 50, select: view });
  }

  async listAll(status?: string) {
    const rows = await this.db.smsSenderRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 200, select: view });
    const t = await this.db.tenant.findMany({ where: { id: { in: rows.map((r) => r.tenantId) } }, select: { id: true, name: true } });
    const names = new Map(t.map((x) => [x.id, x.name]));
    return rows.map((r) => ({ ...r, tenantName: names.get(r.tenantId) ?? "" }));
  }

  find(id: string, tenantId?: string) {
    return this.db.smsSenderRequest.findFirst({ where: { id, ...(tenantId ? { tenantId } : {}) }, select: view });
  }

  document(id: string, tenantId?: string) {
    return this.db.smsSenderRequest.findFirst({ where: { id, ...(tenantId ? { tenantId } : {}) }, select: { document: true, docMime: true, docName: true } });
  }

  // الحدود والتسجيل تحت قفل واحد للشركة (ضغطتين في نفس اللحظة = طلب واحد)
  create(tenantId: string, d: SenderRequestInput, maxPending: number): Promise<CreateResult> {
    return this.db.$transaction(async (tx): Promise<CreateResult> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sms-sender:${tenantId}`}, 0))`;
      const open = await tx.smsSenderRequest.findMany({ where: { tenantId, status: { in: ["PENDING", "APPROVED"] } }, select: { name: true, status: true } });
      if (open.some((o) => o.name.toLowerCase() === d.name.toLowerCase())) return "DUPLICATE";
      if (open.filter((o) => o.status === "PENDING").length >= maxPending) return "TOO_MANY";
      return tx.smsSenderRequest.create({ data: { tenantId, ...d }, select: { id: true } });
    });
  }

  // الموافقة: الطلب لسه مستني → معتمد + اسم المرسل بتاع الشركة يتغيّر (مع بعض)
  approve(id: string, tenantId: string, name: string, note: string | null): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const r = await tx.smsSenderRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", note, reviewedAt: new Date() } });
      if (r.count === 0) return false;
      await tx.smsSettings.upsert({ where: { tenantId }, create: { tenantId, senderName: name }, update: { senderName: name } });
      return true;
    });
  }

  // الرفض (أو سحب موافقة قديمة): لو الاسم هو المستخدم دلوقتي بيتشال
  reject(id: string, tenantId: string, name: string, note: string): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const r = await tx.smsSenderRequest.updateMany({ where: { id, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "REJECTED", note, reviewedAt: new Date() } });
      if (r.count === 0) return false;
      await tx.smsSettings.updateMany({ where: { tenantId, senderName: name }, data: { senderName: null } });
      return true;
    });
  }

  // التاجر بيختار من أسمائه المعتمدة بس
  use(id: string, tenantId: string): Promise<string | null> {
    return this.db.$transaction(async (tx) => {
      const r = await tx.smsSenderRequest.findFirst({ where: { id, tenantId, status: "APPROVED" }, select: { name: true } });
      if (!r) return null;
      await tx.smsSettings.updateMany({ where: { tenantId }, data: { senderName: r.name } });
      return r.name;
    });
  }

  // السوبر أدمن شال الاسم من عنده: الطلب المعتمد بنفس الاسم مايرجعش يتفعّل لوحده
  async revokeByName(tenantId: string, name: string) {
    await this.db.smsSenderRequest.updateMany({ where: { tenantId, name, status: "APPROVED" }, data: { status: "REJECTED", note: "Removed by BlueField", reviewedAt: new Date() } });
  }
}
