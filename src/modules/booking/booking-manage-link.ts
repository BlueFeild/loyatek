import { linkSecret } from "../../utils/link-secret";
import { createHmac, timingSafeEqual } from "crypto";
import { prisma } from "../../config/db";

// لينك "غيّر / الغي حجزك" للعميل (2026-11-30): /book/<slug>/manage/<bookingId>.<توقيع>
// التوقيع HMAC من رقم الحجز بمفتاح السيرفر → مش محتاجين نخزن حاجة، وينفع نطلّعه تاني في أي رسالة
// (تأكيد الكاش، بعد "Mark paid"، التذكير). اللي معاه اللينك بس يقدر يشوف/يغيّر الحجز ده بالذات.

function key() {
  const base = linkSecret("dev-booking-link-secret", "BOOKING_LINK_SECRET");
  return `${base}:booking-manage`;
}

export function bookingManageToken(bookingId: string) {
  const sig = createHmac("sha256", key()).update(bookingId).digest("hex").slice(0, 32);
  return `${bookingId}.${sig}`;
}

// يرجّع رقم الحجز لو التوقيع سليم، وإلا null
export function readBookingManageToken(token: string | undefined | null): string | null {
  if (!token || token.length > 120) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const want = Buffer.from(bookingManageToken(id).slice(dot + 1));
  const got = Buffer.from(token.slice(dot + 1));
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

export function frontendBaseUrl() {
  return (process.env.FRONTEND_BASE_URL || "https://digital.blue-field.co").trim().replace(/\/+$/, "");
}

export async function bookingManageUrl(tenantId: string, bookingId: string): Promise<string | null> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } });
  if (!tenant) return null;
  return `${frontendBaseUrl()}/book/${tenant.slug}/manage/${bookingManageToken(bookingId)}`;
}
