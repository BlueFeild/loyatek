import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { docMime, SENDER_DOC_MAX, safeDocName } from "./sms-sender.logic";
import type { SenderRequestRepository } from "./sms-sender.repository";
import { SENDER_NAME_RE } from "./sms-text";

export interface SenderNotifier {
  requested(tenantId: string, name: string, company: string): Promise<unknown>;
  decided(tenantId: string, name: string, approved: boolean, note: string | null): Promise<unknown>;
}
const MAX_PENDING = 5;
export const SENDER_RULE_TEXT = "Sender name: 3–11 English letters, digits or spaces, with at least one letter.";

export interface SenderRequestForm {
  name: string;
  companyName: string;
  crNumber: string;
  phone?: string | null;
  usage: string;
  documentName: string;
  documentBase64: string;
}

// طلبات اسم المرسل: التاجر بيطلب، والسوبر أدمن بيراجع المستند ويوافق أو يرفض
export class SenderRequestService {
  constructor(private readonly repo: SenderRequestRepository, private readonly notify: SenderNotifier) {}

  list(tenantId: string) {
    return this.repo.list(tenantId);
  }
  listAll(status?: string) {
    return this.repo.listAll(status);
  }

  async create(tenantId: string, i: SenderRequestForm) {
    const name = i.name.trim().replace(/ +/g, " ");
    if (!SENDER_NAME_RE.test(name)) throw new ValidationError(SENDER_RULE_TEXT);
    const doc = Buffer.from(i.documentBase64.replace(/^data:[^,]*,/, ""), "base64");
    if (doc.length > SENDER_DOC_MAX) throw new ValidationError("The file is too large (max 5 MB).");
    const mime = docMime(doc);
    if (!mime) throw new ValidationError("Please upload a PDF, PNG or JPG file.");
    const r = await this.repo.create(
      tenantId,
      { name, companyName: i.companyName, crNumber: i.crNumber, phone: i.phone || null, usage: i.usage, document: doc, docMime: mime, docName: safeDocName(i.documentName, mime) },
      MAX_PENDING
    );
    if (r === "DUPLICATE") throw new AppError(409, "SENDER_EXISTS", "You already asked for this sender name.");
    if (r === "TOO_MANY") throw new AppError(409, "SENDER_TOO_MANY", "You have too many requests under review. Please wait for our answer.");
    void this.notify.requested(tenantId, name, i.companyName);
    return (await this.repo.find(r.id, tenantId))!;
  }

  async document(id: string, tenantId?: string) {
    const d = await this.repo.document(id, tenantId);
    if (!d?.document) throw new NotFoundError("File not found");
    return { data: Buffer.from(d.document), mime: d.docMime ?? "application/octet-stream", name: d.docName ?? "document" };
  }

  async use(tenantId: string, id: string) {
    const name = await this.repo.use(id, tenantId);
    if (!name) throw new NotFoundError("Sender name not found");
    return { ok: true as const, senderName: name };
  }

  async decide(id: string, approve: boolean, note: string | null) {
    const r = await this.repo.find(id);
    if (!r) throw new NotFoundError("Request not found");
    if (!approve && !note) throw new ValidationError("Please write the reason, so the company knows what to fix.");
    const done = approve ? await this.repo.approve(id, r.tenantId, r.name, note) : await this.repo.reject(id, r.tenantId, r.name, note!);
    if (!done) throw new AppError(409, "ALREADY_REVIEWED", "This request was already reviewed.");
    void this.notify.decided(r.tenantId, r.name, approve, note);
    return { ok: true as const };
  }

  revokeByName(tenantId: string, name: string) {
    return this.repo.revokeByName(tenantId, name);
  }
}
