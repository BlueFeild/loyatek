// توكن الكارت عند Apple (authenticationToken): HMAC لرقم العميل - مافيش عمود في الداتابيز.
// الموبايل بيبعته في كل طلب للـ web service ("ApplePass <token>").
import { linkSecret } from "../../../utils/link-secret";
import crypto from "node:crypto";

function secret() {
  const base = linkSecret("dev-apple-pass", "APPLE_PASS_AUTH_SECRET", "WALLET_CARD_SECRET");
  return `${base}:apple-pass`;
}

export function applePassAuthToken(customerId: string): string {
  return crypto.createHmac("sha256", secret()).update(customerId).digest("hex").slice(0, 40);
}

// "ApplePass xxx" → صح لو التوكن بتاع رقم العميل ده
export function checkApplePassAuth(header: string | undefined, customerId: string): boolean {
  const m = /^ApplePass\s+(\S+)$/.exec(String(header ?? "").trim());
  if (!m) return false;
  const good = Buffer.from(applePassAuthToken(customerId));
  const got = Buffer.from(m[1]);
  return got.length === good.length && crypto.timingSafeEqual(got, good);
}
