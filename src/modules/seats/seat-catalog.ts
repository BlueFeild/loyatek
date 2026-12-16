import { z } from "zod";
import { allSeats, readLayout, seatLabel, type SeatLayout } from "./seat-layout";

// "دخول عام" (من غير كراسي) - 2026-12-03
// العرض يا إما SEATED (خريطة قاعة) يا إما GENERAL (أنواع تذاكر بعدد، من غير كراسي).
// عشان نستخدم نفس الحجز/الدفع/الإلغاء/الكشف بالظبط، كل تذكرة عامة = "كرسي وهمي"
// رقمه "GA.<نوع>.<رقم>" (مثلًا GA.vip.17) في جدول seat_reservations. الـ unique
// (eventId, seatId) هو اللي بيمنع البيع الزيادة حتى لو 10 عملاء حجزوا في نفس اللحظة.
// الكشف على الباب = على مستوى الطلب (QR واحد بيدخّل كل تذاكر الطلب مرة واحدة).

export const SEATING = ["SEATED", "GENERAL"] as const;
export type Seating = (typeof SEATING)[number];
export const MAX_TICKET_TYPES = 10;
export const MAX_TYPE_QUANTITY = 10_000;
export const MAX_GA_TOTAL = 20_000;

export const ticketTypeSchema = z.object({
  id: z.string().trim().min(1).max(16).regex(/^[a-z0-9_]+$/i, "Ticket type id: letters and numbers only"),
  name: z.string().trim().min(1).max(40),
  // السعر بالدولار (الفرونت بيحوّل من عملة الشركة)
  priceUsd: z.number().min(0).max(100_000),
  quantity: z.number().int().min(1).max(MAX_TYPE_QUANTITY),
  maxPerOrder: z.number().int().min(1).max(50).nullable().optional(),
  // آخر وقت للبيع (ISO) - null = لحد العرض
  salesEndAt: z.string().datetime({ offset: true }).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});
export type TicketType = z.infer<typeof ticketTypeSchema>;

export const ticketTypesSchema = z
  .array(ticketTypeSchema)
  .min(1, "Add at least one ticket type")
  .max(MAX_TICKET_TYPES)
  .superRefine((list, ctx) => {
    const ids = new Set(list.map((t) => t.id.toLowerCase()));
    if (ids.size !== list.length) ctx.addIssue({ code: "custom", message: "Two ticket types have the same id" });
    if (list.reduce((s, t) => s + t.quantity, 0) > MAX_GA_TOTAL) ctx.addIssue({ code: "custom", message: `Too many tickets (max ${MAX_GA_TOTAL})` });
  });

const PALETTE = ["#38BDF8", "#F5B301", "#A78BFA", "#34D399", "#FB7185", "#F97316", "#22D3EE", "#E879F9", "#84CC16", "#94A3B8"];

export function readTicketTypes(value: unknown): TicketType[] {
  const r = ticketTypesSchema.safeParse(value);
  return r.success ? r.data.map((t, i) => ({ ...t, color: t.color ?? PALETTE[i % PALETTE.length] })) : [];
}

export const gaSeatId = (typeId: string, n: number) => `GA.${typeId}.${n}`;
export const isGaSeat = (id: string) => id.startsWith("GA.");
export function gaTypeOf(id: string): string | null {
  const m = /^GA\.([A-Za-z0-9_]+)\.\d+$/.exec(id);
  return m ? m[1] : null;
}

// "كتالوج" التذاكر: نفس الشكل للعرضين (فئة كل تذكرة + الأسعار + السعة) - كل الحسابات بتستعمله
export interface TicketCatalog {
  general: boolean;
  tiers: { id: string; name: string; color: string; price: number; capacity: number }[];
  capacity: number;
  tierOf(seatId: string): string | undefined;
  label(seatId: string): string;
}

export function catalogFromLayout(layout: SeatLayout): TicketCatalog {
  const seats = allSeats(layout);
  const tierOf = new Map(seats.map((s) => [s.id, s.tier]));
  return {
    general: false,
    tiers: layout.tiers.map((t) => ({ id: t.id, name: t.name, color: t.color, price: t.price, capacity: seats.filter((s) => s.tier === t.id && !s.blocked).length })),
    capacity: seats.filter((s) => !s.blocked).length,
    tierOf: (id) => tierOf.get(id),
    label: seatLabel,
  };
}

export function catalogFromTypes(types: TicketType[]): TicketCatalog {
  const byId = new Map(types.map((t) => [t.id, t]));
  return {
    general: true,
    tiers: types.map((t, i) => ({ id: t.id, name: t.name, color: t.color ?? PALETTE[i % PALETTE.length], price: t.priceUsd, capacity: t.quantity })),
    capacity: types.reduce((s, t) => s + t.quantity, 0),
    // رقم التذكرة ممكن يبقى أكبر من العدد لو التاجر قلّل العدد بعد البيع (تدقيق PRD-R-02) - تذكرة اتباعت
    // تفضل من نوعها، وإلا الدفع والتقرير والتذكرة نفسها بيبوظوا. العدد بيتطبّق وقت الحجز (pickGaSeats)
    tierOf: (id) => {
      const m = /^GA\.([A-Za-z0-9_]+)\.(\d+)$/.exec(id);
      if (!m) return undefined;
      const t = byId.get(m[1]);
      return t && Number(m[2]) >= 1 ? t.id : undefined;
    },
    label: (id) => byId.get(gaTypeOf(id) ?? "")?.name ?? id,
  };
}

// الكتالوج من صف العرض في الداتابيز (null = شكل بايظ)
export function catalogOf(event: { seating?: string | null; layout: unknown; ticketTypes?: unknown }): TicketCatalog | null {
  if (event.seating === "GENERAL") {
    const types = readTicketTypes(event.ticketTypes);
    return types.length ? catalogFromTypes(types) : null;
  }
  try {
    return catalogFromLayout(readLayout(event.layout));
  } catch {
    return null;
  }
}

// ملخص التذاكر للعرض: "VIP ×2, Regular ×1" (للعام) أو "A5 A6" (للكراسي)
export function ticketsSummary(cat: TicketCatalog | null, seatIds: string[]): string[] {
  if (!cat) return seatIds.map(seatLabel);
  if (!cat.general) return seatIds.map(cat.label);
  const counts = new Map<string, number>();
  for (const id of seatIds) {
    const t = cat.tierOf(id);
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return cat.tiers.filter((t) => counts.has(t.id)).map((t) => `${t.name} ×${counts.get(t.id)}`);
}

export class TicketTypesError extends Error {}

// التاجر بيعدّل أنواع التذاكر بعد البيع: نوع اتباع منه مايتشالش، والعدد مايقلش عن اللي اتباع
export function applyTicketTypeChanges(current: TicketType[], next: TicketType[], soldByType: Map<string, number>): TicketType[] {
  const nextIds = new Set(next.map((t) => t.id));
  for (const t of current) {
    const sold = soldByType.get(t.id) ?? 0;
    if (!nextIds.has(t.id) && sold > 0) throw new TicketTypesError(`"${t.name}" already has tickets — you can't remove it.`);
  }
  for (const t of next) {
    const sold = soldByType.get(t.id) ?? 0;
    if (t.quantity < sold) throw new TicketTypesError(`"${t.name}" already sold ${sold} — the number can't be less than that.`);
  }
  return ticketTypesSchema.parse(next);
}

// الكمية المطلوبة من كل نوع -> مشكلة (رسالة) أو null. "remaining" = الباقي من كل نوع
export function quantitiesProblem(
  types: TicketType[],
  quantities: Record<string, number>,
  remaining: Map<string, number>,
  opts: { maxPerOrder: number; now: Date; ignoreSalesEnd?: boolean }
): string | null {
  const byId = new Map(types.map((t) => [t.id, t]));
  let total = 0;
  for (const [id, n] of Object.entries(quantities)) {
    if (!n) continue;
    const t = byId.get(id);
    if (!t) return "This ticket type doesn't exist.";
    if (!Number.isInteger(n) || n < 0) return "Please choose a valid number of tickets.";
    if (!opts.ignoreSalesEnd && t.salesEndAt && new Date(t.salesEndAt) <= opts.now) return `Sales for "${t.name}" have ended.`;
    if (t.maxPerOrder && n > t.maxPerOrder) return `You can book up to ${t.maxPerOrder} "${t.name}" tickets at a time.`;
    if (n > (remaining.get(id) ?? 0)) return (remaining.get(id) ?? 0) === 0 ? `"${t.name}" is sold out.` : `Only ${remaining.get(id)} "${t.name}" tickets are left.`;
    total += n;
  }
  if (total < 1) return "Please choose at least one ticket.";
  if (total > opts.maxPerOrder) return `You can book up to ${opts.maxPerOrder} tickets at a time.`;
  return null;
}

// نختار أرقام فاضية للتذاكر (عشوائي من الفاضي عشان الطلبات اللي في نفس اللحظة ماتتصادمش كتير)
export function pickGaSeats(types: TicketType[], quantities: Record<string, number>, taken: Set<string>, rand: () => number = Math.random): string[] | null {
  const out: string[] = [];
  for (const t of types) {
    const n = quantities[t.id] ?? 0;
    if (!n) continue;
    const free: number[] = [];
    for (let i = 1; i <= t.quantity; i++) if (!taken.has(gaSeatId(t.id, i))) free.push(i);
    if (free.length < n) return null;
    for (let k = 0; k < n; k++) {
      const j = k + Math.floor(rand() * (free.length - k));
      [free[k], free[j]] = [free[j], free[k]];
      out.push(gaSeatId(t.id, free[k]));
    }
  }
  return out;
}

// الباقي من كل نوع
export function remainingByType(types: TicketType[], taken: string[]): Map<string, number> {
  const used = new Map<string, number>();
  for (const id of taken) {
    const t = gaTypeOf(id);
    if (t) used.set(t, (used.get(t) ?? 0) + 1);
  }
  return new Map(types.map((t) => [t.id, Math.max(0, t.quantity - (used.get(t.id) ?? 0))]));
}
