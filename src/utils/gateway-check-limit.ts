import type { Request } from "express";
import { clientIp } from "./visitor-country";
import { envNumber, SlidingWindowLimiter } from "./rate-limit";

// صفحات "حالة الدفع" العامة: كل فتحة كانت بتسأل بوابة الدفع (تدقيق PAY-R-13) - تكرارها آلاف المرات ممكن يخلي
// البوابة توقف حساب التاجر. بعد الحد العميل لسه بيشوف آخر حالة متسجّلة عندنا، بس مابنسألش البوابة
const limiter = new SlidingWindowLimiter(envNumber("PAYMENT_CHECKS_PER_10MIN", 60), 10 * 60_000);

export function mayAskGateway(req: Request): boolean {
  return !limiter.hit(clientIp(req));
}
