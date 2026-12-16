// صفحة "تذكرتي" (2026-12-03): العميل يلغي تذكرته أو يحوّلها لحد تاني - لو التاجر سامح.
// كود التذكرة (20 hex عشوائي) هو المفتاح؛ التحويل بيعمل كود جديد فالـ QR القديم بيبطل.
import crypto from "crypto";
import { prisma } from "../../config/db";
import { AppError, NotFoundError } from "../../core/errors";
import { createNotification } from "../notifications/notifications.service";
import { isValidEmail, sendEmail } from "../../utils/email";
import { utcToZonedParts } from "../../utils/timezone";
import { catalogOf, ticketsSummary } from "./seat-catalog";
import { sendTicketMessage, ticketMessageSettings, ticketUrl } from "./ticket-notify";
import type { SeatRepository } from "./seat.repository";
import type { SeatSettingsReader } from "./seat-booking.service";

export interface ManageRules {
  customerCanCancel: boolean;
  cancelHours: number;
  allowTransfer: boolean;
}

export interface ManageOrderFacts {
  status: string;
  channel: string;
  paymentStatus: string;
  paymentMethodType: string | null;
  checkedInAt: Date | null;
  eventStatus: string;
  startsAt: Date;
}

// طرق الدفع الأونلاين (فلوس اتدفعت بكارت) - العميل مايلغيش لوحده، يكلّم المنظّم
const ONLINE_GATEWAYS = new Set(["MYFATOORAH", "SKIPCASH"]);

export type CancelBlock = "off" | "used" | "not_active" | "event_over" | "too_late" | "paid_online" | "not_online";

// قواعد صافية (بتتختبر لوحدها): يقدر يلغي؟ يقدر يحوّل؟
export function manageActions(o: ManageOrderFacts, rules: ManageRules, now: Date): { cancel: CancelBlock | null; transfer: boolean; cancelUntil: Date | null } {
  const active = ["CONFIRMED", "AWAITING_PAYMENT"].includes(o.status) && o.eventStatus !== "CANCELLED";
  const before = o.startsAt.getTime() > now.getTime();
  const cancelUntil = new Date(o.startsAt.getTime() - rules.cancelHours * 3600_000);
  let cancel: CancelBlock | null = null;
  if (!rules.customerCanCancel) cancel = "off";
  else if (o.checkedInAt) cancel = "used";
  else if (!active) cancel = "not_active";
  else if (!before) cancel = "event_over";
  else if (o.channel !== "ONLINE") cancel = "not_online";
  else if (o.paymentStatus === "PAID" && ONLINE_GATEWAYS.has(o.paymentMethodType ?? "")) cancel = "paid_online";
  else if (now.getTime() > cancelUntil.getTime()) cancel = "too_late";
  const transfer = rules.allowTransfer && active && before && !o.checkedInAt;
  return { cancel, transfer, cancelUntil: rules.customerCanCancel ? cancelUntil : null };
}

const CANCEL_MESSAGES: Record<CancelBlock, string> = {
  off: "This organiser doesn't allow cancelling online — please contact them.",
  used: "This ticket was already used at the door.",
  not_active: "This ticket is no longer active.",
  event_over: "This event has already started.",
  too_late: "It's too late to cancel this ticket online — please contact the organiser.",
  paid_online: "This ticket was paid online — please contact the organiser to cancel it.",
  not_online: "Please contact the organiser to cancel this ticket.",
};

export async function rulesFor(tenantId: string): Promise<ManageRules> {
  const s = await prisma.seatSettings.findUnique({ where: { tenantId }, select: { customerCanCancel: true, cancelHours: true, allowTransfer: true } });
  return { customerCanCancel: s?.customerCanCancel ?? false, cancelHours: s?.cancelHours ?? 24, allowTransfer: s?.allowTransfer ?? false };
}

const normCode = (raw: string) => raw.replace(/[^0-9a-f]/gi, "").toUpperCase();
const newTicketCode = () => crypto.randomBytes(10).toString("hex").toUpperCase();

export class TicketManageService {
  constructor(
    private readonly repo: SeatRepository,
    private readonly settings: SeatSettingsReader,
    private readonly onSeatsFreed: (tenantId: string, eventId: string) => Promise<unknown>,
    private readonly now: () => Date = () => new Date()
  ) {}

  private async load(rawCode: string) {
    const code = normCode(rawCode);
    if (code.length !== 20) return null;
    return prisma.seatOrder.findUnique({
      where: { ticketCode: code },
      include: { event: { select: { id: true, title: true, startsAt: true, status: true, address: true, mapUrl: true, seating: true, layout: true, ticketTypes: true, venue: { select: { name: true } } } } },
    });
  }

  private facts(o: NonNullable<Awaited<ReturnType<TicketManageService["load"]>>>): ManageOrderFacts {
    return { status: o.status, channel: o.channel, paymentStatus: o.paymentStatus, paymentMethodType: o.paymentMethodType, checkedInAt: o.checkedInAt, eventStatus: o.event.status, startsAt: o.event.startsAt };
  }

  // الإضافات اللي صفحة التذكرة محتاجاها (عنوان، خريطة، الوقت للتقويم، الأزرار المسموحة)
  async extras(rawCode: string) {
    const o = await this.load(rawCode);
    if (!o) return null;
    const rules = await rulesFor(o.tenantId);
    const a = manageActions(this.facts(o), rules, this.now());
    return {
      startsAtUtc: o.event.startsAt.toISOString(),
      address: o.event.address,
      mapUrl: o.event.mapUrl,
      canCancel: a.cancel === null,
      cancelBlock: a.cancel,
      cancelUntil: a.cancelUntil,
      canTransfer: a.transfer,
    };
  }

  async cancel(rawCode: string) {
    const o = await this.load(rawCode);
    if (!o || !["CONFIRMED", "AWAITING_PAYMENT", "CANCELLED"].includes(o.status)) throw new NotFoundError("Ticket not found");
    if (o.status === "CANCELLED") return { status: "CANCELLED" as const };
    const a = manageActions(this.facts(o), await rulesFor(o.tenantId), this.now());
    if (a.cancel) throw Object.assign(new AppError(409, "CANNOT_CANCEL", CANCEL_MESSAGES[a.cancel]), { details: { reason: a.cancel } });
    // نفس إلغاء التاجر: الكراسي ترجع + كود الخصم يرجع (مرة واحدة - الشرط على الحالة)
    if (!(await this.repo.cancelOrder(o.id, ["CONFIRMED", "AWAITING_PAYMENT"]))) {
      // ضغطتين في نفس اللحظة: التانية تلاقيه اتلغى خلاص → نفس الرد
      const now = await prisma.seatOrder.findUnique({ where: { id: o.id }, select: { status: true } });
      if (now?.status === "CANCELLED") return { status: "CANCELLED" as const };
      throw Object.assign(new AppError(409, "CANNOT_CANCEL", CANCEL_MESSAGES.not_active), { details: { reason: "not_active" } });
    }
    await this.onSeatsFreed(o.tenantId, o.eventId).catch(() => 0);
    const seats = ticketsSummary(catalogOf(o.event), o.seatIds).join(", ");
    await createNotification({ tenantId: o.tenantId, type: "BOOKING_CONFIRMED", title: "Tickets cancelled by the customer", body: `${o.customerName ?? "A customer"} cancelled ${o.seatIds.length} ticket(s) for ${o.event.title}${seats ? ` (${seats})` : ""}`, link: "/tickets" }).catch(() => undefined);
    return { status: "CANCELLED" as const };
  }

  async transfer(rawCode: string, input: { name: string; phone: string; email?: string | null }) {
    const o = await this.load(rawCode);
    if (!o || !["CONFIRMED", "AWAITING_PAYMENT"].includes(o.status)) throw new NotFoundError("Ticket not found");
    const a = manageActions(this.facts(o), await rulesFor(o.tenantId), this.now());
    if (!a.transfer) throw new AppError(409, "CANNOT_TRANSFER", "This ticket can't be given to someone else — please contact the organiser.");
    const digits = input.phone.replace(/[^\d]/g, "");
    if (digits.length < 8) throw new AppError(400, "BAD_PHONE", "Please enter a valid phone number.");
    const code = newTicketCode();
    // ذرّي: الكود القديم لازم يكون لسه هو هو ومحدش دخل بيه (لو ضغطتين في نفس اللحظة واحدة بس تكسب)
    const r = await prisma.seatOrder.updateMany({
      where: { id: o.id, tenantId: o.tenantId, ticketCode: o.ticketCode, checkedInAt: null, status: { in: ["CONFIRMED", "AWAITING_PAYMENT"] } },
      data: { ticketCode: code, customerName: input.name, customerPhone: input.phone, customerEmail: input.email || null, reminderSentAt: null },
    });
    if (!r.count) throw new AppError(409, "CANNOT_TRANSFER", "This ticket was just changed — please refresh the page.");
    const tz = await this.settings.timezone(o.tenantId);
    const when = utcToZonedParts(o.event.startsAt, tz);
    const seats = ticketsSummary(catalogOf(o.event), o.seatIds).join(", ");
    const { lang } = await ticketMessageSettings(o.tenantId);
    const text = lang === "ar"
      ? `🎟️ ${o.customerName ?? ""} حوّل إليك تذكرة\n${o.event.title}\n📅 ${when.date} - ${when.time}\n💺 ${seats}\nتذكرتك:\n${ticketUrl(code)}`
      : `🎟️ ${o.customerName ?? "Someone"} gave you a ticket\n${o.event.title}\n📅 ${when.date} at ${when.time}\n💺 ${seats}\nYour ticket:\n${ticketUrl(code)}`;
    const sent = await sendTicketMessage({ tenantId: o.tenantId, purpose: "TICKET_CONFIRMED", customerName: input.name, customerPhone: input.phone, event: o.event.title, date: when.date, time: when.time, seats, ticketCode: code, fallbackText: text, force: true });
    if (isValidEmail(input.email)) await sendEmail(input.email!, `Your ticket — ${o.event.title}`, text).catch(() => undefined);
    await createNotification({ tenantId: o.tenantId, type: "BOOKING_CONFIRMED", title: "Ticket given to someone else", body: `${o.customerName ?? "A customer"} gave their ticket for ${o.event.title} to ${input.name}`, link: "/tickets" }).catch(() => undefined);
    return { code, whatsapp: sent };
  }
}
