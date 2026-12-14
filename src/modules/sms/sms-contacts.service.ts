import type { PrismaClient } from "@prisma/client";
import { NotFoundError, ValidationError } from "../../core/errors";
import { ContactBookService, csvCell, normalizeTags } from "../whatsapp/contact-book.service";
import type { ContactBookStore } from "../whatsapp/contact-book.repository";
import { organizeNumbers } from "./sms-numbers";
import { smsOptedOutSet } from "./sms-opt-out";
import type { SmsUnitCounter } from "./sms-pricing.service";
import { SMS_PASTE_MAX } from "./sms-text";

const oneTag = (tag?: string) => (tag ? normalizeTags([tag])[0] : undefined);

// جهات الاتصال لخدمة الـ SMS: نفس دفتر الواتساب المشترك (عميل مشترك في SMS بس يقدر يستخدمه من هنا)
// + حالة "أوقف الرسائل" من الجدولين (رد STOP على واتساب أو على SMS)
export class SmsContactsService {
  private readonly book: ContactBookService;
  constructor(
    private readonly db: PrismaClient,
    private readonly store: ContactBookStore,
    private readonly units: (tenantId: string) => Promise<SmsUnitCounter>
  ) {
    this.book = new ContactBookService(store, { customers: async () => [] });
  }

  async list(tenantId: string, q: { q?: string; tag?: string; page: number }) {
    const r = await this.book.list(tenantId, q);
    const out = await smsOptedOutSet(tenantId, r.items.map((i) => i.phone));
    return {
      items: r.items.map((i) => ({ id: i.id, phone: i.phone, name: i.name, tags: i.tags, optedOut: i.optedOut || out.has(i.phone), createdAt: i.createdAt })),
      total: r.total,
      page: r.page,
      pageSize: r.pageSize,
      tags: r.tags,
      all: r.stats.total,
    };
  }

  async import(tenantId: string, text: string, group: string, dial: string) {
    const o = organizeNumbers(text, dial);
    if (o.contacts.length === 0) throw new ValidationError("No valid phone numbers found. Check the default country, then try again.");
    const tags = normalizeTags([group]);
    const r = await this.store.upsertMany(tenantId, o.contacts.map((c) => ({ phone: c.phone, name: c.name || null, tags })), "import");
    return { ...r, total: o.contacts.length, invalid: o.invalid, invalidCount: o.invalidCount, duplicates: o.duplicates, tooMany: o.tooMany };
  }

  // فحص قايمة أرقام الحملة: صحيحة / مكررة / غلط / أوقفوا الرسائل + كام رسالة لكل جزء (حسب الدولة)
  async check(tenantId: string, text: string, dial: string) {
    const o = organizeNumbers(text, dial);
    const phones = o.contacts.map((c) => c.phone);
    const [sms, book, units] = await Promise.all([smsOptedOutSet(tenantId, phones), this.store.optedOutAmong(tenantId, phones), this.units(tenantId)]);
    const valid = o.contacts.filter((c) => !sms.has(c.phone) && !book.has(c.phone));
    return {
      valid,
      optedOut: o.contacts.length - valid.length,
      duplicates: o.duplicates,
      invalid: o.invalid,
      invalidCount: o.invalidCount,
      tooMany: o.tooMany,
      unitsPerPart: valid.reduce((s, c) => s + units(c.phone, 1), 0),
    };
  }

  // أرقام مجموعة (أو الكل) لخانة المستلمين - من غير اللي أوقفوا الرسائل
  async numbers(tenantId: string, tag?: string) {
    const rows = await this.store.exportRows(tenantId, { tag: oneTag(tag), status: "subscribed" }, SMS_PASTE_MAX + 1);
    const out = await smsOptedOutSet(tenantId, rows.map((r) => r.phone));
    const kept = rows.filter((r) => !out.has(r.phone));
    return { items: kept.slice(0, SMS_PASTE_MAX).map((r) => ({ phone: r.phone, name: r.name ?? "" })), tooMany: rows.length > SMS_PASTE_MAX };
  }

  async exportCsv(tenantId: string, tag?: string) {
    const rows = await this.store.exportRows(tenantId, { tag: oneTag(tag), status: "all" }, 20_000);
    const out = await smsOptedOutSet(tenantId, rows.map((r) => r.phone));
    const lines = rows.map((r) => [r.name ?? "", `+${r.phone}`, r.tags.join(", "), r.optedOut || out.has(r.phone) ? "Opted out" : "Active"]);
    return "﻿" + [["Name", "Phone", "Group", "Status"], ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n");
  }

  // الحذف مايضيّعش طلب "أوقف الرسائل": لو كان موقّفها بنسيب رقمه في قايمة الـ SMS
  async remove(tenantId: string, id: string) {
    const c = await this.store.findById(tenantId, id);
    if (!c) throw new NotFoundError("Contact not found");
    if (c.optedOut) await this.db.smsOptOut.createMany({ data: [{ tenantId, phone: c.phone }], skipDuplicates: true });
    return this.book.remove(tenantId, id);
  }
}
