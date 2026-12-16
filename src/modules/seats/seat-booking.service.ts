import crypto from "crypto";
import { z } from "zod";
import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { confirmsOnOrder, isTransfer, paymentInstructionsFor, pickPaymentMethod, shortReference, type PaymentMethod } from "../payment-settings/payment-methods";
import { allSeats, applyEventLayoutChanges, layoutSchema, priceSeats, readLayout, seatLabel, SeatLayoutError, tierSchema, type SeatLayout } from "./seat-layout";
import { ACTIVE_ORDER, type SeatEventRow, type SeatOrderRow, type SeatRepository } from "./seat.repository";
import { earlyBirdActive, priceOrder, promoAppliesTo, promoProblem, type PromoRule } from "./seat-pricing";
import { bestAvailable, lonelySeatLeft, lonelySeatMessage } from "./seat-picking";
import { checkAnswers, questionsSchema, readQuestions } from "./seat-questions";
import { AUTO_GATEWAYS, askGateway, forEachPage, recheckCancelled } from "../payments/unpaid-sweep";
import { utcToZonedParts, zonedDateTimeToUtc } from "../../utils/timezone";
import { isShuttingDown } from "../../utils/shutdown";
import {
  applyTicketTypeChanges,
  catalogOf,
  gaTypeOf,
  isGaSeat,
  pickGaSeats,
  quantitiesProblem,
  readTicketTypes,
  remainingByType,
  SEATING,
  ticketsSummary,
  ticketTypesSchema,
  TicketTypesError,
  type TicketCatalog,
} from "./seat-catalog";

// ---------- الواجهات اللي الخدمة محتاجاها (بتتوصل في container.ts) ----------
export interface SeatPayments {
  methods(tenantId: string): Promise<PaymentMethod[]>;
  // المبلغ بالدولار -> المبلغ اللي العميل يدفعه بعملة الشركة
  // (أو بعملة طريقة الدفع لو ليها عملة خاصة)
  payable(tenantId: string, usd: number, method?: { currency?: string } | null): Promise<{ amount: number; currency: string }>;
  // التاجر يتبلّغ إن فيه تحويل محتاج مراجعة
  awaitingTransfer?(orderId: string): void;
  start(
    tenantId: string,
    method: PaymentMethod,
    input: { amount: number; currency?: string; redirectionUrl: string; reference: string; customer?: { name?: string | null; phone?: string | null; email?: string | null } }
  ): Promise<{ ok: boolean; paymentUrl?: string; invoiceId?: string; error?: string }>;
  // اتدفع فعلًا؟ (SkipCash برقم الدفعة المتخزن، MyFatoorah بالـ paymentId من الرابط) -> رقم الدفعة اللي هنسجّله
  verify(tenantId: string, methodType: string | null, invoiceId: string | null, paymentId: string | undefined): Promise<{ paid: boolean; paymentId: string | null }>;
}

export interface SeatTicketInfo {
  tenantId: string;
  title: string;
  startsAt: Date;
  seats: string[];
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  ticketCode: string;
  amountText: string | null;
  // يتبعت حتى لو رسايل الواتساب التلقائية مقفولة (تحويل التذكرة)
  force?: boolean;
}

export interface SeatNotifier {
  confirmed(info: SeatTicketInfo): Promise<void>;
  // تذكير قبل العرض
  reminder(info: SeatTicketInfo): Promise<boolean>;
  // العميل دفع فعلًا لطلب أو عرض ملغي - التاجر لازم يعرف
  // (late = العرض بدأ أو خلص: الطلب متسجّل مدفوع بس العميل ماوصلوش رسالة)
  paidAfterCancel(info: { tenantId: string; title: string; customerName: string; customerPhone: string; amountText: string | null; eventCancelled: boolean; late?: boolean }): Promise<void>;
  // كراسي فضيت لحد في قائمة الانتظار
  waitlistOpen(info: { tenantId: string; eventId: string; title: string; startsAt: Date; name: string; phone: string; email: string | null }): Promise<boolean>;
}

export interface SeatSettingsReader {
  timezone(tenantId: string): Promise<string>;
}

export const EVENT_STATUSES = ["DRAFT", "ON_SALE", "CLOSED", "CANCELLED"] as const;

export const venueInput = z.object({ name: z.string().trim().min(1).max(80), layout: layoutSchema });
export const eventInput = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).optional().nullable(),
  imageDataUrl: z
    .string()
    .max(3_000_000)
    .regex(/^data:image\/(png|jpeg|webp);base64,/, "Photo must be PNG, JPG or WebP")
    .nullable()
    .optional(),
  // القاعة مطلوبة للعروض اللي بكراسي بس
  venueId: z.string().uuid().optional(),
  // SEATED = خريطة قاعة | GENERAL = دخول عام (أنواع تذاكر بعدد)
  seating: z.enum(SEATING).default("SEATED"),
  ticketTypes: ticketTypesSchema.optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{1,2}:\d{2}$/),
  status: z.enum(EVENT_STATUSES).default("DRAFT"),
  maxPerOrder: z.number().int().min(1).max(50).default(10),
  holdMinutes: z.number().int().min(3).max(30).default(10),
  // سعر مبكر: خصم % لحد آخر يوم (بتوقيت الشركة)
  earlyBirdPct: z.number().int().min(1).max(90).nullable().optional(),
  earlyBirdUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  questions: questionsSchema.optional(),
  notice: z.string().trim().max(500).nullable().optional(),
  noticeRequired: z.boolean().optional(),
  avoidSingleSeats: z.boolean().optional(),
  reminderHours: z.number().int().min(1).max(72).nullable().optional(),
  // عنوان المكان + لينك خريطة (https بس) - في صفحة التذكرة
  address: z.string().trim().max(200).nullable().optional(),
  mapUrl: z.union([z.literal(""), z.string().trim().max(500).url().regex(/^https:\/\//i,"Map link must start with https://")]).nullable().optional(),
});
export const eventPatch = eventInput.omit({ venueId: true, seating: true }).partial().extend({ tiers: z.array(tierSchema).optional(), blocked: z.array(z.string().max(12)).max(1500).optional() });

export const checkoutInput = z.object({
  holdToken: z.string().min(16).max(80),
  customerName: z.string().trim().min(2).max(80),
  customerPhone: z.string().trim().min(6).max(30),
  customerEmail: z.union([z.literal(""), z.string().trim().email().max(200)]).optional(),
  paymentMethodId: z.string().max(64).optional(),
  promoCode: z.string().trim().max(24).optional(),
  answers: z.record(z.string().max(24), z.string().max(300)).optional(),
  noticeAccepted: z.boolean().optional(),
});

const sha = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const newTicketCode = () => crypto.randomBytes(10).toString("hex").toUpperCase();

const LATE_AFTER_START_MS = 3 * 3600_000;

export class SeatBookingService {
  constructor(
    private readonly repo: SeatRepository,
    private readonly payments: SeatPayments,
    private readonly notifier: SeatNotifier,
    private readonly settings: SeatSettingsReader,
    private readonly now: () => Date = () => new Date()
  ) {}

  // ================= القاعات (التاجر) =================
  listVenues(tenantId: string) {
    return this.repo.listVenues(tenantId);
  }
  createVenue(tenantId: string, input: z.infer<typeof venueInput>) {
    return this.repo.createVenue(tenantId, input.name, input.layout);
  }
  async updateVenue(tenantId: string, id: string, input: Partial<z.infer<typeof venueInput>>) {
    const v = await this.repo.updateVenue(tenantId, id, { name: input.name, layout: input.layout });
    if (!v) throw new NotFoundError("Hall not found");
    return v;
  }
  async deleteVenue(tenantId: string, id: string) {
    // العروض اللي اتعملت منها بتفضل شغالة (معاها نسخة من الشكل)
    if (!(await this.repo.deleteVenue(tenantId, id))) throw new NotFoundError("Hall not found");
  }

  // ================= العروض (التاجر) =================
  async listEvents(tenantId: string) {
    const [events, stats, tz] = await Promise.all([this.repo.listEvents(tenantId), this.repo.eventStats(tenantId), this.settings.timezone(tenantId)]);
    return events.map((e) => {
      const capacity = catalogOf(e)?.capacity ?? 0;
      const { imageDataUrl: _i, layout: _l, ...rest } = e;
      return { ...rest, hasImage: Boolean(e.imageDataUrl), venueName: e.venue?.name ?? null, local: utcToZonedParts(e.startsAt, tz), capacity, ...(stats.get(e.id) ?? { sold: 0, pending: 0, revenue: 0, checkedIn: 0 }) };
    });
  }

  async createEvent(tenantId: string, input: z.infer<typeof eventInput>) {
    const general = input.seating === "GENERAL";
    // دخول عام: مفيش قاعة، الأنواع هي اللي بتحدد العدد والأسعار
    if (general && !input.ticketTypes?.length) throw new ValidationError("Add at least one ticket type.");
    const venue = general ? null : input.venueId ? await this.repo.findVenue(tenantId, input.venueId) : null;
    if (!general && !venue) throw new NotFoundError("Hall not found");
    const startsAt = await this.startsAt(tenantId, input.date, input.time);
    return this.repo.createEvent({
      tenantId,
      venueId: venue?.id ?? null,
      seating: general ? "GENERAL" : "SEATED",
      ticketTypes: general ? input.ticketTypes! : [],
      layout: general ? {} : readLayout(venue!.layout),
      title: input.title,
      description: input.description || null,
      imageDataUrl: input.imageDataUrl || null,
      startsAt,
      status: input.status,
      maxPerOrder: input.maxPerOrder,
      holdMinutes: input.holdMinutes,
      ...(await this.extras(tenantId, input)),
    });
  }

  // الحقول الإضافية للعرض (سعر مبكر، أسئلة، تنبيه، تذكير)
  private async extras(tenantId: string, input: Partial<z.infer<typeof eventInput>>) {
    const data: Record<string, unknown> = {};
    if (input.earlyBirdPct !== undefined) data.earlyBirdPct = input.earlyBirdPct;
    if (input.earlyBirdUntil !== undefined) data.earlyBirdEndsAt = input.earlyBirdUntil ? await this.startsAt(tenantId, input.earlyBirdUntil, "23:59") : null;
    if (input.questions !== undefined) data.questions = input.questions;
    if (input.notice !== undefined) data.notice = input.notice || null;
    for (const k of ["noticeRequired", "avoidSingleSeats", "reminderHours"] as const) if (input[k] !== undefined) data[k] = input[k];
    for (const k of ["address", "mapUrl"] as const) if (input[k] !== undefined) data[k] = input[k] || null;
    return data;
  }

  async updateEvent(tenantId: string, id: string, input: z.infer<typeof eventPatch>) {
    const event = await this.requireEvent(tenantId, id);
    const data: Record<string, unknown> = {};
    for (const k of ["title", "status", "maxPerOrder", "holdMinutes"] as const) if (input[k] !== undefined) data[k] = input[k];
    if (input.description !== undefined) data.description = input.description || null;
    if (input.imageDataUrl !== undefined) data.imageDataUrl = input.imageDataUrl || null;
    Object.assign(data, await this.extras(tenantId, input));
    if (input.date || input.time) {
      const tz = await this.settings.timezone(tenantId);
      const cur = utcToZonedParts(event.startsAt, tz);
      data.startsAt = await this.startsAt(tenantId, input.date ?? cur.date, input.time ?? cur.time);
    }
    if (input.ticketTypes) {
      if (event.seating !== "GENERAL") throw new ValidationError("This show has a seat map — edit its price levels instead.");
      await this.repo.releaseExpired(id, this.now());
      const sold = new Map<string, number>();
      for (const s of await this.repo.takenSeats(id)) {
        const t = gaTypeOf(s);
        if (t) sold.set(t, (sold.get(t) ?? 0) + 1);
      }
      try {
        data.ticketTypes = applyTicketTypeChanges(readTicketTypes(event.ticketTypes), input.ticketTypes, sold);
      } catch (e) {
        if (e instanceof TicketTypesError) throw new ValidationError(e.message);
        throw e;
      }
    }
    if ((input.tiers || input.blocked) && event.seating === "GENERAL") throw new ValidationError("This show has no seat map.");
    if (input.tiers || input.blocked) {
      await this.repo.releaseExpired(id, this.now());
      const taken = new Set(await this.repo.takenSeats(id));
      try {
        data.layout = applyEventLayoutChanges(readLayout(event.layout), { tiers: input.tiers, blocked: input.blocked }, taken);
      } catch (e) {
        if (e instanceof SeatLayoutError) throw new ValidationError(e.message);
        throw e;
      }
    }
    return this.repo.updateEvent(tenantId, id, data);
  }

  async deleteEvent(tenantId: string, id: string) {
    await this.requireEvent(tenantId, id);
    if ((await this.repo.countActiveOrders(id)) > 0) {
      throw new AppError(409, "EVENT_HAS_TICKETS", "This show already has tickets — set it to Cancelled instead of deleting it.");
    }
    await this.repo.deleteEvent(tenantId, id);
  }

  // تفاصيل العرض للتاجر: الخريطة + مين حاجز كل كرسي + الطلبات
  async eventDetail(tenantId: string, id: string) {
    const event = await this.requireEvent(tenantId, id);
    await this.repo.releaseExpired(id, this.now());
    const [reservations, orders, tz] = await Promise.all([this.repo.reservationsWithOrders(id), this.repo.listOrders(tenantId, id), this.settings.timezone(tenantId)]);
    const seats: Record<string, { status: string; orderId: string; name: string | null }> = {};
    const general = event.seating === "GENERAL";
    const types = general ? readTicketTypes(event.ticketTypes) : [];
    // دخول عام: كام اتباع/مستني دفع/متمسك/دخل من كل نوع (بدل خريطة الكراسي)
    const byType = new Map(types.map((t) => [t.id, { id: t.id, name: t.name, color: t.color, priceUsd: t.priceUsd, quantity: t.quantity, sold: 0, pending: 0, held: 0, checkedIn: 0 }]));
    for (const r of reservations) {
      const st = r.order.status === "CONFIRMED" ? (r.order.checkedInAt ? "in" : "sold") : r.order.status === "AWAITING_PAYMENT" ? "pending" : "held";
      if (general) {
        const b = byType.get(gaTypeOf(r.seatId) ?? "");
        if (b) {
          if (st === "in") { b.sold++; b.checkedIn++; } else if (st === "sold") b.sold++; else if (st === "pending") b.pending++; else b.held++;
        }
        continue;
      }
      seats[r.seatId] = { status: st, orderId: r.order.id, name: r.order.customerName };
    }
    const cat = catalogOf(event);
    return {
      ...event,
      venueName: event.venue?.name ?? null,
      local: utcToZonedParts(event.startsAt, tz),
      timezone: tz,
      seats,
      ticketTypes: types,
      byType: general ? [...byType.values()].map((b) => ({ ...b, left: Math.max(0, b.quantity - b.sold - b.pending - b.held) })) : [],
      orders: orders.map((o) => publicOrder(o, cat)),
    };
  }

  // ================= العميل (صفحة عامة) =================
  async publicEvents(tenantId: string) {
    const [events, tz] = await Promise.all([this.repo.publicEvents(tenantId, this.now()), this.settings.timezone(tenantId)]);
    const taken = await this.repo.takenCounts(events.map((e) => e.id));
    return events.map((e) => {
      const cat = catalogOf(e);
      const eb = earlyBirdActive({ pct: e.earlyBirdPct, endsAt: e.earlyBirdEndsAt }, this.now());
      const prices = cat ? cat.tiers.map((t) => t.price * (1 - eb / 100)) : [];
      const capacity = cat?.capacity ?? 0;
      return {
        id: e.id,
        seating: e.seating,
        seriesId: e.seriesId,
        title: e.title,
        description: e.description,
        imageDataUrl: e.imageDataUrl,
        startsAt: e.startsAt,
        local: utcToZonedParts(e.startsAt, tz),
        venueName: e.venue?.name ?? null,
        fromPrice: prices.length ? Math.round(Math.min(...prices) * 1e6) / 1e6 : 0,
        earlyBirdPct: eb || null,
        soldOut: capacity > 0 && (taken.get(e.id) ?? 0) >= capacity,
      };
    });
  }

  async publicEvent(tenantId: string, id: string) {
    const event = await this.requireEvent(tenantId, id);
    if (event.status !== "ON_SALE") throw new NotFoundError("This show isn't on sale.");
    await this.repo.releaseExpired(id, this.now());
    const [taken, tz] = await Promise.all([this.repo.takenSeats(id), this.settings.timezone(tenantId)]);
    const general = event.seating === "GENERAL";
    const layout = general ? null : readLayout(event.layout);
    const capacity = this.cat(event).capacity;
    const eb = earlyBirdActive({ pct: event.earlyBirdPct, endsAt: event.earlyBirdEndsAt }, this.now());
    const soldOut = taken.length >= capacity;
    // دخول عام: كل نوع + الباقي منه (من غير أرقام التذاكر نفسها)
    const types = general ? readTicketTypes(event.ticketTypes) : [];
    const left = remainingByType(types, taken);
    return {
      id: event.id,
      seating: event.seating,
      ticketTypes: types.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        priceUsd: t.priceUsd,
        maxPerOrder: t.maxPerOrder ?? null,
        salesEndAt: t.salesEndAt ?? null,
        salesEnded: Boolean(t.salesEndAt && new Date(t.salesEndAt) <= this.now()),
        left: left.get(t.id) ?? 0,
      })),
      seriesId: event.seriesId,
      earlyBird: eb ? { pct: eb, endsAt: event.earlyBirdEndsAt, local: event.earlyBirdEndsAt ? utcToZonedParts(event.earlyBirdEndsAt, tz) : null } : null,
      questions: readQuestions(event.questions),
      notice: event.notice,
      noticeRequired: event.noticeRequired,
      avoidSingleSeats: event.avoidSingleSeats,
      soldOut,
      free: Math.max(0, capacity - taken.length),
      otherDates: await this.otherDates(event, tz),
      title: event.title,
      description: event.description,
      imageDataUrl: event.imageDataUrl,
      startsAt: event.startsAt,
      local: utcToZonedParts(event.startsAt, tz),
      timezone: tz,
      venueName: event.venue?.name ?? null,
      layout,
      taken: general ? [] : taken,
      maxPerOrder: event.maxPerOrder,
      holdMinutes: event.holdMinutes,
      past: event.startsAt <= this.now(),
    };
  }

  // العميل اختار كراسي -> بتتحجز له مؤقتًا (holdMinutes) لحد ما يكمل بياناته
  // best = "اختارلي أحسن كراسي": عدد + فئة اختيارية بدل ما العميل يدوس على الخريطة
  async hold(
    tenantId: string,
    eventId: string,
    seatIds: string[],
    replace?: { orderId?: string; token?: string },
    best?: { count: number; tierId?: string | null },
    quantities?: Record<string, number>
  ) {
    const event = await this.requireEvent(tenantId, eventId);
    if (event.status !== "ON_SALE") throw new AppError(409, "NOT_ON_SALE", "Tickets for this show aren't on sale right now.");
    if (event.startsAt <= this.now()) throw new AppError(409, "EVENT_STARTED", "This show has already started.");
    if (event.seating === "GENERAL") return this.holdGeneral(event, quantities ?? {}, replace);
    const layout = readLayout(event.layout);
    await this.repo.releaseExpired(eventId, this.now());
    // الكراسي اللي العميل نفسه ماسكها دلوقتي (لو بيغيّر اختياره) مش محسوبة محجوزة
    const mine = replace?.orderId && replace.token ? await this.heldSeatsOf(tenantId, replace.orderId, replace.token) : [];
    const takenNow = (await this.repo.takenSeats(eventId)).filter((id) => !mine.includes(id));
    if (best) {
      if (best.count > event.maxPerOrder) throw new ValidationError(`You can book up to ${event.maxPerOrder} seats at a time.`);
      const picked = bestAvailable(layout, takenNow, best.count, best.tierId);
      if (!picked) throw new AppError(409, "NO_SEATS_TOGETHER", `There aren't ${best.count} seats together${best.tierId ? " in this level" : ""} — please pick seats on the map.`);
      seatIds = picked;
    }
    if (seatIds.length < 1) throw new ValidationError("Please pick at least one seat.");
    if (seatIds.length > event.maxPerOrder) throw new ValidationError(`You can book up to ${event.maxPerOrder} seats at a time.`);
    let priced;
    try {
      priced = priceSeats(layout, seatIds);
    } catch (e) {
      if (e instanceof SeatLayoutError) throw new ValidationError(e.message);
      throw e;
    }
    // كرسي محجوز أصلًا: نفس رد التصادم (قبل قاعدة الكرسي الوحيد عشان الرسالة تبقى صح)
    const takenSet = new Set(takenNow);
    if (priced.seats.some((x) => takenSet.has(x.id))) {
      throw Object.assign(new AppError(409, "SEATS_TAKEN", "Someone just took one of these seats — please pick again."), { details: { taken: takenNow } });
    }
    if (event.avoidSingleSeats) {
      const lonely = lonelySeatLeft(layout, takenNow, priced.seats.map((x) => x.id));
      if (lonely) throw Object.assign(new AppError(422, "LONELY_SEAT", lonelySeatMessage(lonely)), { details: { seat: lonely } });
    }
    const price = priceOrder(layout, priced.seats.map((x) => x.id), { earlyBird: { pct: event.earlyBirdPct, endsAt: event.earlyBirdEndsAt }, now: this.now() });
    const token = crypto.randomBytes(24).toString("hex");
    try {
      const order = await this.repo.createHold({
        tenantId,
        eventId,
        seatIds: priced.seats.map((s) => s.id),
        amount: price.amount,
        subtotal: price.subtotal,
        discount: price.discount,
        holdTokenHash: sha(token),
        holdExpiresAt: new Date(this.now().getTime() + event.holdMinutes * 60000),
        ticketCode: newTicketCode(),
        replaceOrderId: replace?.orderId,
        replaceTokenHash: replace?.token ? sha(replace.token) : undefined,
      });
      return { orderId: order.id, holdToken: token, expiresAt: order.holdExpiresAt, amount: price.amount, subtotal: price.subtotal, discount: price.discount, seats: order.seatIds };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const taken = await this.repo.takenSeats(eventId);
        throw Object.assign(new AppError(409, "SEATS_TAKEN", "Someone just took one of these seats — please pick again."), { details: { taken } });
      }
      throw err;
    }
  }

  // دخول عام: العميل اختار عدد من كل نوع -> نحجز له تذاكر بأرقام فاضية.
  // لو حد تاني خد نفس الرقم في نفس اللحظة الـ unique بيرفض فبنعيد بأرقام تانية (لحد 6 مرات)،
  // ولو الباقي مايكفيش = خلصت (عمرنا ما نبيع أكتر من العدد)
  async holdGeneral(event: SeatEventRow, quantities: Record<string, number>, replace?: { orderId?: string; token?: string }) {
    const types = readTicketTypes(event.ticketTypes);
    if (!types.length) throw new ValidationError("This show has no tickets set up yet.");
    const cat = this.cat(event);
    await this.repo.releaseExpired(event.id, this.now());
    const mine = replace?.orderId && replace.token ? await this.heldSeatsOf(event.tenantId, replace.orderId, replace.token) : [];
    for (let attempt = 0; attempt < 6; attempt++) {
      const takenNow = (await this.repo.takenSeats(event.id)).filter((id) => !mine.includes(id));
      const problem = quantitiesProblem(types, quantities, remainingByType(types, takenNow), { maxPerOrder: event.maxPerOrder, now: this.now() });
      if (problem) {
        const soldOutNow = /sold out|are left/.test(problem);
        throw Object.assign(new AppError(soldOutNow ? 409 : 400, soldOutNow ? "TICKETS_SOLD_OUT" : "VALIDATION_ERROR", problem), { details: { left: Object.fromEntries(remainingByType(types, takenNow)) } });
      }
      const ids = pickGaSeats(types, quantities, new Set(takenNow));
      if (!ids) continue;
      const price = priceOrder(cat, ids, { earlyBird: { pct: event.earlyBirdPct, endsAt: event.earlyBirdEndsAt }, now: this.now() });
      const token = crypto.randomBytes(24).toString("hex");
      try {
        const order = await this.repo.createHold({
          tenantId: event.tenantId,
          eventId: event.id,
          seatIds: ids,
          amount: price.amount,
          subtotal: price.subtotal,
          discount: price.discount,
          holdTokenHash: sha(token),
          holdExpiresAt: new Date(this.now().getTime() + event.holdMinutes * 60000),
          ticketCode: newTicketCode(),
          replaceOrderId: replace?.orderId,
          replaceTokenHash: replace?.token ? sha(replace.token) : undefined,
        });
        return { orderId: order.id, holdToken: token, expiresAt: order.holdExpiresAt, amount: price.amount, subtotal: price.subtotal, discount: price.discount, seats: order.seatIds, summary: ticketsSummary(cat, order.seatIds) };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // اتصادمنا مع حجز تاني: نجرب تاني بالأرقام اللي لسه فاضية
      }
    }
    throw new AppError(409, "TICKETS_SOLD_OUT", "Lots of people are booking right now — please try again.");
  }

  // العميل غيّر رأيه - الكراسي ترجع متاحة على طول
  async release(tenantId: string, orderId: string, token: string) {
    const order = await this.repo.findOrder(tenantId, orderId);
    if (!order || order.status !== "HELD" || order.holdTokenHash !== sha(token)) return;
    await this.repo.cancelOrder(order.id, ["HELD"]);
  }

  // العميل كتب كود خصم: نوريه السعر الجديد (من غير ما نستهلك الكود)
  async previewPromo(tenantId: string, orderId: string, holdToken: string, code: string) {
    const { order, event } = await this.heldOrder(tenantId, orderId, holdToken);
    const promo = await this.validPromo(tenantId, event, order.seatIds, code);
    const price = priceOrder(this.cat(event), order.seatIds, { earlyBird: { pct: event.earlyBirdPct, endsAt: event.earlyBirdEndsAt }, promo, now: this.now() });
    return { code: promo.code, ...price };
  }

  async checkout(tenantId: string, orderId: string, input: z.infer<typeof checkoutInput>, redirectionUrlBase: string) {
    const { order, event } = await this.heldOrder(tenantId, orderId, input.holdToken);
    if (event.noticeRequired && event.notice && !input.noticeAccepted) throw new ValidationError("Please read and accept the show notice first.");
    const checked = checkAnswers(readQuestions(event.questions), input.answers);
    if (!checked.ok) throw new ValidationError(checked.error);
    // السعر بيتحسب تاني هنا (السعر المبكر ممكن يكون خلص + الكود)
    const promo = input.promoCode ? await this.validPromo(tenantId, event, order.seatIds, input.promoCode) : null;
    const price = priceOrder(this.cat(event), order.seatIds, { earlyBird: { pct: event.earlyBirdPct, endsAt: event.earlyBirdEndsAt }, promo, now: this.now() });
    if (promo && !(await this.repo.claimPromo(promo.id))) throw new ValidationError("This code has been fully used.");
    const amount = price.amount;
    const paymentOn = amount > 0;
    let method: PaymentMethod | null = null;
    if (paymentOn) {
      const methods = await this.payments.methods(tenantId);
      method = methods.length ? pickPaymentMethod(methods, input.paymentMethodId) : null;
      if (!method) {
        if (promo) await this.repo.unclaimPromo(promo.id);
        if (methods.length === 0) throw new AppError(409, "NO_PAYMENT_METHOD", "This business hasn't set up a payment method yet.");
        throw new ValidationError("Please choose one of the available payment methods.");
      }
    }
    const confirmedNow = !paymentOn || (method !== null && confirmsOnOrder(method.type));
    const customer = {
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      customerEmail: input.customerEmail || null,
      amount: price.amount,
      subtotal: price.subtotal,
      discount: price.discount,
      promoCodeId: promo?.id ?? null,
      promoCode: promo?.code ?? null,
      answers: checked.answers ?? undefined,
      noticeAcceptedAt: input.noticeAccepted ? this.now() : null,
    };
    // HELD -> الحالة الجديدة (بشرط إنه لسه HELD ووقته ماخلصش والعرض مااتلغاش) - يمنع الدفع مرتين
    const updated = await this.repo.transition(
      order.id,
      { status: "HELD", holdExpiresAt: { gt: this.now() }, event: { status: { not: "CANCELLED" } } },
      {
        ...customer,
        status: confirmedNow ? "CONFIRMED" : "AWAITING_PAYMENT",
        holdExpiresAt: null,
        paymentStatus: paymentOn ? "AWAITING_PAYMENT" : "NOT_REQUIRED",
        paymentMethodType: method?.type ?? null,
        paymentMethodLabel: method?.label ?? null,
      }
    );
    if (!updated) {
      if (promo) await this.repo.unclaimPromo(promo.id);
      throw new AppError(410, "HOLD_EXPIRED", "Your seats were released because time ran out — please pick them again.");
    }

    const pay = paymentOn ? await this.payments.payable(tenantId, amount, method) : null;
    const instructions = method && pay ? paymentInstructionsFor(method, pay, order.id) : null;
    if (pay) await this.repo.transition(order.id, {}, { payAmount: pay.amount, payCurrency: pay.currency });

    if (confirmedNow) {
      await this.notifyConfirmed(updated);
      return { order: publicOrder(updated, this.cat(event)), paymentUrl: null, paymentInstructions: instructions };
    }
    if (isTransfer(method!.type) || method!.type === "LINK") this.payments.awaitingTransfer?.(order.id);
    if (isTransfer(method!.type)) return { order: publicOrder(updated, this.cat(event)), paymentUrl: null, paymentInstructions: instructions };

    const started = await this.payments.start(tenantId, method!, {
      amount: pay!.amount,
      currency: pay!.currency,
      redirectionUrl: `${redirectionUrlBase}?seatOrder=${order.id}`,
      reference: order.id,
      customer: { name: input.customerName, phone: input.customerPhone, email: input.customerEmail || null },
    });
    if (!started.ok) {
      // الدفع مااشتغلش - نرجّع الكراسي متاحة عشان ماتفضلش محجوزة على الفاضي
      await this.repo.cancelOrder(order.id, ["AWAITING_PAYMENT"]);
      throw new AppError(502, "PAYMENT_START_FAILED", started.error || "The payment page didn't open — please try again.");
    }
    const withPay = await this.repo.transition(order.id, {}, { myFatoorahInvoiceId: started.invoiceId ?? null, myFatoorahPaymentUrl: started.paymentUrl ?? null });
    return { order: publicOrder(withPay ?? updated, this.cat(event)), paymentUrl: started.paymentUrl ?? null, paymentInstructions: null };
  }

  // رجوع العميل من صفحة الدفع (أو webhook SkipCash): بنسأل البوابة نفسها (مش بنصدق الرابط)
  // ask: auto = صفحة العميل / webhook | always = الـ job (برقم الفاتورة عندنا)
  // mayAsk = حد صفحة العميل: بيتحسب بس لو هنسأل البوابة فعلًا، وبعده بنرجّع المتسجّل
  async confirmPayment(tenantId: string, orderId: string, paymentIdFromQuery: string | undefined, ask: "auto" | "always" = "auto", mayAsk: () => boolean = () => true) {
    const order = await this.repo.findOrder(tenantId, orderId);
    if (!order) throw new NotFoundError("Booking not found");
    const gateway = order.paymentMethodType === "SKIPCASH" || (order.paymentMethodType === "MYFATOORAH" && (Boolean(paymentIdFromQuery) || ask === "always"));
    // الملغي كمان: ممكن العميل يكون دفع بعد ما المهلة خلصت أو التاجر لغى (تدقيق PAY-R-06)
    const waiting = order.paymentStatus === "AWAITING_PAYMENT" && ["AWAITING_PAYMENT", "CANCELLED"].includes(order.status);
    if (gateway && waiting && mayAsk()) {
      const check = await this.payments.verify(tenantId, order.paymentMethodType, order.myFatoorahInvoiceId, paymentIdFromQuery);
      const paymentId = check.paymentId;
      if (check.paid && paymentId && (await this.repo.findOrderByInvoice(tenantId, paymentId, order.id)) === null) {
        // التذكرة بتتأكد بس لو الطلب لسه قايم والعرض مااتلغاش (تدقيق PRD-R-07)
        const paid = await this.repo.transition(
          order.id,
          { status: "AWAITING_PAYMENT", event: { status: { not: "CANCELLED" } } },
          { status: "CONFIRMED", paymentStatus: "PAID", myFatoorahPaymentId: paymentId }
        );
        if (paid) {
          // العرض بدأ من أكتر من 3 ساعات (تدقيق N1 - اللي بيدفع متأخر على الباب لسه محتاج تذكرته): مدفوع والتذكرة بتاعته، بس مانبعتش "تذكرتك جاهزة" عن عرض عدّى - التاجر بس يعرف
          const event = await this.repo.findEvent(tenantId, order.eventId);
          if (event && event.startsAt.getTime() + LATE_AFTER_START_MS <= this.now().getTime()) await this.tellLatePayment(paid, event, true);
          else await this.notifyConfirmed(paid);
          return publicOrder(paid);
        }
        await this.recordPaidAfterCancel(order, paymentId);
      }
    }
    return publicOrder((await this.repo.findOrder(tenantId, orderId)) ?? order);
  }

  // دفع لطلب أو عرض ملغي: الفلوس بتتسجّل (PAID) والطلب يفضل/يبقى ملغي والكراسي ترجع، والتاجر يتبلّغ مرة واحدة
  // (القفل على paymentStatus). العميل مابيوصلوش تذكرة لعرض مش هيحصل
  private async recordPaidAfterCancel(order: SeatOrderRow, paymentId: string) {
    const recorded = await this.repo.transition(order.id, { paymentStatus: "AWAITING_PAYMENT", status: { in: ["AWAITING_PAYMENT", "CANCELLED"] } }, { paymentStatus: "PAID", myFatoorahPaymentId: paymentId });
    if (!recorded) return;
    await this.repo.cancelOrder(order.id, ["AWAITING_PAYMENT"]);
    await this.tellLatePayment(order, await this.repo.findEvent(order.tenantId, order.eventId), false);
  }

  private async tellLatePayment(order: SeatOrderRow, event: { title: string; status: string } | null, late: boolean) {
    await this.notifier
      .paidAfterCancel({
        tenantId: order.tenantId,
        title: event?.title ?? "a show",
        customerName: order.customerName ?? "A customer",
        customerPhone: order.customerPhone ?? "",
        amountText: order.payAmount != null && order.payCurrency ? `${order.payCurrency} ${Number(order.payAmount)}` : null,
        eventCancelled: event?.status === "CANCELLED",
        late,
      })
      .catch((err) => console.warn("[seats] late payment notice failed:", (err as Error).message));
  }

  // تذاكر مستنية دفع بالكارت (تدقيق PAY-R-04 / PRD-R-04): المدفوع يتأكد حتى لو العميل مارجعش للصفحة، والمش مدفوع
  // بعد المهلة يتلغي والكراسي ترجع تتباع وقائمة الانتظار تتبلّغ. التحويل واللينك والكاش مابيتلمسوش.
  // كل تغيير بشرط على الحالة، فنسختين من السيرفر مايعملوش الحاجة مرتين
  async settleUnpaidOrders(now = this.now(), holdMinutes = 60) {
    let expired = 0;
    let paid = 0;
    const freed = new Map<string, string>(); // eventId -> tenantId
    const silent = new Map<string, number>();
    const askBefore = new Date(now.getTime() - Math.min(3, holdMinutes) * 60_000);
    await forEachPage(
      (afterId) => this.repo.waitingGatewayOrders(askBefore, AUTO_GATEWAYS, afterId, 50),
      async (o) => {
        const answer = await askGateway(o, now, silent);
        if (answer === "paid") {
          if ((await this.confirmPayment(o.tenantId, o.id, undefined, "always")).paymentStatus === "PAID") paid++;
          return;
        }
        // createdAt = وقت اختيار الكراسي، والعميل ممكن ياخد holdMinutes قبل ما يوصل لصفحة الدفع - بنحسبها ليه
        const deadline = o.createdAt.getTime() + (holdMinutes + o.event.holdMinutes) * 60_000;
        if (answer === "unknown" || deadline > now.getTime()) return;
        if (!(await this.repo.cancelOrder(o.id, ["AWAITING_PAYMENT"]))) return;
        expired++;
        freed.set(o.eventId, o.tenantId);
      },
      "ticket-payments"
    );
    await recheckCancelled(
      "ticket-payments-cancelled",
      now,
      (since, afterId) => this.repo.cancelledUnpaidGatewayOrders(since, AUTO_GATEWAYS, afterId, 50),
      (o) => this.confirmPayment(o.tenantId, o.id, undefined, "always")
    );
    for (const [eventId, tenantId] of freed) await this.notifyWaitlist(tenantId, eventId).catch(() => 0);
    return { expired, paid };
  }

  // ================= التاجر: الطلبات =================
  async markPaid(tenantId: string, orderId: string) {
    const order = await this.requireOrder(tenantId, orderId);
    if (order.paymentStatus === "PAID") return publicOrder(order);
    if (order.paymentStatus !== "AWAITING_PAYMENT" || !["AWAITING_PAYMENT", "CONFIRMED"].includes(order.status)) {
      throw new AppError(409, "NOT_AWAITING_PAYMENT", "This booking isn't waiting for payment.");
    }
    // عرض ملغي: "Mark paid" كان بيبعت للعميل تذكرة لعرض مش هيحصل (تدقيق PRD-R-07)
    if ((await this.repo.findEvent(tenantId, order.eventId))?.status === "CANCELLED") {
      throw new AppError(409, "EVENT_CANCELLED", "This show was cancelled, so this booking can't be confirmed. If the customer already paid, please refund them.");
    }
    const wasConfirmed = order.status === "CONFIRMED";
    const updated = await this.repo.transition(order.id, { paymentStatus: "AWAITING_PAYMENT", status: { in: ["AWAITING_PAYMENT", "CONFIRMED"] }, event: { status: { not: "CANCELLED" } } }, { status: "CONFIRMED", paymentStatus: "PAID" });
    if (!updated) return publicOrder(await this.requireOrder(tenantId, orderId));
    // كاش على الباب: التذكرة اتبعتت وقت الحجز خلاص
    if (!wasConfirmed) await this.notifyConfirmed(updated);
    return publicOrder(updated);
  }

  async cancelOrder(tenantId: string, orderId: string) {
    const order = await this.requireOrder(tenantId, orderId);
    if (order.status === "CANCELLED") return publicOrder(order);
    if (!(await this.repo.cancelOrder(order.id, [...ACTIVE_ORDER]))) throw new AppError(409, "CANNOT_CANCEL", "This booking can't be cancelled.");
    // كراسي فضيت: نبلّغ قائمة الانتظار
    await this.notifyWaitlist(tenantId, order.eventId).catch(() => 0);
    return publicOrder(await this.requireOrder(tenantId, orderId));
  }

  // الكشف على الباب بالكود (من الـ QR أو كتابة)
  // reason = كود ثابت لشاشة الباب: OK | NOT_FOUND | OTHER_EVENT | CANCELLED | EVENT_CANCELLED | UNPAID | ALREADY_USED
  // eventId (اختياري) = العرض اللي الباب شغال عليه: تذكرة عرض تاني تترفض من غير ما تتسجّل
  async checkIn(tenantId: string, rawCode: string, eventId?: string | null) {
    const code = rawCode.replace(/^.*\/ticket\//, "").replace(/[^0-9a-f]/gi, "").toUpperCase();
    const order = code ? await this.repo.findOrderByTicket(code) : null;
    if (!order || order.tenantId !== tenantId) throw Object.assign(new NotFoundError("No ticket with this code."), { details: { reason: "NOT_FOUND" } });
    const info = { order: publicOrder(order, catalogOf(order.event)), event: { id: order.event.id, seating: order.event.seating, title: order.event.title, startsAt: order.event.startsAt } };
    const fail = (status: number, codeName: string, reason: string, msg: string) =>
      Object.assign(new AppError(status, codeName, msg), { details: { ...info, reason, checkedInAt: order.checkedInAt } });
    if (eventId && order.eventId !== eventId) throw fail(409, "OTHER_EVENT", "OTHER_EVENT", "This ticket is for another show.");
    if (order.event.status === "CANCELLED") throw fail(409, "TICKET_NOT_VALID", "EVENT_CANCELLED", "This show was cancelled.");
    if (order.status !== "CONFIRMED") {
      const unpaid = order.status === "AWAITING_PAYMENT";
      throw fail(409, "TICKET_NOT_VALID", unpaid ? "UNPAID" : "CANCELLED", unpaid ? "This ticket isn't paid yet." : "This ticket was cancelled.");
    }
    if (order.checkedInAt) throw fail(409, "ALREADY_CHECKED_IN", "ALREADY_USED", "This ticket was already used.");
    const at = this.now();
    if (!(await this.repo.checkIn(tenantId, code, at))) {
      const again = await this.repo.findOrderByTicket(code);
      throw Object.assign(new AppError(409, "ALREADY_CHECKED_IN", "This ticket was already used."), { details: { ...info, reason: "ALREADY_USED", checkedInAt: again?.checkedInAt ?? null } });
    }
    return { ...info, reason: "OK", order: { ...info.order, checkedInAt: at }, unpaid: order.paymentStatus === "AWAITING_PAYMENT", counts: await this.doorCounts(tenantId, order.eventId) };
  }

  // عدّاد الباب: كام واحد دخل من كام (بالكراسي)
  async doorCounts(tenantId: string, eventId: string) {
    const rows = await this.repo.doorRows(tenantId, eventId);
    let admitted = 0, total = 0;
    for (const r of rows) {
      const n = r.seatIds.length || 1;
      total += n;
      if (r.checkedInAt) admitted += n;
    }
    return { admitted, total };
  }

  // ================= التذكرة العامة =================
  async ticket(rawCode: string) {
    const code = rawCode.replace(/[^0-9a-f]/gi, "").toUpperCase();
    const order = code.length === 20 ? await this.repo.findOrderByTicket(code) : null;
    if (!order || !["CONFIRMED", "AWAITING_PAYMENT"].includes(order.status)) return null;
    const tz = await this.settings.timezone(order.tenantId);
    const cat = catalogOf(order.event);
    const tiers = new Map((cat?.tiers ?? []).map((t) => [t.id, t]));
    return {
      tenantId: order.tenantId,
      code: order.ticketCode,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethodLabel: order.paymentMethodLabel,
      customerName: order.customerName,
      checkedInAt: order.checkedInAt,
      amount: Number(order.amount),
      reference: shortReference(order.id),
      seats: order.seatIds.map((id) => ({ id, label: cat ? cat.label(id) : seatLabel(id), tier: tiers.get(cat?.tierOf(id) ?? "")?.name ?? null, color: tiers.get(cat?.tierOf(id) ?? "")?.color ?? null })),
      // دخول عام: "VIP ×2" بدل أرقام الكراسي
      seating: order.event.seating,
      summary: ticketsSummary(cat, order.seatIds),
      event: { title: order.event.title, startsAt: order.event.startsAt, local: utcToZonedParts(order.event.startsAt, tz), timezone: tz, venueName: order.event.venue?.name ?? null, imageDataUrl: order.event.imageDataUrl, cancelled: order.event.status === "CANCELLED" },
    };
  }

  // ================= قائمة الانتظار =================
  // العميل بيسجّل لما العرض يكون كامل (أو مفيش كراسي كفاية)
  async joinWaitlist(tenantId: string, eventId: string, input: { name: string; phone: string; email?: string | null; seats: number }) {
    const event = await this.requireEvent(tenantId, eventId);
    if (event.status !== "ON_SALE" || event.startsAt <= this.now()) throw new AppError(409, "NOT_ON_SALE", "This show isn't taking bookings.");
    if (input.seats > event.maxPerOrder) throw new ValidationError(`You can ask for up to ${event.maxPerOrder} seats.`);
    await this.repo.releaseExpired(eventId, this.now());
    if (this.freeSeats(event, (await this.repo.takenSeats(eventId)).length) >= input.seats) {
      throw new AppError(409, "SEATS_AVAILABLE", "There are seats available — you can book them now.");
    }
    if ((await this.repo.countWaitlist(eventId)) >= 1000) throw new AppError(409, "WAITLIST_FULL", "The waiting list for this show is full.");
    const phone = input.phone.replace(/[^\d+]/g, "");
    if (phone.replace(/\D/g, "").length < 6) throw new ValidationError("Please enter a valid WhatsApp number.");
    await this.repo.upsertWaitlist({ tenantId, eventId, name: input.name, phone, email: input.email || null, seats: input.seats });
    return { ok: true };
  }

  // بنبعت لأول الناس في الانتظار اللي الكراسي الفاضية تكفيهم (كل واحد مرة واحدة)
  async notifyWaitlist(tenantId: string, eventId: string) {
    const event = await this.requireEvent(tenantId, eventId);
    if (event.status !== "ON_SALE" || event.startsAt <= this.now()) return 0;
    await this.repo.releaseExpired(eventId, this.now());
    let free = this.freeSeats(event, (await this.repo.takenSeats(eventId)).length);
    let sent = 0;
    for (const w of await this.repo.listWaitlist(tenantId, eventId)) {
      if (free <= 0) break;
      if (w.status !== "WAITING" || w.seats > free) continue;
      if (!(await this.repo.markWaitlistNotified(w.id, this.now()))) continue;
      await this.notifier.waitlistOpen({ tenantId, eventId, title: event.title, startsAt: event.startsAt, name: w.name, phone: w.phone, email: w.email }).catch(() => false);
      free -= w.seats;
      sent++;
    }
    return sent;
  }

  // ================= التذكير قبل العرض =================
  async runReminders() {
    const now = this.now();
    let sent = 0;
    for (const e of await this.repo.reminderEvents(now)) {
      let after: string | null = null;
      for (;;) {
        const orders: Awaited<ReturnType<SeatRepository["reminderOrders"]>> = await this.repo.reminderOrders(e.id, e.windowStart, after);
        if (orders.length === 0) break;
        for (const o of orders) {
          after = o.id;
          if (isShuttingDown()) return sent; // الباقي بياخد تذكيره من النسخة الجديدة
          if (!(await this.repo.claimReminder(o.id, now))) continue;
          const ok = await this.notifier.reminder(this.ticketInfo(o, o.event, null)).catch(() => false);
          if (ok) sent++;
        }
      }
    }
    return sent;
  }

  // ---------- مساعدات ----------
  private freeSeats(event: SeatEventRow, taken: number) {
    return (catalogOf(event)?.capacity ?? 0) - taken;
  }
  private async otherDates(event: SeatEventRow, tz: string) {
    if (!event.seriesId) return [];
    const list = (await this.repo.seriesEvents(event.tenantId, event.seriesId)).filter((e) => e.id !== event.id && e.status === "ON_SALE" && e.startsAt > this.now());
    const taken = await this.repo.takenCounts(list.map((e) => e.id));
    return list.map((e) => {
      const cap = catalogOf(e)?.capacity ?? 0;
      return { id: e.id, startsAt: e.startsAt, local: utcToZonedParts(e.startsAt, tz), soldOut: cap > 0 && (taken.get(e.id) ?? 0) >= cap };
    });
  }
  private async heldSeatsOf(tenantId: string, orderId: string, token: string) {
    const o = await this.repo.findOrder(tenantId, orderId);
    return o && o.status === "HELD" && o.holdTokenHash === sha(token) ? o.seatIds : [];
  }
  private async heldOrder(tenantId: string, orderId: string, holdToken: string) {
    const order = await this.repo.findOrder(tenantId, orderId);
    if (!order || order.holdTokenHash !== sha(holdToken)) throw new NotFoundError("Booking not found");
    if (order.status !== "HELD" || !order.holdExpiresAt || order.holdExpiresAt <= this.now()) {
      throw new AppError(410, "HOLD_EXPIRED", "Your seats were released because time ran out — please pick them again.");
    }
    const event = await this.requireEvent(tenantId, order.eventId);
    // العرض اتلغى أو بدأ والعميل لسه بيكتب بياناته (تدقيق PRD-R-07): مايدفعش، والكراسي ترجع.
    // (CLOSED = البيع اتقفل، بس اللي ماسك كراسي فعلًا يكمّل)
    if (event.status === "CANCELLED" || event.startsAt <= this.now()) {
      await this.repo.cancelOrder(order.id, ["HELD"]);
      throw event.status === "CANCELLED"
        ? new AppError(409, "EVENT_CANCELLED", "Sorry, this show was cancelled. You weren't charged.")
        : new AppError(409, "EVENT_STARTED", "This show has already started.");
    }
    return { order, event };
  }
  private async validPromo(tenantId: string, event: SeatEventRow, seatIds: string[], raw: string): Promise<PromoRule> {
    const code = raw.trim().toUpperCase();
    const row = code ? await this.repo.findPromoByCode(tenantId, code) : null;
    if (!row) throw new AppError(422, "PROMO_INVALID", "This code isn't valid.");
    const promo: PromoRule = { ...row, value: Number(row.value) };
    // كود لعرض معين بيشتغل على كل مواعيده
    const sameSeries = promo.eventId && event.seriesId && (await this.repo.findEvent(tenantId, promo.eventId))?.seriesId === event.seriesId;
    const problem = promoProblem(sameSeries ? { ...promo, eventId: event.id } : promo, event.id, this.now());
    if (problem) throw new AppError(422, "PROMO_INVALID", problem);
    if (!promoAppliesTo(this.cat(event), seatIds, promo)) throw new AppError(422, "PROMO_INVALID", "This code isn't for the seats you picked.");
    return promo;
  }
  ticketInfo(order: SeatOrderRow, event: { title: string; startsAt: Date; seating?: string; layout?: unknown; ticketTypes?: unknown }, amountText: string | null): SeatTicketInfo {
    return {
      tenantId: order.tenantId,
      title: event.title,
      startsAt: event.startsAt,
      seats: event.seating === "GENERAL" ? ticketsSummary(catalogOf({ seating: "GENERAL", layout: null, ticketTypes: event.ticketTypes }), order.seatIds) : order.seatIds.map(seatLabel),
      customerName: order.customerName ?? "",
      customerPhone: order.customerPhone ?? "",
      customerEmail: order.customerEmail,
      ticketCode: order.ticketCode,
      amountText,
    };
  }
  // كتالوج التذاكر للعرض (شكل بايظ = خطأ واضح)
  cat(event: { seating?: string | null; layout: unknown; ticketTypes?: unknown }): TicketCatalog {
    const c = catalogOf(event);
    if (!c) throw new ValidationError(event.seating === "GENERAL" ? "This show has no tickets set up yet." : "This hall layout is damaged — please edit the hall again.");
    return c;
  }
  private async startsAt(tenantId: string, date: string, time: string) {
    const at = zonedDateTimeToUtc(date, time, await this.settings.timezone(tenantId));
    if (!at) throw new ValidationError("Please enter a valid date and time.");
    return at;
  }
  async requireEvent(tenantId: string, id: string) {
    const e = await this.repo.findEvent(tenantId, id);
    if (!e) throw new NotFoundError("Show not found");
    return e;
  }
  private async requireOrder(tenantId: string, id: string) {
    const o = await this.repo.findOrder(tenantId, id);
    if (!o) throw new NotFoundError("Booking not found");
    return o;
  }
  async notifyConfirmed(order: SeatOrderRow) {
    try {
      const event = await this.repo.findEvent(order.tenantId, order.eventId);
      if (!event) return;
      const pay = Number(order.amount) <= 0 ? null : order.payAmount != null && order.payCurrency ? { amount: Number(order.payAmount), currency: order.payCurrency } : await this.payments.payable(order.tenantId, Number(order.amount));
      await this.notifier.confirmed(this.ticketInfo(order, event, pay ? `${pay.currency} ${pay.amount}` : null));
    } catch (err) {
      // الإشعار مايوقفش الحجز نفسه
      console.warn("[seats] confirmation notice failed:", (err as Error).message);
    }
  }
}

export function readLayoutSafe(value: unknown): SeatLayout | null {
  try {
    return readLayout(value);
  } catch {
    return null;
  }
}

export function isUniqueViolation(err: unknown) {
  return typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "P2002";
}

// اللي بيرجع للعميل/التاجر (من غير hash التوكن)
export function publicOrder(o: SeatOrderRow, cat?: TicketCatalog | null) {
  const { holdTokenHash: _h, myFatoorahPaymentUrl: _u, ...rest } = o;
  return { ...rest, amount: Number(o.amount), subtotal: Number(o.subtotal), discount: Number(o.discount), reference: shortReference(o.id), seatLabels: o.seatIds.map((id) => (cat ? cat.label(id) : isGaSeat(id) ? gaTypeOf(id) ?? id : seatLabel(id))) };
}
